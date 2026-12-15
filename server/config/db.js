/**
 * FILE: server/config/db.js
 * PURPOSE: Normalized PostgreSQL Schema + Query Layer (Railway/Neon Cloud Postgres)
 *          with automatic Local In-Memory fallback for zero-config local testing.
 * SYLLABUS: DBMS (3NF Normalization, Foreign Keys, Indexing, Zero-Knowledge Storage)
 */

const { Pool } = require('pg');
const crypto = require('crypto');

const usePostgres = Boolean(process.env.DATABASE_URL);
let pool = null;

// Local in-memory store used automatically when DATABASE_URL is empty
const mem = {
  users: new Map(),         // username -> user record
  contacts: new Map(),      // ownerUsername -> Set(contactUsername)
  messages: [],             // Direct & Group encrypted messages
  groups: new Map(),        // groupId -> group record
  groupMembers: [],         // { group_id, username, role, wrapped_group_key }
  channels: new Map(),      // channelId -> { ...channel, posts: [] }
  statuses: [],             // 24h ephemeral statuses
  events: [],               // Security telemetry & attack logs
  seq: { user: 1, msg: 1, grp: 1, ch: 1, post: 1, st: 1, ev: 1 }
};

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

// --- SECTION 2: Initialize Normalized Tables & Seed Default Admin/Channel ---
async function initDB() {
  if (usePostgres) {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(40) UNIQUE NOT NULL,
        display_name VARCHAR(80) NOT NULL,
        bio VARCHAR(160) DEFAULT 'Available on CipherWire Pro E2EE',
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
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS group_members (
        group_id INT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        username VARCHAR(40) NOT NULL,
        role VARCHAR(20) DEFAULT 'member',
        wrapped_group_key TEXT NOT NULL,
        joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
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
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP NOT NULL
      );

      CREATE TABLE IF NOT EXISTS security_events (
        id SERIAL PRIMARY KEY,
        event_type VARCHAR(50) NOT NULL,
        actor VARCHAR(50),
        details TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    console.log('[DB] Connected to Cloud PostgreSQL (normalized schema ready).');
  } else {
    console.log('[DB] Local In-Memory Mode active (add DATABASE_URL to .env for cloud Postgres).');
  }

  // Seed default Security Administrator account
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

  // Seed one default official broadcast channel
  const allChannels = await listChannels();
  if (allChannels.length === 0) {
    const ch = await createChannel({
      handle: 'cipherwire_sec',
      name: 'CipherWire Security Advisories',
      description: 'Official cryptographic updates, protocol announcements & campus notices.',
      ownerUsername: adminUser
    });
    await addChannelPost({
      channelId: ch.id,
      author: adminUser,
      content: 'Welcome to CipherWire Pro! All 1-on-1 chats, files, and groups are protected by RSA-2048 + AES-256-GCM with Zero-Knowledge Key Vaults and Accessible Sign-to-Voice WebRTC calls.'
    });
  }
}

// --- SECTION 3: Users & Zero-Knowledge Key Vault ---
async function createUser(data) {
  if (!usePostgres) {
    if (mem.users.has(data.username)) throw new Error('Username already taken');
    const u = {
      id: mem.seq.user++,
      username: data.username,
      display_name: data.displayName || data.username,
      bio: 'Available on CipherWire Pro E2EE',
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
    return u;
  }

  const { rows } = await pool.query(
    `INSERT INTO users
      (username, display_name, password_hash, salt, role, rsa_enc_pub, rsa_sign_pub, encrypted_vault, vault_iv, vault_salt)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *`,
    [
      data.username,
      data.displayName || data.username,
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
    `SELECT id, username, display_name, bio, rsa_enc_pub, rsa_sign_pub, last_seen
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
    bio: u.bio,
    rsaEncPub: u.rsa_enc_pub,
    rsaSignPub: u.rsa_sign_pub,
    lastSeen: u.last_seen
  };
}

async function touchLastSeen(username) {
  if (!usePostgres) {
    const u = mem.users.get(username);
    if (u) u.last_seen = new Date().toISOString();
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
    return u;
  }
  const { rows } = await pool.query(
    `UPDATE users SET is_banned = $1 WHERE username = $2 AND role != 'admin' RETURNING *`,
    [Boolean(isBanned), username]
  );
  return rows[0] || null;
}

// --- SECTION 4: Saved Contacts ---
async function addContact(owner, contact) {
  if (!usePostgres) {
    if (!mem.contacts.has(owner)) mem.contacts.set(owner, new Set());
    mem.contacts.get(owner).add(contact);
    if (!mem.contacts.has(contact)) mem.contacts.set(contact, new Set());
    mem.contacts.get(contact).add(owner);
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
    `SELECT u.id, u.username, u.display_name, u.bio, u.rsa_enc_pub, u.rsa_sign_pub, u.last_seen
     FROM contacts c
     JOIN users u ON u.username = c.contact_username
     WHERE c.owner_username = $1 AND u.is_banned = FALSE
     ORDER BY u.username ASC`,
    [owner]
  );
  return rows.map(sanitizePublicUser);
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
    mem.messages.forEach((m) => {
      if (m.room_key === roomKey && m.receiver === readerUsername) m.is_read = true;
    });
    return;
  }
  await pool.query(
    `UPDATE messages SET is_read = TRUE WHERE room_key = $1 AND receiver = $2`,
    [roomKey, readerUsername]
  );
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

// --- SECTION 6: Encrypted Groups ---
async function createGroup({ name, description, createdBy, members }) {
  if (!usePostgres) {
    const id = mem.seq.grp++;
    const g = { id, name, description: description || 'E2EE Group', created_by: createdBy, created_at: new Date().toISOString() };
    mem.groups.set(id, g);
    members.forEach((m) => {
      mem.groupMembers.push({
        group_id: id,
        username: m.username,
        role: m.username === createdBy ? 'admin' : 'member',
        wrapped_group_key: m.wrappedGroupKey
      });
    });
    return g;
  }

  const { rows } = await pool.query(
    `INSERT INTO groups (name, description, created_by) VALUES ($1, $2, $3) RETURNING *`,
    [name, description || 'E2EE Group', createdBy]
  );
  const group = rows[0];
  for (const m of members) {
    await pool.query(
      `INSERT INTO group_members (group_id, username, role, wrapped_group_key) VALUES ($1,$2,$3,$4)`,
      [group.id, m.username, m.username === createdBy ? 'admin' : 'member', m.wrappedGroupKey]
    );
  }
  return group;
}

async function getUserGroups(username) {
  if (!usePostgres) {
    const myMemberships = mem.groupMembers.filter((gm) => gm.username === username);
    return myMemberships.map((gm) => {
      const g = mem.groups.get(gm.group_id);
      const memberNames = mem.groupMembers
        .filter((x) => x.group_id === gm.group_id)
        .map((x) => x.username);
      return {
        id: g.id,
        name: g.name,
        description: g.description,
        createdBy: g.created_by,
        wrappedGroupKey: gm.wrapped_group_key,
        members: memberNames
      };
    });
  }

  const { rows } = await pool.query(
    `SELECT g.id, g.name, g.description, g.created_by, gm.wrapped_group_key,
            ARRAY(SELECT username FROM group_members WHERE group_id = g.id) AS members
     FROM group_members gm
     JOIN groups g ON g.id = gm.group_id
     WHERE gm.username = $1
     ORDER BY g.id DESC`,
    [username]
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    createdBy: r.created_by,
    wrappedGroupKey: r.wrapped_group_key,
    members: r.members
  }));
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

// --- SECTION 7: Broadcast Channels ---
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
    return post;
  }
  const { rows } = await pool.query(
    `INSERT INTO channel_posts (channel_id, author, content) VALUES ($1,$2,$3) RETURNING *`,
    [channelId, author, content]
  );
  return rows[0];
}

// --- SECTION 8: 24-Hour Ephemeral Statuses ---
async function createStatus({ username, displayName, content, bgTheme }) {
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  if (!usePostgres) {
    const st = {
      id: mem.seq.st++,
      username,
      display_name: displayName,
      content,
      bg_theme: bgTheme || 'indigo',
      created_at: new Date().toISOString(),
      expires_at: expiresAt
    };
    mem.statuses.unshift(st);
    return st;
  }
  const { rows } = await pool.query(
    `INSERT INTO statuses (username, display_name, content, bg_theme, expires_at)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [username, displayName, content, bgTheme || 'indigo', expiresAt]
  );
  return rows[0];
}

async function getActiveStatuses() {
  const now = new Date();
  if (!usePostgres) {
    return mem.statuses.filter((s) => new Date(s.expires_at) > now);
  }
  const { rows } = await pool.query(
    `SELECT * FROM statuses WHERE expires_at > CURRENT_TIMESTAMP ORDER BY id DESC LIMIT 40`
  );
  return rows;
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

  // Build 6-bucket live traffic series for Recharts area/bar charts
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
    storageMode: usePostgres ? 'Cloud PostgreSQL' : 'Local In-Memory Fallback',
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

module.exports = {
  hashPassword,
  initDB,
  createUser,
  findUser,
  searchUsers,
  touchLastSeen,
  getAllUsersForAdmin,
  setUserBan,
  addContact,
  getContacts,
  directRoomKey,
  saveMessage,
  getMessagesForRoom,
  markRoomRead,
  getRecentEncryptedAudit,
  createGroup,
  getUserGroups,
  getGroupMemberUsernames,
  createChannel,
  listChannels,
  addChannelPost,
  createStatus,
  getActiveStatuses,
  logEvent,
  getAdminTelemetry
};