// Fitur .antimedia & turunannya: bot menghapus media/file yang dikirim anggota biasa di grup.
// Dua cara: langsung dihapus (".antivideo on") atau dihapus N detik/menit/jam SETELAH dikirim (".antivideo 30s").
// Syarat: bot HARUS jadi admin grup (WhatsApp hanya mengizinkan admin menghapus pesan orang lain).
// Pengaturan per grup disimpan di data/settings.json (kunci "antimedia").
import * as settings from "./settings.js";
import { userPart } from "./personal.js";

// jenis -> nama tampil
export const TYPES = {
  image: "gambar",
  video: "video",
  sticker: "stiker",
  audio: "audio/VN",
  doc: "file/dokumen",
};
export const ALL = Object.keys(TYPES);

const unwrap = (m) => {
  let x = m;
  for (let i = 0; i < 4 && x; i++) {
    const n =
      x.ephemeralMessage?.message ||
      x.viewOnceMessage?.message ||
      x.viewOnceMessageV2?.message ||
      x.viewOnceMessageV2Extension?.message ||
      x.documentWithCaptionMessage?.message ||
      x.editedMessage?.message;
    if (!n) break;
    x = n;
  }
  return x || {};
};

// Jenis media dari sebuah pesan (null kalau bukan media)
export function mediaType(message) {
  const m = unwrap(message);
  if (m.imageMessage) return "image";
  if (m.videoMessage || m.ptvMessage) return "video";
  if (m.stickerMessage || m.lottieStickerMessage || m.audioStickerMessage) return "sticker";
  if (m.audioMessage) return "audio";
  if (m.documentMessage) return "doc";
  return null;
}

// ---------- pengaturan ----------
// "antimedia": { gid: [jenis, ...] }   "antimediaUntil": { gid: { jenis: waktuBerakhir(ms) } }  (kalau diatur dengan durasi, mis. 60s)
const all = () => {
  const v = settings.get("antimedia", {});
  return v && typeof v === "object" ? v : {};
};
const untilAll = () => {
  const v = settings.get("antimediaUntil", {});
  return v && typeof v === "object" ? v : {};
};
const rawTypes = (gid) => (Array.isArray(all()[gid]) ? all()[gid] : []);
const untilOf = (gid) => (untilAll()[gid] && typeof untilAll()[gid] === "object" ? untilAll()[gid] : {});

// jenis yang SEDANG aktif (yang waktunya sudah habis otomatis tidak dihitung)
export const getTypes = (gid) => {
  const u = untilOf(gid);
  const now = Date.now();
  return rawTypes(gid).filter((t) => !u[t] || u[t] > now);
};
// { jenis: sisa ms } untuk yang berbatas waktu
export function getRemaining(gid) {
  const u = untilOf(gid);
  const now = Date.now();
  const out = {};
  for (const t of getTypes(gid)) if (u[t]) out[t] = u[t] - now;
  return out;
}

function saveUntil(gid, until) {
  const data = { ...untilAll() };
  if (Object.keys(until).length) data[gid] = until;
  else delete data[gid];
  settings.set("antimediaUntil", Object.keys(data).length ? data : null);
}

// ---------- jeda hapus: "antimediaDelay": { gid: { jenis: ms } } (0/tidak ada = langsung dihapus) ----------
const delayAll = () => {
  const v = settings.get("antimediaDelay", {});
  return v && typeof v === "object" ? v : {};
};
export const getDelay = (gid, type) => Number(delayAll()[gid]?.[type]) || 0;
export function setDelay(gid, types, ms) {
  const data = { ...delayAll() };
  const cur = { ...(data[gid] || {}) };
  for (const t of types) { if (ms > 0) cur[t] = ms; else delete cur[t]; }
  if (Object.keys(cur).length) data[gid] = cur; else delete data[gid];
  settings.set("antimediaDelay", Object.keys(data).length ? data : null);
}

export function setTypes(gid, types) {
  const data = { ...all() };
  const list = ALL.filter((t) => types.includes(t));
  if (list.length) data[gid] = list;
  else delete data[gid];
  settings.set("antimedia", Object.keys(data).length ? data : null);
  // buang batas waktu milik jenis yang sudah tidak aktif
  const u = { ...untilOf(gid) };
  for (const t of Object.keys(u)) if (!list.includes(t)) delete u[t];
  saveUntil(gid, u);
  // buang jeda hapus milik jenis yang sudah tidak aktif
  const d = delayAll()[gid];
  if (d) for (const t of Object.keys(d)) if (!list.includes(t)) setDelay(gid, [t], 0);
  return list;
}

