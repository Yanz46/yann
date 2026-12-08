// Wizard pengisian .env (hanya modul bawaan Node, aman untuk Termux).
// Jalankan:  node scripts/setup.js   (atau: bash setup.sh)
// Menjalankan ulang tidak menghapus isi lama: tekan Enter untuk mempertahankan nilai yang ada.
import fs from "fs";
import path from "path";
import crypto from "crypto";
import readline from "readline";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV = process.env.YANN_ENV_FILE || path.join(ROOT, ".env");
const EXAMPLE = path.join(ROOT, ".env.example");

const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
const parse = (t) => {
  const o = {};
  for (const l of t.split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) o[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return o;
};
const cur = parse(read(ENV));

const tty = process.stdin.isTTY;
const c = (code, t) => (process.stdout.isTTY ? `\x1b[${code}m${t}\x1b[0m` : t);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((r) => rl.question(q, (a) => r(a.trim())));
const mask = (v) => (v ? `${v.slice(0, 4)}…${v.slice(-3)}` : "");

async function field(key, label, { required = false, hint = "", clean = null, validate = null } = {}) {
  for (;;) {
    const have = cur[key];
    console.log("\n" + c("36;1", label) + (hint ? "\n" + c("2", "  " + hint) : ""));
    let v = await ask(`  ${have ? `[Enter = pakai ${mask(have)}] ` : required ? "" : "[Enter = lewati] "}> `);
    if (!v) v = have || "";
    if (clean) v = clean(v);
    if (!v && required) { console.log(c("33", "  Wajib diisi.")); continue; }
    if (v && validate) { const err = validate(v); if (err) { console.log(c("33", "  " + err)); continue; } }
    cur[key] = v;
    return;
  }
}

const num = (v) => {
  v = String(v).replace(/[^0-9]/g, "");
  if (v.startsWith("0")) v = "62" + v.slice(1);
  return v;
};
const numCheck = (v) => (v.length < 10 || v.length > 15 ? "Nomor tidak valid. Contoh: 6281234567890" : "");
const numList = (v) => String(v).split(/[,\s;]+/).map(num).filter(Boolean).join(",");

console.log("\n" + c("35;1", "=== YANN BOT — SETUP ==="));
console.log(c("2", "Semua data disimpan di file .env (hanya di HP kamu, tidak ikut ke GitHub)."));

if (!tty) {
  console.log("\nTerminal tidak interaktif. Salin .env.example menjadi .env lalu isi manual.");
  if (!fs.existsSync(ENV) && fs.existsSync(EXAMPLE)) fs.copyFileSync(EXAMPLE, ENV);
  process.exit(0);
}

await field("PAIRING_NUMBER", "1/6  Nomor WhatsApp untuk BOT", { required: true, hint: "Format 628xxxxxxxxxx (08xxx juga boleh)", clean: num, validate: numCheck });
await field("GROQ_API_KEY", "2/6  API key Groq (chat AI)", { required: true, hint: "Gratis: https://console.groq.com/keys  (diawali gsk_)", validate: (v) => (/^gsk_/.test(v) ? "" : "Key Groq biasanya diawali gsk_. Cek lagi.") });
if (!cur.CONTROLLER_NUMBERS) cur.CONTROLLER_NUMBERS = cur.PAIRING_NUMBER;
await field("CONTROLLER_NUMBERS", "3/6  Nomor PEMILIK bot (owner penuh)", { hint: "Nomor WA pribadimu. Boleh lebih dari satu, pisahkan koma. Enter = nomor bot", clean: numList });
await field("GEMINI_API_KEY", "4/6  API key Gemini (opsional: bot bisa baca gambar & .ocr)", { hint: "Gratis: https://aistudio.google.com/apikey" });
await field("OPENROUTER_API_KEY", "5/6  API key OpenRouter (opsional: cadangan baca gambar)", { hint: "https://openrouter.ai/keys" });
if (!cur.DASHBOARD_TOKEN) cur.DASHBOARD_TOKEN = crypto.randomBytes(12).toString("hex");
console.log("\n" + c("36;1", "6/6  Token dashboard dibuat otomatis"));
console.log(c("2", "  Buka sekali di browser HP: http://127.0.0.1:3080/?token=" + cur.DASHBOARD_TOKEN));
console.log(c("2", "  Kontrol Chat (kirim lewat bot): link + token dicetak saat bot start, port 3081."));
rl.close();

// tulis ulang berdasarkan .env.example supaya komentar & urutan tetap rapi; kunci tak dikenal dipertahankan
const tpl = read(EXAMPLE) || Object.keys(cur).map((k) => `${k}=`).join("\n");
const used = new Set();
let out = tpl.split(/\r?\n/).map((l) => {
  const m = l.match(/^([A-Za-z_][A-Za-z0-9_]*)=/);
  if (!m) return l;
  used.add(m[1]);
  return `${m[1]}=${cur[m[1]] ?? ""}`;
}).join("\n");
for (const k of Object.keys(cur)) if (!used.has(k)) out += `\n${k}=${cur[k]}`;
fs.writeFileSync(ENV, out.replace(/\n*$/, "\n"), { mode: 0o600 });
try { fs.chmodSync(ENV, 0o600); } catch {}
console.log("\n" + c("32;1", "✓ Tersimpan: ") + ENV);
console.log("Jalankan bot:  " + c("1", "bash start.sh") + "\n");
