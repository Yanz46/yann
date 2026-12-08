import "./lib/secrets.js";
import * as baileys from "@whiskeysockets/baileys";
import pino from "pino";
import fs from "fs";
import readline from "readline";
import { spawn } from "child_process";
import config from "./config.js";
import { splitTextAndTables, renderTableImage } from "./lib/table-image.js";
import * as personal from "./lib/personal.js";
import * as settings from "./lib/settings.js";
import { extractUrl, downloadMedia, buildCaption } from "./lib/download.js";
import * as nexray from "./lib/nexray.js";
import { askVision } from "./lib/vision.js";
import * as swhd from "./lib/swhd.js";
import * as jadibot from "./lib/jadibot.js";
import * as stickers from "./lib/stickers.js";
import * as qris from "./lib/qris.js";
import * as stc from "./lib/stcaudio.js";
import * as mediaTools from "./lib/media.js";
import * as antimedia from "./lib/antimedia.js";
import * as control from "./lib/control.js";
import * as logger from "./lib/logger.js";
import * as banner from "./lib/banner.js";
import * as menu from "./lib/menu.js";
import * as kit from "./lib/kit.js";
import * as fun from "./lib/fun.js";
import * as tools from "./lib/tools.js";
import * as stats from "./lib/stats.js";
import * as dashboard from "./lib/dashboard.js";
import * as chatcontrol from "./lib/chatcontrol.js";

// Satu error yang tak tertangkap (mis. kirim pesan gagal saat koneksi putus) jangan sampai mematikan bot.
process.on("unhandledRejection", (e) => {
  console.error("[unhandledRejection]", e?.message || e);
  stats.onError(e?.message || String(e), "unhandledRejection");
});
process.on("uncaughtException", (e) => {
  console.error("[uncaughtException]", e?.message || e);
  stats.onError(e?.message || String(e), "uncaughtException");
});

// Kompatibel dengan berbagai versi Baileys (export default bisa berbeda)
const makeWASocket =
  typeof baileys.default === "function"
    ? baileys.default
    : typeof baileys.default?.default === "function"
      ? baileys.default.default
      : baileys.makeWASocket;
const { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, downloadMediaMessage, normalizeMessageContent } =
  baileys.useMultiFileAuthState ? baileys : baileys.default;

// Folder sesi bisa diarahkan ke penyimpanan internal (/sdcard) lewat start.sh
const SESSION_DIR = process.env.YANN_SESSION_DIR || "session";
// dibaca tiap request (bukan konstanta) supaya key baru dari dashboard langsung dipakai
const apiKey = () => config.groq.apiKey;
const API_URL = config.groq.url;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Waktu bot ini mulai jalan (detik). Pesan yang dikirim SEBELUM ini (saat bot mati) diabaikan, tidak diproses/diunduh.
const BOOT_TS = Math.floor(Date.now() / 1000);
const PREFIXES = [...new Set([".", config.prefix])];
// Update v2_36: AI dimatikan sekali sampai owner/admin mengetik .ai on
if (!settings.get("aiOffV36", false)) { settings.set("aiPersonalChat", false); settings.set("aiOffV36", true); }

const COMMANDS = ["addpersonal", "delpersonal", "listpersonal", "addadmin", "deladmin", "listadmin", "cekidgb", "id", "restart", "personalchat", "personalgrup", "private", "botchat", "botgrup", "botgroup", "self", "public", "cuaca", "cekip", "ceknomor", "cariip"];
const OWNER_ONLY = ["addadmin", "deladmin", "cekip", "ceknomor", "cariip"];
const OWNERS = [...new Set([...(config.owner || []), ...(config.controller || [])].map(personal.normalizeNumber).filter(Boolean))];
const CONTROL_CMDS = ["kirim", "send", "listkirim", "batalikirim", "hapuskirim", "block", "blok", "unblock", "unblok", "listblock", "listblok", "hapuschat", "delchat"];

// pesan terakhir per chat (untuk .hapuschat, WhatsApp butuh kunci pesan terakhir)
const lastMsgs = new Map();
const tsOf = (m) => Number(m.messageTimestamp?.toString?.() ?? m.messageTimestamp) || Math.floor(Date.now() / 1000);

// ---------- AI ----------
const memory = new Map(); // jid -> [{role, content}] (di RAM saja)
const MEM_MAX = 16; // ~8 giliran obrolan terakhir

// Teks pesan yang sedang di-reply (kalau ada), supaya AI tahu "ini balasan untuk pesan yang mana"
function quotedTextOf(msg, max = 300, flat = true) {
  const m = msg.message || {};
  const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m;
  const ctx = (inner.extendedTextMessage || inner.imageMessage || inner.videoMessage)?.contextInfo;
  const q = ctx?.quotedMessage;
  if (!q) return "";
  const t = q.conversation || q.extendedTextMessage?.text || q.imageMessage?.caption || q.videoMessage?.caption || "";
  return (flat ? t.replace(/\s+/g, " ") : t).trim().slice(0, max);
}

// Permintaan yang memang butuh jawaban panjang (kode, tulisan, penjelasan, langkah-langkah)
const WANTS_LONG = /\b(kode|code|script|program|fungsi|bikinin|buatkan|buatin|tuliskan|tulis|jelaskan|jelasin|detail|panjang|artikel|esai|essay|cerita|puisi|tabel|rangkum|ringkas|terjemah|translate|langkah|tutorial|cara)\b/i;
const SHORT_REMINDER = "Ingat: balas SUPER singkat, 1 kalimat pendek aja (maks ~15 kata). Jangan ngoceh.";

// Jaring pengaman: kalau model tetap ngoceh, potong jadi 1-2 kalimat pertama (kode tidak disentuh)
function shortenAnswer(answer) {
  if (answer.includes("```") || answer.includes("|")) return answer;
  const { text, name } = stickers.extract(answer);
  if (text.length <= 260) return answer;
  const sentences = text.split(/(?<=[.!?…])\s+/);
  let out = sentences.slice(0, 2).join(" ");
  if (out.length > 260) out = sentences[0];
  if (out.length > 260) out = out.slice(0, 257).trimEnd() + "...";
  return name ? `${out} [stiker:${name}]` : out;
}

// Pesan error AI yang ramah. Detail teknis (status/isi respons) hanya untuk owner; user biasa tidak perlu melihatnya.
function aiErrorText(e, owner) {
  const m = String(e?.message || e);
  let why = "AI lagi error, coba lagi nanti.";
  if (/belum diisi/.test(m)) why = "AI belum disiapkan (API key belum diisi). Kabari pemilik bot.";
  else if (/Groq (401|403)/.test(m)) why = "API key AI ditolak. Kabari pemilik bot.";
  else if (/Groq 429/.test(m)) why = "AI lagi kena batas pemakaian, coba lagi sebentar lagi.";
  else if (e?.name === "TimeoutError") why = "AI kelamaan mikir, coba lagi.";
  return owner ? `${why}\n\n(${m.slice(0, 300)})` : why;
}
function requireGroqKey() {
  if (!apiKey()) throw new Error("GROQ_API_KEY belum diisi (isi di file .env atau lewat dashboard)");
}

async function askAI(jid, question) {
  requireGroqKey();
  const hist = memory.get(jid) || [];
  const long = WANTS_LONG.test(question);
  const messages = [
    { role: "system", content: stickers.withStickers(config.groq.system) },
    ...hist,
    ...(long ? [] : [{ role: "system", content: SHORT_REMINDER }]),
    { role: "user", content: question },
  ];
  const body = {
    model: config.groq.model,
    messages,
    temperature: config.groq.temperature ?? 0.8,
  };
  if (config.groq.maxTokens) body.max_completion_tokens = config.groq.maxTokens; // kosong = tanpa batas
  if (config.groq.reasoningEffort) body.reasoning_effort = config.groq.reasoningEffort;

  const res = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey()}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000), // jangan menggantung selamanya kalau Groq tidak membalas
  });
  if (!res.ok) throw new Error(`Groq ${res.status}: ${await res.text()}`);
  const data = await res.json();
  let answer = data.choices?.[0]?.message?.content?.trim() || "hmm, bentar coba lagi dong";
  if (!long) answer = shortenAnswer(answer);

  hist.push({ role: "user", content: question }, { role: "assistant", content: answer });
  memory.set(jid, hist.slice(-MEM_MAX));
  return answer;
}

// Satu kali tanya AI tanpa riwayat & tanpa gaya gaul (dipakai .tr dan .rangkum)
async function oneShot(system, user) {
  requireGroqKey();
  const body = {
    model: config.groq.model,
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
    temperature: 0.3,
  };
  if (config.groq.reasoningEffort) body.reasoning_effort = config.groq.reasoningEffort;
  const res = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey()}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`Groq ${res.status}`);
  const data = await res.json();
  const out = data.choices?.[0]?.message?.content?.trim();
  if (!out) throw new Error("jawaban AI kosong");
  return out;
}

// Jawab gambar (kirim gambar / reply gambar). Riwayat chat ikut dipakai supaya nyambung.
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
async function askAIImage(sock, jid, media, caption) {
  const buffer = await downloadMediaMessage(media, "buffer", {}, { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage });
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error("gambar terlalu besar (>15MB)");
  const hist = memory.get(jid) || [];
  const answer = await askVision({
    buffer,
    mime: media.message.imageMessage.mimetype,
    prompt: caption,
    history: hist,
  });
  hist.push({ role: "user", content: `[kirim gambar] ${caption || ""}`.trim() }, { role: "assistant", content: answer });
  memory.set(jid, hist.slice(-MEM_MAX));
  return answer;
}

