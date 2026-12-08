// Fitur .download [link] -- ambil media (video/audio/gambar) dari link sosmed.
// Provider dicoba satu per satu. Kalau satu gagal -- baik saat minta link (mis. 403
// action_forbidden) MAUPUN saat mengunduh filenya (mis. HTTP 400 dari CDN) -- otomatis
// lanjut ke provider berikutnya. Lihat downloadMedia() di bagian bawah.
import { spawn } from "child_process";

const UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";
const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const MAX_BYTES = 64 * 1024 * 1024; // batas aman kirim ke WhatsApp (64 MB)
const TIMEOUT_MS = 15000; // per provider, supaya total tunggu tidak kelamaan

export const extractUrl = (text) => {
  const m = String(text || "").match(/https?:\/\/[^\s<>"']+/i);
  return m ? m[0].replace(/[),.;]+$/, "") : null;
};

// termasuk tiktok.com polos, www., vt., vm., m. (dulu "https://tiktok.com/.." tidak terdeteksi)
const isTikTok = (u) => /^https?:\/\/([a-z0-9-]+\.)*tiktok\.com(\/|$|\?)/i.test(u);

async function getJson(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok && !data) throw new Error(`HTTP ${res.status}`);
  return data;
}

// ---- Provider 1: azbry allinone ----
// Format sukses belum pasti, jadi hasilnya dibaca secara longgar (cari semua URL
// di dalam `result`, lalu dikelompokkan berdasarkan nama key / ekstensi).
function collectMedia(node, key = "", out = []) {
  if (!node) return out;
  if (typeof node === "string") {
    if (/^https?:\/\//i.test(node)) out.push({ url: node, key: key.toLowerCase() });
    return out;
  }
  if (Array.isArray(node)) {
    for (const x of node) collectMedia(x, key, out);
    return out;
  }
  if (typeof node === "object") {
    for (const [k, v] of Object.entries(node)) collectMedia(v, k, out);
  }
  return out;
}

const kindOf = ({ url, key }) => {
  const u = url.split("?")[0].toLowerCase();
  if (/\.(mp4|mov|webm|mkv)$/.test(u) || /video|play|hd|nowm|nowatermark/.test(key) || /mime_type=video|tiktokcdn|\/video\//.test(url)) return "video";
  if (/\.(mp3|m4a|aac|ogg|opus)$/.test(u) || /audio|music|mp3/.test(key)) return "audio";
  if (/\.(jpe?g|png|webp)$/.test(u) || /image|photo|img/.test(key)) return "image";
  return "unknown";
};

async function viaAzbry(link) {
  const d = await getJson(`https://api.azbry.com/api/download/allinone?url=${encodeURIComponent(link)}`);
  if (!d || d.status === false || !d.result) {
    throw new Error(`azbry: ${d?.error || d?.code || "gagal"}`);
  }
  const r = d.result;
  const items = collectMedia(r)
    // buang thumbnail/cover supaya tidak ikut terkirim sebagai "gambar"
    .filter((x) => !/thumb|cover|avatar|poster|preview/.test(x.key))
    .map((x) => ({ ...x, kind: kindOf(x) }))
    .filter((x) => x.kind !== "unknown");

  const title = (typeof r.title === "string" && r.title) || (typeof r.caption === "string" && r.caption) || "";
  const video = items.find((x) => x.kind === "video");
  if (video) return { type: "video", url: video.url, title };
  const images = items.filter((x) => x.kind === "image");
  if (images.length) return { type: "images", urls: [...new Set(images.map((x) => x.url))], title };
  const audio = items.find((x) => x.kind === "audio");
  if (audio) return { type: "audio", url: audio.url, title };
  throw new Error("azbry: tidak ada media di hasil");
}

// ---- Provider 1: nexray aio (semua platform) ----
async function viaNexray(link) {
  const d = await getJson(`https://api.nexray.eu.cc/downloader/aio?url=${encodeURIComponent(link)}`);
  if (!d || d.status !== true || !d.result) throw new Error(`nexray: ${d?.error || d?.message || "gagal"}`);
  const r = d.result;
  const medias = Array.isArray(r.medias) ? r.medias : [];
  const st = r.statistics || {};
  const info = {
    author: typeof r.author === "string" ? r.author : r.author?.nickname,
    username: r.unique_id,
    duration: r.duration,
    stats: { views: st.play_count, likes: st.digg_count, comments: st.comment_count, shares: st.share_count },
  };
  const title = r.title || "";
  const audioUrl = medias.find((x) => x.type === "audio")?.url;
  const videos = medias.filter((x) => x.type === "video" && x.url);
  const pick =
    videos.find((x) => /^hd_no_?watermark/i.test(x.quality || "")) ||
    videos.find((x) => /no_?watermark/i.test(x.quality || "")) ||
    videos[0];
  const alts = videos.filter((x) => x !== pick).map((x) => x.url);
  if (pick) return { type: "video", url: pick.url, alts, title, info, audioUrl };
  const imgs = medias.filter((x) => (x.type === "image" || x.type === "photo") && x.url);
  if (imgs.length) return { type: "images", urls: imgs.map((x) => x.url), title, info, audioUrl };
  if (audioUrl) return { type: "audio", url: audioUrl, title, info, audioUrl };
  throw new Error("nexray: tidak ada media");
}

// ---- Provider 2: tikwm (TikTok saja) ----
// Meniru plugin lama: POST ke /api/ dengan parameter di query + header browser Android.
async function viaTikwm(link) {
  if (!isTikTok(link)) throw new Error("tikwm: bukan link TikTok");
  const qs = new URLSearchParams({ url: link, count: "12", cursor: "0", web: "1", hd: "1" });
  const res = await fetch(`https://www.tikwm.com/api/?${qs}`, {
    method: "POST",
    headers: {
      Accept: "application/json, text/javascript, */*; q=0.01",
      "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      Origin: "https://www.tikwm.com",
      Referer: "https://www.tikwm.com/",
      "Sec-Ch-Ua": '"Not)A;Brand";v="24", "Chromium";v="116"',
      "Sec-Ch-Ua-Mobile": "?1",
      "Sec-Ch-Ua-Platform": "Android",
      "Sec-Fetch-Dest": "empty",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-origin",
      "User-Agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Mobile Safari/537.36",
      "X-Requested-With": "XMLHttpRequest",
    },
    body: "{}",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let d = null;
  try { d = await res.json(); } catch {}
  if (!d || d.code !== 0 || !d.data) throw new Error(`tikwm: ${d?.msg || "HTTP " + res.status}`);
  const x = d.data;
  const abs = (u) => (u && u.startsWith("/") ? "https://www.tikwm.com" + u : u);
  const info = {
    author: x.author?.nickname,
    username: x.author?.unique_id,
    duration: x.duration,
    stats: { views: x.play_count, likes: x.digg_count, comments: x.comment_count, shares: x.share_count },
  };
  const title = x.title || "";
  const audioUrl = abs(x.music || x.music_info?.play);
  if (Array.isArray(x.images) && x.images.length) return { type: "images", urls: x.images, title, info, audioUrl };
  const url = abs(x.hdplay || x.play);
  const alts = [abs(x.play), abs(x.wmplay)].filter((u) => u && u !== url);
  if (url) return { type: "video", url, alts, title, info, audioUrl };
  if (audioUrl) return { type: "audio", url: audioUrl, title, info, audioUrl };
  throw new Error("tikwm: tidak ada media");
}

// ---- Provider 3: baca langsung halaman TikTok (tanpa pihak ketiga) ----
async function viaTikTokPage(link) {
  if (!isTikTok(link)) throw new Error("tiktok: bukan link TikTok");
  const res = await fetch(link, {
    headers: { "User-Agent": DESKTOP_UA, "Accept-Language": "en-US,en;q=0.9", Accept: "text/html,*/*" },
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`tiktok: HTTP ${res.status}`);
  const cookie = (res.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
  const html = await res.text();
  const m = html.match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("tiktok: data halaman tidak ditemukan");
  let item;
  try {
    item = JSON.parse(m[1]).__DEFAULT_SCOPE__?.["webapp.video-detail"]?.itemInfo?.itemStruct;
  } catch {}
  if (!item) throw new Error("tiktok: video tidak ditemukan / privat");
  const headers = { Cookie: cookie, Referer: "https://www.tiktok.com/" };
  const title = item.desc || "";
  const imgs = item.imagePost?.images?.map((i) => i.imageURL?.urlList?.[0]).filter(Boolean);
  if (imgs?.length) return { type: "images", urls: imgs, title, headers };
  const url = item.video?.playAddr || item.video?.downloadAddr;
  if (url) return { type: "video", url, title, headers };
  throw new Error("tiktok: tidak ada media");
}

// ---- Provider 4: lovetik (TikTok saja) ----
async function viaLovetik(link) {
  if (!isTikTok(link)) throw new Error("lovetik: bukan link TikTok");
  const res = await fetch("https://lovetik.com/api/ajax/search", {
    method: "POST",
    headers: {
      "User-Agent": DESKTOP_UA,
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      Origin: "https://lovetik.com",
      Referer: "https://lovetik.com/",
      "X-Requested-With": "XMLHttpRequest",
    },
    body: new URLSearchParams({ query: link }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let d = null;
  try { d = await res.json(); } catch {}
  if (!d || !Array.isArray(d.links)) throw new Error(`lovetik: ${d?.mess || "HTTP " + res.status}`);
  const title = d.desc || "";
  const links = d.links.filter((l) => l?.a && /^https?:/.test(l.a));
  const video = links.find((l) => /mp4|video|no watermark/i.test(l.t || ""));
  if (video) return { type: "video", url: video.a, title };
  const audio = links.find((l) => /mp3|audio/i.test(l.t || ""));
  if (audio) return { type: "audio", url: audio.a, title };
  throw new Error("lovetik: tidak ada media");
}

// ---- Provider 5+: API publik komunitas (format respons dibaca longgar) ----
// Tiap API memakai skema berbeda, jadi cukup cari URL media di seluruh JSON.
// Kalau ada yang mati/berubah, provider itu dilewati otomatis.
const GENERIC = [
  ["siputzx", (u) => `https://api.siputzx.my.id/api/d/tiktok?url=${encodeURIComponent(u)}`, true],
  ["ryzendesu", (u) => `https://api.ryzendesu.vip/api/downloader/ttdl?url=${encodeURIComponent(u)}`, true],
  ["vreden", (u) => `https://api.vreden.my.id/api/tiktok?url=${encodeURIComponent(u)}`, true],
  ["nekolabs", (u) => `https://api.nekolabs.web.id/downloader/tiktok?url=${encodeURIComponent(u)}`, true],
  ["tiklydown", (u) => `https://api.tiklydown.eu.org/api/download/v3?url=${encodeURIComponent(u)}`, true],
];

const makeGeneric = ([name, build, tiktokOnly]) => async (link) => {
  if (tiktokOnly && !isTikTok(link)) throw new Error(`${name}: bukan link TikTok`);
  const d = await getJson(build(link));
  if (!d) throw new Error(`${name}: respons kosong`);
  const items = collectMedia(d)
    .filter((x) => !/thumb|cover|avatar|poster|preview|origin_cover|dynamic/.test(x.key))
    .map((x) => ({ ...x, kind: kindOf(x) }))
    .filter((x) => x.kind !== "unknown");
  const title = (typeof d.result?.title === "string" && d.result.title) || (typeof d.data?.title === "string" && d.data.title) || "";
  const videos = [...new Set(items.filter((x) => x.kind === "video").map((x) => x.url))];
  if (videos.length) return { type: "video", url: videos[0], alts: videos.slice(1, 4), title };
  const images = items.filter((x) => x.kind === "image");
  if (images.length) return { type: "images", urls: [...new Set(images.map((x) => x.url))], title };
  const audio = items.find((x) => x.kind === "audio");
  if (audio) return { type: "audio", url: audio.url, title };
  throw new Error(`${name}: tidak ada media`);
};

// [nama, fungsi]. Provider khusus TikTok langsung gagal cepat kalau linknya bukan TikTok.
const PROVIDERS = [
  ["nexray", viaNexray],
  ["tikwm", viaTikwm],
  ["tiktok", viaTikTokPage],
  ["lovetik", viaLovetik],
  ...GENERIC.map((g) => [g[0], makeGeneric(g)]),
  ["azbry", viaAzbry],
];

// Satu-satunya fungsi yang perlu dipanggil dari luar: cari link media DAN unduh filenya.
// Kalau provider memberi link tapi filenya tidak bisa diunduh (HTTP 400/403/404, isinya
// bukan media, dll), provider berikutnya dicoba -- bukan langsung menyerah.
// Hasil: { media, kind: "video"|"audio"|"images", buffers: [Buffer, ...] }
export async function downloadMedia(link, { audioOnly = false } = {}) {
  const errors = [];
  const note = (name, e) => {
    if (/bukan link TikTok/.test(e.message)) return; // provider ini memang tidak berlaku untuk link ini
    const msg = e.name === "TimeoutError" || /aborted|timeout/i.test(e.message) ? "timeout" : e.message;
    errors.push(`${name}: ${String(msg).replace(new RegExp("^" + name + ": "), "").slice(0, 100)}`);
  };

  for (const [name, provider] of PROVIDERS) {
    let media;
    try {
      media = await provider(link);
    } catch (e) {
      console.error(`[download] ${name} (cari link):`, e.message);
      note(name, e);
      continue;
    }
    try {
      const got = await grabFiles(media, audioOnly);
      console.log(`[download] sukses via ${name} (${got.kind})`);
      return { media, ...got };
    } catch (e) {
      console.error(`[download] ${name} (unduh file):`, e.message);
      note(name, e);
    }
  }
  const err = new Error("Semua provider gagal");
  err.details = errors.length
    ? [...errors.slice(0, 5), ...(errors.length > 5 ? [`+${errors.length - 5} provider lain juga gagal`] : [])]
    : ["link tidak dikenali atau tidak ada provider yang berlaku"];
  throw err;
}

// Kompatibilitas: kode lama masih boleh memanggil resolveMedia() (hanya cari link, tanpa unduh)
export async function resolveMedia(link) {
  const errors = [];
  for (const [name, provider] of PROVIDERS) {
    try {
      return await provider(link);
    } catch (e) {
      if (!/bukan link TikTok/.test(e.message)) errors.push(`${name}: ${e.message}`);
    }
  }
  const err = new Error("Semua provider gagal");
  err.details = errors;
  throw err;
}

async function grabFiles(media, audioOnly) {
  if (audioOnly) {
    const urls = [...new Set([media.audioUrl, media.type === "audio" ? media.url : null].filter(Boolean))];
    if (!urls.length) throw new Error("audio tidak tersedia untuk link ini");
    return { kind: "audio", buffers: [await fetchFirst(urls, "audio", media.headers)] };
  }
  if (media.type === "video") {
    const urls = [...new Set([media.url, ...(media.alts || [])].filter(Boolean))];
    return { kind: "video", buffers: [await fetchFirst(urls, "video", media.headers)] };
  }
  if (media.type === "audio") {
    return { kind: "audio", buffers: [await fetchFirst([media.url], "audio", media.headers)] };
  }
  // slideshow foto: gambar yang gagal dilewati, asal minimal satu berhasil
  // semua gambar diunduh BERSAMAAN (lebih cepat), urutan slide tetap terjaga
  let lastErr;
  const got = await Promise.all(media.urls.slice(0, 10).map((u) => fetchBuffer(u, media.headers, "image").catch((e) => { lastErr = e; return null; })));
  const buffers = got.filter(Boolean);
  if (!buffers.length) throw lastErr || new Error("tidak ada gambar yang bisa diunduh");
  return { kind: "images", buffers };
}

async function fetchFirst(urls, kind, headers) {
  let lastErr = new Error("tidak ada link");
  for (const u of urls) {
    try { return await fetchBuffer(u, headers, kind); } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// ---- unduh file ----
const originOf = (u) => { try { return new URL(u).origin + "/"; } catch { return ""; } };

// Isi file harus benar-benar media, bukan halaman/JSON error yang berstatus 200
function checkBody(buf, kind) {
  if (buf.length < 1024) throw new Error("file kosong / terlalu kecil");
  const head = buf.subarray(0, 64).toString("latin1").trimStart();
  if (head[0] === "{" || head[0] === "[" || /^<(!doctype|html|\?xml)/i.test(head)) {
    throw new Error("server membalas halaman/JSON, bukan file " + (kind || "media"));
  }
}

function curlGet(url, headers) {
  return new Promise((resolve, reject) => {
    const args = ["-sSL", "--fail", "--max-time", "120", "-A", DESKTOP_UA];
    for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() !== "user-agent") args.push("-H", `${k}: ${v}`);
    args.push(url);
    const p = spawn("curl", args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let size = 0, err = "";
    p.stdout.on("data", (d) => {
      size += d.length;
      if (size > MAX_BYTES) { p.kill(); reject(new Error("file terlalu besar (>64MB)")); return; }
      chunks.push(d);
    });
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => reject(e.code === "ENOENT" ? new Error("curl tidak terpasang") : e));
    p.on("close", (code) => {
      if (code === 0) return resolve(Buffer.concat(chunks));
      const m = err.match(/error: (\d{3})/);
      reject(new Error(m ? `HTTP ${m[1]}` : `curl gagal (kode ${code})`));
    });
  });
}

async function fetchOnce(url, headers) {
  const res = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const len = Number(res.headers.get("content-length") || 0);
  if (len > MAX_BYTES) throw new Error("file terlalu besar (>64MB)");
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error("file terlalu besar (>64MB)");
  return buf;
}

// Unduh file ke Buffer. Dicoba bertahap karena CDN sering menolak (HTTP 400/403) kombinasi
// header tertentu: 1) header dari provider, 2) tanpa Referer, 3) Referer situsnya sendiri,
// 4) Referer TikTok + Range, 5) curl (sidik TLS berbeda dari Node).
export async function fetchBuffer(url, extraHeaders = {}, kind = "") {
  const origin = originOf(url);
  const attempts = [];
  if (extraHeaders && Object.keys(extraHeaders).length) {
    attempts.push(["provider", { "User-Agent": DESKTOP_UA, ...extraHeaders }]);
  }
  attempts.push(
    ["polos", { "User-Agent": UA, Accept: "*/*" }],
    ["referer-situs", { "User-Agent": DESKTOP_UA, Accept: "*/*", ...(origin ? { Referer: origin } : {}) }],
    ["referer-tiktok", { "User-Agent": DESKTOP_UA, Accept: "*/*", Referer: "https://www.tiktok.com/", Range: "bytes=0-" }],
  );
  const errs = [];
  for (const [name, headers] of attempts) {
    try {
      const buf = await fetchOnce(url, headers);
      checkBody(buf, kind);
      return buf;
    } catch (e) {
      console.error(`[download] unduh (${name}) gagal: ${e.message}`);
      if (/terlalu besar/.test(e.message)) throw e;
      errs.push(e);
    }
  }
  try {
    const buf = await curlGet(url, { Accept: "*/*", ...(origin ? { Referer: origin } : {}) });
    checkBody(buf, kind);
    return buf;
  } catch (e) {
    if (!errs.length && !/curl tidak terpasang/.test(e.message)) errs.push(e); // error fetch lebih informatif, curl hanya cadangan
  }
  // laporkan error yang paling informatif (HTTP xxx), bukan yang generik
  throw errs.find((e) => /HTTP \d{3}/.test(e.message)) || errs[0];
}

const fmt = (n) => (n === undefined || n === null || n === "" ? "-" : Number(n).toLocaleString("id-ID"));

// Caption (format WhatsApp): > kutipan author & judul, - bullet durasi & statistik
export function buildCaption(m) {
  const i = m.info || {};
  const L = [];
  const who = i.author ? `${i.author}${i.username ? ` (@${i.username})` : ""}` : "";
  if (who) L.push(`> *${who}*`);
  if (m.title) {
    const t = String(m.title).replace(/\s*\n+\s*/g, " ").trim().slice(0, 300);
    if (t) L.push(`> ${t}`);
  }
  const d = [];
  if (i.duration) d.push(`- Durasi: ${i.duration} detik`);
  const st = i.stats || {};
  if (st.views !== undefined) d.push(`- Ditonton: ${fmt(st.views)}`);
  if (st.likes !== undefined) d.push(`- Suka: ${fmt(st.likes)}`);
  if (st.comments !== undefined) d.push(`- Komentar: ${fmt(st.comments)}`);
  if (st.shares !== undefined) d.push(`- Dibagikan: ${fmt(st.shares)}`);
  if (d.length) L.push(...(L.length ? [""] : []), ...d);
  return L.join("\n");
}
