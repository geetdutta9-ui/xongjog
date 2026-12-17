const express = require('express');
const db = require('../config/db');
const { requireAuth } = require('../middleware/auth');
const { pubKey } = require('../utils/push');

const router = express.Router();

router.get('/vapid-public-key', (_req, res) => {
  res.json({ publicKey: pubKey });
});

router.post('/subscribe', requireAuth, async (req, res) => {
  try {
    await db.savePushSubscription(req.user.username, req.body.subscription);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/', requireAuth, async (req, res) => {
  try {
    const notifications = await db.getNotifications(req.user.username);
    res.json({ notifications });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/read-all', requireAuth, async (req, res) => {
  try {
    await db.markAllNotificationsRead(req.user.username);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/clear-all', requireAuth, async (req, res) => {
  try {
    await db.clearAllNotifications(req.user.username);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/:id', requireAuth, async (req, res) => {
  try {
    await db.deleteNotification(req.params.id, req.user.username);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;