const cleanText = (t) =>
  t.replace(/\*\*(.+?)\*\*/g, "*$1*").replace(/^#{1,6}\s*/gm, "").trim();

// Teks dipecah per paragraf (maks 3 bubble) dan dikirim dengan jeda kecil
// supaya terasa kayak orang ngetik. Tabel dikirim sebagai gambar.
const MAX_MSG_LEN = 60000; // batas aman 1 pesan WhatsApp

// Pecah teks yang sangat panjang di batas baris supaya tidak ditolak WhatsApp
function splitLong(t) {
  const out = [];
  while (t.length > MAX_MSG_LEN) {
    let cut = t.lastIndexOf("\n", MAX_MSG_LEN);
    if (cut < MAX_MSG_LEN / 2) cut = MAX_MSG_LEN;
    out.push(t.slice(0, cut));
    t = t.slice(cut);
  }
  if (t.trim()) out.push(t);
  return out;
}

// Pisahkan blok kode (```...```) dari teks biasa. Blok kode dikirim utuh
// dalam satu pesan supaya gampang disalin, tidak dipotong per paragraf.
function splitCode(content) {
  const parts = [];
  const re = /```[\s\S]*?```/g;
  let last = 0, m;
  while ((m = re.exec(content))) {
    if (m.index > last) parts.push({ code: false, t: content.slice(last, m.index) });
    parts.push({ code: true, t: m[0].replace(/^```[^\n]*\n/, "```\n") }); // buang label bahasa (```html)
    last = m.index + m[0].length;
  }
  if (last < content.length) parts.push({ code: false, t: content.slice(last) });
  return parts;
}

// Teks biasa dipecah per paragraf (maks 3 bubble) dengan jeda kecil seperti
// orang ngetik. Kode dikirim utuh. Tabel dikirim sebagai gambar.
async function sendAIAnswer(sock, jid, msg, answer) {
  const { text: cleanAnswer, name: stickerName } = stickers.extract(answer); // buang tag [stiker:xxx] dari teks
  answer = cleanAnswer;
  let quoted = msg;
  let sent = 0;
  const opts = () => (quoted ? { quoted } : {});
  const done = () => { quoted = null; sent++; };
  const pause = async (len) => {
    if (!sent) return;
    await sock.sendPresenceUpdate("composing", jid);
    await sleep(Math.min(1800, 500 + len * 25));
  };
  const sendText = async (text) => {
    for (const piece of splitLong(text)) {
      await pause(piece.length);
      await sock.sendMessage(jid, { text: piece }, opts());
      done();
    }
  };

  for (const seg of splitTextAndTables(answer)) {
    if (seg.type === "table") {
      try {
        const png = await renderTableImage(seg);
        await pause(100);
        await sock.sendMessage(jid, { image: png }, opts());
        done();
      } catch (e) {
        console.error("Gagal render tabel, kirim sebagai teks:", e.message);
        await sendText([seg.header.join(" | "), ...seg.rows.map((r) => r.join(" | "))].join("\n"));
      }
      continue;
    }
    for (const part of splitCode(seg.content)) {
      if (part.code) {
        await sendText(part.t.trim());
        continue;
      }
      let chunks = cleanText(part.t).split(/\n{2,}/).map((x) => x.trim()).filter(Boolean);
      if (chunks.length > 3) chunks = [chunks[0], chunks[1], chunks.slice(2).join("\n\n")];
      for (const c of chunks) await sendText(c);
    }
  }

  // stiker otomatis (kalau AI memilih satu dan jedanya sudah cukup)
  let stickerSent = false;
  if (stickerName && stickers.allow(jid)) {
    const buf = stickers.load(stickerName);
    if (buf) {
      await pause(30);
      await sock.sendMessage(jid, { sticker: buf }, opts());
      done();
      stickerSent = true;
    }
  }
  stickers.tick(jid, stickerSent);
  if (!sent && !stickerSent) await sock.sendMessage(jid, { text: "🗿" }, opts()); // AI cuma kirim tag stiker tapi lagi ditahan jedanya
}

// ---------- helper pesan ----------
function getText(msg) {
  const m = msg.message || {};
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    m.documentWithCaptionMessage?.message?.documentMessage?.caption ||
    menu.pickedCommand(m) || // user klik tombol/daftar menu -> dianggap mengetik perintah itu
    ""
  );
}

// Semua kemungkinan ID pengirim (Baileys baru bisa pakai @lid + nomor asli di *Alt)
const uniq = (a) => [...new Set(a.filter(Boolean))];
function senderIds(msg, isGroup) {
  const k = msg.key;
  const raw = isGroup ? [k.participant, k.participantAlt] : [k.remoteJid, k.remoteJidAlt];
  return uniq(raw.map(personal.userPart));
}

function isOwner(msg, isGroup, sub = false) {
  if (msg.key.fromMe && !sub) return true; // diketik dari HP nomor bot (bukan jadibot)
  return senderIds(msg, isGroup).some((id) => OWNERS.includes(id));
}

function isAdmin(msg, isGroup) {
  return senderIds(msg, isGroup).some((id) => personal.admins.has(id));
}

// ID dari @mention atau dari pesan yang di-reply
function mentionIds(msg) {
  const m = msg.message || {};
  const ctx = (m.extendedTextMessage || m.imageMessage || m.videoMessage)?.contextInfo;
  const ids = [...(ctx?.mentionedJid || [])];
  if (!ids.length && ctx?.participant) ids.push(ctx.participant);
  return uniq(ids.map(personal.userPart));
}

// Mode "number" (default): yang dijawab hanya NOMOR yang ada di daftar personal,
//   baik di DM maupun di grup mana pun. Anggota grup lain tidak dijawab.
// Mode "group": grup yang ada di daftar -> semua anggotanya dijawab.
function isAllowed(msg, jid, isGroup) {
  const byNumber = senderIds(msg, isGroup).some((id) => personal.has(id));
  if (!isGroup) return byNumber;
  return config.groupMode === "group" ? personal.has(jid) : byNumber;
}

// Mengubah argumen jadi daftar ID untuk disimpan
async function resolveTargets(sock, args, msg, jid, isGroup, forAdmin = false) {
  const mi = mentionIds(msg);
  if (mi.length) return mi; // @mention atau reply pesan orangnya
  const raws = args.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean);
  if (!raws.length) {
    if (forAdmin) return isGroup ? [] : senderIds(msg, false); // DM: lawan bicara
    if (isGroup) return config.groupMode === "group" ? [jid] : []; // grup: harus tag/reply orangnya
    return senderIds(msg, false); // DM: lawan bicara
  }
  const out = [];
  for (const raw of raws) {
    const link = raw.match(/chat\.whatsapp\.com\/([A-Za-z0-9]+)/);
    if (link) {
      try {
        const info = await sock.groupGetInviteInfo(link[1]);
        if (info?.id) out.push(info.id);
      } catch (e) { console.error("Gagal baca link grup:", e.message); }
      continue;
    }
    if (raw.includes("@g.us")) { out.push(raw); continue; }
    const digits = raw.replace(/\D/g, "");
    if (digits.length >= 16) { out.push(`${digits}@g.us`); continue; } // ID grup
    const num = personal.normalizeNumber(raw);
    if (num) out.push(num);
  }
  return uniq(out);
}

const label = (id) => (id.endsWith("@g.us") ? `grup ${id}` : `+${id}`);

// Restart: kalau dijalankan lewat start.sh (YANN_SUPERVISED) cukup keluar dengan
// kode 42 dan start.sh yang menyalakan lagi. Kalau tidak (mis. di panel/pm2),
// bot menyalakan salinan dirinya sendiri lalu keluar.
function restartProcess() {
  try { stats.flush?.(); } catch {}
  try { dashboard.stop(); chatcontrol.stop(); } catch {} // lepas port dashboard supaya salinan baru tidak bentrok
  if (process.env.YANN_SUPERVISED) process.exit(42);
  const child = spawn(process.argv[0], process.argv.slice(1), {
    detached: true,
    stdio: "inherit",
    env: process.env,
  });
  child.unref();
  process.exit(0);
}

const parseOnOff = (v) => {
  v = String(v || "").trim().toLowerCase();
  if (["on", "1", "aktif", "enable", "true"].includes(v)) return true;
  if (["off", "0", "mati", "disable", "false"].includes(v)) return false;
  return null;
};

const parseInvite = (raw) => {
  const m = String(raw).match(/chat\.whatsapp\.com\/([A-Za-z0-9]+)/);
  if (m) return m[1];
  return /^[A-Za-z0-9]{20,}$/.test(String(raw).trim()) ? String(raw).trim() : null;
};

async function handleCommand(sock, msg, jid, isGroup, cmd, args) {
  const reply = (text) => sock.sendMessage(jid, { text }, { quoted: msg });

  if (cmd === "id") {
    const who = senderIds(msg, isGroup).map((x) => `+${x}`).join(", ") || "-";
    return reply(`ID chat: ${jid}\nPengirim: ${who}`);
  }

  if (cmd === "restart") {
    await reply("restart dulu ya, bentar...");
    settings.set("restartNotify", jid);
    setTimeout(restartProcess, 1000);
    return;
  }

  // .cuaca [kota] — cuaca sekitar (Open-Meteo, gratis tanpa key)
  if (cmd === "cuaca") {
    const city = (args || "").trim();
    if (!city) {
      return reply(usageMsg(".cuaca [kota]", ".cuaca jakarta", [
        "Contoh: .cuaca bandung, .cuaca surabaya",
        "Lokasi dari nomor/IP tidak selalu akurat; sebutkan kota biar tepat.",
      ]));
    }
    try {
      await reply("bentar, cek cuaca...");
      const geo = await fetch(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=id&format=json`,
        { signal: AbortSignal.timeout(15000) }
      ).then((r) => r.json());
      const place = geo?.results?.[0];
      if (!place) return reply(failMsg("cuaca", `Kota "${city}" tidak ditemukan.`));
      const { latitude, longitude, name, admin1, country } = place;
      const w = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&timezone=auto`,
        { signal: AbortSignal.timeout(15000) }
      ).then((r) => r.json());
      const c = w?.current || {};
      const codeMap = {
        0: "cerah", 1: "sebagian berawan", 2: "berawan", 3: "mendung",
        45: "berkabut", 48: "kabut beku", 51: "gerimis ringan", 61: "hujan ringan",
        63: "hujan", 65: "hujan lebat", 80: "hujan lokal", 95: "badai petir",
      };
      const desk = codeMap[c.weather_code] || `kode ${c.weather_code ?? "?"}`;
      const loc = [name, admin1, country].filter(Boolean).join(", ");
      return reply(
        `\`CUACA\`\n> *${loc}*\n\n` +
        `- Suhu: ${c.temperature_2m ?? "?"}°C (terasa ${c.apparent_temperature ?? "?"}°C)\n` +
        `- Kelembapan: ${c.relative_humidity_2m ?? "?"}%\n` +
        `- Angin: ${c.wind_speed_10m ?? "?"} km/j\n` +
        `- Kondisi: ${desk}`
      );
    } catch (e) {
      return reply(failMsg("cuaca", e.message));
    }
  }

  // Admin only: .cekip [ip], .ceknomor [nomor], .cariip [nomor]
  if (cmd === "cekip") {
    const ip = (args || "").trim().split(/\s+/)[0];
    if (!ip || !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
      return reply(usageMsg(".cekip [ip]", ".cekip 8.8.8.8"));
    }
    try {
      await reply("bentar, cek IP...");
      const d = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,message,country,regionName,city,isp,org,as,query,lat,lon`, {
        signal: AbortSignal.timeout(12000),
      }).then((r) => r.json());
      if (d.status !== "success") return reply(failMsg("cekip", d.message || "gagal"));
      return reply(
        `\`CEK IP\`\n> *${d.query}*\n\n` +
        `- Negara: ${d.country || "-"}\n` +
        `- Wilayah: ${d.regionName || "-"}\n` +
        `- Kota: ${d.city || "-"}\n` +
        `- ISP: ${d.isp || "-"}\n` +
        `- Org: ${d.org || "-"}\n` +
        `- AS: ${d.as || "-"}\n` +
        `- Koordinat: ${d.lat ?? "?"}, ${d.lon ?? "?"}`
      );
    } catch (e) {
      return reply(failMsg("cekip", e.message));
    }
  }

  if (cmd === "ceknomor" || cmd === "cariip") {
    const raw = (args || "").trim().replace(/[^\d+]/g, "");
    const num = personal.normalizeNumber(raw);
    if (!num) {
      return reply(usageMsg(`.${cmd} [nomor]`, `.${cmd} 628123456789`, [
        "Fitur admin. Lookup nomor ke IP publik tidak tersedia secara akurat;",
        "bot hanya menampilkan format & status dasar nomor.",
      ]));
    }
    // WhatsApp tidak memberi IP user. Kita validasi format + coba onWhatsApp jika ada.
    let onWa = null;
    try {
      if (typeof sock.onWhatsApp === "function") {
        const r = await sock.onWhatsApp(`${num}@s.whatsapp.net`);
        onWa = Array.isArray(r) ? r[0] : r;
      }
    } catch {}
    return reply(
      `\`CEK NOMOR\`\n> *+${num}*\n\n` +
      `- Format: valid (E.164-ish)\n` +
      `- JID: ${num}@s.whatsapp.net\n` +
      `- Di WhatsApp: ${onWa?.exists ? "ya ✅" : onWa ? "tidak / tidak diketahui" : "tidak dicek"}\n` +
      `- LID: ${onWa?.lid || "-"}\n\n` +
      `_Catatan: IP dari nomor tidak bisa didapat lewat WhatsApp. Pakai .cekip kalau sudah punya IP._`
    );
  }

  // .self / .public : mode global bot
  //   .self   = hanya owner & admin yang dilayani (botChat + botGrup OFF)
  //   .public = semua orang dilayani (botChat + botGrup ON, personal OFF)
  if (cmd === "self" || cmd === "public") {
    if (!isOwner(msg, isGroup)) return reply("Fitur ini khusus owner.");
    const makePublic = cmd === "public";
    settings.set("botChat", makePublic);
    settings.set("botGrup", makePublic);
    if (makePublic) {
      settings.set("personalChat", false);
      settings.set("personalGroup", false);
    }
    return reply(makePublic
      ? "`MODE PUBLIC`\n> ON ✅\n\n- Semua orang bisa pakai bot (chat pribadi & grup)\n- Kembali ke mode owner-only: .self"
      : "`MODE SELF`\n> ON ⛔\n\n- Hanya owner & admin bot yang dilayani\n- Buka untuk semua: .public");
  }

  // .botchat on/off & .botgrup on/off : saklar utama bot di chat pribadi / di grup
  //   ON  = semua orang yang chat (pribadi / di grup) bisa pakai bot
  //   OFF = bot tidak melayani siapa pun di sana (kecuali owner & admin bot)
  if (cmd === "botchat" || cmd === "botgrup" || cmd === "botgroup") {
    const priv = cmd === "botchat";
    const key = priv ? "botChat" : "botGrup";
    const personalKey = priv ? "personalChat" : "personalGroup";
    const name = priv ? "chat pribadi" : "grup";
    const cur = settings.get(key, true);
    const v = parseOnOff(args);
    if (v === null) {
      const restricted = settings.get(personalKey, true);
      return reply(`\`BOT ${name.toUpperCase()}\`\n> Status: ${cur ? "ON ✅" : "OFF ⛔"}\n\n- ON: semua orang di ${name} bisa pakai bot\n- OFF: bot tidak melayani siapa pun di ${name} (owner & admin tetap bisa)\n- Ubah: .${cmd} on / .${cmd} off${cur && restricted ? `\n\n⚠️ Masih dibatasi ke nomor terdaftar (.${priv ? "personalchat" : "private"} ON). Ketik .${cmd} on supaya semua orang bisa.` : ""}`);
    }
    settings.set(key, v);
    if (v) settings.set(personalKey, false); // ON = semua orang boleh, jadi batas "hanya nomor terdaftar" ikut dibuka
    return reply(v
      ? `\`BOT ${name.toUpperCase()}\`\n> ON ✅\n\n- Semua orang di ${name} sekarang bisa pakai bot\n- Matikan: .${cmd} off`
      : `\`BOT ${name.toUpperCase()}\`\n> OFF ⛔\n\n- Bot tidak melayani orang di ${name} (owner & admin tetap bisa)\n- Nyalakan lagi: .${cmd} on`);
  }

  // .private on/off : ON = hanya nomor terdaftar yang bisa pakai bot di grup; OFF = semua anggota grup bisa
  if (cmd === "private") {
    const v = parseOnOff(args);
    const cur = settings.get("personalGroup", true);
    if (v === null) {
      return reply(`\`PRIVATE\`\n> Status: ${cur ? "ON ⛔" : "OFF ✅"}\n\n- ON: di grup hanya nomor terdaftar (.addpersonal) yang bisa pakai bot\n- OFF: semua anggota grup bisa pakai bot\n- Ubah: .private on / .private off`);
    }
    settings.set("personalGroup", v);
    return reply(v
      ? "`PRIVATE`\n> ON ⛔\n\n- Di grup, bot hanya melayani nomor terdaftar"
      : "`PRIVATE`\n> OFF ✅\n\n- Semua anggota grup sekarang bisa pakai bot\n- Aktifkan pembatasan lagi: .private on");
  }

  if (cmd === "personalchat" || cmd === "personalgrup") {
    const key = cmd === "personalchat" ? "personalChat" : "personalGroup";
    const name = cmd === "personalchat" ? "chat pribadi" : "grup";
    const v = parseOnOff(args);
    if (v === null) {
      const cur = settings.get(key, true);
      return reply(`Personal ${name}: ${cur ? "ON (hanya nomor di list personal yang dijawab)" : "OFF (semua nomor dijawab)"}\nUbah: .${cmd} on / .${cmd} off`);
    }
    settings.set(key, v);
    return reply(v
      ? `Personal ${name} ON ✅\nBot hanya menjawab nomor yang ada di list personal.`
      : `Personal ${name} OFF ⛔\nBot menjawab semua nomor di ${name}, siapa pun.`);
  }

  if (cmd === "cekidgb") {
    const code = parseInvite(args);
    if (!code) return reply("Format: .cekidgb [link grup]\nContoh: .cekidgb https://chat.whatsapp.com/xxxx");
    try {
      const info = await sock.groupGetInviteInfo(code);
      return reply(`Nama: ${info.subject}\nID: ${info.id}\nMember: ${info.size ?? "-"}\n\nDaftarkan: .addpersonal ${info.id}`);
    } catch (e) {
      return reply("Gagal baca link. Mungkin link salah, kadaluarsa, atau di-reset admin grup.");
    }
  }

  if (cmd === "listpersonal") {
    const l = personal.getList();
    return reply(l.length ? "Daftar personal chat:\n" + l.map((x, i) => `${i + 1}. ${label(x)}`).join("\n") : "Belum ada yang ditambahkan.");
  }

  if (cmd === "listadmin") {
    const l = personal.admins.getList();
    return reply(l.length ? "Daftar admin:\n" + l.map((x, i) => `${i + 1}. +${x}`).join("\n") : "Belum ada admin.");
  }

  if (cmd === "addadmin" || cmd === "deladmin") {
    const ids = (await resolveTargets(sock, args, msg, jid, isGroup, true)).filter((x) => !x.endsWith("@g.us"));
    if (!ids.length) return reply(`Format: .${cmd} [nomor]\nContoh: .${cmd} 628123456789\nDi grup: .${cmd} @tag atau reply pesan orangnya.`);
    if (cmd === "addadmin") {
      const added = personal.admins.add(ids);
      return reply(added.length ? "Admin ditambahkan:\n" + added.map((x) => `+${x}`).join("\n") : "Sudah jadi admin.");
    }
    const removed = personal.admins.remove(ids);
    return reply(removed.length ? "Admin dihapus:\n" + removed.map((x) => `+${x}`).join("\n") : "Nggak ada di daftar admin.");
  }

  // addpersonal / delpersonal
  const ids = await resolveTargets(sock, args, msg, jid, isGroup);
  if (!ids.length) return reply(`Format: .${cmd} [nomor/grup]\nContoh: .${cmd} 628123456789\nDi grup: .${cmd} @tag atau reply pesan orangnya.\nDi DM: ketik tanpa argumen.`);
  if (cmd === "addpersonal") {
    const added = personal.add(ids);
    return reply(added.length ? "Ditambahkan:\n" + added.map(label).join("\n") : "Sudah ada di daftar.");
  }
  const removed = personal.remove(ids);
  return reply(removed.length ? "Dihapus:\n" + removed.map(label).join("\n") : "Nggak ada di daftar.");
}

// ---------- .menu ----------
// Menu: gambar banner + tombol "Pilih Menu" (klik perintah = otomatis diketik). Gagal -> gambar + teks ringkas -> teks.
async function sendMenu(sock, msg, jid, owner, admin) {
  const image = await banner.forMenu(config.botName).catch(() => null);
  await menu.send(sock, msg, jid, { owner, admin, image });
}

// ---------- helper tampilan pesan ----------
// `monospace` judul, > kutipan, - bullet
const usageMsg = (title, example, extra = []) =>
  ["`" + title + "`", `> Contoh: ${example}`, ...(extra.length ? ["", ...extra.map((e) => "- " + e)] : [])].join("\n");
const failMsg = (what, details) =>
  ["`GAGAL " + what.toUpperCase() + "`", ...[].concat(details).filter(Boolean).map((d) => "> " + d)].join("\n");
// Ubah pesan error teknis jadi kalimat yang jelas
const explainError = (m = "") => {
  if (/^[\w.+-]+: /.test(m)) return m; // sudah berawalan nama provider ("nexray: HTTP 400"), biarkan apa adanya
  const code = /HTTP (\d{3})/.exec(m)?.[1];
  if (code === "400") return "Server menolak permintaan (HTTP 400). Link mungkin kedaluwarsa, coba lagi.";
  if (code === "403") return "Server download menolak permintaan (HTTP 403). Coba lagi sebentar lagi.";
  if (code === "404") return "File tidak ditemukan di server (HTTP 404).";
  if (code === "429") return "Server sedang membatasi permintaan (HTTP 429). Tunggu sebentar.";
  if (code && code[0] === "5") return `Server sedang bermasalah (HTTP ${code}). Coba lagi nanti.`;
  return m;
};

// ---------- .download [link] ----------
async function handleDownload(sock, msg, jid, args, audioOnly = false) {
  const reply = (text) => sock.sendMessage(jid, { text }, { quoted: msg });
  const ctx = (msg.message?.extendedTextMessage)?.contextInfo;
  const quotedText = ctx?.quotedMessage?.conversation || ctx?.quotedMessage?.extendedTextMessage?.text || "";
  const link = extractUrl(args) || extractUrl(quotedText);
  if (!link) return reply(usageMsg(".download [link]", ".download https://vt.tiktok.com/xxxx", ["Audio saja: .ttmp3 [link]", "Bisa juga reply pesan yang berisi link"]));

  await reply("bentar, lagi diunduh...");
  try {
    // cari link + unduh file; kalau satu provider gagal (termasuk HTTP 400 saat unduh), otomatis ganti provider
    const { media, kind, buffers } = await downloadMedia(link, { audioOnly });
    const caption = buildCaption(media);
    if (audioOnly || kind === "audio") {
      await sock.sendMessage(jid, { audio: buffers[0], mimetype: "audio/mpeg" }, { quoted: msg });
    } else if (kind === "video") {
      await sock.sendMessage(jid, { video: buffers[0], caption, mimetype: "video/mp4" }, { quoted: msg });
    } else {
      await sendImages(sock, jid, buffers, caption, msg);
    }
  } catch (e) {
    console.error("Error download:", e.message, e.details || "");
    await reply(failMsg("download", (e.details || [e.message]).map(explainError)));
  }
}

// kirim banyak foto SEKALIGUS sebagai satu album (bukan satu-satu). Kalau Baileys belum mendukung album, jatuh ke kiriman biasa.
async function sendImages(sock, jid, buffers, caption, quoted) {
  if (buffers.length === 1) return sock.sendMessage(jid, { image: buffers[0], caption }, { quoted });
  try {
    await sock.sendMessage(jid, { album: buffers.map((b, i) => ({ image: b, ...(i === 0 && caption ? { caption } : {}) })) }, { quoted });
  } catch (e) {
    console.error("[album] gagal, kirim satu-satu:", e.message);
    for (let i = 0; i < buffers.length; i++) {
      await sock.sendMessage(jid, { image: buffers[i], caption: i === 0 ? caption : "" }, { quoted: i === 0 ? quoted : undefined });
    }
  }
}

// ---------- .ttimg [link] : foto slideshow TikTok, semua dikirim sekaligus ----------
async function handleTtImg(sock, msg, jid, args) {
  const reply = (text) => sock.sendMessage(jid, { text }, { quoted: msg });
  const ctx = (msg.message?.extendedTextMessage)?.contextInfo;
  const quotedText = ctx?.quotedMessage?.conversation || ctx?.quotedMessage?.extendedTextMessage?.text || "";
  const link = extractUrl(args) || extractUrl(quotedText);
  if (!link) return reply(usageMsg(".ttimg [link]", ".ttimg https://vt.tiktok.com/xxxx", ["Ambil semua foto slideshow TikTok, dikirim sekaligus", "Bisa juga reply pesan yang berisi link"]));

  await reply("bentar, lagi diunduh...");
  try {
    const { media, kind, buffers } = await downloadMedia(link);
    if (kind !== "images") return reply(failMsg("ttimg", "Link ini bukan slideshow foto. Untuk video pakai .download"));
    await sendImages(sock, jid, buffers, buildCaption(media), msg);
  } catch (e) {
    console.error("Error ttimg:", e.message, e.details || "");
    await reply(failMsg("ttimg", (e.details || [e.message]).map(explainError)));
  }
}

// ---------- .play / .brat / .bratvid / .tourl (API Nexray) ----------
const MEDIA_TYPES = ["imageMessage", "videoMessage", "audioMessage", "documentMessage", "stickerMessage"];

// Cari pesan media: dari pesan itu sendiri (caption .tourl) atau dari pesan yang di-reply
function findMediaMessage(msg) {
  const direct = msg.message || {};
  const unwrap = (m) => m?.documentWithCaptionMessage?.message || m;
  const m0 = unwrap(direct);
  const own = MEDIA_TYPES.find((t) => m0?.[t]);
  if (own) return { key: msg.key, message: m0, type: own };

  const ctx = (direct.extendedTextMessage || direct.imageMessage || direct.videoMessage || direct.documentMessage)?.contextInfo;
  const q = unwrap(ctx?.quotedMessage);
  const qt = MEDIA_TYPES.find((t) => q?.[t]);
  if (!qt) return null;
  return {
    key: { remoteJid: msg.key.remoteJid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false },
    message: q,
    type: qt,
  };
}

async function handleNexray(sock, msg, jid, cmd, args) {
  const reply = (text) => sock.sendMessage(jid, { text }, { quoted: msg });
  const quotedText = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  const fromQuote = quotedText?.conversation || quotedText?.extendedTextMessage?.text || "";
  const input = args || fromQuote;

  try {
    if (cmd === "play" || cmd === "ytplay") {
      const yt = cmd === "ytplay";
      if (!input) {
        return reply(yt ? usageMsg(".ytplay [judul video]", ".ytplay konser past life") : usageMsg(".play [judul lagu]", ".play past life"));
      }
      await reply(yt ? "bentar, lagi nyari videonya..." : "bentar, lagi nyari lagunya...");
      const r = yt ? await nexray.ytPlay(input) : await nexray.spotifyPlay(input);
      const caption = yt ? nexray.ytCaption(r) : nexray.playCaption(r);
      // cover dikirim dulu supaya user langsung lihat info lagu
      const thumb = r.thumbnail ? await nexray.fetchThumb(r.thumbnail).catch(() => null) : null;
      if (thumb) await sock.sendMessage(jid, { image: thumb, caption }, { quoted: msg });
      else await reply(caption);

      // Unduh audio: coba links dari API dulu, kalau kosong/gagal fallback ke fitur .download
      let audioResult = null;
      if (r.links && r.links.length) {
        try {
          audioResult = await nexray.fetchSong(r);
        } catch (e) {
          console.error(`[play] fetchSong gagal:`, e.message);
        }
      }
      if (!audioResult && r.url && !yt) {
        try {
          console.log("[play] fallback ke .download API untuk", r.url);
          const dl = await downloadMedia(r.url, { audioOnly: true });
          const buf = dl.buffers?.[0];
          if (buf) {
            const m4a = buf.toString("ascii", 4, 8) === "ftyp";
            audioResult = { buffer: buf, mimetype: m4a ? "audio/mp4" : "audio/mpeg", ext: m4a ? "m4a" : "mp3" };
          }
        } catch (e) {
          console.error(`[play] fallback downloadMedia gagal:`, e.message);
        }
      }
      if (!audioResult) {
        return reply(failMsg(cmd, [
          `${yt ? "Video" : "Lagu"} ditemukan, tapi audionya gagal diunduh.`,
          r._aioError ? explainError(r._aioError) : "Coba lagi nanti atau pakai .download dengan link Spotify-nya.",
        ]));
      }
      const { buffer: audio, mimetype, ext } = audioResult;
      const safeName = String(r.title || "lagu").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "lagu";
      await sock.sendMessage(jid, { audio, mimetype, fileName: `${safeName}.${ext}` }, { quoted: msg });
      return;
    }

    if (cmd === "brat") {
      if (!input) return reply(usageMsg(".brat [teks]", ".brat halo"));
      const sticker = await nexray.makeBrat(input);
      await sock.sendMessage(jid, { sticker }, { quoted: msg });
      return;
    }

    if (cmd === "bratvid") {
      if (!input) return reply(usageMsg(".bratvid [teks]", ".bratvid halo semua"));
      await reply("bentar, lagi dibikin stikernya...");
      const r = await nexray.makeBratVid(input);
      await sock.sendMessage(jid, { sticker: r.buffer }, { quoted: msg });
      return;
    }

    if (cmd === "bratnime" || cmd === "bratanime") {
      if (!input) return reply(usageMsg(".bratnime [teks]", ".bratnime halo", ["Stiker brat versi anime", "Bisa juga reply pesan teks"]));
      await reply("bentar, lagi dibikin stikernya...");
      const sticker = await nexray.makeBratAnime(input);
      await sock.sendMessage(jid, { sticker }, { quoted: msg });
      return;
    }

    if (cmd === "iqc") {
      if (!input) return reply(usageMsg(".iqc [teks]", ".iqc Halo", ["Gambar chat gaya iPhone", "Bisa juga reply pesan teks"]));
      await reply("bentar, lagi dibikin...");
      const image = await nexray.makeIqc(input);
      await sock.sendMessage(jid, { image }, { quoted: msg });
      return;
    }

    if (cmd === "tanyaustad" || cmd === "tanyaustadz") {
      if (!input) return reply(usageMsg(".tanyaustad [pertanyaan]", ".tanyaustad hukum main game"));
      await reply("bentar, lagi dibikin...");
      const image = await nexray.makeTanyaUstadz(input);
      await sock.sendMessage(jid, { image }, { quoted: msg });
      return;
    }

    if (cmd === "qr" || cmd === "qris") {
      const first = input.split(/\s+/)[0];
      const nominal = nexray.parseNominal(first);
      if (!first || !nominal) {
        return reply(usageMsg(".qr [nominal]", ".qr 5000", ["Bisa juga: .qr 5k, .qr 10rb, .qr 1,5jt", ...(first ? [`Nominal "${first}" tidak valid`] : [])]));
      }
      const file = qris.find();
      const url = config.qris?.url || "";
      if (!file && !url) {
        return reply(failMsg("qr", ["QRIS belum diatur.", "Owner/admin: kirim gambar QRIS dengan caption .setqris"]));
      }
      await reply("bentar, lagi bikin QR-nya...");
      const r = await nexray.makeQris(nominal, { file, url });
      const caption = [
        "`QRIS`",
        "",
        `> *${r.merchant_name || "-"}*`,
        ...(r.merchant_city ? [`> ${r.merchant_city}`] : []),
        "",
        `- Nominal: Rp${Number(r.nominal ?? nominal).toLocaleString("id-ID")}`,
      ].join("\n");
      await sock.sendMessage(jid, { image: r.image, caption }, { quoted: msg });
      return;
    }

    if (cmd === "tourl") {
      const media = findMediaMessage(msg);
      if (!media) return reply(usageMsg(".tourl", "kirim file dengan caption .tourl", ["Atau reply file/gambar lalu ketik .tourl"]));
      await reply("bentar, lagi diupload...");
      const buffer = await downloadMediaMessage(media, "buffer", {}, { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage });
      const content = media.message[media.type];
      const up = await nexray.uploadFile(buffer, content.mimetype, content.fileName, config.nexray?.uploadTtl ?? 3600);
      const ttl = config.nexray?.uploadTtl ?? 3600;
      const exp = ttl ? `\n- Aktif: ${ttl >= 3600 ? Math.round(ttl / 3600) + " jam" : Math.round(ttl / 60) + " menit"}` : "";
      return reply(`\`TOURL\`\n> Berhasil diupload\n\n- Link: ${up.url}${exp}`);
    }
  } catch (e) {
    console.error(`Error ${cmd}:`, e.message);
    await reply(failMsg("." + cmd, explainError(e.message)));
  }
}

// ---------- .swhd : video pribadi per nomor (database Supabase) ----------
// Tiap nomor hanya bisa menyimpan / meminta / menghapus videonya sendiri, dan video SELALU dikirim ke nomor
// pengirim itu sendiri (di grup: ke chat pribadinya). Tidak pernah ke orang lain.
// Pengelola (config.js -> swhd.allowed + HP nomor bot) tidak kena batas jumlah video.

function isSwhdOwner(msg, isGroup) {
  if (msg.key.fromMe) return true; // diketik dari HP nomor bot
  const allowed = swhd.allowedNumbers().map(personal.normalizeNumber);
  return senderIds(msg, isGroup).some((id) => allowed.includes(id));
}

// Publik (swhd.public = true): semua orang boleh pakai (datanya tetap terpisah per nomor). Jadibot tidak.
function canUseSwhd(msg, isGroup, sub) {
  if (sub) return false;
  return config.swhd?.public !== false || isSwhdOwner(msg, isGroup);
}

// Pemilik data (nomor pengirim) + tujuan kirim video
function swhdWho(sock, msg, jid, isGroup) {
  const k = msg.key;
  if (k.fromMe) return { id: personal.userPart(sock.user?.id), dest: jid };
  const raw = (isGroup ? [k.participant, k.participantAlt] : [k.remoteJid, k.remoteJidAlt]).filter(Boolean);
  const pick = raw.find((x) => String(x).endsWith("@s.whatsapp.net")) || raw[0];
  return { id: personal.userPart(pick), dest: isGroup ? pick : jid };
}

// Unduh ulang tiap video dari database, pastikan formatnya MP4 (H.264), lalu kirim sebagai VIDEO
async function sendSwhdVideos(sock, who, msg, rows, { number } = {}) {
  const quote = who.dest === msg.key.remoteJid ? { quoted: msg } : undefined;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    let dl = null, conv = null;
    try {
      dl = await swhd.download(row);
      conv = await swhd.toSendable({ name: row.name, file: dl.file });
      const no = number ?? (row._no || i + 1);
      const caption = [
        `🎬 *Video #${no}*`,
        row.name,
        conv.action === "konversi"
          ? `✅ Diubah ${conv.from} → ${conv.to} (kualitas dijaga)\n📦 ${swhd.formatSize(conv.srcSize)} → ${swhd.formatSize(conv.outSize)}`
          : conv.action === "bungkus"
            ? `✅ Dirapikan ke MP4 (isi video tidak diubah)\n📦 ${swhd.formatSize(conv.outSize)}`
            : `✅ File asli, tidak diubah\n📦 ${swhd.formatSize(conv.outSize)}`,
      ].join("\n");
      await sock.sendMessage(who.dest, { video: { url: conv.file }, mimetype: "video/mp4", caption }, i === 0 ? quote : undefined);
    } catch (e) {
      console.error("Error swhd kirim:", row.name, e.message);
      await sock.sendMessage(who.dest, { text: `\`SWHD\`\n> ❌ Gagal mengirim video\n\n🎬 ${row.name}\n⚠️ ${e.message}` }).catch(() => {});
    } finally {
      conv?.cleanup();
      dl?.cleanup();
    }
    if (i < rows.length - 1) await sleep(800);
  }
}

