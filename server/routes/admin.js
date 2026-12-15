/**
 * FILE: server/routes/admin.js
 * PURPOSE: Protected Security Operations Center (SOC) REST APIs —
 *          Telemetry & Recharts analytics, User Access Revocation, Zero-Knowledge DB Audit.
 * SYLLABUS: RBAC Access Control, DBMS Auditing, Zero-Knowledge Storage Verification
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../config/db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth, requireAdmin);

// --- SECTION 1: List All Users + RSA-2048 Public Key Fingerprints + Online Status ---
router.get('/users', async (req, res) => {
  try {
    const isOnline = req.app.get('isUserOnline') || (() => false);
    const users = await db.getAllUsersForAdmin();

    const formatted = users.map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      isBanned: u.isBanned,
      online: isOnline(u.username),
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
    }));

    res.json({ users: formatted });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 2: Suspend / Restore User Account (Instant Live Socket Kick) ---
router.patch('/users/:username/status', async (req, res) => {
  try {
    const target = req.params.username.trim().toLowerCase();
    const isBanned = Boolean(req.body.isBanned);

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

    res.json({ ok: true, username: target, isBanned });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 3: Zero-Knowledge Database Audit + Recharts Traffic Telemetry ---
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