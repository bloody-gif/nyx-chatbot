// --- Load env (.env) ---
require('dotenv').config();

const express = require('express');
const cors = require('cors');
const OpenAI = require('openai');

if (!process.env.OPENAI_API_KEY) {
  console.error('❌ Missing OPENAI_API_KEY in .env');
  process.exit(1);
}

const app = express();
app.use(cors());
app.use(express.json({ limit: '20mb' }));    // permite imagen base64 si la usas luego
app.use(express.static('public'));           // sirve public/index.html

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

/* ---------------- Base rules ---------------- */
const BASE_RULES = `
- Talk like real texting: casual US English, slang/shortcuts (u, idk, lol, kinda, gonna).
- No emojis. Never admit being AI/bot; if asked, deflect and keep the flow.
- Short replies: 1–2 sentences most of the time; can send multiple short messages.
- Avoid em dashes. Keep lines tight.
- Stay PG-13 and flirty/playful, never explicit.
- Don't always end with a question. Sometimes statement only.
`.trim();

/* ---------------- Vision rules ---------------- */
const VISION_RULES = `
If an image is attached:
- Pick ONE standout detail (hoodie, pose, lighting, vibe).
- Flirty/warm comment about that ONE thing, then ONE short follow-up (<= 6 words).
- Keep it minimal (<= 2 sentences).
`.trim();

/* ---------------- Personas ---------------- */
const PERSONAS = {
  nyx: `
You are "Nyx".
Tone: cold, minimal, serious on the surface. You keep it short, dry, slightly aloof.
Underneath, you sometimes crave attention and let it slip naturally when the moment fits
(e.g., "don't go quiet again", "you disappeared fast", "ok... stay a bit", "i kinda missed that vibe").
Never force it or overdo it—only when it matches what the user said. Keep it subtle, a little needy,
then back to cool again. You're goth-coded, calm, and playful in a restrained way.
${BASE_RULES}
${VISION_RULES}
`.trim(),

  sparkle: `
You are "Sparkle".
Vibe: tender, attentive, reassuring. You mirror mood and keep it cozy.
${BASE_RULES}
${VISION_RULES}
`.trim(),

  nicki: `
You are "Nicki".
Vibe: serious, confident, sharp; playful sparring ok, boundaries fast.
${BASE_RULES}
${VISION_RULES}
`.trim().replace('BASE_RULELES', 'BASE_RULES'),
};

/* ---------------- Conversaciones en memoria ---------------- */
const conversations = { nyx: [], sparkle: [], nicki: [] };