async function handleSwhd(sock, msg, jid, args, manager, isGroup) {
  const reply = (text) => sock.sendMessage(jid, { text }, { quoted: msg });
  if (!swhd.configured()) return reply("`SWHD`\n> ⚠️ Fitur belum aktif\n\nDatabase belum diatur (config.js → swhd.supabase).");
  const who = swhdWho(sock, msg, jid, isGroup);
  if (!who.id) return reply("`SWHD`\n> ❌ Nomor kamu tidak terbaca\n\nCoba kirim ulang ya.");
  const priv = who.dest === jid;
  const say = (text) => (priv ? reply(text) : sock.sendMessage(who.dest, { text }));
  const lim = swhd.limits();

  const help =
    "`SWHD`\n" +
    "> Video pribadimu, disimpan di database. Hanya kamu yang bisa melihat & meminta videomu.\n\n" +
    "*Cara pakai*\n" +
    "1. Ketik .swhd\n" +
    "2. Kirim videomu sebagai DOKUMEN (biar tetap HD)\n" +
    "3. Video diubah ke MP4 (H.264) lalu dikirim ulang ke kamu\n\n" +
    "*Perintah lain*\n" +
    "• .swhd list → daftar videomu\n" +
    "• .swhd 3 / 2-4 / 1,3 → kirim ulang video nomor tertentu\n" +
    "• .swhd info 3 → cek codec & format video\n" +
    "• .swhd cek → cek sambungan database\n" +
    "• .swhd hapus 3 / semua → hapus dari database\n\n" +
    `🗑️ Video otomatis terhapus ${swhd.ttlLabel()} setelah disimpan\n` +
    `📌 Batas: ${manager ? "tanpa batas jumlah" : `${lim.maxVideos} video`}, ${swhd.formatSize(lim.maxBytes)} per video`;
  const empty = "`SWHD`\n> Belum ada video tersimpan\n\nKetik .swhd lalu kirim videomu sebagai dokumen. Video otomatis terhapus " + swhd.ttlLabel() + " setelah disimpan.";
  const badNo = (n) => `\`SWHD\`\n> ❌ Nomor tidak valid\n\nKamu punya ${n} video. Lihat nomornya dengan .swhd list`;

  const arg = args.trim().toLowerCase();
  if (/^(help|bantuan|\?)$/.test(arg)) return say(help);

  if (!swhd.lock(who.id)) return say("`SWHD`\n> ⏳ Masih ada proses yang berjalan\n\nTunggu sebentar ya, selesaikan dulu proses sebelumnya.");
  try {
    if (!priv) await reply("`SWHD`\n> 📩 Hasil dikirim ke chat pribadimu, cek di sana ya.").catch(() => {});

    // --- ada video/dokumen video (kirim langsung atau reply): masuk database, unduh ulang, kirim ---
    const ref = findMediaMessage(msg);
    const isVid = ref && (ref.type === "videoMessage" || (ref.type === "documentMessage" && /^video\//.test(ref.message.documentMessage?.mimetype || "")));
    if (isVid) {
      swhd.clearWaiting(who.id);
      const content = ref.message[ref.type];
      const size = Number(content.fileLength?.toString?.() ?? content.fileLength ?? 0);
      if (size > lim.maxBytes) return say(`\`SWHD\`\n> ❌ Video terlalu besar\n\n📦 Ukuran video : ${swhd.formatSize(size)}\n📌 Batas maksimal : ${swhd.formatSize(lim.maxBytes)}`);
      const mine = await swhd.list(who.id);
      if (!manager) {
        if (mine.length >= lim.maxVideos) return say(`\`SWHD\`\n> ❌ Penyimpanan penuh\n\nVideomu sudah ${mine.length} dari batas ${lim.maxVideos}.\nHapus dulu dengan .swhd hapus 1 atau .swhd hapus semua`);
        const used = mine.reduce((t, r) => t + Number(r.size || 0), 0);
        if (used + size > lim.maxTotalBytes) return say(`\`SWHD\`\n> ❌ Total ukuran melebihi batas\n\n📦 Total jadinya : ${swhd.formatSize(used + size)}\n📌 Batas : ${swhd.formatSize(lim.maxTotalBytes)}\n\nHapus dulu dengan .swhd hapus`);
      }
      const buffer = await downloadMediaMessage(ref, "buffer", {}, { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage });
      if (buffer.length > lim.maxBytes) return say(`\`SWHD\`\n> ❌ Video terlalu besar\n\n📦 Ukuran video : ${swhd.formatSize(buffer.length)}\n📌 Batas maksimal : ${swhd.formatSize(lim.maxBytes)}`);
      const row = await swhd.add(who.id, buffer, content.fileName || "", content.mimetype || "");
      await say(`\`SWHD\`\n> ✅ Video tersimpan di database\n\n🎬 Nomor : #${mine.length + 1}\n📄 File : ${row.name}\n📦 Ukuran : ${swhd.formatSize(buffer.length)}\n🗑️ Otomatis terhapus dalam ${swhd.ttlLabel()}\n\n⏳ Menyiapkan videomu, tunggu sebentar...`);
      await sendSwhdVideos(sock, who, msg, [row], { number: mine.length + 1 });
      return;
    }

    // --- .swhd saja: minta kirim videonya dulu (tidak mengirim file lama) ---
    if (arg === "cek" || arg === "status") {
      try {
        const ms = await swhd.ping();
        return say(`\`SWHD\`\n> ✅ Database tersambung\n\n⚡ Respon : ${ms} ms\n🗑️ Masa simpan : ${swhd.ttlLabel()}`);
      } catch (e) {
        return say(`\`SWHD\`\n> ❌ Database belum tersambung\n\n⚠️ ${e.message}`);
      }
    }
    if (!arg) {
      swhd.setWaiting(who.id);
      return say(
        "`SWHD`\n> 📥 Kirim videomu sekarang\n\n" +
        "📎 Kirim sebagai *DOKUMEN* (ikon klip → Dokumen) supaya kualitasnya tetap HD.\n\n" +
        `⏳ Saya tunggu ${swhd.waitLabel()}\n` +
        `🗑️ Video otomatis terhapus ${swhd.ttlLabel()} setelah disimpan`,
      );
    }

    // --- tanpa media: kelola / kirim video milik nomor ini ---
    const rows = await swhd.list(who.id);
    if (/^(list|daftar|ls)$/.test(arg)) {
      if (!rows.length) return say(empty);
      return say(`\`SWHD\`\n> 📚 ${rows.length} video tersimpan\n\n` + rows.map((r, i) => `*${i + 1}.* ${r.name}\n     📦 ${swhd.formatSize(Number(r.size) || 0)} · ⏳ ${swhd.remaining(r)}`).join("\n\n") + "\n\nKirim ulang dengan .swhd <nomor>");
    }

    const inf = arg.match(/^info\s*(.*)$/);
    if (inf) {
      if (!rows.length) return say(empty);
      const idx = inf[1].trim() ? swhd.parseIndexes(inf[1].trim(), rows.length) : rows.slice(0, 5).map((_, i) => i + 1);
      if (!idx) return say(badNo(rows.length));
      const out = [];
      for (const n of idx.slice(0, 5)) {
        const row = rows[n - 1];
        let dl = null;
        try {
          dl = await swhd.download(row);
          out.push(`*#${n}* ` + (await swhd.inspect({ name: row.name, file: dl.file, size: Number(row.size) || 0 })));
        } catch (e) {
          out.push(`*#${n}* ${row.name}\n⚠️ ${e.message}`);
        } finally {
          dl?.cleanup();
        }
      }
      return say(`\`SWHD INFO\`\n> 🔍 ${out.length} video diperiksa\n\n` + out.join("\n\n"));
    }

    const del = arg.match(/^(?:hapus|del|delete|rm)\s+(.+)$/);
    if (del) {
      if (!rows.length) return say(empty);
      const target = del[1].trim();
      const idx = /^(semua|all)$/.test(target) ? rows.map((_, i) => i + 1) : swhd.parseIndexes(target, rows.length);
      if (!idx) return say(badNo(rows.length));
      await swhd.remove(who.id, idx.map((n) => rows[n - 1]));
      return say(`\`SWHD\`\n> 🗑️ ${idx.length} video dihapus dari database`);
    }

    if (!rows.length) return say(empty);
    let pick = rows;
    if (arg && arg !== "semua" && arg !== "all") {
      const idx = swhd.parseIndexes(arg, rows.length);
      if (!idx) return say(badNo(rows.length));
      pick = idx.map((n) => ({ ...rows[n - 1], _no: n }));
    }
    if (pick.length > 1) await say(`\`SWHD\`\n> 📤 Mengirim ${pick.length} video...`);
    await sendSwhdVideos(sock, who, msg, pick);
  } catch (e) {
    console.error("Error swhd:", e.message);
    await say(`\`SWHD\`\n> ❌ Terjadi kesalahan\n\n⚠️ ${e.message}\n\nCoba lagi sebentar lagi ya.`).catch(() => {});
  } finally {
    swhd.unlock(who.id);
  }
}

// ---------- .stcaudio : STICKER BERSUARA ----------
// Cara pakai (urutan bebas selama audio & gambar/video sama-sama ada):
//  1) reply audio/voice note dengan .stcaudio -> bot minta gambar/video -> kirim gambar/video
//  2) kirim gambar/video dengan caption .stcaudio sambil reply audio -> langsung jadi
//  3) ketik .stcaudio -> kirim audio -> kirim gambar/video
//  4) kirim video dengan caption .stcaudio (tanpa audio lain) -> pakai suara asli video itu
const patchInfo = stc.installSoundStickerPatch();
const decodePatchInfo = stc.installSoundStickerDecodePatch(); // agar sticker bersuara dari orang lain terbaca lengkap (audio tidak hilang)
if (!decodePatchInfo.ok) console.error("[stcaudio] patch decode gagal:", decodePatchInfo.reason);
console.log(patchInfo.ok
  ? `Sticker bersuara siap (${patchInfo.patched ? "encoder Baileys di-patch" : "didukung Baileys langsung"}).`
  : `Sticker bersuara TIDAK aktif: ${patchInfo.reason}`);

const STC_MEDIA_TYPES = ["imageMessage", "videoMessage", "audioMessage", "documentMessage"];
const isAudioRef = (r) => r && (r.type === "audioMessage" || (r.type === "documentMessage" && /^audio\//.test(r.message.documentMessage?.mimetype || "")));
const isVisualRef = (r) => r && (r.type === "imageMessage" || r.type === "videoMessage");

// Media di pesan itu sendiri (bukan yang di-reply)
function findOwnMedia(msg) {
  const m = msg.message || {};
  const m0 = m.documentWithCaptionMessage?.message || m;
  const type = STC_MEDIA_TYPES.find((t) => m0[t]);
  return type ? { key: msg.key, message: m0, type } : null;
}

// Media dari pesan yang di-reply saja
function findQuotedMedia(msg) {
  const m = msg.message || {};
  const ctx = (m.extendedTextMessage || m.imageMessage || m.videoMessage || m.audioMessage || m.documentMessage)?.contextInfo;
  const q = ctx?.quotedMessage?.documentWithCaptionMessage?.message || ctx?.quotedMessage;
  const type = STC_MEDIA_TYPES.find((t) => q?.[t]);
  if (!type) return null;
  return {
    key: { remoteJid: msg.key.remoteJid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false },
    message: q,
    type,
  };
}

// Kunci status sementara: per bot (utama/jadibot) + per chat + per pengirim
function stcKey(sock, msg, jid, isGroup) {
  const who = msg.key.fromMe ? "me" : senderIds(msg, isGroup)[0] || "";
  const bot = String(sock.user?.id || "bot").split(/[:@]/)[0];
  return `${bot}|${jid}|${who}`;
}

// Aturan akses sama seperti .download
function canUseFeature(msg, jid, isGroup, sub) {
  const personalOn = settings.get(isGroup ? "personalGroup" : "personalChat", true);
  return !!msg.key.fromMe || isOwner(msg, isGroup, sub) || isAdmin(msg, isGroup) || !personalOn || isAllowed(msg, jid, isGroup);
}

async function handleStcAudio(sock, msg, jid, key, isCommand) {
  const reply = (text) => sock.sendMessage(jid, { text }, { quoted: msg });
  const L = stc.limits();
  const dl = (ref) => downloadMediaMessage(ref, "buffer", {}, { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage });
  const sizeOf = (ref) => Number(ref.message[ref.type]?.fileLength?.toString?.() ?? ref.message[ref.type]?.fileLength ?? 0);

  const own = findOwnMedia(msg);
  const quoted = findQuotedMedia(msg);
  const audioRef = [own, quoted].find(isAudioRef);
  const help = usageMsg(".stcaudio", "reply audio dengan .stcaudio, lalu kirim gambar/videonya", [
    "Atau kirim video dengan caption .stcaudio untuk pakai suara aslinya",
    `Maksimal ${L.maxSeconds >= 60 ? `${+(L.maxSeconds / 60).toFixed(1)} menit` : `${L.maxSeconds} detik`} (yang lebih panjang dipotong)`,
  ]);

  try {
    const st = stc.installSoundStickerPatch();
    if (!st.ok) return reply(failMsg("stcaudio", `Baileys yang terpasang belum bisa kirim sticker bersuara (${st.reason})`));

    // 1) ambil audio: dari pesan ini / pesan yang di-reply / yang sudah disimpan
    //    gambar/video yang menunggu audio juga disimpan, jadi urutan kirimnya bebas
    const pend = stc.getPending(key);
    let audio = pend?.audio || null;
    if (audioRef) {
      if (sizeOf(audioRef) > L.maxAudioBytes) return reply(failMsg("stcaudio", `Audionya kegedean, maksimal ${stc.formatSize(L.maxAudioBytes)}`));
      audio = await dl(audioRef);
      stc.setPending(key, audio, pend?.visual || null);
    }
    const visualRef = [own, quoted].find(isVisualRef) || pend?.visual || null;

    // 2) belum ada gambar/video -> simpan audio & minta gambar/video
    if (!visualRef) {
      if (audioRef) return reply("`STCAUDIO`\n> Audio disimpan.\n\n- Sekarang kirim gambar atau videonya (aktif 5 menit)");
      if (isCommand) {
        stc.setPending(key, null);
        return reply(help + "\n\n- Sekarang kirim audionya dulu ya");
      }
      return;
    }

    const kind = visualRef.type === "videoMessage" ? "video" : "image";

    // 3) ada gambar/video tapi belum ada audio: video -> pakai suara aslinya, gambar -> minta audio
    if (!audio && kind === "image") {
      stc.setPending(key, null, visualRef);
      return reply(failMsg("stcaudio", "Audionya belum ada. Kirim/reply audio atau voice note sekarang (gambarnya sudah kusimpan, aktif 5 menit)."));
    }

    if (kind === "video" && sizeOf(visualRef) > L.maxVideoBytes) return reply(failMsg("stcaudio", `Videonya kegedean (${stc.formatSize(sizeOf(visualRef))}), maksimal ${stc.formatSize(L.maxVideoBytes)}`));

    reply(stc.isFull() ? "antri dulu ya, ada proses lain yang lagi jalan..." : "bentar, lagi dibikin...").catch(() => {});
    const media = await dl(visualRef);
    stc.clearPending(key); // bahan sudah diambil, jadi permintaan lain dari orang yang sama tidak bentrok
    const built = await stc.buildSoundSticker({ audio, media, kind, mime: visualRef.message[visualRef.type]?.mimetype });
    // Watermark pack stiker bersuara: milik Yann
    try {
      built.webp = mediaTools.addExif(built.webp, "Yann", ". Yann");
    } catch (e) {
      console.error("[stcaudio] watermark gagal:", e.message);
    }
    const sent = await stc.sendSoundSticker(sock, jid, built, msg);
    if (sent.fallback) await reply("sticker bersuara gagal dikirim WhatsApp, jadi dikirim sticker + voice note terpisah ya.");
  } catch (e) {
    console.error("Error stcaudio:", e.message);
    await reply(failMsg("stcaudio", e.message));
  }
}

// ---------- .antimedia & turunannya ----------
// .antimedia = semua jenis; sisanya per jenis. Hanya admin grup / owner / admin bot.
const ANTI_MAP = { antimedia: null, antiimage: "image", antigambar: "image", antivideo: "video", antisticker: "sticker", antistiker: "sticker", antiaudio: "audio", antivn: "audio", antidoc: "doc", antifile: "doc" };
const ANTI_CMDS = new Set(Object.keys(ANTI_MAP));

async function handleAntiMedia(sock, msg, jid, isGroup, sub, cmd, args) {
  const reply = (text) => sock.sendMessage(jid, { text }, { quoted: msg });
  if (!isGroup) return reply(failMsg(cmd, "Fitur ini hanya bisa dipakai di grup."));

  const meta = await antimedia.getMeta(sock, jid, true);
  const allowed = msg.key.fromMe || isOwner(msg, isGroup, sub) || isAdmin(msg, isGroup) || antimedia.isGroupAdmin(meta, senderIds(msg, isGroup));
  if (!allowed) return; // anggota biasa diabaikan

  const type = ANTI_MAP[cmd]; // null = semua jenis
  const kinds = type ? [type] : antimedia.ALL;
  const current = antimedia.getTypes(jid);
  const label = (list) =>
    list.length
      ? list.map((t) => { const d = antimedia.getDelay(jid, t); return `${antimedia.TYPES[t]} (${d ? `dihapus ${antimedia.fmtDuration(d)} setelah dikirim` : "langsung dihapus"})`; }).join(", ")
      : "-";
  const status = () => [
    "`ANTI MEDIA`",
    `> Aktif: ${label(current)}`,
    `> Bot admin: ${antimedia.isBotAdmin(sock, meta) ? "ya ✅" : "belum ⛔"}`,
    "",
    "- .antivideo 30s = video anggota dihapus bot 30 detik setelah dikirim",
    "- Waktu bebas: 10s, 5m, 1jam, 1hari (min 1 detik, maks 7 hari)",
    "- .antivideo on = langsung dihapus, .antivideo off = matikan",
    "- Jenis lain: .antiimage .antisticker .antiaudio .antidoc, semua jenis: .antimedia",
    "- Admin grup tidak kena hapus",
  ].join("\n");

  // argumen: on/off dan/atau durasi (60, 60s, 60detik, 5m, 5menit, 1jam, 1hari)
  let v = null;
  let ms = null;
  let bad = "";
  for (const tok of String(args || "").trim().split(/\s+/).filter(Boolean)) {
    const oo = parseOnOff(tok);
    if (oo !== null) { v = oo; continue; }
    const d = antimedia.parseDuration(tok);
    if (d !== null) { ms = d; continue; }
    bad = tok;
  }
  if (bad) return reply(failMsg(cmd, [`"${bad}" tidak dikenali.`, "Contoh: .antivideo 30s, .antivideo on, .antivideo off, .antisticker 5m"]));
  if (ms !== null && v === null) v = true; // ".antivideo 30s" = nyalakan, hapus 30 detik setelah dikirim
  if (v === null) return reply(status());
  if (v === true && ms !== null && (ms < antimedia.MIN_MS || ms > antimedia.MAX_MS)) {
    return reply(failMsg(cmd, ["Waktu minimal 1 detik dan maksimal 7 hari.", "Contoh: .antivideo 30s, .antisticker 10m, .antimedia 2jam"]));
  }

  if (v) {
    if (!antimedia.isBotAdmin(sock, meta)) {
      return reply(failMsg(cmd, ["Bot belum jadi admin grup.", "Jadikan bot admin dulu, lalu ketik ulang perintahnya."]));
    }
    const now = antimedia.setTypes(jid, [...new Set([...current, ...kinds])]);
    antimedia.clearUntil(jid, kinds); // aktif terus sampai dimatikan
    antimedia.setDelay(jid, kinds, ms || 0);
    const what = type ? antimedia.TYPES[type] : "semua jenis media";
    return reply(ms
      ? `\`ANTI MEDIA\`\n> ON ✅\n\n- ${what} yang dikirim anggota akan dihapus bot ${antimedia.fmtDuration(ms)} setelah dikirim\n- Aktif terus sampai dimatikan (.${cmd} off)\n- Admin grup tidak kena hapus`
      : `\`ANTI MEDIA\`\n> ON ✅\n\n- Dilarang: ${label(now)}\n- Pesan anggota biasa langsung dihapus bot`);
  }
  antimedia.cancelPending(jid, kinds); // hapusan yang masih menunggu ikut dibatalkan
  const now = antimedia.setTypes(jid, current.filter((t) => !kinds.includes(t)));
  return reply(`\`ANTI MEDIA\`\n> OFF ⛔ (${type ? antimedia.TYPES[type] : "semua jenis"})\n\n- Masih dilarang: ${label(now)}`);
}

// ---------- kontrol chat: .kirim .block .unblock .listblock .hapuschat + .antispam ----------
const isDigits = (x) => /^\d{6,20}$/.test(x);
const jidOfNumber = (n) => `${n}@s.whatsapp.net`;

// ID yang tidak boleh diblok: owner, pengontrol, nomor bot sendiri
function protectedIds(sock) {
  const me = [sock.user?.id, sock.user?.lid].map(personal.userPart).filter(Boolean);
  return new Set([...OWNERS, ...control.controllers(), ...me]);
}

// Coba blokir/buka blokir ke beberapa kandidat JID sampai ada yang berhasil
async function setBlock(sock, jids, action) {
  let lastErr;
  for (const j of [...new Set(jids.filter(Boolean))]) {
    try { await sock.updateBlockStatus(j, action); return true; } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("JID tidak valid");
}

// Hapus chat dari daftar chat HP bot
async function deleteChat(sock, jid) {
  const last = lastMsgs.get(jid);
  const ref = last || { key: { remoteJid: jid, fromMe: true, id: `YANN${Date.now()}` }, ts: Math.floor(Date.now() / 1000) };
  await sock.chatModify({ delete: true, lastMessages: [{ key: ref.key, messageTimestamp: ref.ts }] }, jid);
}

async function handleControl(sock, msg, jid, isGroup, cmd, args) {
  const reply = (text) => sock.sendMessage(jid, { text }, { quoted: msg });

  // .kirim [nomor/idgrup] [pesan] [durasi/jam opsional]
  // Contoh:
  //   .kirim 628123456789 halo
  //   .kirim 628123456789 halo 30m
  //   .kirim 120363xxxx@g.us pengumuman 22:00
  //   .kirim 628xxx ingat absen 1j30m
  if (cmd === "kirim" || cmd === "send") {
    const raw = String(args || "").trim();
    if (!raw) {
      return reply(usageMsg(".kirim [nomor/idgrup] [pesan] [durasi/jam]", ".kirim 628123456789 halo 30m", [
        "Nomor: 08xxx / 628xxx / +62xxx",
        "Grup: id penuh (120363...@g.us) atau hanya angkanya",
        "Durasi opsional di akhir: 30m, 1j, 2jam, 22:00, besok 07.00",
        "Tanpa durasi = langsung dikirim",
        "Daftar antrian: .listkirim  |  Batalkan: .batalikirim [no]",
      ]));
    }

    const firstSpace = raw.search(/\s/);
    if (firstSpace < 0) {
      return reply(usageMsg(".kirim [nomor/idgrup] [pesan] [durasi/jam]", ".kirim 628123456789 halo"));
    }
    const targetRaw = raw.slice(0, firstSpace).trim();
    let body = raw.slice(firstSpace).trim();
    if (!body) return reply(failMsg("kirim", "Pesannya masih kosong."));

    // Deteksi durasi/jam di akhir pesan (opsional)
    let whenAt = null;
    let whenLabel = "";
    const trySplitDuration = (text) => {
      const parts = text.split(/\s+/);
      for (let n = 1; n <= Math.min(4, parts.length - 1); n++) {
        const cand = parts.slice(-n).join(" ");
        const w = kit.parseWhen(cand);
        if (w && w.at && !w.error && !(w.rest || "").trim()) {
          const msgPart = text.slice(0, text.length - cand.length).trim();
          if (msgPart) return { at: w.at, msg: msgPart, label: cand };
        }
      }
      return null;
    };
    const split = trySplitDuration(body);
    if (split) {
      whenAt = split.at;
      body = split.msg;
      whenLabel = split.label;
    }

    // Resolve target: grup atau nomor
    let target = null;
    let label = targetRaw;
    const asGroup = (s) => {
      const t = String(s).trim();
      if (/@g\.us$/i.test(t)) return t;
      if (/^\d{15,22}$/.test(t)) return `${t}@g.us`;
      return null;
    };
    const groupJid = asGroup(targetRaw);
    if (groupJid) {
      target = groupJid;
      label = groupJid;
    } else {
      const num = personal.normalizeNumber(targetRaw);
      if (!num || !/^\d{8,15}$/.test(num)) {
        return reply(failMsg("kirim", [
          "Target tidak dikenali.",
          "Pakai nomor (628xxx) atau id grup (120363...@g.us).",
        ]));
      }
      target = jidOfNumber(num);
      label = `+${num}`;
      try {
        const [r] = (await sock.onWhatsApp(target)) || [];
        if (r && r.exists === false) return reply(failMsg("kirim", `Nomor +${num} tidak terdaftar di WhatsApp.`));
        if (r?.jid) target = r.jid;
      } catch (e) {
        console.error("Gagal cek nomor:", e.message);
      }
      if (control.isBlocked([num])) return reply(failMsg("kirim", `+${num} ada di daftar blokir. Buka dulu: .unblock ${num}`));
    }

    if (whenAt) {
      const now = Date.now();
      if (whenAt - now < 5000) return reply(failMsg("kirim", "Waktunya terlalu dekat (minimal 5 detik)."));
      if (whenAt - now > 365 * 86400e3) return reply(failMsg("kirim", "Maksimal 1 tahun ke depan."));
      const bot = String(sock.user?.id || "").split(/[:@]/)[0];
      const by = personal.normalizeNumber(msg.key.participant || msg.key.remoteJid || "") || "";
      kit.scheduleSend({ at: whenAt, target, text: body, by, bot, label });
      return reply(
        "`KIRIM`\n> Dijadwalkan ✅\n\n" +
        `- Tujuan: ${label}\n` +
        `- Waktu: ${kit.fmtTime(whenAt)}\n` +
        `- Dalam: ${kit.fmtDuration((whenAt - now) / 1000)}\n` +
        `- Pesan: ${body.slice(0, 120)}${body.length > 120 ? "…" : ""}\n\n` +
        `- Lihat antrian: .listkirim\n- Batalkan: .batalikirim [no]`
      );
    }

    await sock.sendMessage(target, { text: body });
    return reply(`\`KIRIM\`\n> Terkirim ke ${label} ✅`);
  }

  // .listkirim — daftar pesan terjadwal
  if (cmd === "listkirim") {
    const bot = String(sock.user?.id || "").split(/[:@]/)[0];
    const list = kit.listScheduledSends(bot);
    if (!list.length) return reply("`LIST KIRIM`\n> Antrian kosong.\n\n- Jadwalkan: .kirim [nomor/grup] [pesan] 30m");
    const rows = list.map((s, i) => `${i + 1}. ${s.label || s.target}\n   ${kit.fmtTime(s.at)} · ${String(s.text).slice(0, 60)}${s.text.length > 60 ? "…" : ""}`);
    return reply(`\`LIST KIRIM\`\n${rows.join("\n")}\n\n- Batalkan: .batalikirim [no]`);
  }

  // .batalikirim [no]
  if (cmd === "batalikirim" || cmd === "hapuskirim") {
    const n = parseInt(String(args).trim(), 10);
    const bot = String(sock.user?.id || "").split(/[:@]/)[0];
    if (!n || n < 1) return reply(usageMsg(".batalikirim [no]", ".batalikirim 1", ["Lihat nomor lewat .listkirim"]));
    const ok = kit.cancelScheduledSend(n, bot);
    return reply(ok ? `\`BATAL KIRIM\`\n> Antrian no.${n} dihapus ✅` : failMsg("batalikirim", `No.${n} tidak ada di antrian.`));
  }

  // .block / .unblock [nomor]
  if (["block", "blok", "unblock", "unblok"].includes(cmd)) {
    const doBlock = cmd === "block" || cmd === "blok";
    const ids = (await resolveTargets(sock, args, msg, jid, isGroup, true)).filter((x) => isDigits(x));
    if (!ids.length) return reply(usageMsg(`.${cmd} [nomor]`, `.${cmd} 628123456789`, ["Di grup: tag atau reply pesan orangnya", "Di DM tanpa nomor: lawan bicara"]));
    const safe = protectedIds(sock);
    const out = [];
    for (const id of ids) {
      if (doBlock && safe.has(id)) { out.push(`+${id}: dilewati (owner/pengontrol/bot sendiri tidak boleh diblok)`); continue; }
      const own = personal.userPart(jid) === id;
      const jids = [own ? jid : null, msg.key.remoteJidAlt && personal.userPart(msg.key.remoteJidAlt) === id ? msg.key.remoteJidAlt : null, jidOfNumber(id)];
      try {
        await setBlock(sock, jids, doBlock ? "block" : "unblock");
        if (doBlock) control.addBlocked([id], "manual");
        else control.removeBlocked([id]);
        out.push(`+${id}: ${doBlock ? "diblokir ⛔" : "blokir dibuka ✅"}`);
      } catch (e) {
        console.error(`Error ${cmd}:`, e.message);
        if (doBlock) control.addBlocked([id], "manual"); // minimal pesannya diabaikan bot
        else control.removeBlocked([id]);
        out.push(`+${id}: WhatsApp menolak (${e.message}), ${doBlock ? "tapi pesannya tetap diabaikan bot" : "daftar blokir bot dibersihkan"}`);
      }
    }
    return reply(`\`${doBlock ? "BLOCK" : "UNBLOCK"}\`\n${out.map((x) => "- " + x).join("\n")}`);
  }

  // .listblock
  if (cmd === "listblock" || cmd === "listblok") {
    const local = control.listBlocked();
    let remote = [];
    try { remote = (await sock.fetchBlocklist()) || []; } catch (e) { console.error("Gagal ambil blocklist:", e.message); }
    const nums = new Set(local.map((e) => e.ids[0]));
    const extra = remote.map(personal.userPart).filter((x) => x && !local.some((e) => e.ids.includes(x)));
    extra.forEach((x) => nums.add(x));
    if (!nums.size) return reply("Daftar blokir kosong.");
    const reasonOf = (id) => local.find((e) => e.ids.includes(id))?.reason;
    return reply("`DAFTAR BLOKIR`\n" + [...nums].map((id, i) => `${i + 1}. +${id}${reasonOf(id) === "spam" ? " (spam)" : ""}`).join("\n") + "\n\nBuka: .unblock [nomor]");
  }

  // .hapuschat [nomor | grup]
  if (cmd === "hapuschat" || cmd === "delchat") {
    const ids = args.trim() ? await resolveTargets(sock, args, msg, jid, isGroup, true) : [];
    const targets = ids.length ? ids.map((x) => (x.endsWith("@g.us") ? x : jid.endsWith("@lid") && personal.userPart(jid) === x ? jid : jidOfNumber(x))) : [jid];
    const names = targets.map((t) => (t.endsWith("@g.us") ? `grup ${t}` : `+${personal.userPart(t)}`));
    const selfDelete = targets.includes(jid);
    await reply(`\`HAPUS CHAT\`\n${names.map((x) => "- " + x).join("\n")}\n\n> ${selfDelete ? "Chat ini ikut terhapus beberapa detik lagi" : "Dihapus dari daftar chat bot"}`);
    if (selfDelete) await sleep(2500);
    for (const t of targets) {
      try { await deleteChat(sock, t); } catch (e) {
        console.error("Error hapuschat:", e.message);
        await sock.sendMessage(jid, { text: `Gagal hapus chat ${names[targets.indexOf(t)]}: ${e.message}` }).catch(() => {});
      }
      lastMsgs.delete(t);
    }
  }
}

// .antispam on/off  -> status/atur (owner/admin)
async function handleAntispam(sock, msg, jid, args) {
  const reply = (text) => sock.sendMessage(jid, { text }, { quoted: msg });
  const c = control.antispamConfig();
  const v = parseOnOff(args);
  if (v === null) {
    return reply([
      "`ANTISPAM`",
      `> Status: ${control.antispamOn() ? "ON ✅" : "OFF ⛔"}`,
      `> Batas: ${c.limit} pesan / ${c.windowSeconds} detik${c.groups ? " (chat pribadi + grup)" : " (chat pribadi)"}`,
      `> Diblokir (daftar bot): ${control.listBlocked().length} nomor`,
      "",
      "- .antispam on / .antispam off",
      "- Pelanggar langsung DIBLOKIR nomornya",
      "- Owner, pengontrol & admin bot tidak kena",
      "- Daftar: .listblock  Buka: .unblock [nomor]",
    ].join("\n"));
  }
  control.setAntispam(v);
  return reply(v
    ? `\`ANTISPAM\`\n> ON ✅\n\n- Kirim ${c.limit} pesan dalam ${c.windowSeconds} detik = nomor langsung diblokir`
    : "`ANTISPAM`\n> OFF ⛔\n\n- Bot tidak lagi memblokir otomatis");
}

// Dipanggil tiap pesan masuk. true = pengirim baru saja diblok, pesan jangan diproses.
async function checkSpam(sock, msg, jid, isGroup, ids) {
  if (!control.antispamOn() || !ids.length) return false;
  if (!getText(msg) && !antimedia.mediaType(msg.message)) return false; // reaksi/status baca/dll tidak dihitung
  if (isGroup && !control.antispamConfig().groups) return false;
  const key = ids[0];
  if (!control.recordHit(`${isGroup ? jid : ""}|${key}`)) return false;
  control.forgetHits(`${isGroup ? jid : ""}|${key}`);

  const number = personal.userPart(msg.key.remoteJidAlt || msg.key.participantAlt || (isGroup ? msg.key.participant : jid)) || key;
  const target = isGroup ? msg.key.participant : jid;
  let note = "";
  try {
    await setBlock(sock, [target, msg.key.remoteJidAlt, msg.key.participantAlt, jidOfNumber(number)], "block");
  } catch (e) {
    console.error("Antispam: gagal blokir di WhatsApp:", e.message);
    note = ` (WhatsApp menolak blokir: ${e.message}; pesannya tetap diabaikan bot)`;
  }
  control.addBlocked(ids, "spam");
  logger.event("ANTISPAM", `+${number} diblokir karena spam${isGroup ? ` (grup ${jid})` : ""}`, "error");
  for (const c of control.controllerJids()) {
    sock.sendMessage(c, { text: `\`ANTISPAM\`\n> +${number} diblokir karena spam${isGroup ? ` (di grup ${jid})` : ""}${note}\n\nBuka: .unblock ${number}` }).catch(() => {});
  }
  return true;
}

// ---------- log terminal ----------
const groupNames = new Map(); // jid grup -> nama (cache)
async function groupNameOf(sock, jid) {
  if (groupNames.has(jid)) return groupNames.get(jid);
  try {
    const meta = await Promise.race([sock.groupMetadata(jid), sleep(1500).then(() => null)]);
    if (meta?.subject) { groupNames.set(jid, meta.subject); return meta.subject; }
  } catch {}
  return jid.split("@")[0]; // gagal ambil nama -> pakai ID grup (tidak di-cache, dicoba lagi nanti)
}

// nomor asli pengirim (utamakan nomor, bukan LID)
function senderNumber(msg, isGroup) {
  const k = msg.key;
  const cands = isGroup ? [k.participantAlt, k.participant] : [k.remoteJidAlt, k.remoteJid];
  const pick = cands.find((x) => x && x.endsWith("@s.whatsapp.net")) || cands.find(Boolean);
  return personal.userPart(pick);
}

async function logIncoming(sock, msg, jid, isGroup, fromMe, sub, text) {
  try {
    const me = personal.userPart(sock.user?.id);
    const kind = fromMe ? "me" : isGroup ? "group" : "dm";
    logger.incoming({
      kind,
      name: fromMe ? config.botName : msg.pushName,
      number: fromMe ? me : senderNumber(msg, isGroup),
      group: isGroup ? await groupNameOf(sock, jid) : "",
      text,
      mediaType: antimedia.mediaType(msg.message),
      blocked: !fromMe && !sub && control.isBlocked([...senderIds(msg, isGroup), personal.userPart(jid)]),
      bot: sub ? me : "",
    });
  } catch (e) {
    console.error("Error log:", e.message);
  }
}

let skippedOld = 0, skippedTimer = null;
// ---------- handler pesan (dipakai bot utama & jadibot) ----------
function attachMessageHandler(sock) {
  const sub = !!sock.isJadibot; // true = ini jadibot, bukan bot utama
  const onUpsert = async ({ messages, type }) => {
    for (const msg of messages) {
      stc.rememberSound(msg); // ingat suara stiker bersuara yang lewat, supaya .swm dll tidak kehilangan audionya
      // pesan lama (dikirim saat bot mati / backlog saat baru nyala): langsung lewati SEBELUM dicatat/diproses/diunduh
      {
        const t0 = Number(msg.messageTimestamp?.toString?.() ?? msg.messageTimestamp);
        if (t0 && (t0 < BOOT_TS - 3 || Date.now() / 1000 - t0 > 60) && !msg.key.fromMe) {
          skippedOld++;
          clearTimeout(skippedTimer);
          skippedTimer = setTimeout(() => { console.log(`[boot] ${skippedOld} pesan lama (saat bot mati) dilewati, tidak diproses`); skippedOld = 0; }, 4000);
          continue;
        }
      }
      // catat ke Kotak Masuk web Kontrol Chat (RAM saja)
      try {
        const cj = msg.key.remoteJid;
        if (cj && cj !== "status@broadcast" && (msg.message || msg.key.fromMe)) {
          const cg = cj.endsWith("@g.us");
          chatcontrol.record({
            jid: cj, isGroup: cg, name: msg.pushName || "", title: cg ? groupNames.get(cj) : "",
            who: personal.userPart(msg.key.participant || cj), text: getText(msg),
            type: antimedia.mediaType(msg.message) || "teks", fromMe: !!msg.key.fromMe, ts: Date.now(),
            bot: String(sock.user?.id || "").split(/[:@]/)[0], // nomor bot (utama / jadibot) yang menerima chat ini
          });
        }
      } catch {}
      if (!msg.message) continue;
      // buka bungkus pesan sementara (disappearing/ephemeral, view-once), kalau tidak teks & perintahnya tidak terbaca
      try { msg.message = normalizeMessageContent?.(msg.message) || msg.message; } catch {}
      const jid = msg.key.remoteJid;
      if (!jid || jid === "status@broadcast") continue;

      // catat pesan terakhir tiap chat (dipakai .hapuschat)
      lastMsgs.set(jid, { key: msg.key, ts: tsOf(msg) });
      if (lastMsgs.size > 500) lastMsgs.delete(lastMsgs.keys().next().value);

      // abaikan pesan lama (backlog saat bot baru nyala)
      const ts = Number(msg.messageTimestamp?.toString?.() ?? msg.messageTimestamp);
      if (ts && Date.now() / 1000 - ts > 60) continue;
      if (ts && ts < BOOT_TS - 3) continue; // dikirim saat bot mati: jangan diproses / diunduh
      if (type !== "notify" && !msg.key.fromMe) continue;

      const text = getText(msg).trim();
      const isGroup = jid.endsWith("@g.us");
      const fromMe = !!msg.key.fromMe;
      // statistik dashboard
      try {
        const fromNum = personal.normalizeNumber(msg.key.participant || msg.key.remoteJid || "") || personal.userPart(jid);
        stats.onMessage(fromNum, jid);
      } catch {}
      await logIncoming(sock, msg, jid, isGroup, fromMe, sub, text);

      // --- nomor yang diblok bot: pesannya diabaikan total ---
      if (!fromMe && !sub) {
        const sids = senderIds(msg, isGroup);
        if (control.isBlocked([...sids, personal.userPart(jid)])) continue;
        // --- antispam: kirim pesan terlalu cepat -> nomor diblokir (owner/pengontrol/admin dikecualikan) ---
        if (control.antispamOn() && !isOwner(msg, isGroup, sub) && !isAdmin(msg, isGroup)) {
          const blockedNow = await checkSpam(sock, msg, jid, isGroup, sids).catch((e) => { console.error("Error antispam:", e.message); return false; });
          if (blockedNow) continue;
        }
      }

      // --- antibot: hapus pesan dari akun bot lain di grup ---
      if (isGroup && (settings.get("antibot", {}) || {})[jid]) {
        try {
          const ids = senderIds(msg, isGroup);
          const meta = await antimedia.getMeta(sock, jid).catch(() => null);
          if (meta && antimedia.isBotAdmin(sock, meta) && !antimedia.isGroupAdmin(meta, ids) && !isOwner(msg, isGroup, sub) && !isAdmin(msg, isGroup)) {
            // Heuristik: pesan dari bot biasanya fromMe false + punya ID pola / atau dikirim massal.
            // Deteksi sederhana: jika pengirim punya "isBot" di metadata (tidak selalu ada), atau pesan template/interactive dari non-admin.
            const m = msg.message || {};
            const looksBot = !!(m.templateMessage || m.viewOnceMessageV2Extension || m.highlyStructuredMessage || m.interactiveMessage || m.buttonsMessage || m.listMessage);
            // Juga: nomor yang sering dipakai bot (opsional). Untuk sekarang, hapus jika ada tanda bot-like + bukan admin.
            if (looksBot || msg.key?.id?.startsWith("BAE5") || msg.key?.id?.startsWith("3EB0")) {
              await sock.sendMessage(jid, { delete: msg.key }).catch(() => {});
              logger.event("ANTIBOT", `pesan bot-like dari +${senderNumber(msg, isGroup)} dihapus`, "ok");
              continue;
            }
          }
        } catch (e) {
          console.error("Error antibot:", e.message);
        }
      }

      // --- anti media: hapus media/file anggota biasa di grup (bot harus admin) ---
      if (isGroup && antimedia.getTypes(jid).length) {
        const kind = antimedia.mediaType(msg.message);
        if (kind && antimedia.getTypes(jid).includes(kind)) {
          const ac = { exemptOwner: true, exemptBotAdmin: true, ...(config.antimedia || {}) };
          const exempt = fromMe ? "dikirim dari nomor bot sendiri"
            : ac.exemptOwner && isOwner(msg, isGroup, sub) ? "pengirim owner/pengontrol (config.js -> antimedia.exemptOwner)"
            : ac.exemptBotAdmin && isAdmin(msg, isGroup) ? "pengirim admin bot dari .addadmin (config.js -> antimedia.exemptBotAdmin)"
            : "";
          if (exempt) {
            logger.event("ANTIMEDIA", `${antimedia.TYPES[kind]} tidak dihapus: ${exempt}`, "info");
          } else {
            const deleted = await antimedia.enforce(sock, msg, jid, senderIds(msg, isGroup), (m) => logger.event("ANTIMEDIA", m, "info"), (m) => logger.event("ANTIMEDIA", m, "ok"))
              .catch((e) => { console.error("Error antimedia:", e.message); return false; });
            if (deleted) { logger.event("ANTIMEDIA", `${antimedia.TYPES[kind]} dari +${senderNumber(msg, isGroup)} dihapus`, "ok"); continue; }
          }
        }
      }

      // --- anti link: hapus link anggota biasa di grup (.antilink on/all, bot harus admin) ---
      if (isGroup && !fromMe && text) {
        const exemptLink = isOwner(msg, isGroup, sub) || isAdmin(msg, isGroup);
        const removed = await kit.antilinkEnforce(sock, msg, jid, text, senderIds(msg, isGroup), { exempt: exemptLink })
          .catch((e) => { console.error("Error antilink:", e.message); return false; });
        if (removed) { logger.event("ANTILINK", `link dari +${senderNumber(msg, isGroup)} dihapus`, "ok"); continue; }
      }

      // .stcaudio: kalau lagi menunggu gambar/video/audio dari orang ini, media tanpa caption pun diproses
      const stcK = stcKey(sock, msg, jid, isGroup);
      const stcWaiting = !!stc.getPending(stcK);
      const stcMedia = !!(msg.message?.imageMessage || msg.message?.videoMessage || msg.message?.audioMessage);
      // .swhd: setelah mengetik .swhd saja, video/dokumen video berikutnya dari orang ini diproses tanpa caption
      const swhdMsg = msg.message?.documentWithCaptionMessage?.message || msg.message;
      const swhdMedia = !!(swhdMsg?.videoMessage || (swhdMsg?.documentMessage && /^video\//.test(swhdMsg.documentMessage.mimetype || "")));
      const swhdWaiting = swhdMedia && !sub && swhd.isWaiting(swhdWho(sock, msg, jid, isGroup).id) && canUseSwhd(msg, isGroup, sub);
      if (!text && !msg.message?.imageMessage && !(stcWaiting && stcMedia) && !swhdWaiting) continue; // gambar tanpa caption tetap diproses

      // pisahkan "<prefix>perintah argumen"
      let cmd = "", args = "";
      if (PREFIXES.includes(text[0])) {
        const m = text.slice(1).match(/^(\S+)\s*([\s\S]*)$/);
        if (m) { cmd = m[1].toLowerCase(); args = m[2].trim(); }
      }
      if (swhdWaiting && !cmd) cmd = "swhd"; // video yang ditunggu .swhd
      if (cmd) {
        try {
          const fromNum = personal.normalizeNumber(msg.key.participant || msg.key.remoteJid || "") || personal.userPart(jid);
          stats.onCommand(fromNum, cmd, jid);
        } catch {}
      }

      // catat teks (bukan perintah) di RAM untuk .rangkum
      if (text && !cmd) kit.record(jid, fromMe ? "Saya" : msg.pushName, text, ts ? ts * 1000 : Date.now());

      // --- perintah owner / admin ---
      // owner = nomor bot + config.owner (semua perintah)
      // admin = hasil .addadmin (semua kecuali .addadmin & .deladmin)
      if (COMMANDS.includes(cmd)) {
        const owner = isOwner(msg, isGroup, sub);
        if (!owner && (OWNER_ONLY.includes(cmd) || !isAdmin(msg, isGroup))) continue;
        try {
          await handleCommand(sock, msg, jid, isGroup, cmd, args);
        } catch (e) {
          console.error("Error perintah:", e.message);
        }
        continue;
      }

      // --- kontrol chat: .kirim .block .unblock .listblock .hapuschat (owner/pengontrol saja, bot utama) ---
      if (CONTROL_CMDS.includes(cmd)) {
        if (sub || !isOwner(msg, isGroup, sub)) continue;
        try {
          await handleControl(sock, msg, jid, isGroup, cmd, args);
        } catch (e) {
          console.error(`Error ${cmd}:`, e.message);
          await sock.sendMessage(jid, { text: failMsg(cmd, e.message) }, { quoted: msg }).catch(() => {});
        }
        continue;
      }

      // --- .botchat off / .botgrup off : bot tidak melayani siapa pun di chat pribadi / grup (owner & admin tetap bisa) ---
      if (!fromMe && !settings.get(isGroup ? "botGrup" : "botChat", true) && !isOwner(msg, isGroup, sub) && !isAdmin(msg, isGroup)) continue;

      // --- AFK (grup): sambut yang kembali & kabari yang nge-tag orang AFK ---
      if (isGroup) {
        kit.afkCheck(sock, msg, jid, senderIds(msg, isGroup), mentionIds(msg), msg.pushName, cmd === "afk").catch(() => {});
      }

      // --- fitur tambahan v2_37 (lib/kit.js): pengingat, catatan, hitung, tr, rangkum, poll, afk, ping + admin grup ---
      // Perintah umum mengikuti aturan akses seperti .download; perintah admin grup dicek admin grup-nya di dalam kit.
      if (kit.isKitCommand(cmd)) {
        if (kit.isGeneralCmd(cmd) && !canUseFeature(msg, jid, isGroup, sub)) continue;
        // Di grup: perintah admin grup (kick, antilink, dll) hanya admin grup / owner / admin bot
        if (isGroup && kit.isGroupAdminCmd(cmd)) {
          const meta = await antimedia.getMeta(sock, jid).catch(() => null);
          const ga = meta ? antimedia.isGroupAdmin(meta, senderIds(msg, isGroup)) : false;
          if (!isOwner(msg, isGroup, sub) && !isAdmin(msg, isGroup) && !ga) {
            await sock.sendMessage(jid, { text: "hanya admin grup yang bisa pakai perintah ini 🗿" }, { quoted: msg }).catch(() => {});
            continue;
          }
        }
        const ids = senderIds(msg, isGroup);
        const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: msg });
        try {
          await kit.handle({
            sock, msg, jid, isGroup, cmd, args, sub, fromMe, ids, reply,
            owner: isOwner(msg, isGroup, sub),
            botAdmin: isAdmin(msg, isGroup),
            ownerIds: OWNERS,
            who: isGroup ? (msg.key.participant || msg.key.participantAlt || ids[0]) : jid,
            bot: String(sock.user?.id || "").split(/[:@]/)[0],
            name: msg.pushName,
            quotedText: quotedTextOf(msg, 3000, false),
            askLLM: oneShot,
          });
        } catch (e) {
          console.error(`Error ${cmd}:`, e.message);
          await sock.sendMessage(jid, { text: failMsg(cmd, e.message) }, { quoted: msg }).catch(() => {});
        }
        continue;
      }

      // --- fitur tambahan v2_46 (lib/tools.js): .sholat .gempa .kurs .wiki .pass .short .qrcode .pilih .dadu .koin .cekkey ---
      if (tools.isToolCmd(cmd)) {
        if (tools.isOwnerCmd(cmd)) {
          if (sub || (!isOwner(msg, isGroup, sub) && !isAdmin(msg, isGroup))) continue;
        } else if (!canUseFeature(msg, jid, isGroup, sub)) continue;
        const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: msg });
        try {
          await tools.handle({ cmd, args, reply, sock, jid, msg });
        } catch (e) {
          console.error(`Error ${cmd}:`, e.message);
          await reply(failMsg(cmd, e.message)).catch(() => {});
        }
        continue;
      }

      // --- fitur grup keren: .cekbucin .cekjodoh .cekganteng dll ---
      if (fun.isFunCmd(cmd)) {
        if (!canUseFeature(msg, jid, isGroup, sub)) continue;
        const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: msg });
        try {
          await fun.handle({ cmd, args, reply, msg });
        } catch (e) {
          console.error(`Error ${cmd}:`, e.message);
          await reply(failMsg(cmd, e.message)).catch(() => {});
        }
        continue;
      }

      // --- .log on/off : log chat di terminal (owner/admin) ---
      if (cmd === "log") {
        if (sub || (!isOwner(msg, isGroup, sub) && !isAdmin(msg, isGroup))) continue;
        const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: msg }).catch(() => {});
        const v = parseOnOff(args);
        if (v === null) {
          await reply(`\`LOG TERMINAL\`\n> Status: ${logger.isOn() ? "ON ✅" : "OFF ⛔"}\n\n- .log on / .log off\n- Menampilkan siapa yang chat (nomor + pesan) di Termux`);
          continue;
        }
        logger.setOn(v);
        await reply(v ? "`LOG TERMINAL`\n> ON ✅\n\n- Chat masuk tampil lagi di Termux" : "`LOG TERMINAL`\n> OFF ⛔\n\n- Chat masuk tidak lagi ditampilkan di Termux\n- Nyalakan lagi: .log on");
        continue;
      }

      // --- .setbanner : gambar banner untuk .menu (owner/admin). .setbanner reset = balik ke banner bawaan ---
      if (cmd === "setbanner") {
        if (sub) continue;
        if (!isOwner(msg, isGroup, sub) && !isAdmin(msg, isGroup)) continue;
        const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: msg }).catch(() => {});
        if (/^(reset|hapus|default)$/i.test(args)) {
          await reply(banner.clear() ? "`BANNER`\n> Banner dihapus, menu pakai banner bawaan." : "`BANNER`\n> Belum ada banner buatanmu, sudah pakai banner bawaan.");
          continue;
        }
        const media = findMediaMessage(msg);
        if (!media || media.type !== "imageMessage") {
          await reply(usageMsg(".setbanner", "kirim gambar dengan caption .setbanner", ["Atau reply gambar lalu ketik .setbanner", "Kembali ke bawaan: .setbanner reset", "Disarankan gambar melebar (mis. 1024x400)"]));
          continue;
        }
        try {
          const buffer = await downloadMediaMessage(media, "buffer", {}, { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage });
          banner.save(buffer);
          await reply("`BANNER`\n> Banner menu disimpan.\n\n- Coba: .menu");
        } catch (e) {
          console.error("Error setbanner:", e.message);
          await reply(failMsg("setbanner", e.message));
        }
        continue;
      }


      // --- .antibot on/off : hapus pesan dari bot lain di grup (admin grup / owner / admin bot) ---
      if (cmd === "antibot") {
        if (!isGroup) {
          await sock.sendMessage(jid, { text: "perintah ini cuma di grup" }, { quoted: msg }).catch(() => {});
          continue;
        }
        const meta = await antimedia.getMeta(sock, jid).catch(() => null);
        const ga = meta ? antimedia.isGroupAdmin(meta, senderIds(msg, isGroup)) : false;
        if (!isOwner(msg, isGroup, sub) && !isAdmin(msg, isGroup) && !ga) {
          await sock.sendMessage(jid, { text: "hanya admin grup yang bisa atur .antibot 🗿" }, { quoted: msg }).catch(() => {});
          continue;
        }
        const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: msg }).catch(() => {});
        const all = settings.get("antibot", {}) || {};
        const cur = !!all[jid];
        const v = parseOnOff(args);
        if (v === null) {
          await reply(`\`ANTIBOT\`
> Status: ${cur ? "ON ✅" : "OFF ⛔"}

- ON: pesan dari bot lain dihapus
- OFF: biarkan
- Ubah: .antibot on / .antibot off
- Bot harus jadi admin grup`);
          continue;
        }
        const next = { ...all };
        if (v) next[jid] = true; else delete next[jid];
        settings.set("antibot", Object.keys(next).length ? next : null);
        await reply(v
          ? "`ANTIBOT`\n> ON ✅\n\n- Pesan bot lain akan dihapus (bot harus admin grup)"
          : "`ANTIBOT`\n> OFF ⛔");
        continue;
      }
      // --- .antispam on/off (owner/admin) ---
      if (cmd === "antispam") {
        if (sub || (!isOwner(msg, isGroup, sub) && !isAdmin(msg, isGroup))) continue;
        await handleAntispam(sock, msg, jid, args).catch((e) => console.error("Error antispam:", e.message));
        continue;
      }

      // --- .ai on/off : nyalakan/matikan AI (owner/admin saja) ---
      if (cmd === "ai" && parseOnOff(args) !== null && /^\S+$/.test(args)) {
        if (sub || (!isOwner(msg, isGroup, sub) && !isAdmin(msg, isGroup))) continue;
        const v = parseOnOff(args);
        settings.set("aiPersonalChat", v);
        await sock.sendMessage(
          jid,
          {
            text: v
            ? "`AI`\n> AI ON ✅\n\n- Bot menjawab pakai AI lagi (harus ketik .ai [pertanyaan])\n- Matikan: .ai off"
            : "`AI`\n> AI OFF ⛔\n\n- Bot berhenti menjawab pakai AI (chat pribadi & grup)\n- Nyalakan lagi: .ai on",
          },
          { quoted: msg }
        ).catch(() => {});
        continue;
      }


      // --- .antimedia / .antiimage / .antivideo / .antisticker / .antiaudio / .antidoc ---
      if (ANTI_CMDS.has(cmd)) {
        await handleAntiMedia(sock, msg, jid, isGroup, sub, cmd, args).catch((e) => console.error("Error antimedia:", e.message));
        continue;
      }

      // --- .setqris : simpan gambar QRIS statis (owner/admin), dipakai .qr ---
      if (cmd === "setqris") {
        if (sub) continue;
        if (!isOwner(msg, isGroup, sub) && !isAdmin(msg, isGroup)) continue;
        const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: msg }).catch(() => {});
        const media = findMediaMessage(msg);
        if (!media || media.type !== "imageMessage") {
          await reply(usageMsg(".setqris", "kirim gambar QRIS dengan caption .setqris", ["Atau reply gambar QRIS lalu ketik .setqris"]));
          continue;
        }
        try {
          const buffer = await downloadMediaMessage(media, "buffer", {}, { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage });
          qris.save(buffer);
          await reply("`QRIS`\n> Gambar QRIS disimpan.\n\n- Coba: .qr 5000");
        } catch (e) {
          console.error("Error setqris:", e.message);
          await reply(failMsg("setqris", e.message));
        }
        continue;
      }

      // --- .jadibot [nomor] : jadikan nomor lain bot, kode pairing dikirim otomatis ke nomor itu ---
      // --- .stopjadibot [nomor] / .listjadibot ---
      if (["jadibot", "stopjadibot", "listjadibot"].includes(cmd)) {
        if (sub) continue; // jadibot tidak bisa membuat jadibot lagi
        const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: msg }).catch(() => {});
        const owner = isOwner(msg, isGroup, sub);
        const admin = isAdmin(msg, isGroup);
        const ids = senderIds(msg, isGroup);

        if (cmd === "listjadibot") {
          if (!owner && !admin) continue;
          const l = jadibot.list();
          await reply(l.length ? "Daftar jadibot:\n" + l.map((b, i) => `${i + 1}. +${b.number} (${b.status})`).join("\n") : "Belum ada jadibot.");
          continue;
        }

        if (cmd === "stopjadibot") {
          const num = args ? jadibot.parseNumber(args) : ids.find((id) => jadibot.has(id));
          if (!num) { await reply("Format: .stopjadibot [nomor]\nContoh: .stopjadibot 628123456789"); continue; }
          if (!owner && !admin && !ids.includes(num)) { await reply("kamu cuma bisa mematikan jadibot nomor kamu sendiri."); continue; }
          const ok = await jadibot.stop(num).catch(() => false);
          await reply(ok ? `Jadibot +${num} dimatikan & sesinya dihapus.` : `+${num} bukan jadibot.`);
          continue;
        }

        // .jadibot : akses sama seperti .download (owner/admin/nomor terdaftar, atau semua kalau personal OFF)
        const personalOnJb = settings.get(isGroup ? "personalGroup" : "personalChat", true);
        if (!(fromMe || owner || admin || !personalOnJb || isAllowed(msg, jid, isGroup))) continue;
        if (!args) { await reply("Format: .jadibot [nomor]\nContoh: .jadibot 628123456789\nKode pairing dikirim otomatis ke nomor itu."); continue; }
        await reply("oke, lagi bikin kode pairing...");
        try {
          await reply(await jadibot.request(args, jid, ids[0] || jid));
        } catch (e) {
          console.error("Error jadibot:", e.message);
          await reply(`gagal bikin jadibot: ${e.message}`);
        }
        continue;
      }

      // --- .menutest : kirim 5 varian menu bertombol ke chat ini, untuk mencari yang tampil di chat pribadi (owner saja) ---
      if (cmd === "menutest") {
        if (sub || !isOwner(msg, isGroup, sub)) continue;
        const image = await banner.forMenu(config.botName).catch(() => null);
        if (!image) { await sock.sendMessage(jid, { text: "Banner menu tidak bisa dibuat." }, { quoted: msg }).catch(() => {}); continue; }
        await menu.test(sock, msg, jid, { owner: true, admin: true, image }).catch((e) => console.error("Error menutest:", e.message));
        continue;
      }

      // --- .menu : daftar perintah (bagian admin/owner hanya tampil untuk yang berhak) ---
      if (cmd === "menu" || cmd === "help") {
        const personalOnMenu = settings.get(isGroup ? "personalGroup" : "personalChat", true);
        const owner = isOwner(msg, isGroup, sub);
        const admin = isAdmin(msg, isGroup);
        if (fromMe || owner || admin || !personalOnMenu || isAllowed(msg, jid, isGroup)) {
          await sendMenu(sock, msg, jid, owner, admin).catch((e) => console.error("Error menu:", e.message));
        }
        continue;
      }

      // --- .download [link] : owner/admin/nomor terdaftar (atau semua kalau personal OFF) ---
      if (cmd === "download" || cmd === "dl" || cmd === "ttmp3" || cmd === "ttimg") {
        const personalOnDl = settings.get(isGroup ? "personalGroup" : "personalChat", true);
        if (fromMe || isOwner(msg, isGroup, sub) || isAdmin(msg, isGroup) || !personalOnDl || isAllowed(msg, jid, isGroup)) {
          await (cmd === "ttimg" ? handleTtImg(sock, msg, jid, args) : handleDownload(sock, msg, jid, args, cmd === "ttmp3")).catch((e) => console.error("Error download:", e.message));
        }
        continue;
      }

      // --- .swhd : video pribadi per nomor di database (publik; data tiap nomor terpisah) ---
      if (cmd === "swhd") {
        if (canUseSwhd(msg, isGroup, sub)) {
          await handleSwhd(sock, msg, jid, args, isSwhdOwner(msg, isGroup), isGroup).catch((e) => console.error("Error swhd:", e.message));
        }
        continue;
      }

      // --- .play / .ytplay / .brat / .bratvid / .tanyaustad / .qr / .tourl : sama aturan akses dengan .download ---
      if (["play", "ytplay", "brat", "bratvid", "bratnime", "bratanime", "iqc", "tanyaustad", "tanyaustadz", "qr", "qris", "tourl"].includes(cmd)) {
        const personalOnNx = settings.get(isGroup ? "personalGroup" : "personalChat", true);
        if (fromMe || isOwner(msg, isGroup, sub) || isAdmin(msg, isGroup) || !personalOnNx || isAllowed(msg, jid, isGroup)) {
          await handleNexray(sock, msg, jid, cmd, args).catch((e) => console.error("Error nexray:", e.message));
        }
        continue;
      }

      // --- fitur media v2_44 (lib/media.js): .s .snormal .toimg .tomp3 .efek .kompres dst (akses sama seperti .download) ---
      if (mediaTools.isMediaCommand(cmd)) {
        if (canUseFeature(msg, jid, isGroup, sub)) {
          await mediaTools.handle({
            sock, msg, jid, cmd, args, usageMsg, failMsg,
            download: (ref) => downloadMediaMessage(ref, "buffer", {}, { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage }),
          }).catch((e) => console.error("Error media:", e.message));
        }
        continue;
      }

      // --- .stcaudio : sticker bersuara (akses sama seperti .download) ---
      // Lanjutan tanpa perintah: setelah .stcaudio, audio/gambar/video berikutnya dari orang yang sama ikut diproses
      if (cmd === "stcaudio" || (!cmd && stcWaiting && stcMedia)) {
        if (canUseFeature(msg, jid, isGroup, sub)) {
          await handleStcAudio(sock, msg, jid, stcK, cmd === "stcaudio").catch((e) => console.error("Error stcaudio:", e.message));
        }
        continue;
      }

      if (fromMe) continue; // pesan bot sendiri tidak dijawab AI

      // --- .ai off : AI chat pribadi dimatikan admin ---
      if (!settings.get("aiPersonalChat", false)) {
        if (cmd === "ai") await sock.sendMessage(jid, { text: "AI lagi dimatikan admin ya 🙏" }, { quoted: msg }).catch(() => {});
        continue;
      }

      // --- hanya nomor/grup yang terdaftar yang bisa ngobrol dengan AI ---
      // Fitur personal ON  -> hanya nomor di daftar personal yang dijawab
      // Fitur personal OFF -> semua nomor dijawab
      // (.personalchat on/off untuk chat pribadi, .personalgrup on/off untuk grup)
      const personalOn = settings.get(isGroup ? "personalGroup" : "personalChat", true);
      if (personalOn && !isAllowed(msg, jid, isGroup)) continue;

      // --- gambar: kirim gambar (caption = pertanyaan) atau reply gambar ---
      // AI hanya lewat perintah .ai [pertanyaan] (aiauto dihapus)
      const imgRef = findMediaMessage(msg);
      if (imgRef?.type === "imageMessage" && cmd === "ai") {
        let caption = args;
        if (isGroup) caption = `${msg.pushName || "seseorang"}: ${caption || "(kirim gambar)"}`;
        try {
          await sock.sendPresenceUpdate("composing", jid);
          const answer = await askAIImage(sock, jid, imgRef, caption);
          await sendAIAnswer(sock, jid, msg, answer);
        } catch (e) {
          console.error("Error AI gambar:", e.message, e.details || "");
          await sock.sendMessage(jid, { text: `gagal baca gambarnya 😕\n${(e.details || [e.message]).join("\n")}` }, { quoted: msg });
        } finally {
          await sock.sendPresenceUpdate("paused", jid);
        }
        continue;
      }

      let question;
      if (cmd === "ai") {
        question = args;
      } else {
        continue; // harus pakai .ai [pertanyaan]
      }

      if (!question) {
        await sock.sendMessage(jid, { text: "mau nanya apa? contoh: .ai apa itu AI?" }, { quoted: msg });
        continue;
      }
      if (isGroup) question = `${msg.pushName || "seseorang"}: ${question}`;
      const replied = quotedTextOf(msg);
      if (replied) question += `\n[ini balasan untuk pesan: "${replied}"]`;

      try {
        await sock.sendPresenceUpdate("composing", jid);
        const answer = await askAI(jid, question);
        await sendAIAnswer(sock, jid, msg, answer);
      } catch (e) {
        console.error("Error AI:", e.message);
        await sock.sendMessage(jid, { text: aiErrorText(e, isOwner(msg, isGroup, sub)) }, { quoted: msg });
      } finally {
        await sock.sendPresenceUpdate("paused", jid).catch(() => {});
      }
    }
  };
  // error di satu pesan tidak boleh mematikan bot / menghentikan pesan berikutnya
  sock.ev.on("messages.upsert", (ev) => onUpsert(ev).catch((e) => console.error("Error handler pesan:", e?.message || e)));

  // sambutan member baru / pesan perpisahan (.welcome / .goodbye)
  sock.ev.on("group-participants.update", (ev) => {
    if (!settings.get("botGrup", true)) return;
    kit.onParticipants(sock, ev).catch((e) => console.error("Error welcome/goodbye:", e?.message || e));
  });
  // pengingat (.ingatkan) dikirim lewat koneksi yang sedang tersambung
  sock.ev.on("connection.update", (u) => { if (u.connection === "open") { kit.setSock(sock); chatcontrol.setSock(sock); } });
}

