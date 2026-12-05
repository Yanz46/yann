// Fitur JADIBOT: user kirim ".jadibot [nomor]" -> bot membuat sesi baru untuk nomor itu,
// minta kode pairing otomatis, lalu mengirim kodenya ke WhatsApp nomor tersebut.
// Nomor itu tinggal buka Perangkat tertaut > Tautkan dengan nomor telepon > masukkan kode.
// Setelah tertaut, nomor itu ikut jadi bot (pakai handler pesan yang sama dengan bot utama).
import fs from "fs";
import path from "path";
import { normalizeNumber } from "./personal.js";

let D = null;                         // dependensi dari index.js (lihat init)
let main = { sock: null, number: "" }; // koneksi bot utama (dipakai untuk kirim kode pairing)
let resumed = false;

const bots = new Map();      // nomor -> ctx (bot yang sedang jalan / menunggu pairing)
const lastRequest = new Map(); // key (pengirim / nomor target) -> waktu terakhir minta

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rm = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };
const fmtCode = (c) => String(c || "").match(/.{1,4}/g)?.join("-") || String(c || "");
// Sesi dianggap sudah tertaut kalau creds punya "registered" atau "account" (diisi saat pair-success)
const isPaired = (creds) => !!(creds && (creds.registered || creds.account));

const opts = () => ({
  maxBots: 5,               // batas jumlah jadibot yang aktif bersamaan
  cooldownSeconds: 120,     // jeda minta kode per pengirim & per nomor target
  pairingTimeoutSeconds: 120, // kode pairing hangus kalau tidak dimasukkan dalam waktu ini
  ...(D?.config?.jadibot || {}),
});

const sessionDir = (number) => path.join(D.sessionRoot, number);

export function init(deps) {
  D = deps;
  fs.mkdirSync(D.sessionRoot, { recursive: true });
}

export function setMain(sock, number) {
  main = { sock, number: String(number || "") };
}

export function parseNumber(raw) {
  const n = normalizeNumber(raw);
  return n && n.length >= 8 && n.length <= 15 ? n : null;
}

const say = (jid, text) => main.sock?.sendMessage(jid, { text }).catch(() => {});

export const list = () =>
  [...bots.values()].map((b) => ({ number: b.number, status: b.status }));

export const has = (number) => bots.has(number);

// ---------- hapus / hentikan ----------
async function drop(ctx, { deleteSession = true, notify, reason } = {}) {
  ctx.stopped = true;
  clearTimeout(ctx.pairTimer);
  bots.delete(ctx.number);
  try { ctx.sock?.end(undefined); } catch {}
  if (deleteSession) rm(sessionDir(ctx.number));
  // Kalau .jadibot masih menunggu hasil, pesan gagalnya dibalas langsung oleh request()
  if (notify && !ctx.awaiting) {
    if (ctx.jid) await say(ctx.jid, notify);
    if (ctx.requester && ctx.requester !== ctx.jid) await say(ctx.requester, notify);
  }
  ctx.failCodeReady?.(reason || notify || "gagal");
}

export async function stop(number) {
  const ctx = bots.get(number);
  if (!ctx) {
    // tidak jalan, tapi mungkin sesinya masih tersimpan
    if (fs.existsSync(sessionDir(number))) { rm(sessionDir(number)); return true; }
    return false;
  }
  ctx.stopped = true;
  try { await ctx.sock?.logout(); } catch {}
  await drop(ctx);
  return true;
}

