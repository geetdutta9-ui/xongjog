/**
 * FILE: server/index.js
 * PURPOSE: Main Server Entry Point — Express REST API, Socket.IO Hub,
 *          Cloud PostgreSQL Initialization & Production React Static Serving.
 */

require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const { Server } = require('socket.io');

const db = require('./config/db');
const authRoutes = require('./routes/auth');
const socialRoutes = require('./routes/social');
const aiRoutes = require('./routes/ai');
const adminRoutes = require('./routes/admin');
const attachSocketHub = require('./sockets/hub');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: true, credentials: true },
  maxHttpBufferSize: 5e6 // 5 MB max for small offline encrypted attachments (1 GB+ uses WebRTC P2P)
});

// --- SECTION 1: Express Middleware ---
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '5mb' }));

// --- SECTION 2: Mount Modular REST APIs ---
app.use('/api/auth', authRoutes);
app.use('/api/social', socialRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/admin', adminRoutes);

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'CipherWire Pro Backend',
    timestamp: new Date().toISOString()
  });
});

// --- SECTION 3: Attach Real-Time WebSocket & WebRTC Hub ---
attachSocketHub(io, app);

// --- SECTION 4: Serve Built React Frontend in Production (Railway) ---
const clientDist = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// --- SECTION 5: Initialize Database & Listen ---
const PORT = process.env.PORT || 4000;

db.initDB()
  .then(() => {
    server.listen(PORT, () => {
      console.log('==========================================================');
      console.log(`  CipherWire Pro Server Running -> http://localhost:${PORT}`);
      console.log('==========================================================');
    });
  })
  .catch((err) => {
    console.error('[FATAL] Database initialization failed:', err);
    process.exit(1);
  });