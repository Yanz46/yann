// Fitur berbasis API: .play (Spotify) dan .ytplay (YouTube) dari Nexray, .brat, .bratvid (stiker bergerak), .bratnime, .iqc, .tanyaustad (Azbry), .tourl (Nexray)
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { spawn } from "child_process";
import fs from "fs/promises";
import os from "os";
import path from "path";
import config from "../config.js";
import { NARROW_STACK } from "./fonts.js";

const BASE = "https://api.nexray.eu.cc";
const AZBRY = "https://api.azbry.com";
const UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";
const MAX_BYTES = 64 * 1024 * 1024;

async function request(path, init = {}, timeout = 60000) {
  const res = await fetch(/^https?:\/\//i.test(path) ? path : BASE + path, {
    ...init,
    headers: { "User-Agent": UA, ...(init.headers || {}) },
    signal: AbortSignal.timeout(timeout),
  });
  const type = (res.headers.get("content-type") || "").toLowerCase();
  const buf = Buffer.from(await res.arrayBuffer());
  if (type.includes("json") || (buf[0] === 0x7b /* { */ && !type.startsWith("image/") && !type.startsWith("video/"))) {
    let json = null;
    try { json = JSON.parse(buf.toString("utf8")); } catch {}
    if (!res.ok || json?.status === false) {
      throw new Error(json?.error || json?.message || json?.result?.message || `HTTP ${res.status}`);
    }
    return { json, type };
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { buffer: buf, type };
}

async function download(url, headers = {}) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, ...headers },
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const len = Number(res.headers.get("content-length") || 0);
  if (len > MAX_BYTES) throw new Error("file terlalu besar (>64MB)");
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error("file terlalu besar (>64MB)");
  return { buffer: buf, type: (res.headers.get("content-type") || "").toLowerCase() };
}

// Server download lagu kadang membalas 403 (deteksi bot / hotlink). Jadi dicoba bertahap:
// 1) fetch biasa, 2) fetch + Referer/Origin situsnya, 3) curl (sidik TLS berbeda dari Node).
const originOf = (u) => { try { return new URL(u).origin; } catch { return ""; } };

function curlGet(url, referer) {
  return new Promise((resolve, reject) => {
    const args = ["-sSL", "--fail", "--max-time", "120", "-A", UA, "-H", "Accept: */*"];
    if (referer) args.push("-e", referer);
    args.push(url);
    const p = spawn("curl", args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let size = 0, err = "";
    p.stdout.on("data", (d) => {
      size += d.length;
      if (size > MAX_BYTES) { p.kill(); reject(new Error("file terlalu besar (>64MB)")); return; }
      chunks.push(d);
    });
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => reject(e.code === "ENOENT" ? new Error("curl tidak terpasang") : e));
    p.on("close", (code) => {
      if (code === 0) return resolve({ buffer: Buffer.concat(chunks), type: "" });
      const m = err.match(/error: (\d{3})/);
      reject(new Error(m ? `HTTP ${m[1]}` : `curl gagal (kode ${code})`));
    });
  });
}

async function downloadRobust(url) {
  const origin = originOf(url);
  const attempts = [
    ["fetch", () => download(url)],
    ["fetch+referer", () => download(url, origin ? { Referer: origin + "/", Origin: origin } : {})],
    ["curl", () => curlGet(url, origin ? origin + "/" : "")],
  ];
  const errs = [];
  for (const [name, run] of attempts) {
    try {
      return await run();
    } catch (e) {
      console.error(`[download] ${name} gagal: ${e.message}`);
      if (/terlalu besar/.test(e.message)) throw e;
      errs.push(e);
    }
  }
  // laporkan error yang paling informatif (HTTP xxx), bukan "curl tidak terpasang"
  throw errs.find((e) => /HTTP \d{3}/.test(e.message)) || errs[0];
}

