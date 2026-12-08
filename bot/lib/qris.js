// Penyimpanan gambar QRIS statis milik toko/pemilik bot (dipakai fitur .qr).
// Disimpan di folder "qris" (lokasi bisa diganti lewat env YANN_QRIS_DIR) sebagai qris.jpg / qris.png / qris.webp.
import fs from "fs";
import path from "path";

const DIR = process.env.YANN_QRIS_DIR || "qris";
const MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

// Kenali format gambar dari isi file (bukan dari nama / mimetype kiriman)
function detectExt(b) {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length > 12 && b.subarray(1, 4).toString("ascii") === "PNG") return "png";
  if (b.length > 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  return null;
}

// Gambar QRIS yang tersimpan: { buffer, mime, name } atau null
export function find() {
  try {
    const f = fs.readdirSync(DIR).find((x) => /^qris\.(jpg|png|webp)$/i.test(x));
    if (!f) return null;
    const ext = f.split(".").pop().toLowerCase();
    return { buffer: fs.readFileSync(path.join(DIR, f)), mime: MIME[ext], name: f };
  } catch {
    return null;
  }
}

export function save(buffer) {
  const ext = detectExt(buffer);
  if (!ext) throw new Error("file bukan gambar JPG/PNG/WEBP");
  if (buffer.length > 5 * 1024 * 1024) throw new Error("gambar terlalu besar (>5MB)");
  fs.mkdirSync(DIR, { recursive: true });
  for (const f of fs.readdirSync(DIR)) if (/^qris\.(jpg|png|webp)$/i.test(f)) fs.rmSync(path.join(DIR, f)); // hapus QRIS lama
  fs.writeFileSync(path.join(DIR, `qris.${ext}`), buffer);
  return { name: `qris.${ext}`, bytes: buffer.length };
}
