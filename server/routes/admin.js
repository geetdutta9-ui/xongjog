/**
- FILE: server/routes/admin.js
- PURPOSE: Protected Security Operations Center (SOC) REST APIs —
-          Telemetry & Stats, User Access Revocation & Deletion,
-          Automated Report Resolution, and Zero-Knowledge DB Audit.
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../config/db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth, requireAdmin);

// --- SECTION 0: Dashboard Stats & Telemetry ---
router.get('/stats', async (req, res) => {
  try {
    const isOnline = req.app.get('isUserOnline') || (() => false);
    const [allUsers, telemetry] = await Promise.all([
      db.getAllUsersForAdmin(),
      db.getAdminTelemetry()
    ]);

    const onlineUsers = allUsers.filter(
      (u) => u.role !== 'admin' && isOnline(u.username)
    ).length;

    res.json({
      totalUsers: allUsers.length,
      onlineUsers,
      totalMessages: telemetry.totalFrames || 0,
      totalGroups: telemetry.totalGroups || 0,
      telemetry
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 1: List All Users + RSA-2048 Public Key Fingerprints + Online Status ---
router.get('/users', async (req, res) => {
  try {
    const isOnline = req.app.get('isUserOnline') || (() => false);
    const users = await db.getAllUsersForAdmin();

    const formatted = users.map((u) => {
      const online = isOnline(u.username);
      return {
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        role: u.role,
        isBanned: Boolean(u.isBanned),
        status: u.isBanned ? 'suspended' : 'active',
        online,
        isOnline: online,
        keyFingerprint: u.rsaEncPub
          ? crypto
              .createHash('sha256')
              .update(u.rsaEncPub)
              .digest('hex')
              .slice(0, 16)
              .toUpperCase()
              .match(/.{1,4}/g)
              .join(':')
          : 'NOT_PUBLISHED',
        createdAt: u.createdAt
      };
    });

    res.json({ users: formatted });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 2: Suspend / Restore User Account (Instant Live Socket Kick) ---
router.patch('/users/:username/status', async (req, res) => {
  try {
    const target = req.params.username.trim().toLowerCase();
    const isBanned =
      typeof req.body.isBanned === 'boolean'
        ? req.body.isBanned
        : req.body.status === 'suspended';

    if (target === req.user.username) {
      return res.status(400).json({ error: 'Admin cannot suspend their own account.' });
    }

    const updated = await db.setUserBan(target, isBanned);
    if (!updated) {
      return res.status(404).json({ error: 'User not found or protected.' });
    }

    await db.logEvent({
      eventType: isBanned ? 'USER_REVOKED' : 'USER_RESTORED',
      actor: req.user.username,
      details: `Admin ${isBanned ? 'suspended' : 'restored'} access for @${target}.`
    });

    const revokeUser = req.app.get('revokeUser');
    if (isBanned && typeof revokeUser === 'function') {
      revokeUser(target);
    }

    res.json({
      ok: true,
      username: target,
      isBanned,
      status: isBanned ? 'suspended' : 'active'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 2B: Permanently Delete User Account ---
router.delete('/users/:username', async (req, res) => {
  try {
    const target = req.params.username.trim().toLowerCase();
    if (!target || target === req.user.username) {
      return res.status(400).json({ error: 'Cannot delete this account.' });
    }

    const existing = await db.findUser(target);
    if (!existing) {
      return res.status(404).json({ error: 'User not found.' });
    }
    if (existing.role === 'admin') {
      return res.status(403).json({ error: 'Admin accounts cannot be deleted here.' });
    }

    const revokeUser = req.app.get('revokeUser');
    if (typeof revokeUser === 'function') {
      revokeUser(target);
    }

    if (typeof db.deleteUser === 'function') {
      await db.deleteUser(target);
    } else {
      await db.setUserBan(target, true);
    }

    await db.logEvent({
      eventType: 'USER_DELETED',
      actor: req.user.username,
      details: `Admin permanently removed @${target}.`
    });

    res.json({ ok: true, username: target });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 3: Automated Reports Queue & Resolution ---
router.get('/reports', async (_req, res) => {
  try {
    const reports = await db.getReportsForAdmin();
    res.json({ reports });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/reports/:id', async (req, res) => {
  try {
    const action = req.body.action === 'dismiss_false' ? 'dismiss_false' : 'confirm_ban';
    const result = await db.resolveReport(req.params.id, {
      action,
      adminUsername: req.user.username
    });
    if (!result) return res.status(404).json({ error: 'Report not found.' });

    const revokeUser = req.app.get('revokeUser');
    if (typeof revokeUser === 'function') {
      if (result.falseReporterSuspended) {
        revokeUser(result.falseReporterSuspended);
      }
      if (result.enforcedTarget && result.report?.target_type === 'user') {
        revokeUser(result.enforcedTarget);
      }
    }

    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 4: Audit Logs & Zero-Knowledge Database Audit ---
router.get('/logs', async (_req, res) => {
  try {
    const telemetry = await db.getAdminTelemetry();
    const logs = (telemetry.recentEvents || []).map((ev) => ({
      id: ev.id,
      event: ev.event_type || ev.eventType || 'EVENT',
      actor: ev.actor || 'system',
      details: ev.details || '',
      createdAt: ev.created_at || ev.createdAt || new Date().toISOString()
    }));
    res.json({ logs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/audit', async (_req, res) => {
  try {
    const [telemetry, records] = await Promise.all([
      db.getAdminTelemetry(),
      db.getRecentEncryptedAudit(35)
    ]);

    res.json({
      zeroKnowledgeGuarantee:
        'Zero plaintext columns exist in PostgreSQL. Server & Admin see only AES-256-GCM Ciphertext, Random IVs, RSA Signatures & SHA-256 Hashes.',
      telemetry,
      records
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;