// Cari URL media di dalam JSON (kalau API mengembalikan JSON, bukan file langsung)
function findUrl(node) {
  if (!node) return null;
  if (typeof node === "string") return /^https?:\/\//i.test(node) ? node : null;
  if (Array.isArray(node)) {
    for (const x of node) { const u = findUrl(x); if (u) return u; }
    return null;
  }
  if (typeof node === "object") {
    for (const k of ["url", "download_url", "result", "data", "video", "image"]) {
      const u = findUrl(node[k]);
      if (u) return u;
    }
    for (const v of Object.values(node)) { const u = findUrl(v); if (u) return u; }
  }
  return null;
}

// Ambil file dari endpoint maker (respons bisa file langsung atau JSON berisi URL)
async function fetchMaker(path) {
  const r = await request(path);
  if (r.buffer) return r;
  const url = findUrl(r.json?.result ?? r.json);
  if (!url) throw new Error("API tidak mengembalikan media");
  return download(url);
}

// ---------- .play (Spotify via Nexray search + aio) & .ytplay (YouTube, Nexray) ----------
// .play:
//  1) cari lagu lewat /search/spotify?q=... (hasil: title, artist, duration, thumbnail, album, release_date, url Spotify)
//  2) ambil hasil teratas (popularitas tertinggi), lalu unduh audio lewat /downloader/aio?url=<spotify track>
//  Kalau aio gagal, pemanggil bisa fallback ke fitur .download (downloadMedia).
const fmtDuration = (sec) => {
  const n = Math.round(Number(sec));
  return Number.isFinite(n) && n > 0 ? `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}` : undefined;
};
const SPOTIFY_LINK = /https?:\/\/open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/[A-Za-z0-9]+[^\s]*/i;

async function spotifyAio(trackUrl) {
  const { json } = await request(`/downloader/aio?url=${encodeURIComponent(trackUrl)}`, {}, 90000);
  const r = json?.result;
  if (!json?.status || !r) throw new Error("aio gagal mengunduh lagu");
  const medias = Array.isArray(r.medias) ? r.medias : [];
  const audio = medias.find((m) => m.type === "audio" && m.url) || medias.find((m) => m.url);
  const links = [audio?.url, r.audioPreview].filter(Boolean);
  if (!links.length) throw new Error("link audio tidak tersedia di API");
  return {
    title: r.title || "Unknown",
    artist: r.author || r.artist || "-",
    duration: r.duration || fmtDuration(r.duration_seconds || r.duration),
    thumbnail: r.thumbnail,
    url: r.url || trackUrl,
    album: r.album,
    links: [...new Set(links)],
  };
}

export async function spotifyPlay(query) {
  const link = query.match(SPOTIFY_LINK)?.[0];
  if (link) {
    // Langsung pakai link Spotify ke aio
    return spotifyAio(link);
  }

  // Cari dulu lewat search Spotify Nexray
  const { json } = await request(`/search/spotify?q=${encodeURIComponent(query)}`, {}, 60000);
  const list = Array.isArray(json?.result) ? json.result : [];
  if (!json?.status || !list.length) throw new Error("lagu tidak ditemukan");

  // Pilih yang popularitas tertinggi, fallback ke index 0
  const sorted = [...list].sort((a, b) => (Number(b.popularity) || 0) - (Number(a.popularity) || 0));
  const best = sorted[0];
  const trackUrl = best.url;
  if (!trackUrl) throw new Error("lagu tidak ditemukan (tidak ada link Spotify)");

  try {
    const song = await spotifyAio(trackUrl);
    // Lengkapi metadata dari hasil search jika aio kurang lengkap
    return {
      ...song,
      title: song.title || best.title,
      artist: song.artist || best.artist,
      album: song.album || best.album,
      duration: song.duration || best.duration,
      thumbnail: song.thumbnail || best.thumbnail,
      releaseAt: best.release_date,
      popularity: best.popularity,
      url: trackUrl,
    };
  } catch (e) {
    // Kalau unduh gagal, tetap kembalikan metadata agar bisa dikirim ke chat, links kosong
    // Pemanggil (handleNexray) akan coba fallback ke .download API
    return {
      title: best.title,
      artist: best.artist,
      album: best.album,
      duration: best.duration,
      thumbnail: best.thumbnail,
      releaseAt: best.release_date,
      popularity: best.popularity,
      url: trackUrl,
      links: [],
      _searchOnly: true,
      _aioError: e.message,
    };
  }
}

