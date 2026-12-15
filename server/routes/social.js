/**
 * FILE: server/routes/social.js
 * PURPOSE: Scalable Social & Messaging REST APIs — @username Discovery,
 *          Saved Contacts, Offline Encrypted History, Encrypted Groups,
 *          Broadcast Channels, and 24-Hour Ephemeral Statuses.
 */

const express = require('express');
const db = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

// --- SECTION 1: Scalable @username Search & Saved Contacts ---
router.get('/users/search', async (req, res) => {
  try {
    const q = req.query.q || '';
    const isOnline = req.app.get('isUserOnline') || (() => false);
    const results = await db.searchUsers(q, req.user.username);

    res.json({
      users: results.map((u) => ({ ...u, online: isOnline(u.username) }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/contacts', async (req, res) => {
  try {
    const isOnline = req.app.get('isUserOnline') || (() => false);
    const contacts = await db.getContacts(req.user.username);

    res.json({
      contacts: contacts.map((c) => ({ ...c, online: isOnline(c.username) }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/contacts', async (req, res) => {
  try {
    const targetName = (req.body.username || '').trim().toLowerCase();
    if (!targetName || targetName === req.user.username) {
      return res.status(400).json({ error: 'Invalid contact username.' });
    }
    const targetUser = await db.findUser(targetName);
    if (!targetUser || targetUser.role === 'admin' || targetUser.is_banned) {
      return res.status(404).json({ error: `User @${targetName} not found.` });
    }

    await db.addContact(req.user.username, targetName);
    const isOnline = req.app.get('isUserOnline') || (() => false);

    const io = req.app.get('io');
    if (io) {
      io.to(`user:${targetName}`).emit('contacts_updated');
    }

    res.status(201).json({
      contact: {
        id: targetUser.id,
        username: targetUser.username,
        displayName: targetUser.display_name,
        bio: targetUser.bio,
        rsaEncPub: targetUser.rsa_enc_pub,
        rsaSignPub: targetUser.rsa_sign_pub,
        lastSeen: targetUser.last_seen,
        online: isOnline(targetUser.username)
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 2: Persistent Offline Encrypted Message History ---
router.get('/messages/direct/:peer', async (req, res) => {
  try {
    const peer = req.params.peer.trim().toLowerCase();
    const roomKey = db.directRoomKey(req.user.username, peer);
    const rows = await db.getMessagesForRoom(roomKey, 80);
    await db.markRoomRead(roomKey, req.user.username);

    const io = req.app.get('io');
    if (io) {
      io.to(`user:${peer}`).emit('messages_read', { by: req.user.username });
    }

    res.json({ roomKey, messages: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/messages/group/:groupId', async (req, res) => {
  try {
    const roomKey = `group:${req.params.groupId}`;
    const rows = await db.getMessagesForRoom(roomKey, 80);
    res.json({ roomKey, messages: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 3: End-to-End Encrypted Group Chats ---
router.get('/groups', async (req, res) => {
  try {
    const groups = await db.getUserGroups(req.user.username);
    res.json({ groups });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/groups', async (req, res) => {
  try {
    const { name, description, members } = req.body;
    if (!name || !Array.isArray(members) || members.length < 1) {
      return res.status(400).json({ error: 'Group name and at least one member are required.' });
    }

    const group = await db.createGroup({
      name: name.trim(),
      description: (description || '').trim(),
      createdBy: req.user.username,
      members
    });

    const io = req.app.get('io');
    if (io) {
      members.forEach((m) => io.to(`user:${m.username}`).emit('groups_updated'));
    }

    res.status(201).json({ group });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 4: Telegram-Style Broadcast Channels ---
router.get('/channels', async (_req, res) => {
  try {
    const channels = await db.listChannels();
    res.json({ channels });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/channels', async (req, res) => {
  try {
    const { handle, name, description } = req.body;
    if (!handle || !name) {
      return res.status(400).json({ error: 'Channel handle and name are required.' });
    }
    const channel = await db.createChannel({
      handle: handle.trim(),
      name: name.trim(),
      description: (description || '').trim(),
      ownerUsername: req.user.username
    });

    const io = req.app.get('io');
    if (io) io.emit('channels_updated');

    res.status(201).json({ channel });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/channels/:id/posts', async (req, res) => {
  try {
    const content = (req.body.content || '').trim();
    if (!content) return res.status(400).json({ error: 'Post content cannot be empty.' });

    const post = await db.addChannelPost({
      channelId: Number(req.params.id),
      author: req.user.username,
      content
    });

    const io = req.app.get('io');
    if (io) io.emit('channel_post_added', { channelId: Number(req.params.id), post });

    res.status(201).json({ post });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// --- SECTION 5: 24-Hour Ephemeral Status Updates ---
router.get('/statuses', async (_req, res) => {
  try {
    const statuses = await db.getActiveStatuses();
    res.json({ statuses });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/statuses', async (req, res) => {
  try {
    const content = (req.body.content || '').trim();
    const bgTheme = req.body.bgTheme || 'indigo';
    if (!content) return res.status(400).json({ error: 'Status text cannot be empty.' });

    const status = await db.createStatus({
      username: req.user.username,
      displayName: req.user.displayName,
      content,
      bgTheme
    });

    const io = req.app.get('io');
    if (io) io.emit('status_added', status);

    res.status(201).json({ status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;