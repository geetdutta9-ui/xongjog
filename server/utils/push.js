const webpush = require('web-push');
const db = require('../config/db');

const pubKey = process.env.VAPID_PUBLIC_KEY || '';
const privKey = process.env.VAPID_PRIVATE_KEY || '';
const subject = process.env.VAPID_SUBJECT || 'mailto:admin@xongjog.app';

const pushEnabled = Boolean(pubKey && privKey);
if (pushEnabled) {
  webpush.setVapidDetails(subject, pubKey, privKey);
}

async function sendPushToUser(targetUsername, payload) {
  if (!pushEnabled) return;
  const subs = await db.getPushSubscriptions(targetUsername);
  if (!subs.length) return;

  const body = JSON.stringify(payload);
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth }
          },
          body
        );
      } catch (err) {
        // Remove expired or revoked subscriptions
        if (err.statusCode === 404 || err.statusCode === 410) {
          await db.deletePushSubscription(sub.endpoint);
        }
      }
    })
  );
}

module.exports = { pushEnabled, pubKey, sendPushToUser };