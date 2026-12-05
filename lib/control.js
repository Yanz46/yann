// Kontrol chat: daftar nomor yang diblok bot + deteksi spam (.antispam).
// Disimpan permanen di data/settings.json (kunci "blocked" dan "antispam").
import * as settings from "./settings.js";
import config from "../config.js";
import { normalizeNumber } from "./personal.js";

// ---------- pengontrol ----------
// Nomor pengontrol (config.controller) = owner penuh: boleh .kirim, .block, .unblock, .listblock, .hapuschat, dst.
export const controllers = () => (config.controller || []).map(normalizeNumber).filter(Boolean);
export const controllerJids = () => controllers().map((n) => `${n}@s.whatsapp.net`);

// ---------- daftar blokir ----------
// Satu entri = satu orang, bisa punya beberapa ID (nomor asli dan/atau LID dari WhatsApp baru)
//   { ids: ["62812...", "1234567@lid-user"], at: timestamp, reason: "manual" | "spam" }
const entries = () => {
  const v = settings.get("blocked", []);
  return Array.isArray(v) ? v : [];
};
const save = (list) => settings.set("blocked", list.length ? list : null);

export const isBlocked = (ids) => {
  const set = new Set(ids.filter(Boolean));
  return entries().some((e) => e.ids.some((i) => set.has(i)));
};

export function addBlocked(ids, reason = "manual") {
  ids = [...new Set(ids.filter(Boolean))];
  if (!ids.length) return false;
  const list = entries();
  const hit = list.find((e) => e.ids.some((i) => ids.includes(i)));
  if (hit) hit.ids = [...new Set([...hit.ids, ...ids])];
  else list.push({ ids, at: Date.now(), reason });
  save(list);
  return !hit;
}

export function removeBlocked(ids) {
  const set = new Set(ids.filter(Boolean));
  const list = entries();
  const keep = list.filter((e) => !e.ids.some((i) => set.has(i)));
  if (keep.length !== list.length) save(keep);
  return list.length - keep.length;
}

export const listBlocked = () => entries();

// ---------- antispam ----------
const cfg = () => ({
  limit: 8,          // jumlah pesan dalam jendela waktu yang dianggap spam
  windowSeconds: 10, // jendela waktu (detik)
  groups: false,     // true = pesan di grup juga dihitung
  ...(config.antispam || {}),
});

export const antispamConfig = cfg;
export const antispamOn = () => settings.get("antispam", config.antispam?.enabled ?? false) === true;
export const setAntispam = (v) => settings.set("antispam", !!v);

const hits = new Map(); // id -> [timestamp pesan]

// Catat satu pesan masuk dari `id`. true = sudah melewati batas (spam).
export function recordHit(id, now = Date.now()) {
  const { limit, windowSeconds } = cfg();
  const arr = (hits.get(id) || []).filter((t) => now - t < windowSeconds * 1000);
  arr.push(now);
  hits.set(id, arr);
  return arr.length >= limit;
}
export const forgetHits = (id) => hits.delete(id);

setInterval(() => {
  const now = Date.now();
  const win = cfg().windowSeconds * 1000;
  for (const [k, arr] of hits) if (!arr.length || now - arr[arr.length - 1] > win) hits.delete(k);
}, 60 * 1000).unref();
