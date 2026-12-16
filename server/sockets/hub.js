/**
 * FILE: server/sockets/hub.js
 * PURPOSE: Real-Time WebSocket Hub — E2EE Direct & Group Messaging,
 *          1-on-1 WebRTC Calling, 6-Person Mesh Conference Calls,
 *          Discord-Style Public Live Rooms, and Admin MITM Sniffer.
 */

const crypto = require('crypto');
const db = require('../config/db');
const { verifyToken } = require('../middleware/auth');

const MAX_CONFERENCE_PEERS = 6;

function attachSocketHub(io, app) {
  const onlineSockets = new Map();

  // Discord-Style Public Live Rooms (in-memory, instant drop-in)
  const liveRooms = new Map([
    [
      'general',
      {
        id: 'general',
        name: 'general',
        topic: 'Open hangout for everyone on Xongjog',
        messages: []
      }
    ],
    [
      'tech-talk',
      {
        id: 'tech-talk',
        name: 'tech-talk',
        topic: 'Coding, networking, security & project demos',
        messages: []
      }
    ],
    [
      'campus-lounge',
      {
        id: 'campus-lounge',
        name: 'campus-lounge',
        topic: 'Casual chat & group study voice sessions',
        messages: []
      }
    ],
    [
      'study-hall',
      {
        id: 'study-hall',
        name: 'study-hall',
        topic: 'Focused study room with audio/video lounge',
        messages: []
      }
    ]
  ]);

  // Active 6-person WebRTC Mesh Conferences: confId -> Map(socketId -> { socketId, username, displayName, callType })
  const confRooms = new Map();

  const mitmState = {
    holdMode: false,
    heldPackets: new Map(),
    history: []
  };

  function isUserOnline(username) {
    const set = onlineSockets.get(String(username || '').toLowerCase());
    return Boolean(set && set.size > 0);
  }

  function getRoomListPayload() {
    return Array.from(liveRooms.values()).map((r) => {
      const conf = confRooms.get(`room:${r.id}`);
      const activeConfPeers = conf ? Array.from(conf.values()) : [];
      return {
        id: r.id,
        name: r.name,
        topic: r.topic,
        messageCount: r.messages.length,
        callCount: activeConfPeers.length,
        callType: activeConfPeers[0]?.callType || null
      };
    });
  }

  function broadcastRoomList() {
    io.emit('room:list', getRoomListPayload());
  }

  function leaveConference(socket) {
    const confId = socket.data.confId;
    if (!confId) return;
    const room = confRooms.get(confId);
    if (room) {
      room.delete(socket.id);
      socket.to(`conf:${confId}`).emit('conf:peer-left', {
        socketId: socket.id,
        username: socket.user.username
      });
      if (room.size === 0) {
        confRooms.delete(confId);
      }
    }
    socket.leave(`conf:${confId}`);
    socket.data.confId = null;
    if (confId.startsWith('room:')) {
      broadcastRoomList();
    }
  }

  app.set('io', io);
  app.set('isUserOnline', isUserOnline);
  app.set('revokeUser', (targetUsername) => {
    const key = String(targetUsername || '').toLowerCase();
    const sockets = onlineSockets.get(key);
    if (!sockets) return;
    for (const sid of sockets) {
      io.to(sid).emit('session_revoked', {
        reason: 'Your account has been suspended by the Security Administrator.'
      });
      const sock = io.sockets.sockets.get(sid);
      if (sock) sock.disconnect(true);
    }
    onlineSockets.delete(key);
    io.emit('presence_update', { username: key, online: false });
  });

  function emitSniffer(event) {
    io.to('admin:soc').emit('sniffer_event', {
      timestamp: new Date().toISOString(),
      ...event
    });
  }

  async function persistAndDeliver(frame) {
    const saved = await db.saveMessage(frame);

    emitSniffer({
      type: frame.wasTampered
        ? 'TAMPERED_FRAME'
        : frame.chatType === 'group'
        ? 'GROUP_AES_FRAME'
        : 'AES_DATA_FRAME',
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
        io.to(`user:${String(uname).toLowerCase()}`).emit('encrypted_message', outbound);
      });
    } else {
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
    socket.user = {
      ...user,
      username: String(user.username || '').toLowerCase()
    };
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

    socket.on('user:register', (registeredUser) => {
      const cleanUser = String(registeredUser || username).trim().toLowerCase();
      if (!cleanUser || role === 'admin') return;
      socket.join(`user:${cleanUser}`);
      if (!onlineSockets.has(cleanUser)) onlineSockets.set(cleanUser, new Set());
      onlineSockets.get(cleanUser).add(socket.id);
    });

    // --- Event A: Direct or Group Encrypted Message ---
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
          packetId:
            payload.packetId || `pkt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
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
      const target = String(to).trim().toLowerCase();
      io.to(`user:${target}`).emit('peer_typing', {
        from: username,
        isTyping: Boolean(isTyping)
      });
    });

    // --- Event B2: Screenshot Alert ---
    socket.on('screenshot_alert', async ({ chatType, target, action }) => {
      if (!target) return;
      const alertPayload = {
        from: username,
        chatType: chatType === 'group' ? 'group' : 'direct',
        target: String(target).toLowerCase(),
        action: action || 'took a screenshot',
        timestamp: new Date().toISOString()
      };

      if (chatType === 'group') {
        const members = await db.getGroupMemberUsernames(Number(target));
        members.forEach((uname) => {
          const cleanMember = String(uname).toLowerCase();
          if (cleanMember !== username) {
            io.to(`user:${cleanMember}`).emit('screenshot_alert', alertPayload);
          }
        });
      } else {
        io.to(`user:${String(target).toLowerCase()}`).emit('screenshot_alert', alertPayload);
      }
    });

    // --- Event C: 1-on-1 Direct Call Signaling ---
    socket.on('call:offer', ({ to, from, callType, offer }) => {
      const target = String(to || '').trim().toLowerCase();
      if (!target || !offer) return;
      const mode = callType === 'video' ? 'video' : 'audio';
      const callerInfo = {
        id: username,
        username,
        displayName: from?.displayName || socket.user.displayName || username
      };

      io.to(`user:${target}`).emit('call:offer', {
        from: callerInfo,
        callType: mode,
        offer
      });

      emitSniffer({
        type: 'WEBRTC_SIGNAL',
        sender: username,
        receiver: target,
        summary: `WebRTC P2P ${mode === 'video' ? 'Video' : 'Voice'} Call offer (${username} -> ${target}) [DTLS-SRTP]`
      });
    });

    socket.on('call:answer', ({ to, answer }) => {
      const target = String(to || '').trim().toLowerCase();
      if (!target || !answer) return;
      io.to(`user:${target}`).emit('call:answer', { from: username, answer });
    });

    socket.on('call:ice-candidate', ({ to, candidate }) => {
      const target = String(to || '').trim().toLowerCase();
      if (!target || !candidate) return;
      io.to(`user:${target}`).emit('call:ice-candidate', { from: username, candidate });
    });

    socket.on('call:caption', ({ to, sender, text, mode }) => {
      const target = String(to || '').trim().toLowerCase();
      if (!target || !text) return;
      io.to(`user:${target}`).emit('call:caption', {
        from: username,
        sender: sender || socket.user.displayName || username,
        text,
        mode: mode || 'text'
      });
    });

    socket.on('call:end', ({ to }) => {
      const target = String(to || '').trim().toLowerCase();
      if (!target) return;
      io.to(`user:${target}`).emit('call:end', { from: username });
    });

    // --- Event C2: WebRTC P2P Large File Signaling ---
    socket.on('webrtc_signal', ({ to, channel = 'call', data }) => {
      const target = String(to || '').trim().toLowerCase();
      if (!target || !data) return;
      io.to(`user:${target}`).emit('webrtc_signal', {
        from: username,
        fromDisplay: socket.user.displayName,
        channel,
        data
      });
    });

    // --- Event C3: Discord-Style Public Live Rooms ---
    socket.on('room:list', () => {
      socket.emit('room:list', getRoomListPayload());
    });

    socket.on('room:create', ({ name, topic }) => {
      const slug = String(name || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24);
      if (!slug) return;

      if (!liveRooms.has(slug)) {
        liveRooms.set(slug, {
          id: slug,
          name: slug,
          topic: String(topic || 'Public live chatroom').trim().slice(0, 100),
          messages: []
        });
      }
      broadcastRoomList();
      socket.emit('room:created', { id: slug });
    });

    socket.on('room:join', ({ roomId }) => {
      const room = liveRooms.get(String(roomId || '').trim().toLowerCase());
      if (!room) return;
      if (socket.data.liveRoomId && socket.data.liveRoomId !== room.id) {
        socket.leave(`live:${socket.data.liveRoomId}`);
      }
      socket.join(`live:${room.id}`);
      socket.data.liveRoomId = room.id;
      socket.emit('room:history', {
        roomId: room.id,
        messages: room.messages
      });
    });

    socket.on('room:message', ({ roomId, text, displayName }) => {
      const room = liveRooms.get(String(roomId || '').trim().toLowerCase());
      const cleanText = String(text || '').trim().slice(0, 1000);
      if (!room || !cleanText) return;

      const msg = {
        id: `rm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        roomId: room.id,
        sender: username,
        displayName: displayName || socket.user.displayName || username,
        text: cleanText,
        createdAt: new Date().toISOString()
      };
      room.messages.push(msg);
      if (room.messages.length > 80) room.messages.shift();

      io.to(`live:${room.id}`).emit('room:message', msg);
    });

    // --- Event C4: 6-Person WebRTC Mesh Conference Calls ---
    socket.on('conf:join', ({ confId, callType, displayName }) => {
      const cleanId = String(confId || '').trim().toLowerCase();
      if (!cleanId) return;

      // Leave any previous conference first
      if (socket.data.confId && socket.data.confId !== cleanId) {
        leaveConference(socket);
      }

      if (!confRooms.has(cleanId)) {
        confRooms.set(cleanId, new Map());
      }
      const room = confRooms.get(cleanId);

      if (!room.has(socket.id) && room.size >= MAX_CONFERENCE_PEERS) {
        socket.emit('conf:full', {
          confId: cleanId,
          max: MAX_CONFERENCE_PEERS,
          message: `Conference room is full (max ${MAX_CONFERENCE_PEERS} participants).`
        });
        return;
      }

      const existingPeers = Array.from(room.values()).filter((p) => p.socketId !== socket.id);
      const selfEntry = {
        socketId: socket.id,
        username,
        displayName: displayName || socket.user.displayName || username,
        callType: callType === 'video' ? 'video' : 'audio'
      };

      room.set(socket.id, selfEntry);
      socket.join(`conf:${cleanId}`);
      socket.data.confId = cleanId;

      socket.emit('conf:existing-peers', { confId: cleanId, peers: existingPeers });
      socket.to(`conf:${cleanId}`).emit('conf:peer-joined', selfEntry);

      if (cleanId.startsWith('room:')) {
        broadcastRoomList();
      }
    });

    socket.on('conf:offer', ({ targetSocketId, offer, callType, displayName }) => {
      if (!targetSocketId || !offer) return;
      io.to(targetSocketId).emit('conf:offer', {
        fromSocketId: socket.id,
        username,
        displayName: displayName || socket.user.displayName || username,
        callType: callType === 'video' ? 'video' : 'audio',
        offer
      });
    });

    socket.on('conf:answer', ({ targetSocketId, answer }) => {
      if (!targetSocketId || !answer) return;
      io.to(targetSocketId).emit('conf:answer', {
        fromSocketId: socket.id,
        answer
      });
    });

    socket.on('conf:ice-candidate', ({ targetSocketId, candidate }) => {
      if (!targetSocketId || !candidate) return;
      io.to(targetSocketId).emit('conf:ice-candidate', {
        fromSocketId: socket.id,
        candidate
      });
    });

    socket.on('conf:caption', ({ confId, sender, text, mode }) => {
      const cleanId = String(confId || socket.data.confId || '').trim().toLowerCase();
      if (!cleanId || !text) return;
      socket.to(`conf:${cleanId}`).emit('conf:caption', {
        from: username,
        sender: sender || socket.user.displayName || username,
        text,
        mode: mode || 'text'
      });
    });

    socket.on('conf:leave', () => {
      leaveConference(socket);
    });

    // --- Event E: Client-Reported Cryptographic Rejection ---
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
      leaveConference(socket);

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