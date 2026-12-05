// Pemuat file .env (tanpa paket tambahan, aman untuk Termux).
// Urutan pencarian: $YANN_ENV_FILE -> ./.env -> ../.env
// Nilai yang sudah ada di environment TIDAK ditimpa (env asli menang).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const candidates = [
  process.env.YANN_ENV_FILE,
  path.join(process.cwd(), ".env"),
  path.join(here, "..", ".env"),
].filter(Boolean);

export const envFile = candidates.find((f) => {
  try { return fs.statSync(f).isFile(); } catch { return false; }
}) || null;

if (envFile) {
  const text = fs.readFileSync(envFile, "utf8").replace(/^\uFEFF/, "");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    const q = v.match(/^"([^"]*)"|^'([^']*)'/); // nilai berkutip (komentar setelahnya diabaikan)
    if (q) v = q[1] ?? q[2];
    else v = v.replace(/\s+#.*$/, ""); // komentar di akhir baris
    if (process.env[m[1]] === undefined || process.env[m[1]] === "") process.env[m[1]] = v;
  }
}

// Helper: daftar dipisah koma -> array nomor bersih (hanya angka)
export const list = (name) =>
  String(process.env[name] || "").split(/[,\s;]+/).map((s) => s.replace(/[^0-9]/g, "")).filter(Boolean);
export const str = (name, fallback = "") => (process.env[name] ?? fallback).toString().trim();
