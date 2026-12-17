/**
 * FILE: server/config/db.js
 * PURPOSE: Normalized PostgreSQL Schema + Query Layer (Neon/Railway Cloud Postgres)
 *          with Persistent Local JSON Store fallback, Tiered Automated Moderation,
 *          and Notifications / Web Push Subscriptions.
 */

const { Pool } = require('pg');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_GROUP_MEMBERS = 3000;
const STANDARD_REPORT_THRESHOLD = 5;
const usePostgres = Boolean(process.env.DATABASE_URL);
let pool = null;

const DATA_DIR = path.join(__dirname, '../data');
const STORE_FILE = path.join(DATA_DIR, 'local-store.json');

const mem = {
  users: new Map(),
  contacts: new Map(),
  messages: [],
  groups: new Map(),
  groupMembers: [],
  groupRequests: [],
  channels: new Map(),
  statuses: [],
  reports: [],
  events: [],
  notifications: [],
  pushSubscriptions: [],
  seq: { user: 1, msg: 1, grp: 1, ch: 1, post: 1, st: 1, rpt: 1, ev: 1, notif: 1 }
};

function serializeMap(map) {
  return Array.from(map.entries());
}

function hydrateMap(map, entries) {
  map.clear();
  if (!Array.isArray(entries)) return;
  for (const [k, v] of entries) {
    map.set(k, v);
  }
}

function saveToDisk() {
  if (usePostgres) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const payload = {
      users: serializeMap(mem.users),
      contacts: Array.from(mem.contacts.entries()).map(([k, set]) => [k, Array.from(set)]),
      messages: mem.messages,
      groups: serializeMap(mem.groups),
      groupMembers: mem.groupMembers,
      groupRequests: mem.groupRequests,
      channels: serializeMap(mem.channels),
      statuses: mem.statuses,
      reports: mem.reports,
      events: mem.events,
      notifications: mem.notifications,
      pushSubscriptions: mem.pushSubscriptions,
      seq: mem.seq
    };
    fs.writeFileSync(STORE_FILE, JSON.stringify(payload, null, 2), 'utf8');
  } catch (err) {
    console.error('[DB] Failed saving local store:', err.message);
  }
}

function loadFromDisk() {
  if (usePostgres) return;
  try {
    if (!fs.existsSync(STORE_FILE)) return;
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const data = JSON.parse(raw);
    hydrateMap(mem.users, data.users);
    mem.contacts.clear();
    if (Array.isArray(data.contacts)) {
      for (const [k, arr] of data.contacts) {
        mem.contacts.set(k, new Set(Array.isArray(arr) ? arr : []));
      }
    }
    if (Array.isArray(data.messages)) mem.messages = data.messages;
    hydrateMap(mem.groups, data.groups);
    if (Array.isArray(data.groupMembers)) mem.groupMembers = data.groupMembers;
    if (Array.isArray(data.groupRequests)) mem.groupRequests = data.groupRequests;
    hydrateMap(mem.channels, data.channels);
    if (Array.isArray(data.statuses)) mem.statuses = data.statuses;
    if (Array.isArray(data.reports)) mem.reports = data.reports;
    if (Array.isArray(data.events)) mem.events = data.events;
    if (Array.isArray(data.notifications)) mem.notifications = data.notifications;
    if (Array.isArray(data.pushSubscriptions)) mem.pushSubscriptions = data.pushSubscriptions;
    if (data.seq && typeof data.seq === 'object') {
      mem.seq = { ...mem.seq, ...data.seq };
    }
    console.log('[DB] Loaded persistent local store from server/data/local-store.json');
  } catch (err) {
    console.error('[DB] Failed loading local store:', err.message);
  }
}

if (usePostgres) {
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
  });
}

// --- SECTION 1: Salted PBKDF2-SHA256 Password Hashing ---
function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex');
}

