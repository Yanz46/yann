// Fitur tambahan v2_37 untuk chat pribadi & grup.
//
// Chat pribadi + grup (siapa pun yang boleh pakai bot):
//   .ingatkan [waktu] [pesan]   pengingat (tersimpan permanen, tetap jalan setelah restart)
//   .listingatkan  .hapusingatkan [no]
//   .catat [teks]  .catatan  .hapuscatat [no|semua]
//   .hitung [soal]   kalkulator aman ("20% dari 500", "2jt+350rb", "sqrt(144)")
//   .tr [bahasa] [teks]   terjemah via AI (atau reply pesan)
//   .rangkum [jumlah]    rangkum chat terakhir via AI (chat dicatat di RAM saja sejak bot nyala)
//   .poll Judul | opsi 1 | opsi 2
//   .afk [alasan]        (grup) bot memberi tahu yang nge-tag kamu kalau lagi AFK
//   .ping  .infogrup
//
// Khusus admin grup / owner / admin bot (bot harus admin grup untuk aksi yang mengubah grup):
//   .tagall [pesan]  .hidetag [pesan]  .kick  .promote  .demote  .buka  .tutup  .linkgc
//   .antilink on/off/all/kick   .welcome on/off   .goodbye on/off   .setwelcome   .setgoodbye
import fs from "fs";
import path from "path";
import config from "../config.js";
import * as settings from "./settings.js";
import * as antimedia from "./antimedia.js";
import { userPart } from "./personal.js";

const DATA_DIR = process.env.YANN_DATA_DIR || "data";
const cfg = () => ({ utcOffset: 7, maxReminders: 30, maxNotes: 100, ...(config.kit || {}) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- penyimpanan JSON sederhana ----------
function jsonStore(file, fallback) {
  const FILE = path.join(DATA_DIR, file);
  let data = fallback;
  try { data = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch {}
  return {
    get: () => data,
    save() {
      try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
      } catch (e) { console.error(`[kit] gagal simpan ${file}:`, e.message); }
    },
  };
}
const remindersDb = jsonStore("reminders.json", []);
const notesDb = jsonStore("notes.json", {});
// Antrian .kirim terjadwal: { at, target, text, by, bot, label, created }
const scheduledSendsDb = jsonStore("scheduled-sends.json", []);

// ---------- format pesan (gaya sama dengan fitur lain) ----------
const title = (t) => "`" + t + "`";
const usage = (t, example, extra = []) => [title(t), `> Contoh: ${example}`, ...(extra.length ? ["", ...extra.map((e) => "- " + e)] : [])].join("\n");
const fail = (what, d) => [title("GAGAL " + what.toUpperCase()), ...[].concat(d).filter(Boolean).map((x) => "> " + x)].join("\n");

// =====================================================================
// WAKTU
// =====================================================================
const UNIT = { s: 1, dtk: 1, detik: 1, m: 60, mnt: 60, menit: 60, j: 3600, jam: 3600, d: 86400, hr: 86400, hari: 86400, mg: 604800, minggu: 604800 };
const HARI = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];
const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const pad = (n) => String(n).padStart(2, "0");

// "Sen, 2 Des 15:30 WIB" (zona waktu dari config.js -> kit.utcOffset, default WIB = 7)
export function fmtTime(ms) {
  const off = cfg().utcOffset;
  const d = new Date(ms + off * 3600e3);
  const zone = off === 7 ? "WIB" : off === 8 ? "WITA" : off === 9 ? "WIT" : `UTC${off >= 0 ? "+" : ""}${off}`;
  return `${HARI[d.getUTCDay()]}, ${d.getUTCDate()} ${BULAN[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} ${zone}`;
}

export function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return `${sec} detik`;
  const parts = [];
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  if (d) parts.push(`${d} hari`);
  if (h) parts.push(`${h} jam`);
  if (m && parts.length < 2) parts.push(`${m} menit`);
  return parts.join(" ") || "kurang dari semenit";
}

