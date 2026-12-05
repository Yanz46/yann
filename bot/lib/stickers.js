// Stiker otomatis: AI boleh menulis tag [stiker:NAMA] di akhir jawabannya, lalu bot
// menghapus tag itu dari teks dan mengirim file stikernya. Daftar stiker ada di config.js -> stickers.
// File stiker (.webp) ditaruh di folder "stickers" (lokasi bisa diganti lewat env YANN_STICKER_DIR).
import fs from "fs";
import path from "path";
import config from "../config.js";

const DIR = process.env.YANN_STICKER_DIR || "stickers";
const cfg = () => config.stickers || {};
const TAG = /\[\s*(?:stiker|sticker)\s*:\s*([\w-]+)\s*\]/gi;

// Stiker yang aktif = ada di config DAN filenya benar-benar ada
export function list() {
  if (cfg().enabled === false) return [];
  return (cfg().list || []).filter((s) => s?.name && s?.file && fs.existsSync(path.join(DIR, s.file)));
}

// Tambahkan aturan stiker ke system prompt AI
export function withStickers(base) {
  const l = list();
  if (!l.length) return base;
  return (
    base +
    " STIKER: kamu bisa ngirim stiker. Kalau situasinya pas banget, tulis tag [stiker:NAMA] di AKHIR balasan " +
    "(boleh tag doang tanpa teks). Pake seperlunya aja, kira-kira 1 dari 4 balasan, jangan tiap chat, " +
    "jangan dua stiker sekaligus. Daftar stiker: " +
    l.map((s) => `${s.name} = ${s.when || "bebas"}`).join("; ") +
    "."
  );
}

// Pisahkan tag stiker dari teks jawaban
export function extract(answer) {
  let name = null;
  const text = String(answer || "")
    .replace(TAG, (_, n) => { name ||= n.toLowerCase(); return ""; })
    .replace(/[ \t]+$/gm, "")
    .trim();
  return { text, name };
}

// Jeda antar stiker per chat (minGap = minimal berapa balasan sejak stiker terakhir)
const since = new Map();
export function allow(jid) {
  const gap = cfg().minGap ?? 3;
  return (since.get(jid) ?? gap) >= gap;
}
export function tick(jid, sentSticker) {
  since.set(jid, sentSticker ? 0 : (since.get(jid) ?? cfg().minGap ?? 3) + 1);
}

const cache = new Map();
export function load(name) {
  const s = list().find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  if (!s) return null;
  if (!cache.has(s.file)) cache.set(s.file, fs.readFileSync(path.join(DIR, s.file)));
  return cache.get(s.file);
}