// ---------- koneksi satu jadibot ----------
async function connect(ctx) {
  const { state, saveCreds } = await D.useMultiFileAuthState(sessionDir(ctx.number));
  let version;
  try { ({ version } = await D.fetchLatestBaileysVersion()); } catch {}

  const sock = D.makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger: D.pino({ level: "silent" }),
    printQRInTerminal: false,
    browser: D.browser(),
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
  });
  sock.isJadibot = true; // supaya "fromMe" di sini tidak dianggap owner bot utama
  ctx.sock = sock;
  ctx.status = isPaired(state.creds) ? "connecting" : "menunggu pairing";

  D.attach(sock);
  sock.ev.on("creds.update", saveCreds);

  // --- minta kode pairing (hanya sekali, untuk sesi baru) ---
  if (!isPaired(state.creds) && ctx.fresh && !ctx.pairingStarted) {
    ctx.pairingStarted = true;
    setTimeout(async () => {
      try {
        const code = fmtCode(await sock.requestPairingCode(ctx.number));
        console.log(`[jadibot] kode pairing untuk +${ctx.number}: ${code}`);

        await main.sock.sendMessage(ctx.jid, {
          text:
            "*KODE PAIRING JADIBOT* 🤖\n\n" +
            "Nomor ini diminta jadi bot lewat perintah .jadibot.\n\n" +
            "Cara masukin kode:\n" +
            "1. Buka WhatsApp > Perangkat tertaut\n" +
            "2. Tautkan perangkat > *Tautkan dengan nomor telepon saja*\n" +
            "3. Masukkan kode di pesan berikutnya\n\n" +
            `Kode hangus dalam ${Math.round(opts().pairingTimeoutSeconds / 60 * 10) / 10} menit. ` +
            "Kalau bukan kamu yang minta, abaikan aja pesan ini.",
        });
        await main.sock.sendMessage(ctx.jid, { text: code });

        ctx.pairTimer = setTimeout(() => {
          if (!ctx.stopped && !isPaired(sock.authState.creds)) {
            drop(ctx, { notify: "Kode pairing jadibot kedaluwarsa. Minta lagi pakai .jadibot [nomor]." });
          }
        }, opts().pairingTimeoutSeconds * 1000);

        ctx.okCodeReady?.();
      } catch (e) {
        console.error("[jadibot] gagal minta/kirim kode:", e.message);
        await drop(ctx, { reason: `Gagal bikin/kirim kode pairing: ${e.message}` });
      }
    }, 3000);
  }

  sock.ev.on("connection.update", async ({ connection, lastDisconnect }) => {
    if (ctx.sock !== sock || ctx.stopped) return; // event dari socket lama / bot sudah dihentikan
    if (connection) console.log(`[jadibot +${ctx.number}] ${connection}`, lastDisconnect?.error?.output?.statusCode ?? "");

    if (connection === "open") {
      ctx.retry = 0;
      ctx.status = "online";
      clearTimeout(ctx.pairTimer);
      if (ctx.fresh && !ctx.announced) {
        ctx.announced = true;
        const msg = `Jadibot aktif ✅ +${ctx.number} sekarang jadi bot. Ketik .menu buat lihat perintah.`;
        await say(ctx.jid, msg);
        if (ctx.requester && ctx.requester !== ctx.jid) await say(ctx.requester, msg);
      }
    }

    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;

      if (code === D.DisconnectReason.loggedOut) {
        await drop(ctx, { notify: `Jadibot +${ctx.number} dilepas (perangkat tertaut dihapus / logout). Sesi dihapus.` });
        return;
      }
      if (code === D.DisconnectReason.connectionReplaced) {
        await drop(ctx, { deleteSession: false, notify: `Jadibot +${ctx.number} berhenti: sesinya dipakai di tempat lain.` });
        return;
      }
      if (!isPaired(sock.authState.creds)) {
        await drop(ctx, { notify: "Pairing jadibot gagal / terputus sebelum selesai. Coba lagi pakai .jadibot [nomor]." });
        return;
      }

      // Terputus biasa (termasuk restart wajib setelah pairing) -> sambung lagi
      ctx.retry = (ctx.retry || 0) + 1;
      ctx.status = "reconnecting";
      const delay = Math.min(3000 * 2 ** (ctx.retry - 1), 60000);
      setTimeout(() => {
        if (!ctx.stopped) connect(ctx).catch((e) => console.error(`[jadibot +${ctx.number}] gagal sambung ulang:`, e.message));
      }, delay);
    }
  });
}