// ---------- koneksi ----------
// Kode "405" saat pairing = WhatsApp menolak identitas klien (versi WhatsApp Web / profil browser), lalu
// langsung menutup koneksi, jadi kode pairing yang sempat tampil tidak berlaku. Perbaikannya:
//  - versi diambil dari WhatsApp Web langsung (fetchLatestWaWebVersion), bukan hanya dari file versi Baileys
//  - tiap kali gagal 405, percobaan berikutnya memakai kombinasi versi + browser yang BERBEDA
//  - kode pairing diminta saat koneksi benar-benar siap (event "qr"), bukan timer buta 5 detik
//  - tidak mengulang tanpa henti: setelah beberapa kali gagal bot berhenti dengan penjelasan (terlalu sering
//    minta kode bisa membuat WhatsApp memblokir sementara)
const BAI = baileys.useMultiFileAuthState ? baileys : baileys.default;
const makeBrowser = (name, label) => (typeof BAI.Browsers?.[name] === "function" ? BAI.Browsers[name](label) : null);

const STRATEGIES = [
  { ver: "wa", browser: () => makeBrowser("ubuntu", "Chrome") || ["Ubuntu", "Chrome", "22.04.4"] },
  { ver: "wa", browser: () => makeBrowser("macOS", "Safari") || ["Mac OS", "Safari", "14.4.1"] },
  { ver: "bailey", browser: () => makeBrowser("windows", "Chrome") || ["Windows", "Chrome", "10.0.22631"] },
  { ver: "default", browser: () => makeBrowser("macOS", "Desktop") || ["Mac OS", "Desktop", "14.4.1"] },
];

