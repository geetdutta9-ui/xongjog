/**
- FILE: server/routes/social.js
- PURPOSE: Scalable Social & Messaging REST APIs — Real-Time Profile/Bio Sync,
-          @username Discovery, Saved Contacts, Offline Encrypted History,
-          Telegram-Style Group Search, WhatsApp-Style Group Permissions,
-          Sole-Admin Guard, Destroy Group, Real-Time Stories, and Automated Reporting.
 */

const express = require('express');
const db = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

async function notifyGroupMembers(req, groupId, extraUsernames = []) {
  const io = req.app.get('io');
  if (!io) return;
  const members = await db.getGroupMemberUsernames(groupId);
  const targets = new Set([...members, ...extraUsernames]);
  targets.forEach((uname) => io.to(`user:${uname}`).emit('groups_updated'));
}

// --- SECTION 0: Real-Time Profile, Bio & Avatar Sync ---
router.get('/profile', async (req, res) => {
  try {
    const me = await db.findUser(req.user.username);
    if (!me) return res.status(404).json({ error: 'User not found.' });
    res.json({
      profile: {
        username: me.username,
        displayName: me.display_name,
        bio: me.bio || '',
        avatarData: me.avatar_data || null
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/profile', async (req, res) => {
  try {
    const displayName =
      typeof req.body.displayName === 'string'
        ? req.body.displayName.trim().slice(0, 80)
        : undefined;
    const bio =
      typeof req.body.bio === 'string'
        ? req.body.bio.trim().slice(0, 160)
        : undefined;
    const avatarData =
      req.body.avatarData !== undefined ? req.body.avatarData : undefined;

    if (displayName === undefined && bio === undefined && avatarData === undefined) {
      return res.status(400).json({ error: 'Provide displayName, bio, or avatarData to update.' });
    }

    const updated = await db.updateUserProfile(req.user.username, {
      displayName,
      bio,
      avatarData
    });

    if (!updated) {
      return res.status(404).json({ error: 'User not found.' });
    }

    const payload = {
      username: updated.username,
      displayName: updated.display_name,
      bio: updated.bio || '',
      avatarData: updated.avatar_data || null
    };

    const io = req.app.get('io');
    if (io) {
      io.emit('profile_updated', payload);
    }

    res.json({ ok: true, profile: payload });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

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
        bio: targetUser.bio || '',
        avatarData: targetUser.avatar_data || null,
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

router.delete('/contacts/:username', async (req, res) => {
  try {
    const targetName = req.params.username.trim().toLowerCase();
    await db.removeContact(req.user.username, targetName);
    res.json({ ok: true });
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
    const membership = await db.getGroupMembership(req.params.groupId, req.user.username);
    if (!membership) {
      return res.status(403).json({ error: 'You are not a member of this group.' });
    }
    const roomKey = `group:${req.params.groupId}`;
    const rows = await db.getMessagesForRoom(roomKey, 80);
    res.json({ roomKey, messages: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/messages/:packetId', async (req, res) => {
  try {
    const packetId = req.params.packetId;
    const msg = await db.getMessageByPacketId(packetId);
    if (!msg) return res.status(404).json({ error: 'Message not found.' });

    let allowed = msg.sender === req.user.username;
    if (!allowed && msg.chat_type === 'group') {
      const membership = await db.getGroupMembership(msg.receiver, req.user.username);
      if (membership && (membership.role === 'owner' || membership.role === 'admin')) {
        allowed = true;
      }
    }
    if (!allowed) {
      return res.status(403).json({
        error:
          'You can only permanently delete your own messages (or any message as a Group Admin).'
      });
    }

    await db.deleteMessagePermanent(packetId);

    const io = req.app.get('io');
    if (io) {
      if (msg.chat_type === 'group') {
        const members = await db.getGroupMemberUsernames(Number(msg.receiver));
        members.forEach((uname) => io.to(`user:${uname}`).emit('message_deleted', { packetId }));
      } else {
        io.to(`user:${msg.sender}`).emit('message_deleted', { packetId });
        io.to(`user:${msg.receiver}`).emit('message_deleted', { packetId });
      }
    }

    res.json({ ok: true, packetId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 3: End-to-End Encrypted Groups ---
router.get('/groups/search', async (req, res) => {
  try {
    const q = req.query.q || '';
    const groups = await db.searchGroups(q, req.user.username);
    res.json({ groups });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/groups', async (req, res) => {
  try {
    const isOnline = req.app.get('isUserOnline') || (() => false);
    const groups = await db.getUserGroups(req.user.username);
    const hydrated = groups.map((g) => ({
      ...g,
      memberDetails: (g.memberDetails || []).map((m) => ({
        ...m,
        online: isOnline(m.username)
      }))
    }));
    res.json({ groups: hydrated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/groups', async (req, res) => {
  try {
    const {
      name,
      description,
      members,
      memberKeys,
      requireAdminApproval = false,
      adminOnlyMessaging = false,
      allowMembersToAdd = true,
      allowMembersToEdit = false,
      isSearchable = true
    } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Group name is required.' });
    }

    let normalizedMembers = [];
    if (Array.isArray(members) && members.length > 0 && typeof members[0] === 'object') {
      normalizedMembers = members;
    } else if (Array.isArray(members) && memberKeys && typeof memberKeys === 'object') {
      normalizedMembers = members
        .filter((uname) => Boolean(memberKeys[uname]))
        .map((uname) => ({ username: uname, wrappedGroupKey: memberKeys[uname] }));
    }

    if (normalizedMembers.length < 1) {
      return res.status(400).json({ error: 'At least the group creator key is required.' });
    }

    if (normalizedMembers.length > db.MAX_GROUP_MEMBERS) {
      return res
        .status(400)
        .json({ error: `Max group capacity is ${db.MAX_GROUP_MEMBERS} members.` });
    }

    const group = await db.createGroup({
      name: name.trim(),
      description: (description || '').trim(),
      createdBy: req.user.username,
      members: normalizedMembers,
      requireAdminApproval: Boolean(requireAdminApproval),
      adminOnlyMessaging: Boolean(adminOnlyMessaging),
      allowMembersToAdd: Boolean(allowMembersToAdd),
      allowMembersToEdit: Boolean(allowMembersToEdit),
      isSearchable: Boolean(isSearchable)
    });

    await notifyGroupMembers(req, group.id);
    res.status(201).json({ group });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/groups/:id/join-request', async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const group = await db.getGroupById(groupId);
    if (!group || group.is_searchable === false) {
      return res.status(404).json({ error: 'Group not found or not discoverable.' });
    }

    const existing = await db.getGroupMembership(groupId, req.user.username);
    if (existing) {
      return res.status(400).json({ error: 'You are already a member of this group.' });
    }

    const count = await db.getGroupMemberCount(groupId);
    if (count >= db.MAX_GROUP_MEMBERS) {
      return res
        .status(400)
        .json({ error: `This group is full (${db.MAX_GROUP_MEMBERS} members).` });
    }

    await db.createGroupJoinRequest(groupId, req.user.username, req.user.username);
    await notifyGroupMembers(req, groupId);
    res.status(202).json({
      ok: true,
      message: `Join request sent to ${group.name}. A group admin will approve and share the E2EE key.`
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/groups/:id/members', async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const targetUsername = (req.body.username || '').trim().toLowerCase();
    const wrappedGroupKey = req.body.wrappedGroupKey;

    if (!targetUsername) {
      return res.status(400).json({ error: 'Target username is required.' });
    }

    const group = await db.getGroupById(groupId);
    if (!group) return res.status(404).json({ error: 'Group not found.' });

    const actor = await db.getGroupMembership(groupId, req.user.username);
    if (!actor) return res.status(403).json({ error: 'Only group members can add users.' });

    const isAdminOrOwner = actor.role === 'owner' || actor.role === 'admin';
    if (!isAdminOrOwner && group.allow_members_to_add === false) {
      return res.status(403).json({ error: 'Only group admins are allowed to add new members.' });
    }

    const targetUser = await db.findUser(targetUsername);
    if (!targetUser || targetUser.role === 'admin' || targetUser.is_banned) {
      return res.status(404).json({ error: `User @${targetUsername} not found.` });
    }

    const existing = await db.getGroupMembership(groupId, targetUsername);
    if (existing) {
      return res.status(400).json({ error: `@${targetUsername} is already in this group.` });
    }

    if (group.require_admin_approval && !isAdminOrOwner) {
      await db.createGroupJoinRequest(groupId, targetUsername, req.user.username);
      await notifyGroupMembers(req, groupId);
      return res.status(202).json({
        pendingApproval: true,
        message: `Request sent! An admin must approve @${targetUsername} before they join.`
      });
    }

    if (!wrappedGroupKey) {
      return res.status(400).json({ error: 'Missing RSA-wrapped AES group key for new member.' });
    }

    await db.addGroupMember(groupId, targetUsername, wrappedGroupKey, 'member');
    await notifyGroupMembers(req, groupId, [targetUsername]);

    res.status(201).json({
      added: true,
      message: `@${targetUsername} added to ${group.name}.`
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/groups/:id/requests/:username/approve', async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const targetUsername = req.params.username.trim().toLowerCase();
    const wrappedGroupKey = req.body.wrappedGroupKey;

    const actor = await db.getGroupMembership(groupId, req.user.username);
    if (!actor || (actor.role !== 'owner' && actor.role !== 'admin')) {
      return res.status(403).json({ error: 'Only group admins can approve join requests.' });
    }
    if (!wrappedGroupKey) {
      return res.status(400).json({ error: 'Missing wrapped group key for approval.' });
    }

    await db.addGroupMember(groupId, targetUsername, wrappedGroupKey, 'member');
    await notifyGroupMembers(req, groupId, [targetUsername]);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/groups/:id/requests/:username', async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const targetUsername = req.params.username.trim().toLowerCase();

    const actor = await db.getGroupMembership(groupId, req.user.username);
    if (!actor || (actor.role !== 'owner' && actor.role !== 'admin')) {
      return res.status(403).json({ error: 'Only group admins can reject join requests.' });
    }

    await db.removeGroupJoinRequest(groupId, targetUsername);
    await notifyGroupMembers(req, groupId);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.patch('/groups/:id/members/:username/role', async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const targetUsername = req.params.username.trim().toLowerCase();
    const role = req.body.role === 'admin' ? 'admin' : 'member';

    const actor = await db.getGroupMembership(groupId, req.user.username);
    if (!actor || (actor.role !== 'owner' && actor.role !== 'admin')) {
      return res.status(403).json({ error: 'Only group admins can change member roles.' });
    }

    const target = await db.getGroupMembership(groupId, targetUsername);
    if (!target) return res.status(404).json({ error: 'Member not found in group.' });
    if (target.role === 'owner') {
      return res.status(403).json({ error: 'Cannot change the group owner role.' });
    }

    await db.updateGroupMemberRole(groupId, targetUsername, role);
    await notifyGroupMembers(req, groupId);
    res.json({ ok: true, role });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/groups/:id/members/:username', async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const targetUsername = req.params.username.trim().toLowerCase();
    const isSelfLeave = targetUsername === req.user.username;

    const actor = await db.getGroupMembership(groupId, req.user.username);
    if (!actor) return res.status(403).json({ error: 'You are not in this group.' });

    const target = await db.getGroupMembership(groupId, targetUsername);
    if (!target) return res.status(404).json({ error: 'Member not found.' });

    if (isSelfLeave) {
      const isActorAdmin = actor.role === 'owner' || actor.role === 'admin';
      if (isActorAdmin) {
        const admins = await db.getGroupAdmins(groupId);
        const otherAdmins = admins.filter((a) => a.username !== actor.username);
        if (otherAdmins.length === 0) {
          return res.status(400).json({
            error:
              'You are the only admin. Promote another member to Admin before leaving, or destroy the group permanently.'
          });
        }
        if (actor.role === 'owner') {
          await db.updateGroupMemberRole(groupId, otherAdmins[0].username, 'owner');
        }
      }
    } else {
      if (actor.role !== 'owner' && actor.role !== 'admin') {
        return res.status(403).json({ error: 'Only group admins can remove members.' });
      }
      if (target.role === 'owner') {
        return res.status(403).json({ error: 'Group owner cannot be removed.' });
      }
      if (target.role === 'admin' && actor.role !== 'owner') {
        return res.status(403).json({ error: 'Only the group owner can remove another admin.' });
      }
    }

    await db.removeGroupMember(groupId, targetUsername);
    await notifyGroupMembers(req, groupId, [targetUsername]);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/groups/:id', async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const actor = await db.getGroupMembership(groupId, req.user.username);
    if (!actor || (actor.role !== 'owner' && actor.role !== 'admin')) {
      return res
        .status(403)
        .json({ error: 'Only a group admin can permanently destroy this group.' });
    }

    const formerMembers = await db.getGroupMemberUsernames(groupId);
    await db.deleteGroup(groupId);

    const io = req.app.get('io');
    if (io) {
      formerMembers.forEach((uname) => io.to(`user:${uname}`).emit('groups_updated'));
    }

    res.json({ ok: true, destroyed: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.patch('/groups/:id/settings', async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const group = await db.getGroupById(groupId);
    if (!group) return res.status(404).json({ error: 'Group not found.' });

    const actor = await db.getGroupMembership(groupId, req.user.username);
    if (!actor) return res.status(403).json({ error: 'You are not in this group.' });

    const isAdminOrOwner = actor.role === 'owner' || actor.role === 'admin';
    const changingPermissions =
      req.body.requireAdminApproval !== undefined ||
      req.body.adminOnlyMessaging !== undefined ||
      req.body.allowMembersToAdd !== undefined ||
      req.body.allowMembersToEdit !== undefined ||
      req.body.isSearchable !== undefined;

    if (changingPermissions && !isAdminOrOwner) {
      return res.status(403).json({ error: 'Only group admins can change group permissions.' });
    }
    if (!isAdminOrOwner && !group.allow_members_to_edit) {
      return res.status(403).json({ error: 'Only group admins can edit group info.' });
    }

    const updated = await db.updateGroupSettings(groupId, {
      name: req.body.name,
      description: req.body.description,
      requireAdminApproval: req.body.requireAdminApproval,
      adminOnlyMessaging: req.body.adminOnlyMessaging,
      allowMembersToAdd: req.body.allowMembersToAdd,
      allowMembersToEdit: req.body.allowMembersToEdit,
      isSearchable: req.body.isSearchable
    });

    await notifyGroupMembers(req, groupId);
    res.json({ group: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// --- SECTION 4: Legacy Channels ---
router.get('/channels', async (_req, res) => {
  try {
    const channels = await db.listChannels();
    res.json({ channels });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 5: Real-Time Ephemeral Stories & Statuses ---
router.get('/statuses', async (req, res) => {
  try {
    const statuses = await db.getActiveStatuses(req.user.username);
    res.json({ statuses });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/statuses', async (req, res) => {
  try {
    const content = (req.body.content || '').trim();
    const mediaData = req.body.mediaData || null;
    if (!content && !mediaData) {
      return res.status(400).json({ error: 'Status text or media is required.' });
    }

    const me = await db.findUser(req.user.username);
    const status = await db.createStatus({
      username: req.user.username,
      displayName: req.body.displayName || me?.display_name || req.user.displayName,
      content,
      bgTheme: req.body.bgTheme || req.body.bg_theme || 'emerald',
      mediaType: req.body.mediaType || 'text',
      mediaData,
      durationHours: req.body.durationHours || 24,
      isPinned: Boolean(req.body.isPinned),
      privacy: req.body.privacy || 'everyone',
      excludedUsers: req.body.excludedUsers || [],
      blockScreenshots: Boolean(req.body.blockScreenshots)
    });

    const io = req.app.get('io');
    if (io) {
      io.emit('status_added', status);
      io.emit('statuses_updated', { action: 'created', id: status.id, by: req.user.username });
    }

    res.status(201).json({ status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/statuses/:id/view', async (req, res) => {
  try {
    if (!req.body?.stealth) {
      await db.markStatusViewed(req.params.id, req.user.username);
      const io = req.app.get('io');
      if (io) {
        io.emit('statuses_updated', { action: 'viewed', id: Number(req.params.id) });
      }
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/statuses/:id', async (req, res) => {
  try {
    await db.deleteStatus(req.params.id, req.user.username);
    const io = req.app.get('io');
    if (io) {
      io.emit('statuses_updated', { action: 'deleted', id: Number(req.params.id) });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 6: Automated Tiered Reporting (User / Group / Room) ---
router.post('/reports', async (req, res) => {
  try {
    const { targetType, targetId, targetLabel, category, details, packetId } = req.body;
    const result = await db.createReport({
      reporterUsername: req.user.username,
      targetType,
      targetId,
      targetLabel,
      category,
      details,
      packetId
    });

    const revokeUser = req.app.get('revokeUser');
    if (
      targetType === 'user' &&
      (result.autoAction === 'QUARANTINED_CRITICAL' ||
        result.autoAction === 'AUTO_SUSPENDED_5_REPORTS') &&
      typeof revokeUser === 'function'
    ) {
      revokeUser(String(targetId).trim().toLowerCase());
    }

    const io = req.app.get('io');
    if (io) {
      io.to('admin:soc').emit('reports_updated', {
        report: result.report,
        autoAction: result.autoAction
      });
    }

    const message =
      result.autoAction === 'QUARANTINED_CRITICAL'
        ? 'Critical report verified and account placed in immediate quarantine.'
        : result.autoAction === 'AUTO_SUSPENDED_5_REPORTS'
        ? 'Report recorded. Threshold (5+) reached — account automatically suspended.'
        : result.autoAction === 'FLAGGED_UNVERIFIED_CRITICAL'
        ? 'Critical report flagged for urgent Admin review.'
        : `Report submitted (${result.uniqueCount}/5 toward automated action).`;

    res.status(201).json({
      ok: true,
      message,
      autoAction: result.autoAction,
      uniqueCount: result.uniqueCount
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;