// Jawab gambar dengan AI multimodal.
// Urutan: Gemini (beberapa model) -> OpenRouter (beberapa model gratis).
// Kalau satu model sibuk/rate limit/error, otomatis lanjut ke berikutnya.
import config from "../config.js";
import { withStickers } from "./stickers.js";

const TIMEOUT_MS = 25000; // model yang hang jangan menahan balasan lama; langsung coba model berikutnya
const RETRY_DELAY_MS = 1500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isTransient = (status, msg) =>
  [408, 429, 500, 502, 503, 504].includes(status) ||
  /rate.?limit|overload|high demand|unavailable|try again|temporar|provider returned/i.test(msg || "");

function httpError(status, message) {
  const e = new Error(message || `HTTP ${status}`);
  e.status = status;
  return e;
}

// ---- Gemini ----
async function callGemini(model, { base64, mime, prompt, history, system }) {
  const cfg = config.vision.gemini;
  const contents = [
    ...history.map((h) => ({ role: h.role === "assistant" ? "model" : "user", parts: [{ text: h.content }] })),
    { role: "user", parts: [{ inlineData: { mimeType: mime, data: base64 } }, { text: prompt }] },
  ];
  const body = {
    contents,
    generationConfig: { temperature: config.groq.temperature ?? 0.8, maxOutputTokens: cfg.maxTokens || 8192 },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };

  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw httpError(res.status, data?.error?.message);
  const cand = data?.candidates?.[0];
  const text = cand?.content?.parts?.map((p) => p.text || "").join("").trim();
  if (!text) throw new Error(cand?.finishReason === "SAFETY" ? "diblokir filter keamanan" : "respons kosong");
  return text;
}

// ---- OpenRouter ----
async function callOpenRouter(model, { base64, mime, prompt, history, system }) {
  const cfg = config.vision.openrouter;
  // Beberapa model (mis. Gemma) menolak role "system" dengan HTTP 400 -> gabungkan ke pesan user
  const noSystemRole = /gemma/i.test(model);
  const messages = [
    ...(system && !noSystemRole ? [{ role: "system", content: system }] : []),
    ...history,
    {
      role: "user",
      content: [
        { type: "text", text: system && noSystemRole ? `${system}\n\n${prompt}` : prompt },
        { type: "image_url", image_url: { url: `data:${mime};base64,${base64}` } },
      ],
    },
  ];
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      "Content-Type": "application/json",
      "X-Title": config.botName,
    },
    body: JSON.stringify({ model, messages, temperature: config.groq.temperature ?? 0.8, max_tokens: cfg.maxTokens || 4096 }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw httpError(res.status, data?.error?.metadata?.raw || data?.error?.message);
  const c = data?.choices?.[0]?.message?.content;
  const text = (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p.text || "").join("") : "").trim();
  if (!text) throw new Error("respons kosong");
  return text;
}

const PROVIDERS = { gemini: callGemini, openrouter: callOpenRouter };

/**
 * @param {{buffer: Buffer, mime: string, prompt?: string, history?: Array<{role:string,content:string}>}} o
 * @returns {Promise<string>} jawaban
 */
export async function askVision({ buffer, mime, prompt, history = [] }) {
  const v = config.vision;
  const args = {
    base64: buffer.toString("base64"),
    mime: mime || "image/jpeg",
    prompt: prompt || v.defaultPrompt,
    history,
    system: withStickers(v.system || config.groq.system),
  };
  const errors = [];

  for (const name of v.order) {
    const cfg = v[name];
    if (!cfg?.apiKey) continue;
    let keyBad = false;
    for (const model of cfg.models) {
      if (keyBad) break;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          return await PROVIDERS[name](model, args);
        } catch (e) {
          const msg = e.name === "TimeoutError" ? "timeout" : e.message;
          console.error(`[vision] ${name}/${model}:`, msg);
          if (e.status === 401 || e.status === 403) {
            errors.push(`${name}: API key ditolak (${e.status})`);
            keyBad = true; // ganti provider
            break;
          }
          if (isTransient(e.status, msg) && attempt === 1) {
            await sleep(RETRY_DELAY_MS);
            continue;
          }
          errors.push(`${name}/${model}: ${String(msg).slice(0, 120)}`);
          break; // model berikutnya
        }
      }
    }
  }
  const err = new Error("Semua model gambar gagal");
  err.details = errors.length ? errors : ["Fitur baca gambar belum aktif: isi GEMINI_API_KEY atau OPENROUTER_API_KEY di file .env"];
  throw err;
}
