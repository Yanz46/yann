// Log berwarna di terminal (Termux): siapa yang chat, nomornya, dan isi pesannya.
// Atur di config.js -> log { enabled, colors, maxLength, showOwn }
import config from "../config.js";
import * as settings from "./settings.js";

const cfg = () => {
  const c = { enabled: true, colors: true, maxLength: 200, showOwn: true, ...(config.log || {}) };
  c.enabled = settings.get("log", c.enabled) === true; // .log on/off menimpa config.js
  return c;
};
export const isOn = () => cfg().enabled;
export const setOn = (v) => settings.set("log", !!v);

const useColor = () => cfg().colors !== false && !process.env.NO_COLOR && (process.stdout.isTTY || process.env.FORCE_COLOR);
const paint = (code, t) => (useColor() ? `\x1b[${code}m${t}\x1b[0m` : String(t));
const c = {
  gray: (t) => paint("90", t),
  bold: (t) => paint("1;97", t),
  red: (t) => paint("1;91", t),
  green: (t) => paint("92", t),
  yellow: (t) => paint("93", t),
  cyan: (t) => paint("96", t),
  magenta: (t) => paint("95", t),
  blue: (t) => paint("94", t),
  // label berlatar warna
  badge: (bg, t) => paint(`1;30;${bg}`, ` ${t} `),
};

const time = () => new Date().toLocaleTimeString("id-ID", { hour12: false, timeZone: "Asia/Jakarta" }).replace(/\./g, ":");

const TYPE_LABEL = { image: "🖼 gambar", video: "🎞 video", sticker: "🏷 stiker", audio: "🎤 audio/VN", doc: "📄 dokumen" };

// ringkas isi pesan jadi satu baris
export function describe(text, mediaType) {
  const max = cfg().maxLength;
  let t = String(text || "").replace(/\s*\n\s*/g, " ⏎ ").trim();
  if (t.length > max) t = t.slice(0, max - 1) + "…";
  const m = mediaType ? TYPE_LABEL[mediaType] || mediaType : "";
  if (m && t) return `${m} ${t}`;
  return m || t || "(pesan non-teks)";
}

// kind: "dm" | "group" | "me"; bot: nama bot (jadibot) atau "" untuk bot utama
export function incoming({ kind, name, number, group, text, mediaType, blocked = false, bot = "" }) {
  if (!cfg().enabled) return;
  if (kind === "me" && !cfg().showOwn) return;
  const tag =
    kind === "group" ? c.badge("45", "GRUP") : kind === "me" ? c.badge("42", "BOT ") : c.badge("46", "CHAT");
  const parts = [c.gray(time()), tag];
  if (bot) parts.push(c.badge("43", `JADIBOT +${bot}`));
  if (kind === "group" && group) parts.push(c.magenta(group));
  parts.push(c.bold(name || "tanpa nama"));
  parts.push(c.yellow(number ? `+${number}` : "?"));
  if (blocked) parts.push(c.badge("41", "DIBLOK"));
  parts.push(c.gray("›"), blocked ? c.red(describe(text, mediaType)) : kind === "me" ? c.blue(describe(text, mediaType)) : c.green(describe(text, mediaType)));
  console.log(parts.join(" "));
}

// kejadian penting (antispam, blokir, dll)
export function event(label, message, level = "warn") {
  if (!cfg().enabled) return;
  const bg = level === "error" ? "41" : level === "ok" ? "42" : level === "info" ? "44" : "43";
  const paintMsg = level === "error" ? c.red : level === "ok" ? c.green : level === "info" ? c.cyan : c.yellow;
  console.log(`${c.gray(time())} ${c.badge(bg, label)} ${paintMsg(message)}`);
}