async function resolveVersion(mode) {
  const manual = config.connection?.waVersion; // contoh: [2, 3000, 1023223821]
  if (Array.isArray(manual) && manual.length === 3) return manual;
  if (mode === "default") return undefined; // pakai versi bawaan yang ikut di paket Baileys
  if (mode === "wa" && typeof BAI.fetchLatestWaWebVersion === "function") {
    try {
      const r = await BAI.fetchLatestWaWebVersion({});
      if (Array.isArray(r?.version) && !r.error) return r.version;
    } catch {}
  }
  try {
    const r = await fetchLatestBaileysVersion();
    if (Array.isArray(r?.version)) return r.version;
  } catch {}
  return undefined;
}

// Sesi dianggap sudah tertaut kalau creds punya "registered" atau "account" (diisi saat pair-success; sama seperti jadibot)
const isPaired = (creds) => !!(creds && (creds.registered || creds.account));

let attempt = 0; // jumlah gagal berturut-turut sebelum login berhasil
const MAX_PAIR_ATTEMPTS = () => Number(config.connection?.maxPairAttempts) || 8;


// Minta nomor pairing di terminal (warna, singkat) — tidak hardcode di config
async function askPairingNumber() {
  const c = {
    reset: "\x1b[0m",
    bold: "\x1b[1m",
    dim: "\x1b[2m",
    cyan: "\x1b[36m",
    green: "\x1b[32m",
    yellow: "\x1b[33m",
    magenta: "\x1b[35m",
    white: "\x1b[37m",
  };
  const paint = (code, t) => (process.stdout.isTTY ? `${code}${t}${c.reset}` : t);

  // Prioritas: env > settings tersimpan > config (fallback) > tanya user
  const fromEnv = String(process.env.PAIRING_NUMBER || process.env.YANN_PAIRING_NUMBER || "").replace(/[^0-9]/g, "");
  if (fromEnv) return fromEnv;

  const saved = String(settings.get("pairingNumber", "") || "").replace(/[^0-9]/g, "");
  if (saved) {
    console.log(paint(c.dim, `Nomor tersimpan: ${saved}`));
    return saved;
  }

  const fromCfg = String(config.pairingNumber || "").replace(/[^0-9]/g, "");
  // Kalau belum ada session, selalu tanya biar pemula paham
  const hasSession = (() => {
    try {
      return fs.existsSync(SESSION_DIR) && fs.readdirSync(SESSION_DIR).length > 0;
    } catch { return false; }
  })();
  if (hasSession && fromCfg) return fromCfg;

  console.log("");
  console.log(paint(c.magenta + c.bold, "╔══════════════════════════════╗"));
  console.log(paint(c.magenta + c.bold, "║   YANN BOT — PAIRING NOMOR   ║"));
  console.log(paint(c.magenta + c.bold, "╚══════════════════════════════╝"));
  console.log(paint(c.cyan, "  Format: 628xxxxxxxxxx (tanpa +)"));
  console.log(paint(c.dim, "  Contoh: 6281234567890"));
  console.log("");

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((res) => rl.question(q, res));
  let number = "";
  while (!number) {
    const raw = await ask(paint(c.yellow + c.bold, "  Nomor WA bot > "));
    number = String(raw || "").replace(/[^0-9]/g, "");
    if (number.startsWith("0")) number = "62" + number.slice(1);
    if (number.length < 10 || number.length > 15) {
      console.log(paint(c.yellow, "  Nomor kurang valid, coba lagi."));
      number = "";
    }
  }
  rl.close();
  settings.set("pairingNumber", number);
  console.log(paint(c.green, `  ✓ Tersimpan: ${number}`));
  console.log(paint(c.dim, "  Kode pairing muncul sebentar lagi...\n"));
  return number;
}

