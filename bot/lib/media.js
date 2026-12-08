// Fitur media (v2_44): stiker, foto, video, audio. Semuanya OFFLINE (ffmpeg), tanpa API luar.
//
//  Stiker  : .s (crop 1:1)  .snormal (tanpa crop)  .sbulat  .smeme  .swm  .toimg  .togif  .tomp4
//  Gambar  : .meme  .efek (+ .bw .sepia .blur ...)  .rotate  .resize  .crop  .hd  .topdf  .ocr
//  Video   : .tomp3  .tovn  .kompres  .potong  .speed  .reverse  .mute  .frame
//  Audio   : .bass  .nightcore  .slowed  .volume
//
// Butuh ffmpeg + ffprobe:  pkg install ffmpeg      (Termux)
// Pengaturan opsional di config.js -> media (lihat bagian bawah config.js).
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import config from "../config.js";
import * as stc from "./stcaudio.js";

const cfg = () => config.media || {};
const MB = 1024 * 1024;
const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const limits = () => ({
  maxBytes: num(cfg().maxBytes, 40 * MB), // ukuran file masuk maksimal
  stickerSeconds: num(cfg().stickerSeconds, 10), // durasi maksimal stiker gerak
  stickerBytes: num(cfg().maxAnimatedBytes, 950 * 1000), // target ukuran stiker gerak (batas WhatsApp ±1 MB)
  maxParallel: Math.max(1, Math.round(num(cfg().maxParallel, 2))), // proses ffmpeg bersamaan
});

// ---------- antrian proses ----------
let running = 0;
const waiters = [];
export const isBusy = () => running >= limits().maxParallel;
async function slot(fn) {
  if (running >= limits().maxParallel) await new Promise((r) => waiters.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiters.shift()?.();
  }
}

async function withTmp(fn) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "yann-media-"));
  try {
    return await fn(dir);
  } finally {
    fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- ffmpeg ----------
function run(cmd, args, { timeoutMs = 180000, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", capture ? "pipe" : "ignore", "pipe"] });
    let out = "";
    let err = "";
    if (capture) p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => {
      err += d;
      if (err.length > 20000) err = err.slice(-10000);
    });
    const timer = setTimeout(() => {
      p.kill("SIGKILL");
      reject(new Error("prosesnya kelamaan, dibatalkan (coba file yang lebih pendek/kecil)"));
    }, timeoutMs);
    p.on("error", (e) => {
      clearTimeout(timer);
      if (e.code === "ENOENT") reject(new Error(`${cmd} belum terpasang. Di Termux: pkg install ffmpeg`));
      else reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve(out);
      const e = new Error(`ffmpeg gagal: ${err.trim().split("\n").pop() || `kode ${code}`}`);
      e.noEncoder = /Unknown encoder|Encoder .* not found/i.test(err);
      e.stderr = err;
      reject(e);
    });
  });
}
const ff = (args, o) => run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], o);
const timeoutFor = (secs = 60) => Math.min(900000, Math.max(120000, Math.round(secs) * 15000));

async function probe(file) {
  const out = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { capture: true, timeoutMs: 30000 });
  const j = JSON.parse(out || "{}");
  const v = (j.streams || []).find((s) => s.codec_type === "video");
  const a = (j.streams || []).find((s) => s.codec_type === "audio");
  return {
    hasVideo: !!v,
    hasAudio: !!a,
    width: v?.width || 0,
    height: v?.height || 0,
    duration: Number(j.format?.duration) || Number(v?.duration) || Number(a?.duration) || 0,
  };
}