export async function ytPlay(query) {
  const { json } = await request(`/downloader/ytplay?q=${encodeURIComponent(query)}`, {}, 90000);
  const r = json?.result;
  if (!json?.status || !r?.download_url) throw new Error("video tidak ditemukan");
  const maxMin = config.nexray?.ytMaxMinutes ?? 30;
  if (maxMin && Number(r.seconds) > maxMin * 60) {
    throw new Error(`Durasi terlalu panjang (${r.duration}). Maksimal ${maxMin} menit.`);
  }
  return {
    title: r.title,
    artist: r.channel,
    duration: r.duration,
    views: r.views,
    uploadAt: r.upload_at,
    thumbnail: r.thumbnail,
    url: r.url,
    links: [r.download_url],
  };
}

// Format WhatsApp: `monospace` judul, > kutipan judul & artis/channel, - bullet detail
function mediaCaption(heading, r, details) {
  const L = ["`" + heading + "`", "", `> *${r.title || "-"}*`];
  if (r.artist) L.push(`> ${r.artist}`);
  const d = details.filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => `- ${k}: ${v}`);
  if (d.length) L.push("", ...d);
  return L.join("\n");
}

export const playCaption = (r) =>
  mediaCaption("SPOTIFY PLAY", r, [
    ["Album", r.album],
    ["Rilis", r.releaseAt],
    ["Durasi", r.duration],
    ["Popularitas", r.popularity],
    ["Link", r.url],
  ]);

export const ytCaption = (r) =>
  mediaCaption("YOUTUBE PLAY", r, [
    ["Durasi", r.duration],
    ["Ditonton", r.views],
    ["Upload", r.uploadAt],
    ["Link", r.url],
  ]);

// Unduh audio hasil .play. Link download_url bisa kedaluwarsa / membalas JSON atau HTML error,
// jadi isinya dicek dulu supaya tidak terkirim ke WhatsApp sebagai "audio rusak".
export async function fetchAudio(url) {
  const { buffer, type } = await downloadRobust(url);
  const looksText = /json|html|text\//.test(type) || buffer[0] === 0x7b /* { */ || buffer[0] === 0x3c /* < */;
  if (looksText) {
    let hint = "";
    try { const j = JSON.parse(buffer.toString("utf8")); hint = j?.message || j?.error || ""; } catch {}
    throw new Error("link download lagu tidak valid atau sudah kedaluwarsa" + (hint ? ` (${String(hint).slice(0, 80)})` : ""));
  }
  if (buffer.length < 4096) throw new Error("file audio kosong / rusak");
  const m4a = buffer.toString("ascii", 4, 8) === "ftyp"; // MP4/M4A; selain itu dianggap MP3
  return { buffer, mimetype: m4a ? "audio/mp4" : "audio/mpeg", ext: m4a ? "m4a" : "mp3" };
}
// Coba link download satu per satu (downloadLink -> rawLink) sampai ada yang berhasil
export async function fetchSong(r) {
  let lastErr = new Error("link download tidak ada");
  for (const link of r.links || []) {
    try { return await fetchAudio(link); } catch (e) { lastErr = e; console.error("[play] link gagal:", e.message); }
  }
  throw lastErr;
}

export const fetchThumb = (url) => download(url).then((x) => x.buffer).catch(() => null);

// ---------- .brat / .bratvid ----------
// WhatsApp mau stiker berformat WebP 512x512. Kalau API memberi PNG/JPG, dikonversi.
const isWebp = (b) => b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP";

