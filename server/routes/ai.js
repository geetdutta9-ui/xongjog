/**
 * FILE: server/routes/ai.js
 * PURPOSE: Embedded @CipherAI Assistant endpoint powered by Google Gemini API
 *          (Free Tier: gemini-3.5-flash-lite) with smart built-in fallback.
 * PRIVACY: Opt-in only — never accesses E2EE messages unless user explicitly invokes @CipherAI.
 */

const express = require('express');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

const SYSTEM_PROMPT = `You are @CipherAI, an intelligent, concise assistant built inside CipherWire Pro (an End-to-End Encrypted messenger with RSA-2048, AES-256-GCM, WebRTC P2P video/file transfer, and MediaPipe Sign-to-Voice accessibility for blind and non-speaking users).
Answer clearly, help with coding, academics, general questions, or translate into English, Hindi, or Assamese when asked. Keep replies crisp and readable in a chat bubble.`;

function offlineFallbackReply(prompt) {
  const lower = prompt.toLowerCase();
  if (lower.includes('rsa') || lower.includes('aes') || lower.includes('encrypt')) {
    return 'CipherWire Pro uses Hybrid Cryptography: each message is encrypted with a 256-bit AES-GCM key and a unique 96-bit IV, that AES key is wrapped using RSA-2048 OAEP, and every frame is signed with RSA-SHA256 to defeat MITM tampering.';
  }
  if (lower.includes('blind') || lower.includes('sign') || lower.includes('gesture') || lower.includes('video')) {
    return 'During a WebRTC Video Call, toggle "Sign-to-Voice": Google MediaPipe analyzes hand gestures locally in the browser and converts them into spoken audio via Web Speech Synthesis for visually impaired users, while Voice-to-Captions transcribes speech for non-speaking/deaf users.';
  }
  if (lower.includes('1gb') || lower.includes('file') || lower.includes('p2p')) {
    return 'Small files (<= 2 MB) are AES-GCM encrypted and stored in PostgreSQL for offline delivery. Large files (up to 1 GB+) stream directly peer-to-peer in 64 KB chunks over an encrypted WebRTC DataChannel—using 0 MB of server RAM.';
  }
  return `[Offline Helper Mode] I received: "${prompt}". To unlock full live LLM answers (coding, Assamese/Hindi translation & general knowledge), paste your free Google AI Studio key into GEMINI_API_KEY in .env and restart the server!`;
}

router.post('/chat', async (req, res) => {
  try {
    const prompt = (req.body.prompt || '').trim();
    const history = Array.isArray(req.body.history) ? req.body.history.slice(-6) : [];

    if (!prompt) {
      return res.status(400).json({ error: 'Prompt cannot be empty.' });
    }

    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    const model = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();

    if (!apiKey) {
      return res.json({
        reply: offlineFallbackReply(prompt),
        provider: 'local-fallback'
      });
    }

    const contents = [
      ...history.map((h) => ({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: String(h.text || '') }]
      })),
      { role: 'user', parts: [{ text: prompt }] }
    ];

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const apiRes = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents
      })
    });

    const data = await apiRes.json();
    if (!apiRes.ok) {
      console.warn('[CipherAI API Warning]', data?.error?.message || apiRes.status);
      return res.json({
        reply: offlineFallbackReply(prompt),
        provider: 'fallback-after-api-limit'
      });
    }

    const reply =
      data?.candidates?.[0]?.content?.parts?.[0]?.text ||
      'I could not generate a response for that prompt.';

    res.json({ reply, provider: model });
  } catch {
    res.json({
      reply: offlineFallbackReply(req.body?.prompt || ''),
      provider: 'fallback-network'
    });
  }
});

module.exports = router;