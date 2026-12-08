import { createCanvas } from "@napi-rs/canvas";
import { FONT_STACK } from "./fonts.js";

// Memecah teks jawaban AI jadi potongan: teks biasa dan tabel markdown.
// Tabel markdown dikenali dari baris "| a | b |" diikuti baris pemisah
// "|---|---|". WhatsApp tidak bisa menampilkan tabel asli, jadi bagian
// tabel akan dirender jadi gambar PNG, sisanya tetap jadi teks.
export function splitTextAndTables(raw) {
  const lines = raw.split("\n");
  const segments = [];
  let buffer = [];

  const isRowLine = (l) => /^\s*\|.*\|\s*$/.test(l);
  const isSepLine = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(l);

  const flushText = () => {
    const text = buffer.join("\n").trim();
    if (text) segments.push({ type: "text", content: text });
    buffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isRowLine(line) && isSepLine(lines[i + 1] || "")) {
      flushText();
      const header = splitRow(line);
      let j = i + 2;
      const rows = [];
      while (j < lines.length && isRowLine(lines[j])) {
        rows.push(splitRow(lines[j]));
        j++;
      }
      segments.push({ type: "table", header, rows });
      i = j - 1;
    } else {
      buffer.push(line);
    }
  }
  flushText();
  return segments;
}

function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim().replace(/\*\*/g, ""));
}

function wrapLines(ctx, text, maxWidth) {
  const words = String(text).split(/\s+/);
  const out = [];
  let line = "";
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      out.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) out.push(line);
  return out.length ? out : [""];
}

const PAD = 14;
const LINE_H = 24;
const FONT = `16px ${FONT_STACK}`;
const FONT_BOLD = `bold 16px ${FONT_STACK}`;
const MAX_TABLE_WIDTH = 900;

// Mengembalikan Buffer PNG dari {header, rows}.
export function renderTableImage({ header, rows }) {
  const cols = header.length;
  const colWidth = Math.max(140, Math.floor(MAX_TABLE_WIDTH / cols));
  const width = colWidth * cols;

  // canvas sementara untuk mengukur tinggi tiap baris
  const measure = createCanvas(10, 10).getContext("2d");

  const wrapRow = (cells, font) => {
    measure.font = font;
    return cells.map((c) => wrapLines(measure, c, colWidth - PAD * 2));
  };

  const headerWrapped = wrapRow(header, FONT_BOLD);
  const rowsWrapped = rows.map((r) => wrapRow(r, FONT));

  const rowHeight = (wrapped) =>
    Math.max(...wrapped.map((lines) => lines.length)) * LINE_H + PAD * 2;

  const headerHeight = rowHeight(headerWrapped);
  const rowHeights = rowsWrapped.map(rowHeight);
  const height = headerHeight + rowHeights.reduce((a, b) => a + b, 0) + 2;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  const drawRow = (wrapped, y, h, { bg, font, color }) => {
    ctx.fillStyle = bg;
    ctx.fillRect(0, y, width, h);
    ctx.font = font;
    ctx.fillStyle = color;
    wrapped.forEach((lines, c) => {
      const x = c * colWidth + PAD;
      lines.forEach((line, li) => {
        ctx.fillText(line, x, y + PAD + 16 + li * LINE_H);
      });
    });
  };

  let y = 0;
  drawRow(headerWrapped, y, headerHeight, {
    bg: "#1f7a4d",
    font: FONT_BOLD,
    color: "#ffffff",
  });
  y += headerHeight;

  rowsWrapped.forEach((wrapped, idx) => {
    const h = rowHeights[idx];
    drawRow(wrapped, y, h, {
      bg: idx % 2 === 0 ? "#f3f3f3" : "#ffffff",
      font: FONT,
      color: "#222222",
    });
    y += h;
  });

  // garis kolom & border luar
  ctx.strokeStyle = "#cccccc";
  ctx.lineWidth = 1;
  for (let c = 1; c < cols; c++) {
    ctx.beginPath();
    ctx.moveTo(c * colWidth, 0);
    ctx.lineTo(c * colWidth, height);
    ctx.stroke();
  }
  ctx.strokeRect(0, 0, width, height);

  return canvas.encode("png");
}