// aktifkan permanen (hapus batas waktu jenis tsb)
export function clearUntil(gid, types) {
  const u = { ...untilOf(gid) };
  for (const t of types) delete u[t];
  saveUntil(gid, u);
}

// aktifkan selama `ms` milidetik, lalu mati sendiri
export function setTimed(gid, types, ms) {
  const list = setTypes(gid, [...new Set([...getTypes(gid), ...types])]);
  const u = { ...untilOf(gid) };
  const end = Date.now() + ms;
  for (const t of types) if (list.includes(t)) u[t] = end;
  saveUntil(gid, u);
  return list;
}

// "60", "60s", "60 detik", "5m", "5 menit", "2j", "2 jam", "1 hari" -> milidetik (null kalau bukan durasi). Angka saja = detik.
const UNIT = [
  [/^(s|sec|dtk|detik)$/, 1000],
  [/^(m|mnt|min|menit)$/, 60_000],
  [/^(j|jam|h|hr|hour)$/, 3_600_000],
  [/^(d|hari|day)$/, 86_400_000],
];
export const MIN_MS = 1_000;
export const MAX_MS = 7 * 86_400_000;
export function parseDuration(raw) {
  const m = /^(\d+(?:[.,]\d+)?)\s*([a-z]*)$/i.exec(String(raw || "").trim());
  if (!m) return null;
  const unit = m[2].toLowerCase();
  const mult = unit ? UNIT.find(([re]) => re.test(unit))?.[1] : 1000;
  if (!mult) return null;
  const ms = Math.round(parseFloat(m[1].replace(",", ".")) * mult);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}
export function fmtDuration(ms) {
  let sec = Math.max(1, Math.round(ms / 1000));
  const parts = [];
  for (const [n, name] of [[86400, "hari"], [3600, "jam"], [60, "mnt"], [1, "dtk"]]) {
    const v = Math.floor(sec / n);
    if (v) { parts.push(`${v} ${name}`); sec -= v * n; }
    if (parts.length === 2) break;
  }
  return parts.join(" ");
}

// Pemberitahuan saat waktu habis: index.js memasang fungsi (gid, jenis[]) setiap bot tersambung
let notifier = null;
export const onExpire = (fn) => { notifier = fn; };

export function sweep() {
  if (!notifier) return;
  const now = Date.now();
  for (const [gid, u] of Object.entries(untilAll())) {
    const done = Object.keys(u).filter((t) => u[t] <= now);
    if (!done.length) continue;
    setTypes(gid, rawTypes(gid).filter((t) => !done.includes(t)));
    try { notifier(gid, done); } catch {}
  }
}
setInterval(sweep, 3000).unref();

// ---------- antrian hapus tertunda ----------
// Disimpan di settings ("antimediaQueue") supaya tetap dihapus walau bot restart. Timer ada di RAM.
const timers = new Map(); // id pesan -> timeout
const getQueue = () => { const q = settings.get("antimediaQueue", []); return Array.isArray(q) ? q : []; };
const saveQueue = (list) => settings.set("antimediaQueue", list.length ? list : null);

function schedule(sock, item, log = () => {}) {
  const id = item.key.id;
  if (timers.has(id)) return;
  const run = async () => {
    timers.delete(id);
    saveQueue(getQueue().filter((x) => x.key.id !== id));
    for (let i = 1; i <= 2; i++) {
      try { await sock.sendMessage(item.gid, { delete: item.key }); log(`${TYPES[item.kind]} dihapus (jeda ${fmtDuration(item.ms)} habis)`, "ok"); return; }
      catch (e) {
        console.error(`[antimedia] gagal hapus pesan tertunda (percobaan ${i}):`, e.message);
        if (i < 2) await new Promise((r) => setTimeout(r, 1500));
      }
    }
    log(`${TYPES[item.kind]} gagal dihapus setelah jeda (WhatsApp menolak / bot bukan admin lagi)`, "info");
  };
  timers.set(id, setTimeout(run, Math.max(0, item.at - Date.now())));
}

// dipanggil tiap bot tersambung: lanjutkan penghapusan yang tertunda sebelum bot mati
export function resume(sock, log) {
  for (const item of getQueue()) {
    clearTimeout(timers.get(item.key.id)); // timer lama masih pegang koneksi lama -> buat ulang dengan koneksi baru
    timers.delete(item.key.id);
    schedule(sock, item, log);
  }
}

// batalkan penghapusan tertunda (dipakai saat .antivideo off)
export function cancelPending(gid, kinds) {
  const keep = [];
  for (const item of getQueue()) {
    if (item.gid === gid && kinds.includes(item.kind)) { clearTimeout(timers.get(item.key.id)); timers.delete(item.key.id); }
    else keep.push(item);
  }
  saveQueue(keep);
}