const EVEN = "scale=trunc(iw/2)*2:trunc(ih/2)*2";
const sizeText = (b) => (b < MB ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / MB).toFixed(1)} MB`);
const baseName = (name, fallback) => (String(name || "").replace(/\.[^.]*$/, "").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 60) || fallback);

// ---------- WebP: EXIF (nama pack/author stiker) + frame stiker gerak ----------
function riffChunks(buf) {
  const chunks = [];
  let o = 12;
  while (o + 8 <= buf.length) {
    const id = buf.toString("ascii", o, o + 4);
    const size = buf.readUInt32LE(o + 4);
    chunks.push({ id, data: buf.subarray(o + 8, Math.min(buf.length, o + 8 + size)) });
    o += 8 + size + (size & 1);
  }
  return chunks;
}
function buildRiff(chunks) {
  const parts = [];
  for (const c of chunks) {
    const h = Buffer.alloc(8);
    h.write(c.id, 0, "ascii");
    h.writeUInt32LE(c.data.length, 4);
    parts.push(h, c.data);
    if (c.data.length & 1) parts.push(Buffer.alloc(1));
  }
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(12);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(body.length + 4, 4);
  head.write("WEBP", 8, "ascii");
  return Buffer.concat([head, body]);
}
const isWebp = (b) => b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP";
const isAnimatedWebp = (b) => isWebp(b) && riffChunks(b).some((c) => c.id === "ANIM");

function makeExif(pack, author) {
  const json = Buffer.from(
    JSON.stringify({ "sticker-pack-id": crypto.randomBytes(16).toString("hex"), "sticker-pack-name": pack, "sticker-pack-publisher": author, emojis: [] }),
    "utf8"
  );
  const head = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
  head.writeUInt32LE(json.length, 14);
  return Buffer.concat([head, json]);
}

// Tulis nama pack & author ke stiker (yang tampil di WhatsApp saat stiker dibuka)
export function addExif(webp, pack, author) {
  if (!isWebp(webp)) return webp;
  const chunks = riffChunks(webp).filter((c) => c.id !== "EXIF");
  if (chunks[0]?.id !== "VP8X") {
    const img = chunks.find((c) => c.id === "VP8 " || c.id === "VP8L");
    let w = 512;
    let h = 512;
    const alpha = chunks.some((c) => c.id === "ALPH") || img?.id === "VP8L";
    if (img?.id === "VP8 " && img.data.length >= 10) {
      w = img.data.readUInt16LE(6) & 0x3fff;
      h = img.data.readUInt16LE(8) & 0x3fff;
    } else if (img?.id === "VP8L" && img.data.length >= 5) {
      const b = img.data.readUInt32LE(1);
      w = (b & 0x3fff) + 1;
      h = ((b >>> 14) & 0x3fff) + 1;
    }
    const d = Buffer.alloc(10);
    d[0] = alpha ? 0x10 : 0;
    d.writeUIntLE(w - 1, 4, 3);
    d.writeUIntLE(h - 1, 7, 3);
    chunks.unshift({ id: "VP8X", data: d });
  }
  chunks[0] = { id: "VP8X", data: Buffer.from(chunks[0].data) };
  chunks[0].data[0] |= 0x08; // bendera EXIF
  chunks.push({ id: "EXIF", data: makeExif(pack, author) });
  return buildRiff(chunks);
}

// Urai stiker gerak jadi frame PNG (dipakai kalau ffmpeg di HP belum bisa membaca WebP animasi)
async function decodeAnimatedWebp(buf, dir, bg) {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const chunks = riffChunks(buf);
  const vp8x = chunks.find((c) => c.id === "VP8X");
  if (!vp8x) throw new Error("stiker bukan WebP animasi");
  const W = vp8x.data.readUIntLE(4, 3) + 1;
  const H = vp8x.data.readUIntLE(7, 3) + 1;
  const state = createCanvas(W, H);
  const sctx = state.getContext("2d");
  const out = createCanvas(W, H);
  const octx = out.getContext("2d");
  const frames = [];
  for (const c of chunks.filter((k) => k.id === "ANMF")) {
    const x = c.data.readUIntLE(0, 3) * 2;
    const y = c.data.readUIntLE(3, 3) * 2;
    const w = c.data.readUIntLE(6, 3) + 1;
    const h = c.data.readUIntLE(9, 3) + 1;
    const dur = Math.max(20, c.data.readUIntLE(12, 3) || 100);
    const flags = c.data[15];
    const inner = riffChunks(Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP"), c.data.subarray(16)]));
    const hd = Buffer.alloc(10);
    hd[0] = inner.some((k) => k.id === "ALPH" || k.id === "VP8L") ? 0x10 : 0;
    hd.writeUIntLE(w - 1, 4, 3);
    hd.writeUIntLE(h - 1, 7, 3);
    const img = await loadImage(buildRiff([{ id: "VP8X", data: hd }, ...inner]));
    if (flags & 0x02) {
      sctx.clearRect(x, y, w, h); // tanpa blend: timpa area frame
    }
    sctx.drawImage(img, x, y);
    octx.clearRect(0, 0, W, H);
    if (bg) {
      octx.fillStyle = bg;
      octx.fillRect(0, 0, W, H);
    }
    octx.drawImage(state, 0, 0);
    const file = path.join(dir, `f${String(frames.length).padStart(4, "0")}.png`);
    fs.writeFileSync(file, out.toBuffer("image/png"));
    frames.push({ file, dur });
    if (flags & 0x01) sctx.clearRect(x, y, w, h); // buang ke latar setelah tampil
  }
  if (!frames.length) throw new Error("frame stiker tidak ditemukan");
  return { frames, W, H };
}

// ---------- jenis media di pesan ----------
const MEDIA_TYPES = ["imageMessage", "videoMessage", "ptvMessage", "audioMessage", "stickerMessage", "documentMessage"];
function unwrap(m) {
  let cur = m;
  for (let i = 0; i < 4 && cur; i++) {
    const next = cur.ephemeralMessage?.message || cur.viewOnceMessage?.message || cur.viewOnceMessageV2?.message || cur.viewOnceMessageV2Extension?.message || cur.documentWithCaptionMessage?.message || cur.audioStickerMessage?.message;
    if (!next) break;
    cur = next;
  }
  return cur;
}
function kindOf(type, content) {
  if (type === "imageMessage") return "image";
  if (type === "videoMessage" || type === "ptvMessage") return "video";
  if (type === "audioMessage") return "audio";
  if (type === "stickerMessage") return "sticker";
  const mime = String(content?.mimetype || "");
  const name = String(content?.fileName || "").toLowerCase();
  if (/^image\/webp/.test(mime) || /\.webp$/.test(name)) return "sticker";
  if (/^image\//.test(mime) || /\.(jpe?g|png|bmp|gif|heic)$/.test(name)) return "image";
  if (/^video\//.test(mime) || /\.(mp4|mkv|mov|webm|3gp|avi)$/.test(name)) return "video";
  if (/^audio\//.test(mime) || /\.(mp3|m4a|wav|ogg|opus|aac|flac|amr)$/.test(name)) return "audio";
  return null;
}
const KIND_NAME = { image: "gambar", video: "video", audio: "audio", sticker: "stiker" };

// Media di pesan itu sendiri (caption perintah) dulu, kalau tidak ada: media dari pesan yang di-reply
export function findMedia(msg) {
  const own = unwrap(msg.message || {});
  const pick = (m, key) => {
    const type = MEDIA_TYPES.find((t) => m?.[t]);
    if (!type) return null;
    let content = m[type];
    const kind = kindOf(type, content);
    if (!kind) return null;
    // stiker bersuara: audio tertempel di stickerMessage.audioMessage -> simpan referensi unduhnya sendiri.
    // Kalau kutipan dari WhatsApp tidak membawa audionya, ambil dari cache (stiker itu pernah lewat di bot)
    if (kind === "sticker" && !content.audioMessage) {
      const cached = stc.recallSound(key?.id);
      if (cached) content = { ...content, audioMessage: cached };
    }
    const sound = kind === "sticker" && content.audioMessage ? { key, message: { audioMessage: content.audioMessage }, type: "audioMessage" } : null;
    return { ref: { key, message: m, type }, kind, content, sound, size: Number(String(content.fileLength ?? 0)) || 0 };
  };
  const direct = pick(own, msg.key);
  if (direct) return direct;
  const ctx = (own.extendedTextMessage || own.imageMessage || own.videoMessage || own.documentMessage || own.audioMessage || own.stickerMessage)?.contextInfo;
  const q = unwrap(ctx?.quotedMessage);
  if (!q) return null;
  return pick(q, { remoteJid: msg.key.remoteJid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false });
}

const extFor = (kind, content) => {
  const fromName = /\.([a-z0-9]{2,5})$/i.exec(String(content?.fileName || ""))?.[1]?.toLowerCase();
  if (fromName) return fromName;
  const mime = String(content?.mimetype || "");
  if (kind === "sticker") return "webp";
  if (kind === "image") return /png/.test(mime) ? "png" : /gif/.test(mime) ? "gif" : "jpg";
  if (kind === "video") return /webm/.test(mime) ? "webm" : "mp4";
  return /ogg|opus/.test(mime) ? "ogg" : /mpeg|mp3/.test(mime) ? "mp3" : /wav/.test(mime) ? "wav" : /aac|mp4|m4a/.test(mime) ? "m4a" : "ogg";
};

// ---------- pembuat stiker ----------
const fitCrop = "scale=512:512:force_original_aspect_ratio=increase,crop=512:512";
const fitPad = "scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0";
const CIRCLE = ",geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(hypot(X-W/2,Y-H/2),W/2),255,0)'";

function packOf(args) {
  const parts = String(args || "").split("|").map((s) => s.trim());
  return { pack: parts[0] || cfg().pack || config.botName || "Yann", author: parts[1] ?? cfg().author ?? "" };
}

// file gambar/video -> WebP stiker (512x512). crop=true: isi penuh 1:1; false: utuh dengan latar transparan
async function buildSticker(x, { file, animated, crop = true, circle = false }) {
  const L = limits();
  const fit = (crop || circle ? fitCrop : fitPad) + (circle ? CIRCLE : "");
  const out = x.tmp("sticker.webp");
  if (!animated) {
    for (const q of [80, 60, 40, 25]) {
      await ff(["-i", file, "-frames:v", "1", "-vf", `format=rgba,${fit}`, "-an", "-c:v", "libwebp", "-lossless", "0", "-q:v", String(q), "-compression_level", "4", out]);
      if (fs.statSync(out).size <= 100 * 1024) break;
    }
    return fs.readFileSync(out);
  }
  const ladder = [[60, 15, L.stickerSeconds], [45, 15, L.stickerSeconds], [35, 12, L.stickerSeconds], [25, 10, Math.min(8, L.stickerSeconds)], [15, 8, Math.min(5, L.stickerSeconds)]];
  for (const [q, fps, secs] of ladder) {
    await ff(["-i", file, "-t", String(secs), "-vf", `fps=${fps},format=rgba,${fit}`, "-an", "-c:v", "libwebp", "-lossless", "0", "-q:v", String(q), "-compression_level", "4", "-loop", "0", "-preset", "default", out], { timeoutMs: 240000 });
    if (fs.statSync(out).size <= L.stickerBytes) return fs.readFileSync(out);
  }
  throw new Error("hasil stiker gerak masih kegedean untuk WhatsApp. Coba video yang lebih pendek/lebih sederhana.");
}

// ---------- sticker bersuara ----------
// Kirim ulang stiker; kalau stiker asalnya bersuara, audio (dan gelombangnya) ikut dibawa supaya tidak hilang.
async function sendSticker(x, webp) {
  if (x.kind === "sticker" && x.sound) {
    try {
      const ogg = await x.getSound();
      if (ogg?.length) {
        const a = x.soundMeta || {};
        const waveform = a.waveform?.length ? Buffer.from(a.waveform) : await stc.makeWaveform(ogg);
        const seconds = Number(a.seconds) || Math.max(1, Math.ceil((await probeBuf(ogg, x).catch(() => ({ duration: 0 }))).duration || 1));
        const r = await stc.sendSoundSticker(x.sock, x.jid, { webp, ogg, waveform, animated: isAnimatedWebp(webp), seconds }, x.msg);
        if (r.fallback) await x.reply("sticker suaranya dikirim terpisah (stiker + voice note) karena WhatsApp menolak format gabungannya.").catch(() => {});
        return r;
      }
    } catch (e) {
      console.error("[media] kirim stiker bersuara gagal:", e.message);
      await x.reply(`suara stikernya gagal dibawa (${e.message}), jadi dikirim tanpa suara.`).catch(() => {});
    }
  }
  return x.send({ sticker: webp });
}
async function probeBuf(buf, x) {
  const f = x.tmp("probe-audio.bin");
  fs.writeFileSync(f, buf);
  return probe(f);
}

// ---------- konversi bantu ----------
// stiker -> PNG (frame pertama untuk stiker gerak)
async function stickerToPng(x) {
  const out = x.tmp("sticker.png");
  try {
    await ff(["-i", x.file, "-frames:v", "1", out]);
    if (fs.statSync(out).size > 100) return fs.readFileSync(out);
  } catch {}
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const img = await loadImage(x.buf);
  const cv = createCanvas(img.width, img.height);
  cv.getContext("2d").drawImage(img, 0, 0);
  return cv.toBuffer("image/png");
}

// frame pertama apa pun (gambar/video/stiker) -> file PNG
async function firstFrame(x, name = "base.png") {
  const out = x.tmp(name);
  if (x.kind === "sticker") {
    fs.writeFileSync(out, await stickerToPng(x));
    return out;
  }
  await ff(["-i", x.file, "-frames:v", "1", out]);
  return out;
}

// video biasa (atau stiker gerak) -> MP4
async function encodeVideo(x, out, { vf = "", af = "", crf = 26, extra = [], hasAudio = true, inputs, preset = "veryfast", abr = "96k", x264 = "" } = {}) {
  const args = [...(inputs || ["-i", x.file]), ...extra, "-vf", [vf, EVEN].filter(Boolean).join(",")];
  if (hasAudio) args.push(...(af ? ["-af", af] : []), "-c:a", "aac", "-b:a", abr);
  else args.push("-an");
  args.push("-c:v", "libx264", "-preset", preset, "-crf", String(crf), ...(x264 ? ["-x264-params", x264] : []), "-pix_fmt", "yuv420p", "-movflags", "+faststart", out);
  await ff(args, { timeoutMs: timeoutFor(x.duration || 60) });
  return fs.readFileSync(out);
}

// stiker gerak -> MP4 (ffmpeg langsung; kalau belum bisa, urai frame lewat canvas)
async function animatedStickerToMp4(x, out) {
  try {
    return await encodeVideo(x, out, { hasAudio: false });
  } catch (e) {
    if (e.noEncoder) throw e;
  }
  const dir = x.tmp("frames");
  fs.mkdirSync(dir, { recursive: true });
  let dec;
  try {
    dec = await decodeAnimatedWebp(x.buf, dir, "#ffffff");
  } catch (e) {
    throw new Error(`stiker gerak tidak bisa dibaca (${e.message}). Coba update ffmpeg: pkg upgrade ffmpeg`);
  }
  const list = [];
  for (const f of dec.frames) list.push(`file '${f.file}'`, `duration ${(f.dur / 1000).toFixed(3)}`);
  list.push(`file '${dec.frames[dec.frames.length - 1].file}'`);
  const listFile = x.tmp("frames.txt");
  fs.writeFileSync(listFile, list.join("\n"));
  return encodeVideo(x, out, { hasAudio: false, vf: "fps=20", inputs: ["-f", "concat", "-safe", "0", "-i", listFile] });
}

// ---------- audio ----------
async function toMp3(x, { filter = "", bitrate = "128k" } = {}) {
  const info = await probe(x.file);
  if (!info.hasAudio) throw new Error("file ini tidak punya suara");
  const out = x.tmp("out.mp3");
  const args = ["-i", x.file, "-vn", ...(filter ? ["-af", filter] : []), "-c:a", "libmp3lame", "-b:a", bitrate, "-ar", "44100", out];
  try {
    await ff(args, { timeoutMs: timeoutFor(info.duration) });
    return { buffer: fs.readFileSync(out), mimetype: "audio/mpeg", ext: "mp3" };
  } catch (e) {
    if (!e.noEncoder) throw e;
  }
  const m4a = x.tmp("out.m4a"); // ffmpeg tanpa libmp3lame -> AAC
  await ff(["-i", x.file, "-vn", ...(filter ? ["-af", filter] : []), "-c:a", "aac", "-b:a", bitrate, m4a], { timeoutMs: timeoutFor(info.duration) });
  return { buffer: fs.readFileSync(m4a), mimetype: "audio/mp4", ext: "m4a" };
}
const sendAudio = (x, r, name) => x.send({ audio: r.buffer, mimetype: r.mimetype, fileName: `${name}.${r.ext}` });

// ---------- filter gambar/video ----------
const EFFECTS = {
  bw: ["Hitam putih", "hue=s=0"],
  sepia: ["Warna sepia klasik", "colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131"],
  negatif: ["Warna dibalik (negatif)", "negate"],
  blur: ["Buram", "gblur=sigma=10"],
  pixel: ["Pixelate / mozaik", "scale='max(8,trunc(iw/16))':'max(8,trunc(ih/16))':flags=neighbor,scale='iw*16':'ih*16':flags=neighbor"],
  flip: ["Balik atas-bawah", "vflip"],
  mirror: ["Balik kiri-kanan", "hflip"],
  cerah: ["Lebih cerah & hidup", "eq=brightness=0.07:contrast=1.15:saturation=1.35"],
  gelap: ["Lebih gelap", "eq=brightness=-0.12:contrast=1.1"],
  tajam: ["Lebih tajam", "unsharp=5:5:1.4:5:5:0.0"],
  sketsa: ["Gambar sketsa", "edgedetect=low=0.08:high=0.3,negate"],
  vintage: ["Nuansa jadul", "curves=preset=vintage"],
};
const EFFECT_ALIAS = { grayscale: "bw", hitamputih: "bw", negative: "negatif", mozaik: "pixel", blurr: "blur" };
const effectKey = (n) => (EFFECTS[n] ? n : EFFECT_ALIAS[n]);

// terapkan filter ke gambar / video / stiker diam; keluaran mengikuti jenis medianya
async function filterMedia(x, vf, { asDoc = false, label = "hasil" } = {}) {
  if (x.kind === "image") {
    const out = x.tmp("out.jpg");
    await ff(["-i", x.file, "-frames:v", "1", "-vf", vf, "-q:v", "2", out]);
    const buffer = fs.readFileSync(out);
    return asDoc ? x.send({ document: buffer, mimetype: "image/jpeg", fileName: `${label}.jpg` }) : x.send({ image: buffer });
  }
  if (x.kind === "sticker") {
    if (isAnimatedWebp(x.buf)) throw new Error("stiker gerak belum bisa diberi efek. Ubah dulu pakai .togif, lalu beri efek ke videonya");
    const png = x.tmp("in.png");
    fs.writeFileSync(png, await stickerToPng(x));
    const out = x.tmp("fx.png");
    await ff(["-i", png, "-frames:v", "1", "-vf", vf, out]);
    const { pack, author } = packOf("");
    const webp = await buildSticker(x, { file: out, animated: false, crop: false });
    return x.send({ sticker: addExif(webp, pack, author) });
  }
  // video
  const info = await probe(x.file);
  const out = x.tmp("out.mp4");
  const buffer = await encodeVideo(x, out, { vf, hasAudio: info.hasAudio });
  return x.send({ video: buffer, mimetype: "video/mp4" });
}

function ratioOf(s) {
  const m = /^(\d{1,3}(?:[.,]\d+)?)\s*[:/xX]\s*(\d{1,3}(?:[.,]\d+)?)$/.exec(String(s || "1:1").trim());
  if (!m) return null;
  const a = Number(m[1].replace(",", "."));
  const b = Number(m[2].replace(",", "."));
  return a > 0 && b > 0 ? [a, b] : null;
}

function resizeFilter(arg) {
  const s = String(arg || "").trim().toLowerCase().replace(/\s+/g, "");
  let m = /^(\d{1,3})%$/.exec(s);
  if (m) {
    const p = Number(m[1]);
    if (p < 5 || p > 400) return null;
    return `scale=trunc(iw*${p / 100}/2)*2:trunc(ih*${p / 100}/2)*2`;
  }
  m = /^(\d{2,4})x(\d{2,4})$/.exec(s);
  if (m) return Number(m[1]) <= 4096 && Number(m[2]) <= 4096 && Number(m[1]) >= 16 && Number(m[2]) >= 16 ? `scale=${m[1]}:${m[2]}` : null;
  m = /^(\d{2,4})$/.exec(s);
  if (m) return Number(m[1]) >= 16 && Number(m[1]) <= 4096 ? `scale=${m[1]}:-2` : null;
  return null;
}

// ---------- teks meme ----------
// Emoji (😭😂 dll) digambar sebagai GAMBAR berwarna (Twemoji), terpisah dari teks, supaya tidak ikut diberi garis hitam
// (dulu emoji jadi bulatan hitam kecil). Kalau gambar emoji tidak bisa diunduh, dipakai font emoji sistem.
const EMOJI_CDN = ["https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/72x72/", "https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/"];
const emojiMem = new Map(); // grapheme -> Image | null
const emojiDir = () => path.join(process.env.YANN_DATA_DIR || "data", "emoji-cache");
const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const graphemes = (str) => (segmenter ? [...segmenter.segment(str)].map((g) => g.segment) : [...str]);
const isEmojiG = (g) => (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(g) && !/^[\u00A9\u00AE\u2122]\uFE0F?$/u.test(g));
const emojiCode = (g) => {
  const cps = [...g].map((c) => c.codePointAt(0));
  const keep = cps.includes(0x200d) ? cps : cps.filter((c) => c !== 0xfe0f); // aturan nama file Twemoji
  return keep.map((c) => c.toString(16)).join("-");
};
async function loadEmojiImage(g, loadImage) {
  if (emojiMem.has(g)) return emojiMem.get(g);
  let img = null;
  const code = emojiCode(g);
  const file = path.join(emojiDir(), `${code}.png`);
  try {
    if (fs.existsSync(file)) img = await loadImage(fs.readFileSync(file));
  } catch {}
  if (!img) {
    for (const base of EMOJI_CDN) {
      try {
        const res = await fetch(`${base}${code}.png`, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        img = await loadImage(buf);
        try { fs.mkdirSync(emojiDir(), { recursive: true }); fs.writeFileSync(file, buf); } catch {}
        break;
      } catch {}
    }
  }
  emojiMem.set(g, img);
  return img;
}

async function drawMeme(pngFile, top, bottom) {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  await import("./fonts.js").catch(() => {});
  const img = await loadImage(fs.readFileSync(pngFile));
  const k = Math.min(1, 1024 / img.width);
  const W = Math.max(64, Math.round(img.width * k));
  const H = Math.max(64, Math.round(img.height * k));
  const cv = createCanvas(W, H);
  const ctx = cv.getContext("2d");
  ctx.drawImage(img, 0, 0, W, H);
  const size = Math.max(18, Math.round(W / 9));
  const family = 'Impact, Anton, "Arial Narrow", "Roboto Condensed", Arial, "DejaVu Sans", "Noto Color Emoji", "Segoe UI Emoji", sans-serif';
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#000";
  ctx.fillStyle = "#fff";

  // siapkan gambar semua emoji yang dipakai
  const emojiImgs = new Map();
  const toWords = (text) =>
    String(text || "").toUpperCase().split(/\s+/).filter(Boolean).map((w) => {
      const runs = [];
      for (const g of graphemes(w)) {
        const emo = isEmojiG(g);
        const last = runs[runs.length - 1];
        if (!emo && last && !last.emo) last.s += g;
        else runs.push({ emo, s: g });
      }
      return runs;
    });
  const topWords = toWords(top);
  const bottomWords = toWords(bottom);
  const uniq = new Set();
  for (const w of [...topWords, ...bottomWords]) for (const r of w) if (r.emo) uniq.add(r.s);
  await Promise.all([...uniq].map(async (g) => emojiImgs.set(g, await loadEmojiImage(g, loadImage))));

  const setFont = (fsz) => { ctx.font = `bold ${fsz}px ${family}`; };
  const runW = (r, fsz) => (r.emo ? fsz * 1.05 : ctx.measureText(r.s).width);
  const wordW = (w, fsz) => w.reduce((a, r) => a + runW(r, fsz), 0);
  const wrap = (words, fsz) => {
    setFont(fsz);
    const sp = ctx.measureText(" ").width;
    const lines = [];
    let cur = [];
    let curW = 0;
    for (const w of words) {
      const ww = wordW(w, fsz);
      if (cur.length && curW + sp + ww > W * 0.94) {
        lines.push({ words: cur, w: curW });
        cur = [w];
        curW = ww;
      } else {
        curW = cur.length ? curW + sp + ww : ww;
        cur.push(w);
      }
    }
    if (cur.length) lines.push({ words: cur, w: curW });
    return { lines, sp };
  };
  const place = (words, atBottom) => {
    if (!words.length) return;
    let fsz = size;
    let L = wrap(words, fsz);
    while (fsz > 14 && (L.lines.length * fsz * 1.1 > H * 0.42 || L.lines.some((l) => l.w > W * 0.96))) {
      fsz -= 2;
      L = wrap(words, fsz);
    }
    setFont(fsz);
    ctx.lineWidth = Math.max(3, fsz / 6);
    const lh = fsz * 1.1;
    const y0 = atBottom ? H - H * 0.03 - L.lines.length * lh : H * 0.03;
    L.lines.forEach((line, i) => {
      const y = y0 + i * lh;
      let x = (W - line.w) / 2;
      line.words.forEach((w, wi) => {
        if (wi) x += L.sp;
        for (const r of w) {
          const rw = runW(r, fsz);
          if (r.emo) {
            const im = emojiImgs.get(r.s);
            if (im) ctx.drawImage(im, x, y + fsz * 0.04, fsz * 1.02, fsz * 1.02);
            else { ctx.fillStyle = "#fff"; ctx.fillText(r.s, x, y); } // cadangan: font emoji sistem, tanpa garis
          } else {
            ctx.strokeText(r.s, x, y);
            ctx.fillText(r.s, x, y);
          }
          x += rw;
        }
      });
    });
  };
  place(topWords, false);
  place(bottomWords, true);
  return cv.toBuffer("image/png");
}

// ---------- PDF dari gambar ----------
function jpegSize(b) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}
function jpegToPdf(jpg, w, h) {
  const PW = 595;
  const PH = 842;
  const k = Math.min((PW - 40) / w, (PH - 40) / h);
  const dw = +(w * k).toFixed(2);
  const dh = +(h * k).toFixed(2);
  const dx = +((PW - dw) / 2).toFixed(2);
  const dy = +((PH - dh) / 2).toFixed(2);
  const content = Buffer.from(`q ${dw} 0 0 ${dh} ${dx} ${dy} cm /Im0 Do Q`);
  const objs = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`), jpg, Buffer.from("\nendstream")]),
    Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`), content, Buffer.from("\nendstream")]),
  ];
  const parts = [Buffer.from("%PDF-1.4\n")];
  const offsets = [];
  let pos = parts[0].length;
  objs.forEach((o, i) => {
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from("\nendobj\n")]);
    offsets.push(pos);
    pos += b.length;
    parts.push(b);
  });
  const xref = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)].join("");
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`));
  return Buffer.concat(parts);
}

