/**
 * FILE: server/index.js
 * PURPOSE: Main Server Entry Point — Express REST API, Socket.IO Hub,
 *          Web Push Notifications, Cloud PostgreSQL & Production React Static Serving.
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const express = require('express');
const http = require('http');
const fs = require('fs');
const cors = require('cors');
const { Server } = require('socket.io');

const db = require('./config/db');
const authRoutes = require('./routes/auth');
const socialRoutes = require('./routes/social');
const aiRoutes = require('./routes/ai');
const adminRoutes = require('./routes/admin');
const notificationRoutes = require('./routes/notifications');
const attachSocketHub = require('./sockets/hub');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: true, credentials: true },
  maxHttpBufferSize: 60e6
});

// --- SECTION 1: Express Middleware ---
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '60mb' }));

// --- SECTION 2: Mount Modular REST APIs ---
app.use('/api/auth', authRoutes);
app.use('/api/social', socialRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/notifications', notificationRoutes);

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'Xongjog Backend',
    timestamp: new Date().toISOString()
  });
});

// --- SECTION 3: Attach Real-Time WebSocket & WebRTC Hub ---
attachSocketHub(io, app);

// --- SECTION 4: Serve Built React Frontend in Production (Render / Local) ---
const clientDist = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));

  app.use((req, res, next) => {
    if (
      req.method !== 'GET' ||
      req.path.startsWith('/api') ||
      req.path.startsWith('/socket.io')
    ) {
      return next();
    }
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// --- SECTION 5: Initialize Database & Listen ---
const PORT = process.env.PORT || 4000;

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[FATAL] Port ${PORT} is already in use. Stop the existing server process first.`);
  } else {
    console.error('[FATAL] HTTP server error:', err);
  }
  process.exit(1);
});

db.initDB()
  .then(() => {
    server.listen(PORT, () => {
      console.log('==========================================================');
      console.log(`  Xongjog Server Running -> http://localhost:${PORT}`);
      console.log('==========================================================');
    });
  })
  .catch((err) => {
    console.error('[FATAL] Database initialization failed:', err);
    process.exit(1);
  });