// ---------- metadata grup (cache 60 dtk) ----------
const cache = new Map(); // gid -> { t, meta }
export async function getMeta(sock, gid, fresh = false) {
  const c = cache.get(gid);
  if (!fresh && c && Date.now() - c.t < 60_000) return c.meta;
  try {
    const meta = await sock.groupMetadata(gid);
    cache.set(gid, { t: Date.now(), meta });
    return meta;
  } catch (e) {
    console.error("[antimedia] gagal baca metadata grup:", e.message);
    return c?.meta || null;
  }
}

const pIds = (p) => [p.id, p.lid, p.phoneNumber, p.jid].filter(Boolean).map(userPart);
const isAdminIn = (meta, ids) =>
  !!meta?.participants?.some((p) => p.admin && pIds(p).some((x) => ids.includes(x)));

export const isGroupAdmin = (meta, senderIds) => isAdminIn(meta, senderIds);
export const isBotAdmin = (sock, meta) =>
  isAdminIn(meta, [sock.user?.id, sock.user?.lid, sock.authState?.creds?.me?.id, sock.authState?.creds?.me?.lid].filter(Boolean).map(userPart));

// ---------- penindakan ----------
const lastWarn = new Map(); // "gid|sender" -> waktu peringatan terakhir (anti-spam notifikasi)

const lastFresh = new Map(); // gid -> waktu terakhir metadata diambil ulang gara-gara "bot bukan admin"

// Hapus pesan kalau jenisnya dilarang di grup itu. Return true kalau pesan berhasil dihapus.
// `senderIds` = ID pengirim (nomor/lid); pengirim yang admin grup tidak disentuh.
// `log(teks)` (opsional) dipanggil tiap kali pesan TIDAK dihapus, supaya alasannya kelihatan di terminal.
export async function enforce(sock, msg, jid, senderIds, log = () => {}, logOk = () => {}) {
  const kind = mediaType(msg.message);
  if (!kind || !getTypes(jid).includes(kind)) return false;

  let meta = await getMeta(sock, jid);
  if (!meta) { log(`${TYPES[kind]} tidak dihapus: data grup gagal dibaca`); return false; }

  // cache bisa basi (bot baru dijadikan admin) -> cek ulang, maksimal tiap 15 detik per grup
  if (!isBotAdmin(sock, meta) && Date.now() - (lastFresh.get(jid) || 0) > 15_000) {
    lastFresh.set(jid, Date.now());
    meta = (await getMeta(sock, jid, true)) || meta;
  }
  if (!isBotAdmin(sock, meta)) { log(`${TYPES[kind]} tidak dihapus: bot belum jadi admin grup (atau nomor bot tidak terbaca di daftar admin)`); return false; }
  if (isGroupAdmin(meta, senderIds)) { log(`${TYPES[kind]} tidak dihapus: pengirim admin grup`); return false; }

  // jeda hapus: pesan dibiarkan dulu, bot menghapusnya setelah N detik/menit/jam
  const delay = getDelay(jid, kind);
  if (delay > 0) {
    if (!msg.key?.id) return false;
    const item = { gid: jid, key: msg.key, kind, ms: delay, at: Date.now() + delay };
    saveQueue([...getQueue().filter((x) => x.key.id !== item.key.id), item]);
    schedule(sock, item, (t, lvl) => (lvl === "ok" ? logOk(t) : log(t)));
    log(`${TYPES[kind]} akan dihapus ${fmtDuration(delay)} lagi`);
    return false; // belum dihapus sekarang
  }

  let deleted = false;
  for (let i = 1; i <= 2 && !deleted; i++) {
    try {
      await sock.sendMessage(jid, { delete: msg.key });
      deleted = true;
    } catch (e) {
      console.error(`[antimedia] gagal hapus pesan (percobaan ${i}):`, e.message);
      if (i < 2) await new Promise((r) => setTimeout(r, 700));
    }
  }
  if (!deleted) { log(`${TYPES[kind]} gagal dihapus (WhatsApp menolak)`); return false; }

  const who = msg.key.participant || msg.key.participantAlt;
  const k = `${jid}|${who}`;
  if (who && Date.now() - (lastWarn.get(k) || 0) > 20_000) {
    lastWarn.set(k, Date.now());
    sock
      .sendMessage(jid, {
        text: `\`ANTI MEDIA\`\n> @${userPart(who)}, ${TYPES[kind]} dilarang dikirim di grup ini.`,
        mentions: [who],
      })
      .catch(() => {});
  }
  return true;
}
