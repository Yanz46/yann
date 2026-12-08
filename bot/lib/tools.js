// Fitur tambahan v2_46 (tanpa API key, memakai API publik gratis):
//   .sholat [kota]        jadwal sholat hari ini (Aladhan, metode Kemenag)
//   .gempa                gempa terkini BMKG
//   .kurs [jumlah] [dari] [ke]   kurs mata uang (open.er-api.com)
//   .wiki [topik]         ringkasan Wikipedia Indonesia
//   .pass [panjang]       pembuat password acak (offline)
//   .short [link]         pemendek link (is.gd)
//   .qrcode [teks]        bikin kode QR dari teks/link
//   .pilih a | b | c      bot memilihkan salah satu
//   .dadu [sisi]  .koin   lempar dadu / koin
//   .cekkey               (owner) status API key & konfigurasi tanpa menampilkan isinya
import crypto from "crypto";
import config from "../config.js";

const TOOL_CMDS = ["sholat", "gempa", "kurs", "wiki", "pass", "short", "qrcode", "pilih", "dadu", "koin", "cekkey"];
export const isToolCmd = (cmd) => TOOL_CMDS.includes(cmd);
export const isOwnerCmd = (cmd) => cmd === "cekkey";

const title = (t) => "`" + t + "`";
const usage = (t, example, extra = []) => [title(t), `> Contoh: ${example}`, ...(extra.length ? ["", ...extra.map((e) => "- " + e)] : [])].join("\n");
const fail = (what, d) => [title("GAGAL " + what.toUpperCase()), ...[].concat(d).filter(Boolean).map((x) => "> " + x)].join("\n");

