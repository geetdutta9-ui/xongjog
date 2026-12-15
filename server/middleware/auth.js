/**
 * FILE: server/middleware/auth.js
 * PURPOSE: Stateless HMAC-SHA256 Token signing/verification & Admin RBAC Middleware.
 * SYLLABUS: Network Security (HMAC Authentication, Constant-Time Comparison, RBAC)
 */

const crypto = require('crypto');

const SECRET = process.env.TOKEN_SECRET || 'cipherwire_pro_dev_secret';

// --- SECTION 1: Sign Token (base64urlPayload.hmacSha256Signature) ---
function signToken({ username, displayName, role }) {
  const payload = {
    username,
    displayName: displayName || username,
    role,
    exp: Date.now() + 1000 * 60 * 60 * 24 // 24-hour validity
  };

  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

// --- SECTION 2: Verify Token Integrity & Expiry ---
function verifyToken(token) {
  if (!token || !token.includes('.')) return null;

  const [encoded, receivedSig] = token.split('.');
  const expectedSig = crypto.createHmac('sha256', SECRET).update(encoded).digest('base64url');

  const a = Buffer.from(receivedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (Date.now() > decoded.exp) return null;
    return decoded;
  } catch {
    return null;
  }
}

// --- SECTION 3: Express Guards ---
function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  const user = verifyToken(token);

  if (!user) {
    return res.status(401).json({ error: 'Session expired or unauthorized. Please sign in.' });
  }
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Forbidden: Security Administrator role required.' });
  }
  next();
}

module.exports = { signToken, verifyToken, requireAuth, requireAdmin };