// --- SECTION 2: Initialize Normalized Tables ---
async function initDB() {
  if (usePostgres) {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(40) UNIQUE NOT NULL,
        display_name VARCHAR(80) NOT NULL,
        email VARCHAR(120) UNIQUE,
        bio VARCHAR(160) DEFAULT 'Available on Xongjog E2EE',
        avatar_data TEXT,
        password_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        role VARCHAR(20) NOT NULL DEFAULT 'user',
        is_banned BOOLEAN NOT NULL DEFAULT FALSE,
        rsa_enc_pub TEXT,
        rsa_sign_pub TEXT,
        encrypted_vault TEXT,
        vault_iv TEXT,
        vault_salt TEXT,
        last_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(120) UNIQUE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_data TEXT;

      CREATE TABLE IF NOT EXISTS contacts (
        owner_username VARCHAR(40) NOT NULL,
        contact_username VARCHAR(40) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (owner_username, contact_username)
      );

      CREATE TABLE IF NOT EXISTS groups (
        id SERIAL PRIMARY KEY,
        name VARCHAR(80) NOT NULL,
        description VARCHAR(160) DEFAULT 'End-to-End Encrypted Group',
        created_by VARCHAR(40) NOT NULL,
        require_admin_approval BOOLEAN NOT NULL DEFAULT FALSE,
        admin_only_messaging BOOLEAN NOT NULL DEFAULT FALSE,
        allow_members_to_add BOOLEAN NOT NULL DEFAULT TRUE,
        allow_members_to_edit BOOLEAN NOT NULL DEFAULT FALSE,
        is_searchable BOOLEAN NOT NULL DEFAULT TRUE,
        max_members INT NOT NULL DEFAULT 3000,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      ALTER TABLE groups ADD COLUMN IF NOT EXISTS require_admin_approval BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE groups ADD COLUMN IF NOT EXISTS admin_only_messaging BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE groups ADD COLUMN IF NOT EXISTS allow_members_to_add BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE groups ADD COLUMN IF NOT EXISTS allow_members_to_edit BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE groups ADD COLUMN IF NOT EXISTS is_searchable BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE groups ADD COLUMN IF NOT EXISTS max_members INT NOT NULL DEFAULT 3000;

      CREATE TABLE IF NOT EXISTS group_members (
        group_id INT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        username VARCHAR(40) NOT NULL,
        role VARCHAR(20) DEFAULT 'member',
        wrapped_group_key TEXT NOT NULL,
        joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (group_id, username)
      );

      CREATE TABLE IF NOT EXISTS group_join_requests (
        group_id INT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        username VARCHAR(40) NOT NULL,
        invited_by VARCHAR(40) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (group_id, username)
      );

      CREATE TABLE IF NOT EXISTS messages (
        id SERIAL PRIMARY KEY,
        packet_id VARCHAR(80) NOT NULL,
        chat_type VARCHAR(16) NOT NULL DEFAULT 'direct',
        room_key VARCHAR(120) NOT NULL,
        sender VARCHAR(40) NOT NULL,
        receiver VARCHAR(40) NOT NULL,
        seq_num INT NOT NULL,
        msg_kind VARCHAR(16) DEFAULT 'text',
        file_name VARCHAR(160),
        iv TEXT NOT NULL,
        ciphertext TEXT NOT NULL,
        wrapped_key_for_receiver TEXT,
        wrapped_key_for_sender TEXT,
        signature TEXT NOT NULL,
        sha256_hash VARCHAR(64) NOT NULL,
        was_tampered BOOLEAN DEFAULT FALSE,
        is_read BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_key, id);

      CREATE TABLE IF NOT EXISTS channels (
        id SERIAL PRIMARY KEY,
        handle VARCHAR(50) UNIQUE NOT NULL,
        name VARCHAR(80) NOT NULL,
        description VARCHAR(200) DEFAULT '',
        owner_username VARCHAR(40) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS channel_posts (
        id SERIAL PRIMARY KEY,
        channel_id INT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        author VARCHAR(40) NOT NULL,
        content TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS statuses (
        id SERIAL PRIMARY KEY,
        username VARCHAR(40) NOT NULL,
        display_name VARCHAR(80) NOT NULL,
        content VARCHAR(280) NOT NULL,
        bg_theme VARCHAR(40) DEFAULT 'indigo',
        media_type VARCHAR(16) DEFAULT 'text',
        media_data TEXT,
        duration_hours INT DEFAULT 24,
        is_pinned BOOLEAN DEFAULT FALSE,
        privacy VARCHAR(20) DEFAULT 'everyone',
        excluded_users TEXT DEFAULT '[]',
        block_screenshots BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP NOT NULL
      );

      ALTER TABLE statuses ADD COLUMN IF NOT EXISTS media_type VARCHAR(16) DEFAULT 'text';
      ALTER TABLE statuses ADD COLUMN IF NOT EXISTS media_data TEXT;
      ALTER TABLE statuses ADD COLUMN IF NOT EXISTS duration_hours INT DEFAULT 24;
      ALTER TABLE statuses ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN DEFAULT FALSE;
      ALTER TABLE statuses ADD COLUMN IF NOT EXISTS privacy VARCHAR(20) DEFAULT 'everyone';
      ALTER TABLE statuses ADD COLUMN IF NOT EXISTS excluded_users TEXT DEFAULT '[]';
      ALTER TABLE statuses ADD COLUMN IF NOT EXISTS block_screenshots BOOLEAN DEFAULT FALSE;

      CREATE TABLE IF NOT EXISTS status_views (
        status_id INT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
        viewer_username VARCHAR(40) NOT NULL,
        viewed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (status_id, viewer_username)
      );

      CREATE TABLE IF NOT EXISTS reports (
        id SERIAL PRIMARY KEY,
        reporter_username VARCHAR(40) NOT NULL,
        target_type VARCHAR(20) NOT NULL,
        target_id VARCHAR(80) NOT NULL,
        target_label VARCHAR(120) DEFAULT '',
        category VARCHAR(40) NOT NULL,
        details TEXT DEFAULT '',
        packet_id VARCHAR(80),
        evidence_verified BOOLEAN NOT NULL DEFAULT FALSE,
        status VARCHAR(24) NOT NULL DEFAULT 'open',
        auto_action VARCHAR(40) DEFAULT 'NONE',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (reporter_username, target_type, target_id)
      );

      CREATE TABLE IF NOT EXISTS security_events (
        id SERIAL PRIMARY KEY,
        event_type VARCHAR(50) NOT NULL,
        actor VARCHAR(50),
        details TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        username VARCHAR(40) NOT NULL,
        type VARCHAR(30) NOT NULL,
        sender VARCHAR(40) NOT NULL,
        sender_display VARCHAR(80) NOT NULL,
        title VARCHAR(120) NOT NULL,
        body TEXT NOT NULL,
        call_type VARCHAR(16),
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(username, id DESC);

      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id SERIAL PRIMARY KEY,
        username VARCHAR(40) NOT NULL,
        endpoint TEXT UNIQUE NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    console.log('[DB] Connected to Cloud PostgreSQL (normalized schema ready).');
  } else {
    console.log('[DB] Local Persistent JSON Mode active (server/data/local-store.json).');
    loadFromDisk();
  }

  const adminUser = (process.env.ADMIN_USERNAME || 'admin').trim();
  const adminPass = process.env.ADMIN_PASSWORD || 'Admin@123';
  if (!(await findUser(adminUser))) {
    const salt = crypto.randomBytes(16).toString('hex');
    await createUser({
      username: adminUser,
      displayName: 'Security Admin',
      passwordHash: hashPassword(adminPass, salt),
      salt,
      role: 'admin'
    });
    console.log(`[DB] Seeded Admin account -> "${adminUser}" / "${adminPass}"`);
  }
  saveToDisk();
}

// --- SECTION 3: Users & Zero-Knowledge Key Vault ---
async function createUser(data) {
  if (!usePostgres) {
    if (mem.users.has(data.username)) throw new Error('Xongjog ID already taken');
    if (data.email && Array.from(mem.users.values()).some((u) => u.email === data.email)) {
      throw new Error('Email already registered');
    }
    const u = {
      id: mem.seq.user++,
      username: data.username,
      display_name: data.displayName || data.username,
      email: data.email || null,
      bio: 'Available on Xongjog E2EE',
      avatar_data: null,
      password_hash: data.passwordHash,
      salt: data.salt,
      role: data.role || 'user',
      is_banned: false,
      rsa_enc_pub: data.rsaEncPub || null,
      rsa_sign_pub: data.rsaSignPub || null,
      encrypted_vault: data.encryptedVault || null,
      vault_iv: data.vaultIv || null,
      vault_salt: data.vaultSalt || null,
      last_seen: new Date().toISOString(),
      created_at: new Date().toISOString()
    };
    mem.users.set(u.username, u);
    saveToDisk();
    return u;
  }

  const { rows } = await pool.query(
    `INSERT INTO users
      (username, display_name, email, password_hash, salt, role, rsa_enc_pub, rsa_sign_pub, encrypted_vault, vault_iv, vault_salt)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [
      data.username,
      data.displayName || data.username,
      data.email || null,
      data.passwordHash,
      data.salt,
      data.role || 'user',
      data.rsaEncPub || null,
      data.rsaSignPub || null,
      data.encryptedVault || null,
      data.vaultIv || null,
      data.vaultSalt || null
    ]
  );
  return rows[0];
}

async function findUser(username) {
  if (!usePostgres) return mem.users.get(username) || null;
  const { rows } = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
  return rows[0] || null;
}

async function findUserByEmail(email) {
  const clean = (email || '').trim().toLowerCase();
  if (!clean) return null;
  if (!usePostgres) {
    return Array.from(mem.users.values()).find((u) => u.email === clean) || null;
  }
  const { rows } = await pool.query('SELECT * FROM users WHERE LOWER(email) = $1', [clean]);
  return rows[0] || null;
}

async function updateUserProfile(username, { displayName, bio, avatarData }) {
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!cleanUser) return null;

  if (!usePostgres) {
    const u = mem.users.get(cleanUser);
    if (!u) return null;
    if (typeof displayName === 'string' && displayName.trim()) {
      u.display_name = displayName.trim().slice(0, 80);
    }
    if (typeof bio === 'string') {
      u.bio = bio.trim().slice(0, 160);
    }
    if (avatarData !== undefined) {
      u.avatar_data = avatarData || null;
    }
    saveToDisk();
    return {
      id: u.id,
      username: u.username,
      display_name: u.display_name,
      bio: u.bio,
      avatar_data: u.avatar_data
    };
  }

  const current = await findUser(cleanUser);
  if (!current) return null;

  const nextName =
    typeof displayName === 'string' && displayName.trim()
      ? displayName.trim().slice(0, 80)
      : current.display_name;
  const nextBio =
    typeof bio === 'string' ? bio.trim().slice(0, 160) : current.bio;
  const nextAvatar = avatarData !== undefined ? avatarData || null : current.avatar_data;

  const { rows } = await pool.query(
    `UPDATE users
     SET display_name = $2,
         bio = $3,
         avatar_data = $4
     WHERE username = $1
     RETURNING id, username, display_name, bio, avatar_data`,
    [cleanUser, nextName, nextBio, nextAvatar]
  );
  return rows[0] || null;
}

async function resetUserPasswordAndVault(username, data) {
  if (!usePostgres) {
    const u = mem.users.get(username);
    if (!u || u.role === 'admin') return null;
    u.password_hash = data.passwordHash;
    u.salt = data.salt;
    u.rsa_enc_pub = data.rsaEncPub;
    u.rsa_sign_pub = data.rsaSignPub;
    u.encrypted_vault = data.encryptedVault;
    u.vault_iv = data.vaultIv;
    u.vault_salt = data.vaultSalt;
    u.last_seen = new Date().toISOString();
    saveToDisk();
    return u;
  }

  const { rows } = await pool.query(
    `UPDATE users
     SET password_hash = $1,
         salt = $2,
         rsa_enc_pub = $3,
         rsa_sign_pub = $4,
         encrypted_vault = $5,
         vault_iv = $6,
         vault_salt = $7,
         last_seen = CURRENT_TIMESTAMP
     WHERE username = $8 AND role != 'admin'
     RETURNING *`,
    [
      data.passwordHash,
      data.salt,
      data.rsaEncPub,
      data.rsaSignPub,
      data.encryptedVault,
      data.vaultIv,
      data.vaultSalt,
      username
    ]
  );
  return rows[0] || null;
}

async function searchUsers(query, excludeUsername) {
  const q = (query || '').trim().toLowerCase();
  if (!usePostgres) {
    return Array.from(mem.users.values())
      .filter((u) => u.role !== 'admin' && u.username !== excludeUsername && !u.is_banned)
      .filter((u) => !q || u.username.toLowerCase().includes(q) || u.display_name.toLowerCase().includes(q))
      .slice(0, 20)
      .map(sanitizePublicUser);
  }
  const { rows } = await pool.query(
    `SELECT id, username, display_name, bio, avatar_data, rsa_enc_pub, rsa_sign_pub, last_seen
     FROM users
     WHERE role != 'admin' AND username != $1 AND is_banned = FALSE
       AND ($2 = '' OR LOWER(username) LIKE $3 OR LOWER(display_name) LIKE $3)
     ORDER BY username ASC LIMIT 20`,
    [excludeUsername, q, `%${q}%`]
  );
  return rows.map(sanitizePublicUser);
}

function sanitizePublicUser(u) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    bio: u.bio || '',
    avatarData: u.avatar_data || null,
    rsaEncPub: u.rsa_enc_pub,
    rsaSignPub: u.rsa_sign_pub,
    lastSeen: u.last_seen
  };
}

async function touchLastSeen(username) {
  if (!usePostgres) {
    const u = mem.users.get(username);
    if (u) {
      u.last_seen = new Date().toISOString();
      saveToDisk();
    }
    return;
  }
  await pool.query('UPDATE users SET last_seen = CURRENT_TIMESTAMP WHERE username = $1', [username]);
}

async function getAllUsersForAdmin() {
  if (!usePostgres) {
    return Array.from(mem.users.values()).map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.display_name,
      role: u.role,
      isBanned: u.is_banned,
      rsaEncPub: u.rsa_enc_pub,
      createdAt: u.created_at
    }));
  }
  const { rows } = await pool.query(
    `SELECT id, username, display_name, role, is_banned, rsa_enc_pub, created_at
     FROM users ORDER BY id ASC`
  );
  return rows.map((u) => ({
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    role: u.role,
    isBanned: u.is_banned,
    rsaEncPub: u.rsa_enc_pub,
    createdAt: u.created_at
  }));
}

async function setUserBan(username, isBanned) {
  if (!usePostgres) {
    const u = mem.users.get(username);
    if (!u || u.role === 'admin') return null;
    u.is_banned = Boolean(isBanned);
    saveToDisk();
    return u;
  }
  const { rows } = await pool.query(
    `UPDATE users SET is_banned = $1 WHERE username = $2 AND role != 'admin' RETURNING *`,
    [Boolean(isBanned), username]
  );
  return rows[0] || null;
}

async function deleteUser(username) {
  const clean = String(username || '').trim().toLowerCase();
  if (!usePostgres) {
    const u = mem.users.get(clean);
    if (!u || u.role === 'admin') return false;
    mem.users.delete(clean);
    mem.contacts.delete(clean);
    for (const set of mem.contacts.values()) set.delete(clean);
    mem.groupMembers = mem.groupMembers.filter((gm) => gm.username !== clean);
    mem.statuses = mem.statuses.filter((s) => s.username !== clean);
    saveToDisk();
    return true;
  }
  await pool.query(
    'DELETE FROM contacts WHERE owner_username = $1 OR contact_username = $1',
    [clean]
  );
  await pool.query('DELETE FROM group_members WHERE username = $1', [clean]);
  await pool.query('DELETE FROM statuses WHERE username = $1', [clean]);
  const res = await pool.query(
    `DELETE FROM users WHERE username = $1 AND role != 'admin'`,
    [clean]
  );
  return res.rowCount > 0;
}

// --- SECTION 4: Saved Contacts ---
async function addContact(owner, contact) {
  if (!usePostgres) {
    if (!mem.contacts.has(owner)) mem.contacts.set(owner, new Set());
    mem.contacts.get(owner).add(contact);
    if (!mem.contacts.has(contact)) mem.contacts.set(contact, new Set());
    mem.contacts.get(contact).add(owner);
    saveToDisk();
    return;
  }
  await pool.query(
    `INSERT INTO contacts (owner_username, contact_username)
     VALUES ($1, $2), ($2, $1) ON CONFLICT DO NOTHING`,
    [owner, contact]
  );
}

async function getContacts(owner) {
  if (!usePostgres) {
    const set = mem.contacts.get(owner) || new Set();
    return Array.from(set)
      .map((uname) => mem.users.get(uname))
      .filter((u) => u && !u.is_banned)
      .map(sanitizePublicUser);
  }
  const { rows } = await pool.query(
    `SELECT u.id, u.username, u.display_name, u.bio, u.avatar_data, u.rsa_enc_pub, u.rsa_sign_pub, u.last_seen
     FROM contacts c
     JOIN users u ON u.username = c.contact_username
     WHERE c.owner_username = $1 AND u.is_banned = FALSE
     ORDER BY u.username ASC`,
    [owner]
  );
  return rows.map(sanitizePublicUser);
}

async function removeContact(owner, contact) {
  if (!usePostgres) {
    if (mem.contacts.has(owner)) {
      mem.contacts.get(owner).delete(contact);
      saveToDisk();
    }
    return;
  }
  await pool.query(
    'DELETE FROM contacts WHERE owner_username = $1 AND contact_username = $2',
    [owner, contact]
  );
}

// --- SECTION 5: Persistent Encrypted Direct & Group Messages ---
function directRoomKey(a, b) {
  return ['dm', ...[a, b].sort()].join(':');
}

async function saveMessage(msg) {
  if (!usePostgres) {
    const record = {
      id: mem.seq.msg++,
      packet_id: msg.packetId,
      chat_type: msg.chatType || 'direct',
      room_key: msg.roomKey,
      sender: msg.sender,
      receiver: msg.receiver,
      seq_num: msg.seqNum,
      msg_kind: msg.msgKind || 'text',
      file_name: msg.fileName || null,
      iv: msg.iv,
      ciphertext: msg.ciphertext,
      wrapped_key_for_receiver: msg.wrappedKeyForReceiver || null,
      wrapped_key_for_sender: msg.wrappedKeyForSender || null,
      signature: msg.signature,
      sha256_hash: msg.sha256Hash,
      was_tampered: Boolean(msg.wasTampered),
      is_read: false,
      created_at: new Date().toISOString()
    };
    mem.messages.push(record);
    saveToDisk();
    return record;
  }

  const { rows } = await pool.query(
    `INSERT INTO messages
      (packet_id, chat_type, room_key, sender, receiver, seq_num, msg_kind, file_name,
       iv, ciphertext, wrapped_key_for_receiver, wrapped_key_for_sender, signature, sha256_hash, was_tampered)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     RETURNING *`,
    [
      msg.packetId,
      msg.chatType || 'direct',
      msg.roomKey,
      msg.sender,
      msg.receiver,
      msg.seqNum,
      msg.msgKind || 'text',
      msg.fileName || null,
      msg.iv,
      msg.ciphertext,
      msg.wrappedKeyForReceiver || null,
      msg.wrappedKeyForSender || null,
      msg.signature,
      msg.sha256Hash,
      Boolean(msg.wasTampered)
    ]
  );
  return rows[0];
}

async function getMessagesForRoom(roomKey, limit = 60) {
  if (!usePostgres) {
    return mem.messages.filter((m) => m.room_key === roomKey).slice(-limit);
  }
  const { rows } = await pool.query(
    `SELECT * FROM (
       SELECT * FROM messages WHERE room_key = $1 ORDER BY id DESC LIMIT $2
     ) sub ORDER BY id ASC`,
    [roomKey, limit]
  );
  return rows;
}

async function markRoomRead(roomKey, readerUsername) {
  if (!usePostgres) {
    let changed = false;
    mem.messages.forEach((m) => {
      if (m.room_key === roomKey && m.receiver === readerUsername && !m.is_read) {
        m.is_read = true;
        changed = true;
      }
    });
    if (changed) saveToDisk();
    return;
  }
  await pool.query(
    `UPDATE messages SET is_read = TRUE WHERE room_key = $1 AND receiver = $2`,
    [roomKey, readerUsername]
  );
}

async function getMessageByPacketId(packetId) {
  if (!usePostgres) {
    return mem.messages.find((m) => m.packet_id === packetId) || null;
  }
  const { rows } = await pool.query('SELECT * FROM messages WHERE packet_id = $1 LIMIT 1', [packetId]);
  return rows[0] || null;
}

async function deleteMessagePermanent(packetId) {
  if (!usePostgres) {
    mem.messages = mem.messages.filter((m) => m.packet_id !== packetId);
    saveToDisk();
    return;
  }
  await pool.query('DELETE FROM messages WHERE packet_id = $1', [packetId]);
}

async function getRecentEncryptedAudit(limit = 30) {
  if (!usePostgres) return [...mem.messages].reverse().slice(0, limit);
  const { rows } = await pool.query(
    `SELECT id, packet_id, chat_type, sender, receiver, seq_num, msg_kind, iv, ciphertext, sha256_hash, was_tampered, created_at
     FROM messages ORDER BY id DESC LIMIT $1`,
    [limit]
  );
  return rows;
}

// --- SECTION 6: Encrypted Groups (3,000 Members, Roles, Permissions, Search & Destroy) ---
async function createGroup({
  name,
  description,
  createdBy,
  members,
  requireAdminApproval = false,
  adminOnlyMessaging = false,
  allowMembersToAdd = true,
  allowMembersToEdit = false,
  isSearchable = true
}) {
  if (members.length > MAX_GROUP_MEMBERS) {
    throw new Error(`Groups support a maximum of ${MAX_GROUP_MEMBERS} members.`);
  }

  if (!usePostgres) {
    const id = mem.seq.grp++;
    const g = {
      id,
      name,
      description: description || 'E2EE Group',
      created_by: createdBy,
      require_admin_approval: Boolean(requireAdminApproval),
      admin_only_messaging: Boolean(adminOnlyMessaging),
      allow_members_to_add: Boolean(allowMembersToAdd),
      allow_members_to_edit: Boolean(allowMembersToEdit),
      is_searchable: Boolean(isSearchable),
      max_members: MAX_GROUP_MEMBERS,
      created_at: new Date().toISOString()
    };
    mem.groups.set(id, g);
    members.forEach((m) => {
      mem.groupMembers.push({
        group_id: id,
        username: m.username,
        role: m.username === createdBy ? 'owner' : 'member',
        wrapped_group_key: m.wrappedGroupKey,
        joined_at: new Date().toISOString()
      });
    });
    saveToDisk();
    return g;
  }

  const { rows } = await pool.query(
    `INSERT INTO groups
      (name, description, created_by, require_admin_approval, admin_only_messaging,
       allow_members_to_add, allow_members_to_edit, is_searchable, max_members)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [
      name,
      description || 'E2EE Group',
      createdBy,
      Boolean(requireAdminApproval),
      Boolean(adminOnlyMessaging),
      Boolean(allowMembersToAdd),
      Boolean(allowMembersToEdit),
      Boolean(isSearchable),
      MAX_GROUP_MEMBERS
    ]
  );
  const group = rows[0];
  for (const m of members) {
    await pool.query(
      `INSERT INTO group_members (group_id, username, role, wrapped_group_key)
       VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [group.id, m.username, m.username === createdBy ? 'owner' : 'member', m.wrappedGroupKey]
    );
  }
  return group;
}

async function searchGroups(query, username) {
  const q = (query || '').trim().toLowerCase();
  if (!usePostgres) {
    return Array.from(mem.groups.values())
      .filter((g) => g.is_searchable !== false)
      .filter((g) => !q || g.name.toLowerCase().includes(q) || (g.description || '').toLowerCase().includes(q))
      .map((g) => {
        const members = mem.groupMembers.filter((m) => m.group_id === g.id);
        return {
          id: g.id,
          name: g.name,
          description: g.description,
          createdBy: g.created_by,
          memberCount: members.length,
          maxMembers: g.max_members || MAX_GROUP_MEMBERS,
          isMember: members.some((m) => m.username === username),
          hasRequested: mem.groupRequests.some((r) => r.group_id === g.id && r.username === username)
        };
      })
      .slice(0, 20);
  }

  const { rows } = await pool.query(
    `SELECT g.id, g.name, g.description, g.created_by, g.max_members,
            (SELECT COUNT(*)::int FROM group_members gm WHERE gm.group_id = g.id) AS member_count,
            EXISTS(SELECT 1 FROM group_members gm WHERE gm.group_id = g.id AND gm.username = $1) AS is_member,
            EXISTS(SELECT 1 FROM group_join_requests r WHERE r.group_id = g.id AND r.username = $1) AS has_requested
     FROM groups g
     WHERE g.is_searchable = TRUE
       AND ($2 = '' OR LOWER(g.name) LIKE $3 OR LOWER(g.description) LIKE $3)
     ORDER BY member_count DESC, g.id DESC
     LIMIT 20`,
    [username, q, `%${q}%`]
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    createdBy: r.created_by,
    memberCount: r.member_count,
    maxMembers: r.max_members || MAX_GROUP_MEMBERS,
    isMember: Boolean(r.is_member),
    hasRequested: Boolean(r.has_requested)
  }));
}

async function getGroupById(groupId) {
  const gid = Number(groupId);
  if (!usePostgres) return mem.groups.get(gid) || null;
  const { rows } = await pool.query('SELECT * FROM groups WHERE id = $1', [gid]);
  return rows[0] || null;
}

async function getGroupMembership(groupId, username) {
  const gid = Number(groupId);
  if (!usePostgres) {
    return mem.groupMembers.find((gm) => gm.group_id === gid && gm.username === username) || null;
  }
  const { rows } = await pool.query(
    'SELECT * FROM group_members WHERE group_id = $1 AND username = $2',
    [gid, username]
  );
  return rows[0] || null;
}

async function getGroupAdmins(groupId) {
  const gid = Number(groupId);
  if (!usePostgres) {
    return mem.groupMembers.filter(
      (gm) => gm.group_id === gid && (gm.role === 'owner' || gm.role === 'admin')
    );
  }
  const { rows } = await pool.query(
    `SELECT * FROM group_members
     WHERE group_id = $1 AND role IN ('owner', 'admin')
     ORDER BY CASE role WHEN 'owner' THEN 1 ELSE 2 END, joined_at ASC`,
    [gid]
  );
  return rows;
}

async function getGroupMemberCount(groupId) {
  const gid = Number(groupId);
  if (!usePostgres) {
    return mem.groupMembers.filter((gm) => gm.group_id === gid).length;
  }
  const { rows } = await pool.query(
    'SELECT COUNT(*)::int AS c FROM group_members WHERE group_id = $1',
    [gid]
  );
  return rows[0].c;
}

async function addGroupMember(groupId, username, wrappedGroupKey, role = 'member') {
  const gid = Number(groupId);
  const count = await getGroupMemberCount(gid);
  if (count >= MAX_GROUP_MEMBERS) {
    throw new Error(`This group has reached the ${MAX_GROUP_MEMBERS}-member limit.`);
  }

  if (!usePostgres) {
    if (mem.groupMembers.some((gm) => gm.group_id === gid && gm.username === username)) {
      throw new Error(`@${username} is already in this group.`);
    }
    mem.groupMembers.push({
      group_id: gid,
      username,
      role,
      wrapped_group_key: wrappedGroupKey,
      joined_at: new Date().toISOString()
    });
    mem.groupRequests = mem.groupRequests.filter(
      (r) => !(r.group_id === gid && r.username === username)
    );
    saveToDisk();
    return;
  }

  await pool.query(
    `INSERT INTO group_members (group_id, username, role, wrapped_group_key)
     VALUES ($1,$2,$3,$4) ON CONFLICT (group_id, username) DO NOTHING`,
    [gid, username, role, wrappedGroupKey]
  );
  await pool.query(
    'DELETE FROM group_join_requests WHERE group_id = $1 AND username = $2',
    [gid, username]
  );
}

async function createGroupJoinRequest(groupId, username, invitedBy) {
  const gid = Number(groupId);
  if (!usePostgres) {
    const exists = mem.groupRequests.some((r) => r.group_id === gid && r.username === username);
    if (!exists) {
      mem.groupRequests.push({
        group_id: gid,
        username,
        invited_by: invitedBy,
        created_at: new Date().toISOString()
      });
      saveToDisk();
    }
    return;
  }
  await pool.query(
    `INSERT INTO group_join_requests (group_id, username, invited_by)
     VALUES ($1,$2,$3) ON CONFLICT (group_id, username) DO NOTHING`,
    [gid, username, invitedBy]
  );
}

async function removeGroupJoinRequest(groupId, username) {
  const gid = Number(groupId);
  if (!usePostgres) {
    mem.groupRequests = mem.groupRequests.filter(
      (r) => !(r.group_id === gid && r.username === username)
    );
    saveToDisk();
    return;
  }
  await pool.query(
    'DELETE FROM group_join_requests WHERE group_id = $1 AND username = $2',
    [gid, username]
  );
}

async function updateGroupMemberRole(groupId, username, newRole) {
  const gid = Number(groupId);
  if (!usePostgres) {
    const gm = mem.groupMembers.find((x) => x.group_id === gid && x.username === username);
    if (gm) {
      gm.role = newRole;
      saveToDisk();
    }
    return;
  }
  await pool.query(
    'UPDATE group_members SET role = $1 WHERE group_id = $2 AND username = $3',
    [newRole, gid, username]
  );
}

async function removeGroupMember(groupId, username) {
  const gid = Number(groupId);
  if (!usePostgres) {
    mem.groupMembers = mem.groupMembers.filter(
      (gm) => !(gm.group_id === gid && gm.username === username)
    );
    saveToDisk();
    return;
  }
  await pool.query(
    'DELETE FROM group_members WHERE group_id = $1 AND username = $2',
    [gid, username]
  );
}

async function deleteGroup(groupId) {
  const gid = Number(groupId);
  const roomKey = `group:${gid}`;
  if (!usePostgres) {
    mem.groups.delete(gid);
    mem.groupMembers = mem.groupMembers.filter((gm) => gm.group_id !== gid);
    mem.groupRequests = mem.groupRequests.filter((r) => r.group_id !== gid);
    mem.messages = mem.messages.filter((m) => m.room_key !== roomKey);
    saveToDisk();
    return;
  }
  await pool.query('DELETE FROM messages WHERE room_key = $1', [roomKey]);
  await pool.query('DELETE FROM groups WHERE id = $1', [gid]);
}

async function updateGroupSettings(groupId, patch) {
  const gid = Number(groupId);
  if (!usePostgres) {
    const g = mem.groups.get(gid);
    if (!g) return null;
    if (typeof patch.name === 'string' && patch.name.trim()) g.name = patch.name.trim();
    if (typeof patch.description === 'string') g.description = patch.description.trim();
    if (typeof patch.requireAdminApproval === 'boolean') g.require_admin_approval = patch.requireAdminApproval;
    if (typeof patch.adminOnlyMessaging === 'boolean') g.admin_only_messaging = patch.adminOnlyMessaging;
    if (typeof patch.allowMembersToAdd === 'boolean') g.allow_members_to_add = patch.allowMembersToAdd;
    if (typeof patch.allowMembersToEdit === 'boolean') g.allow_members_to_edit = patch.allowMembersToEdit;
    if (typeof patch.isSearchable === 'boolean') g.is_searchable = patch.isSearchable;
    saveToDisk();
    return g;
  }

  const current = await getGroupById(gid);
  if (!current) return null;
  const nextName = typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : current.name;
  const nextDesc = typeof patch.description === 'string' ? patch.description.trim() : current.description;
  const nextApproval =
    typeof patch.requireAdminApproval === 'boolean' ? patch.requireAdminApproval : current.require_admin_approval;
  const nextAdminOnly =
    typeof patch.adminOnlyMessaging === 'boolean' ? patch.adminOnlyMessaging : current.admin_only_messaging;
  const nextAllowAdd =
    typeof patch.allowMembersToAdd === 'boolean' ? patch.allowMembersToAdd : current.allow_members_to_add;
  const nextAllowEdit =
    typeof patch.allowMembersToEdit === 'boolean' ? patch.allowMembersToEdit : current.allow_members_to_edit;
  const nextSearchable =
    typeof patch.isSearchable === 'boolean' ? patch.isSearchable : current.is_searchable;

  const { rows } = await pool.query(
    `UPDATE groups
     SET name = $1, description = $2, require_admin_approval = $3, admin_only_messaging = $4,
         allow_members_to_add = $5, allow_members_to_edit = $6, is_searchable = $7
     WHERE id = $8 RETURNING *`,
    [nextName, nextDesc, nextApproval, nextAdminOnly, nextAllowAdd, nextAllowEdit, nextSearchable, gid]
  );
  return rows[0];
}

async function getUserGroups(username) {
  if (!usePostgres) {
    const myMemberships = mem.groupMembers.filter((gm) => gm.username === username);
    return myMemberships.map((gm) => {
      const g = mem.groups.get(gm.group_id);
      const rawMembers = mem.groupMembers.filter((x) => x.group_id === gm.group_id);
      const memberDetails = rawMembers.map((x) => {
        const u = mem.users.get(x.username);
        return {
          username: x.username,
          displayName: u?.display_name || x.username,
          role: x.role || (x.username === g.created_by ? 'owner' : 'member'),
          rsaEncPub: u?.rsa_enc_pub || ''
        };
      });
      const isAdminOrOwner = gm.role === 'owner' || gm.role === 'admin' || g.created_by === username;
      const pendingRequests = isAdminOrOwner
        ? mem.groupRequests
            .filter((r) => r.group_id === gm.group_id)
            .map((r) => {
              const u = mem.users.get(r.username);
              return {
                username: r.username,
                displayName: u?.display_name || r.username,
                invitedBy: r.invited_by,
                rsaEncPub: u?.rsa_enc_pub || '',
                createdAt: r.created_at
              };
            })
        : [];

      return {
        id: g.id,
        name: g.name,
        description: g.description,
        createdBy: g.created_by,
        requireAdminApproval: Boolean(g.require_admin_approval),
        adminOnlyMessaging: Boolean(g.admin_only_messaging),
        allowMembersToAdd: g.allow_members_to_add !== false,
        allowMembersToEdit: Boolean(g.allow_members_to_edit),
        isSearchable: g.is_searchable !== false,
        maxMembers: g.max_members || MAX_GROUP_MEMBERS,
        myRole: gm.role || (g.created_by === username ? 'owner' : 'member'),
        wrappedGroupKey: gm.wrapped_group_key,
        memberCount: rawMembers.length,
        members: rawMembers.map((x) => x.username),
        memberDetails,
        pendingRequests
      };
    });
  }

  const { rows: groupRows } = await pool.query(
    `SELECT g.id, g.name, g.description, g.created_by,
            g.require_admin_approval, g.admin_only_messaging,
            g.allow_members_to_add, g.allow_members_to_edit, g.is_searchable,
            g.max_members, gm.role AS my_role, gm.wrapped_group_key
     FROM group_members gm
     JOIN groups g ON g.id = gm.group_id
     WHERE gm.username = $1
     ORDER BY g.id DESC`,
    [username]
  );

  const results = [];
  for (const g of groupRows) {
    const { rows: mRows } = await pool.query(
      `SELECT gm.username, gm.role, u.display_name, u.rsa_enc_pub
       FROM group_members gm
       LEFT JOIN users u ON u.username = gm.username
       WHERE gm.group_id = $1
       ORDER BY CASE gm.role WHEN 'owner' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END, gm.joined_at ASC`,
      [g.id]
    );

    const isAdminOrOwner = g.my_role === 'owner' || g.my_role === 'admin' || g.created_by === username;
    let pendingRequests = [];
    if (isAdminOrOwner) {
      const { rows: reqRows } = await pool.query(
        `SELECT r.username, r.invited_by, r.created_at, u.display_name, u.rsa_enc_pub
         FROM group_join_requests r
         LEFT JOIN users u ON u.username = r.username
         WHERE r.group_id = $1
         ORDER BY r.created_at ASC`,
        [g.id]
      );
      pendingRequests = reqRows.map((r) => ({
        username: r.username,
        displayName: r.display_name || r.username,
        invitedBy: r.invited_by,
        rsaEncPub: r.rsa_enc_pub || '',
        createdAt: r.created_at
      }));
    }

    results.push({
      id: g.id,
      name: g.name,
      description: g.description,
      createdBy: g.created_by,
      requireAdminApproval: Boolean(g.require_admin_approval),
      adminOnlyMessaging: Boolean(g.admin_only_messaging),
      allowMembersToAdd: g.allow_members_to_add !== false,
      allowMembersToEdit: Boolean(g.allow_members_to_edit),
      isSearchable: g.is_searchable !== false,
      maxMembers: g.max_members || MAX_GROUP_MEMBERS,
      myRole: g.my_role || (g.created_by === username ? 'owner' : 'member'),
      wrappedGroupKey: g.wrapped_group_key,
      memberCount: mRows.length,
      members: mRows.map((m) => m.username),
      memberDetails: mRows.map((m) => ({
        username: m.username,
        displayName: m.display_name || m.username,
        role: m.role || (m.username === g.created_by ? 'owner' : 'member'),
        rsaEncPub: m.rsa_enc_pub || ''
      })),
      pendingRequests
    });
  }
  return results;
}

async function getGroupMemberUsernames(groupId) {
  if (!usePostgres) {
    return mem.groupMembers
      .filter((gm) => gm.group_id === Number(groupId))
      .map((gm) => gm.username);
  }
  const { rows } = await pool.query('SELECT username FROM group_members WHERE group_id = $1', [groupId]);
  return rows.map((r) => r.username);
}

// --- SECTION 7: Legacy Broadcast Channels ---
async function createChannel({ handle, name, description, ownerUsername }) {
  const cleanHandle = handle.toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (!usePostgres) {
    const id = mem.seq.ch++;
    const ch = {
      id,
      handle: cleanHandle,
      name,
      description: description || '',
      owner_username: ownerUsername,
      created_at: new Date().toISOString(),
      posts: []
    };
    mem.channels.set(id, ch);
    saveToDisk();
    return ch;
  }
  const { rows } = await pool.query(
    `INSERT INTO channels (handle, name, description, owner_username)
     VALUES ($1,$2,$3,$4) RETURNING *`,
    [cleanHandle, name, description || '', ownerUsername]
  );
  return rows[0];
}

async function listChannels() {
  if (!usePostgres) {
    return Array.from(mem.channels.values()).map((c) => ({
      id: c.id,
      handle: c.handle,
      name: c.name,
      description: c.description,
      ownerUsername: c.owner_username,
      posts: c.posts
    }));
  }
  const { rows: channels } = await pool.query('SELECT * FROM channels ORDER BY id ASC');
  const { rows: posts } = await pool.query('SELECT * FROM channel_posts ORDER BY id ASC');
  return channels.map((c) => ({
    id: c.id,
    handle: c.handle,
    name: c.name,
    description: c.description,
    ownerUsername: c.owner_username,
    posts: posts.filter((p) => p.channel_id === c.id)
  }));
}

async function addChannelPost({ channelId, author, content }) {
  if (!usePostgres) {
    const ch = mem.channels.get(Number(channelId));
    if (!ch) throw new Error('Channel not found');
    const post = {
      id: mem.seq.post++,
      channel_id: Number(channelId),
      author,
      content,
      created_at: new Date().toISOString()
    };
    ch.posts.push(post);
    saveToDisk();
    return post;
  }
  const { rows } = await pool.query(
    `INSERT INTO channel_posts (channel_id, author, content) VALUES ($1,$2,$3) RETURNING *`,
    [channelId, author, content]
  );
  return rows[0];
}

// --- SECTION 8: Ephemeral Moments ---
async function createStatus({
  username,
  displayName,
  content,
  bgTheme = 'indigo',
  mediaType = 'text',
  mediaData = null,
  durationHours = 24,
  isPinned = false,
  privacy = 'everyone',
  excludedUsers = [],
  blockScreenshots = false
}) {
  const hrs = [6, 12, 24, 48].includes(Number(durationHours)) ? Number(durationHours) : 24;
  const expiresAt = isPinned
    ? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString()
    : new Date(Date.now() + hrs * 60 * 60 * 1000).toISOString();
  const excludedJson = JSON.stringify(Array.isArray(excludedUsers) ? excludedUsers : []);

  if (!usePostgres) {
    const st = {
      id: mem.seq.st++,
      username,
      display_name: displayName,
      content: content || '',
      bg_theme: bgTheme,
      media_type: mediaType,
      media_data: mediaData,
      duration_hours: hrs,
      is_pinned: Boolean(isPinned),
      privacy,
      excluded_users: excludedJson,
      block_screenshots: Boolean(blockScreenshots),
      viewers: [],
      created_at: new Date().toISOString(),
      expires_at: expiresAt
    };
    mem.statuses.unshift(st);
    saveToDisk();
    return st;
  }

  const { rows } = await pool.query(
    `INSERT INTO statuses
      (username, display_name, content, bg_theme, media_type, media_data,
       duration_hours, is_pinned, privacy, excluded_users, block_screenshots, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [
      username,
      displayName,
      content || '',
      bgTheme,
      mediaType,
      mediaData,
      hrs,
      Boolean(isPinned),
      privacy,
      excludedJson,
      Boolean(blockScreenshots),
      expiresAt
    ]
  );
  return { ...rows[0], viewers: [] };
}

async function getActiveStatuses(viewerUsername) {
  const now = new Date();
  const viewerContacts = new Set((await getContacts(viewerUsername)).map((c) => c.username));

  const filterVisible = (list) =>
    list.filter((s) => {
      if (!s.is_pinned && new Date(s.expires_at) <= now) return false;
      if (s.username === viewerUsername) return true;
      let excluded = [];
      try {
        excluded = JSON.parse(s.excluded_users || '[]');
      } catch {
        excluded = [];
      }
      if (excluded.includes(viewerUsername)) return false;
      if (s.privacy === 'contacts' && !viewerContacts.has(s.username)) return false;
      return true;
    });

  if (!usePostgres) {
    return filterVisible(mem.statuses).map((s) => ({
      ...s,
      viewers: s.username === viewerUsername ? s.viewers || [] : [],
      view_count: (s.viewers || []).length,
      viewed_by_me: (s.viewers || []).includes(viewerUsername)
    }));
  }

  const { rows } = await pool.query(
    `SELECT * FROM statuses
     WHERE is_pinned = TRUE OR expires_at > CURRENT_TIMESTAMP
     ORDER BY is_pinned DESC, id DESC LIMIT 60`
  );
  const visible = filterVisible(rows);

  const hydrated = [];
  for (const s of visible) {
    const { rows: vRows } = await pool.query(
      'SELECT viewer_username, viewed_at FROM status_views WHERE status_id = $1 ORDER BY viewed_at DESC',
      [s.id]
    );
    hydrated.push({
      ...s,
      view_count: vRows.length,
      viewed_by_me: vRows.some((v) => v.viewer_username === viewerUsername),
      viewers: s.username === viewerUsername ? vRows.map((v) => v.viewer_username) : []
    });
  }
  return hydrated;
}

async function markStatusViewed(statusId, viewerUsername) {
  const sid = Number(statusId);
  if (!usePostgres) {
    const st = mem.statuses.find((s) => s.id === sid);
    if (st && st.username !== viewerUsername) {
      if (!st.viewers) st.viewers = [];
      if (!st.viewers.includes(viewerUsername)) {
        st.viewers.unshift(viewerUsername);
        saveToDisk();
      }
    }
    return;
  }
  await pool.query(
    `INSERT INTO status_views (status_id, viewer_username)
     VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [sid, viewerUsername]
  );
}

async function deleteStatus(statusId, ownerUsername) {
  const sid = Number(statusId);
  if (!usePostgres) {
    mem.statuses = mem.statuses.filter((s) => !(s.id === sid && s.username === ownerUsername));
    saveToDisk();
    return;
  }
  await pool.query('DELETE FROM statuses WHERE id = $1 AND username = $2', [sid, ownerUsername]);
}

// --- SECTION 8B: Tiered Automated Abuse & Safety Reporting ---
async function createReport({
  reporterUsername,
  targetType,
  targetId,
  targetLabel = '',
  category = 'spam',
  details = '',
  packetId = null
}) {
  const reporter = String(reporterUsername || '').trim().toLowerCase();
  const type = ['user', 'group', 'room'].includes(targetType) ? targetType : 'user';
  const cleanTargetId = String(targetId || '').trim().toLowerCase();
  const cleanCategory = String(category || 'spam').trim().toLowerCase();
  const isCritical = ['csam', 'severe_threat'].includes(cleanCategory);

  if (!reporter || !cleanTargetId) {
    throw new Error('Reporter and target are required.');
  }
  if (type === 'user' && reporter === cleanTargetId) {
    throw new Error('You cannot report your own account.');
  }

  let evidenceVerified = false;
  if (packetId) {
    const msg = await getMessageByPacketId(String(packetId).trim());
    if (msg) {
      const involvesReporter = msg.sender === reporter || msg.receiver === reporter;
      const involvesTarget =
        type !== 'user' || msg.sender === cleanTargetId || msg.receiver === cleanTargetId;
      if (involvesReporter && involvesTarget) {
        evidenceVerified = true;
      }
    }
  }

  let reportRecord = null;
  let uniqueCount = 1;

  if (!usePostgres) {
    const dup = mem.reports.find(
      (r) =>
        r.reporter_username === reporter &&
        r.target_type === type &&
        r.target_id === cleanTargetId
    );
    if (dup) {
      throw new Error('You have already submitted a report for this target.');
    }
    reportRecord = {
      id: mem.seq.rpt++,
      reporter_username: reporter,
      target_type: type,
      target_id: cleanTargetId,
      target_label: targetLabel || cleanTargetId,
      category: cleanCategory,
      details: String(details || '').slice(0, 400),
      packet_id: packetId || null,
      evidence_verified: evidenceVerified,
      status: 'open',
      auto_action: 'NONE',
      created_at: new Date().toISOString()
    };
    mem.reports.unshift(reportRecord);
    uniqueCount = mem.reports.filter(
      (r) => r.target_type === type && r.target_id === cleanTargetId && r.status !== 'dismissed'
    ).length;
  } else {
    try {
      const { rows } = await pool.query(
        `INSERT INTO reports
          (reporter_username, target_type, target_id, target_label, category, details, packet_id, evidence_verified)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING *`,
        [
          reporter,
          type,
          cleanTargetId,
          String(targetLabel || cleanTargetId).slice(0, 120),
          cleanCategory,
          String(details || '').slice(0, 400),
          packetId || null,
          evidenceVerified
        ]
      );
      reportRecord = rows[0];
    } catch (err) {
      if (err.code === '23505') {
        throw new Error('You have already submitted a report for this target.');
      }
      throw err;
    }

    const { rows: countRows } = await pool.query(
      `SELECT COUNT(DISTINCT reporter_username)::int AS c
       FROM reports
       WHERE target_type = $1 AND target_id = $2 AND status != 'dismissed'`,
      [type, cleanTargetId]
    );
    uniqueCount = countRows[0]?.c || 1;
  }

  let autoAction = 'NONE';

  if (isCritical && evidenceVerified && type === 'user') {
    await setUserBan(cleanTargetId, true);
    autoAction = 'QUARANTINED_CRITICAL';
    await logEvent({
      eventType: 'CRITICAL_REPORT_QUARANTINE',
      actor: reporter,
      details: `Auto-quarantined @${cleanTargetId} due to verified critical report (${cleanCategory}, packet ${packetId}).`
    });
  } else if (isCritical && !evidenceVerified) {
    autoAction = 'FLAGGED_UNVERIFIED_CRITICAL';
    await logEvent({
      eventType: 'CRITICAL_REPORT_FLAGGED',
      actor: reporter,
      details: `Critical report on ${type}:${cleanTargetId} (${cleanCategory}) queued for admin review (no packet proof attached).`
    });
  } else if (uniqueCount >= STANDARD_REPORT_THRESHOLD) {
    if (type === 'user') {
      await setUserBan(cleanTargetId, true);
      autoAction = 'AUTO_SUSPENDED_5_REPORTS';
      await logEvent({
        eventType: 'AUTO_SUSPEND_THRESHOLD',
        actor: 'system',
        details: `Auto-suspended @${cleanTargetId} after reaching ${uniqueCount} unique user reports.`
      });
    } else if (type === 'room') {
      autoAction = 'AUTO_LOCKED_ROOM_5_REPORTS';
      await logEvent({
        eventType: 'AUTO_LOCK_ROOM',
        actor: 'system',
        details: `Auto-locked room #${cleanTargetId} after reaching ${uniqueCount} unique user reports.`
      });
    } else if (type === 'group') {
      autoAction = 'FLAGGED_GROUP_5_REPORTS';
      await logEvent({
        eventType: 'FLAGGED_GROUP',
        actor: 'system',
        details: `Group #${cleanTargetId} reached ${uniqueCount} unique user reports.`
      });
    }
  }

  if (autoAction !== 'NONE') {
    if (!usePostgres) {
      reportRecord.auto_action = autoAction;
      if (autoAction.startsWith('AUTO_')) reportRecord.status = 'auto_resolved';
    } else {
      await pool.query(
        `UPDATE reports SET auto_action = $1, status = $2 WHERE id = $3`,
        [
          autoAction,
          autoAction.startsWith('AUTO_') ? 'auto_resolved' : 'open',
          reportRecord.id
        ]
      );
      reportRecord.auto_action = autoAction;
    }
  }

  if (!usePostgres) saveToDisk();

  return {
    report: reportRecord,
    uniqueCount,
    autoAction
  };
}

async function getReportsForAdmin() {
  if (!usePostgres) {
    return mem.reports.map((r) => ({
      ...r,
      unique_count: mem.reports.filter(
        (x) =>
          x.target_type === r.target_type &&
          x.target_id === r.target_id &&
          x.status !== 'dismissed'
      ).length
    }));
  }
  const { rows } = await pool.query(`
    SELECT r.*,
           (SELECT COUNT(DISTINCT r2.reporter_username)::int
            FROM reports r2
            WHERE r2.target_type = r.target_type
              AND r2.target_id = r.target_id
              AND r2.status != 'dismissed') AS unique_count
    FROM reports r
    ORDER BY
      CASE WHEN r.status = 'open' THEN 0 ELSE 1 END,
      CASE WHEN r.category IN ('csam', 'severe_threat') THEN 0 ELSE 1 END,
      r.id DESC
    LIMIT 100
  `);
  return rows;
}

async function resolveReport(reportId, { action, adminUsername }) {
  const rid = Number(reportId);
  let targetReport = null;

  if (!usePostgres) {
    targetReport = mem.reports.find((r) => r.id === rid) || null;
  } else {
    const { rows } = await pool.query('SELECT * FROM reports WHERE id = $1', [rid]);
    targetReport = rows[0] || null;
  }
  if (!targetReport) return null;

  if (action === 'dismiss_false') {
    if (!usePostgres) {
      mem.reports.forEach((r) => {
        if (
          r.target_type === targetReport.target_type &&
          r.target_id === targetReport.target_id
        ) {
          r.status = 'dismissed';
        }
      });
    } else {
      await pool.query(
        `UPDATE reports SET status = 'dismissed'
         WHERE target_type = $1 AND target_id = $2`,
        [targetReport.target_type, targetReport.target_id]
      );
    }

    if (targetReport.target_type === 'user') {
      await setUserBan(targetReport.target_id, false);
    }

    if (['csam', 'severe_threat'].includes(targetReport.category)) {
      await setUserBan(targetReport.reporter_username, true);
      await logEvent({
        eventType: 'FALSE_CRITICAL_REPORT_BAN',
        actor: adminUsername,
        details: `Suspended @${targetReport.reporter_username} for submitting a false critical report against @${targetReport.target_id}.`
      });
      if (!usePostgres) saveToDisk();
      return { report: targetReport, falseReporterSuspended: targetReport.reporter_username };
    }

    await logEvent({
      eventType: 'REPORT_DISMISSED',
      actor: adminUsername,
      details: `Dismissed report #${rid} on ${targetReport.target_type}:${targetReport.target_id}.`
    });
    if (!usePostgres) saveToDisk();
    return { report: targetReport };
  }

  if (action === 'confirm_ban') {
    if (!usePostgres) {
      mem.reports.forEach((r) => {
        if (
          r.target_type === targetReport.target_type &&
          r.target_id === targetReport.target_id
        ) {
          r.status = 'resolved';
        }
      });
    } else {
      await pool.query(
        `UPDATE reports SET status = 'resolved'
         WHERE target_type = $1 AND target_id = $2`,
        [targetReport.target_type, targetReport.target_id]
      );
    }

    if (targetReport.target_type === 'user') {
      await setUserBan(targetReport.target_id, true);
    }

    await logEvent({
      eventType: 'REPORT_CONFIRMED',
      actor: adminUsername,
      details: `Confirmed report #${rid} and enforced action on ${targetReport.target_type}:${targetReport.target_id}.`
    });
    if (!usePostgres) saveToDisk();
    return { report: targetReport, enforcedTarget: targetReport.target_id };
  }

  return { report: targetReport };
}

// --- SECTION 9: SOC Security Telemetry & Chart Analytics ---
async function logEvent({ eventType, actor = 'system', details }) {
  if (!usePostgres) {
    mem.events.unshift({
      id: mem.seq.ev++,
      event_type: eventType,
      actor,
      details,
      created_at: new Date().toISOString()
    });
    if (mem.events.length > 200) mem.events.pop();
    saveToDisk();
    return;
  }
  await pool.query(
    `INSERT INTO security_events (event_type, actor, details) VALUES ($1,$2,$3)`,
    [eventType, actor, details]
  );
}

async function getAdminTelemetry() {
  const auditRows = await getRecentEncryptedAudit(100);
  const allUsers = await getAllUsersForAdmin();

  let events = mem.events;
  if (usePostgres) {
    const { rows } = await pool.query('SELECT * FROM security_events ORDER BY id DESC LIMIT 100');
    events = rows;
  }

  const now = Date.now();
  const buckets = [];
  for (let i = 5; i >= 0; i--) {
    const start = now - (i + 1) * 10 * 60 * 1000;
    const end = now - i * 10 * 60 * 1000;
    const label = new Date(end).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const frames = auditRows.filter((m) => {
      const t = new Date(m.created_at).getTime();
      return t >= start && t <= end;
    }).length;
    const attacks = events.filter((e) => {
      const t = new Date(e.created_at).getTime();
      return t >= start && t <= end && ['TAMPER_REJECTED', 'REPLAY_REJECTED'].includes(e.event_type);
    }).length;
    buckets.push({ time: label, frames, attacks });
  }

  return {
    storageMode: usePostgres ? 'Cloud PostgreSQL' : 'Local Persistent JSON Store',
    totalUsers: allUsers.length,
    totalGroups: usePostgres
      ? (await pool.query('SELECT COUNT(*)::int AS c FROM groups')).rows[0].c
      : mem.groups.size,
    totalFrames: auditRows.length,
    tamperBlocked: events.filter((e) => e.event_type === 'TAMPER_REJECTED').length,
    replayBlocked: events.filter((e) => e.event_type === 'REPLAY_REJECTED').length,
    chartSeries: buckets,
    recentEvents: events.slice(0, 15)
  };
}

// --- SECTION 10: Notifications & Web Push Subscriptions ---
async function savePushSubscription(username, sub) {
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!cleanUser || !sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) return;

  if (!usePostgres) {
    mem.pushSubscriptions = mem.pushSubscriptions.filter((s) => s.endpoint !== sub.endpoint);
    mem.pushSubscriptions.push({
      username: cleanUser,
      endpoint: sub.endpoint,
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth
    });
    saveToDisk();
    return;
  }

  await pool.query(
    `INSERT INTO push_subscriptions (username, endpoint, p256dh, auth)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (endpoint) DO UPDATE
     SET username = EXCLUDED.username, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
    [cleanUser, sub.endpoint, sub.keys.p256dh, sub.keys.auth]
  );
}

async function getPushSubscriptions(username) {
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!usePostgres) {
    return mem.pushSubscriptions.filter((s) => s.username === cleanUser);
  }
  const { rows } = await pool.query(
    'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE username = $1',
    [cleanUser]
  );
  return rows;
}

async function deletePushSubscription(endpoint) {
  if (!usePostgres) {
    mem.pushSubscriptions = mem.pushSubscriptions.filter((s) => s.endpoint !== endpoint);
    saveToDisk();
    return;
  }
  await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
}

async function createNotification({ username, type, sender, senderDisplay, title, body, callType = null }) {
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!usePostgres) {
    const rec = {
      id: mem.seq.notif++,
      username: cleanUser,
      type,
      sender,
      sender_display: senderDisplay || sender,
      title,
      body,
      call_type: callType,
      is_read: false,
      created_at: new Date().toISOString()
    };
    mem.notifications.unshift(rec);
    saveToDisk();
    return rec;
  }
  const { rows } = await pool.query(
    `INSERT INTO notifications (username, type, sender, sender_display, title, body, call_type)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [cleanUser, type, sender, senderDisplay || sender, title, body, callType]
  );
  return rows[0];
}

async function getNotifications(username, limit = 40) {
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!usePostgres) {
    return mem.notifications.filter((n) => n.username === cleanUser).slice(0, limit);
  }
  const { rows } = await pool.query(
    'SELECT * FROM notifications WHERE username = $1 ORDER BY id DESC LIMIT $2',
    [cleanUser, limit]
  );
  return rows;
}

async function markAllNotificationsRead(username) {
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!usePostgres) {
    let changed = false;
    mem.notifications.forEach((n) => {
      if (n.username === cleanUser && !n.is_read) {
        n.is_read = true;
        changed = true;
      }
    });
    if (changed) saveToDisk();
    return;
  }
  await pool.query('UPDATE notifications SET is_read = TRUE WHERE username = $1', [cleanUser]);
}