async function toStickerWebp(buf) {
  if (isWebp(buf)) return buf;
  const img = await loadImage(buf);
  const canvas = createCanvas(512, 512);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 512, 512);
  ctx.drawImage(img, 0, 0, 512, 512);
  return canvas.encode("webp", 90);
}

export async function makeBrat(text) {
  const r = await fetchMaker(`/maker/brat?text=${encodeURIComponent(text)}`);
  return toStickerWebp(r.buffer);
}

// ---------- .bratnime (stiker) & .iqc (gambar) ----------
// Gambar dari API diubah ke WebP 512x512 utuh (tidak ditarik/dipotong, sisi kosong transparan). WebP dari API dipakai langsung.
async function toStickerWebpFit(buf) {
  if (isWebp(buf)) return buf;
  const img = await loadImage(buf);
  const canvas = createCanvas(512, 512);
  const ctx = canvas.getContext("2d");
  const k = Math.min(512 / img.width, 512 / img.height);
  const w = Math.round(img.width * k);
  const h = Math.round(img.height * k);
  ctx.drawImage(img, Math.round((512 - w) / 2), Math.round((512 - h) / 2), w, h);
  return canvas.encode("webp", 90);
}

export async function makeBratAnime(text) {
  const r = await fetchMaker(`/maker/bratanime?text=${encodeURIComponent(text)}`);
  return toStickerWebpFit(r.buffer);
}

// WhatsApp kurang cocok dengan WebP sebagai foto biasa, jadi WebP dari API diubah ke PNG
export async function makeIqc(text) {
  const r = await fetchMaker(`/maker/iqc?text=${encodeURIComponent(text)}`);
  if (!isWebp(r.buffer)) return r.buffer;
  const img = await loadImage(r.buffer);
  const canvas = createCanvas(img.width, img.height);
  canvas.getContext("2d").drawImage(img, 0, 0);
  return canvas.encode("png");
}

