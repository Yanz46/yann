// Muat font sistem untuk @napi-rs/canvas. Di Termux/Android font default sering tidak ketemu,
// akibatnya teks .brat / .bratvid / tabel jadi kosong. Folder yang tidak ada dilewati saja.
import { GlobalFonts } from "@napi-rs/canvas";

for (const dir of ["/system/fonts", "/data/data/com.termux/files/usr/share/fonts", "/usr/share/fonts", "/usr/local/share/fonts"]) {
  try { GlobalFonts.loadFontsFromDir(dir); } catch {}
}

// Daftar keluarga font (urut prioritas) yang dipakai di canvas
export const FONT_STACK = 'Roboto, "Noto Sans", "DejaVu Sans", Arial, sans-serif';
export const NARROW_STACK = '"Arial Narrow", "Roboto Condensed", "Noto Sans", Roboto, "DejaVu Sans", Arial, sans-serif';
