/**
 * FILE: server/routes/auth.js
 * PURPOSE: Registration & Login with Salted PBKDF2 Password Hashing and
 *          Zero-Knowledge Encrypted Private Key Vault backup.
 * SYLLABUS: Authentication, Key Management, Zero-Knowledge Cloud Architecture
 */

const express = require('express');
const crypto = require('crypto');
const db = require('../config/db');
const { signToken, requireAuth } = require('../middleware/auth');

const router = express.Router();

// --- SECTION 1: Register New Account + Store Encrypted RSA Key Vault ---
router.post('/register', async (req, res) => {
  try {
    const {
      username,
      displayName,
      password,
      rsaEncPub,
      rsaSignPub,
      encryptedVault,
      vaultIv,
      vaultSalt
    } = req.body;

    const cleanUser = (username || '').trim().toLowerCase();
    if (!/^[a-z0-9_]{3,30}$/.test(cleanUser)) {
      return res.status(400).json({
        error: 'Username must be 3–30 characters (letters, numbers, underscores only).'
      });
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
      passwordHash,
      salt,
      role: 'user',
      rsaEncPub,
      rsaSignPub,
      encryptedVault,
      vaultIv,
      vaultSalt
    });

    await db.logEvent({
      eventType: 'USER_REGISTERED',
      actor: cleanUser,
      details: `Registered @${cleanUser} with client-encrypted RSA-2048 Key Vault.`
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
    const msg = err.message.toLowerCase().includes('unique') || err.message.includes('taken')
      ? 'That @username is already taken.'
      : err.message;
    res.status(400).json({ error: msg });
  }
});

// --- SECTION 2: Login (User or Admin) & Return Encrypted Vault for Local Unlock ---
router.post('/login', async (req, res) => {
  try {
    const cleanUser = (req.body.username || '').trim().toLowerCase();
    const password = req.body.password || '';

    const user = await db.findUser(cleanUser);
    if (!user) return res.status(401).json({ error: 'Invalid username or password.' });
    if (user.is_banned) {
      return res.status(403).json({ error: 'Account suspended by Security Administrator.' });
    }

    const candidateHash = db.hashPassword(password, user.salt);
    if (candidateHash !== user.password_hash) {
      return res.status(401).json({ error: 'Invalid username or password.' });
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

// --- SECTION 3: Fetch Current Authenticated Profile ---
router.get('/me', requireAuth, async (req, res) => {
  const user = await db.findUser(req.user.username);
  if (!user || user.is_banned) return res.status(401).json({ error: 'Account unavailable.' });
  res.json({
    username: user.username,
    displayName: user.display_name,
    role: user.role,
    rsaEncPub: user.rsa_enc_pub,
    rsaSignPub: user.rsa_sign_pub
  });
});

module.exports = router;