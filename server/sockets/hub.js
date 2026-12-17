/**
 * FILE: server/sockets/hub.js
 * PURPOSE: Real-Time WebSocket Hub — E2EE Direct & Group Messaging,
 *          Real-Time Emoji Reactions, 1-on-1 WebRTC Calling + Offline Push Alerts,
 *          Persistent Screenshot Security Notifications, Unlimited Group Voice & Video Calls,
 *          6-Person Mesh Video Conferences, Public & Private Passkey Rooms, and Admin MITM Sniffer.
 */

const crypto = require('crypto');
const db = require('../config/db');
const { verifyToken } = require('../middleware/auth');
const { sendPushToUser } = require('../utils/push');

const MAX_VIDEO_CONFERENCE_PEERS = 6;

function attachSocketHub(io, app) {
  const onlineSockets = new Map();
  const liveRooms = new Map();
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

  function isRoomAdmin(room, username, role) {
    if (!room) return false;
    return role === 'admin' || room.createdBy === String(username || '').toLowerCase();
  }

  function extractGroupIdFromConf(confId) {
    const id = String(confId || '').toLowerCase();
    if (id.startsWith('group-audio:')) return Number(id.slice('group-audio:'.length)) || null;
    if (id.startsWith('group-video:')) return Number(id.slice('group-video:'.length)) || null;
    if (id.startsWith('group:')) return Number(id.slice('group:'.length)) || null;
    return null;
  }

  function serializeRoomSummary(r, viewerUsername, viewerRole) {
    const conf = confRooms.get(`room:${r.id}`);
    const activeConfPeers = conf ? Array.from(conf.peers.values()) : [];
    const viewer = String(viewerUsername || '').toLowerCase();
    const admin = isRoomAdmin(r, viewer, viewerRole);
    const hasAccess = !r.isPrivate || admin || r.members.has(viewer);
    return {
      id: r.id,
      name: r.name,
      topic: r.topic,
      isPrivate: Boolean(r.isPrivate),
      locked: Boolean(r.locked),
      createdBy: r.createdBy,
      isAdmin: admin,
      hasAccess,
      memberCount: r.members.size,
      members: hasAccess ? Array.from(r.members) : [],
      messageCount: r.messages.length,
      callCount: activeConfPeers.length,
      callType: activeConfPeers[0]?.callType || null
    };
  }

  function getRoomListPayload(viewerUsername, viewerRole) {
    const viewer = String(viewerUsername || '').toLowerCase();
    return Array.from(liveRooms.values())
      .filter(
        (r) =>
          !r.isPrivate ||
          r.createdBy === viewer ||
          r.members.has(viewer) ||
          viewerRole === 'admin'
      )
      .map((r) => serializeRoomSummary(r, viewer, viewerRole));
  }

  function broadcastRoomList() {
    for (const [, sock] of io.sockets.sockets) {
      if (sock.user) {
        sock.emit('room:list', getRoomListPayload(sock.user.username, sock.user.role));
      }
    }
  }

  function broadcastRoomMeta(room) {
    const roomSockets = io.sockets.adapter.rooms.get(`live:${room.id}`);
    if (!roomSockets) return;
    for (const sid of roomSockets) {
      const sock = io.sockets.sockets.get(sid);
      if (sock?.user) {
        sock.emit('room:meta', serializeRoomSummary(room, sock.user.username, sock.user.role));
      }
    }
  }

  function getActiveConferencesPayload() {
    const list = [];
    for (const [confId, entry] of confRooms.entries()) {
      // Only Instant Conferences (XJG-xxxx) appear in the global Calls tab.
      // Group calls and Room lounges stay strictly inside their own Group/Room.
      if (!confId.startsWith('meet:')) continue;

      const peers = Array.from(entry.peers.values());
      if (peers.length === 0) continue;
      list.push({
        confId,
        title: entry.title || confId,
        callType: entry.callType || peers[0]?.callType || 'audio',
        count: peers.length,
        max: entry.unlimited ? 0 : MAX_VIDEO_CONFERENCE_PEERS,
        participants: peers.map((p) => p.displayName || p.username)
      });
    }
    return list;
  }

  function broadcastActiveConferences() {
    io.emit('conf:active_list', getActiveConferencesPayload());
  }

  async function broadcastGroupVoiceState(groupId) {
    const gid = Number(groupId);
    if (!gid) return;
    const audioEntry = confRooms.get(`group-audio:${gid}`);
    const videoEntry = confRooms.get(`group-video:${gid}`) || confRooms.get(`group:${gid}`);
    const entry = videoEntry || audioEntry;
    const callType = videoEntry ? 'video' : 'audio';
    const peers = entry ? Array.from(entry.peers.values()) : [];
    const members = await db.getGroupMemberUsernames(gid);
    members.forEach((uname) => {
      io.to(`user:${String(uname).toLowerCase()}`).emit('group:voice_state', {
        groupId: gid,
        callType,
        count: peers.length,
        participants: peers.map((p) => ({
          username: p.username,
          displayName: p.displayName
        }))
      });
    });
  }

  function leaveConference(socket) {
    const confId = socket.data.confId;
    if (!confId) return;
    const entry = confRooms.get(confId);
    if (entry) {
      entry.peers.delete(socket.id);
      socket.to(`conf:${confId}`).emit('conf:peer-left', {
        socketId: socket.id,
        username: socket.user.username
      });
      if (entry.peers.size === 0) {
        confRooms.delete(confId);
      }
    }
    socket.leave(`conf:${confId}`);
    socket.data.confId = null;
    if (confId.startsWith('room:')) {
      const liveRoom = liveRooms.get(confId.slice(5));
      if (liveRoom) broadcastRoomMeta(liveRoom);
      broadcastRoomList();
    }
    const leftGroupId = extractGroupIdFromConf(confId);
    if (leftGroupId) {
      broadcastGroupVoiceState(leftGroupId);
    }
    broadcastActiveConferences();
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

      if (!isUserOnline(frame.receiver)) {
        sendPushToUser(frame.receiver, {
          title: 'New Encrypted Message',
          body: `@${frame.sender} sent you an encrypted message on Xongjog`,
          tag: `msg-${frame.sender}`,
          url: '/'
        }).catch(() => {});
      }
    }
  }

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

    socket.on('message_reaction', async ({ packetId, chatType, target, emoji }) => {
      if (!packetId || !target) return;
      const reactionPayload = {
        packetId: String(packetId),
        by: username,
        emoji: emoji ? String(emoji).slice(0, 8) : null
      };

      if (chatType === 'group') {
        const members = await db.getGroupMemberUsernames(Number(target));
        members.forEach((uname) => {
          io.to(`user:${String(uname).toLowerCase()}`).emit('message_reaction', reactionPayload);
        });
      } else {
        const cleanTarget = String(target).trim().toLowerCase();
        io.to(`user:${cleanTarget}`).emit('message_reaction', reactionPayload);
        io.to(`user:${username}`).emit('message_reaction', reactionPayload);
      }
    });

    socket.on('typing', ({ to, isTyping }) => {
      if (!to) return;
      const target = String(to).trim().toLowerCase();
      io.to(`user:${target}`).emit('peer_typing', {
        from: username,
        isTyping: Boolean(isTyping)
      });
    });

    socket.on('screenshot_alert', async ({ chatType, target, action }) => {
      if (!target) return;
      const cleanAction = action || 'took a screenshot';
      const actorDisplay = socket.user.displayName || username;

      const recipients =
        chatType === 'group'
          ? (await db.getGroupMemberUsernames(Number(target)))
              .map((u) => String(u).toLowerCase())
              .filter((u) => u !== username)
          : [String(target).toLowerCase()].filter((u) => u !== username);

      for (const recipient of recipients) {
        const savedNotif = await db.createNotification({
          username: recipient,
          type: 'screenshot_alert',
          sender: username,
          senderDisplay: actorDisplay,
          title: 'Screenshot Security Alert',
          body: `@${username} ${cleanAction}!`
        });

        io.to(`user:${recipient}`).emit('notification:new', savedNotif);

        sendPushToUser(recipient, {
          title: 'Xongjog Security Alert',
          body: `@${username} ${cleanAction}!`,
          tag: `ss-${username}`,
          url: '/'
        }).catch(() => {});
      }
    });

    socket.on('call:offer', async ({ to, from, callType, offer }) => {
      const target = String(to || '').trim().toLowerCase();
      if (!target || !offer) return;
      const mode = callType === 'video' ? 'video' : 'audio';
      const callerDisplay = from?.displayName || socket.user.displayName || username;
      const senderRecord = await db.findUser(username);
      const callerInfo = {
        id: username,
        username,
        displayName: callerDisplay,
        avatarData: senderRecord?.avatar_data || null
      };

      const targetOnline = isUserOnline(target);

      sendPushToUser(target, {
        title: `Incoming ${mode === 'video' ? 'Video' : 'Voice'} Call`,
        body: `${callerDisplay} (@${username}) is calling you on Xongjog`,
        tag: `call-${username}`,
        url: '/'
      }).catch(() => {});

      if (!targetOnline) {
        await db.createNotification({
          username: target,
          type: 'missed_call',
          sender: username,
          senderDisplay: callerDisplay,
          title: `Missed ${mode === 'video' ? 'Video' : 'Voice'} Call`,
          body: `${callerDisplay} tried calling you while you were offline.`,
          callType: mode
        });
        socket.emit('call:peer_offline', { to: target });
      } else {
        io.to(`user:${target}`).emit('call:offer', {
          from: callerInfo,
          callType: mode,
          offer
        });
      }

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

    socket.on('room:list', () => {
      socket.emit('room:list', getRoomListPayload(username, role));
    });

    socket.on('room:search', ({ query }) => {
      const q = String(query || '').trim().toLowerCase();
      if (!q) {
        socket.emit('room:search_results', []);
        return;
      }
      const matches = Array.from(liveRooms.values())
        .filter((r) => r.name.includes(q) || r.topic.toLowerCase().includes(q))
        .map((r) => serializeRoomSummary(r, username, role));
      socket.emit('room:search_results', matches);
    });

    socket.on('room:create', ({ name, topic, isPrivate, passkey }) => {
      const slug = String(name || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24);
      if (!slug) {
        socket.emit('room:error', { error: 'Please enter a valid room name.' });
        return;
      }

      if (liveRooms.has(slug)) {
        socket.emit('room:error', { error: `Room #${slug} already exists.` });
        return;
      }

      const privateFlag = Boolean(isPrivate);
      const cleanKey = String(passkey || '').trim().slice(0, 40);
      if (privateFlag && cleanKey.length < 3) {
        socket.emit('room:error', {
          error: 'Private rooms require a passkey of at least 3 characters.'
        });
        return;
      }

      const newRoom = {
        id: slug,
        name: slug,
        topic: String(
          topic || (privateFlag ? 'Private passkey-protected room' : 'Public live chatroom')
        )
          .trim()
          .slice(0, 100),
        isPrivate: privateFlag,
        passkey: privateFlag ? cleanKey : '',
        locked: false,
        createdBy: username,
        members: new Set([username]),
        kicked: new Set(),
        messages: []
      };

      liveRooms.set(slug, newRoom);
      broadcastRoomList();
      socket.emit('room:created', serializeRoomSummary(newRoom, username, role));
    });

    socket.on('room:join', ({ roomId, passkey }) => {
      const room = liveRooms.get(String(roomId || '').trim().toLowerCase());
      if (!room) {
        socket.emit('room:error', { error: 'Room not found or has been deleted.' });
        return;
      }

      const admin = isRoomAdmin(room, username, role);

      if (!admin && room.kicked.has(username)) {
        socket.emit('room:error', {
          roomId: room.id,
          error: `You were removed from #${room.name} by the room admin.`
        });
        return;
      }

      if (!admin && room.locked && !room.members.has(username)) {
        socket.emit('room:error', {
          roomId: room.id,
          error: `#${room.name} is currently locked by the room admin.`
        });
        return;
      }

      if (room.isPrivate && !admin && !room.members.has(username)) {
        const provided = String(passkey || '').trim();
        if (!provided || provided !== room.passkey) {
          socket.emit('room:passkey_error', {
            roomId: room.id,
            error: provided
              ? 'Incorrect room passkey.'
              : 'Passkey required to join this private room.'
          });
          return;
        }
      }

      if (socket.data.liveRoomId && socket.data.liveRoomId !== room.id) {
        socket.leave(`live:${socket.data.liveRoomId}`);
      }

      room.members.add(username);
      socket.join(`live:${room.id}`);
      socket.data.liveRoomId = room.id;

      socket.emit('room:joined', {
        room: serializeRoomSummary(room, username, role),
        messages: room.messages
      });
      socket.emit('room:history', {
        roomId: room.id,
        messages: room.messages
      });

      broadcastRoomMeta(room);
      broadcastRoomList();
    });

    socket.on('room:message', ({ roomId, text, displayName }) => {
      const room = liveRooms.get(String(roomId || '').trim().toLowerCase());
      const cleanText = String(text || '').trim().slice(0, 1000);
      if (!room || !cleanText) return;

      const admin = isRoomAdmin(room, username, role);
      if (
        !admin &&
        (room.kicked.has(username) || (room.isPrivate && !room.members.has(username)))
      ) {
        socket.emit('room:error', {
          roomId: room.id,
          error: 'You do not have access to this room.'
        });
        return;
      }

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

    socket.on('room:kick', ({ roomId, targetUsername }) => {
      const room = liveRooms.get(String(roomId || '').trim().toLowerCase());
      const target = String(targetUsername || '').trim().toLowerCase();
      if (!room || !target) return;
      if (!isRoomAdmin(room, username, role)) {
        socket.emit('room:error', { error: 'Only the room admin can kick members.' });
        return;
      }
      if (target === room.createdBy || target === username) return;

      room.members.delete(target);
      room.kicked.add(target);

      const targetSids = onlineSockets.get(target);
      if (targetSids) {
        for (const sid of targetSids) {
          const sock = io.sockets.sockets.get(sid);
          if (sock) {
            if (sock.data.liveRoomId === room.id) {
              sock.leave(`live:${room.id}`);
              sock.data.liveRoomId = null;
            }
            if (sock.data.confId === `room:${room.id}`) {
              leaveConference(sock);
            }
            sock.emit('room:kicked', {
              roomId: room.id,
              message: `You were removed from #${room.name} by @${username}.`
            });
          }
        }
      }

      const sysMsg = {
        id: `rm-sys-${Date.now()}`,
        roomId: room.id,
        sender: 'system',
        displayName: 'Room Admin',
        text: `@${target} was removed from #${room.name} by @${username}.`,
        createdAt: new Date().toISOString()
      };
      room.messages.push(sysMsg);
      io.to(`live:${room.id}`).emit('room:message', sysMsg);

      broadcastRoomMeta(room);
      broadcastRoomList();
    });

    socket.on('room:toggle_lock', ({ roomId, locked }) => {
      const room = liveRooms.get(String(roomId || '').trim().toLowerCase());
      if (!room) return;
      if (!isRoomAdmin(room, username, role)) {
        socket.emit('room:error', { error: 'Only the room admin can lock or unlock this room.' });
        return;
      }
      room.locked = Boolean(locked);
      broadcastRoomMeta(room);
      broadcastRoomList();
    });

    socket.on('room:change_passkey', ({ roomId, isPrivate, passkey }) => {
      const room = liveRooms.get(String(roomId || '').trim().toLowerCase());
      if (!room) return;
      if (!isRoomAdmin(room, username, role)) {
        socket.emit('room:error', { error: 'Only the room admin can change the room passkey.' });
        return;
      }
      const nextPrivate = Boolean(isPrivate);
      const nextKey = String(passkey || '').trim().slice(0, 40);
      if (nextPrivate && nextKey.length < 3) {
        socket.emit('room:error', { error: 'Passkey must be at least 3 characters.' });
        return;
      }
      room.isPrivate = nextPrivate;
      room.passkey = nextPrivate ? nextKey : '';
      broadcastRoomMeta(room);
      broadcastRoomList();
      socket.emit('room:notice', {
        message: nextPrivate
          ? `#${room.name} is now Private with updated passkey.`
          : `#${room.name} is now Public.`
      });
    });

    socket.on('room:delete', ({ roomId }) => {
      const room = liveRooms.get(String(roomId || '').trim().toLowerCase());
      if (!room) return;
      if (!isRoomAdmin(room, username, role)) {
        socket.emit('room:error', { error: 'Only the room admin can delete this room.' });
        return;
      }

      io.to(`live:${room.id}`).emit('room:deleted', {
        roomId: room.id,
        message: `Room #${room.name} was deleted by @${username}.`
      });

      const roomSockets = io.sockets.adapter.rooms.get(`live:${room.id}`);
      if (roomSockets) {
        for (const sid of roomSockets) {
          const sock = io.sockets.sockets.get(sid);
          if (sock) {
            sock.leave(`live:${room.id}`);
            if (sock.data.liveRoomId === room.id) sock.data.liveRoomId = null;
          }
        }
      }

      liveRooms.delete(room.id);
      broadcastRoomList();
      broadcastActiveConferences();
    });

    socket.on('conf:list', () => {
      socket.emit('conf:active_list', getActiveConferencesPayload());
    });

    socket.on('group:voice_query', ({ groupId }) => {
      const gid = Number(groupId);
      if (!gid) return;
      const audioEntry = confRooms.get(`group-audio:${gid}`);
      const videoEntry = confRooms.get(`group-video:${gid}`) || confRooms.get(`group:${gid}`);
      const entry = videoEntry || audioEntry;
      const callType = videoEntry ? 'video' : 'audio';
      const peers = entry ? Array.from(entry.peers.values()) : [];
      socket.emit('group:voice_state', {
        groupId: gid,
        callType,
        count: peers.length,
        participants: peers.map((p) => ({
          username: p.username,
          displayName: p.displayName
        }))
      });
    });

    socket.on('conf:join', async ({ confId, callType, displayName, title, unlimited }) => {
      const cleanId = String(confId || '').trim().toLowerCase();
      if (!cleanId) return;

      const targetGroupId = extractGroupIdFromConf(cleanId);
      let groupMembers = [];
      if (targetGroupId) {
        groupMembers = (await db.getGroupMemberUsernames(targetGroupId)).map((u) =>
          String(u).toLowerCase()
        );
        if (!groupMembers.includes(username)) {
          socket.emit('room:error', { error: 'Only group members can join this group call.' });
          return;
        }
      }

      const isUnlimited = Boolean(unlimited) || Boolean(targetGroupId);
      const wasEmpty = !confRooms.has(cleanId) || confRooms.get(cleanId).peers.size === 0;

      if (socket.data.confId && socket.data.confId !== cleanId) {
        leaveConference(socket);
      }

      if (!confRooms.has(cleanId)) {
        confRooms.set(cleanId, {
          title: String(title || cleanId).slice(0, 80),
          callType: callType === 'video' ? 'video' : 'audio',
          unlimited: isUnlimited,
          peers: new Map()
        });
      }
      const entry = confRooms.get(cleanId);
      const room = entry.peers;

      if (!isUnlimited && !room.has(socket.id) && room.size >= MAX_VIDEO_CONFERENCE_PEERS) {
        socket.emit('conf:full', {
          confId: cleanId,
          max: MAX_VIDEO_CONFERENCE_PEERS,
          message: `Video conference room is full (max ${MAX_VIDEO_CONFERENCE_PEERS} participants).`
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
        const liveRoom = liveRooms.get(cleanId.slice(5));
        if (liveRoom) broadcastRoomMeta(liveRoom);
        broadcastRoomList();
      }

      if (targetGroupId) {
        broadcastGroupVoiceState(targetGroupId);

        // Notify offline group members in their Notifications bell + Push when call starts
        if (wasEmpty) {
          const mode = callType === 'video' ? 'video' : 'audio';
          const callerDisplay = displayName || socket.user.displayName || username;
          const callTitle = String(title || `Group #${targetGroupId}`).slice(0, 80);

          for (const uname of groupMembers) {
            if (uname === username || isUserOnline(uname)) continue;
            const savedNotif = await db.createNotification({
              username: uname,
              type: 'group_call',
              sender: username,
              senderDisplay: callerDisplay,
              title: `Group ${mode === 'video' ? 'Video' : 'Voice'} Call`,
              body: `${callerDisplay} started a ${mode === 'video' ? 'video' : 'voice'} call in ${callTitle}.`,
              callType: mode
            });
            io.to(`user:${uname}`).emit('notification:new', savedNotif);
            sendPushToUser(uname, {
              title: `Group ${mode === 'video' ? 'Video' : 'Voice'} Call`,
              body: `${callerDisplay} started a ${mode === 'video' ? 'video' : 'voice'} call in ${callTitle}`,
              tag: `group-call-${targetGroupId}`,
              url: '/'
            }).catch(() => {});
          }
        }
      }

      broadcastActiveConferences();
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