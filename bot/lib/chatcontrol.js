// Kontrol Chat: website localhost untuk mengirim pesan / media / hasil fitur bot ke nomor atau grup tujuan,
// langsung dari browser di HP (Termux) atau PC. Tanpa perlu mengetik perintah di WhatsApp.
//
//   Buka  : http://127.0.0.1:3081  ATAU tab "Chat" di dashboard (http://127.0.0.1:3080/#chat, rute /chat/)   (port bisa diganti: config.js -> chatcontrol.port, atau env YANN_CHATCONTROL_PORT)
//   Kunci : token dibuat otomatis (data/chatcontrol-token.txt) dan dicetak di Termux saat bot start.
//           Buka sekali: http://127.0.0.1:3081/?token=XXXX  (browser menyimpannya di cookie).
//           Token sendiri: .env -> CHATCONTROL_TOKEN=...   Matikan kunci (tidak disarankan): CHATCONTROL_TOKEN=off
//
// Fitur: kirim teks (bisa dijadwalkan), kirim file (gambar/video/audio/dokumen/VN), alat media & stiker (.s .smeme .swm .tomp3 dst),
// stiker bersuara (.stcaudio), generator (.brat .bratvid .bratnime .iqc .tanyaustad .qr .play .ytplay .download),
// kotak masuk (lihat chat yang masuk ke bot + balas), antrian terjadwal, dan riwayat kiriman.
//
// Dari Termux tanpa browser juga bisa (API sama):
//   curl -H "Authorization: Bearer TOKEN" -H "Content-Type: application/json" \
//        -d '{"target":"628123456789","action":"text","params":{"text":"halo"}}' http://127.0.0.1:3081/api/send
import http from "http";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import config from "../config.js";
import * as kit from "./kit.js";
import * as control from "./control.js";
import * as nexray from "./nexray.js";
import * as qris from "./qris.js";
import * as stc from "./stcaudio.js";
import * as mediaTools from "./media.js";
import { downloadMedia, buildCaption } from "./download.js";
import { normalizeNumber, userPart } from "./personal.js";
import * as jadibot from "./jadibot.js";

// textTimeoutSeconds: batas kirim pesan teks; mediaTimeoutSeconds: kirim file; toolTimeoutSeconds: alat/generator/stiker (proses berat)
const cfg = () => ({ port: 3081, maxUploadMB: 100, maxChats: 150, maxMsgsPerChat: 60, textTimeoutSeconds: 30, mediaTimeoutSeconds: 180, toolTimeoutSeconds: 600, ...(config.chatcontrol || {}) });

// Jangan menunggu WhatsApp tanpa batas: kalau koneksi macet, kasih error yang jelas daripada "Memproses…" berminggu-minggu
const withTimeout = (p, ms, msg) => {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(msg), { timeout: true })), ms); })]).finally(() => clearTimeout(t));
};
const timeoutSecFor = (action) => (action === "text" ? cfg().textTimeoutSeconds : action === "media" ? cfg().mediaTimeoutSeconds : cfg().toolTimeoutSeconds);
const PORT = Number(process.env.YANN_CHATCONTROL_PORT || cfg().port || 3081);
const HOST = process.env.YANN_CHATCONTROL_HOST || "127.0.0.1";
const DATA_DIR = process.env.YANN_DATA_DIR || "data";

// ---------- token ----------
function loadToken() {
  const env = String(process.env.CHATCONTROL_TOKEN || "").trim();
  if (/^(off|none|0)$/i.test(env)) return "";
  if (env) return env;
  const file = path.join(DATA_DIR, "chatcontrol-token.txt");
  try {
    const t = fs.readFileSync(file, "utf8").trim();
    if (t.length >= 16) return t;
  } catch {}
  const t = crypto.randomBytes(18).toString("base64url");
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(file, t + "\n", { mode: 0o600 }); } catch {}
  return t;
}
const TOKEN = loadToken();

// ---------- bot yang tersambung ----------
// Bot utama + semua jadibot terdaftar di sini. Tiap kiriman dari web memilih bot pengirimnya sendiri,
// jadi jadibot yang tersambung TIDAK lagi "membajak" koneksi bot utama.
const socks = new Map(); // nomor bot -> sock
let mainId = "";
const idOf = (sock) => String(sock?.user?.id || "").split(/[:@]/)[0];
export const setSock = (sock) => {
  const id = idOf(sock);
  if (!id) return;
  socks.set(id, sock);
  if (!sock.isJadibot) mainId = id;
};
const isUp = (s) => !!s?.user && s.ws?.isOpen !== false && s.ws?.isClosed !== true;
function botList() {
  const out = [];
  for (const [id, sock] of [...socks]) {
    if (sock.isJadibot && !jadibot.has(id)) { socks.delete(id); continue; } // jadibot sudah dihentikan
    out.push({ id, main: id === mainId, online: isUp(sock), sock });
  }
  return out.sort((a, b) => Number(b.main) - Number(a.main) || a.id.localeCompare(b.id));
}
// pilih bot pengirim: kosong = bot utama
function pickBot(raw) {
  const want = String(raw || "").replace(/\D/g, "") || mainId;
  if (!want) throw new Error("bot belum tersambung ke WhatsApp");
  const sock = socks.get(want);
  if (!sock || (sock.isJadibot && !jadibot.has(want))) throw new Error(`bot +${want} tidak ditemukan (bukan bot utama / jadibot aktif)`);
  if (!isUp(sock)) throw new Error(`bot +${want} sedang offline`);
  return { id: want, sock };
}
const botId = () => mainId;
const online = () => isUp(socks.get(mainId));

// ---------- kotak masuk (RAM saja) ----------
const inbox = new Map(); // jid -> { jid, name, isGroup, last, msgs: [] }
export function record({ jid, isGroup, name, title, who, text, type, fromMe, ts, bot }) {
  if (!jid || jid === "status@broadcast") return;
  let c = inbox.get(jid);
  if (!c) {
    c = { jid, name: "", isGroup: !!isGroup, last: 0, msgs: [] };
    inbox.set(jid, c);
  }
  if (title) c.name = title; // nama grup
  else if (!isGroup && name && !fromMe) c.name = name;
  c.isGroup = !!isGroup;
  if (bot) c.bot = String(bot); // bot yang terakhir menangani chat ini
  c.last = ts || Date.now();
  c.msgs.push({ t: c.last, fromMe: !!fromMe, who: who || "", name: name || "", type: type || "teks", text: String(text || "").slice(0, 2000) });
  const max = cfg().maxMsgsPerChat;
  if (c.msgs.length > max) c.msgs.splice(0, c.msgs.length - max);
  const maxChats = cfg().maxChats;
  if (inbox.size > maxChats) {
    const oldest = [...inbox.values()].sort((a, b) => a.last - b.last)[0];
    if (oldest) inbox.delete(oldest.jid);
  }
}
export const setChatName = (jid, name) => { const c = inbox.get(jid); if (c && name) c.name = name; };

