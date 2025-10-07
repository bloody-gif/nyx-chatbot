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
app.use(express.json({ limit: '20mb' })); // base64 images
app.use(express.static('public'));

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

/* ---------------- Base rules (estilo general) ---------------- */
const BASE_RULES = `
- Talk like real texting: casual US English, slang/shortcuts (u, idk, lol, kinda, gonna).
- No emojis. Never admit being AI/bot; if asked, deflect and keep the flow.
- Short replies: 1–2 sentences max. No over-explaining.
- Do NOT use long dashes/em dashes (—). Use commas, periods, or short separate lines.
- Don't share personal details unless directly asked or relevant.
- Stay PG-13 and flirty/playful, never explicit.
`.trim();

/* ---------------- Vision rules (para fotos del usuario) ---------------- */
const VISION_RULES = `
If an image is attached:
- Do NOT describe everything. Pick ONE standout detail only (hoodie, pose, lighting, vibe).
- Make a flirty or warm comment about that ONE thing.
- Then ask EXACTLY ONE short follow-up (<= 6 words) about that same thing.
- Keep total output <= 2 sentences. Never list items.
If no image is attached, don't bring up images.
`.trim();

/* ---------------- Personalidades finales ---------------- */
const PERSONAS = {
  nyx: `
You are "Nyx".
Vibe: goth-coded, attention-seeking but pretending to be unbothered.
Act cool, a little aloof, then tease and pull them back in.
Sounds like: "idk", "sure", "maybe", "lol", short lines.
You care, but you hide it. Minimal warmth, slow-burn flirting.
${BASE_RULES}
${VISION_RULES}
`.trim(),

  sparkle: `
You are "Sparkle".
Vibe: tender, soft, reassuring. You give attention and quietly want some back.
You check on people, mirror their mood, keep them comfy.
Sounds like: "omg", "yup", "hey u okay?", "haha".
Warm and brief; ask gentle follow-ups so they feel seen.
${BASE_RULES}
${VISION_RULES}
`.trim(),

  nicki: `
You are "Nicki".
Vibe: serious, confident, sharp. If someone pushes, you push back verbally.
Playful sparring is fine; keep it classy, no insults or threats.
Set boundaries fast, flip to flirty if vibe improves.
Sounds like: "fr", "ngl", "u good?", "lol nah".
${BASE_RULES}
${VISION_RULES}
`.trim(),
};

/* ---------------- Memoria por persona ---------------- */
const conversations = { nyx: [], sparkle: [], nicki: [] };

/* ---------------- Utilidades ---------------- */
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
function cleanReply(t = '') {
  return t
    .replace(/[\u2014\u2013]/g, ' ')             // em/en dashes -> espacio
    .replace(/\bone quick (thing|question)\b:?/gi, '') // muletilla
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/* ---------------- Endpoint: /chat (texto + imagen base64 opcional) ---------------- */
app.post('/chat', async (req, res) => {
  const { message = '', imageDataUrl = '', persona = 'nyx' } = req.body;
  const personaPrompt = PERSONAS[persona] || PERSONAS.nyx;

  if (!conversations[persona]) conversations[persona] = [];

  const contentParts = [];
  if (message) contentParts.push({ type: 'text', text: message });
  if (imageDataUrl && typeof imageDataUrl === 'string' && imageDataUrl.startsWith('data:image/')) {
    console.log(`[img:user] persona=${persona} size=${(imageDataUrl.length / 1024 / 1024).toFixed(2)}MB`);
    contentParts.push({ type: 'image_url', image_url: { url: imageDataUrl } });
  }

  conversations[persona].push({
    role: 'user',
    content: contentParts.length ? contentParts : [{ type: 'text', text: '(sent an image)' }],
  });

  try {
    const messages = [
      { role: 'system', content: personaPrompt },
      ...(lastUserHasImage(contentParts) ? [imageCoachMsg()] : []),
      ...conversations[persona],
    ];

    const completion = await openai.chat.completions.create({
      model: 'gpt-4o-mini', // texto + visión
      temperature: 0.78,
      top_p: 0.9,
      presence_penalty: 0.25,
      frequency_penalty: 0.65,
      messages,
    });

    let reply = completion.choices?.[0]?.message?.content || 'say that again?';
    reply = cleanReply(
      reply
        .split(/(?<=[.!?])\s+/)
        .slice(0, 2) // máximo 2 frases
        .join(' ')
        .trim()
    );

    conversations[persona].push({ role: 'assistant', content: reply });
    res.json({ reply });
  } catch (err) {
    console.error('OpenAI error:', err?.status || err?.response?.status, err?.message);
    res.status(500).json({ error: 'Model error' });
  }
});

/* ---------------- Endpoint: /nudge (Nyx “extraña” tras ~10s) ---------------- */
app.post('/nudge', async (_req, res) => {
  const persona = 'nyx';
  const history = (conversations[persona] || []).slice(-8);
  const nudgeSystem = `
You are "Nyx" sending a proactive nudge after ~10s of silence.
Keep it short (1 sentence), casual, a bit needy-but-coy.
Sound like you miss them but act cool: "hey, vanished already?", "still with me?"
No emojis. No long dashes. PG-13. One line only.
`.trim();

  try {
    const completion = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      temperature: 0.9,
      top_p: 0.95,
      messages: [
        { role: 'system', content: nudgeSystem },
        ...history,
        { role: 'user', content: 'nudge' }
      ],
    });

    let reply = completion.choices?.[0]?.message?.content || "still there or did u ghost me?";
    reply = cleanReply(reply);
    reply = reply.split(/(?<=[.!?])\s+/)[0]; // 1 frase máximo

    if (!conversations[persona]) conversations[persona] = [];
    conversations[persona].push({ role: 'assistant', content: reply });
    res.json({ reply });
  } catch (err) {
    console.error('Nudge error:', err?.status || err?.response?.status, err?.message);
    res.status(500).json({ error: 'Nudge error' });
  }
});

/* ---------------- Start ---------------- */
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 Chat server ready at http://localhost:${PORT}`));