// ---------- .bratvid -> STIKER BERGERAK (WebP animasi 512x512) ----------
// API Nexray dipakai dulu: WebP animasi dari API dipakai langsung, GIF/MP4 dikonversi (ffmpeg).
// Kalau yang kembali foto/WebP diam atau API gagal, stiker dibuat sendiri (gaya brat,
// kata muncul satu per satu) supaya hasilnya pasti bergerak. Butuh ffmpeg: pkg install ffmpeg
function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => reject(e.code === "ENOENT" ? new Error("ffmpeg belum terpasang. Di Termux: pkg install ffmpeg") : e));
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg gagal: ${err.trim().split("\n").pop() || "kode " + code}`))));
  });
}

const isGif = (b) => b.length > 6 && b.toString("ascii", 0, 3) === "GIF";
const isMp4 = (b) => b.length > 12 && b.toString("ascii", 4, 8) === "ftyp";
// Jumlah frame WebP animasi (tiap frame = 1 chunk "ANMF"); WebP diam = 0
function webpFrames(b) {
  if (!isWebp(b)) return 0;
  let n = 0;
  for (let i = b.indexOf("ANMF"); i !== -1; i = b.indexOf("ANMF", i + 4)) n++;
  return n;
}

const MAX_STICKER_BYTES = 900 * 1024; // batas stiker animasi WhatsApp ~1 MB

async function withTmp(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bratvid-"));
  try { return await fn(dir); } finally { fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

// Encode ke WebP animasi; kualitas diturunkan bertahap kalau melebihi batas ukuran
async function encodeWebp(inputArgs, vf, dir) {
  const out = `${dir}/out.webp`;
  const run = (codec, q) =>
    ffmpeg(["-y", ...inputArgs, "-vf", vf, "-c:v", codec, "-lossless", "0", "-q:v", String(q), "-compression_level", "4", "-loop", "0", "-an", out]);
  let codec = "libwebp_anim";
  for (const q of [60, 40, 20]) {
    try {
      await run(codec, q);
    } catch (e) {
      if (/belum terpasang/.test(e.message) || codec === "libwebp") throw e;
      codec = "libwebp"; // ffmpeg lama tanpa libwebp_anim
      await run(codec, q);
    }
    const buf = await fs.readFile(out);
    if (buf.length <= MAX_STICKER_BYTES || q === 20) return buf;
  }
}

// GIF / MP4 dari API -> WebP animasi 512x512 (transparan di sisi yang kosong)
const videoToWebp = (buf, ext) =>
  withTmp(async (dir) => {
    await fs.writeFile(`${dir}/in.${ext}`, buf);
    const vf = "fps=15,scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000";
    return encodeWebp(["-i", `${dir}/in.${ext}`], vf, dir);
  });

// frame PNG (2 frame/detik = tiap kata 0,5 dtk) -> WebP animasi
const framesToWebp = (frames) =>
  withTmp(async (dir) => {
    await Promise.all(frames.map((f, i) => fs.writeFile(`${dir}/f${String(i).padStart(3, "0")}.png`, f)));
    return encodeWebp(["-framerate", "2", "-i", `${dir}/f%03d.png`], "scale=512:512", dir);
  });

const BRAT_BG = "#8ace00";
const BRAT_PAD = 36;
const BRAT_LINE = 1.08;
const bratFont = (size) => `${size}px ${NARROW_STACK}`;

// Atur baris & ukuran huruf untuk SELURUH teks, supaya kata lama tidak bergeser saat kata baru muncul
function layoutBrat(ctx, text) {
  const words = text.split(/\s+/).filter(Boolean);
  const maxW = 512 - BRAT_PAD * 2;
  const maxH = 512 - BRAT_PAD * 2;
  let best;
  for (let size = 150; size >= 22; size -= 4) {
    ctx.font = bratFont(size);
    const lines = [];
    let cur = [];
    for (let i = 0; i < words.length; i++) {
      const trial = [...cur, i].map((k) => words[k]).join(" ");
      if (!cur.length || ctx.measureText(trial).width <= maxW) cur.push(i);
      else { lines.push(cur); cur = [i]; }
    }
    if (cur.length) lines.push(cur);
    best = { words, size, lines };
    const tooWide = words.some((w) => ctx.measureText(w).width > maxW);
    if (!tooWide && lines.length * size * BRAT_LINE <= maxH) break;
  }
  return best;
}

function drawBratFrame(ctx, L, visible) {
  ctx.fillStyle = BRAT_BG;
  ctx.fillRect(0, 0, 512, 512);
  ctx.fillStyle = "#000000";
  ctx.font = bratFont(L.size);
  ctx.textBaseline = "top";
  L.lines.forEach((line, i) => {
    const shown = line.filter((idx) => idx < visible);
    if (shown.length) ctx.fillText(shown.map((idx) => L.words[idx]).join(" "), BRAT_PAD, BRAT_PAD + i * L.size * BRAT_LINE);
  });
}

async function makeBratSticker(text) {
  const canvas = createCanvas(512, 512);
  const ctx = canvas.getContext("2d");
  const L = layoutBrat(ctx, text.toLowerCase().slice(0, 160));
  if (!L.words.length) throw new Error("teks kosong");
  const frames = [];
  for (let k = 1; k <= L.words.length; k++) {
    drawBratFrame(ctx, L, k);
    frames.push(await canvas.encode("png"));
  }
  const last = frames[frames.length - 1];
  for (let i = 0; i < 3; i++) frames.push(last); // tahan kalimat utuh ~1,5 detik
  return framesToWebp(frames);
}

// Hasil: { buffer } -> kirim sebagai stiker (WebP animasi)
export async function makeBratVid(text) {
  let media = null;
  try {
    media = (await fetchMaker(`/maker/bratvid?text=${encodeURIComponent(text)}`)).buffer;
  } catch (e) {
    console.error("[bratvid] API gagal:", e.message);
  }
  if (media) {
    try {
      if (webpFrames(media) >= 2 && media.length <= MAX_STICKER_BYTES) { console.log("[bratvid] sumber: API (webp animasi)"); return { buffer: media }; }
      if (isGif(media)) { console.log("[bratvid] sumber: API (gif -> webp)"); return { buffer: await videoToWebp(media, "gif") }; }
      if (isMp4(media)) { console.log("[bratvid] sumber: API (mp4 -> webp)"); return { buffer: await videoToWebp(media, "mp4") }; }
      console.log("[bratvid] API tidak memberi gambar bergerak (foto/WebP diam), dibuat sendiri");
    } catch (e) {
      console.error("[bratvid] konversi dari API gagal:", e.message);
    }
  }
  return { buffer: await makeBratSticker(text) };
}

// ---------- .tanyaustad (Azbry) -> gambar ----------
export async function makeTanyaUstadz(text) {
  const r = await fetchMaker(`${AZBRY}/api/maker/tanyaustadz?text=${encodeURIComponent(text)}`);
  return r.buffer;
}

// ---------- .qr (QRIS dengan nominal, Nexray) ----------
// "5000" / "5.000" / "Rp5.000" / "5k" / "5rb" / "1,5jt" -> angka rupiah (bilangan bulat), atau null kalau tidak valid
export function parseNominal(raw) {
  const s = String(raw || "").toLowerCase().replace(/rp\.?/g, "").replace(/\s+/g, "");
  const m = s.match(/^(\d+(?:[.,]\d+)*)(k|rb|ribu|jt|juta)?$/);
  if (!m) return null;
  let n;
  if (m[2]) {
    const mult = /^(k|rb|ribu)$/.test(m[2]) ? 1e3 : 1e6;
    n = Math.round(parseFloat(m[1].replace(",", ".")) * mult); // "1,5jt" = 1.5 juta
  } else {
    n = Number(m[1].replace(/[.,]/g, "")); // "5.000" / "5,000" = pemisah ribuan
  }
  return Number.isSafeInteger(n) && n >= 1 && n <= 999999999 ? n : null;
}

// file = { buffer, mime, name } (gambar QRIS statis) atau url = link gambar QRIS statis
export async function makeQris(nominal, { file, url } = {}) {
  const form = new FormData();
  form.append("nominal", String(nominal));
  if (file) form.append("file", new Blob([file.buffer], { type: file.mime }), file.name);
  form.append("url", file ? "" : url || "");
  const { json } = await request("/payment/qris", { method: "POST", body: form }, 60000);
  const r = json?.result;
  if (!json?.status || !r?.qris_url) throw new Error("gagal membuat QRIS");
  const { buffer } = await download(r.qris_url);
  return { ...r, image: buffer };
}

// ---------- .tourl ----------
const EXT = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
  "video/mp4": "mp4", "video/3gpp": "3gp", "audio/mpeg": "mp3", "audio/mp4": "m4a",
  "audio/ogg": "ogg", "application/pdf": "pdf",
};

export async function uploadFile(buffer, mimetype = "application/octet-stream", fileName = "", ttl = 3600) {
  const mime = String(mimetype).split(";")[0].trim() || "application/octet-stream";
  let name = fileName || `file-${Date.now()}`;
  if (!/\.[a-z0-9]{1,5}$/i.test(name)) name += "." + (EXT[mime] || mime.split("/")[1] || "bin");
  const form = new FormData();
  form.append("file", new Blob([buffer], { type: mime }), name);
  if (ttl) form.append("ttl", String(ttl));
  const { json } = await request("/upload", { method: "POST", body: form }, 120000);
  const url = json?.result?.url;
  if (!json?.status || !url) throw new Error("upload gagal");
  return json.result;
}