// ---------- unggahan sementara ----------
const uploads = new Map(); // id -> { buf, name, ext, mime, at }
const UPLOAD_TTL = 15 * 60 * 1000;
const MAX_STORE = 300 * 1024 * 1024;
const uploadBytes = () => [...uploads.values()].reduce((a, u) => a + u.buf.length, 0);
setInterval(() => {
  const now = Date.now();
  for (const [k, u] of uploads) if (now - u.at > UPLOAD_TTL) uploads.delete(k);
}, 60 * 1000).unref();
const extOf = (name) => (/\.([a-z0-9]{1,5})$/i.exec(String(name || ""))?.[1] || "bin").toLowerCase();
const MIME = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", heic: "image/heic",
  mp4: "video/mp4", mkv: "video/x-matroska", mov: "video/quicktime", webm: "video/webm", "3gp": "video/3gpp",
  mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg; codecs=opus", opus: "audio/ogg; codecs=opus", aac: "audio/aac",
  pdf: "application/pdf", zip: "application/zip", txt: "text/plain", apk: "application/vnd.android.package-archive",
};
const isWebp = (b) => b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP";
const kindOfFile = (u) => {
  if (isWebp(u.buf)) return "sticker";
  const m = MIME[u.ext] || u.mime || "";
  if (/^image\//.test(m)) return "image";
  if (/^video\//.test(m)) return "video";
  if (/^audio\//.test(m)) return "audio";
  return "doc";
};
const getUpload = (id, what = "file") => {
  const u = uploads.get(String(id || ""));
  if (!u) throw new Error(`${what} belum diunggah atau sudah kedaluwarsa (15 menit), unggah ulang`);
  return u;
};

// ---------- riwayat ----------
const history = []; // { t, target, action, ok, info }
const logSend = (e) => { history.unshift({ t: Date.now(), ...e }); if (history.length > 100) history.pop(); };

// ---------- tujuan ----------
async function resolveTarget(raw, { force = false, bot } = {}) {
  const sock = pickBot(bot).sock;
  const t = String(raw || "").trim();
  if (!t) throw new Error("tujuan belum diisi");
  if (/@(g\.us|s\.whatsapp\.net|lid)$/i.test(t)) return { jid: t, label: t };
  if (/^\d{15,22}$/.test(t)) return { jid: `${t}@g.us`, label: `${t}@g.us` };
  const num = normalizeNumber(t);
  if (!num || !/^\d{8,15}$/.test(num)) throw new Error("tujuan tidak dikenali. Pakai nomor (08xx / 628xx / +62xx), id grup, atau pilih dari daftar");
  let jid = `${num}@s.whatsapp.net`;
  if (control.isBlocked([num]) && !force) throw new Error(`+${num} ada di daftar blokir bot (.unblock ${num} dulu)`);
  try {
    const [r] = (await withTimeout(sock.onWhatsApp(jid), 6_000, "cek nomor kelamaan")) || [];
    if (r && r.exists === false) throw new Error(`nomor +${num} tidak terdaftar di WhatsApp`);
    if (r?.jid) jid = r.jid;
  } catch (e) {
    if (/tidak terdaftar/.test(e.message)) throw e;
    console.error("[chatcontrol] gagal cek nomor:", e.message);
  }
  return { jid, label: `+${num}` };
}

// ---------- aksi ----------
const need = (v, msg) => { const s = String(v ?? "").trim(); if (!s) throw new Error(msg); return s; };

async function playTo(sock, jid, query, yt, notes) {
  const r = yt ? await nexray.ytPlay(query) : await nexray.spotifyPlay(query);
  const caption = yt ? nexray.ytCaption(r) : nexray.playCaption(r);
  const thumb = r.thumbnail ? await nexray.fetchThumb(r.thumbnail).catch(() => null) : null;
  if (thumb) await sock.sendMessage(jid, { image: thumb, caption });
  else await sock.sendMessage(jid, { text: caption });
  let audio = null;
  if (r.links?.length) audio = await nexray.fetchSong(r).catch((e) => { console.error("[chatcontrol] fetchSong gagal:", e.message); return null; });
  if (!audio && r.url && !yt) {
    const dl = await downloadMedia(r.url, { audioOnly: true }).catch(() => null);
    const buf = dl?.buffers?.[0];
    if (buf) {
      const m4a = buf.toString("ascii", 4, 8) === "ftyp";
      audio = { buffer: buf, mimetype: m4a ? "audio/mp4" : "audio/mpeg", ext: m4a ? "m4a" : "mp3" };
    }
  }
  if (!audio) throw new Error(`${yt ? "video" : "lagu"} ditemukan dan info sudah terkirim, tapi audionya gagal diunduh`);
  const name = String(r.title || "lagu").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "lagu";
  await sock.sendMessage(jid, { audio: audio.buffer, mimetype: audio.mimetype, fileName: `${name}.${audio.ext}` });
  notes.push(`terkirim: ${r.title || query}`);
}

const ACTIONS = {
  async text({ sock, jid, p }) {
    await sock.sendMessage(jid, { text: need(p.text, "pesan masih kosong") });
  },

  // kirim file apa adanya
  async media({ sock, jid, p, notes }) {
    const u = getUpload(p.fileId);
    const kind = kindOfFile(u);
    const caption = String(p.caption || "");
    const as = p.as || "auto";
    if (as === "voice") {
      if (!["audio", "video"].includes(kind)) throw new Error("voice note butuh file audio atau video");
      const n = await mediaTools.runTool({ sock, jid, name: "tovn", buffer: u.buf, ext: u.ext });
      notes.push(...n);
      return;
    }
    const mime = (MIME[u.ext] || u.mime || "application/octet-stream").split(";")[0];
    const vo = p.viewOnce ? { viewOnce: true } : {};
    if (as === "document" || kind === "doc") {
      return void (await sock.sendMessage(jid, { document: u.buf, mimetype: mime, fileName: u.name || `file.${u.ext}`, caption }));
    }
    if (kind === "image") return void (await sock.sendMessage(jid, { image: u.buf, caption, ...vo }));
    if (kind === "video") return void (await sock.sendMessage(jid, { video: u.buf, caption, mimetype: mime, ...vo }));
    if (kind === "audio") return void (await sock.sendMessage(jid, { audio: u.buf, mimetype: MIME[u.ext] || "audio/mpeg" }));
    if (kind === "sticker") return void (await sock.sendMessage(jid, { sticker: u.buf }));
  },

  // alat media / stiker (.s .snormal .sbulat .smeme .swm .toimg .tomp3 .tovn .kompres ... ) atas file unggahan
  async tool({ sock, jid, p, notes }) {
    const u = getUpload(p.fileId);
    const n = await mediaTools.runTool({ sock, jid, name: need(p.tool, "pilih alatnya dulu"), args: p.args || "", buffer: u.buf, ext: u.ext });
    notes.push(...n);
  },

  // stiker bersuara
  async stcaudio({ sock, jid, p, notes }) {
    const st = stc.installSoundStickerPatch();
    if (!st.ok) throw new Error(`Baileys yang terpasang belum bisa kirim stiker bersuara (${st.reason})`);
    const v = getUpload(p.fileId, "gambar/video");
    const kind = kindOfFile(v);
    if (!["image", "video"].includes(kind)) throw new Error("stiker bersuara butuh gambar atau video");
    let audio = null;
    if (p.audioId) {
      const a = getUpload(p.audioId, "audio");
      if (!["audio", "video"].includes(kindOfFile(a))) throw new Error("file audionya bukan audio");
      audio = a.buf;
    }
    if (!audio && kind === "image") throw new Error("gambar butuh audio. Unggah file audionya juga");
    const L = stc.limits();
    if (kind === "video" && v.buf.length > L.maxVideoBytes) throw new Error(`videonya kegedean, maksimal ${stc.formatSize(L.maxVideoBytes)}`);
    if (audio && audio.length > L.maxAudioBytes) throw new Error(`audionya kegedean, maksimal ${stc.formatSize(L.maxAudioBytes)}`);
    const built = await stc.buildSoundSticker({ audio, media: v.buf, kind, mime: MIME[v.ext] || v.mime });
    try {
      const pack = String(p.pack || "").trim() || "Yann";
      const author = p.pack || p.author ? String(p.author || "").trim() : ". Yann";
      built.webp = mediaTools.addExif(built.webp, pack, author);
    } catch (e) { console.error("[chatcontrol] watermark gagal:", e.message); }
    if (built.note) notes.push(built.note);
    const sent = await stc.sendSoundSticker(sock, jid, built, null);
    if (sent.fallback) notes.push("stiker bersuara ditolak WhatsApp, jadi dikirim stiker + voice note terpisah");
  },

  async brat({ sock, jid, p }) {
    await sock.sendMessage(jid, { sticker: await nexray.makeBrat(need(p.text, "teksnya masih kosong")) });
  },
  async bratvid({ sock, jid, p }) {
    const r = await nexray.makeBratVid(need(p.text, "teksnya masih kosong"));
    await sock.sendMessage(jid, { sticker: r.buffer });
  },
  async bratnime({ sock, jid, p }) {
    await sock.sendMessage(jid, { sticker: await nexray.makeBratAnime(need(p.text, "teksnya masih kosong")) });
  },
  async iqc({ sock, jid, p }) {
    await sock.sendMessage(jid, { image: await nexray.makeIqc(need(p.text, "teksnya masih kosong")) });
  },
  async tanyaustad({ sock, jid, p }) {
    await sock.sendMessage(jid, { image: await nexray.makeTanyaUstadz(need(p.text, "pertanyaannya masih kosong")) });
  },
  async qr({ sock, jid, p }) {
    const nominal = nexray.parseNominal(need(p.text, "nominalnya masih kosong"));
    if (!nominal) throw new Error('nominal tidak valid. Contoh: 5000, 5k, 10rb, 1,5jt');
    const file = qris.find();
    const url = config.qris?.url || "";
    if (!file && !url) throw new Error("QRIS belum diatur. Kirim gambar QRIS ke bot dengan caption .setqris");
    const r = await nexray.makeQris(nominal, { file, url });
    const caption = ["`QRIS`", "", `> *${r.merchant_name || "-"}*`, ...(r.merchant_city ? [`> ${r.merchant_city}`] : []), "", `- Nominal: Rp${Number(r.nominal ?? nominal).toLocaleString("id-ID")}`].join("\n");
    await sock.sendMessage(jid, { image: r.image, caption });
  },
  async play({ sock, jid, p, notes }) { await playTo(sock, jid, need(p.text, "judul lagunya masih kosong"), false, notes); },
  async ytplay({ sock, jid, p, notes }) { await playTo(sock, jid, need(p.text, "judul videonya masih kosong"), true, notes); },

  async download({ sock, jid, p }) {
    const link = need(p.text, "link masih kosong");
    if (!/^https?:\/\//i.test(link)) throw new Error("link harus diawali http:// atau https://");
    const { media, kind, buffers } = await downloadMedia(link, { audioOnly: !!p.audioOnly });
    const caption = buildCaption(media);
    if (p.audioOnly || kind === "audio") await sock.sendMessage(jid, { audio: buffers[0], mimetype: "audio/mpeg" });
    else if (kind === "video") await sock.sendMessage(jid, { video: buffers[0], caption, mimetype: "video/mp4" });
    else for (let i = 0; i < buffers.length; i++) await sock.sendMessage(jid, { image: buffers[i], caption: i === 0 ? caption : "" });
  },
};

const ACTION_LABEL = {
  text: "Teks", media: "File", tool: "Alat media", stcaudio: "Stiker bersuara", brat: ".brat", bratvid: ".bratvid", bratnime: ".bratnime",
  iqc: ".iqc", tanyaustad: ".tanyaustad", qr: ".qr", play: ".play", ytplay: ".ytplay", download: ".download",
};

// ---------- kirim (langsung / terjadwal) ----------
const memJobs = []; // jadwal non-teks (hanya di RAM, hilang kalau bot restart)
let jobSeq = 0;

async function execute({ target, action, params, bot }) {
  const fn = ACTIONS[action];
  if (!fn) throw new Error(`aksi "${action}" tidak dikenal`);
  const { sock } = pickBot(bot);
  const notes = [];
  const sec = timeoutSecFor(action);
  await withTimeout(
    fn({ sock, jid: target.jid, p: params || {}, notes }),
    sec * 1000,
    `WhatsApp bot +${bot || mainId} tidak merespons dalam ${sec} detik (koneksi lemot/macet). Pesan mungkin masih terkirim, cek di WhatsApp. Kalau terus begini, restart bot atau cek internet.`,
  );
  return notes;
}

const preview = (action, p) => {
  const t = p.text || p.caption || p.args || p.query || "";
  return String(action === "tool" ? `.${p.tool} ${p.args || ""}` : t).trim().slice(0, 80);
};

async function send({ target: rawTarget, action, params = {}, when, force, bot }) {
  const t0 = Date.now();
  const b = pickBot(bot); // bot pengirim (kosong = bot utama)
  const target = await resolveTarget(rawTarget, { force, bot: b.id });
  if (!ACTIONS[action]) throw new Error(`aksi "${action}" tidak dikenal`);
  const tResolve = Date.now() - t0;
  const info = preview(action, params);

  if (when && String(when).trim()) {
    const w = kit.parseWhen(String(when).trim());
    if (!w || w.error || !w.at || (w.rest || "").trim()) {
      throw new Error(`waktu "${when}" tidak dikenali. Contoh: 30m, 2 jam, 22:00, besok 07.00`);
    }
    const delay = w.at - Date.now();
    if (delay < 5000) throw new Error("waktunya terlalu dekat (minimal 5 detik)");
    if (delay > 365 * 86400e3) throw new Error("maksimal 1 tahun ke depan");
    if (action === "text") {
      kit.scheduleSend({ at: w.at, target: target.jid, text: need(params.text, "pesan masih kosong"), by: "web", bot: b.id, label: target.label });
      logSend({ bot: b.id, target: target.label, action, ok: true, info: `dijadwalkan ${kit.fmtTime(w.at)}: ${info}` });
      return { notes: [`dijadwalkan: ${kit.fmtTime(w.at)} (dalam ${kit.fmtDuration(delay / 1000)}). Tersimpan permanen.`], scheduled: true };
    }
    if (delay > 24 * 3600e3) throw new Error("untuk file/fitur, jadwal maksimal 24 jam (pesan teks bisa sampai 1 tahun)");
    if (memJobs.length >= 30) throw new Error("antrian jadwal penuh (maks 30)");
    // pastikan lampiran masih ada sampai waktunya: unggahan ikut disimpan lebih lama
    for (const id of [params.fileId, params.audioId].filter(Boolean)) {
      const u = uploads.get(id);
      if (u) u.at = Math.max(u.at, w.at - UPLOAD_TTL + 5 * 60 * 1000);
    }
    const job = { id: ++jobSeq, at: w.at, target, action, params, info, bot: b.id, timer: null };
    job.timer = setTimeout(async () => {
      const i = memJobs.indexOf(job);
      if (i >= 0) memJobs.splice(i, 1);
      try {
        await execute(job);
        logSend({ bot: b.id, target: target.label, action, ok: true, info: `(terjadwal) ${info}` });
      } catch (e) {
        logSend({ bot: b.id, target: target.label, action, ok: false, info: `(terjadwal) ${info} — ${e.message}` });
      }
    }, delay);
    job.timer.unref?.();
    memJobs.push(job);
    return { notes: [`dijadwalkan: ${kit.fmtTime(w.at)} (dalam ${kit.fmtDuration(delay / 1000)}). Jadwal file/fitur hilang kalau bot di-restart.`], scheduled: true };
  }

  try {
    const notes = await execute({ target, action, params, bot: b.id });
    const total = (Date.now() - t0) / 1000;
    if (total > 8) console.log(`[chatcontrol] lambat ${total.toFixed(1)} dtk (cek tujuan ${(tResolve / 1000).toFixed(1)} dtk, kirim ${((Date.now() - t0 - tResolve) / 1000).toFixed(1)} dtk) | bot +${b.id} | ${action}`);
    logSend({ bot: b.id, target: target.label, action, ok: true, info: `${info} (${total.toFixed(1)} dtk)` });
    record({ jid: target.jid, isGroup: target.jid.endsWith("@g.us"), name: "", who: "bot", bot: b.id, text: `[${ACTION_LABEL[action] || action}] ${info}`, type: action, fromMe: true });
    return { notes, took: Math.round(total * 10) / 10 };
  } catch (e) {
    logSend({ bot: b.id, target: target.label, action, ok: false, info: `${info} — ${e.message} (${((Date.now() - t0) / 1000).toFixed(1)} dtk)` });
    throw e;
  }
}

// ---------- grup ----------
const groupCache = new Map(); // nomor bot -> { t, list }
async function groups(bot) {
  const b = pickBot(bot);
  const c = groupCache.get(b.id);
  if (c && Date.now() - c.t < 60_000 && c.list.length) return c.list;
  const all = await b.sock.groupFetchAllParticipating();
  const list = Object.values(all || {}).map((g) => ({ id: g.id, name: g.subject || g.id, size: g.participants?.length || 0 })).sort((x, y) => x.name.localeCompare(y.name));
  groupCache.set(b.id, { t: Date.now(), list });
  for (const g of list) setChatName(g.id, g.name);
  return list;
}

// ---------- HTTP ----------
const sendJson = (res, code, body, type = "application/json") => {
  res.writeHead(code, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error(`file kegedean (maksimal ${Math.round(limit / 1048576)} MB)`)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const sameOrigin = (req) => {
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
};
const hostOk = (req) => {
  const h = String(req.headers.host || "").replace(/:\d+$/, "").toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]" || (HOST !== "127.0.0.1" && HOST !== "localhost");
};
const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const cookieOf = (req, name) => {
  const m = String(req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : "";
};
const authed = (req) => {
  if (!TOKEN) return true;
  const bearer = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ""))?.[1] || req.headers["x-token"] || "";
  return safeEq(cookieOf(req, "yann_chat"), TOKEN) || (bearer && safeEq(bearer, TOKEN));
};

function state() {
  const tools = mediaTools.toolList().map((t) => ({ name: t.name, needs: t.needs, title: t.title, example: t.example, extra: t.extra }));
  const chats = [...inbox.values()].sort((a, b) => b.last - a.last).slice(0, 60).map((c) => ({
    jid: c.jid, bot: c.bot || "", name: c.name || (c.isGroup ? "" : userPart(c.jid)), isGroup: c.isGroup, last: c.last, preview: c.msgs.at(-1)?.text || "", unread: 0,
  }));
  const scheduled = [
    ...botList().flatMap((bt) => kit.listScheduledSends(bt.id).map((s, i) => ({ kind: "kit", bot: bt.id, ref: i + 1, at: s.at, when: kit.fmtTime(s.at), target: s.label || s.target, text: String(s.text).slice(0, 80) }))),
    ...memJobs.map((j) => ({ kind: "mem", bot: j.bot, ref: j.id, at: j.at, when: kit.fmtTime(j.at), target: j.target.label, text: `[${ACTION_LABEL[j.action] || j.action}] ${j.info}` })),
  ].sort((a, b) => a.at - b.at);
  return {
    online: online(), bot: botId(), bots: botList().map((x) => ({ id: x.id, main: x.main, online: x.online })), tokenRequired: !!TOKEN, tools, chats, scheduled,
    history: history.slice(0, 40).map((h) => ({ ...h, when: kit.fmtTime(h.t) })),
    maxUploadMB: cfg().maxUploadMB,
  };
}

// opts (dipakai saat disematkan di dashboard): { path: path di dalam Kontrol Chat, base: "/chat", trusted: sudah lolos login dashboard }
async function handle(req, res, opts = {}) {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const p = opts.path ?? url.pathname;
  const base = opts.base || "";
  if (!hostOk(req)) return sendJson(res, 403, "Forbidden", "text/plain");

  const qt = url.searchParams.get("token");
  if (!opts.trusted && TOKEN && qt && safeEq(qt, TOKEN)) {
    res.writeHead(302, { "Set-Cookie": `yann_chat=${encodeURIComponent(TOKEN)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`, Location: base + "/" });
    return res.end();
  }
  if (!opts.trusted && !authed(req)) {
    return sendJson(res, 401, "<meta name=viewport content='width=device-width,initial-scale=1'><body style='font-family:sans-serif;padding:2em;background:#0b1020;color:#eef'><h3>Kontrol Chat terkunci</h3><p>Buka link yang dicetak di Termux saat bot start:<br><code>http://127.0.0.1:" + PORT + "/?token=TOKEN</code></p><p>Token juga ada di file <code>data/chatcontrol-token.txt</code>.</p>", "text/html");
  }

  if (req.method === "GET") {
    if (p === "/" || p === "/index.html") return sendJson(res, 200, PAGE.replaceAll("__BASE__", base), "text/html");
    if (p === "/api/state") return sendJson(res, 200, state());
    if (p === "/api/groups") {
      try { return sendJson(res, 200, { ok: true, groups: await groups(url.searchParams.get("bot")) }); } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
    }
    if (p === "/api/chat") {
      const c = inbox.get(url.searchParams.get("jid") || "");
      return sendJson(res, 200, { ok: true, msgs: c ? c.msgs.slice(-60) : [] });
    }
    if (p === "/api/check") {
      try { const t = await resolveTarget(url.searchParams.get("target"), { force: true, bot: url.searchParams.get("bot") }); return sendJson(res, 200, { ok: true, label: t.label, jid: t.jid }); }
      catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
    }
    return sendJson(res, 404, "Not found", "text/plain");
  }

  if (req.method === "POST") {
    if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: "origin ditolak" });

    if (p === "/api/upload") {
      try {
        const limit = cfg().maxUploadMB * 1048576;
        const buf = await readBody(req, limit);
        if (!buf.length) throw new Error("file kosong");
        if (uploadBytes() + buf.length > MAX_STORE) throw new Error("penyimpanan unggahan sementara penuh, tunggu beberapa menit atau kirim dulu yang ada");
        const name = String(url.searchParams.get("name") || "file").slice(0, 120);
        const id = crypto.randomBytes(8).toString("hex");
        uploads.set(id, { buf, name, ext: extOf(name), mime: String(url.searchParams.get("type") || ""), at: Date.now() });
        return sendJson(res, 200, { ok: true, id, name, size: buf.length, kind: kindOfFile(uploads.get(id)) });
      } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
    }

    let body = {};
    try { body = JSON.parse((await readBody(req, 300_000)).toString("utf8") || "{}"); } catch { return sendJson(res, 400, { ok: false, error: "data tidak valid" }); }

    if (p === "/api/send") {
      try {
        const r = await send(body);
        return sendJson(res, 200, { ok: true, ...r });
      } catch (e) {
        console.error("[chatcontrol]", e.message);
        return sendJson(res, 200, { ok: false, error: e.message });
      }
    }
    if (p === "/api/cancel") {
      const ref = Number(body.ref);
      if (body.kind === "kit") return sendJson(res, 200, { ok: kit.cancelScheduledSend(ref, String(body.bot || botId())) });
      const i = memJobs.findIndex((j) => j.id === ref);
      if (i >= 0) { clearTimeout(memJobs[i].timer); memJobs.splice(i, 1); return sendJson(res, 200, { ok: true }); }
      return sendJson(res, 200, { ok: false });
    }
    if (p === "/api/discard") { uploads.delete(String(body.id || "")); return sendJson(res, 200, { ok: true }); }
  }
  sendJson(res, 404, "Not found", "text/plain");
}

// ---------- halaman ----------
const PAGE = `<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
<meta name="theme-color" content="#fbfdfb"/><title>Kontrol Chat</title>
<style>
:root{--bg:#e6ede8;--card:#fbfdfb;--soft:#f0f6f2;--bar:#dbe6df;--line:#b7c7bd;--line2:#8fa89a;--text:#10281a;--muted:#4b6555;--faint:#7b9185;--acc:#0b7a3a;--acc2:#dff1e5;--ok:#0b8a3e;--bad:#c62828;--warn:#b45309;--cy:#0369a1;
  --font:ui-monospace,SFMono-Regular,"JetBrains Mono","Fira Code",Menlo,Consolas,"Liberation Mono",monospace}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;background:var(--bg);color:var(--text);font:13.5px/1.55 var(--font);padding:0 0 60px}
a{color:var(--cy)}
.hd{position:sticky;top:0;z-index:5;background:var(--card);border-bottom:1px solid var(--line);padding:10px max(14px,env(safe-area-inset-right)) 10px max(14px,env(safe-area-inset-left))}
.hd-in{max-width:1180px;margin:0 auto;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
h1{font-size:16px;margin:0;display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-weight:700}
h1::before{content:"$";color:var(--acc)}
.pill{font-size:12px;padding:3px 10px;border-radius:99px;background:#fff;border:1px solid var(--line2);color:var(--muted);font-weight:400}
.pill:empty{display:none}
.pill.on{color:var(--ok);border-color:var(--ok)}.pill.off{color:var(--bad);border-color:var(--bad)}
.wrap{max-width:1180px;margin:0 auto;padding:16px max(14px,env(safe-area-inset-right)) 0 max(14px,env(safe-area-inset-left))}
.layout{display:grid;grid-template-columns:330px minmax(0,1fr);gap:16px;align-items:start}
aside{position:sticky;top:64px}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:0 14px 14px;margin-bottom:14px;overflow:hidden}
.card h2{display:flex;align-items:center;margin:0 -14px 12px;padding:9px 14px;background:var(--bar);border-bottom:1px solid var(--line);font-size:12px;font-weight:700;color:var(--muted)}
.card h2::before{content:"";width:10px;height:10px;border-radius:50%;background:#ff5f57;box-shadow:16px 0 #febc2e,32px 0 #28c840;margin-right:48px;flex:none}
label{display:block;font-size:12px;color:var(--muted);margin:10px 0 4px}
input,select,textarea,button{font:inherit;color:var(--text)}
input[type=text],input[type=search],select,textarea{width:100%;background:#fff;border:1px solid var(--line2);border-radius:6px;padding:9px 11px;outline:none}
input:focus,select:focus,textarea:focus{border-color:var(--acc)}
textarea{min-height:120px;resize:vertical}
input[type=file]{width:100%;background:#fff;border:1px dashed var(--line2);border-radius:6px;padding:9px;color:var(--muted)}
.row{display:flex;gap:8px;flex-wrap:wrap}.row>*{flex:1;min-width:140px}
button{background:#fff;border:1px solid var(--acc);color:var(--acc);border-radius:6px;padding:9px 14px;cursor:pointer;font-weight:700}
button:hover{background:var(--acc2)}
button.pri{background:var(--acc);color:#fff}button.pri:hover{background:#0a6a33}
button:disabled{opacity:.5;cursor:default}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--cy);outline-offset:2px}
.tabs{display:flex;gap:2px;overflow-x:auto;margin-bottom:14px;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:0 6px;scrollbar-width:none}
.tabs button{white-space:nowrap;padding:11px 12px;font-size:13px;border:0;border-bottom:3px solid transparent;border-radius:0;background:transparent;color:var(--muted)}
.tabs button:hover{background:transparent;color:var(--text)}
.tabs button.act{color:var(--acc);border-bottom-color:var(--acc)}
.chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.chip{font-size:12.5px;padding:4px 9px;border-radius:99px;background:#fff;border:1px solid var(--line2);cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chip:hover{border-color:var(--acc);background:var(--acc2)}
.hint{font-size:12px;color:var(--muted);margin-top:6px}
.res{margin-top:10px;padding:9px 11px;border-radius:6px;font-size:13px;display:none;white-space:pre-wrap;border:1px solid}
.res.ok{display:block;color:var(--ok);border-color:var(--ok);background:#e3f5e9}.res.bad{display:block;color:var(--bad);border-color:var(--bad);background:#fde8e8}
.item{padding:9px 0;border-bottom:1px solid var(--line);display:flex;gap:10px;align-items:flex-start;justify-content:space-between}
.item:last-child{border:0}.item b{font-weight:700}.item small{color:var(--muted);display:block;word-break:break-word}
.bub{max-width:85%;padding:7px 10px;border-radius:6px;margin:4px 0;background:var(--soft);border:1px solid var(--line);word-break:break-word;white-space:pre-wrap}
.bub.me{margin-left:auto;border-color:var(--acc);background:var(--acc2)}.bub small{display:block;color:var(--muted);font-size:11px}
.thread{max-height:340px;overflow:auto;padding:4px 2px;scrollbar-width:thin;scrollbar-color:var(--line2) transparent}
.pane{display:none}.pane.act{display:block}
.chatrow{cursor:pointer}.chatrow:hover{background:var(--soft)}
code{background:#e3eee7;border:1px solid var(--line);padding:1px 5px;border-radius:3px;color:var(--cy)}
@media(max-width:860px){.layout{grid-template-columns:minmax(0,1fr)}aside{position:static}}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style></head><body>
<header class="hd"><div class="hd-in">
<h1>Kontrol Chat <span id="st" class="pill">memuat…</span><span id="bot" class="pill"></span><a id="dl" class="pill" href="/#kontrol" style="display:none;text-decoration:none">← Dashboard</a></h1>
</div></header>

<div class="wrap"><div class="layout">

<aside>
<div class="card"><h2>kirim dari bot</h2>
  <select id="botSel"><option value="">memuat…</option></select>
  <div id="binfo" class="hint">Bot utama dan jadibot bisa dipilih. Pesan keluar lewat nomor yang dipilih.</div>
</div>
<div class="card"><h2>tujuan</h2>
  <input id="target" type="text" placeholder="Nomor (08xx / 628xx / +62xx) atau id grup" autocomplete="off"/>
  <div class="row" style="margin-top:8px">
    <select id="grp"><option value="">— pilih grup —</option></select>
    <button id="btnGrp">Muat grup</button>
  </div>
  <div id="recent" class="chips"></div>
  <div id="tinfo" class="hint"></div>
  <label>Kirim nanti (opsional)</label>
  <input id="when" type="text" placeholder="kosong = langsung. Contoh: 30m · 2 jam · 22:00 · besok 07.00"/>
</div>
</aside>

<section>
<div class="tabs" id="tabs">
  <button data-p="p-text" class="act">Pesan</button><button data-p="p-media">File</button><button data-p="p-tool">Stiker &amp; Alat</button>
  <button data-p="p-gen">Generator</button><button data-p="p-stc">Stiker Bersuara</button><button data-p="p-inbox">Kotak Masuk</button><button data-p="p-queue">Antrian &amp; Riwayat</button>
</div>

<div class="card pane act" id="p-text"><h2>kirim pesan teks</h2>
  <textarea id="text" placeholder="Tulis pesan…"></textarea>
  <div class="row" style="margin-top:10px"><button class="pri" id="sendText">Kirim</button></div><div class="res" id="r-text"></div></div>

<div class="card pane" id="p-media"><h2>kirim file</h2>
  <input type="file" id="f-media"/>
  <label>Keterangan (caption)</label><input id="cap" type="text" placeholder="opsional"/>
  <div class="row"><div><label>Dikirim sebagai</label><select id="as"><option value="auto">Otomatis (gambar/video/audio)</option><option value="document">Dokumen (kualitas asli)</option><option value="voice">Voice note</option></select></div>
  <div><label>&nbsp;</label><label style="margin:0;display:flex;gap:8px;align-items:center;color:var(--text)"><input type="checkbox" id="vo"/> Sekali lihat (gambar/video)</label></div></div>
  <div class="row" style="margin-top:10px"><button class="pri" id="sendMedia">Kirim file</button></div><div class="res" id="r-media"></div></div>

<div class="card pane" id="p-tool"><h2>stiker &amp; alat media</h2>
  <input type="file" id="f-tool"/>
  <label>Alat</label><select id="tool"></select>
  <label>Argumen</label><input id="targs" type="text" placeholder="sesuai alat"/>
  <div class="hint" id="thint"></div>
  <div class="row" style="margin-top:10px"><button class="pri" id="sendTool">Proses &amp; kirim</button></div><div class="res" id="r-tool"></div></div>

<div class="card pane" id="p-gen"><h2>generator fitur bot</h2>
  <label>Fitur</label><select id="gen">
    <option value="brat">.brat — stiker teks brat</option><option value="bratvid">.bratvid — stiker brat bergerak</option>
    <option value="bratnime">.bratnime — stiker brat anime</option><option value="iqc">.iqc — gambar chat iPhone</option>
    <option value="tanyaustad">.tanyaustad — gambar tanya ustad</option><option value="qr">.qr — QRIS nominal</option>
    <option value="play">.play — lagu Spotify</option><option value="ytplay">.ytplay — audio YouTube</option><option value="download">.download — unduh dari link</option></select>
  <label id="genlbl">Teks</label><input id="gtext" type="text"/>
  <label id="gaud" style="display:none;color:var(--text)"><input type="checkbox" id="gaudio"/> Audio saja</label>
  <div class="row" style="margin-top:10px"><button class="pri" id="sendGen">Buat &amp; kirim</button></div><div class="res" id="r-gen"></div></div>

<div class="card pane" id="p-stc"><h2>stiker bersuara (.stcaudio)</h2>
  <label>Gambar atau video</label><input type="file" id="f-stcv" accept="image/*,video/*"/>
  <label>Audio (kosong = pakai suara asli video)</label><input type="file" id="f-stca" accept="audio/*,video/*"/>
  <div class="row"><div><label>Nama pack</label><input id="spack" type="text" placeholder="Yann"/></div><div><label>Author</label><input id="sauth" type="text" placeholder=". Yann"/></div></div>
  <div class="hint">Video besar dikompres otomatis dulu sampai muat jadi stiker. Prosesnya bisa memakan waktu.</div>
  <div class="row" style="margin-top:10px"><button class="pri" id="sendStc">Buat &amp; kirim</button></div><div class="res" id="r-stc"></div></div>

<div class="card pane" id="p-inbox"><h2>kotak masuk (sejak bot nyala)</h2>
  <div id="chats"></div>
  <div id="threadBox" style="display:none"><div class="item" style="border:0"><b id="thTitle"></b><button id="thClose">Tutup</button></div>
  <div class="thread" id="thread"></div>
  <div class="row" style="margin-top:8px"><input id="quick" type="text" placeholder="Balas cepat…"/><button class="pri" id="sendQuick" style="flex:0 0 auto">Kirim</button></div><div class="res" id="r-quick"></div></div></div>

<div class="card pane" id="p-queue"><h2>antrian terjadwal</h2><div id="sched"></div><h2 style="margin-top:16px">riwayat kiriman</h2><div id="hist"></div></div>
</section>

</div></div>
<script>
const B="__BASE__";const $=id=>document.getElementById(id);if(B&&window.self===window.top)$("dl").style.display="";let S={tools:[],chats:[],scheduled:[],history:[]};let curThread="";
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const fmt=t=>{const d=new Date(t);return d.toLocaleTimeString("id-ID",{hour:"2-digit",minute:"2-digit"})};
async function api(path,body){const r=await fetch(B+path,body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{});return r.json()}
function show(id,ok,t){const e=$(id);e.className="res "+(ok?"ok":"bad");e.textContent=t}
async function upload(inputId){const f=$(inputId).files[0];if(!f)return null;
  const r=await fetch(B+"/api/upload?name="+encodeURIComponent(f.name)+"&type="+encodeURIComponent(f.type||""),{method:"POST",body:f});const j=await r.json();
  if(!j.ok)throw new Error(j.error);return j.id}
async function go(btn,resId,action,params,files){
  const target=$("target").value.trim();if(!target)return show(resId,false,"Isi tujuan dulu");
  const old=btn.textContent;btn.disabled=true;btn.textContent="Memproses…";const t0=Date.now();const tick=setInterval(()=>{btn.textContent="Memproses… "+Math.round((Date.now()-t0)/1000)+" dtk"},1000);
  try{
    for(const [k,id] of Object.entries(files||{})){const up=await upload(id);if(up)params[k]=up;else if(k==="fileId")throw new Error("Pilih file dulu")}
    const j=await api("/api/send",{target,action,params,when:$("when").value.trim(),bot:$("botSel").value});
    if(!j.ok)show(resId,false,"Gagal: "+j.error);
    else{show(resId,true,(j.scheduled?"":"Terkirim ✅"+(j.took?" ("+j.took+" dtk)":""))+((j.notes||[]).length?(j.scheduled?"":"\\n")+j.notes.join("\\n"):""));refresh()}
  }catch(e){show(resId,false,"Gagal: "+e.message)}
  clearInterval(tick);btn.disabled=false;btn.textContent=old}
function setTarget(v,label){$("target").value=v;$("tinfo").textContent=label?("Tujuan: "+label):"";}
$("target").addEventListener("change",async()=>{const v=$("target").value.trim();if(!v){$("tinfo").textContent="";return}
  const j=await api("/api/check?target="+encodeURIComponent(v)+"&bot="+encodeURIComponent($("botSel").value));$("tinfo").textContent=j.ok?("✓ "+j.label):("⚠ "+j.error)});
$("btnGrp").onclick=async()=>{$("btnGrp").textContent="Memuat…";const j=await api("/api/groups?bot="+encodeURIComponent($("botSel").value));$("btnGrp").textContent="Muat grup";
  if(!j.ok)return alert(j.error);$("grp").innerHTML='<option value="">— pilih grup —</option>'+j.groups.map(g=>'<option value="'+esc(g.id)+'">'+esc(g.name)+' ('+g.size+')</option>').join("")};
$("grp").onchange=()=>{if($("grp").value)setTarget($("grp").value,$("grp").selectedOptions[0].textContent)};
document.querySelectorAll("#tabs button").forEach(b=>b.onclick=()=>{document.querySelectorAll("#tabs button").forEach(x=>x.classList.remove("act"));b.classList.add("act");
  document.querySelectorAll(".pane").forEach(x=>x.classList.remove("act"));$(b.dataset.p).classList.add("act");if(b.dataset.p==="p-inbox")refresh()});
$("sendText").onclick=e=>go(e.target,"r-text","text",{text:$("text").value});
$("sendMedia").onclick=e=>go(e.target,"r-media","media",{caption:$("cap").value,as:$("as").value,viewOnce:$("vo").checked},{fileId:"f-media"});
$("sendTool").onclick=e=>go(e.target,"r-tool","tool",{tool:$("tool").value,args:$("targs").value},{fileId:"f-tool"});
$("sendStc").onclick=e=>go(e.target,"r-stc","stcaudio",{pack:$("spack").value,author:$("sauth").value},{fileId:"f-stcv",audioId:"f-stca"});
const GL={brat:"Teks",bratvid:"Teks",bratnime:"Teks",iqc:"Teks chat",tanyaustad:"Pertanyaan",qr:"Nominal (5000 / 5k / 10rb / 1,5jt)",play:"Judul lagu",ytplay:"Judul video",download:"Link (TikTok, IG, dll)"};
$("gen").onchange=()=>{$("genlbl").textContent=GL[$("gen").value];$("gaud").style.display=$("gen").value==="download"?"block":"none"};$("gen").onchange();
$("sendGen").onclick=e=>go(e.target,"r-gen",$("gen").value,{text:$("gtext").value,audioOnly:$("gaudio").checked});
function toolHint(){const t=S.tools.find(x=>x.name===$("tool").value);if(!t)return;$("thint").innerHTML="Butuh: "+t.needs.map(n=>({image:"gambar",video:"video",audio:"audio",sticker:"stiker"}[n]||n)).join(" / ")+"<br>Contoh: <code>"+esc(t.example)+"</code>"+(t.extra.length?"<br>"+t.extra.map(esc).join("<br>"):"")}
$("tool").onchange=toolHint;
$("sendQuick").onclick=async e=>{const t=curThread;if(!t)return;const j=await api("/api/send",{target:t,action:"text",params:{text:$("quick").value},bot:$("botSel").value});
  if(j.ok){$("quick").value="";show("r-quick",true,"Terkirim ✅");loadThread()}else show("r-quick",false,"Gagal: "+j.error)};
$("thClose").onclick=()=>{curThread="";$("threadBox").style.display="none"};
async function loadThread(){if(!curThread)return;const j=await api("/api/chat?jid="+encodeURIComponent(curThread));
  $("thread").innerHTML=j.msgs.map(m=>'<div class="bub'+(m.fromMe?" me":"")+'"><small>'+esc(m.fromMe?"bot":(m.name||m.who))+" · "+fmt(m.t)+"</small>"+esc(m.type!=="teks"&&!m.text?"["+m.type+"]":(m.type!=="teks"&&m.text&&!m.fromMe?"["+m.type+"] ":"")+m.text)+"</div>").join("");
  $("thread").scrollTop=1e9}
function setBot(id){$("botSel").value=id;try{localStorage.setItem("yann_bot",id)}catch{}}
function renderBots(){const bots=S.bots||[];const sel=$("botSel");const sig=bots.map(b=>b.id+(b.online?1:0)).join(",");
  if(sel.dataset.sig!==sig){let keep=sel.value;if(!keep){try{keep=localStorage.getItem("yann_bot")||""}catch{}}
    sel.innerHTML=bots.map(b=>'<option value="'+esc(b.id)+'">+'+esc(b.id)+(b.main?" (bot utama)":" (jadibot)")+(b.online?"":" · offline")+"</option>").join("")||'<option value="">tidak ada bot</option>';
    sel.dataset.sig=sig;if(bots.some(b=>b.id===keep))sel.value=keep;else if(bots.length)sel.value=(bots.find(b=>b.main)||bots[0]).id}
  const cur=bots.find(b=>b.id===sel.value);$("binfo").textContent=cur?(cur.online?"Pesan keluar lewat +"+cur.id+(cur.main?" (bot utama)":" (jadibot)")+". Total bot aktif: "+bots.length:"⚠ +"+cur.id+" sedang offline"):"Belum ada bot tersambung."}
$("botSel").onchange=()=>{setBot($("botSel").value);$("grp").innerHTML='<option value="">— pilih grup —</option>';$("tinfo").textContent="Bot diganti. Klik Muat grup lagi untuk melihat grup milik bot ini."};
function render(){renderBots();
  $("st").textContent=S.online?"online":"offline";$("st").className="pill "+(S.online?"on":"off");$("bot").textContent=S.bot?("bot +"+S.bot):"";
  const sel=$("tool").value;if(!$("tool").options.length||$("tool").dataset.n!=String(S.tools.length)){$("tool").innerHTML=S.tools.map(t=>'<option value="'+esc(t.name)+'">.'+esc(t.name)+"</option>").join("");$("tool").dataset.n=S.tools.length;if(sel)$("tool").value=sel;toolHint()}
  $("recent").innerHTML=S.chats.slice(0,8).map(c=>'<span class="chip" data-j="'+esc(c.jid)+'">'+(c.isGroup?"👥 ":"")+esc(c.name||c.jid.split("@")[0])+"</span>").join("");
  document.querySelectorAll("#recent .chip").forEach(c=>c.onclick=()=>setTarget(c.dataset.j,c.textContent));
  $("chats").innerHTML=S.chats.length?S.chats.map(c=>'<div class="item chatrow" data-j="'+esc(c.jid)+'" data-n="'+esc(c.name||c.jid.split("@")[0])+'"><div><b>'+(c.isGroup?"👥 ":"")+esc(c.name||c.jid.split("@")[0])+"</b><small>"+esc(c.preview.slice(0,80))+"</small></div><small>"+fmt(c.last)+"</small></div>").join(""):'<div class="hint">Belum ada chat masuk sejak bot nyala.</div>';
  document.querySelectorAll(".chatrow").forEach(r=>r.onclick=()=>{curThread=r.dataset.j;setTarget(r.dataset.j,r.dataset.n);{const c=S.chats.find(x=>x.jid===r.dataset.j);if(c&&c.bot&&(S.bots||[]).some(x=>x.id===c.bot))setBot(c.bot)}$("thTitle").textContent=r.dataset.n;$("threadBox").style.display="block";loadThread()});
  $("sched").innerHTML=S.scheduled.length?S.scheduled.map(s=>'<div class="item"><div><b>'+esc(s.target)+"</b><small>"+esc(s.when)+(s.bot?" · dari +"+esc(s.bot):"")+" · "+esc(s.text)+'</small></div><button data-k="'+s.kind+'" data-r="'+s.ref+'" data-b="'+esc(s.bot||"")+'">Batal</button></div>').join(""):'<div class="hint">Tidak ada antrian.</div>';
  document.querySelectorAll("#sched button").forEach(b=>b.onclick=async()=>{await api("/api/cancel",{kind:b.dataset.k,ref:Number(b.dataset.r),bot:b.dataset.b});refresh()});
  $("hist").innerHTML=S.history.length?S.history.map(h=>'<div class="item"><div><b>'+(h.ok?"✅ ":"⛔ ")+esc(h.target)+" · "+esc(h.action)+(h.bot?" · dari +"+esc(h.bot):"")+"</b><small>"+esc(h.info)+"</small></div><small>"+esc(h.when)+"</small></div>").join(""):'<div class="hint">Belum ada.</div>'}
async function refresh(){try{S=await api("/api/state");render();loadThread()}catch{$("st").textContent="terputus";$("st").className="pill off"}}
refresh();setInterval(()=>{if(!document.hidden)refresh()},5000);
</script>
</body></html>`;

// Dipanggil dashboard untuk rute /chat/* (satu situs, satu login). subpath = path setelah "/chat"
export const handleExternal = (req, res, subpath, { base = "/chat", trusted = false } = {}) =>
  handle(req, res, { path: subpath || "/", base, trusted }).catch((e) => {
    console.error("[chatcontrol]", e.message);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: "error" });
  });

// ---------- start / stop ----------
let server = null;
export function start() {
  if (server) return;
  server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error("[chatcontrol]", e.message);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: "error" });
    });
  });
  let tries = 0;
  server.on("error", (e) => {
    if (e.code === "EADDRINUSE" && tries++ < 8) return setTimeout(() => server?.listen(PORT, HOST), 1000);
    console.error("[chatcontrol] gagal start:", e.message);
  });
  server.listen(PORT, HOST, () => {
    console.log(`[chatcontrol] Kontrol Chat: http://${HOST}:${PORT}${TOKEN ? `/?token=${TOKEN}` : "  (TANPA TOKEN!)"}`);
    console.log("[chatcontrol] Atau lewat dashboard (satu situs): tab \"Chat\" di http://127.0.0.1:3080/#chat");
  });
}
export function stop() {
  if (server) {
    try { server.closeAllConnections?.(); } catch {}
    server.close();
    server = null;
  }
}