// ---------- dipanggil dari perintah .jadibot ----------
// Mengembalikan teks balasan untuk pengirim perintah.
export async function request(rawNumber, requesterJid, requesterKey) {
  const number = parseNumber(rawNumber);
  if (!number) return "Format: .jadibot [nomor]\nContoh: .jadibot 628123456789";
  if (!main.sock) return "bot belum siap, coba sebentar lagi.";
  if (number === main.number) return "itu nomor bot utama, nggak bisa dijadiin jadibot 😅";

  const cur = bots.get(number);
  if (cur) return `+${number} sudah jadi jadibot (status: ${cur.status}).`;

  const o = opts();
  if (bots.size >= o.maxBots) return `Slot jadibot penuh (maksimal ${o.maxBots}). Coba lagi nanti.`;

  // anti-spam: jeda per pengirim & per nomor target (supaya nomor orang nggak dibanjiri kode)
  const now = Date.now();
  for (const key of [`req:${requesterKey}`, `num:${number}`]) {
    const wait = (lastRequest.get(key) || 0) + o.cooldownSeconds * 1000 - now;
    if (wait > 0) return `tunggu ${Math.ceil(wait / 1000)} detik lagi sebelum minta kode jadibot.`;
  }
  lastRequest.set(`req:${requesterKey}`, now);
  lastRequest.set(`num:${number}`, now);

  // pastikan nomornya terdaftar di WhatsApp
  let jid = `${number}@s.whatsapp.net`;
  try {
    const res = await main.sock.onWhatsApp(number);
    const hit = res?.find((r) => r.exists);
    if (res && !hit) return `+${number} tidak terdaftar di WhatsApp.`;
    if (hit?.jid) jid = hit.jid;
  } catch {} // kalau pengecekan gagal, tetap coba kirim

  rm(sessionDir(number)); // mulai dari sesi bersih
  const ctx = { number, jid, requester: requesterJid, fresh: true, retry: 0, status: "menunggu pairing" };
  const ready = new Promise((resolve) => {
    ctx.okCodeReady = () => resolve({ ok: true });
    ctx.failCodeReady = (reason) => resolve({ ok: false, reason });
    setTimeout(() => resolve({ ok: false, reason: "timeout" }), 30000);
  });
  ctx.awaiting = true;
  bots.set(number, ctx);

  try {
    await connect(ctx);
  } catch (e) {
    ctx.awaiting = false;
    await drop(ctx);
    return `Gagal memulai jadibot: ${e.message}`;
  }

  const r = await ready;
  ctx.awaiting = false;
  if (!r.ok) {
    if (!ctx.stopped) await drop(ctx);
    return `Gagal mengirim kode pairing ke +${number}. ${r.reason === "timeout" ? "Koneksi terlalu lama, coba lagi." : r.reason}`;
  }
  return `Kode pairing sudah dikirim ke WhatsApp +${number} ✅\nSuruh dia buka chat dari bot ini lalu masukkan kodenya di Perangkat tertaut > Tautkan dengan nomor telepon. Kode berlaku ${o.pairingTimeoutSeconds} detik.`;
}

// ---------- sambungkan lagi semua jadibot yang tersimpan (dipanggil sekali saat bot utama online) ----------
export async function resume() {
  if (resumed || !D) return;
  resumed = true;
  let dirs = [];
  try { dirs = fs.readdirSync(D.sessionRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  for (const number of dirs) {
    if (bots.has(number)) continue;
    try {
      const { state } = await D.useMultiFileAuthState(sessionDir(number));
      if (!isPaired(state.creds)) { rm(sessionDir(number)); continue; } // sesi setengah jadi
      const ctx = { number, jid: `${number}@s.whatsapp.net`, requester: null, fresh: false, retry: 0, status: "connecting" };
      bots.set(number, ctx);
      await connect(ctx);
      console.log(`[jadibot] sesi +${number} dilanjutkan`);
      await sleep(2000);
    } catch (e) {
      console.error(`[jadibot] gagal lanjutkan +${number}:`, e.message);
      bots.delete(number);
    }
  }
}
