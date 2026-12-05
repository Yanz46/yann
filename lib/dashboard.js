// Dashboard web lokal untuk kontrol bot (localhost).
// Tampilan: liquid glass, satu halaman dengan tab (Ringkasan / Aktivitas / Kontrol), data hidup tanpa reload.
// Fitur: monitoring CPU/RAM, status WA, statistik pesan/user, riwayat command, log error, uptime,
// restart, reset statistik, pengaturan API key.
//
// Restart: memakai jalur yang sama dengan perintah .restart (kode keluar 42 untuk start.sh, atau menyalakan
// salinan diri sendiri kalau tidak dijalankan lewat start.sh). Dulu langsung process.exit(0) sehingga bot cuma mati.
import http from "http";
import os from "os";
import crypto from "crypto";
import { spawn } from "child_process";
import * as stats from "./stats.js";
import * as settings from "./settings.js";
import config from "../config.js";

const PORT = Number(process.env.YANN_DASHBOARD_PORT || config.dashboard?.port || 3080);
const HOST = process.env.YANN_DASHBOARD_HOST || "127.0.0.1";

let server = null;
let restartRequested = false;
let onRestart = null; // diisi index.js lewat start({ onRestart })

// ---------- CPU % (disampel di server supaya tidak kacau kalau banyak tab terbuka) ----------
const cpuTimes = () => {
  let idle = 0, total = 0;
  for (const c of os.cpus() || []) {
    for (const k of Object.keys(c.times)) total += c.times[k];
    idle += c.times.idle;
  }
  return { idle, total };
};
let lastCpu = cpuTimes();
let cpuPercent = 0;
const sampleCpu = () => {
  const now = cpuTimes();
  const dT = now.total - lastCpu.total;
  const dI = now.idle - lastCpu.idle;
  lastCpu = now;
  if (dT > 0) cpuPercent = Math.max(0, Math.min(100, Math.round(100 * (1 - dI / dT))));
  else {
    // Android/Termux kadang menutup /proc/stat -> pakai load average sebagai perkiraan
    const cores = (os.cpus() || []).length || 1;
    cpuPercent = Math.max(0, Math.min(100, Math.round(((os.loadavg?.()[0] || 0) / cores) * 100)));
  }
};
setInterval(sampleCpu, 3000).unref();
sampleCpu();

const hasKey = (v) => typeof v === "string" && v.trim().length > 8;
function snapshot() {
  const snap = stats.getSnapshot();
  return {
    ...snap,
    cpuPercent,
    procRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    nodeVersion: process.version,
    supervised: !!process.env.YANN_SUPERVISED,
    restarting: restartRequested,
    keys: {
      groq: hasKey(settings.get("apiKey.groq") || config.groq?.apiKey),
      gemini: hasKey(settings.get("apiKey.gemini") || config.vision?.gemini?.apiKey),
      openrouter: hasKey(settings.get("apiKey.openrouter") || config.vision?.openrouter?.apiKey),
    },
  };
}

// ---------- restart ----------
function doRestart() {
  if (restartRequested) return;
  restartRequested = true;
  console.log("[dashboard] restart diminta lewat web");
  try { stats.flush?.(); } catch {}
  setTimeout(() => {
    try {
      if (typeof onRestart === "function") return onRestart(); // restartProcess() milik index.js
      if (process.env.YANN_SUPERVISED) process.exit(42); // start.sh menyalakan lagi
      stop(); // lepas port dulu supaya salinan baru bisa memakainya
      const child = spawn(process.argv[0], process.argv.slice(1), { detached: true, stdio: "inherit", env: process.env });
      child.unref();
      process.exit(0);
    } catch (e) {
      restartRequested = false;
      console.error("[dashboard] restart gagal:", e.message);
      stats.onError(e.message, "dashboard restart");
    }
  }, 700);
}

