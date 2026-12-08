// .stcaudio -- bikin STICKER BERSUARA asli WhatsApp (yang ada ikon gelombang suaranya).
//
// Cara kerja formatnya (hasil reverse-engineering komunitas, belum dipublikasikan WhatsApp):
//   - sticker = WebP 512x512 (animasi kalau sumbernya video), audio = Ogg/Opus
//   - keduanya diunggah terpisah, lalu audio ditempel di dalam stickerMessage (field 26)
//     dan dibungkus Message.audioStickerMessage (field 134, FutureProofMessage)
//   - Baileys belum mengenal field itu, jadi encoder protobuf-nya di-patch SAAT RUNTIME
//     (node_modules tidak diubah, jadi aman walau Baileys di-update/di-install ulang).
//     Kalau Baileys versi baru sudah mendukung sendiri, patch otomatis dilewati.
//
// Butuh ffmpeg (dengan libwebp & libopus): pkg install ffmpeg
import * as baileysNs from "@whiskeysockets/baileys";
import pino from "pino";
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import config from "../config.js";

const B = baileysNs.prepareWAMessageMedia ? baileysNs : baileysNs.default;

const cfg = () => ({
  maxSeconds: 120,                 // durasi maksimal sticker (detik); audio/video lebih panjang dipotong
  maxVideoBytes: 100 * 1024 * 1024, // ukuran maksimal video input (video besar dikompres dulu sebelum jadi sticker)
  maxAudioBytes: 20 * 1024 * 1024, // ukuran maksimal audio input
  pendingTtlMs: 5 * 60 * 1000,     // audio disimpan sementara selama ini
  maxAnimatedBytes: 1000 * 1000,   // target ukuran sticker animasi (1 MB); video dikompres kualitasnya sampai muat
  maxStaticBytes: 95 * 1000,       // batas sticker diam WhatsApp 100 KB
  maxParallel: 2,                  // proses .stcaudio yang boleh jalan bersamaan (sisanya antre otomatis)
  webpLevel: 4,                    // 0 = tercepat, 6 = file paling kecil (lebih lambat). 4 = lebih kecil di kualitas yang sama
  fps: 15,                         // fps sticker gerak, DIKUNCI (supaya lancar). Yang dikorbankan: kualitas & ketajaman, bukan fps
  precompress: true,               // video DIKOMPRES DULU (bertahap makin kecil) sampai muat jadi sticker gerak; false = langsung encode
  staticFallback: true,            // video panjang yang tak muat batas ukuran -> jadi sticker diam (suara tetap penuh)
  ...(config.stcaudio || {}),
});

export const limits = () => {
  const { maxSeconds, maxVideoBytes, maxAudioBytes, pendingTtlMs } = cfg();
  return { maxSeconds, maxVideoBytes, maxAudioBytes, pendingTtlMs };
};