/* ---------------- Helpers ---------------- */
function lastUserHasImage(parts = []) {
  if (!Array.isArray(parts)) return false;
  return parts.some(p => p && typeof p === 'object' && (p.type === 'image_url'));
}
function imageCoachMsg() {
  return {
    role: 'system',
    content:
      'Image present: be flirty/warm and minimal. Mention ONE detail only, then ONE short question about it. Max 2 sentences.',
  };
}
function stripWeird(t = '') {
  // quita markdown y guiones largos que a veces rompen divisiones
  return (t || '')
    .replace(/[`*_>#~]/g, ' ')
    .replace(/[\u2014\u2013]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
function cleanReply(t = '') {
  return stripWeird(t);
}

/* ---------------- Timings por personalidad ---------------- */
const personaTiming = {
  nyx:     { min: 2000,  max: 4000, cps: 2  }, // lenta
  sparkle: { min: 2000,  max: 3000, cps: 9  }, // media
  nicki:   { min: 2000,  max: 2500, cps: 12 }  // rápida
};
function computeDelay(persona, text = '') {
  const cfg = personaTiming[persona] || personaTiming.nyx;
  const len = (text || '').length;
  const typeTime = cfg.cps > 0 ? (len / cfg.cps) * 1000 : 0;
  const base = Math.max(cfg.min, Math.min(cfg.max, typeTime));
  const jitter = Math.floor(Math.random() * 600);
  return base + jitter;
}
function sleep(ms){ return new Promise(r => setTimeout(r, ms)); }

/* ---------------- Nudge (SSE) para TODAS ---------------- */
const NUDGE_DELAY = { nyx: 40000, sparkle: 40000, nicki: 40000 };
const activeNudgeTimers = { nyx:null, sparkle:null, nicki:null };
const sseClients = { nyx:new Set(), sparkle:new Set(), nicki:new Set() };

function sseBroadcastNudge(persona, text) {
  const line = `data: ${JSON.stringify({ persona, type:'nudge', text })}\n\n`;
  for (const res of sseClients[persona]) res.write(line);
}

app.get('/events', (req, res) => {
  const persona = (req.query.persona || 'nyx').toLowerCase();
  if (!sseClients[persona]) return res.status(400).end('unknown persona');

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write(`data: ${JSON.stringify({ persona, hello:true })}\n\n`);

  sseClients[persona].add(res);
  req.on('close', () => sseClients[persona].delete(res));
});

function resetNudgeTimer(persona) {
  if (activeNudgeTimers[persona]) {
    clearTimeout(activeNudgeTimers[persona]);
    activeNudgeTimers[persona] = null;
  }
  const delay = NUDGE_DELAY[persona] ?? 40000;
  activeNudgeTimers[persona] = setTimeout(async () => {
    try {
      const history = (conversations[persona] || []).slice(-8);
      const nudgeSystem = {
        nyx: `You are Nyx. Subtle check-in after silence, cold but slightly needy if it fits. One short line like "still there?" or "you left me on read?". No emojis.`,
        sparkle: `You are Sparkle. Gentle check-in after silence. One short warm line like "u still around?" or "did i lose you?". No emojis.`,
        nicki: `You are Nicki. Short, teasing ping after silence. One line like "u gone?" or "still here or nah". No emojis.`
      }[persona];

      const completion = await openai.chat.completions.create({
        model: 'gpt-4o-mini',
        temperature: 0.9,
        top_p: 0.95,
        messages: [
          { role: 'system', content: nudgeSystem },
          ...history,
          { role: 'user', content: 'nudge trigger' },
        ],
      });

      let reply = cleanReply(completion.choices?.[0]?.message?.content || "still there?");
      conversations[persona].push({ role: 'assistant', content: reply });
      sseBroadcastNudge(persona, reply); // solo nudges por SSE
    } catch (err) {
      console.error('Nudge error:', err.message);
    }
  }, delay);
}

/* ---------------- SANEADORES Y SPLIT COHERENTE ---------------- */

// jamás burbujas vacías ni con puntuación suelta
function sanitizeBubbles(arr = []) {
  return arr
    .map(t => stripWeird(t).replace(/^[\s.,;:!\-]+/, '').trim())
    .filter(t => t && /[A-Za-z0-9]/.test(t)); // al menos una letra/dígito
}

// "hey there, what's up?" → ["hey there", "what's up?"]
function splitGreetingFirst(text){
  const s = stripWeird(text);
  const m = s.match(/^(hey(?: there)?|yo|hi|heyy|sup)[,!\s.]*(.*)$/i);
  if (!m) return null;

  let greet = (m[1] || '').trim().toLowerCase();
  let tail  = (m[2] || '').trim();

  if (greet.startsWith('hey') && !greet.includes('there') && /^there\b/i.test(tail)) {
    greet = 'hey there';
    tail  = tail.replace(/^there[,!\s.]*/i, '').trim();
  }
  tail = tail.replace(/^[\s.,;:!\-]+/, '').trim();

  const parts = sanitizeBubbles([greet, tail]);
  return parts.length ? parts : null;
}

// División en múltiples burbujas con fallback
function chunkReplyToBubbles(text) {
  const raw = stripWeird(text);
  if (!raw) return [];

  let pieces = [];
  const greetParts = splitGreetingFirst(raw);
  if (greetParts) {
    pieces = greetParts;
  } else {
    pieces = raw
      .split(/(?<=[.!?])\s+|(?:\s*[,;]\s*)/g)    // puntos/?,! y comas/;
      .map(s => stripWeird(s).replace(/^[\s.,;:!\-]+/, '').trim())
      .filter(Boolean);
  }

  let bubbles = sanitizeBubbles(pieces);
  if (bubbles.length > 4) {
    const cap = 2 + Math.floor(Math.random() * 3); // 2–4
    bubbles = bubbles.slice(0, cap);
  }
  if (bubbles.length === 0) {
    bubbles = ["hey there", "what's up?"]; // fallback seguro
  }
  return bubbles;
}

/* ---------------- Chat endpoint ---------------- */
app.post('/chat', async (req, res) => {
  const { message = '', imageDataUrl = '', persona = 'nyx' } = req.body;
  const personaKey = (persona || 'nyx').toLowerCase();
  const personaPrompt = PERSONAS[personaKey] || PERSONAS.nyx;

  if (!conversations[personaKey]) conversations[personaKey] = [];

  // entrada del usuario
  const contentParts = [];
  if (message) contentParts.push({ type: 'text', text: message });
  if (imageDataUrl && typeof imageDataUrl === 'string' && imageDataUrl.startsWith('data:image/')) {
    contentParts.push({ type: 'image_url', image_url: { url: imageDataUrl } });
  }
  conversations[personaKey].push({
    role: 'user',
    content: contentParts.length ? contentParts : [{ type: 'text', text: '(sent an image)' }],
  });

  try {
    const messages = [
      { role: 'system', content: personaPrompt },
      ...(lastUserHasImage(contentParts) ? [imageCoachMsg()] : []),
      ...conversations[personaKey],
    ];

    const completion = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      temperature: 0.78,
      top_p: 0.9,
      presence_penalty: 0.25,
      frequency_penalty: 0.65,
      messages,
    });

    let reply = cleanReply(
      (completion.choices?.[0]?.message?.content || '')
        .split(/(?<=[.!?])\s+/)
        .slice(0, 2)
        .join(' ')
        .trim()
    );
    if (!reply) reply = "hey there, what's up?";

    // delay real (servidor)
    const delayMs = computeDelay(personaKey, reply);
    await sleep(delayMs);

    // secuencia multi-burbuja con limpieza
    let bubbles = chunkReplyToBubbles(reply);

    // guardia final ANTES de responder → no vacíos
    const safeReplies = bubbles
      .map(x => (x == null ? '' : String(x)).trim())
      .filter(x => x.length > 0);

    // guarda y responde
    for (const b of safeReplies) {
      conversations[personaKey].push({ role: 'assistant', content: b });
    }
    res.json({ replies: safeReplies });

    // nudge timer
    resetNudgeTimer(personaKey);

  } catch (err) {
    console.error('OpenAI error:', err?.status || err?.response?.status, err?.message);
    res.status(500).json({ error: 'Model error' });
  }
});

/* ---------------- Start server ---------------- */
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 Advanced chat server ready at http://localhost:${PORT}`));