// Mengambil waktu di awal teks. Contoh yang dikenali:
//   "10m minum obat"  "1j30m rapat"  "2 jam lagi cek oven"  "15:30 meeting"  "besok 07.00 subuh"  "jam 9 sholat"
// Hasil: { at, rest } | { error } | null (tidak ada waktu di awal teks)
export function parseWhen(input, now = Date.now()) {
  const s = String(input || "").trim();
  if (!s) return null;
  const off = cfg().utcOffset;

  // durasi (boleh digabung: 1j30m)
  const U = "detik|dtk|menit|mnt|minggu|jam|hari|hr|mg|s|m|j|d";
  const dur = new RegExp(`^((?:\\d+(?:[.,]\\d+)?\\s*(?:${U})(?![a-z])\\s*)+)(?:lagi\\s*)?`, "i").exec(s);
  if (dur) {
    let sec = 0;
    for (const m of dur[1].matchAll(new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*(${U})(?![a-z])`, "gi"))) {
      sec += parseFloat(m[1].replace(",", ".")) * UNIT[m[2].toLowerCase()];
    }
    return { at: now + Math.round(sec * 1000), rest: s.slice(dur[0].length).trim() };
  }

  // jam dinding (opsional didahului hari ini / besok / lusa)
  const clk = /^(hari ini|besok|lusa)?\s*(?:(?:jam|pukul|pkl)\s*(\d{1,2})(?:[:.](\d{2}))?|(\d{1,2})[:.](\d{2}))(?![\d])\s*(?:wib|wita|wit)?\s*/i.exec(s);
  if (clk) {
    const dayWord = (clk[1] || "").toLowerCase();
    const H = Number(clk[2] ?? clk[4]);
    const Mi = Number(clk[3] ?? clk[5] ?? 0);
    if (H > 23 || Mi > 59) return { error: "jamnya tidak valid" };
    const local = new Date(now + off * 3600e3);
    const addDays = dayWord === "besok" ? 1 : dayWord === "lusa" ? 2 : 0;
    let at = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + addDays, H, Mi) - off * 3600e3;
    if (at <= now) {
      if (dayWord) return { error: "waktu itu sudah lewat" };
      at += 86400e3; // tanpa kata hari: jam itu sudah lewat -> besok
    }
    return { at, rest: s.slice(clk[0].length).trim() };
  }
  return null;
}

// =====================================================================
// PENGINGAT
// =====================================================================
const socks = new Map(); // id bot -> sock yang sedang tersambung
const botIdOf = (sock) => String(sock?.user?.id || "").split(/[:@]/)[0];
export const setSock = (sock) => { const id = botIdOf(sock); if (id) socks.set(id, sock); };

let ticker = null;
export function startScheduler() {
  if (ticker) return;
  ticker = setInterval(() => tick().catch((e) => console.error("[kit] pengingat:", e.message)), 15000);
  ticker.unref?.();
}

async function tick() {
  const now = Date.now();

  // --- pengingat (.ingatkan) ---
  const list = remindersDb.get();
  let changed = false;
  for (const r of [...list]) {
    if (r.at > now) continue;
    const sock = socks.get(r.bot);
    let sent = false;
    if (sock) {
      try {
        const late = Math.round((now - r.at) / 1000);
        const lateTxt = late > 90 ? `\n> (telat ${fmtDuration(late)}, bot baru online)` : "";
        const body = `${title("PENGINGAT")}\n> ${r.text}${lateTxt}`;
        if (r.group && r.who) await sock.sendMessage(r.jid, { text: `@${userPart(r.who)}\n${body}`, mentions: [r.who] });
        else await sock.sendMessage(r.jid, { text: body });
        sent = true;
      } catch (e) {
        console.error("[kit] gagal kirim pengingat:", e.message);
      }
    }
    // gagal/bot belum online: coba lagi di tick berikutnya, menyerah setelah 24 jam
    if (sent || now - r.at > 24 * 3600e3) {
      list.splice(list.indexOf(r), 1);
      changed = true;
    }
  }
  if (changed) remindersDb.save();

  // --- .kirim terjadwal ---
  const sends = scheduledSendsDb.get();
  let sendChanged = false;
  for (const s of [...sends]) {
    if (s.at > now) continue;
    const sock = socks.get(s.bot);
    let sent = false;
    if (sock) {
      try {
        await sock.sendMessage(s.target, { text: s.text });
        sent = true;
        console.log(`[kit] .kirim terjadwal terkirim ke ${s.label || s.target}`);
      } catch (e) {
        console.error("[kit] gagal kirim terjadwal:", e.message);
      }
    }
    if (sent || now - s.at > 24 * 3600e3) {
      sends.splice(sends.indexOf(s), 1);
      sendChanged = true;
    }
  }
  if (sendChanged) scheduledSendsDb.save();
}

/** Jadwalkan pesan teks ke target (nomor/grup). Dipakai oleh .kirim dengan durasi/jam. */
export function scheduleSend({ at, target, text, by, bot, label }) {
  const entry = {
    at: Number(at),
    target: String(target),
    text: String(text || ""),
    by: String(by || ""),
    bot: String(bot || ""),
    label: String(label || target),
    created: Date.now(),
  };
  scheduledSendsDb.get().push(entry);
  scheduledSendsDb.save();
  return entry;
}

export function listScheduledSends(bot) {
  return scheduledSendsDb.get().filter((s) => !bot || s.bot === bot).sort((a, b) => a.at - b.at);
}

export function cancelScheduledSend(index1Based, bot) {
  const all = scheduledSendsDb.get();
  const mine = all.filter((s) => !bot || s.bot === bot).sort((a, b) => a.at - b.at);
  const item = mine[index1Based - 1];
  if (!item) return false;
  const i = all.indexOf(item);
  if (i < 0) return false;
  all.splice(i, 1);
  scheduledSendsDb.save();
  return true;
}

function cmdReminder(c) {
  const { cmd, args, quotedText, reply, jid, isGroup, who, bot } = c;
  const mine = remindersDb.get().filter((r) => r.who === who && r.bot === bot);

  if (cmd === "listingatkan") {
    if (!mine.length) return reply(`${title("PENGINGAT")}\n> Belum ada pengingat.\n\n- Buat: .ingatkan 10m minum obat`);
    const rows = [...mine].sort((a, b) => a.at - b.at).map((r, i) => `${i + 1}. ${fmtTime(r.at)} (${fmtDuration((r.at - Date.now()) / 1000)} lagi)\n   ${r.text}`);
    return reply(`${title("PENGINGAT KAMU")}\n${rows.join("\n")}\n\n- Hapus: .hapusingatkan [no]`);
  }

  if (cmd === "hapusingatkan") {
    const sorted = [...mine].sort((a, b) => a.at - b.at);
    if (/^semua$/i.test(args)) {
      const all = remindersDb.get();
      for (const r of sorted) all.splice(all.indexOf(r), 1);
      remindersDb.save();
      return reply(`${title("PENGINGAT")}\n> ${sorted.length} pengingat dihapus.`);
    }
    const n = parseInt(args, 10);
    if (!n || n < 1 || n > sorted.length) return reply(usage(".hapusingatkan", ".hapusingatkan 1", ["Lihat nomor lewat .listingatkan", ".hapusingatkan semua = hapus semua milikmu"]));
    const all = remindersDb.get();
    all.splice(all.indexOf(sorted[n - 1]), 1);
    remindersDb.save();
    return reply(`${title("PENGINGAT")}\n> Pengingat ${n} dihapus.`);
  }

  // .ingatkan
  const help = usage(".ingatkan", ".ingatkan 30m minum obat", [
    "Durasi: 10m, 2j, 1j30m, 1hari, 45detik",
    "Jam: 15:30, jam 7, besok 07.00, lusa 09:00",
    "Reply sebuah pesan lalu .ingatkan 1j = diingatkan tentang pesan itu",
    ".listingatkan  .hapusingatkan [no]",
  ]);
  const w = parseWhen(args);
  if (!w) return reply(help);
  if (w.error) return reply(fail("ingatkan", w.error));
  const text = (w.rest || quotedText || "").slice(0, 500);
  if (!text) return reply(fail("ingatkan", ["Isi pengingatnya belum ada.", "Contoh: .ingatkan 30m minum obat"]));
  const delta = w.at - Date.now();
  if (delta < 5000) return reply(fail("ingatkan", "Waktunya terlalu dekat (minimal 5 detik)."));
  if (delta > 365 * 86400e3) return reply(fail("ingatkan", "Maksimal 1 tahun ke depan."));
  if (mine.length >= cfg().maxReminders) return reply(fail("ingatkan", `Batas ${cfg().maxReminders} pengingat per orang. Hapus dulu lewat .hapusingatkan.`));

  remindersDb.get().push({ at: w.at, text, jid, who, bot, group: isGroup, created: Date.now() });
  remindersDb.save();
  return reply(`${title("PENGINGAT DIBUAT")}\n> ${fmtTime(w.at)}\n> (${fmtDuration(delta / 1000)} lagi)\n\n- ${text}`);
}

// =====================================================================
// CATATAN
// =====================================================================
function cmdNotes(c) {
  const { cmd, args, quotedText, reply } = c;
  const who = c.ids?.[0] || c.who;
  const all = notesDb.get();
  const list = (all[who] ||= []);

  if (cmd === "catatan") {
    if (!list.length) return reply(`${title("CATATAN")}\n> Belum ada catatan.\n\n- Simpan: .catat beli galon`);
    return reply(`${title("CATATAN KAMU")}\n${list.map((n, i) => `${i + 1}. ${n.text}`).join("\n")}\n\n- Hapus: .hapuscatat [no]`);
  }
  if (cmd === "hapuscatat") {
    if (/^semua$/i.test(args)) { all[who] = []; notesDb.save(); return reply(`${title("CATATAN")}\n> Semua catatan dihapus.`); }
    const n = parseInt(args, 10);
    if (!n || n < 1 || n > list.length) return reply(usage(".hapuscatat", ".hapuscatat 2", ["Lihat nomor lewat .catatan", ".hapuscatat semua = kosongkan"]));
    const [gone] = list.splice(n - 1, 1);
    notesDb.save();
    return reply(`${title("CATATAN")}\n> Dihapus: ${gone.text.slice(0, 80)}`);
  }
  // .catat
  const text = (args || quotedText || "").trim().slice(0, 1000);
  if (!text) return reply(usage(".catat", ".catat password wifi: 12345", ["Atau reply pesan lalu ketik .catat", ".catatan = lihat semua, .hapuscatat [no]", "Tip: pakai di chat pribadi supaya catatan tidak kebaca satu grup"]));
  if (list.length >= cfg().maxNotes) return reply(fail("catat", `Batas ${cfg().maxNotes} catatan. Hapus dulu yang lama.`));
  list.push({ text, at: Date.now() });
  notesDb.save();
  return reply(`${title("CATATAN DISIMPAN")}\n> No ${list.length}: ${text.slice(0, 120)}`);
}

// =====================================================================
// KALKULATOR (tanpa eval)
// =====================================================================
const SUFFIX = { k: 1e3, rb: 1e3, ribu: 1e3, jt: 1e6, juta: 1e6 };
const FN = {
  sqrt: Math.sqrt, akar: Math.sqrt, abs: Math.abs, round: Math.round, bulat: Math.round, floor: Math.floor, ceil: Math.ceil,
  sin: (x) => Math.sin((x * Math.PI) / 180), cos: (x) => Math.cos((x * Math.PI) / 180), tan: (x) => Math.tan((x * Math.PI) / 180),
  log: Math.log10, ln: Math.log,
};

export function calc(input) {
  let s = String(input || "").toLowerCase().trim();
  if (!s || s.length > 200) throw new Error("soal kosong atau terlalu panjang");
  const num = "(\\d+(?:[.,]\\d+)?)";
  s = s.replace(new RegExp(`${num}\\s*%\\s*dari\\s*${num}`, "g"), (_, a, b) => `(${a.replace(",", ".")}/100*${b.replace(",", ".")})`);
  s = s.replace(/\b\d{1,3}(?:\.\d{3})+\b(?!,\d)/g, (m) => m.replace(/\./g, "")); // 1.500.000 -> 1500000
  s = s.replace(/(\d),(\d)/g, "$1.$2").replace(/×/g, "*").replace(/÷|:/g, "/").replace(/\bmod\b/g, "#");
  s = s.replace(/(\d|\))\s*x\s*(?=[\d(.])/g, "$1*");

  const toks = [];
  const re = /\s*(?:(\d+(?:\.\d+)?|\.\d+)(k|rb|ribu|jt|juta)?(?![a-z])|(\*\*|[-+*/^%#(),])|([a-z]+))/gy;
  let m, pos = 0;
  while (pos < s.length && (m = re.exec(s))) {
    pos = re.lastIndex;
    if (m[1] !== undefined) toks.push({ t: "n", v: parseFloat(m[1]) * (SUFFIX[m[2]] || 1) });
    else if (m[3]) toks.push({ t: m[3] === "**" ? "^" : m[3] });
    else toks.push({ t: "id", v: m[4] });
  }
  if (s.slice(pos).trim()) throw new Error("ada karakter yang tidak dikenali");

  let i = 0;
  const peek = () => toks[i]?.t;
  const take = () => toks[i++];
  const expect = (t) => { if (peek() !== t) throw new Error(`kurang "${t}"`); i++; };
  let depth = 0;

  function expr() {
    let l = term();
    while (peek() === "+" || peek() === "-") {
      const op = take().t;
      const r = term();
      const rv = r.pct ? l.v * r.v : r.v; // 100+10% = 110
      l = { v: op === "+" ? l.v + rv : l.v - rv };
    }
    return l;
  }
  function term() {
    let l = power();
    while (["*", "/", "#"].includes(peek())) {
      const op = take().t;
      const r = power();
      if (op === "*") l = { v: l.v * r.v };
      else if (op === "/") { if (r.v === 0) throw new Error("tidak bisa dibagi nol"); l = { v: l.v / r.v }; }
      else l = { v: l.v % r.v };
    }
    return l;
  }
  function power() {
    const base = unary();
    if (peek() === "^") { take(); return { v: Math.pow(base.v, power().v) }; }
    return base;
  }
  function unary() {
    if (peek() === "-") { take(); return { v: -unary().v }; }
    if (peek() === "+") { take(); return unary(); }
    return postfix();
  }
  function postfix() {
    let a = atom();
    while (peek() === "%") { take(); a = { v: a.v / 100, pct: true }; }
    return a;
  }
  function atom() {
    if (++depth > 40) throw new Error("terlalu bertingkat");
    const tk = take();
    let out;
    if (!tk) throw new Error("soal belum lengkap");
    if (tk.t === "n") out = { v: tk.v };
    else if (tk.t === "(") { out = expr(); expect(")"); }
    else if (tk.t === "id") {
      if (tk.v === "pi") out = { v: Math.PI };
      else if (tk.v === "e") out = { v: Math.E };
      else if (FN[tk.v]) { expect("("); const a = expr(); expect(")"); out = { v: FN[tk.v](a.v) }; }
      else throw new Error(`"${tk.v}" tidak dikenal`);
    } else throw new Error(`tanda "${tk.t}" di tempat yang salah`);
    depth--;
    return out;
  }
  const res = expr();
  if (i < toks.length) throw new Error("soal tidak lengkap/tidak valid");
  if (!Number.isFinite(res.v)) throw new Error("hasilnya tidak terdefinisi");
  return res.v;
}

export function fmtNumber(v) {
  if (Math.abs(v) >= 1e15 || (Math.abs(v) < 1e-9 && v !== 0)) return v.toExponential(6);
  const r = Math.round(v * 1e10) / 1e10;
  const [int, dec] = String(r).split(".");
  const withDots = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return dec ? `${withDots},${dec}` : withDots;
}

function cmdCalc({ args, quotedText, reply }) {
  const q = (args || quotedText || "").trim();
  if (!q) return reply(usage(".hitung", ".hitung 20% dari 500", ["2jt+350rb  |  (15+5)*3  |  2^10  |  sqrt(144)", "100+10% = 110  |  7 mod 3  |  1.500.000/12", "k/rb = ribu, jt = juta, desimal pakai koma atau titik"]));
  try {
    return reply(`${title("HITUNG")}\n> ${q}\n> = *${fmtNumber(calc(q))}*`);
  } catch (e) {
    return reply(fail("hitung", [e.message, "Coba: .hitung 20% dari 500"]));
  }
}

// =====================================================================
// TERJEMAH & RANGKUM (AI)
// =====================================================================
const LANGS = {
  id: "Indonesia", indo: "Indonesia", indonesia: "Indonesia",
  en: "Inggris", inggris: "Inggris", english: "Inggris",
  ar: "Arab", arab: "Arab", ja: "Jepang", jp: "Jepang", jepang: "Jepang", ko: "Korea", kr: "Korea", korea: "Korea",
  zh: "Mandarin", mandarin: "Mandarin", cina: "Mandarin", china: "Mandarin",
  jv: "Jawa", jawa: "Jawa", su: "Sunda", sunda: "Sunda", ms: "Melayu", melayu: "Melayu",
  es: "Spanyol", spanyol: "Spanyol", fr: "Prancis", prancis: "Prancis", de: "Jerman", jerman: "Jerman",
  nl: "Belanda", belanda: "Belanda", ru: "Rusia", rusia: "Rusia", th: "Thailand", thai: "Thailand", thailand: "Thailand",
  vi: "Vietnam", vietnam: "Vietnam", tr: "Turki", turki: "Turki", it: "Italia", italia: "Italia", pt: "Portugis", portugis: "Portugis",
  hi: "Hindi", hindi: "Hindi",
};

async function cmdTranslate({ args, quotedText, reply, askLLM }) {
  const words = args.trim().split(/\s+/).filter(Boolean);
  let lang = "Indonesia", text = "";
  const first = (words[0] || "").toLowerCase();
  if (LANGS[first]) { lang = LANGS[first]; text = words.slice(1).join(" "); }
  else text = args.trim();
  if (!text) text = quotedText || "";
  if (!text) return reply(usage(".tr", ".tr en selamat pagi semuanya", ["Reply pesan lalu ketik .tr jepang", "Tanpa bahasa = ke Indonesia", "Bahasa: en id ja ko ar zh jawa sunda es fr de ru th dll"]));
  try {
    const out = await askLLM(
      `Kamu penerjemah. Terjemahkan teks pengguna ke bahasa ${lang}. Pertahankan nada, emoji, dan format. Balas HANYA hasil terjemahan, tanpa penjelasan, tanpa tanda kutip tambahan.`,
      text.slice(0, 3000),
    );
    return reply(`${title("TERJEMAH → " + lang.toUpperCase())}\n${out}`);
  } catch (e) {
    return reply(fail("tr", `AI lagi error: ${e.message}`));
  }
}

// Riwayat chat singkat di RAM (hanya untuk .rangkum; hilang saat bot restart, tidak ditulis ke disk)
const chatLog = new Map(); // jid -> [{ t, name, text }]
const LOG_MAX = 300;
export function record(jid, name, text, ts = Date.now()) {
  if (!text) return;
  const arr = chatLog.get(jid) || [];
  arr.push({ t: ts, name: name || "?", text: String(text).replace(/\s+/g, " ").slice(0, 500) });
  if (arr.length > LOG_MAX) arr.splice(0, arr.length - LOG_MAX);
  chatLog.set(jid, arr);
  if (chatLog.size > 200) chatLog.delete(chatLog.keys().next().value);
}

async function cmdSummary({ args, jid, reply, askLLM }) {
  const n = Math.min(LOG_MAX, Math.max(10, parseInt(args, 10) || 100));
  const arr = (chatLog.get(jid) || []).slice(-n);
  if (arr.length < 5) return reply(fail("rangkum", ["Belum cukup chat yang tercatat.", "Bot hanya mencatat chat sejak bot terakhir nyala (di RAM, tidak disimpan)."]));
  const lines = arr.map((x) => `[${pad(new Date(x.t + cfg().utcOffset * 3600e3).getUTCHours())}:${pad(new Date(x.t + cfg().utcOffset * 3600e3).getUTCMinutes())}] ${x.name}: ${x.text}`).join("\n");
  try {
    const out = await askLLM(
      "Kamu perangkum percakapan WhatsApp. Tulis ringkasan dalam bahasa Indonesia yang jelas dan netral. Format: baris pertama topik utama; lalu poin-poin singkat dengan tanda '-' (maks 8); kalau ada keputusan atau tugas/tenggat, tulis di bagian 'Tindak lanjut:'. Sebut nama orang hanya kalau penting. Jangan mengarang di luar isi chat. Pakai *tebal* gaya WhatsApp (satu bintang), tanpa heading #.",
      lines.slice(-12000),
    );
    return reply(`${title(`RANGKUMAN ${arr.length} PESAN`)}\n${out.replace(/\*\*(.+?)\*\*/g, "*$1*").replace(/^#{1,6}\s*/gm, "")}`);
  } catch (e) {
    return reply(fail("rangkum", `AI lagi error: ${e.message}`));
  }
}

// =====================================================================
// POLLING, PING
// =====================================================================
async function cmdPoll({ args, sock, jid, msg, reply }) {
  let multi = false, a = args.trim();
  if (/^multi\b/i.test(a)) { multi = true; a = a.replace(/^multi\s*/i, ""); }
  const parts = a.split(/\s*\|\s*|\n+/).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 3) return reply(usage(".poll", ".poll Makan apa? | Bakso | Mie ayam | Nasgor", ["Pisahkan dengan tanda |", "2 sampai 12 pilihan", ".poll multi ... = boleh pilih lebih dari satu"]));
  const [name, ...values] = parts;
  if (values.length > 12) return reply(fail("poll", "Maksimal 12 pilihan."));
  await sock.sendMessage(jid, { poll: { name: name.slice(0, 200), values: values.map((v) => v.slice(0, 100)), selectableCount: multi ? values.length : 1 } }, { quoted: msg });
}

function cmdPing({ msg, reply }) {
  const up = process.uptime();
  const mem = process.memoryUsage().rss / 1048576;
  const ts = Number(msg.messageTimestamp?.toString?.() ?? msg.messageTimestamp) || 0;
  const lat = ts ? Math.max(0, Date.now() - ts * 1000) : null;
  return reply([title("PING"), `> Aktif: ${fmtDuration(up)}`, `> RAM: ${mem.toFixed(0)} MB`, lat !== null ? `> Delay pesan: ~${(lat / 1000).toFixed(1)} dtk` : "", `> Node ${process.version}`].filter(Boolean).join("\n"));
}

// =====================================================================
// AFK (grup)
// =====================================================================
const afk = new Map(); // "jid|user" -> { reason, since }
const afkKey = (jid, id) => `${jid}|${id}`;

function cmdAfk({ args, jid, ids, name, reply }) {
  afk.set(afkKey(jid, ids[0]), { reason: args.slice(0, 200), since: Date.now(), name });
  return reply(`${title("AFK")}\n> ${name || "Kamu"} sekarang AFK${args ? `: ${args.slice(0, 200)}` : ""}\n\n- Kirim pesan apa saja untuk kembali`);
}

// Dipanggil untuk SETIAP pesan grup (bukan perintah): sambut yang kembali & kabari yang nge-tag orang AFK
export async function afkCheck(sock, msg, jid, ids, mentioned, name, isCommandAfk) {
  if (!afk.size) return;
  const mine = afkKey(jid, ids[0]);
  if (!isCommandAfk && afk.has(mine)) {
    const a = afk.get(mine);
    afk.delete(mine);
    await sock.sendMessage(jid, { text: `${title("KEMBALI")}\n> ${a.name || "Kamu"} kembali setelah AFK ${fmtDuration((Date.now() - a.since) / 1000)} 👋` }, { quoted: msg }).catch(() => {});
  }
  const hit = [];
  for (const id of new Set(mentioned)) {
    const a = afk.get(afkKey(jid, id));
    if (a) hit.push(`> ${a.name || "+" + id} lagi AFK${a.reason ? `: ${a.reason}` : ""} (${fmtDuration((Date.now() - a.since) / 1000)} lalu)`);
  }
  if (hit.length) await sock.sendMessage(jid, { text: `${title("AFK")}\n${hit.join("\n")}` }, { quoted: msg }).catch(() => {});
}

// =====================================================================
// ADMIN GRUP
// =====================================================================
const GROUP_ADMIN_CMDS = ["tagall", "hidetag", "kick", "promote", "demote", "buka", "tutup", "open", "close", "linkgc", "antilink", "welcome", "goodbye", "setwelcome", "setgoodbye"];
const GENERAL_CMDS = ["ingatkan", "remind", "listingatkan", "hapusingatkan", "catat", "catatan", "hapuscatat", "hitung", "calc", "tr", "terjemah", "rangkum", "poll", "afk", "ping", "infogrup"];
export const isGroupAdminCmd = (cmd) => GROUP_ADMIN_CMDS.includes(cmd);
export const isGeneralCmd = (cmd) => GENERAL_CMDS.includes(cmd);
export const isKitCommand = (cmd) => isGroupAdminCmd(cmd) || isGeneralCmd(cmd);

const groupsDb = () => { const v = settings.get("kitGroups", {}); return v && typeof v === "object" ? v : {}; };
const gcfg = (gid) => groupsDb()[gid] || {};
function setG(gid, patch) {
  const all = { ...groupsDb() };
  all[gid] = { ...(all[gid] || {}), ...patch };
  settings.set("kitGroups", all);
  return all[gid];
}

const pIds = (p) => [p.id, p.lid, p.phoneNumber, p.jid].filter(Boolean).map(userPart);
const jidIsBot = (sock, id) => [sock.user?.id, sock.user?.lid, sock.authState?.creds?.me?.id, sock.authState?.creds?.me?.lid].filter(Boolean).map(userPart).includes(id);

// Dari @mention / reply / nomor yang diketik -> id peserta grup (sesuai format grup: @lid atau @s.whatsapp.net)
function targetJids(meta, msg, args) {
  const m = msg.message || {};
  const ctx = (m.extendedTextMessage || m.imageMessage || m.videoMessage)?.contextInfo;
  const raw = [...(ctx?.mentionedJid || [])];
  if (!raw.length && ctx?.participant) raw.push(ctx.participant);
  // nomor yang diketik: boleh "0812-3456-7890", "+62 812 3456 7890"; beberapa nomor dipisah koma/baris baru
  for (const piece of args.replace(/@\d+/g, " ").split(/[,\n]+/)) {
    const whole = piece.replace(/\D/g, "");
    const nums = whole.length >= 8 && whole.length <= 15 ? [whole] : piece.split(/\s+/).map((t) => t.replace(/\D/g, ""));
    for (const d of nums) if (d.length >= 8 && d.length <= 15) raw.push(`${d.startsWith("0") ? "62" + d.slice(1) : d}@s.whatsapp.net`);
  }
  const out = [];
  for (const r of raw) {
    const part = meta.participants?.find((p) => pIds(p).includes(userPart(r)));
    out.push(part ? part.id : r);
  }
  return [...new Set(out)];
}

async function cmdGroupAdmin(c) {
  const { sock, msg, jid, isGroup, cmd, args, reply, ids, owner, ownerIds, fromMe, quotedText } = c;
  if (!isGroup) return reply(fail(cmd, "Perintah ini hanya bisa dipakai di grup."));

  const meta = await antimedia.getMeta(sock, jid, true);
  const allowed = fromMe || owner || c.botAdmin || antimedia.isGroupAdmin(meta, ids);
  if (!allowed) return; // anggota biasa: diabaikan diam-diam
  if (!meta) return reply(fail(cmd, "Data grup gagal dibaca, coba lagi."));
  const botIsAdmin = antimedia.isBotAdmin(sock, meta);
  const needBot = () => reply(fail(cmd, ["Bot belum jadi admin grup.", "Jadikan bot admin dulu, lalu ketik ulang perintahnya."]));
  const everyone = meta.participants.map((p) => p.id);

  if (cmd === "tagall") {
    const note = args || quotedText || "";
    const lines = meta.participants.map((p) => `- @${userPart(p.id)}`);
    return sock.sendMessage(jid, { text: `${title("TAG ALL")} (${everyone.length})\n${note ? `> ${note}\n` : ""}\n${lines.join("\n")}`, mentions: everyone }, { quoted: msg });
  }

  if (cmd === "hidetag") {
    const note = args || quotedText;
    if (!note) return reply(usage(".hidetag", ".hidetag rapat jam 8 ya", ["Semua anggota dapat notifikasi, tapi tidak ada daftar nama", "Atau reply pesan lalu .hidetag"]));
    return sock.sendMessage(jid, { text: note, mentions: everyone });
  }

  if (cmd === "buka" || cmd === "open" || cmd === "tutup" || cmd === "close") {
    if (!botIsAdmin) return needBot();
    const closing = cmd === "tutup" || cmd === "close";
    await sock.groupSettingUpdate(jid, closing ? "announcement" : "not_announcement");
    return reply(`${title(closing ? "GRUP DITUTUP" : "GRUP DIBUKA")}\n> ${closing ? "Sekarang hanya admin yang bisa kirim pesan." : "Semua anggota bisa kirim pesan."}`);
  }

  if (cmd === "linkgc") {
    if (!botIsAdmin) return needBot();
    const code = await sock.groupInviteCode(jid);
    return reply(`${title("LINK GRUP")}\n> https://chat.whatsapp.com/${code}`);
  }

  if (cmd === "kick" || cmd === "promote" || cmd === "demote") {
    if (!botIsAdmin) return needBot();
    let targets = targetJids(meta, msg, args);
    if (!targets.length) return reply(usage("." + cmd, `.${cmd} @orangnya`, ["Tag orangnya, reply pesannya, atau tulis nomornya"]));
    const skipped = [];
    targets = targets.filter((t) => {
      const id = userPart(t);
      const part = meta.participants.find((p) => p.id === t);
      if (jidIsBot(sock, id)) { skipped.push("bot sendiri"); return false; }
      if (ownerIds.includes(id) || (part && pIds(part).some((x) => ownerIds.includes(x)))) { skipped.push(`@${id} (owner bot)`); return false; }
      if (cmd === "kick" && part?.admin) { skipped.push(`@${id} (admin grup, turunkan dulu pakai .demote)`); return false; }
      if (cmd === "promote" && part?.admin) { skipped.push(`@${id} (sudah admin)`); return false; }
      if (cmd === "demote" && !part?.admin) { skipped.push(`@${id} (bukan admin)`); return false; }
      return true;
    });
    const act = { kick: "remove", promote: "promote", demote: "demote" }[cmd];
    const name = { kick: "DIKELUARKAN", promote: "JADI ADMIN", demote: "BUKAN ADMIN LAGI" }[cmd];
    const lines = [];
    if (targets.length) {
      const res = await sock.groupParticipantsUpdate(jid, targets, act);
      const failed = (res || []).filter((r) => r?.status && String(r.status) !== "200");
      const okIds = targets.filter((t) => !failed.some((f) => f.jid === t));
      if (okIds.length) lines.push(`> ${name}: ${okIds.map((t) => "@" + userPart(t)).join(" ")}`);
      if (failed.length) lines.push(...failed.map((f) => `> Gagal @${userPart(f.jid)} (kode ${f.status})`));
    }
    if (skipped.length) lines.push(...skipped.map((s) => `> Dilewati: ${s}`));
    return sock.sendMessage(jid, { text: `${title(cmd.toUpperCase())}\n${lines.join("\n")}`, mentions: [...new Set([...targets, ...targetJids(meta, msg, args)])] }, { quoted: msg });
  }

  if (cmd === "antilink") {
    const cur = gcfg(jid).antilink || { mode: null, kick: false };
    const a = args.trim().toLowerCase();
    const status = () => [
      title("ANTI LINK"),
      `> Status: ${cur.mode ? (cur.mode === "all" ? "ON (semua link)" : "ON (link grup WhatsApp)") : "OFF"}`,
      `> Keluarkan setelah 3 pelanggaran: ${cur.kick ? "ya" : "tidak"}`,
      `> Bot admin: ${botIsAdmin ? "ya ✅" : "belum ⛔"}`,
      "",
      "- .antilink on = hapus link grup WhatsApp",
      "- .antilink all = hapus semua link",
      "- .antilink kick = keluarkan pelanggar ke-3 (on/off)",
      "- .antilink off = mati",
      "- Admin grup tidak kena",
    ].join("\n");
    if (!a) return reply(status());
    if (["on", "wa", "all", "semua"].includes(a)) {
      if (!botIsAdmin) return needBot();
      const mode = a === "all" || a === "semua" ? "all" : "wa";
      setG(jid, { antilink: { ...cur, mode } });
      return reply(`${title("ANTI LINK")}\n> ON ✅ (${mode === "all" ? "semua link" : "link grup WhatsApp"})\n\n- Pesan berisi link dari anggota biasa dihapus bot`);
    }
    if (a === "off") { setG(jid, { antilink: { ...cur, mode: null } }); return reply(`${title("ANTI LINK")}\n> OFF ⛔`); }
    if (a.startsWith("kick")) {
      const v = a.split(/\s+/)[1];
      const kick = v === "off" ? false : true;
      setG(jid, { antilink: { ...cur, kick } });
      return reply(`${title("ANTI LINK")}\n> Keluarkan pelanggar ke-3: ${kick ? "ON ✅" : "OFF ⛔"}`);
    }
    return reply(status());
  }

  if (cmd === "welcome" || cmd === "goodbye" || cmd === "setwelcome" || cmd === "setgoodbye") {
    const key = cmd.endsWith("welcome") ? "welcome" : "goodbye";
    const cur = gcfg(jid)[key] || { on: false, text: "" };
    const def = key === "welcome" ? DEFAULT_WELCOME : DEFAULT_GOODBYE;
    if (cmd.startsWith("set")) {
      if (!args) return reply(usage("." + cmd, `.${cmd} ${def}`, ["Variabel: {user} {group} {count}", `.${cmd} reset = kembali ke bawaan`]));
      const text = /^reset$/i.test(args) ? "" : args.slice(0, 600);
      setG(jid, { [key]: { ...cur, text } });
      return reply(`${title(key === "welcome" ? "PESAN WELCOME" : "PESAN GOODBYE")}\n> ${text || "(bawaan)"}${cur.on ? "" : `\n\n- Nyalakan dulu: .${key} on`}`);
    }
    const v = args.trim().toLowerCase();
    if (!["on", "off"].includes(v)) {
      return reply(`${title(key.toUpperCase())}\n> Status: ${cur.on ? "ON ✅" : "OFF ⛔"}\n> Pesan: ${cur.text || def}\n\n- .${key} on/off\n- Ubah teks: .set${key} [teks]  (variabel {user} {group} {count})`);
    }
    setG(jid, { [key]: { ...cur, on: v === "on" } });
    return reply(`${title(key.toUpperCase())}\n> ${v === "on" ? "ON ✅" : "OFF ⛔"}`);
  }
}

// ---------- welcome / goodbye ----------
const DEFAULT_WELCOME = "Selamat datang {user} di *{group}* 👋\nJangan lupa baca deskripsi grup ya.";
const DEFAULT_GOODBYE = "Sampai jumpa {user} 👋";

export async function onParticipants(sock, ev) {
  const jid = ev?.id;
  if (!jid || !jid.endsWith("@g.us")) return;
  const action = ev.action;
  const key = action === "add" ? "welcome" : action === "remove" ? "goodbye" : null;
  if (!key) return;
  const g = gcfg(jid)[key];
  if (!g?.on) return;

  const members = (ev.participants || []).map((p) => (typeof p === "string" ? p : p.id || p.phoneNumber)).filter(Boolean);
  const me = members.filter((m) => !jidIsBot(sock, userPart(m)));
  if (!me.length) return;

  let meta = null;
  try { meta = await sock.groupMetadata(jid); } catch {}
  const text = (g.text || (key === "welcome" ? DEFAULT_WELCOME : DEFAULT_GOODBYE))
    .replaceAll("{user}", me.map((m) => "@" + userPart(m)).join(" "))
    .replaceAll("{group}", meta?.subject || "grup ini")
    .replaceAll("{count}", String(meta?.participants?.length ?? "?"));
  await sock.sendMessage(jid, { text, mentions: me });
}

// ---------- anti link ----------
const LINK_WA = /(?:https?:\/\/)?chat\.whatsapp\.com\/[A-Za-z0-9]{8,}/i;
const LINK_ANY = /(?:https?:\/\/|www\.)\S+|chat\.whatsapp\.com\/\S+/i;
const strikes = new Map(); // "gid|user" -> { n, t }

// Return true kalau pesan dihapus (pemanggil lalu melewati pesan itu)
export async function antilinkEnforce(sock, msg, jid, text, ids, { exempt }) {
  const a = gcfg(jid).antilink;
  if (!a?.mode || !text) return false;
  if (!(a.mode === "all" ? LINK_ANY : LINK_WA).test(text)) return false;
  if (exempt) return false;

  const meta = await antimedia.getMeta(sock, jid);
  if (!meta || !antimedia.isBotAdmin(sock, meta)) return false;
  if (antimedia.isGroupAdmin(meta, ids)) return false;

  try { await sock.sendMessage(jid, { delete: msg.key }); } catch (e) { console.error("[antilink] gagal hapus:", e.message); return false; }

  const who = msg.key.participant || msg.key.participantAlt || "";
  const k = `${jid}|${userPart(who)}`;
  const now = Date.now();
  const s = strikes.get(k);
  const n = s && now - s.t < 3600e3 ? s.n + 1 : 1;
  strikes.set(k, { n, t: now });
  if (strikes.size > 1000) strikes.delete(strikes.keys().next().value);

  if (a.kick && n >= 3 && who) {
    strikes.delete(k);
    await sock.groupParticipantsUpdate(jid, [who], "remove").catch((e) => console.error("[antilink] gagal kick:", e.message));
    await sock.sendMessage(jid, { text: `${title("ANTI LINK")}\n> @${userPart(who)} dikeluarkan (kirim link 3x).`, mentions: [who] }).catch(() => {});
  } else if (who) {
    await sock.sendMessage(jid, { text: `${title("ANTI LINK")}\n> @${userPart(who)}, dilarang kirim link di grup ini.${a.kick ? ` (${n}/3)` : ""}`, mentions: [who] }).catch(() => {});
  }
  return true;
}

// =====================================================================
// PINTU MASUK
// =====================================================================
export async function handle(c) {
  const { cmd } = c;
  if (isGroupAdminCmd(cmd)) return cmdGroupAdmin(c);
  switch (cmd) {
    case "ingatkan": case "remind": case "listingatkan": case "hapusingatkan": return cmdReminder({ ...c, cmd: cmd === "remind" ? "ingatkan" : cmd });
    case "catat": case "catatan": case "hapuscatat": return cmdNotes(c);
    case "hitung": case "calc": return cmdCalc(c);
    case "tr": case "terjemah": return cmdTranslate(c);
    case "rangkum": return cmdSummary(c);
    case "poll": return cmdPoll(c);
    case "afk":
      if (!c.isGroup) return c.reply(fail("afk", "AFK hanya untuk grup."));
      return cmdAfk(c);
    case "ping": return cmdPing(c);
    case "infogrup": {
      if (!c.isGroup) return c.reply(fail("infogrup", "Perintah ini hanya bisa dipakai di grup."));
      const meta = await antimedia.getMeta(c.sock, c.jid, true);
      if (!meta) return c.reply(fail("infogrup", "Data grup gagal dibaca."));
      const admins = meta.participants.filter((p) => p.admin).length;
      const g = gcfg(c.jid);
      return c.reply([
        title("INFO GRUP"),
        `> Nama: ${meta.subject}`,
        `> Anggota: ${meta.participants.length} (admin ${admins})`,
        `> Dibuat: ${meta.creation ? fmtTime(meta.creation * 1000) : "-"}`,
        `> Pesan: ${meta.announce ? "hanya admin" : "semua anggota"}`,
        `> Anti link: ${g.antilink?.mode ? (g.antilink.mode === "all" ? "semua link" : "link grup") : "off"}`,
        `> Welcome: ${g.welcome?.on ? "on" : "off"} · Goodbye: ${g.goodbye?.on ? "on" : "off"}`,
        `> Bot admin: ${antimedia.isBotAdmin(c.sock, meta) ? "ya" : "belum"}`,
        meta.desc ? `\n${String(meta.desc).slice(0, 400)}` : "",
      ].filter(Boolean).join("\n"));
    }
  }
}
