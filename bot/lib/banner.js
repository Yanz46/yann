// Banner/gambar untuk .menu. Disimpan di folder "banner" (bisa diganti lewat env YANN_BANNER_DIR)
// sebagai banner.jpg / banner.png / banner.webp. Kalau belum ada, dibuatkan banner bawaan lewat canvas.
import fs from "fs";
import path from "path";

const DIR = process.env.YANN_BANNER_DIR || "banner";
const RE = /^banner\.(jpg|png|webp)$/i;
const MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

function detectExt(b) {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length > 12 && b.subarray(1, 4).toString("ascii") === "PNG") return "png";
  if (b.length > 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  return null;
}

// Banner buatan owner: { buffer, mime } atau null
export function find() {
  try {
    const f = fs.readdirSync(DIR).find((x) => RE.test(x));
    if (!f) return null;
    return { buffer: fs.readFileSync(path.join(DIR, f)), mime: MIME[f.split(".").pop().toLowerCase()] };
  } catch {
    return null;
  }
}

export function save(buffer) {
  const ext = detectExt(buffer);
  if (!ext) throw new Error("file bukan gambar JPG/PNG/WEBP");
  if (buffer.length > 8 * 1024 * 1024) throw new Error("gambar terlalu besar (>8MB)");
  fs.mkdirSync(DIR, { recursive: true });
  clear();
  fs.writeFileSync(path.join(DIR, `banner.${ext}`), buffer);
  return { name: `banner.${ext}`, bytes: buffer.length };
}

// Hapus banner buatan owner (kembali ke banner bawaan). Return true kalau ada yang dihapus.
export function clear() {
  let n = 0;
  try {
    for (const f of fs.readdirSync(DIR)) if (RE.test(f)) { fs.rmSync(path.join(DIR, f)); n++; }
  } catch {}
  return n > 0;
}

// Banner bawaan (PNG 1024x400), dibuat sekali lalu disimpan di RAM
let defaultBuf = null;
async function renderDefault(title) {
  if (defaultBuf) return defaultBuf;
  const { createCanvas } = await import("@napi-rs/canvas");
  const { FONT_STACK } = await import("./fonts.js");
  const W = 1024, H = 400;
  const cv = createCanvas(W, H);
  const g = cv.getContext("2d");
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#0f172a");
  bg.addColorStop(0.55, "#312e81");
  bg.addColorStop(1, "#7c3aed");
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  // hiasan lingkaran
  g.globalAlpha = 0.12;
  g.fillStyle = "#ffffff";
  for (const [x, y, r] of [[900, 60, 170], [780, 360, 120], [120, 380, 90]]) { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); }
  g.globalAlpha = 1;
  g.textBaseline = "alphabetic";
  g.fillStyle = "#ffffff";
  g.font = `bold 150px ${FONT_STACK}`;
  g.fillText(String(title).toUpperCase().slice(0, 12), 64, 215);
  g.fillStyle = "#c4b5fd";
  g.font = `38px ${FONT_STACK}`;
  g.fillText("Bot WhatsApp  •  ketik .menu", 70, 285);
  g.fillStyle = "#ffffff";
  g.globalAlpha = 0.55;
  g.fillRect(70, 315, 180, 6);
  g.globalAlpha = 1;
  defaultBuf = cv.toBuffer("image/png");
  return defaultBuf;
}

// Gambar untuk menu: banner owner kalau ada, kalau tidak banner bawaan. null kalau canvas tidak tersedia.
export async function forMenu(title = "yann") {
  const custom = find();
  if (custom) return custom;
  try {
    return { buffer: await renderDefault(title), mime: "image/png" };
  } catch (e) {
    console.error("[banner] gagal membuat banner bawaan:", e.message);
    return null;
  }
}