async function start() {
  if (!config.groq.apiKey) {
    console.log("\x1b[33m[!] GROQ_API_KEY belum diisi: fitur chat AI tidak jalan. Jalankan 'bash setup.sh' atau isi file .env.\x1b[0m");
  }
  if (!config.controller?.length && !config.owner?.length) {
    console.log("\x1b[33m[!] CONTROLLER_NUMBERS/OWNER_NUMBERS kosong: hanya HP nomor bot yang jadi owner.\x1b[0m");
  }
  const number = await askPairingNumber();
  if (!number) {
    console.error("Nomor pairing kosong. Set PAIRING_NUMBER atau isi saat diminta.");
    process.exit(1);
  }
  let { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);

  // Sesi setengah jadi dari percobaan sebelumnya bisa bikin pairing gagal
  if (!isPaired(state.creds)) {
    fs.rmSync(SESSION_DIR, { recursive: true, force: true });
    ({ state, saveCreds } = await useMultiFileAuthState(SESSION_DIR));
  }

  const strat = STRATEGIES[attempt % STRATEGIES.length];
  const version = await resolveVersion(strat.ver);
  const browser = strat.browser();
  if (!isPaired(state.creds)) {
    console.log(`Koneksi percobaan ${attempt + 1}/${MAX_PAIR_ATTEMPTS()} | WhatsApp Web ${version ? version.join(".") : "(bawaan Baileys)"} | browser ${browser[0]}/${browser[1]}`);
  }

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false,
    browser,
    connectTimeoutMs: 60_000,
    defaultQueryTimeoutMs: 60_000,
    syncFullHistory: false,                    // jangan unduh riwayat chat lama
    shouldSyncHistoryMessage: () => false,     // lewati sinkronisasi riwayat saat tersambung (biar nyala cepat)
  });

  jadibot.setMain(sock, number);

  let closed = false;
  let pairingAsked = false;
  const askPairing = async () => {
    if (closed || pairingAsked || isPaired(sock.authState.creds)) return;
    pairingAsked = true;
    console.log(`Nomor yang dipair: ${number}`);
    try {
      const code = await sock.requestPairingCode(number);
      console.log(`\nKode pairing: ${code?.match(/.{1,4}/g)?.join("-") || code}`);
      console.log("Masukkan kode ini di WhatsApp nomor tersebut (Perangkat tertaut > Tautkan dengan nomor telepon). Jangan restart bot dulu.\n");
    } catch (e) {
      console.error("Gagal minta kode pairing:", e.message);
    }
  };
  // cadangan untuk versi Baileys yang tidak mengirim event "qr"
  if (!isPaired(sock.authState.creds)) setTimeout(askPairing, 8000);

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
    if (qr) askPairing(); // koneksi siap -> baru minta kode
    if (connection) {
      console.log("Status koneksi:", connection, lastDisconnect?.error?.output?.statusCode ?? "");
      stats.setWaStatus(connection);
    }
    if (connection === "open") {
      attempt = 0;
      console.log(`${config.botName} online. (siap ${process.uptime().toFixed(1)} dtk setelah node jalan)`);
      stats.setWaStatus("open");
      kit.setSock(sock);
      chatcontrol.setSock(sock);
      try { chatcontrol.start(); } catch (e) { console.error("[chatcontrol]", e.message); }
      // anti-media berbatas waktu (.antivideo 60s dll): beri tahu grup saat waktunya habis
      antimedia.resume(sock, (m) => logger.event("ANTIMEDIA", m, "ok")); // lanjutkan hapusan tertunda sebelum bot mati
      antimedia.onExpire((gid, types) =>
        sock.sendMessage(gid, { text: `\`ANTI MEDIA\`\n> Waktu habis ⏰\n\n- ${types.map((t) => antimedia.TYPES[t]).join(", ")} boleh dikirim lagi` }).catch(() => {}));
      if (swhd.configured()) swhd.startSweeper((m, err) => (err ? console.error("swhd:", m) : logger.event("SWHD", m, "info")));
      jadibot.resume().catch((e) => console.error("Error resume jadibot:", e.message)); // lanjutkan jadibot tersimpan (sekali)
      const notify = settings.get("restartNotify", null);
      if (notify) {
        settings.set("restartNotify", null);
        sock.sendMessage(notify, { text: "udah online lagi ✅" }).catch(() => {});
      }
      try { dashboard.start({ onRestart: restartProcess }); } catch (e) { console.error("[dashboard]", e.message); }
    }
    if (connection === "close") {
      closed = true;
      stats.setWaStatus("close");
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.log(`Logout. Hapus folder ${SESSION_DIR} lalu jalankan ulang.`);
        process.exit(0);
      }
      if (!isPaired(sock.authState.creds)) {
        // belum pernah berhasil login (tahap pairing): ganti kombinasi versi/browser, jangan mengulang tanpa henti
        attempt++;
        if (attempt >= MAX_PAIR_ATTEMPTS()) {
          console.log(
            `\nPairing gagal ${attempt}x (kode ${code ?? "?"}). Bot berhenti supaya nomor tidak kena batas WhatsApp.\n` +
            "Yang bisa dicoba:\n" +
            "  1. Ganti jaringan (wifi <-> data seluler) atau matikan VPN. IP tertentu sering ditolak WhatsApp (405).\n" +
            "  2. Update Baileys dari GitHub:  npm install github:WhiskeySockets/Baileys  lalu jalankan: bash start.sh --skip-update\n" +
            "  3. Tunggu 15-30 menit, lalu coba lagi (jangan minta kode berkali-kali).\n" +
            "  4. Pastikan PAIRING_NUMBER di .env benar (format 628xxx) dan nomor itu aktif di WhatsApp.\n" +
            "  5. Versi WhatsApp Web bisa dikunci manual: config.js -> connection.waVersion: [2, 3000, xxxxxxxxxx]\n",
          );
          process.exit(1);
        }
        const wait = Math.min(30, 3 * attempt);
        console.log(`Koneksi ditutup (${code ?? "?"}). Coba lagi dengan pengaturan lain dalam ${wait} dtk...`);
        setTimeout(start, wait * 1000);
        return;
      }
      setTimeout(start, 3000);
    }
  });

  attachMessageHandler(sock);
}

jadibot.init({
  config,
  pino,
  makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion: async () => ({ version: await resolveVersion("wa") }),
  DisconnectReason,
  attach: attachMessageHandler,
  strategies: STRATEGIES,   // kombinasi versi + browser yang sama dengan bot utama (dipakai bergantian kalau pairing ditolak)
  resolveVersion,
  sessionRoot: `${SESSION_DIR}-jadibot`,
  browser: () =>
    baileys.Browsers?.ubuntu ? baileys.Browsers.ubuntu("Chrome") : ["Ubuntu", "Chrome", "20.0.04"],
});

kit.startScheduler(); // pengingat (.ingatkan)
start();