// ---------- halaman ----------
const PAGE = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
<meta name="theme-color" content="#0a0e24"/>
<title>Dashboard</title>
<style>
  :root{
    --ink:#0a0e24; --text:#f4f7ff; --muted:rgba(232,238,255,.62); --faint:rgba(232,238,255,.38);
    --ok:#6ee7b7; --bad:#fda4af; --warn:#fcd34d; --aqua:#67e8f9; --violet:#a5b4fc; --rose:#f9a8d4;
    --glass-bg:linear-gradient(145deg,rgba(255,255,255,.17),rgba(255,255,255,.05) 55%,rgba(255,255,255,.09));
    --glass-line:rgba(255,255,255,.2);
    --r-lg:30px; --r-md:22px; --r-sm:14px;
    --font:"SF Pro Display","Segoe UI Variable Display","Segoe UI",Roboto,"Helvetica Neue",system-ui,sans-serif;
  }
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
  html{background:var(--ink)}
  body{margin:0;min-height:100vh;font-family:var(--font);color:var(--text);line-height:1.45;
    padding:max(14px,env(safe-area-inset-top)) 14px calc(112px + env(safe-area-inset-bottom));overflow-x:hidden}

  /* latar: warna-warni yang diburamkan supaya kacanya punya sesuatu untuk dibiaskan */
  .backdrop{position:fixed;inset:0;z-index:-1;overflow:hidden;background:
    radial-gradient(120% 80% at 50% 0%,#1b1f5e 0%,var(--ink) 62%)}
  .orb{position:absolute;border-radius:50%;filter:blur(64px);opacity:.75;will-change:transform}
  .orb.a{width:62vmax;height:62vmax;left:-22vmax;top:-18vmax;background:#5b4bff;animation:drift 34s ease-in-out infinite alternate}
  .orb.b{width:48vmax;height:48vmax;right:-18vmax;top:22vh;background:#06b6d4;opacity:.55;animation:drift 41s ease-in-out -9s infinite alternate-reverse}
  .orb.c{width:42vmax;height:42vmax;left:12vw;bottom:-20vmax;background:#ec4899;opacity:.45;animation:drift 47s ease-in-out -17s infinite alternate}
  @keyframes drift{to{transform:translate3d(8vmax,5vmax,0) scale(1.12)}}

  /* kaca */
  .glass{position:relative;border-radius:var(--r-md);background:var(--glass-bg);
    -webkit-backdrop-filter:blur(26px) saturate(185%);backdrop-filter:blur(26px) saturate(185%);
    border:1px solid var(--glass-line);
    box-shadow:inset 0 1.5px 0 rgba(255,255,255,.5),inset 0 -1px 0 rgba(255,255,255,.07),inset 0 0 28px rgba(255,255,255,.05),0 22px 44px -16px rgba(3,4,28,.55)}
  .glass::before{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;
    background:radial-gradient(130% 70% at 12% -12%,rgba(255,255,255,.3),transparent 55%)}
  .glass>*{position:relative}
  @supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.glass{background:rgba(32,38,92,.92)}}

  .wrap{max-width:1040px;margin:0 auto}
  .top{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px 12px 18px;border-radius:999px;margin-bottom:14px}
  .brand{display:flex;align-items:center;gap:12px;min-width:0}
  .logo{width:36px;height:36px;border-radius:12px;flex:none;display:grid;place-items:center;font-weight:700;font-size:1.05rem;
    background:linear-gradient(145deg,#c7d2fe,#67e8f9);color:#0a0e24;box-shadow:inset 0 1px 0 #fff8,0 6px 14px -4px #67e8f9aa}
  .brand b{font-size:1.02rem;font-weight:650;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block}
  .brand small{color:var(--muted);font-size:.78rem;display:block}
  .pill{display:inline-flex;align-items:center;gap:8px;padding:8px 14px;border-radius:999px;font-size:.84rem;font-weight:550;white-space:nowrap;
    background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.16);box-shadow:inset 0 1px 0 rgba(255,255,255,.3)}
  .dot{width:9px;height:9px;border-radius:50%;background:var(--faint)}
  .pill.ok .dot{background:var(--ok);box-shadow:0 0 0 4px rgba(110,231,183,.2),0 0 14px var(--ok)}
  .pill.bad .dot{background:var(--bad);box-shadow:0 0 0 4px rgba(253,164,175,.2)}
  .pill.warn .dot{background:var(--warn);box-shadow:0 0 0 4px rgba(252,211,77,.2)}

  /* tab */
  .tab{display:none}.tab.on{display:block;animation:in .28s ease-out}
  @keyframes in{from{opacity:0;transform:translateY(6px)}}
  .grid{display:grid;gap:14px}
  .g-sum{grid-template-columns:1fr}
  .col{display:grid;gap:14px}
  .hero{padding:22px 20px 20px;border-radius:var(--r-lg)}
  .hero h2{margin:0 0 2px;font-size:1.35rem;font-weight:650;letter-spacing:-.02em}
  .hero p{margin:0;color:var(--muted);font-size:.9rem}
  .gauges{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:18px}
  .gauge{text-align:center;padding:14px 8px 12px;border-radius:var(--r-md);background:rgba(8,10,40,.28);border:1px solid rgba(255,255,255,.1);box-shadow:inset 0 1px 0 rgba(255,255,255,.14)}
  .gauge svg{width:min(132px,100%);height:auto;display:block;margin:0 auto}
  .gauge .trk{fill:none;stroke:rgba(255,255,255,.12);stroke-width:9}
  .gauge .bar{fill:none;stroke-width:9;stroke-linecap:round;transform:rotate(-90deg);transform-origin:50% 50%;transition:stroke-dashoffset .8s cubic-bezier(.2,.8,.2,1),stroke .4s}
  .gauge .num{font-size:25px;font-weight:650;fill:var(--text);letter-spacing:-.02em}
  .gauge .name{font-size:.88rem;font-weight:600;margin-top:4px}
  .gauge .sub{color:var(--muted);font-size:.76rem}
  .tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
  .tile{padding:16px 14px;border-radius:var(--r-md)}
  .tile .v{font-size:1.55rem;font-weight:650;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
  .tile .l{color:var(--muted);font-size:.8rem}
  .card{padding:18px}
  .card h3{margin:0 0 12px;font-size:1rem;font-weight:620;letter-spacing:-.01em}
  .kv{display:grid;grid-template-columns:auto 1fr;gap:9px 16px;font-size:.88rem}
  .kv dt{color:var(--muted)}.kv dd{margin:0;text-align:right;overflow-wrap:anywhere}
  .rank{display:grid;gap:10px}
  .rank .row{display:grid;gap:5px;font-size:.88rem}
  .rank .row div{display:flex;justify-content:space-between;gap:10px}
  .rank .meter{height:8px;border-radius:99px;background:rgba(255,255,255,.1);overflow:hidden}
  .rank .meter i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,var(--aqua),var(--violet));transition:width .6s}
  .empty{color:var(--faint);font-size:.88rem;padding:6px 0}

  .list{display:grid;gap:8px;max-height:62vh;overflow:auto;margin:0 -6px;padding:0 6px;scrollbar-width:thin}
  .item{padding:11px 13px;border-radius:var(--r-sm);background:rgba(8,10,40,.26);border:1px solid rgba(255,255,255,.09);font-size:.86rem;display:grid;gap:3px}
  .item .when{color:var(--faint);font-size:.75rem}
  .item code{font:600 .86rem ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--aqua)}
  .item.err code{color:var(--bad)}
  .item .msg{color:var(--muted);overflow-wrap:anywhere}
  .two{display:flex;justify-content:space-between;gap:10px;align-items:baseline}

  /* form & tombol */
  .btn{appearance:none;font:inherit;font-weight:600;font-size:.92rem;color:var(--text);cursor:pointer;padding:12px 18px;border-radius:999px;
    background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.2);box-shadow:inset 0 1px 0 rgba(255,255,255,.4);
    -webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);transition:transform .15s,background .2s}
  .btn:hover{background:rgba(255,255,255,.2)}.btn:active{transform:scale(.97)}
  .btn.danger{color:#ffe4e8;background:rgba(244,63,94,.28);border-color:rgba(253,164,175,.45)}
  .btn.danger:hover{background:rgba(244,63,94,.42)}
  .btn.primary{color:#07102a;background:linear-gradient(145deg,#e0e7ff,#67e8f9);border-color:rgba(255,255,255,.7)}
  .btn:disabled{opacity:.5;cursor:default}
  .btn:focus-visible,.dock button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--aqua);outline-offset:2px}
  .actions{display:flex;gap:10px;flex-wrap:wrap}
  .note{color:var(--muted);font-size:.8rem;margin:12px 0 0}
  .field{display:flex;gap:8px;flex-wrap:wrap}
  input,select{font:inherit;font-size:.92rem;color:var(--text);background:rgba(8,10,40,.35);border:1px solid rgba(255,255,255,.16);border-radius:14px;padding:11px 14px;min-width:0}
  input{flex:1 1 180px}select option{color:#111}
  .keys{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}

  /* dock bawah */
  .dock{position:fixed;left:50%;bottom:calc(14px + env(safe-area-inset-bottom));transform:translateX(-50%);display:flex;gap:4px;padding:6px;border-radius:999px;z-index:5;max-width:calc(100vw - 24px)}
  .dock button{appearance:none;border:0;font:inherit;font-size:.86rem;font-weight:600;color:var(--muted);background:transparent;padding:11px 20px;border-radius:999px;cursor:pointer;display:flex;align-items:center;gap:8px;transition:background .25s,color .25s}
  .dock button svg{width:19px;height:19px;stroke:currentColor;fill:none;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
  .dock button.on{color:var(--text);background:rgba(255,255,255,.2);box-shadow:inset 0 1px 0 rgba(255,255,255,.5),0 6px 16px -6px rgba(0,0,0,.4)}

  /* lembar konfirmasi + layar restart */
  .scrim{position:fixed;inset:0;z-index:20;display:none;align-items:flex-end;justify-content:center;padding:16px;background:rgba(4,6,24,.5);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}
  .scrim.on{display:flex;animation:fade .2s}
  @keyframes fade{from{opacity:0}}
  .sheet{width:min(440px,100%);padding:22px;border-radius:var(--r-lg);animation:rise .3s cubic-bezier(.2,.9,.25,1.1)}
  @keyframes rise{from{transform:translateY(30px);opacity:0}}
  .sheet h3{margin:0 0 6px;font-size:1.15rem}.sheet p{margin:0 0 18px;color:var(--muted);font-size:.9rem}
  .sheet .actions{justify-content:flex-end}
  .spin{width:38px;height:38px;border-radius:50%;border:3px solid rgba(255,255,255,.2);border-top-color:var(--aqua);animation:sp 1s linear infinite;margin:0 0 14px}
  @keyframes sp{to{transform:rotate(360deg)}}
  .toast{position:fixed;left:50%;top:calc(14px + env(safe-area-inset-top));transform:translate(-50%,-80px);z-index:30;padding:11px 18px;border-radius:999px;font-size:.88rem;font-weight:550;transition:transform .35s cubic-bezier(.2,.9,.25,1.1)}
  .toast.on{transform:translate(-50%,0)}

  @media(min-width:880px){
    body{padding:28px 28px 120px}
    .g-sum{grid-template-columns:1.35fr 1fr;align-items:start}
    .gauges{gap:14px}
    .scrim{align-items:center}
  }
  @media(max-width:440px){.dock button{padding:11px 15px}.dock button span{display:none}.dock button.on span{display:inline}}
  @media(max-width:360px){.tiles{grid-template-columns:1fr 1fr}}
  @media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style>
</head>
<body>
<div class="backdrop" aria-hidden="true"><i class="orb a"></i><i class="orb b"></i><i class="orb c"></i></div>

<div class="wrap">
  <header class="top glass">
    <div class="brand"><div class="logo" id="logo">Y</div><div style="min-width:0"><b id="botName">yann</b><small id="sinceTxt">memuat...</small></div></div>
    <span class="pill" id="waPill"><i class="dot"></i><span id="waTxt">WA</span></span>
  </header>

  <section class="tab on" id="tab-ringkasan">
    <div class="grid g-sum">
      <div class="hero glass">
        <h2 id="heroTitle">Memuat...</h2>
        <p id="heroSub">&nbsp;</p>
        <div class="gauges">
          <div class="gauge">
            <svg viewBox="0 0 120 120" role="img" aria-label="Pemakaian CPU"><circle class="trk" cx="60" cy="60" r="50"/><circle class="bar" id="cpuBar" cx="60" cy="60" r="50" stroke="url(#gA)" stroke-dasharray="314.16" stroke-dashoffset="314.16"/><text class="num" id="cpuNum" x="60" y="68" text-anchor="middle">0%</text>
              <defs><linearGradient id="gA" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#67e8f9"/><stop offset="1" stop-color="#a5b4fc"/></linearGradient><linearGradient id="gB" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f9a8d4"/><stop offset="1" stop-color="#a5b4fc"/></linearGradient></defs></svg>
            <div class="name">CPU</div><div class="sub" id="cpuSub">-</div>
          </div>
          <div class="gauge">
            <svg viewBox="0 0 120 120" role="img" aria-label="Pemakaian RAM"><circle class="trk" cx="60" cy="60" r="50"/><circle class="bar" id="ramBar" cx="60" cy="60" r="50" stroke="url(#gB)" stroke-dasharray="314.16" stroke-dashoffset="314.16"/><text class="num" id="ramNum" x="60" y="68" text-anchor="middle">0%</text></svg>
            <div class="name">RAM</div><div class="sub" id="ramSub">-</div>
          </div>
        </div>
      </div>

      <div class="col">
        <div class="tiles">
          <div class="tile glass"><div class="v" id="nMsg">0</div><div class="l">Pesan masuk</div></div>
          <div class="tile glass"><div class="v" id="nCmd">0</div><div class="l">Perintah</div></div>
          <div class="tile glass"><div class="v" id="nUser">0</div><div class="l">Pengguna</div></div>
        </div>
        <div class="card glass"><h3>Perintah terpopuler</h3><div class="rank" id="rank"><div class="empty">Belum ada perintah.</div></div></div>
        <div class="card glass"><h3>Perangkat</h3>
          <dl class="kv">
            <dt>Host</dt><dd id="kHost">-</dd>
            <dt>Prosesor</dt><dd id="kCpu">-</dd>
            <dt>Beban (1/5/15 mnt)</dt><dd id="kLoad">-</dd>
            <dt>Memori bot</dt><dd id="kRss">-</dd>
            <dt>Node</dt><dd id="kNode">-</dd>
          </dl>
        </div>
      </div>
    </div>
  </section>

  <section class="tab" id="tab-aktivitas">
    <div class="grid">
      <div class="card glass"><h3>Riwayat perintah</h3><div class="list" id="cmdList"></div></div>
      <div class="card glass"><h3>Log error</h3><div class="list" id="errList"></div></div>
    </div>
  </section>

  <section class="tab" id="tab-kontrol">
    <div class="grid">
      <div class="card glass">
        <h3>Kontrol bot</h3>
        <div class="actions">
          <button class="btn danger" id="btnRestart">Restart bot</button>
          <button class="btn" id="btnReset">Reset statistik</button>
        </div>
        <p class="note" id="restartNote">Bot dimatikan lalu dinyalakan lagi otomatis. Halaman ini tersambung kembali sendiri.</p>
      </div>
      <div class="card glass">
        <h3>API key</h3>
        <div class="keys" id="keys"></div>
        <div class="field">
          <select id="keyWhich"><option value="groq">Groq</option><option value="gemini">Gemini</option><option value="openrouter">OpenRouter</option></select>
          <input id="keyVal" type="password" placeholder="Tempel API key baru" autocomplete="off"/>
          <button class="btn primary" id="btnKey">Simpan</button>
        </div>
        <p class="note">Disimpan di data/settings.json dan langsung dipakai. Jangan bagikan key ini ke siapa pun.</p>
      </div>
    </div>
  </section>
</div>

<nav class="dock glass" aria-label="Menu">
  <button class="on" data-tab="ringkasan"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="7.5" height="9" rx="2"/><rect x="13.5" y="3" width="7.5" height="5" rx="2"/><rect x="13.5" y="11" width="7.5" height="10" rx="2"/><rect x="3" y="15" width="7.5" height="6" rx="2"/></svg><span>Ringkasan</span></button>
  <button data-tab="aktivitas"><svg viewBox="0 0 24 24"><path d="M3 12h4l3 8 4-16 3 8h4"/></svg><span>Aktivitas</span></button>
  <button data-tab="kontrol"><svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg><span>Kontrol</span></button>
</nav>

<div class="scrim" id="scrim"><div class="sheet glass" id="sheet"></div></div>
<div class="toast glass" id="toast" role="status"></div>

<script>
(() => {
  const $ = (id) => document.getElementById(id);
  const C = 2 * Math.PI * 50;
  let polling = null, restarting = false;

  const dur = (s) => {
    s = Math.max(0, Math.floor(s));
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? d + " hari " + h + " jam" : h ? h + " jam " + m + " mnt" : m ? m + " mnt " + (s % 60) + " dtk" : s + " dtk";
  };
  const clock = (t) => new Date(t).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const day = (t) => new Date(t).toLocaleDateString("id-ID", { day: "numeric", month: "short" });
  const num = (n) => Number(n || 0).toLocaleString("id-ID");
  const heat = (p) => (p >= 90 ? "#fda4af" : p >= 75 ? "#fcd34d" : null);

  function gauge(bar, txt, pct) {
    pct = Math.max(0, Math.min(100, pct || 0));
    $(bar).style.strokeDashoffset = C * (1 - pct / 100);
    const h = heat(pct);
    $(bar).setAttribute("stroke", h || (bar === "cpuBar" ? "url(#gA)" : "url(#gB)"));
    $(txt).textContent = pct + "%";
  }

  function empty(parent, text) { const e = document.createElement("div"); e.className = "empty"; e.textContent = text; parent.append(e); }
  function row(parent, cls, top, msg, when) {
    const el = document.createElement("div");
    el.className = "item " + cls;
    const a = document.createElement("div"); a.className = "two";
    const c = document.createElement("code"); c.textContent = top;
    const w = document.createElement("span"); w.className = "when"; w.textContent = when;
    a.append(c, w); el.append(a);
    if (msg) { const m = document.createElement("div"); m.className = "msg"; m.textContent = msg; el.append(m); }
    parent.append(el);
  }

  function render(s) {
    document.title = "Dashboard " + (s.botName || "yann");
    $("botName").textContent = s.botName || "yann";
    $("logo").textContent = (s.botName || "y").trim().charAt(0).toUpperCase();
    $("sinceTxt").textContent = "aktif " + dur(s.uptimeSec);

    const open = s.waStatus === "open";
    $("waPill").className = "pill " + (s.restarting ? "warn" : open ? "ok" : s.waStatus === "connecting" ? "warn" : "bad");
    $("waTxt").textContent = s.restarting ? "Restart..." : open ? "WhatsApp tersambung" : s.waStatus === "connecting" ? "Menyambung..." : "WhatsApp terputus";

    $("heroTitle").textContent = open ? "Bot sedang berjalan" : s.waStatus === "connecting" ? "Bot sedang menyambung" : "Bot belum tersambung";
    $("heroSub").textContent = "Proses aktif " + dur(s.processUptime) + " · diperbarui " + clock(Date.now());

    const sys = s.system || {};
    gauge("cpuBar", "cpuNum", s.cpuPercent);
    $("cpuSub").textContent = (sys.cpuCount || "?") + " inti";
    gauge("ramBar", "ramNum", sys.memPercent);
    $("ramSub").textContent = (sys.memUsedMb || 0) + " / " + (sys.memTotalMb || 0) + " MB";

    $("nMsg").textContent = num(s.messageCount);
    $("nCmd").textContent = num(s.commandCount);
    $("nUser").textContent = num(s.userCount);

    $("kHost").textContent = sys.hostname || "-";
    $("kCpu").textContent = sys.model || "-";
    $("kLoad").textContent = [sys.load1, sys.load5, sys.load15].join(" / ");
    $("kRss").textContent = (s.procRssMb || 0) + " MB";
    $("kNode").textContent = s.nodeVersion || "-";
    $("restartNote").textContent = s.supervised
      ? "Bot dimatikan lalu dinyalakan lagi otomatis oleh start.sh. Halaman ini tersambung kembali sendiri."
      : "Bot menyalakan salinan dirinya lalu keluar. Kalau dijalankan lewat panel, aktifkan auto-restart panel.";

    // perintah terpopuler (dari riwayat yang tersimpan)
    const count = {};
    for (const c of s.cmdHistory || []) count[c.cmd] = (count[c.cmd] || 0) + 1;
    const top = Object.entries(count).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const rank = $("rank"); rank.textContent = "";
    if (!top.length) empty(rank, "Belum ada perintah.");
    for (const [cmd, n] of top) {
      const r = document.createElement("div"); r.className = "row";
      const l = document.createElement("div"); const a = document.createElement("span"); a.textContent = cmd; const b = document.createElement("span"); b.textContent = n + "x"; l.append(a, b);
      const m = document.createElement("div"); m.className = "meter"; const i = document.createElement("i"); i.style.width = Math.round((n / top[0][1]) * 100) + "%"; m.append(i);
      r.append(l, m); rank.append(r);
    }

    const cl = $("cmdList"); cl.textContent = "";
    if (!(s.cmdHistory || []).length) empty(cl, "Belum ada perintah.");
    for (const c of s.cmdHistory || []) row(cl, "", c.cmd, "dari +" + c.from, day(c.at) + " " + clock(c.at));
    const el = $("errList"); el.textContent = "";
    if (!(s.errors || []).length) empty(el, "Belum ada error. Aman.");
    for (const e of s.errors || []) row(el, "err", e.where || "error", e.msg, day(e.at) + " " + clock(e.at));

    const keys = $("keys"); keys.textContent = "";
    for (const [k, label] of [["groq", "Groq"], ["gemini", "Gemini"], ["openrouter", "OpenRouter"]]) {
      const p = document.createElement("span"); p.className = "pill " + (s.keys?.[k] ? "ok" : "bad");
      const d = document.createElement("i"); d.className = "dot"; const t = document.createElement("span"); t.textContent = label + (s.keys?.[k] ? " terisi" : " kosong");
      p.append(d, t); keys.append(p);
    }
  }

  async function api(path, body) {
    const r = await fetch(path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error((await r.text().catch(() => "")) || "HTTP " + r.status);
    return r.json();
  }
  async function refresh() {
    try { render(await api("/api/status")); } catch { if (!restarting) { $("waPill").className = "pill bad"; $("waTxt").textContent = "Dashboard terputus"; } }
  }
  function start() { clearInterval(polling); refresh(); polling = setInterval(refresh, 4000); }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

  // tab
  const tabs = document.querySelectorAll(".dock button");
  function go(name) {
    if (!document.getElementById("tab-" + name)) name = "ringkasan";
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.id === "tab-" + name));
    tabs.forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
    try { history.replaceState(null, "", "#" + name); } catch {}
  }
  tabs.forEach((b) => b.addEventListener("click", () => go(b.dataset.tab)));
  go(location.hash.slice(1) || "ringkasan");

  // toast + lembar konfirmasi
  let tt;
  function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(tt); tt = setTimeout(() => t.classList.remove("on"), 2800); }
  function sheet(title, text, okLabel, danger, onOk) {
    const sh = $("sheet"); sh.textContent = "";
    const h = document.createElement("h3"); h.textContent = title;
    const p = document.createElement("p"); p.textContent = text;
    const a = document.createElement("div"); a.className = "actions";
    const no = document.createElement("button"); no.className = "btn"; no.textContent = "Batal";
    const ok = document.createElement("button"); ok.className = "btn " + (danger ? "danger" : "primary"); ok.textContent = okLabel;
    const close = () => $("scrim").classList.remove("on");
    no.onclick = close; ok.onclick = () => { close(); onOk(); };
    a.append(no, ok); sh.append(h, p, a);
    $("scrim").classList.add("on"); no.focus();
  }
  $("scrim").addEventListener("click", (e) => { if (e.target.id === "scrim" && !restarting) $("scrim").classList.remove("on"); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !restarting) $("scrim").classList.remove("on"); });

  // restart: kirim perintah, lalu tunggu bot hidup lagi
  function restartScreen() {
    const sh = $("sheet"); sh.textContent = "";
    const sp = document.createElement("div"); sp.className = "spin";
    const h = document.createElement("h3"); h.textContent = "Bot sedang restart";
    const p = document.createElement("p"); p.id = "rsText"; p.textContent = "Tunggu sebentar, halaman akan menyambung sendiri.";
    p.style.marginBottom = "0";
    sh.append(sp, h, p); $("scrim").classList.add("on");
  }
  $("btnRestart").onclick = () => sheet("Restart bot?", "Bot akan berhenti sebentar lalu menyala lagi sendiri. Perintah yang sedang diproses bisa terputus.", "Restart", true, async () => {
    try { await api("/api/restart", {}); } catch (e) { return toast("Gagal restart: " + e.message); }
    restarting = true; restartScreen();
    const t0 = Date.now(); let wentDown = false;
    const tick = setInterval(async () => {
      try {
        const s = await api("/api/status");
        if (wentDown || s.processUptime < 8) { clearInterval(tick); restarting = false; location.reload(); }
      } catch { wentDown = true; }
      if (Date.now() - t0 > 90000) {
        clearInterval(tick);
        $("rsText").textContent = "Belum menyala lagi setelah 90 detik. Kalau bot dijalankan manual (tanpa start.sh), nyalakan lagi lewat Termux.";
      }
    }, 1500);
  });
  $("btnReset").onclick = () => sheet("Reset statistik?", "Jumlah pesan, perintah, pengguna, riwayat, dan log error akan dikosongkan.", "Reset", true, async () => {
    try { await api("/api/reset-stats", {}); toast("Statistik direset"); refresh(); } catch (e) { toast("Gagal: " + e.message); }
  });
  $("btnKey").onclick = async () => {
    const key = $("keyVal").value.trim();
    if (!key) return toast("Isi API key dulu");
    try { await api("/api/set-key", { which: $("keyWhich").value, key }); $("keyVal").value = ""; toast("API key disimpan"); refresh(); } catch (e) { toast("Gagal: " + e.message); }
  };

  start();
})();
</script>
</body>
</html>`;

// ---------- server ----------
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 20000) return req.destroy(); // body kecil saja
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if ((req.headers["content-type"] || "").includes("json")) {
        try { return resolve(JSON.parse(raw || "{}")); } catch { return resolve({}); }
      }
      const out = {};
      for (const part of raw.split("&")) {
        const [k, v] = part.split("=");
        try { if (k) out[decodeURIComponent(k)] = decodeURIComponent((v || "").replace(/\+/g, " ")); } catch {}
      }
      resolve(out);
    });
    req.on("error", () => resolve({}));
  });
}

const send = (res, code, body, type = "application/json") => {
  res.writeHead(code, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

// tolak permintaan POST dari situs lain (CSRF): Origin, kalau ada, harus sama dengan Host dashboard
const sameOrigin = (req) => {
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
};

// Token dashboard (opsional, .env -> DASHBOARD_TOKEN). Kalau diisi, buka sekali: http://127.0.0.1:3080/?token=ISI_TOKEN
// lalu browser menyimpannya di cookie. Tanpa token, aplikasi lain di HP yang mengenal port ini bisa mengontrol bot.
const TOKEN = String(process.env.DASHBOARD_TOKEN || "").trim();
const cookieOf = (req, name) => {
  const m = String(req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : "";
};
const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
// Host harus localhost/IP lokal (melawan DNS rebinding dari situs web)
const hostOk = (req) => {
  const h = String(req.headers.host || "").replace(/:\d+$/, "").toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]" || (HOST !== "127.0.0.1" && HOST !== "localhost");
};

async function handle(req, res) {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const p = url.pathname;
  if (!hostOk(req)) return send(res, 403, "Forbidden", "text/plain");

  if (TOKEN) {
    const qt = url.searchParams.get("token");
    if (qt && safeEq(qt, TOKEN)) {
      res.writeHead(302, { "Set-Cookie": `yann_dash=${encodeURIComponent(TOKEN)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`, Location: "/" });
      return res.end();
    }
    if (!safeEq(cookieOf(req, "yann_dash"), TOKEN)) {
      return send(res, 401, "<meta name=viewport content='width=device-width,initial-scale=1'><body style='font-family:sans-serif;padding:2em'><h3>Dashboard terkunci</h3><p>Buka sekali dengan <code>/?token=TOKEN_KAMU</code> (nilai DASHBOARD_TOKEN di file .env).</p>", "text/html");
    }
  }

  if (req.method === "GET" && (p === "/" || p === "/index.html")) return send(res, 200, PAGE, "text/html");
  if (req.method === "GET" && p === "/api/status") return send(res, 200, snapshot());

  if (req.method === "POST") {
    if (!sameOrigin(req)) return send(res, 403, { ok: false, error: "origin ditolak" });

    if (p === "/api/restart" || p === "/restart") {
      doRestart();
      if (p === "/restart") {
        res.writeHead(302, { Location: "/#kontrol" });
        return res.end();
      }
      return send(res, 200, { ok: true });
    }
    if (p === "/api/reset-stats" || p === "/reset-stats") {
      stats.resetCounters();
      if (p === "/reset-stats") { res.writeHead(302, { Location: "/" }); return res.end(); }
      return send(res, 200, { ok: true });
    }
    if (p === "/api/set-key" || p === "/set-key") {
      const body = await readBody(req);
      const which = body.which;
      const key = String(body.key || "").trim();
      if (!key || !["groq", "gemini", "openrouter"].includes(which)) return send(res, 400, { ok: false, error: "data tidak valid" });
      settings.set(`apiKey.${which}`, key);
      // langsung dipakai tanpa restart
      if (which === "groq" && config.groq) config.groq.apiKey = key;
      if (which === "gemini" && config.vision?.gemini) config.vision.gemini.apiKey = key;
      if (which === "openrouter" && config.vision?.openrouter) config.vision.openrouter.apiKey = key;
      if (p === "/set-key") { res.writeHead(302, { Location: "/#kontrol" }); return res.end(); }
      return send(res, 200, { ok: true });
    }
  }

  send(res, 404, "Not found", "text/plain");
}

export function start(opts = {}) {
  if (typeof opts.onRestart === "function") onRestart = opts.onRestart;
  if (server) return;
  server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error("[dashboard]", e.message);
      if (!res.headersSent) send(res, 500, { ok: false, error: "error" });
    });
  });
  let tries = 0;
  server.on("error", (e) => {
    // port masih dipegang proses lama (umum setelah restart) -> coba lagi beberapa kali
    if (e.code === "EADDRINUSE" && tries++ < 8) return setTimeout(() => server?.listen(PORT, HOST), 1000);
    console.error("[dashboard] gagal start:", e.message);
  });
  server.listen(PORT, HOST, () => console.log(`[dashboard] http://${HOST}:${PORT}`));
}

export function stop() {
  if (server) {
    try { server.closeAllConnections?.(); } catch {}
    server.close();
    server = null;
  }
}

export const isRestartRequested = () => restartRequested;