async function deleteNotification(id, username) {
  const nid = Number(id);
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!usePostgres) {
    mem.notifications = mem.notifications.filter(
      (n) => !(n.id === nid && n.username === cleanUser)
    );
    saveToDisk();
    return;
  }
  await pool.query('DELETE FROM notifications WHERE id = $1 AND username = $2', [nid, cleanUser]);
}

async function clearAllNotifications(username) {
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!usePostgres) {
    mem.notifications = mem.notifications.filter((n) => n.username !== cleanUser);
    saveToDisk();
    return;
  }
  await pool.query('DELETE FROM notifications WHERE username = $1', [cleanUser]);
}

module.exports = {
  MAX_GROUP_MEMBERS,
  STANDARD_REPORT_THRESHOLD,
  hashPassword,
  initDB,
  createUser,
  findUser,
  findUserByEmail,
  updateUserProfile,
  resetUserPasswordAndVault,
  searchUsers,
  touchLastSeen,
  getAllUsersForAdmin,
  setUserBan,
  deleteUser,
  addContact,
  getContacts,
  removeContact,
  directRoomKey,
  saveMessage,
  getMessagesForRoom,
  markRoomRead,
  getMessageByPacketId,
  deleteMessagePermanent,
  getRecentEncryptedAudit,
  createGroup,
  searchGroups,
  getGroupById,
  getGroupMembership,
  getGroupAdmins,
  getGroupMemberCount,
  addGroupMember,
  createGroupJoinRequest,
  removeGroupJoinRequest,
  updateGroupMemberRole,
  removeGroupMember,
  deleteGroup,
  updateGroupSettings,
  getUserGroups,
  getGroupMemberUsernames,
  createChannel,
  listChannels,
  addChannelPost,
  createStatus,
  getActiveStatuses,
  markStatusViewed,
  deleteStatus,
  createReport,
  getReportsForAdmin,
  resolveReport,
  logEvent,
  getAdminTelemetry,
  savePushSubscription,
  getPushSubscriptions,
  deletePushSubscription,
  createNotification,
  getNotifications,
  markAllNotificationsRead,
  deleteNotification,
  clearAllNotifications
};