export const formatSize = (b) => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`);

// ---------- status sementara per pengguna (di RAM) ----------
// { audio: Buffer | null, visual: referensi gambar/video | null, at: timestamp }
//   audio null = bot lagi menunggu audio, visual null = bot lagi menunggu gambar/video
const pending = new Map();

export function getPending(key) {
  const p = pending.get(key);
  if (!p) return null;
  if (Date.now() - p.at > cfg().pendingTtlMs) {
    pending.delete(key);
    return null;
  }
  return p;
}
export const setPending = (key, audio = null, visual = null) => pending.set(key, { audio, visual, at: Date.now() });
export const clearPending = (key) => pending.delete(key);

// buang yang kedaluwarsa supaya buffer audio tidak menumpuk di RAM
setInterval(() => {
  const ttl = cfg().pendingTtlMs;
  for (const [k, p] of pending) if (Date.now() - p.at > ttl) pending.delete(k);
}, 60 * 1000).unref();

// ---------- patch protobuf Baileys (runtime) ----------
// Mengembalikan { ok, patched, reason }
//   ok      : encoder sekarang bisa menulis sticker bersuara
//   patched : true kalau kita yang menambahkan dukungannya (false = Baileys sudah mendukung sendiri)
let patchState = null;
export function installSoundStickerPatch() {
  if (patchState) return patchState;
  try {
    const Msg = B.proto?.Message;
    if (!Msg?.StickerMessage?.encode || !Msg?.AudioMessage?.encode || !Msg?.FutureProofMessage?.encode) {
      return (patchState = { ok: false, patched: false, reason: "struktur protobuf Baileys tidak dikenali" });
    }
    let patched = false;

    // StickerMessage.audioMessage = field 26
    const stickerNative = Msg.StickerMessage.encode({ audioMessage: { url: "x" } }).finish().length > 0;
    if (!stickerNative) {
      const orig = Msg.StickerMessage.encode;
      Msg.StickerMessage.encode = function (m, w) {
        w = orig.call(this, m, w);
        if (m && m.audioMessage != null) Msg.AudioMessage.encode(m.audioMessage, w.uint32(210).fork()).ldelim(); // (26<<3)|2
        return w;
      };
      patched = true;
    }

    // Message.audioStickerMessage = field 134 (FutureProofMessage)
    const wrapperNative = Msg.encode({ audioStickerMessage: { message: { conversation: "x" } } }).finish().length > 0;
    if (!wrapperNative) {
      const orig = Msg.encode;
      Msg.encode = function (m, w) {
        w = orig.call(this, m, w);
        if (m && m.audioStickerMessage != null) Msg.FutureProofMessage.encode(m.audioStickerMessage, w.uint32(1074).fork()).ldelim(); // (134<<3)|2
        return w;
      };
      patched = true;
    }

    // uji hasil akhirnya: harus ada tag field 134 (B2 08) dan field 26 (D2 01) di dalam hasil encode
    const probe = Buffer.from(Msg.encode({ audioStickerMessage: { message: { stickerMessage: { audioMessage: { url: "x" } } } } }).finish());
    if (!probe.length) return (patchState = { ok: false, patched, reason: "patch gagal (hasil encode kosong)" });
    if (patched && !(probe.includes(Buffer.from([0xb2, 0x08])) && probe.includes(Buffer.from([0xd2, 0x01])))) {
      return (patchState = { ok: false, patched, reason: "patch gagal (field sticker bersuara tidak tertulis)" });
    }
    return (patchState = { ok: true, patched, reason: "" });
  } catch (e) {
    return (patchState = { ok: false, patched: false, reason: e.message });
  }
}

// ---------- patch DECODE (sisi terima) ----------
// Baileys membuang field yang tidak dikenalnya saat membaca pesan masuk. Akibatnya sticker bersuara dari orang lain
// terbaca sebagai sticker biasa (audionya hilang), makanya .swm / .tomp3 dulu "kehilangan suara".
// Di sini decoder di-patch supaya field 134 (audioStickerMessage) dan field 26 (stickerMessage.audioMessage) ikut terbaca.
function readVarint(b, i) {
  let v = 0, shift = 0;
  while (i < b.length) {
    const c = b[i++];
    v += (c & 0x7f) * 2 ** shift;
    if (!(c & 0x80)) return [v, i];
    shift += 7;
    if (shift > 49) break;
  }
  return [null, i];
}
// ambil isi (bytes) terakhir dari field `no` bertipe length-delimited di level paling atas buffer
function findField(b, no) {
  let i = 0, found = null;
  while (i < b.length) {
    let tag;
    [tag, i] = readVarint(b, i);
    if (tag === null) break;
    const wt = tag & 7, fn = Math.floor(tag / 8);
    if (wt === 0) { let v; [v, i] = readVarint(b, i); if (v === null) break; }
    else if (wt === 1) i += 8;
    else if (wt === 5) i += 4;
    else if (wt === 2) {
      let len; [len, i] = readVarint(b, i);
      if (len === null || i + len > b.length) break;
      if (fn === no) found = b.subarray(i, i + len);
      i += len;
    } else break;
  }
  return found;
}
// bytes yang akan dibaca oleh satu panggilan decode(reader, length)
function peek(r, l) {
  if (r instanceof Uint8Array) return l === undefined ? r : r.subarray(0, l);
  if (!r?.buf) return null;
  const end = l === undefined ? r.len : r.pos + l;
  return r.buf.subarray(r.pos, Math.min(end, r.len ?? end));
}

let decodeState = null;
export function installSoundStickerDecodePatch() {
  if (decodeState) return decodeState;
  try {
    const Msg = B.proto?.Message;
    if (!Msg?.decode || !Msg?.StickerMessage?.decode || !Msg?.AudioMessage?.decode || !Msg?.FutureProofMessage?.decode) {
      return (decodeState = { ok: false, reason: "struktur protobuf Baileys tidak dikenali" });
    }
    let patched = false;

    // contoh bytes: Message{ audioStickerMessage{ message{ stickerMessage{ audioMessage{url:"x"} } } } }
    const sample = installSoundStickerPatch().ok
      ? Buffer.from(Msg.encode({ audioStickerMessage: { message: { stickerMessage: { audioMessage: { url: "x" } } } } }).finish())
      : null;

    // StickerMessage.audioMessage (field 26): encode (sudah di-patch) lalu coba decode lagi
    const stBytes = sample ? Msg.StickerMessage.encode({ audioMessage: { url: "x" } }).finish() : null;
    const stNative = stBytes ? !!Msg.StickerMessage.decode(stBytes).audioMessage : false;
    if (!stNative) {
      const orig = Msg.StickerMessage.decode;
      Msg.StickerMessage.decode = function (r, l, e) {
        const raw = peek(r, l);
        const m = orig.call(this, r, l, e);
        try {
          if (m && !m.audioMessage && raw) {
            const a = findField(raw, 26);
            if (a) m.audioMessage = Msg.AudioMessage.decode(a);
          }
        } catch {}
        return m;
      };
      patched = true;
    }

    // Message.audioStickerMessage (field 134)
    const probeMsg = sample ? Msg.decode(sample) : null;
    if (!probeMsg?.audioStickerMessage) {
      const orig = Msg.decode;
      Msg.decode = function (r, l, e) {
        const raw = peek(r, l);
        const m = orig.call(this, r, l, e);
        try {
          if (m && !m.audioStickerMessage && raw) {
            const f = findField(raw, 134);
            if (f) m.audioStickerMessage = Msg.FutureProofMessage.decode(f);
          }
        } catch {}
        return m;
      };
      patched = true;
    }

    // uji: bytes contoh harus kembali utuh sampai ke audioMessage
    if (sample) {
      const back = Msg.decode(sample);
      if (!back.audioStickerMessage?.message?.stickerMessage?.audioMessage) {
        return (decodeState = { ok: false, patched, reason: "patch decode gagal (audio sticker tidak terbaca)" });
      }
    }
    return (decodeState = { ok: true, patched, reason: "" });
  } catch (e) {
    return (decodeState = { ok: false, reason: e.message });
  }
}

// Ambil sticker bersuara dari isi pesan (sudah di-unwrap atau belum).
// Mengembalikan { sticker, audio } (objek stickerMessage & audioMessage) atau null kalau stickernya tidak bersuara.
export function soundOf(m) {
  const st = m?.audioStickerMessage?.message?.stickerMessage || m?.stickerMessage;
  if (!st?.audioMessage) return null;
  return { sticker: st, audio: st.audioMessage };
}

// ---------- cache suara stiker (cadangan) ----------
// Saat stiker bersuara MASUK / TERKIRIM, referensi audionya diingat per ID pesan. Kalau nanti stiker itu di-reply (.swm dll)
// dan WhatsApp mengirim kutipannya tanpa audio, suaranya tetap bisa diambil dari cache ini (tidak hilang).
const soundCache = new Map(); // id pesan -> objek audioMessage
const SOUND_CACHE_MAX = 500;
const unwrapMsg = (m) => {
  let x = m;
  for (let i = 0; i < 4 && x; i++) {
    const n = x.ephemeralMessage?.message || x.viewOnceMessage?.message || x.viewOnceMessageV2?.message || x.viewOnceMessageV2Extension?.message || x.documentWithCaptionMessage?.message;
    if (!n) break;
    x = n;
  }
  return x || {};
};
export function rememberSoundById(id, audioMessage) {
  if (!id || !audioMessage) return;
  soundCache.delete(id);
  soundCache.set(id, audioMessage);
  while (soundCache.size > SOUND_CACHE_MAX) soundCache.delete(soundCache.keys().next().value);
}
export function rememberSound(msg) {
  try {
    const s = soundOf(unwrapMsg(msg?.message));
    if (s) rememberSoundById(msg.key?.id, s.audio);
  } catch {}
}
export const recallSound = (id) => (id ? soundCache.get(id) || null : null);

// gelombang suara (64 batang) dari file audio apa pun; undefined kalau gagal
export async function makeWaveform(audioBuf) {
  let dir = "";
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "stcwave-"));
    const src = path.join(dir, "a.bin");
    const pcm = path.join(dir, "w.pcm");
    fs.writeFileSync(src, audioBuf);
    await run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", src, "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", pcm]);
    return waveFromPcm(pcm);
  } catch {
    return undefined;
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- ffmpeg ----------
function run(cmd, args, { timeoutMs = 180000, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", capture ? "pipe" : "ignore", "pipe"] });
    let out = "", err = "";
    if (capture) p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => {
      p.kill("SIGKILL");
      reject(new Error("proses ffmpeg kelamaan, dibatalkan"));
    }, timeoutMs);
    p.on("error", (e) => {
      clearTimeout(timer);
      if (e.code === "ENOENT") reject(new Error("ffmpeg belum terpasang. Di Termux: pkg install ffmpeg"));
      else reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve(out);
      const last = err.trim().split("\n").pop() || `kode ${code}`;
      if (/Unknown encoder|Encoder .* not found/i.test(err)) return reject(new Error("ffmpeg kamu belum punya encoder libwebp/libopus. Di Termux: pkg install ffmpeg"));
      reject(new Error(`ffmpeg gagal: ${last}`));
    });
  });
}

async function probe(file, args) {
  return (await run("ffprobe", ["-v", "error", ...args, "-of", "csv=p=0", file], { capture: true, timeoutMs: 30000 })).trim();
}
const hasAudio = async (file) => (await probe(file, ["-select_streams", "a:0", "-show_entries", "stream=codec_type"])) === "audio";
async function duration(file) {
  const d = parseFloat(await probe(file, ["-show_entries", "format=duration"]).catch(() => ""));
  if (Number.isFinite(d) && d > 0) return d;
  // header tidak punya durasi -> hitung dengan membaca/decode seluruh audionya
  const t = await new Promise((resolve) => {
    const p = spawn("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-vn", "-f", "null", "-"], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (x) => (err += x));
    const timer = setTimeout(() => { p.kill("SIGKILL"); resolve(0); }, 60000);
    p.on("error", () => { clearTimeout(timer); resolve(0); });
    p.on("close", () => {
      clearTimeout(timer);
      const all = [...err.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)].pop();
      resolve(all ? +all[1] * 3600 + +all[2] * 60 + parseFloat(all[3]) : 0);
    });
  });
  if (!(t > 0)) throw new Error("durasi file tidak terbaca");
  return t;
}

// 64 batang gelombang suara (0-100) untuk ikon gelombang di sticker, dihitung dari PCM 8 kHz mono
// yang dibuat bersamaan dengan konversi audio (satu kali decode saja, lebih cepat).
function waveFromPcm(raw) {
  try {
    const buf = fs.readFileSync(raw);
    const n = Math.floor(buf.length / 2);
    const BARS = 64;
    if (!n) return undefined;
    const block = Math.max(1, Math.floor(n / BARS));
    const vals = [];
    for (let i = 0; i < BARS; i++) {
      let sum = 0, c = 0;
      for (let j = Math.min(i * block, n - 1); j < Math.min(n, (i + 1) * block); j++) { sum += Math.abs(buf.readInt16LE(j * 2)); c++; }
      vals.push(c ? sum / c : 0);
    }
    const max = Math.max(...vals) || 1;
    return Buffer.from(vals.map((v) => Math.max(1, Math.round((v / max) * 100))));
  } catch {
    return undefined;
  }
}

const imageExt = (mime = "") => (/png/.test(mime) ? "png" : /webp/.test(mime) ? "webp" : "jpg");

// kotak 1:1 512x512: gambar/video diperbesar sampai menutup kotak lalu dipotong di tengah (video 9:16 jadi persegi, tanpa pinggiran kosong)
const FIT = "scale=512:512:force_original_aspect_ratio=increase:flags=bicubic,crop=512:512,setsar=1,format=rgba";

// versi animasi: fps dikunci, resolusi internal bisa diturunkan (res < 512) lalu dibesarkan lagi ke 512x512.
// Gambar jadi lebih buram tapi ukuran file jauh lebih kecil, jadi fps tidak perlu dikorbankan.
const animFilter = (fps, res) =>
  `fps=${fps},crop='min(iw,ih)':'min(iw,ih)',setsar=1,` +
  (res < 512 ? `scale=${res}:${res}:flags=area,scale=512:512:flags=bilinear` : "scale=512:512:flags=bicubic") +
  ",format=yuv420p";

// ---------- antrean: beberapa proses jalan bersamaan (maxParallel, bawaan 2), sisanya antre ----------
let running = 0;
const waiters = [];
const maxParallel = () => Math.max(1, Number(cfg().maxParallel) || 2);
export const isFull = () => running >= maxParallel();
async function acquire() {
  while (running >= maxParallel()) await new Promise((r) => waiters.push(r));
  running++;
}
function release() {
  running = Math.max(0, running - 1);
  waiters.shift()?.();
}

// satu panggilan ffprobe: ada audio atau tidak + durasinya
async function probeAudio(file) {
  const out = await run("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type:format=duration", "-of", "default=nw=1", file], { capture: true, timeoutMs: 30000 }).catch(() => "");
  const has = /codec_type=audio/.test(out);
  const d = parseFloat(/duration=([\d.]+)/.exec(out)?.[1]);
  return { has, duration: Number.isFinite(d) && d > 0 ? d : 0 };
}

// [kualitas webp, resolusi internal] dari paling bagus ke paling kecil. FPS TIDAK PERNAH diturunkan (bawaan 15).
const STEPS = [[40, 512], [28, 384], [20, 320], [14, 256], [9, 224], [5, 192], [3, 160], [1, 128], [0, 96], [0, 64]];

// audio: Buffer | null (null = pakai suara asli video). kind: "image" | "video".
// Mengembalikan { webp, ogg, animated, seconds, note }
export async function buildSoundSticker(opts) {
  await acquire();
  try {
    return await buildInner(opts);
  } finally {
    release();
  }
}

async function buildInner({ audio, media, kind, mime }) {
  const c = cfg();
  let dir = "";
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "stcaudio-")); // folder unik per proses -> tidak bentrok
    const mFile = path.join(dir, kind === "image" ? `media.${imageExt(mime)}` : "media.mp4");
    fs.writeFileSync(mFile, media);
    let aFile = mFile;
    if (audio) {
      aFile = path.join(dir, "audio.bin");
      fs.writeFileSync(aFile, audio);
    }

    // 1) cek audio + durasi (satu ffprobe)
    const info = await probeAudio(aFile);
    if (!audio && !info.has) throw new Error("videonya tidak punya suara. Reply audio dengan .stcaudio untuk pakai audio lain.");
    const dur = info.duration || (await duration(aFile).catch(() => { throw new Error("audionya tidak terbaca"); }));
    const seconds = Math.min(c.maxSeconds, dur);

    // 2) audio -> Ogg/Opus + PCM untuk gelombang (satu ffmpeg), dan sticker WebP, DIKERJAKAN BERSAMAAN
    const oggFile = path.join(dir, "audio.ogg");
    const pcmFile = path.join(dir, "wave.pcm");
    const audioJob = (async () => {
      await run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", aFile,
        "-vn", "-map", "0:a:0", "-t", seconds.toFixed(2), "-c:a", "libopus", "-b:a", "32k", "-application", "voip", "-ar", "48000", "-ac", "1", "-f", "ogg", oggFile,
        "-vn", "-map", "0:a:0", "-t", seconds.toFixed(2), "-ac", "1", "-ar", "8000", "-f", "s16le", pcmFile]);
      if (!fs.existsSync(oggFile) || fs.statSync(oggFile).size < 200) throw new Error("audio hasil konversi kosong, coba audio lain");
    })();

    const webpFile = path.join(dir, "sticker.webp");
    const sampleFile = path.join(dir, "sample.webp");
    let animated = kind === "video";
    let note = "";
    const level = String(Number.isFinite(Number(c.webpLevel)) ? c.webpLevel : 2); // 0 (tercepat) - 6 (paling kecil)

    const FPS = Math.max(1, Math.round(Number(c.fps) || 15));
    const encode = async (out, { anim, q, res = 512, secs, seek = 0, src = mFile, fps = FPS }) => {
      const args = ["-y", "-hide_banner", "-loglevel", "error"];
      if (anim) args.push("-stream_loop", "-1"); // video pendek diulang sampai audio selesai
      else if (seek > 0) args.push("-ss", seek.toFixed(2));
      args.push("-i", src);
      if (anim) args.push("-t", secs.toFixed(2), "-vf", animFilter(fps, res));
      else args.push("-frames:v", "1", "-vf", FIT);
      args.push("-an", "-c:v", "libwebp", "-lossless", "0", "-compression_level", level, "-q:v", String(q), "-preset", "default");
      if (anim) args.push("-loop", "0");
      args.push(out);
      await run("ffmpeg", args, { timeoutMs: Math.max(180000, (anim ? secs : 1) * 10000) });
      return fs.statSync(out).size;
    };

    // Kompres video DULU (kotak 1:1, tanpa suara, fps & resolusi diturunkan bertahap) lalu baru jadi WebP.
    // Tiap tingkat dicoba sampai ukuran sticker muat; kalau semua tingkat gagal baru gerakan dipendekkan / jadi sticker diam.
    // Urutan "kualitas dijaga": resolusi 512 & fps asli dipertahankan selama mungkin. Yang dipakai untuk menghemat ukuran duluan
    // adalah denoise halus (hqdn3d: noise/grain video itu yang paling boros bytes, hampir tak terlihat), lalu kualitas WebP dari
    // tinggi ke sedang. Resolusi baru turun sedikit-sedikit (512 -> 448 -> 384), fps paling terakhir.
    const LEVELS = c.precompress === false
      ? [{ res: 512, fps: FPS, raw: true }]
      : [
          { res: 512, fps: FPS, dn: "hqdn3d=1.5:1.5:6:6" },
          { res: 448, fps: FPS, dn: "hqdn3d=2:2:8:8" },
          { res: 384, fps: FPS, dn: "hqdn3d=3:3:9:9" },
          { res: 384, fps: Math.min(FPS, 12), dn: "hqdn3d=3:3:10:10" },
          { res: 320, fps: Math.min(FPS, 10), dn: "hqdn3d=4:4:10:10" },
          // darurat: video panjang/berat -> hanya potongan awal yang digerakkan & diulang terus selama audio main (tetap GERAK)
          { res: 320, fps: Math.min(FPS, 10), dn: "hqdn3d=4:4:10:10", maxSecs: 8 },
          { res: 256, fps: Math.min(FPS, 8), dn: "hqdn3d=5:5:12:12", maxSecs: 5 },
          { res: 192, fps: Math.min(FPS, 8), dn: "hqdn3d=6:6:12:12", maxSecs: 3 },
        ];
    const QUALITIES = [62, 52, 44, 36, 28, 20]; // kualitas WebP dari terbaik; tidak pernah dijatuhkan ke angka sangat rendah dulu
    // hasil antara hampir tanpa kehilangan (crf 16) -- tujuannya hanya mempercepat & merapikan, kualitas dipertahankan
    const precompress = (src, out, { res, fps, dn }, secs = seconds) =>
      run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", src, "-t", secs.toFixed(2), "-an",
        "-vf", `crop='min(iw,ih)':'min(iw,ih)',scale=${res}:${res}:flags=lanczos,${dn},fps=${fps},setsar=1,format=yuv420p`,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out],
        { timeoutMs: Math.max(180000, secs * 8000) });

    const visualJob = (async () => {
      let ok = false;
      if (animated) {
        const budget = c.maxAnimatedBytes * 0.94;
        for (let li = 0; li < LEVELS.length && !ok; li++) {
          const lv = LEVELS[li];
          const final = li === LEVELS.length - 1;
          const lvSecs = Math.min(seconds, lv.maxSecs || seconds); // durasi gerakan di tingkat ini
          const probeSecs = Math.min(lvSecs, 1);
          let src = mFile;
          if (!lv.raw) {
            const small = path.join(dir, `small${li}.mp4`);
            try {
              await precompress(mFile, small, lv, lvSecs);
              if (fs.existsSync(small) && fs.statSync(small).size > 500) src = small;
            } catch (e) {
              console.error(`[stcaudio] kompres tingkat ${li + 1} gagal (${e.message}), pakai video asli`);
            }
          }
          // tangga kualitas untuk tingkat ini: tidak ada gunanya resolusi di atas hasil kompres
          const ladder = QUALITIES.map((q) => [q, lv.res]);
          const n = ladder.length;
          const sizes = new Array(n).fill(0);
          const encAt = (i, out, secs) => { const [q, res] = ladder[i]; return encode(out, { anim: true, q, res, secs, src, fps: lv.fps }); };
          const probeAt = (idx) => Promise.all(idx.filter((i) => !sizes[i]).map(async (i) => {
            sizes[i] = await encAt(i, path.join(dir, `probe${li}_${i}.webp`), probeSecs);
          }));
          const fits = (i) => sizes[i] && (sizes[i] / probeSecs) * lvSecs <= budget;
          // 1) tes ukuran 1 detik pertama di beberapa kualitas (bersamaan), 2) pilih yang terbaik yang muat -> satu encode penuh
          const quick = lvSecs <= 3; // klip pendek: lewati tes ukuran, langsung encode (turun tingkat kalau kegedean)
          let pick;
          if (quick) pick = Math.min(1, n - 1);
          else {
            const pts = [...new Set([2, 5, 8].map((v) => Math.min(v, n - 1)))];
            await probeAt(pts);
            const fi = pts.findIndex(fits);
            if (fi === -1) await probeAt([n - 1]);
            else {
              const prev = fi === 0 ? -1 : pts[fi - 1];
              await probeAt(Array.from({ length: pts[fi] - prev - 1 }, (_, k) => prev + 1 + k));
            }
            pick = sizes.findIndex((_, i) => fits(i));
          }
          let secs = lvSecs;
          let shortNote = "";
          if (pick < 0 && final) {
            // tingkat terakhir pun tak muat: gerakan diulang lebih pendek (suara tetap penuh)
            const lastTested = sizes.map((z, i) => (z ? i : -1)).filter((i) => i >= 0).pop();
            if (lastTested !== undefined) {
              pick = Math.min(5, lastTested);
              secs = Math.min(lvSecs, Math.max(1, Math.floor(budget / (sizes[pick] / probeSecs))));
              if (secs < 1) pick = -1; // benar-benar mustahil -> sticker diam
              else shortNote = `gerakan stickernya diulang tiap ${secs} detik (tetap ${lv.fps} fps), suaranya tetap penuh.`;
            }
          }
          if (pick >= 0) {
            for (let i = pick; i < n; i++) {
              const size = await encAt(i, webpFile, secs);
              if (size <= c.maxAnimatedBytes) { ok = true; break; }
            }
          }
          if (ok) {
            console.log(`[stcaudio] sticker gerak OK: tingkat ${li + 1}, ${lv.res}px, ${lv.fps} fps, ${secs.toFixed(0)} dtk gerakan, ${formatSize(fs.statSync(webpFile).size)}`);
            const parts = [];
            if (li > 0) parts.push(`videonya dikompres dulu (${lv.res}px, ${lv.fps} fps, kualitas dijaga) supaya muat jadi sticker gerak`);
            if (shortNote) parts.push(shortNote);
            note = parts.map((x) => x.replace(/\.$/, "")).join(", lalu ");
            if (note) note = note.charAt(0).toUpperCase() + note.slice(1) + ".";
          }
        }
        if (!ok) {
          note = "";
          if (c.staticFallback === false) {
            throw new Error(`hasil sticker lebih dari ${formatSize(c.maxAnimatedBytes)} walau sudah dikompres bertahap, coba video yang lebih pendek/sederhana`);
          }
          animated = false; // jatuh ke sticker diam, suara tetap penuh
          note = `videonya terlalu panjang/berat buat jadi sticker gerak walau sudah dikompres bertahap (batas ${formatSize(c.maxAnimatedBytes)}), jadi dibikin sticker diam dengan suara penuh.`;
        }
      }
      if (!animated) {
        const seek = kind === "video" ? Math.min(1, seconds / 2) : 0;
        for (const q of [80, 65, 50, 35, 20]) {
          const size = await encode(webpFile, { anim: false, q, secs: 0, seek });
          if (size <= c.maxStaticBytes) { ok = true; break; }
        }
        if (!ok) throw new Error(`hasil sticker lebih dari ${formatSize(c.maxStaticBytes)} walau sudah dikecilkan, coba gambar lain`);
      }
    })();

    await Promise.all([audioJob, visualJob]);
    const waveform = waveFromPcm(pcmFile);
    const webp = fs.readFileSync(webpFile);
    return { webp, ogg: fs.readFileSync(oggFile), waveform, animated: webp.subarray(0, 64).includes("ANIM"), seconds: Math.max(1, Math.ceil(seconds)), note };
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- kirim ----------
// quotedMsg (opsional): pesan yang di-reply
// Mengembalikan { id, fallback }  -- fallback true = sticker bersuara gagal, dikirim sticker + VN terpisah
export async function sendSoundSticker(sock, jid, { webp, ogg, waveform, animated, seconds }, quotedMsg) {
  const st = installSoundStickerPatch();
  if (!st.ok) throw new Error(`Baileys yang terpasang belum bisa kirim sticker bersuara (${st.reason})`);

  const quote = quotedMsg?.message ? { quoted: quotedMsg } : {};
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const opts = { upload: sock.waUploadToServer, logger: pino({ level: "silent" }) };
      const [sticker, audio] = await Promise.all([
        B.prepareWAMessageMedia({ sticker: webp }, opts),
        B.prepareWAMessageMedia({ audio: ogg, mimetype: "audio/ogg; codecs=opus", ptt: true, seconds }, opts),
      ]);

      // gelombang & durasi diisi sendiri (jangan bergantung pada hasil Baileys yang bisa kosong)
      const audioMessage = { ...audio.audioMessage, ptt: true, seconds, mimetype: "audio/ogg; codecs=opus" };
      if (waveform?.length) audioMessage.waveform = waveform;

      const stickerMessage = {
        ...sticker.stickerMessage,
        mimetype: "image/webp",
        isAnimated: !!animated,
        audioMessage,
      };
      if (quotedMsg?.message) {
        stickerMessage.contextInfo = {
          stanzaId: quotedMsg.key.id,
          participant: quotedMsg.key.participant || quotedMsg.key.remoteJid,
          quotedMessage: quotedMsg.message,
        };
      }

      const messageId = (B.generateMessageIDV2 || B.generateMessageID)(sock.user?.id);
      await sock.relayMessage(jid, { audioStickerMessage: { message: { stickerMessage } } }, { messageId });
      rememberSoundById(messageId, audioMessage); // stiker kiriman bot sendiri juga bisa di-.swm lagi
      return { id: messageId, fallback: false };
    } catch (e) {
      lastErr = e;
      console.error(`[stcaudio] kirim percobaan ${attempt} gagal:`, e.message);
      if (attempt < 2) await new Promise((r) => setTimeout(r, 1500));
    }
  }

  // cadangan: kirim sticker biasa + voice note supaya suaranya tetap sampai
  try {
    await sock.sendMessage(jid, { sticker: webp }, quote);
    await sock.sendMessage(jid, { audio: ogg, mimetype: "audio/ogg; codecs=opus", ptt: true, seconds, ...(waveform?.length ? { waveform } : {}) }, quote);
    return { id: null, fallback: true };
  } catch (e) {
    throw new Error(`gagal kirim sticker bersuara (${lastErr?.message || e.message})`);
  }
}
