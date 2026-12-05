// .swhd -- video pribadi per nomor, disimpan di database Supabase (Postgres + Storage).
// Alur: kirim video (dokumen = kualitas asli) dengan caption .swhd -> masuk database atas nama nomor pengirim
// -> bot mengunduh ulang dari database -> dikirim sebagai VIDEO ke pengirim itu sendiri.
// Tiap nomor hanya bisa melihat / meminta / menghapus videonya sendiri.
// Hanya memakai REST Supabase lewat fetch (tanpa paket tambahan). Setup: lihat swhd-supabase.sql
import { spawn } from "child_process";
import crypto from "crypto";
import dns from "dns";
import net from "net";
import fs from "fs";
import os from "os";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import config from "../config.js";

// Termux/HP: IPv6 sering "nyangkut" sehingga fetch gagal menghubungi Supabase. Pakai IPv4 lebih dulu & cepat pindah bila gagal.
try { dns.setDefaultResultOrder("ipv4first"); } catch {}
try { net.setDefaultAutoSelectFamilyAttemptTimeout?.(500); } catch {}

const NATIVE = [".mp4", ".mov", ".m4v", ".3gp"];      // dicek dulu, dikonversi hanya jika perlu
const CONVERT = [".mkv", ".webm", ".avi"];            // dikonversi ke mp4 H.264 (butuh ffmpeg)
const EXTS = [...NATIVE, ...CONVERT];
const MIME = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".3gp": "video/3gpp", ".mkv": "video/x-matroska", ".webm": "video/webm", ".avi": "video/x-msvideo" };