async function getJson(url, ms = 15000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { "User-Agent": "yann-bot/2.46", Accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
const rp = (n) => "Rp" + Math.round(n).toLocaleString("id-ID");
const pick = (a) => a[crypto.randomInt(a.length)];

// ---------- jadwal sholat ----------
async function sholat(args) {
  const city = String(args || "").trim();
  if (!city) return usage(".sholat [kota]", ".sholat bandung", ["Jadwal hari ini, metode Kemenag RI"]);
  const d = await getJson(`https://api.aladhan.com/v1/timingsByCity?city=${encodeURIComponent(city)}&country=Indonesia&method=20`);
  const t = d?.data?.timings;
  if (!t) throw new Error("kota tidak ditemukan");
  const row = (n, k) => `${n.padEnd(8)}: ${String(t[k]).slice(0, 5)}`;
  return [
    title("JADWAL SHOLAT"),
    `> ${city.toUpperCase()} · ${d.data.date?.readable || ""}`,
    "",
    "```",
    row("Imsak", "Imsak"), row("Subuh", "Fajr"), row("Terbit", "Sunrise"), row("Dzuhur", "Dhuhr"),
    row("Ashar", "Asr"), row("Maghrib", "Maghrib"), row("Isya", "Isha"),
    "```",
    "_Waktu setempat sesuai kota. Cocokkan dengan jadwal masjid terdekat._",
  ].join("\n");
}

// ---------- gempa BMKG ----------
async function gempa() {
  const d = await getJson("https://data.bmkg.go.id/DataMKG/TEWS/autogempa.json");
  const g = d?.Infogempa?.gempa;
  if (!g) throw new Error("data gempa kosong");
  return [
    title("GEMPA TERKINI"),
    `> ${g.Tanggal} · ${g.Jam}`,
    "",
    `- Magnitudo: *${g.Magnitude}*`,
    `- Kedalaman: ${g.Kedalaman}`,
    `- Lokasi: ${g.Wilayah}`,
    `- Koordinat: ${g.Lintang}, ${g.Bujur}`,
    `- Dirasakan: ${g.Dirasakan || "-"}`,
    `- Potensi: ${g.Potensi || "-"}`,
    "",
    "_Sumber: BMKG_",
  ].join("\n");
}

// ---------- kurs ----------
function parseMoney(s) {
  const m = String(s).toLowerCase().replace(/rp\.?/g, "").trim().match(/^([\d.,]+)\s*(k|rb|ribu|jt|juta|m)?$/);
  if (!m) return NaN;
  let n = m[1];
  // "1.500" (ribuan Indonesia) vs "1,5" (desimal)
  if (/^\d{1,3}(\.\d{3})+$/.test(n)) n = n.replace(/\./g, "");
  else n = n.replace(",", ".");
  let v = parseFloat(n);
  const mult = { k: 1e3, rb: 1e3, ribu: 1e3, jt: 1e6, juta: 1e6, m: 1e6 }[m[2]] || 1;
  return v * mult;
}
async function kurs(args) {
  const p = String(args || "").trim().split(/\s+/).filter(Boolean);
  if (!p.length) return usage(".kurs [jumlah] [dari] [ke]", ".kurs 10 usd idr", [".kurs usd = 1 USD ke Rupiah", ".kurs 100 eur jpy", "Kode mata uang 3 huruf: USD EUR JPY SGD MYR SAR dst"]);
  let amount = 1, from, to = "IDR";
  const nums = p.filter((x) => /^[\d.,]+(k|rb|ribu|jt|juta|m)?$/i.test(x));
  const codes = p.filter((x) => /^[a-z]{3}$/i.test(x)).map((x) => x.toUpperCase());
  if (nums.length) amount = parseMoney(nums[0]);
  if (!Number.isFinite(amount) || amount <= 0) return fail("kurs", "Jumlah tidak valid.");
  from = codes[0];
  if (codes[1]) to = codes[1];
  if (!from) return fail("kurs", "Sebutkan kode mata uang asal, contoh: usd");
  const d = await getJson(`https://open.er-api.com/v6/latest/${from}`);
  const rate = d?.rates?.[to];
  if (d?.result !== "success" || !rate) throw new Error(`kode mata uang ${from}/${to} tidak dikenal`);
  const out = amount * rate;
  const f = (n, c) => (c === "IDR" ? rp(n) : `${n.toLocaleString("id-ID", { maximumFractionDigits: 4 })} ${c}`);
  return [title("KURS"), `> ${f(amount, from)}`, "", `= *${f(out, to)}*`, `- 1 ${from} = ${rate.toLocaleString("id-ID", { maximumFractionDigits: 4 })} ${to}`, "", "_Kurs referensi, bukan kurs jual/beli bank._"].join("\n");
}

// ---------- wikipedia ----------
async function wiki(args) {
  const q = String(args || "").trim();
  if (!q) return usage(".wiki [topik]", ".wiki Candi Borobudur");
  let page = null;
  for (const lang of ["id", "en"]) {
    try {
      const s = await getJson(`https://${lang}.wikipedia.org/w/api.php?action=opensearch&limit=1&format=json&search=${encodeURIComponent(q)}`);
      const t = s?.[1]?.[0];
      if (!t) continue;
      const r = await getJson(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(t)}`);
      if (r?.extract) { page = { ...r, lang }; break; }
    } catch {}
  }
  if (!page) return fail("wiki", `Tidak ada hasil untuk "${q}".`);
  const text = page.extract.length > 900 ? page.extract.slice(0, 900).replace(/\s+\S*$/, "") + "…" : page.extract;
  return [title("WIKIPEDIA"), `> ${page.title}${page.lang === "en" ? " (English)" : ""}`, "", text, "", page.content_urls?.desktop?.page || ""].join("\n").trim();
}

// ---------- password ----------
function pass(args) {
  let n = parseInt(String(args || "").trim(), 10);
  if (!Number.isFinite(n)) n = 16;
  n = Math.max(8, Math.min(64, n));
  const sets = ["abcdefghijkmnopqrstuvwxyz", "ABCDEFGHJKLMNPQRSTUVWXYZ", "23456789", "!@#$%^&*-_=+?"];
  const all = sets.join("");
  const chars = sets.map((s) => s[crypto.randomInt(s.length)]);
  while (chars.length < n) chars.push(all[crypto.randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return [title("PASSWORD ACAK"), "", "```" + chars.join("") + "```", `> ${n} karakter · dibuat di perangkat bot`, "", "_Pakai di chat pribadi, jangan di grup. Hapus pesannya setelah disalin._"].join("\n");
}

// ---------- pemendek link ----------
async function short(args) {
  let url = String(args || "").trim();
  if (!url) return usage(".short [link]", ".short https://contoh.com/halaman/panjang");
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  try { new URL(url); } catch { return fail("short", "Link tidak valid."); }
  const d = await getJson(`https://is.gd/create.php?format=json&url=${encodeURIComponent(url)}`);
  if (!d?.shorturl) throw new Error(d?.errormessage || "gagal memendekkan");
  return [title("LINK PENDEK"), `> ${d.shorturl}`].join("\n");
}

// ---------- kode QR (kirim gambar) ----------
async function qrcode(args, sock, jid, msg) {
  const text = String(args || "").trim();
  if (!text) return usage(".qrcode [teks/link]", ".qrcode https://github.com/");
  if (text.length > 900) return fail("qrcode", "Teks terlalu panjang (maks 900 karakter).");
  const res = await fetch(`https://api.qrserver.com/v1/create-qr-code/?size=600x600&margin=10&data=${encodeURIComponent(text)}`, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const image = Buffer.from(await res.arrayBuffer());
  await sock.sendMessage(jid, { image, caption: title("KODE QR") }, { quoted: msg });
  return null;
}

// ---------- acak ----------
function pilih(args) {
  const opts = String(args || "").split(/\s*[|,]\s*|\s+atau\s+/i).map((s) => s.trim()).filter(Boolean);
  if (opts.length < 2) return usage(".pilih a | b | c", ".pilih nasi goreng | mie ayam | bakso", ["Pisahkan dengan | atau koma atau kata 'atau'"]);
  return [title("BOT MEMILIH"), `> ${opts.length} pilihan`, "", `👉 *${pick(opts)}*`].join("\n");
}
const dadu = (args) => {
  const s = Math.max(2, Math.min(1000, parseInt(args, 10) || 6));
  return `🎲 Dadu ${s} sisi: *${crypto.randomInt(1, s + 1)}*`;
};
const koin = () => `🪙 Hasilnya: *${pick(["Gambar", "Angka"])}*`;

// ---------- status konfigurasi (owner) ----------
const mask = (v) => {
  v = String(v || "");
  if (!v) return "belum diisi ⛔";
  return `terisi ✅ (${v.length} karakter, …${v.slice(-3)})`;
};
function cekkey() {
  const g = config.groq?.apiKey, gm = config.vision?.gemini?.apiKey, or = config.vision?.openrouter?.apiKey;
  const sb = config.swhd?.supabase || {};
  return [
    title("STATUS KONFIGURASI"),
    `- Groq (chat AI): ${mask(g)}`,
    `- Gemini (baca gambar/.ocr): ${mask(gm)}`,
    `- OpenRouter (cadangan gambar): ${mask(or)}`,
    `- Supabase (.swhd): ${sb.url && sb.serviceKey ? "terisi ✅" : "belum diisi (opsional)"}`,
    `- Owner: ${(config.owner || []).length} · Pengontrol: ${(config.controller || []).length}`,
    "",
    "Isi/ubah lewat file .env, atau API key lewat dashboard.",
  ].join("\n");
}

// ---------- pintu masuk ----------
export async function handle({ cmd, args, reply, sock, jid, msg }) {
  let out;
  try {
    if (cmd === "sholat") out = await sholat(args);
    else if (cmd === "gempa") out = await gempa();
    else if (cmd === "kurs") out = await kurs(args);
    else if (cmd === "wiki") out = await wiki(args);
    else if (cmd === "pass") out = pass(args);
    else if (cmd === "short") out = await short(args);
    else if (cmd === "qrcode") out = await qrcode(args, sock, jid, msg);
    else if (cmd === "pilih") out = pilih(args);
    else if (cmd === "dadu") out = dadu(args);
    else if (cmd === "koin") out = koin();
    else if (cmd === "cekkey") out = cekkey();
  } catch (e) {
    const why = e?.name === "TimeoutError" ? "server lama membalas, coba lagi"
      : /fetch failed|ENOTFOUND|ECONN|EAI_AGAIN/i.test(e?.message || "") ? "tidak bisa terhubung ke server, cek internet"
      : e?.message || "error tidak dikenal";
    out = fail(cmd, why);
  }
  if (out) await reply(out);
}
