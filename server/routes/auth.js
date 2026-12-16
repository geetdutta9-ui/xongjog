/**
- FILE: server/routes/auth.js
- PURPOSE: Xongjog Registration, Login, Live OTP Verification & Forgot Password —
-          Brevo HTTPS API (Render-safe) + SMTP Fallback, PBKDF2 Password Hashing & Zero-Knowledge Vault.
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../config/db');
const { signToken, requireAuth } = require('../middleware/auth');

let nodemailer = null;
try {
  nodemailer = require('nodemailer');
} catch {
  nodemailer = null;
}

const router = express.Router();

// In-memory 5-minute OTP stores
const otpStore = new Map();      // registration: email -> { code, expiresAt }
const resetOtpStore = new Map(); // password reset: email -> { code, username, expiresAt }

function createMailer() {
  if (!nodemailer) return null;

  const host = (process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const user = (process.env.SMTP_USER || process.env.SMTP_EMAIL || '').trim();
  const pass = (process.env.SMTP_PASS || process.env.SMTP_APP_PASSWORD || '').trim();
  const fromEmail = (process.env.SMTP_FROM_EMAIL || process.env.SMTP_EMAIL || '').trim();

  if (!user || !pass || !fromEmail) return null;

  if (host) {
    return {
      fromEmail,
      transporter: nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        auth: { user, pass }
      })
    };
  }

  return {
    fromEmail,
    transporter: nodemailer.createTransport({
      service: 'gmail',
      auth: { user, pass }
    })
  };
}

// Sends email via Brevo HTTPS API (port 443 — works on Render Free & Local),
// with automatic fallback to SMTP if BREVO_API_KEY is not set.
async function sendEmail({ to, subject, html }) {
  const brevoApiKey = (process.env.BREVO_API_KEY || '').trim();
  const fromEmail = (process.env.SMTP_FROM_EMAIL || process.env.SMTP_EMAIL || 'duttageetartha7@gmail.com').trim();

  if (brevoApiKey) {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'api-key': brevoApiKey,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        sender: { name: 'Xongjog Security', email: fromEmail },
        to: [{ email: to }],
        subject,
        htmlContent: html
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Brevo API error (${response.status}): ${errText}`);
    }
    return 'brevo-api';
  }

  const mailer = createMailer();
  if (mailer) {
    await mailer.transporter.sendMail({
      from: `"Xongjog Security" <${mailer.fromEmail}>`,
      to,
      subject,
      html
    });
    return 'smtp';
  }

  return null;
}

function maskEmail(email) {
  const [local, domain] = email.split('@');
  if (!local || !domain) return email;
  const shown = local.slice(0, 2);
  return `${shown}${'*'.repeat(Math.max(2, local.length - 2))}@${domain}`;
}

// --- SECTION 1: Send 6-Digit Registration OTP ---
router.post('/send-otp', async (req, res) => {
  try {
    const cleanEmail = (req.body.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    if (typeof db.findUserByEmail === 'function') {
      const existing = await db.findUserByEmail(cleanEmail);
      if (existing) {
        return res.status(400).json({ error: 'An account with this email already exists.' });
      }
    }

    const code = String(crypto.randomInt(100000, 999999));
    otpStore.set(cleanEmail, {
      code,
      expiresAt: Date.now() + 5 * 60 * 1000
    });

    const delivery = await sendEmail({
      to: cleanEmail,
      subject: `${code} is your Xongjog verification code`,
      html: `
        <div style="font-family:system-ui,sans-serif;max-width:440px;margin:0 auto;padding:24px;background:#0b0c10;color:#f4f4f5;border-radius:16px;border:1px solid #27272a;">
          <h2 style="margin:0 0 8px;color:#ffffff;">Xongjog • সংযোগ</h2>
          <p style="margin:0 0 20px;color:#a1a1aa;font-size:14px;">Use this 6-digit code to verify your email and activate your encrypted vault:</p>
          <div style="font-size:32px;font-weight:800;letter-spacing:8px;text-align:center;padding:16px;background:#18181b;border-radius:12px;color:#38bdf8;">${code}</div>
          <p style="margin:18px 0 0;color:#71717a;font-size:12px;">This code expires in 5 minutes. If you didn't request this, you can safely ignore this email.</p>
        </div>
      `
    });

    if (delivery) {
      return res.json({
        ok: true,
        delivery,
        message: `Verification code sent to ${cleanEmail}.`
      });
    }

    console.log('----------------------------------------------------------');
    console.log(`  [XONGJOG SIGNUP OTP] ${cleanEmail}  -->  ${code}  (5 min)`);
    console.log('----------------------------------------------------------');

    return res.json({
      ok: true,
      delivery: 'terminal',
      message: 'OTP generated! Check your server terminal.'
    });
  } catch (err) {
    res.status(500).json({ error: `Could not send OTP: ${err.message}` });
  }
});

// --- SECTION 2: Live 6-Digit OTP Check ---
router.post('/verify-otp', (req, res) => {
  const purpose = req.body.purpose === 'reset' ? 'reset' : 'register';
  const cleanEmail = (req.body.email || '').trim().toLowerCase();
  const cleanOtp = String(req.body.otp || '').trim();

  if (!cleanEmail || !/^\d{6}$/.test(cleanOtp)) {
    return res.status(400).json({ valid: false, message: 'Enter a 6-digit OTP code.' });
  }

  const store = purpose === 'reset' ? resetOtpStore : otpStore;
  const record = store.get(cleanEmail);

  if (!record) {
    return res.status(400).json({ valid: false, message: 'No active OTP found. Click Send OTP.' });
  }
  if (Date.now() > record.expiresAt) {
    store.delete(cleanEmail);
    return res.status(400).json({ valid: false, message: 'OTP expired. Click Resend for a new code.' });
  }
  if (record.code !== cleanOtp) {
    return res.status(400).json({ valid: false, message: 'Wrong OTP. Please check and try again.' });
  }

  return res.json({ valid: true, message: 'Verified' });
});

// --- SECTION 3: Register New Xongjog Account + Store Encrypted RSA Key Vault ---
router.post('/register', async (req, res) => {
  try {
    const {
      username,
      displayName,
      email,
      otp,
      password,
      rsaEncPub,
      rsaSignPub,
      encryptedVault,
      vaultIv,
      vaultSalt
    } = req.body;

    const cleanUser = (username || '').trim().toLowerCase().replace(/^@/, '');
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanOtp = String(otp || '').trim();

    if (!/^[a-z0-9_]{3,30}$/.test(cleanUser)) {
      return res.status(400).json({
        error: 'Xongjog ID must be 3–30 characters (letters, numbers, underscores only).'
      });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'A valid email address is required.' });
    }

    const record = otpStore.get(cleanEmail);
    if (!record || record.code !== cleanOtp) {
      return res.status(400).json({ error: 'Wrong 6-digit OTP code. Please check and try again.' });
    }
    if (Date.now() > record.expiresAt) {
      otpStore.delete(cleanEmail);
      return res.status(400).json({ error: 'OTP has expired. Please request a new code.' });
    }

    if (!password || password.length < 4) {
      return res.status(400).json({ error: 'Password must be at least 4 characters.' });
    }
    if (!rsaEncPub || !rsaSignPub || !encryptedVault) {
      return res.status(400).json({ error: 'Client-side RSA-2048 keys and encrypted vault are required.' });
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = db.hashPassword(password, salt);

    const user = await db.createUser({
      username: cleanUser,
      displayName: (displayName || cleanUser).trim(),
      email: cleanEmail,
      passwordHash,
      salt,
      role: 'user',
      rsaEncPub,
      rsaSignPub,
      encryptedVault,
      vaultIv,
      vaultSalt
    });

    otpStore.delete(cleanEmail);

    await db.logEvent({
      eventType: 'USER_REGISTERED',
      actor: cleanUser,
      details: `Registered Xongjog ID @${cleanUser} (${cleanEmail}) with client-encrypted RSA-2048 Vault.`
    });

    const token = signToken({
      username: user.username,
      displayName: user.display_name,
      role: user.role
    });

    res.status(201).json({
      token,
      user: {
        username: user.username,
        displayName: user.display_name,
        email: user.email || cleanEmail,
        bio: user.bio,
        role: user.role,
        rsaEncPub: user.rsa_enc_pub,
        rsaSignPub: user.rsa_sign_pub,
        encryptedVault: user.encrypted_vault,
        vaultIv: user.vault_iv,
        vaultSalt: user.vault_salt
      }
    });
  } catch (err) {
    const msg =
      err.message.toLowerCase().includes('unique') || err.message.includes('taken')
        ? 'That Xongjog ID or email is already taken.'
        : err.message;
    res.status(400).json({ error: msg });
  }
});

// --- SECTION 4: Forgot Password — Send 6-Digit Reset OTP ---
router.post('/forgot-password/send-otp', async (req, res) => {
  try {
    const rawIdentifier = (req.body.identifier || '').trim().toLowerCase().replace(/^@/, '');
    if (!rawIdentifier) {
      return res.status(400).json({ error: 'Enter your registered email or Xongjog ID.' });
    }

    let user = null;
    if (rawIdentifier.includes('@')) {
      user = await db.findUserByEmail(rawIdentifier);
    } else {
      user = await db.findUser(rawIdentifier);
    }

    if (!user || user.role === 'admin') {
      return res.status(404).json({ error: 'No Xongjog account found with that ID or email.' });
    }
    if (user.is_banned) {
      return res.status(403).json({ error: 'Account suspended by Security Administrator.' });
    }
    if (!user.email) {
      return res.status(400).json({
        error: 'This account does not have a recovery email linked.'
      });
    }

    const targetEmail = user.email.trim().toLowerCase();
    const code = String(crypto.randomInt(100000, 999999));
    resetOtpStore.set(targetEmail, {
      code,
      username: user.username,
      expiresAt: Date.now() + 5 * 60 * 1000
    });

    const delivery = await sendEmail({
      to: targetEmail,
      subject: `${code} is your Xongjog password reset code`,
      html: `
        <div style="font-family:system-ui,sans-serif;max-width:440px;margin:0 auto;padding:24px;background:#0b0c10;color:#f4f4f5;border-radius:16px;border:1px solid #27272a;">
          <h2 style="margin:0 0 8px;color:#ffffff;">Xongjog • Password Reset</h2>
          <p style="margin:0 0 20px;color:#a1a1aa;font-size:14px;">Enter this 6-digit code to reset the password for <strong style="color:#ffffff;">@${user.username}</strong>:</p>
          <div style="font-size:32px;font-weight:800;letter-spacing:8px;text-align:center;padding:16px;background:#18181b;border-radius:12px;color:#38bdf8;">${code}</div>
          <p style="margin:18px 0 0;color:#71717a;font-size:12px;">This code expires in 5 minutes. If you didn't request a password reset, ignore this email.</p>
        </div>
      `
    });

    if (delivery) {
      return res.json({
        ok: true,
        resolvedEmail: targetEmail,
        message: `6-digit reset code sent to ${maskEmail(targetEmail)}.`
      });
    }

    console.log('----------------------------------------------------------');
    console.log(`  [XONGJOG RESET OTP] @${user.username} (${targetEmail})  -->  ${code}`);
    console.log('----------------------------------------------------------');

    return res.json({
      ok: true,
      resolvedEmail: targetEmail,
      message: 'Reset OTP generated! Check your server terminal.'
    });
  } catch (err) {
    res.status(500).json({ error: `Could not send reset OTP: ${err.message}` });
  }
});

// --- SECTION 5: Forgot Password — Verify OTP & Rotate Key Vault ---
router.post('/forgot-password/reset', async (req, res) => {
  try {
    const {
      resolvedEmail,
      otp,
      newPassword,
      rsaEncPub,
      rsaSignPub,
      encryptedVault,
      vaultIv,
      vaultSalt
    } = req.body;

    const cleanEmail = (resolvedEmail || '').trim().toLowerCase();
    const cleanOtp = String(otp || '').trim();

    const record = resetOtpStore.get(cleanEmail);
    if (!record || record.code !== cleanOtp) {
      return res.status(400).json({ error: 'Wrong 6-digit OTP code. Please check and try again.' });
    }
    if (Date.now() > record.expiresAt) {
      resetOtpStore.delete(cleanEmail);
      return res.status(400).json({ error: 'Reset OTP has expired. Please request a new code.' });
    }
    if (!newPassword || newPassword.length < 4) {
      return res.status(400).json({ error: 'New password must be at least 4 characters.' });
    }
    if (!rsaEncPub || !rsaSignPub || !encryptedVault) {
      return res.status(400).json({ error: 'Fresh client-side RSA-2048 vault is required.' });
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = db.hashPassword(newPassword, salt);

    const updated = await db.resetUserPasswordAndVault(record.username, {
      passwordHash,
      salt,
      rsaEncPub,
      rsaSignPub,
      encryptedVault,
      vaultIv,
      vaultSalt
    });

    if (!updated) {
      return res.status(404).json({ error: 'Unable to update account credentials.' });
    }

    resetOtpStore.delete(cleanEmail);

    await db.logEvent({
      eventType: 'PASSWORD_RESET',
      actor: updated.username,
      details: `Reset password and rotated RSA-2048 key vault for @${updated.username}.`
    });

    const token = signToken({
      username: updated.username,
      displayName: updated.display_name,
      role: updated.role
    });

    res.json({
      token,
      user: {
        username: updated.username,
        displayName: updated.display_name,
        email: updated.email || cleanEmail,
        bio: updated.bio,
        role: updated.role,
        rsaEncPub: updated.rsa_enc_pub,
        rsaSignPub: updated.rsa_sign_pub,
        encryptedVault: updated.encrypted_vault,
        vaultIv: updated.vault_iv,
        vaultSalt: updated.vault_salt
      }
    });
  } catch (err) {
    res.status(500).json({ error: `Password reset failed: ${err.message}` });
  }
});

// --- SECTION 6: Login (Admin Env Check + Xongjog ID or Email) ---
router.post('/login', async (req, res) => {
  try {
    const rawIdentifier = (req.body.username || '').trim().toLowerCase().replace(/^@/, '');
    const password = req.body.password || '';

    // 1. Direct Environment-Variable Admin Login
    const envAdminUser = (process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase();
    const envAdminPass = (process.env.ADMIN_PASSWORD || '').trim();
    if (envAdminPass && rawIdentifier === envAdminUser && password === envAdminPass) {
      const token = signToken({
        username: envAdminUser,
        displayName: 'Security Admin',
        role: 'admin'
      });
      return res.json({
        token,
        user: {
          username: envAdminUser,
          displayName: 'Security Admin',
          email: null,
          bio: 'Xongjog SOC Administrator',
          role: 'admin'
        }
      });
    }

    // 2. Standard User Login from PostgreSQL
    let user = await db.findUser(rawIdentifier);
    if (!user && rawIdentifier.includes('@') && typeof db.findUserByEmail === 'function') {
      user = await db.findUserByEmail(rawIdentifier);
    }

    if (!user) return res.status(401).json({ error: 'Invalid Xongjog ID or password.' });
    if (user.is_banned) {
      return res.status(403).json({ error: 'Account suspended by Security Administrator.' });
    }

    const candidateHash = db.hashPassword(password, user.salt);
    if (candidateHash !== user.password_hash) {
      return res.status(401).json({ error: 'Invalid Xongjog ID or password.' });
    }

    await db.touchLastSeen(user.username);

    const token = signToken({
      username: user.username,
      displayName: user.display_name,
      role: user.role
    });

    res.json({
      token,
      user: {
        username: user.username,
        displayName: user.display_name,
        email: user.email || null,
        bio: user.bio,
        role: user.role,
        rsaEncPub: user.rsa_enc_pub,
        rsaSignPub: user.rsa_sign_pub,
        encryptedVault: user.encrypted_vault,
        vaultIv: user.vault_iv,
        vaultSalt: user.vault_salt
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SECTION 7: Fetch Current Authenticated Profile ---
router.get('/me', requireAuth, async (req, res) => {
  if (req.user.role === 'admin') {
    return res.json({
      username: req.user.username,
      displayName: req.user.displayName || 'Security Admin',
      email: null,
      role: 'admin'
    });
  }

  const user = await db.findUser(req.user.username);
  if (!user || user.is_banned) return res.status(401).json({ error: 'Account unavailable.' });
  res.json({
    username: user.username,
    displayName: user.display_name,
    email: user.email || null,
    role: user.role,
    rsaEncPub: user.rsa_enc_pub,
    rsaSignPub: user.rsa_sign_pub
  });
});

module.exports = router;