// ---------- parsing argumen ----------
function parseTime(s) {
  const t = String(s).trim().replace(",", ".");
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const p = t.split(":").map(Number);
  if (p.length > 3 || p.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
  return p.reduce((a, n) => a * 60 + n, 0);
}
const parseFactor = (s) => {
  const m = /^(\d+(?:[.,]\d+)?)\s*(x|%)?$/i.exec(String(s || "").trim());
  if (!m) return NaN;
  const v = Number(m[1].replace(",", "."));
  return m[2] === "%" ? v / 100 : v;
};
const atempoChain = (f) => {
  const parts = [];
  let r = f;
  while (r > 2) { parts.push("atempo=2"); r /= 2; }
  while (r < 0.5) { parts.push("atempo=0.5"); r /= 0.5; }
  parts.push(`atempo=${r.toFixed(4)}`);
  return parts.join(",");
};

class Usage extends Error {}

// ---------- daftar perintah ----------
// needs = jenis media yang dibutuhkan ([] = tidak perlu media); usage = [judul, contoh, [catatan...]]
const CMDS = {
  s: {
    needs: ["image", "video", "sticker"],
    usage: () => [".s", "kirim gambar/video dengan caption .s", ["Atau reply gambar/video/GIF lalu ketik .s", "Hasil di-crop 1:1 otomatis. Tanpa crop: .snormal", `Ganti nama pack: .s nama pack|author. Video maks ${limits().stickerSeconds} detik`]],
    async run(x) {
      const { pack, author } = packOf(x.args);
      if (x.kind === "sticker") return sendSticker(x, addExif(x.buf, pack, author));
      const webp = await buildSticker(x, { file: x.file, animated: x.kind === "video", crop: true });
      return x.send({ sticker: addExif(webp, pack, author) });
    },
  },
  snormal: {
    needs: ["image", "video", "sticker"],
    usage: () => [".snormal", "kirim gambar/video dengan caption .snormal", ["Sama seperti .s tapi TANPA crop (gambar utuh, sisi kosong transparan)", "Ganti nama pack: .snormal nama pack|author"]],
    async run(x) {
      const { pack, author } = packOf(x.args);
      if (x.kind === "sticker") return sendSticker(x, addExif(x.buf, pack, author));
      const webp = await buildSticker(x, { file: x.file, animated: x.kind === "video", crop: false });
      return x.send({ sticker: addExif(webp, pack, author) });
    },
  },
  sbulat: {
    needs: ["image", "video"],
    usage: () => [".sbulat", "kirim gambar/video dengan caption .sbulat", ["Stiker berbentuk lingkaran (di-crop 1:1 lalu dibulatkan)"]],
    async run(x) {
      const { pack, author } = packOf(x.args);
      const webp = await buildSticker(x, { file: x.file, animated: x.kind === "video", crop: true, circle: true });
      return x.send({ sticker: addExif(webp, pack, author) });
    },
  },
  swm: {
    needs: ["sticker", "image", "video"],
    usage: () => [".swm nama pack|author", ".swm Koleksiku|Yann", ["Reply stiker orang lain (atau gambar/video) untuk mengganti nama pack & author-nya", "Stiker bersuara tetap bersuara (audionya ikut dibawa)"]],
    async run(x) {
      if (!String(x.args).trim()) throw new Usage();
      const { pack, author } = packOf(x.args);
      if (x.kind === "sticker") {
        // EXIF ditulis dulu, lalu dikirim lewat sendSticker supaya audio (kalau ada) ikut terbawa
        console.log(`[swm] stiker ${x.sound ? "BERSUARA (audio ikut dibawa)" : "tanpa suara"}`);
        return sendSticker(x, addExif(x.buf, pack, author));
      }
      const webp = await buildSticker(x, { file: x.file, animated: x.kind === "video", crop: true });
      return x.send({ sticker: addExif(webp, pack, author) });
    },
  },
  smeme: {
    needs: ["image", "sticker", "video"],
    usage: () => [".smeme teks atas|teks bawah", ".smeme kalau lagi|jam 3 pagi", ["Kirim/reply gambar dengan caption itu. Satu teks saja = di atas", "Hasilnya stiker. Mau jadi gambar biasa: .meme"]],
    async run(x) {
      if (!String(x.args).trim()) throw new Usage();
      const [top, bottom] = String(x.args).split("|").map((s) => s.trim());
      const png = await drawMeme(await firstFrame(x), top, bottom);
      const file = x.tmp("meme.png");
      fs.writeFileSync(file, png);
      const { pack, author } = packOf("");
      const webp = await buildSticker(x, { file, animated: false, crop: false });
      return x.send({ sticker: addExif(webp, pack, author) });
    },
  },
  meme: {
    needs: ["image", "sticker", "video"],
    usage: () => [".meme teks atas|teks bawah", ".meme kalau lagi|jam 3 pagi", ["Kirim/reply gambar dengan caption itu. Satu teks saja = di atas", "Mau hasil stiker: .smeme"]],
    async run(x) {
      if (!String(x.args).trim()) throw new Usage();
      const [top, bottom] = String(x.args).split("|").map((s) => s.trim());
      return x.send({ image: await drawMeme(await firstFrame(x), top, bottom) });
    },
  },
  toimg: {
    needs: ["sticker"],
    usage: () => [".toimg", "reply stiker lalu ketik .toimg", ["Stiker jadi gambar PNG. Stiker gerak diambil frame pertamanya (jadikan video: .togif)"]],
    async run(x) {
      return x.send({ image: await stickerToPng(x) });
    },
  },
  togif: {
    needs: ["sticker", "video"],
    usage: () => [".togif", "reply stiker gerak lalu ketik .togif", ["Stiker gerak jadi video GIF (bergerak otomatis di WhatsApp). Video biasa juga bisa jadi GIF"]],
    async run(x) {
      if (x.kind === "sticker" && !isAnimatedWebp(x.buf)) throw new Error("stiker ini diam, bukan stiker gerak. Pakai .toimg");
      const out = x.tmp("out.mp4");
      const buffer = x.kind === "sticker" ? await animatedStickerToMp4(x, out) : await encodeVideo(x, out, { hasAudio: false, extra: ["-t", "60"] });
      return x.send({ video: buffer, mimetype: "video/mp4", gifPlayback: true });
    },
  },
  tomp4: {
    needs: ["sticker", "video"],
    usage: () => [".tomp4", "reply stiker gerak / video lalu ketik .tomp4", ["Stiker gerak atau file video lain (mkv, mov, webm) jadi video MP4"]],
    async run(x) {
      if (x.kind === "sticker" && !isAnimatedWebp(x.buf)) throw new Error("stiker ini diam, bukan stiker gerak. Pakai .toimg");
      const out = x.tmp("out.mp4");
      if (x.kind === "sticker") return x.send({ video: await animatedStickerToMp4(x, out), mimetype: "video/mp4" });
      const info = await probe(x.file);
      return x.send({ video: await encodeVideo(x, out, { hasAudio: info.hasAudio }), mimetype: "video/mp4" });
    },
  },
  tomp3: {
    needs: ["video", "audio"],
    usage: () => [".tomp3", "kirim video dengan caption .tomp3", ["Atau reply video/voice note lalu ketik .tomp3", "Video diubah jadi audio MP3", "Reply STIKER BERSUARA lalu ketik .tomp3 = ambil suaranya jadi MP3"]],
    async run(x) {
      return sendAudio(x, await toMp3(x), baseName(x.fileName, "audio"));
    },
  },
  tovn: {
    needs: ["video", "audio"],
    usage: () => [".tovn", "reply audio/video lalu ketik .tovn", ["Jadikan voice note (VN)"]],
    async run(x) {
      const info = await probe(x.file);
      if (!info.hasAudio) throw new Error("file ini tidak punya suara");
      const out = x.tmp("vn.ogg");
      await ff(["-i", x.file, "-vn", "-c:a", "libopus", "-b:a", "48k", "-ar", "48000", "-ac", "1", "-f", "ogg", out], { timeoutMs: timeoutFor(info.duration) });
      return x.send({ audio: fs.readFileSync(out), mimetype: "audio/ogg; codecs=opus", ptt: true });
    },
  },
  bass: {
    needs: ["audio", "video"],
    usage: () => [".bass", "reply audio lalu ketik .bass", ["Bass diperkuat. Efek audio lain: .nightcore .slowed .volume"]],
    async run(x) {
      return sendAudio(x, await toMp3(x, { filter: "bass=g=14:f=110:w=0.6,volume=0.85" }), `${baseName(x.fileName, "audio")}-bass`);
    },
  },
  nightcore: {
    needs: ["audio", "video"],
    usage: () => [".nightcore", "reply audio lalu ketik .nightcore", ["Lebih cepat & nada lebih tinggi"]],
    async run(x) {
      return sendAudio(x, await toMp3(x, { filter: "aresample=44100,asetrate=55125,aresample=44100" }), `${baseName(x.fileName, "audio")}-nightcore`);
    },
  },
  slowed: {
    needs: ["audio", "video"],
    usage: () => [".slowed", "reply audio lalu ketik .slowed", ["Lebih lambat & nada lebih rendah, dengan sedikit gema"]],
    async run(x) {
      return sendAudio(x, await toMp3(x, { filter: "aresample=44100,asetrate=37485,aresample=44100,aecho=0.8:0.88:60|120:0.3|0.2" }), `${baseName(x.fileName, "audio")}-slowed`);
    },
  },
  volume: {
    needs: ["audio", "video"],
    usage: () => [".volume [angka]", ".volume 2", ["2 = dua kali lebih keras, 0.5 = setengahnya (rentang 0.1 - 10)", "Bisa juga persen: .volume 150%"]],
    async run(x) {
      const f = parseFactor(x.args);
      if (!Number.isFinite(f) || f < 0.1 || f > 10) throw new Usage();
      return sendAudio(x, await toMp3(x, { filter: `volume=${f}` }), `${baseName(x.fileName, "audio")}-vol`);
    },
  },
  kompres: {
    needs: ["video"],
    usage: () => [".kompres [ringan|sedang|kuat]", ".kompres", ["Kecilkan ukuran video TANPA menurunkan tampilan: resolusi & fps asli dipertahankan (gaya Panda Video Compressor)", "Ringan = hampir identik, sedang (bawaan) = paling seimbang, kuat = paling kecil tapi masih bagus", "Video yang sudah kecil tidak dikompres ulang kalau tidak bisa dihemat"]],
    async run(x) {
      const a = String(x.args).trim().toLowerCase();
      // CRF makin besar = makin kecil. Semua mode MEMPERTAHANKAN resolusi (kecuali di atas 1080p) dan fps.
      const crf0 = { ringan: 21, sedang: 24, kuat: 27 }[a || "sedang"];
      if (!crf0) throw new Usage();
      const info = await probe(x.file);
      // video >1080p diturunkan ke 1080p (tidak terlihat di layar HP); selain itu ukuran asli
      const vf = info.height > 1080 && info.width > 0 ? "scale=-2:1080:flags=lanczos" : "";
      const preset = String(cfg().compressPreset || "medium"); // medium = file lebih kecil dari veryfast di kualitas sama (lebih lambat)
      // aq-mode=3 menjaga detail di area gelap/halus, deblock sedikit lebih tajam: tampilan terjaga di bitrate rendah
      const x264 = "aq-mode=3:aq-strength=0.9:deblock=-1,-1:ref=4:bframes=4";
      let best = null;
      for (const crf of [crf0, crf0 + 3]) { // hasil belum lebih kecil dari asli? coba sedikit lebih kuat, resolusi tetap
        const out = x.tmp(`small-${crf}.mp4`);
        const buffer = await encodeVideo(x, out, { vf, crf, hasAudio: info.hasAudio, preset, abr: "128k", x264 });
        if (!best || buffer.length < best.length) best = buffer;
        if (best.length <= x.buf.length * 0.85) break;
      }
      if (best.length >= x.buf.length) return x.reply(`\`KOMPRES\`\n> Videonya sudah cukup kecil (${sizeText(x.buf.length)}), tidak ada yang bisa dihemat tanpa merusak tampilan. Kalau tetap mau: .kompres kuat`);
      const saved = Math.round((1 - best.length / x.buf.length) * 100);
      return x.send({ video: best, mimetype: "video/mp4", caption: `${sizeText(x.buf.length)} -> ${sizeText(best.length)} (hemat ${saved}%, resolusi ${vf ? "1080p" : "asli"} & fps asli)` });
    },
  },
  potong: {
    needs: ["video", "audio"],
    usage: () => [".potong [mulai] [selesai]", ".potong 00:05 00:15", ["Boleh detik biasa (.potong 5 15) atau pakai strip (.potong 0:05-0:15)", "Berlaku untuk video dan audio"]],
    async run(x) {
      const t = String(x.args).trim().split(/[\s\-–—]+/).filter(Boolean).map(parseTime);
      if (t.length !== 2 || t.some((n) => !Number.isFinite(n))) throw new Usage();
      const [start, end] = t;
      if (end <= start) throw new Error("waktu selesai harus lebih besar dari waktu mulai");
      const info = await probe(x.file);
      if (info.duration && start >= info.duration) throw new Error(`durasi file hanya ${Math.round(info.duration)} detik`);
      const len = (info.duration ? Math.min(end, info.duration) : end) - start;
      if (x.kind === "audio") {
        const out = x.tmp("cut.mp3");
        await ff(["-i", x.file, "-ss", String(start), "-t", String(len), "-vn", "-c:a", "libmp3lame", "-b:a", "128k", out]);
        return sendAudio(x, { buffer: fs.readFileSync(out), mimetype: "audio/mpeg", ext: "mp3" }, `${baseName(x.fileName, "audio")}-potong`);
      }
      const out = x.tmp("cut.mp4");
      const buffer = await encodeVideo(x, out, { hasAudio: info.hasAudio, extra: ["-ss", String(start), "-t", String(len)] });
      return x.send({ video: buffer, mimetype: "video/mp4" });
    },
  },
  speed: {
    needs: ["video", "audio"],
    usage: () => [".speed [angka]", ".speed 1.5", ["2 = dua kali lebih cepat, 0.5 = setengah kecepatan (rentang 0.25 - 4)", "Berlaku untuk video dan audio"]],
    async run(x) {
      const f = parseFactor(x.args);
      if (!Number.isFinite(f) || f < 0.25 || f > 4) throw new Usage();
      const info = await probe(x.file);
      if (x.kind === "audio") return sendAudio(x, await toMp3(x, { filter: atempoChain(f) }), `${baseName(x.fileName, "audio")}-x${f}`);
      const out = x.tmp("speed.mp4");
      const buffer = await encodeVideo(x, out, { vf: `setpts=PTS/${f}`, af: info.hasAudio ? atempoChain(f) : "", hasAudio: info.hasAudio });
      return x.send({ video: buffer, mimetype: "video/mp4" });
    },
  },
  reverse: {
    needs: ["video", "audio"],
    usage: () => [".reverse", "reply video/audio lalu ketik .reverse", ["Putar mundur. Video maksimal 30 detik, audio maksimal 5 menit"]],
    async run(x) {
      const info = await probe(x.file);
      if (x.kind === "audio") {
        if (info.duration > 300) throw new Error("audio maksimal 5 menit untuk .reverse");
        return sendAudio(x, await toMp3(x, { filter: "areverse" }), `${baseName(x.fileName, "audio")}-reverse`);
      }
      if (info.duration > 30) throw new Error("video maksimal 30 detik untuk .reverse (memori HP terbatas)");
      const out = x.tmp("rev.mp4");
      const buffer = await encodeVideo(x, out, { vf: "reverse", af: info.hasAudio ? "areverse" : "", hasAudio: info.hasAudio });
      return x.send({ video: buffer, mimetype: "video/mp4" });
    },
  },
  mute: {
    needs: ["video"],
    usage: () => [".mute", "reply video lalu ketik .mute", ["Hapus suara dari video"]],
    async run(x) {
      const out = x.tmp("mute.mp4");
      await ff(["-i", x.file, "-an", "-c:v", "copy", "-movflags", "+faststart", out], { timeoutMs: 120000 });
      return x.send({ video: fs.readFileSync(out), mimetype: "video/mp4" });
    },
  },
  frame: {
    needs: ["video"],
    usage: () => [".frame [detik]", ".frame 3", ["Ambil satu gambar dari video. Tanpa angka = bagian tengah video"]],
    async run(x) {
      const info = await probe(x.file);
      let t = String(x.args).trim() ? parseTime(x.args) : info.duration / 2;
      if (!Number.isFinite(t)) throw new Usage();
      if (info.duration && t >= info.duration) t = Math.max(0, info.duration - 0.1);
      const out = x.tmp("frame.jpg");
      await ff(["-ss", String(t), "-i", x.file, "-frames:v", "1", "-q:v", "2", out]);
      return x.send({ image: fs.readFileSync(out) });
    },
  },
  efek: {
    needs: ["image", "video", "sticker"],
    usage: () => [".efek [nama]", ".efek sepia", [`Pilihan: ${Object.keys(EFFECTS).join(", ")}`, "Langsung juga bisa: .bw .sepia .blur .pixel .flip .mirror dst", "Berlaku untuk gambar, video, dan stiker diam"]],
    async run(x) {
      const key = effectKey(String(x.args).trim().toLowerCase().split(/\s+/)[0]);
      if (!key) throw new Usage();
      return filterMedia(x, EFFECTS[key][1], { label: key });
    },
  },
  rotate: {
    needs: ["image", "video"],
    usage: () => [".rotate [90|180|270|kiri|kanan]", ".rotate 90", ["90 / kanan = putar searah jarum jam, 270 / kiri = berlawanan"]],
    async run(x) {
      const a = String(x.args).trim().toLowerCase();
      const vf = { 90: "transpose=1", kanan: "transpose=1", 180: "hflip,vflip", 270: "transpose=2", kiri: "transpose=2" }[a];
      if (!vf) throw new Usage();
      return filterMedia(x, vf, { label: "putar" });
    },
  },
  resize: {
    needs: ["image", "video"],
    usage: () => [".resize [ukuran]", ".resize 720", ["Lebar saja (.resize 720), lebar x tinggi (.resize 800x600), atau persen (.resize 50%)"]],
    async run(x) {
      const vf = resizeFilter(x.args);
      if (!vf) throw new Usage();
      return filterMedia(x, vf, { label: "resize" });
    },
  },
  crop: {
    needs: ["image", "video"],
    usage: () => [".crop [rasio]", ".crop 16:9", ["Potong bagian tengah sesuai rasio: 1:1, 16:9, 9:16, 4:3, dst. Tanpa rasio = 1:1"]],
    async run(x) {
      const r = ratioOf(x.args || "1:1");
      if (!r) throw new Usage();
      const [A, B] = r;
      const vf = `crop='if(gt(iw/ih,${A}/${B}),ih*${A}/${B},iw)':'if(gt(iw/ih,${A}/${B}),ih,iw*${B}/${A})'`;
      return filterMedia(x, vf, { label: "crop" });
    },
  },
  hd: {
    needs: ["image"],
    usage: () => [".hd", "kirim gambar dengan caption .hd", ["Perbesar 2x + pertajam (maks 4096 px), dikirim sebagai file supaya tidak dikompres WhatsApp", "Catatan: ini peningkatan biasa (lanczos + sharpen), bukan AI"]],
    async run(x) {
      return filterMedia(x, "scale='min(iw*2,4096)':'min(ih*2,4096)':force_original_aspect_ratio=decrease:flags=lanczos,unsharp=5:5:0.9:5:5:0.0", { asDoc: true, label: "hd" });
    },
  },
  topdf: {
    needs: ["image"],
    usage: () => [".topdf", "kirim gambar dengan caption .topdf", ["Gambar jadi file PDF (ukuran A4)"]],
    async run(x) {
      const out = x.tmp("page.jpg");
      await ff(["-i", x.file, "-frames:v", "1", "-vf", "scale='min(2400,iw)':'min(2400,ih)':force_original_aspect_ratio=decrease,format=yuvj420p", "-q:v", "3", out]);
      const jpg = fs.readFileSync(out);
      const size = jpegSize(jpg);
      if (!size) throw new Error("gambar tidak bisa diproses jadi PDF");
      return x.send({ document: jpegToPdf(jpg, size.w, size.h), mimetype: "application/pdf", fileName: `${baseName(x.fileName, "gambar")}.pdf` });
    },
  },
  ocr: {
    needs: ["image", "sticker", "video"],
    usage: () => [".ocr", "kirim gambar dengan caption .ocr", ["Salin teks yang ada di gambar. Memakai AI baca-gambar (Gemini / OpenRouter di config.js)"]],
    async run(x) {
      const png = await firstFrame(x, "ocr.png");
      const jpg = x.tmp("ocr.jpg");
      await ff(["-i", png, "-vf", "scale='min(2000,iw)':'min(2000,ih)':force_original_aspect_ratio=decrease", "-q:v", "3", jpg]);
      const [{ askVision }, stickers] = await Promise.all([import("./vision.js"), import("./stickers.js")]);
      const text = await askVision({
        buffer: fs.readFileSync(jpg),
        mime: "image/jpeg",
        prompt: "Salin SEMUA teks yang terlihat di gambar ini persis apa adanya, urut dari atas ke bawah. Jangan menambah komentar atau penjelasan. Kalau tidak ada teks sama sekali, jawab hanya: (tidak ada teks)",
      });
      const clean = stickers.extract(text).text.trim();
      return x.reply(`\`OCR\`\n\n${clean || "(tidak ada teks)"}`);
    },
  },
};

// nama lain -> nama perintah
const ALIASES = {
  s: ["stiker", "sticker", "stickergif"],
  snormal: ["stikernormal", "stickernormal", "sfull"],
  sbulat: ["scircle", "sround"],
  swm: ["wm", "take"],
  smeme: ["stickermeme"],
  meme: ["memegen"],
  toimg: ["toimage", "tofoto", "tojpg", "topng"],
  togif: ["stickertogif", "stiker2gif"],
  tomp4: ["tovideo"],
  tomp3: ["toaudio", "mp3", "tomusic"],
  tovn: ["tovoice", "tovoicenote"],
  kompres: ["compress", "kecilkan"],
  potong: ["trim", "cut"],
  speed: ["kecepatan"],
  reverse: ["mundur"],
  mute: ["bisu"],
  frame: ["thumb", "ambilframe"],
  volume: ["vol"],
  efek: [...Object.keys(EFFECTS), ...Object.keys(EFFECT_ALIAS), "effect", "filter"],
  rotate: ["putar"],
  hd: ["upscale", "jernih", "remini"],
  topdf: ["pdf", "imgtopdf"],
  ocr: ["totext", "bacateks"],
};
const CANON = {};
for (const name of Object.keys(CMDS)) {
  CANON[name] = name;
  for (const a of ALIASES[name] || []) CANON[a] = name;
}

export const isMediaCommand = (cmd) => Object.prototype.hasOwnProperty.call(CANON, cmd);
export const commandNames = () => Object.keys(CMDS);

// ---------- dipakai Kontrol Chat (web localhost) ----------
// Daftar alat media beserta jenis file yang dibutuhkan, contoh pemakaian, dan petunjuknya.
export function toolList() {
  return Object.entries(CMDS).map(([name, def]) => {
    let title = `.${name}`, example = "", extra = [];
    try { [title, example, extra] = def.usage(); } catch {}
    return { name, needs: def.needs, title, example, extra: extra || [] };
  });
}

// Jalankan alat media atas file unggahan (tanpa pesan WhatsApp). Hasil langsung dikirim ke `jid`.
// Mengembalikan daftar catatan (mis. "hasil dipotong") untuk ditampilkan di web.
export async function runTool({ sock, jid, name, args = "", buffer, ext = "bin" }) {
  const key = CANON[String(name || "").toLowerCase()];
  const def = CMDS[key];
  if (!def) throw new Error(`alat ".${name}" tidak dikenal`);
  const L = limits();
  if (!buffer?.length) throw new Error("file belum diunggah");
  if (buffer.length > L.maxBytes) throw new Error(`file kegedean (${sizeText(buffer.length)}), maksimal ${sizeText(L.maxBytes)}`);
  const extLow = String(ext || "bin").toLowerCase().replace(/^\./, "");
  const fakeMime = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", bmp: "image/bmp", heic: "image/heic", webp: "image/webp",
    mp4: "video/mp4", mkv: "video/x-matroska", mov: "video/quicktime", webm: "video/webm", "3gp": "video/3gpp", avi: "video/x-msvideo",
    mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", opus: "audio/ogg", aac: "audio/aac", flac: "audio/flac", amr: "audio/amr" }[extLow] || "";
  let kind = kindOf("documentMessage", { mimetype: fakeMime, fileName: `x.${extLow}` });
  if (isWebp(buffer)) kind = "sticker";
  if (!kind) throw new Error("jenis file tidak dikenali (pakai gambar, video, audio, atau stiker .webp)");
  if (!def.needs.includes(kind)) {
    throw new Error(`.${key} butuh ${def.needs.map((k) => KIND_NAME[k]).join(" / ")}, sedangkan file ini ${KIND_NAME[kind]}`);
  }
  const notes = [];
  await slot(() =>
    withTmp(async (dir) => {
      const file = path.join(dir, `input.${kind === "sticker" ? "webp" : extLow}`);
      fs.writeFileSync(file, buffer);
      const x = {
        sock, msg: null, jid, args: String(args || ""), kind, buf: buffer, file, dir,
        sound: null, soundMeta: null, getSound: async () => null,
        fileName: "", duration: 0,
        tmp: (n) => path.join(dir, n),
        reply: async (t) => { notes.push(String(t)); },
        send: (content) => sock.sendMessage(jid, content),
      };
      await def.run(x);
    })
  );
  return notes;
}

// ---------- penangan utama ----------
// c: { sock, msg, jid, cmd, args, download(ref) -> Buffer, usageMsg, failMsg }
export async function handle(c) {
  const { sock, msg, jid, usageMsg, failMsg } = c;
  const name = CANON[c.cmd];
  const def = CMDS[name];
  if (!def) return;
  const reply = (text) => sock.sendMessage(jid, { text }, { quoted: msg });
  // perintah efek langsung (.bw, .blur, dst) = .efek [nama]
  const args = name === "efek" && effectKey(c.cmd) ? effectKey(c.cmd) : c.args || "";
  const showUsage = () => {
    const [title, example, extra] = def.usage();
    return reply(usageMsg(title, example, extra));
  };

  try {
    const L = limits();
    const found = findMedia(msg);
    if (!found) return await showUsage();
    // stiker bersuara dipakai untuk perintah audio (.tomp3 .tovn .bass dst): yang diambil adalah suara di dalam stikernya
    const soundAsAudio = found.kind === "sticker" && !def.needs.includes("sticker") && def.needs.includes("audio");
    if (soundAsAudio && !found.sound) {
      return await reply(failMsg(name, ["Stiker ini tidak punya suara. Reply stiker BERSUARA (yang ada ikon gelombang suaranya), atau reply voice note/video."]));
    }
    if (!def.needs.includes(found.kind) && !soundAsAudio) {
      return await reply(failMsg(name, [`Media yang dikirim adalah ${KIND_NAME[found.kind]}, perintah ini butuh ${def.needs.map((k) => KIND_NAME[k]).join(" / ")}.`]));
    }
    if (found.size > L.maxBytes) return await reply(failMsg(name, [`File kegedean (${sizeText(found.size)}), maksimal ${sizeText(L.maxBytes)}`]));

    if (isBusy()) reply("antri dulu ya, ada proses lain yang lagi jalan...").catch(() => {});
    await slot(() =>
      withTmp(async (dir) => {
        const buf = soundAsAudio ? await c.download(found.sound) : await c.download(found.ref);
        if (!buf?.length) throw new Error("media gagal diunduh dari WhatsApp (mungkin sudah kedaluwarsa), kirim ulang");
        if (buf.length > L.maxBytes) throw new Error(`file kegedean (${sizeText(buf.length)}), maksimal ${sizeText(L.maxBytes)}`);
        const file = path.join(dir, soundAsAudio ? "input.ogg" : `input.${extFor(found.kind, found.content)}`);
        fs.writeFileSync(file, buf);
        const x = {
          sock, msg, jid, args, kind: soundAsAudio ? "audio" : found.kind, buf, file, dir,
          sound: found.sound, // referensi unduh audio kalau ini stiker bersuara
          soundMeta: found.content?.audioMessage || null,
          getSound: () => c.download(found.sound),
          fileName: soundAsAudio ? "suara-stiker" : found.content?.fileName || "",
          duration: Number(found.content?.seconds) || 0,
          tmp: (n) => path.join(dir, n),
          reply,
          send: (content) => sock.sendMessage(jid, content, { quoted: msg }),
        };
        if (!soundAsAudio && isWebp(buf)) x.kind = "sticker"; // stiker yang dikirim sebagai dokumen/gambar
        await def.run(x);
      })
    );
  } catch (e) {
    if (e instanceof Usage) return showUsage();
    console.error(`Error media .${c.cmd}:`, e.message);
    await reply(failMsg(name, [e.noEncoder ? "ffmpeg kamu belum punya encoder yang dibutuhkan. Di Termux: pkg upgrade ffmpeg" : e.message]));
  }
}