export const formatSize = (b) => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`);

// ---------- pengaturan ----------
const sb = () => {
  const c = config.swhd?.supabase || {};
  return {
    url: String(c.url || process.env.SUPABASE_URL || "").trim().replace(/\/+$/, ""),
    key: String(c.serviceKey || process.env.SUPABASE_SERVICE_KEY || "").trim(),
    bucket: c.bucket || "swhd",
    table: c.table || "swhd_videos",
    timeoutMs: c.timeoutMs || 180000,
  };
};
export const configured = () => !!(sb().url && sb().key);

// Kunci publishable / anon tidak boleh menulis (RLS memblokirnya). Harus secret / service_role.
function keyProblem(key) {
  if (/^sb_publishable_/.test(key)) return "kunci yang diisi adalah PUBLISHABLE. Pakai SECRET key (diawali sb_secret_) dari Project Settings -> API Keys";
  if (key.startsWith("eyJ")) {
    try {
      const role = JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString()).role;
      if (role && role !== "service_role") return `kunci yang diisi berperan "${role}". Pakai service_role (tab Legacy API keys) atau secret key sb_secret_`;
    } catch {}
  }
  return "";
}

// Batas per nomor (pengelola tidak kena batas jumlah/total). maxBytes = batas ukuran satu video
// (Supabase gratis: 50 MB per file).
export const limits = () => ({
  maxBytes: 50 * 1024 * 1024,
  maxVideos: 10,
  maxTotalBytes: 150 * 1024 * 1024,
  ...(config.swhd?.limits || {}),
});

// ---------- REST Supabase ----------
const encPath = (p) => p.split("/").map(encodeURIComponent).join("/");

async function req(method, urlPath, { json, body, headers = {}, raw = false } = {}) {
  const c = sb();
  const kp = keyProblem(c.key);
  if (kp) throw new Error(kp);
  const h = { apikey: c.key, ...headers };
  if (c.key.startsWith("eyJ")) h.Authorization = `Bearer ${c.key}`; // kunci lama (JWT); kunci baru sb_secret_ cukup di header apikey
  if (json !== undefined) h["Content-Type"] = "application/json";
  // Jaringan sering belum siap tepat saat bot baru menyala (atau sinyal HP goyang): coba ulang beberapa kali.
  const canRetry = !(body && typeof body.pipe === "function");
  const delays = [800, 2000, 4000];
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(c.url + urlPath, { method, headers: h, body: json !== undefined ? JSON.stringify(json) : body, signal: AbortSignal.timeout(c.timeoutMs) });
      break;
    } catch (e) {
      if (e.name === "TimeoutError") throw new Error("database timeout");
      if (!canRetry || attempt >= delays.length) {
        const code = e.cause?.code || e.code || "";
        throw new Error(`tidak bisa menghubungi database${code ? ` (${code})` : ""}: ${e.cause?.message || e.message}. Cek internet / SUPABASE_URL di config.js`);
      }
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
  }
  if (raw && res.ok) return res;
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  if (!res.ok && /row-level security|violates/i.test(String(data?.message || data))) {
    throw new Error("database menolak (RLS): kunci SUPABASE_SERVICE_KEY di .env bukan secret key. Pakai sb_secret_... (bukan publishable/anon) dari Project Settings -> API Keys");
  }
  if (!res.ok) throw new Error(`database ${res.status}: ${data?.message || data?.error || (typeof data === "string" ? data.slice(0, 120) : "gagal")}`);
  return data;
}

const COLS = "id,owner,name,path,size,mimetype,created_at";

// ---------- masa simpan: video otomatis terhapus dari database setelah ttlMinutes (bawaan 5 menit) ----------
export const ttlMs = () => Math.max(1, Number(config.swhd?.ttlMinutes ?? 5)) * 60000;
export const ttlLabel = () => `${Math.round(ttlMs() / 60000)} menit`;
export function remaining(row) {
  const left = new Date(row.created_at).getTime() + ttlMs() - Date.now();
  if (!(left > 0)) return "segera dihapus";
  return left >= 60000 ? `sisa ${Math.ceil(left / 60000)} menit` : `sisa ${Math.max(1, Math.round(left / 1000))} detik`;
}

// Hapus semua video (semua nomor) yang sudah lewat masa simpan. Mengembalikan jumlah yang dihapus.
export async function purgeExpired() {
  if (!configured()) return 0;
  const c = sb();
  const cutoff = new Date(Date.now() - ttlMs()).toISOString();
  let total = 0;
  for (let i = 0; i < 20; i++) {
    const rows = (await req("GET", `/rest/v1/${c.table}?created_at=lt.${encodeURIComponent(cutoff)}&select=id,path&order=created_at.asc&limit=100`)) || [];
    if (!rows.length) break;
    await req("DELETE", `/storage/v1/object/${c.bucket}`, { json: { prefixes: rows.map((r) => r.path) } });
    await req("DELETE", `/rest/v1/${c.table}?id=in.(${rows.map((r) => r.id).join(",")})`);
    total += rows.length;
    if (rows.length < 100) break;
  }
  return total;
}

// Sapu berkala (tahan restart bot, karena berdasarkan created_at di database).
// Mulai tertunda beberapa detik supaya jaringan siap; kegagalan jaringan dicatat sekali saja, bukan tiap putaran.
let sweeper = null;
export function startSweeper(log = () => {}) {
  if (sweeper) return;
  let down = false;
  const tick = async () => {
    try {
      const n = await purgeExpired();
      if (down) { down = false; log("database tersambung kembali"); }
      if (n) log(`${n} video kedaluwarsa dihapus dari database`);
    } catch (e) {
      if (!down) { down = true; log(`database belum bisa dihubungi, dicoba terus di latar belakang: ${e.message}`, true); }
    }
  };
  setTimeout(tick, 8000).unref?.();
  sweeper = setInterval(tick, 30000);
  sweeper.unref?.();
}

// Cek sambungan database (untuk .swhd cek)
export async function ping() {
  const c = sb();
  const t = Date.now();
  await req("GET", `/rest/v1/${c.table}?select=id&limit=1`);
  return Date.now() - t;
}

// Menunggu kiriman video setelah mengetik .swhd saja
const waiting = new Map();
const WAIT_MS = 2 * 60000;
export const waitLabel = () => "2 menit";
export const setWaiting = (id) => waiting.set(id, Date.now() + WAIT_MS);
export const clearWaiting = (id) => waiting.delete(id);
export const isWaiting = (id) => {
  const t = waiting.get(id);
  if (!t) return false;
  if (t < Date.now()) { waiting.delete(id); return false; }
  return true;
};

// Daftar video milik satu nomor (yang belum kedaluwarsa), urut waktu simpan
export async function list(owner) {
  const c = sb();
  const cutoff = new Date(Date.now() - ttlMs()).toISOString();
  return (await req("GET", `/rest/v1/${c.table}?owner=eq.${encodeURIComponent(owner)}&created_at=gte.${encodeURIComponent(cutoff)}&select=${COLS}&order=created_at.asc,id.asc`)) || [];
}

// Simpan video ke database atas nama owner. Mengembalikan baris yang tersimpan.
export async function add(owner, buffer, originalName, mimetype = "") {
  const c = sb();
  let ext = path.extname(originalName || "").toLowerCase();
  if (!EXTS.includes(ext)) {
    ext = /quicktime/.test(mimetype) ? ".mov" : /3gpp/.test(mimetype) ? ".3gp" : /matroska/.test(mimetype) ? ".mkv" : /webm/.test(mimetype) ? ".webm" : ".mp4";
  }
  const base = path.basename(originalName || "", path.extname(originalName || ""))
    .replace(/[^A-Za-z0-9._ -]/g, "_").replace(/^\.+/, "").slice(0, 80) || `video_${Date.now()}`;
  const id = crypto.randomUUID();
  const objPath = `${owner}/${id}${ext}`;

  await req("POST", `/storage/v1/object/${c.bucket}/${encPath(objPath)}`, { body: buffer, headers: { "Content-Type": MIME[ext] || "video/mp4", "x-upsert": "false" } });
  try {
    const rows = await req("POST", `/rest/v1/${c.table}`, {
      json: { id, owner, name: base + ext, path: objPath, size: buffer.length, mimetype: mimetype || MIME[ext] },
      headers: { Prefer: "return=representation" },
    });
    const row = Array.isArray(rows) ? rows[0] : rows;
    // hapus tepat waktu (cadangan: sapu berkala di startSweeper)
    setTimeout(() => remove(owner, [row]).catch(() => {}), ttlMs()).unref?.();
    return row;
  } catch (e) {
    await req("DELETE", `/storage/v1/object/${c.bucket}`, { json: { prefixes: [objPath] } }).catch(() => {});
    throw e;
  }
}

// Unduh ulang dari database ke file sementara -> { file, cleanup }
export async function download(row) {
  const c = sb();
  const tmp = path.join(os.tmpdir(), `swhd-${crypto.randomUUID()}${path.extname(row.name) || ".mp4"}`);
  const cleanup = () => fs.rmSync(tmp, { force: true });
  try {
    const res = await req("GET", `/storage/v1/object/authenticated/${c.bucket}/${encPath(row.path)}`, { raw: true });
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
    return { file: tmp, cleanup };
  } catch (e) { cleanup(); throw e; }
}

// Hapus dari storage + tabel (hanya baris milik owner itu)
export async function remove(owner, rows) {
  const c = sb();
  if (!rows.length) return;
  await req("DELETE", `/storage/v1/object/${c.bucket}`, { json: { prefixes: rows.map((r) => r.path) } });
  await req("DELETE", `/rest/v1/${c.table}?owner=eq.${encodeURIComponent(owner)}&id=in.(${rows.map((r) => r.id).join(",")})`);
}

// "3" | "2-4" | "1,3,5" -> daftar nomor (urut, unik). null kalau formatnya salah.
export function parseIndexes(text, total) {
  const out = new Set();
  for (const part of String(text).split(/[\s,]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) return null;
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < a || b > total) return null;
    for (let i = a; i <= b; i++) out.add(i);
  }
  return out.size ? [...out].sort((x, y) => x - y) : null;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => reject(Object.assign(new Error(e.code === "ENOENT" ? "ffmpeg belum terpasang (pkg install ffmpeg)" : e.message), { code: e.code })));
    p.on("close", (c) => (c === 0 ? resolve(out) : reject(new Error(`${cmd} gagal: ${err.trim().split("\n").pop() || "kode " + c}`))));
  });
}

// ---------- pemeriksaan & konversi ke MP4 (H.264 + AAC) ----------
async function probe(file) {
  const j = JSON.parse(await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file]));
  const v = (j.streams || []).find((x) => x.codec_type === "video");
  const a = (j.streams || []).find((x) => x.codec_type === "audio");
  return { v, a, dur: parseFloat(j.format?.duration) || 0 };
}

const CODEC_NAME = { hevc: "HEVC (H.265)", h264: "H.264", vp9: "VP9", vp8: "VP8", av1: "AV1", mpeg4: "MPEG-4", mpeg2video: "MPEG-2" };
const codecLabel = (c) => CODEC_NAME[c] || String(c || "?").toUpperCase();

// Memastikan video bisa diputar semua penonton: MP4 + H.264 (yuv420p) + AAC + faststart.
//  - Sudah aman            -> dikirim apa adanya (byte sama persis).
//  - Video sudah H.264     -> hanya dibungkus ulang ke mp4 (-c copy), kualitas 100% sama.
//  - Codec lain (HEVC dll) -> di-encode ulang ke H.264 dengan CRF rendah (nyaris tanpa kehilangan kualitas),
//                             resolusi, fps, dan rotasi tetap.
// Mengembalikan { file, cleanup, action: "asli"|"bungkus"|"konversi", from, to, srcSize, outSize }.
export async function toSendable(item) {
  const cv = config.swhd?.convert || {};
  const crf = cv.crf ?? 14, preset = cv.preset || "medium";
  const ext = path.extname(item.name).toLowerCase();
  const srcSize = fs.statSync(item.file).size;
  const same = { file: item.file, cleanup: () => {}, action: "asli", srcSize, outSize: srcSize };

  let info = null;
  try { info = await probe(item.file); } catch (e) {
    if (e.code === "ENOENT" || NATIVE.includes(ext)) return same; // tanpa ffprobe: kirim apa adanya seperti dulu
    throw e;
  }
  const { v, a } = info;
  if (!v) return same;

  const videoOk = v.codec_name === "h264" && (!v.pix_fmt || v.pix_fmt === "yuv420p");
  const audioOk = !a || a.codec_name === "aac";
  const container = [".mp4", ".m4v"].includes(ext);
  if (videoOk && audioOk && container && faststart(item.file) !== false) return same;

  const tmp = path.join(os.tmpdir(), `swhd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mp4`);
  const args = ["-y", "-hide_banner", "-loglevel", "error", "-i", item.file, "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "0"];
  if (videoOk) args.push("-c:v", "copy");
  else args.push(
    "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,format=yuv420p",
    "-c:v", "libx264", "-preset", preset, "-crf", String(crf), "-profile:v", "high", "-pix_fmt", "yuv420p",
    "-fps_mode", "passthrough",
  );
  if (!a) args.push("-an");
  else if (a.codec_name === "aac") args.push("-c:a", "copy");
  else args.push("-c:a", "aac", "-b:a", "192k");
  args.push("-movflags", "+faststart", tmp);

  try {
    await run("ffmpeg", args);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e.code === "ENOENT" ? e : new Error(`gagal mengubah video ke MP4 (${e.message.replace(/^ffmpeg gagal: /, "")})`);
  }
  return {
    file: tmp,
    cleanup: () => fs.rmSync(tmp, { force: true }),
    action: videoOk ? "bungkus" : "konversi",
    from: codecLabel(v.codec_name),
    to: "H.264",
    srcSize,
    outSize: fs.statSync(tmp).size,
  };
}

// Urutan atom mp4/mov: true = moov di depan (faststart), false = di belakang, null = bukan mp4/mov.
function faststart(file) {
  const fd = fs.openSync(file, "r");
  try {
    const total = fs.fstatSync(fd).size, head = Buffer.alloc(16);
    let pos = 0, moov = -1, mdat = -1;
    for (let i = 0; i < 64 && pos + 16 <= total; i++) {
      fs.readSync(fd, head, 0, 16, pos);
      let size = head.readUInt32BE(0);
      const type = head.toString("latin1", 4, 8);
      if (i === 0 && !["ftyp", "moov", "mdat", "wide", "free"].includes(type)) return null;
      if (size === 1) size = Number(head.readBigUInt64BE(8));
      else if (size === 0) size = total - pos;
      if (type === "moov" && moov < 0) moov = i;
      if (type === "mdat" && mdat < 0) mdat = i;
      if (moov >= 0 && mdat >= 0) break;
      if (size < 8) break;
      pos += size;
    }
    return moov >= 0 && mdat >= 0 ? moov < mdat : moov >= 0 ? true : null;
  } finally { fs.closeSync(fd); }
}

// Info file dalam format rapi (file tidak diubah sama sekali).
export async function inspect(item) {
  const head = `*${item.name}*`;
  let info;
  try { info = await probe(item.file); } catch {
    return `${head}\n📦 Ukuran  : ${formatSize(item.size)}\n⚠️ ffprobe tidak ada / gagal membaca (pkg install ffmpeg)`;
  }
  const { v, a, dur } = info;
  if (!v) return `${head}\n📦 Ukuran  : ${formatSize(item.size)}\n⚠️ Tidak ada track video di file ini`;

  const [n, d] = String(v.avg_frame_rate || "0/1").split("/").map(Number);
  const fps = d ? Math.round((n / d) * 100) / 100 : "?";
  const fast = faststart(item.file);
  const problems = [];
  if (v.codec_name !== "h264") problems.push(`Video ${codecLabel(v.codec_name)}, akan diubah otomatis ke H.264 saat dikirim`);
  if (v.pix_fmt && v.pix_fmt !== "yuv420p") problems.push(`Pixel format ${v.pix_fmt}, akan disesuaikan ke yuv420p`);
  if (a && a.codec_name !== "aac") problems.push(`Audio ${a.codec_name.toUpperCase()}, akan diubah ke AAC`);
  if (fast === false) problems.push("Struktur file belum faststart, akan dirapikan otomatis");
  if (dur > 90) problems.push("Durasi lebih dari 90 detik (batas video status)");

  return [
    head,
    `📦 Ukuran  : ${formatSize(item.size)}`,
    `⏱️ Durasi  : ${dur.toFixed(1)} detik`,
    `🎞️ Video   : ${codecLabel(v.codec_name)} · ${v.width}x${v.height} · ${fps} fps`,
    `🔊 Audio   : ${a ? `${a.codec_name.toUpperCase()} · ${a.channels || "?"} ch` : "tidak ada"}`,
    problems.length ? "\n" + problems.map((x) => `• ${x}`).join("\n") : "\n✅ Format sudah aman, dikirim apa adanya",
  ].join("\n");
}

// Nomor yang boleh memakai .swhd (selain HP nomor bot sendiri)
export const allowedNumbers = () =>
  [...new Set([...(config.swhd?.allowed || []), config.pairingNumber].map((n) => String(n || "").replace(/\D/g, "")).filter(Boolean))];

// Satu proses per nomor pada satu waktu
const locks = new Set();
export const lock = (id) => (locks.has(id) ? false : (locks.add(id), true));
export const unlock = (id) => locks.delete(id);
