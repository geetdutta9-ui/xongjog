/**
 * FILE: server/sockets/hub.js
 * PURPOSE: Scalable Real-Time WebSocket Hub — Per-User Rooms, Presence,
 *          Offline-Capable E2EE Direct & Group Messaging, WebRTC Video/Voice
 *          & P2P 1GB File Signaling, Sign-to-Voice Caption Relay, and Admin MITM Sniffer.
 * SYLLABUS: Computer Networks (WebSockets, WebRTC SDP/ICE Signaling, Packet Sniffing, MITM/Replay)
 */

const crypto = require('crypto');
const db = require('../config/db');
const { verifyToken } = require('../middleware/auth');

function attachSocketHub(io, app) {
  // Active socket sets per username: username -> Set(socketId) (supports multi-tab/multi-device)
  const onlineSockets = new Map();

  // Global Admin SOC MITM Interceptor State
  const mitmState = {
    holdMode: false,
    heldPackets: new Map(), // packetId -> wirePacket
    history: []             // Last 40 captured wire frames for Replay Attack testing
  };

  function isUserOnline(username) {
    const set = onlineSockets.get(username);
    return Boolean(set && set.size > 0);
  }

  // Expose helpers to Express REST routes
  app.set('io', io);
  app.set('isUserOnline', isUserOnline);
  app.set('revokeUser', (targetUsername) => {
    const sockets = onlineSockets.get(targetUsername);
    if (!sockets) return;
    for (const sid of sockets) {
      io.to(sid).emit('session_revoked', {
        reason: 'Your account has been suspended by the Security Administrator.'
      });
      const sock = io.sockets.sockets.get(sid);
      if (sock) sock.disconnect(true);
    }
    onlineSockets.delete(targetUsername);
    io.emit('presence_update', { username: targetUsername, online: false });
  });

  // Helper: Emit live packet telemetry to all connected Admin SOC consoles
  function emitSniffer(event) {
    io.to('admin:soc').emit('sniffer_event', {
      timestamp: new Date().toISOString(),
      ...event
    });
  }

  // Helper: Persist encrypted message in DB & deliver to online receiver(s)
  async function persistAndDeliver(frame) {
    const saved = await db.saveMessage(frame);

    emitSniffer({
      type: frame.wasTampered ? 'TAMPERED_FRAME' : frame.chatType === 'group' ? 'GROUP_AES_FRAME' : 'AES_DATA_FRAME',
      packetId: frame.packetId,
      sender: frame.sender,
      receiver: frame.receiver,
      seqNum: frame.seqNum,
      iv: frame.iv,
      ciphertext: frame.ciphertext,
      sha256Hash: frame.sha256Hash,
      summary: frame.wasTampered
        ? `MITM altered ciphertext bits on Frame #${frame.seqNum} (${frame.sender} -> ${frame.receiver})`
        : `${frame.chatType === 'group' ? 'Group' : 'Direct'} AES-256-GCM Frame #${frame.seqNum} (${frame.sender} -> ${frame.receiver})`
    });

    const outbound = { ...saved, wasTampered: frame.wasTampered };

    if (frame.chatType === 'group') {
      const groupId = Number(frame.receiver);
      const members = await db.getGroupMemberUsernames(groupId);
      members.forEach((uname) => {
        io.to(`user:${uname}`).emit('encrypted_message', outbound);
      });
    } else {
      // Ensure both users have each other in contacts for seamless inbox discovery
      await db.addContact(frame.sender, frame.receiver);
      io.to(`user:${frame.receiver}`).emit('encrypted_message', outbound);
      io.to(`user:${frame.sender}`).emit('message_persisted', outbound);
    }
  }

  // --- SECTION 1: Authenticate Socket Connection via HMAC Token ---
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    const user = verifyToken(token);
    if (!user) return next(new Error('Unauthorized socket connection'));
    socket.user = user;
    next();
  });

  // --- SECTION 2: Connection Lifecycle & Real-Time Events ---
  io.on('connection', (socket) => {
    const { username, role } = socket.user;

    if (role === 'admin') {
      socket.join('admin:soc');
      socket.emit('mitm_status', { holdMode: mitmState.holdMode });
    } else {
      socket.join(`user:${username}`);
      if (!onlineSockets.has(username)) onlineSockets.set(username, new Set());
      onlineSockets.get(username).add(socket.id);

      io.emit('presence_update', { username, online: true });
      emitSniffer({
        type: 'SESSION_ONLINE',
        sender: username,
        receiver: 'RELAY',
        summary: `@${username} established authenticated WebSocket tunnel`
      });
    }

    // --- Event A: Direct or Group Encrypted Message (Offline-Capable) ---
    socket.on('send_encrypted', async (payload) => {
      try {
        const chatType = payload.chatType === 'group' ? 'group' : 'direct';
        const receiver = String(payload.receiver || '').trim().toLowerCase();
        if (!receiver || !payload.ciphertext || !payload.iv) return;

        const roomKey =
          chatType === 'group' ? `group:${receiver}` : db.directRoomKey(username, receiver);

        const sha256Hash = crypto
          .createHash('sha256')
          .update(`${payload.ciphertext}|${payload.iv}|${payload.seqNum}`)
          .digest('hex');

        const frame = {
          packetId: payload.packetId || `pkt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          chatType,
          roomKey,
          sender: username,
          receiver,
          seqNum: Number(payload.seqNum) || 1,
          msgKind: payload.msgKind || 'text',
          fileName: payload.fileName || null,
          iv: payload.iv,
          ciphertext: payload.ciphertext,
          wrappedKeyForReceiver: payload.wrappedKeyForReceiver || null,
          wrappedKeyForSender: payload.wrappedKeyForSender || null,
          signature: payload.signature || '',
          sha256Hash,
          wasTampered: false
        };

        mitmState.history.unshift(frame);
        if (mitmState.history.length > 40) mitmState.history.pop();

        // If Admin SOC enabled MITM Intercept Mode, pause delivery mid-flight
        if (mitmState.holdMode) {
          mitmState.heldPackets.set(frame.packetId, frame);
          io.to('admin:soc').emit('sniffer_packet_held', frame);
          return;
        }

        await persistAndDeliver(frame);
      } catch (err) {
        socket.emit('socket_error', { error: err.message });
      }
    });

    // --- Event B: Live Typing Indicator ---
    socket.on('typing', ({ to, isTyping }) => {
      if (!to) return;
      io.to(`user:${to}`).emit('peer_typing', { from: username, isTyping: Boolean(isTyping) });
    });

    // --- Event B2: Snapchat-Style Screenshot / Photo Capture Alert ---
    socket.on('screenshot_alert', async ({ chatType, target, action }) => {
      if (!target) return;
      const alertPayload = {
        from: username,
        chatType: chatType === 'group' ? 'group' : 'direct',
        target: String(target),
        action: action || 'took a screenshot',
        timestamp: new Date().toISOString()
      };

      if (chatType === 'group') {
        const members = await db.getGroupMemberUsernames(Number(target));
        members.forEach((uname) => {
          if (uname !== username) {
            io.to(`user:${uname}`).emit('screenshot_alert', alertPayload);
          }
        });
      } else {
        io.to(`user:${target}`).emit('screenshot_alert', alertPayload);
      }
    });

    // --- Event C: WebRTC Signaling (Video/Voice Calls + P2P 1GB File DataChannels) ---
    // Channels: 'call' (video/audio) or 'file' (P2P large file streaming)
    socket.on('webrtc_signal', ({ to, channel = 'call', data }) => {
      if (!to || !data) return;
      io.to(`user:${to}`).emit('webrtc_signal', {
        from: username,
        fromDisplay: socket.user.displayName,
        channel,
        data
      });

      if (data.type === 'call-request' || data.type === 'file-offer') {
        emitSniffer({
          type: 'WEBRTC_SIGNAL',
          sender: username,
          receiver: to,
          summary:
            data.type === 'call-request'
              ? `WebRTC P2P ${data.video ? 'Video' : 'Voice'} Call initiated (${username} -> ${to}) [DTLS-SRTP]`
              : `WebRTC P2P Large File Offer: "${data.fileName}" (${(data.fileSize / 1048576).toFixed(1)} MB)`
        });
      }
    });

    // --- Event D: Accessible Video Call Relay (Sign-to-Voice & Live Captions) ---
    socket.on('accessibility_caption', ({ to, source, text }) => {
      if (!to || !text) return;
      io.to(`user:${to}`).emit('accessibility_caption', {
        from: username,
        source, // 'sign' (MediaPipe hand gesture) or 'speech' (Web Speech STT)
        text,
        timestamp: Date.now()
      });
    });

    // --- Event E: Client-Reported Cryptographic Rejection (Updates SOC Charts) ---
    socket.on('security_alert_report', async ({ eventType, details }) => {
      const allowed = ['TAMPER_REJECTED', 'REPLAY_REJECTED', 'SIGNATURE_INVALID'];
      if (!allowed.includes(eventType)) return;

      await db.logEvent({ eventType, actor: username, details });
      emitSniffer({
        type: eventType,
        sender: username,
        receiver: 'SOC_AUDIT',
        summary: details
      });
    });

    // --- SECTION 3: Admin SOC MITM Attack Simulator Controls ---
    socket.on('mitm_set_hold', ({ enabled }) => {
      if (role !== 'admin') return;
      mitmState.holdMode = Boolean(enabled);
      io.to('admin:soc').emit('mitm_status', { holdMode: mitmState.holdMode });
    });

    socket.on('mitm_release_packet', async ({ packetId, tamperedCiphertext, drop }) => {
      if (role !== 'admin') return;
      const frame = mitmState.heldPackets.get(packetId);
      if (!frame) return;
      mitmState.heldPackets.delete(packetId);

      if (drop) {
        emitSniffer({
          type: 'PACKET_DROPPED',
          packetId,
          sender: frame.sender,
          receiver: frame.receiver,
          summary: `MITM dropped Frame #${frame.seqNum} in transit (Denial of Service)`
        });
        return;
      }

      if (tamperedCiphertext && tamperedCiphertext !== frame.ciphertext) {
        frame.ciphertext = tamperedCiphertext;
        frame.wasTampered = true;
      }

      await persistAndDeliver(frame);
    });

    socket.on('mitm_replay_packet', ({ packetId }) => {
      if (role !== 'admin') return;
      const original = mitmState.history.find((p) => p.packetId === packetId);
      if (!original) return;

      emitSniffer({
        type: 'REPLAY_INJECTED',
        packetId: original.packetId,
        sender: original.sender,
        receiver: original.receiver,
        summary: `MITM re-injected captured Frame #${original.seqNum} (${original.sender} -> ${original.receiver})`
      });

      io.to(`user:${original.receiver}`).emit('encrypted_message', {
        id: Date.now(),
        packet_id: original.packetId,
        chat_type: original.chatType,
        room_key: original.roomKey,
        sender: original.sender,
        receiver: original.receiver,
        seq_num: original.seqNum,
        msg_kind: original.msgKind,
        file_name: original.fileName,
        iv: original.iv,
        ciphertext: original.ciphertext,
        wrapped_key_for_receiver: original.wrappedKeyForReceiver,
        wrapped_key_for_sender: original.wrappedKeyForSender,
        signature: original.signature,
        sha256_hash: original.sha256Hash,
        isReplay: true,
        created_at: new Date().toISOString()
      });
    });

    // --- Disconnect & Presence Cleanup ---
    socket.on('disconnect', async () => {
      if (role !== 'admin') {
        const set = onlineSockets.get(username);
        if (set) {
          set.delete(socket.id);
          if (set.size === 0) {
            onlineSockets.delete(username);
            await db.touchLastSeen(username);
            io.emit('presence_update', { username, online: false });
          }
        }
      }
    });
  });
}

module.exports = attachSocketHub;