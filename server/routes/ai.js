/**
 * FILE: server/routes/ai.js
 * PURPOSE: Fast @XongjogAI Assistant + Instant Private Multilingual Translator
 */

const express = require('express');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

const LANG_CODES = {
  english: 'en',
  assamese: 'as',
  hindi: 'hi',
  bengali: 'bn',
  nepali: 'ne',
  spanish: 'es',
  french: 'fr',
  german: 'de',
  japanese: 'ja',
  korean: 'ko',
  chinese: 'zh-CN',
  arabic: 'ar',
  russian: 'ru',
  portuguese: 'pt',
  tamil: 'ta',
  telugu: 'te',
  marathi: 'mr',
  gujarati: 'gu',
  punjabi: 'pa',
  urdu: 'ur'
};

async function callGemini(systemPrompt, userPrompt, opts = {}) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;

  const {
    fast = false,
    maxOutputTokens = fast ? 120 : 800,
    timeoutMs = fast ? 7000 : 20000
  } = opts;

  const envModel = (process.env.GEMINI_MODEL || '').trim();
  const preferred = fast
    ? ['gemini-3.5-flash-lite', 'gemini-3.8-flash', envModel]
    : [envModel, 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];

  const models = Array.from(new Set(preferred.filter(Boolean)));
  let lastError = 'Gemini API request failed';

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: fast ? 0.1 : 0.4,
            maxOutputTokens
          }
        })
      });

      if (response.ok) {
        const data = await response.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) return text.trim();
      } else {
        const errBody = await response.text().catch(() => '');
        lastError = `HTTP ${response.status}: ${errBody.slice(0, 180)}`;
      }
    } catch (err) {
      lastError = err.name === 'TimeoutError' ? `Timed out on ${model}` : err.message;
    }
  }

  throw new Error(lastError);
}

async function fallbackTranslate(text, targetLang) {
  const tl = LANG_CODES[targetLang.toLowerCase()] || 'en';
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error('Fallback translator unavailable');
  const data = await res.json();
  const translated = Array.isArray(data?.[0])
    ? data[0].map((part) => (Array.isArray(part) ? part[0] : '')).join('')
    : text;
  const detectedLang = typeof data?.[2] === 'string' ? data[2].toUpperCase() : 'AUTO';
  return { translated: translated.trim() || text, detectedLang };
}

// --- SECTION 1: @XongjogAI Chat Assistant ---
router.post('/chat', async (req, res) => {
  try {
    const prompt = String(req.body.prompt || '').trim();
    if (!prompt) {
      return res.status(400).json({ error: 'Prompt cannot be empty.' });
    }

    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      return res.json({
        reply:
          `[Offline Mode] I received: "${prompt}".\n\n` +
          `Add GEMINI_API_KEY=your_key to server/.env and restart the server to unlock live @XongjogAI.`
      });
    }

    const reply = await callGemini(
      'You are @XongjogAI, a helpful, concise assistant inside Xongjog (an end-to-end encrypted messaging app built in Assam). You understand English, Assamese (including Romanized Assamese), Hindi/Hinglish, Bengali, and global languages.',
      prompt,
      { fast: false }
    );

    res.json({ reply: reply || 'No response generated.' });
  } catch (err) {
    res.status(500).json({ error: `AI error: ${err.message}` });
  }
});

// --- SECTION 2: Instant Private Any-Language Translator ---
router.post('/translate', async (req, res) => {
  try {
    const text = String(req.body.text || '').trim();
    const targetLang = String(req.body.targetLang || 'English').trim();

    if (!text) {
      return res.status(400).json({ error: 'Message text is empty.' });
    }

    const apiKey = (process.env.GEMINI_API_KEY || '').trim();

    if (apiKey) {
      try {
        const systemPrompt =
          'Translate the chat message (including Romanized Assamese, Hinglish, Banglish, or slang like "oieeee hun na", "tumi kene asa") naturally into ' +
          `${targetLang}. Return ONLY JSON: {"detectedLang":"Language","translated":"text"}`;

        const raw = await callGemini(systemPrompt, text, { fast: true, maxOutputTokens: 120, timeoutMs: 7000 });
        const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        const parsed = JSON.parse(cleaned);
        if (parsed?.translated) {
          return res.json({
            translated: String(parsed.translated).trim(),
            detectedLang: String(parsed.detectedLang || 'Auto'),
            targetLang,
            engine: 'XongjogAI'
          });
        }
      } catch {
        // Fall through to instant fallback translator if Gemini times out or fails
      }
    }

    const fb = await fallbackTranslate(text, targetLang);
    res.json({
      translated: fb.translated,
      detectedLang: fb.detectedLang,
      targetLang,
      engine: 'Standard'
    });
  } catch (err) {
    res.status(500).json({ error: `Translation failed: ${err.message}` });
  }
});

module.exports = router;