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
import * as chatcontrol from "./chatcontrol.js";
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
<meta name="theme-color" content="#fbfdfb"/>
<title>Dashboard</title>
<style>
  :root{
    --bg:#e6ede8; --panel:#fbfdfb; --soft:#f0f6f2; --bar:#dbe6df; --line:#b7c7bd; --line2:#8fa89a;
    --text:#10281a; --muted:#4b6555; --faint:#7b9185;
    --g:#0b7a3a; --g2:#dff1e5; --ok:#0b8a3e; --bad:#c62828; --warn:#b45309; --cy:#0369a1;
    --top:56px;
    --font:ui-monospace,SFMono-Regular,"JetBrains Mono","Fira Code",Menlo,Consolas,"Liberation Mono",monospace;
  }
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
  html{background:var(--bg)}
  body{margin:0;min-height:100vh;font:13.5px/1.55 var(--font);color:var(--text);background:var(--bg)}
  a{color:var(--cy)}

  /* kerangka: topbar + sidebar + konten */
  .shell{display:grid;grid-template-columns:224px minmax(0,1fr);grid-template-rows:var(--top) 1fr;min-height:100vh}
  .top{grid-column:1/-1;display:flex;align-items:center;gap:16px;height:var(--top);padding:0 18px;background:var(--panel);border-bottom:1px solid var(--line);position:sticky;top:0;z-index:6}
  .brand{display:flex;align-items:center;gap:10px;min-width:0}
  .logo{width:30px;height:30px;flex:none;display:grid;place-items:center;font-weight:700;color:#fff;background:var(--g);border-radius:6px}
  .brand b{display:block;font-size:.95rem;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .brand small{display:block;color:var(--muted);font-size:.72rem;line-height:1.2}
  .crumb{flex:1;min-width:0;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-left:16px;border-left:1px solid var(--line)}
  .crumb b{color:var(--g)}
  .pill{display:inline-flex;align-items:center;gap:8px;padding:5px 11px;border-radius:99px;font-size:.78rem;white-space:nowrap;background:#fff;border:1px solid var(--line2);color:var(--text)}
  .dot{width:8px;height:8px;border-radius:50%;background:var(--faint)}
  .pill.ok{border-color:var(--ok);color:var(--ok)}.pill.ok .dot{background:var(--ok)}
  .pill.bad{border-color:var(--bad);color:var(--bad)}.pill.bad .dot{background:var(--bad)}
  .pill.warn{border-color:var(--warn);color:var(--warn)}.pill.warn .dot{background:var(--warn)}

  .dock{display:flex;flex-direction:column;gap:4px;padding:14px 10px;background:var(--panel);border-right:1px solid var(--line);position:sticky;top:var(--top);height:calc(100vh - var(--top));align-self:start}
  .dock::before{content:"# menu";color:var(--faint);font-size:.74rem;padding:0 10px 6px}
  .dock button{appearance:none;border:0;font:inherit;font-weight:600;color:var(--muted);background:transparent;padding:10px 12px;border-radius:6px;cursor:pointer;display:flex;align-items:center;gap:10px;text-align:left}
  .dock button svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round;flex:none}
  .dock button:hover{background:var(--soft);color:var(--text)}
  .dock button.on{background:var(--g);color:#fff}

  .main{padding:22px 26px 48px;min-width:0;max-width:1180px}
  .ph{margin:0 0 16px}
  .ph h1{margin:0;font-size:1.25rem;font-weight:700}
  .ph h1::before{content:"$ ";color:var(--g)}
  .ph p{margin:2px 0 0;color:var(--muted);font-size:.82rem}
  .tab{display:none}.tab.on{display:block}

  /* jendela terminal */
  .win{background:var(--panel);border:1px solid var(--line);border-radius:8px;overflow:hidden}
  .card,.hero{padding:0 16px 16px}
  .card h3,.tb{display:flex;align-items:center;margin:0 -16px 14px;padding:9px 14px;background:var(--bar);border-bottom:1px solid var(--line);font-size:.78rem;font-weight:700;color:var(--muted)}
  .card h3::before,.tb::before{content:"";width:10px;height:10px;border-radius:50%;background:#ff5f57;box-shadow:16px 0 #febc2e,32px 0 #28c840;margin-right:48px;flex:none}

  .sum{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
  .sum>.hero,.sum>.tiles{grid-column:1/-1}
  .hero-body{display:flex;gap:22px;align-items:center;flex-wrap:wrap}
  .hero-txt{flex:1 1 240px;min-width:0}
  .hero h2{margin:0 0 4px;font-size:1.2rem;font-weight:700;color:var(--g)}
  .hero p{margin:0;color:var(--muted);font-size:.82rem}
  .gauges{display:grid;grid-template-columns:repeat(2,minmax(130px,170px));gap:12px}
  .gauge{text-align:center;padding:10px 8px;border-radius:6px;background:var(--soft);border:1px solid var(--line)}
  .gauge svg{width:min(112px,100%);height:auto;display:block;margin:0 auto}
  .gauge .trk{fill:none;stroke:#cdddd3;stroke-width:9}
  .gauge .bar{fill:none;stroke-width:9;stroke-linecap:butt;transform:rotate(-90deg);transform-origin:50% 50%;transition:stroke-dashoffset .5s linear}
  .gauge .num{font-size:24px;font-weight:700;fill:var(--text);font-family:var(--font)}
  .gauge .name{font-weight:700;margin-top:2px}
  .gauge .sub{color:var(--muted);font-size:.74rem}

  .tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
  .tile{padding:14px 16px;border-left:4px solid var(--g)}
  .tile .v{font-size:1.6rem;font-weight:700;line-height:1.2;font-variant-numeric:tabular-nums}
  .tile .l{color:var(--muted);font-size:.78rem}

  .kv{display:grid;grid-template-columns:auto 1fr;gap:8px 16px;font-size:.84rem}
  .kv dt{color:var(--muted)}.kv dd{margin:0;text-align:right;overflow-wrap:anywhere}
  .rank{display:grid;gap:10px}
  .rank .row{display:grid;gap:4px;font-size:.84rem}
  .rank .row div{display:flex;justify-content:space-between;gap:10px}
  .rank .meter{height:8px;border-radius:2px;background:#d3e1d9;overflow:hidden}
  .rank .meter i{display:block;height:100%;background:var(--g);transition:width .4s}
  .empty{color:var(--faint);font-size:.84rem;padding:4px 0}

  .two-col{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}
  .list{display:grid;gap:6px;max-height:64vh;overflow:auto;scrollbar-width:thin;scrollbar-color:var(--line2) transparent}
  .item{padding:8px 11px;border-radius:4px;background:var(--soft);border:1px solid var(--line);border-left:3px solid var(--g);font-size:.82rem;display:grid;gap:2px}
  .item.err{border-left-color:var(--bad)}
  .item .when{color:var(--faint);font-size:.74rem}
  .item code{font:700 .84rem var(--font);color:var(--g)}
  .item code::before{content:"$ ";color:var(--faint);font-weight:400}
  .item.err code{color:var(--bad)}.item.err code::before{content:"! "}
  .item .msg{color:var(--muted);overflow-wrap:anywhere}
  .two{display:flex;justify-content:space-between;gap:10px;align-items:baseline}

  .btn{appearance:none;font:inherit;font-weight:700;font-size:.85rem;color:var(--g);cursor:pointer;padding:9px 16px;border-radius:6px;background:#fff;border:1px solid var(--g)}
  .btn:hover{background:var(--g2)}.btn:active{background:#c9e8d3}
  .btn.danger{color:var(--bad);border-color:var(--bad)}.btn.danger:hover{background:#fde8e8}
  .btn.primary{color:#fff;background:var(--g)}.btn.primary:hover{background:#0a6a33}
  .btn:disabled{opacity:.5;cursor:default}
  .btn:focus-visible,.dock button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--cy);outline-offset:2px}
  .actions{display:flex;gap:10px;flex-wrap:wrap}
  .note{color:var(--muted);font-size:.78rem;margin:12px 0 0}
  .field{display:flex;gap:8px;flex-wrap:wrap}
  input,select{font:inherit;font-size:.86rem;color:var(--text);background:#fff;border:1px solid var(--line2);border-radius:6px;padding:9px 12px;min-width:0}
  input{flex:1 1 180px}
  .keys{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}

  .chatframe{width:100%;height:calc(100vh - 250px);min-height:460px;border:1px solid var(--line);border-radius:6px;background:var(--bg)}

  .scrim{position:fixed;inset:0;z-index:20;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(16,40,26,.5)}
  .scrim.on{display:flex}
  .sheet{width:min(440px,100%);padding:0 20px 20px;border-color:var(--g)}
  .sheet h3{margin:0 0 6px;font-size:1.05rem;color:var(--g)}.sheet p{margin:0 0 16px;color:var(--muted);font-size:.84rem}
  .sheet .actions{justify-content:flex-end}
  .sheet>:first-child{margin-top:20px}
  .spin{width:30px;height:30px;border-radius:50%;border:3px solid var(--line);border-top-color:var(--g);animation:sp 1s linear infinite;margin:0 0 12px}
  @keyframes sp{to{transform:rotate(360deg)}}
  .toast{position:fixed;left:50%;top:calc(12px + env(safe-area-inset-top));transform:translate(-50%,-90px);z-index:30;padding:9px 16px;font-size:.84rem;font-weight:700;color:var(--g);border:1px solid var(--g);border-radius:6px;background:var(--panel);transition:transform .2s;box-shadow:0 4px 14px rgba(16,40,26,.18)}
  .toast.on{transform:translate(-50%,0)}

  @media(max-width:900px){
    .shell{grid-template-columns:minmax(0,1fr)}
    .dock{position:fixed;left:0;right:0;bottom:0;top:auto;height:auto;flex-direction:row;gap:2px;padding:6px 6px calc(6px + env(safe-area-inset-bottom));border-right:0;border-top:1px solid var(--line);z-index:8}
    .dock::before{display:none}
    .dock button{flex:1;justify-content:center;padding:10px 8px}
    .main{padding:16px 14px calc(88px + env(safe-area-inset-bottom))}
    .crumb{display:none}
    .top{justify-content:space-between;padding:0 14px}
    .chatframe{height:calc(100vh - 270px)}
  }
  @media(max-width:760px){.sum,.two-col{grid-template-columns:minmax(0,1fr)}}
  @media(max-width:440px){.dock button span{display:none}.dock button.on span{display:inline}.tiles{gap:10px}.tile{padding:12px}}
  @media(max-width:360px){.tiles{grid-template-columns:1fr 1fr}}
  @media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style>
</head>
<body>
<div class="shell">
  <header class="top">
    <div class="brand"><div class="logo" id="logo">Y</div><div style="min-width:0"><b id="botName">yann</b><small id="sinceTxt">memuat...</small></div></div>
    <div class="crumb">~/yann/<b id="crumbTab">ringkasan</b></div>
    <span class="pill" id="waPill"><i class="dot"></i><span id="waTxt">WA</span></span>
  </header>

  <nav class="dock" aria-label="Menu">
    <button class="on" data-tab="ringkasan"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="7.5" height="9" rx="2"/><rect x="13.5" y="3" width="7.5" height="5" rx="2"/><rect x="13.5" y="11" width="7.5" height="10" rx="2"/><rect x="3" y="15" width="7.5" height="6" rx="2"/></svg><span>Ringkasan</span></button>
    <button data-tab="aktivitas"><svg viewBox="0 0 24 24"><path d="M3 12h4l3 8 4-16 3 8h4"/></svg><span>Aktivitas</span></button>
    <button data-tab="chat"><svg viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"/></svg><span>Chat</span></button>
    <button data-tab="kontrol"><svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg><span>Kontrol</span></button>
  </nav>

  <main class="main">
    <section class="tab on" id="tab-ringkasan">
      <div class="ph"><h1>ringkasan</h1><p>Kondisi bot dan perangkat secara langsung.</p></div>
      <div class="sum">
        <div class="hero win">
          <div class="tb">status.sh</div>
          <div class="hero-body">
            <div class="hero-txt">
              <h2 id="heroTitle">Memuat...</h2>
              <p id="heroSub">&nbsp;</p>
            </div>
            <div class="gauges">
              <div class="gauge">
                <svg viewBox="0 0 120 120" role="img" aria-label="Pemakaian CPU"><circle class="trk" cx="60" cy="60" r="50"/><circle class="bar" id="cpuBar" cx="60" cy="60" r="50" stroke="url(#gA)" stroke-dasharray="314.16" stroke-dashoffset="314.16"/><text class="num" id="cpuNum" x="60" y="68" text-anchor="middle">0%</text>
                  <defs><linearGradient id="gA" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0b7a3a"/><stop offset="1" stop-color="#0b7a3a"/></linearGradient><linearGradient id="gB" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0369a1"/><stop offset="1" stop-color="#0369a1"/></linearGradient></defs></svg>
                <div class="name">CPU</div><div class="sub" id="cpuSub">-</div>
              </div>
              <div class="gauge">
                <svg viewBox="0 0 120 120" role="img" aria-label="Pemakaian RAM"><circle class="trk" cx="60" cy="60" r="50"/><circle class="bar" id="ramBar" cx="60" cy="60" r="50" stroke="url(#gB)" stroke-dasharray="314.16" stroke-dashoffset="314.16"/><text class="num" id="ramNum" x="60" y="68" text-anchor="middle">0%</text></svg>
                <div class="name">RAM</div><div class="sub" id="ramSub">-</div>
              </div>
            </div>
          </div>
        </div>

        <div class="tiles">
          <div class="tile win"><div class="v" id="nMsg">0</div><div class="l">Pesan masuk</div></div>
          <div class="tile win"><div class="v" id="nCmd">0</div><div class="l">Perintah</div></div>
          <div class="tile win"><div class="v" id="nUser">0</div><div class="l">Pengguna</div></div>
        </div>

        <div class="card win"><h3>top-commands</h3><div class="rank" id="rank"><div class="empty">Belum ada perintah.</div></div></div>
        <div class="card win"><h3>device.info</h3>
          <dl class="kv">
            <dt>Host</dt><dd id="kHost">-</dd>
            <dt>Prosesor</dt><dd id="kCpu">-</dd>
            <dt>Beban (1/5/15 mnt)</dt><dd id="kLoad">-</dd>
            <dt>Memori bot</dt><dd id="kRss">-</dd>
            <dt>Node</dt><dd id="kNode">-</dd>
          </dl>
        </div>
      </div>
    </section>

    <section class="tab" id="tab-aktivitas">
      <div class="ph"><h1>aktivitas</h1><p>Riwayat perintah dan log error terbaru.</p></div>
      <div class="two-col">
        <div class="card win"><h3>history.log</h3><div class="list" id="cmdList"></div></div>
        <div class="card win"><h3>error.log</h3><div class="list" id="errList"></div></div>
      </div>
    </section>

    <section class="tab" id="tab-kontrol">
      <div class="ph"><h1>kontrol</h1><p>Restart bot, reset statistik, dan pengaturan API key.</p></div>
      <div class="two-col">
        <div class="card win">
          <h3>bot.ctl</h3>
          <div class="actions">
            <button class="btn danger" id="btnRestart">Restart bot</button>
            <button class="btn" id="btnReset">Reset statistik</button>
          </div>
          <p class="note" id="restartNote">Bot dimatikan lalu dinyalakan lagi otomatis. Halaman ini tersambung kembali sendiri.</p>
        </div>
        <div class="card win">
          <h3>api-keys.env</h3>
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

    <section class="tab" id="tab-chat">
      <div class="ph"><h1>chat</h1><p>Kirim pesan, file, stiker, dan hasil fitur bot ke nomor atau grup tujuan.</p></div>
      <div class="card win chatcard">
        <h3>kontrol-chat</h3>
        <p class="note" style="margin:0 0 10px"><a href="/chat/" target="_blank" rel="noopener">Buka layar penuh</a></p>
        <iframe id="chatFrame" class="chatframe" title="Kontrol Chat" data-src="/chat/"></iframe>
      </div>
    </section>
  </main>
</div>

<div class="scrim" id="scrim"><div class="sheet win" id="sheet"></div></div>
<div class="toast" id="toast" role="status"></div>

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
  const heat = (p) => (p >= 90 ? "#c62828" : p >= 75 ? "#b45309" : null);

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
  function start() { clearInterval(polling); refresh(); polling = setInterval(() => { if (!document.hidden) refresh(); }, 4000); }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

  // tab
  const tabs = document.querySelectorAll(".dock button");
  function go(name) {
    if (!document.getElementById("tab-" + name)) name = "ringkasan";
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.id === "tab-" + name));
    tabs.forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
    try { history.replaceState(null, "", "#" + name); } catch {}
    if (name === "chat") { const f = document.getElementById("chatFrame"); if (f && !f.src) f.src = f.dataset.src; } // dimuat saat tab dibuka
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

  // breadcrumb di topbar (tampilan saja)
  const crumbTab = $("crumbTab");
  const setCrumb = (n) => { if (crumbTab) crumbTab.textContent = document.getElementById("tab-" + n) ? n : "ringkasan"; };
  tabs.forEach((b) => b.addEventListener("click", () => setCrumb(b.dataset.tab)));
  setCrumb(location.hash.slice(1) || "ringkasan");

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

  // Kontrol Chat disematkan di sini (satu situs): /chat/ . Kalau dashboard pakai token, login dashboard sudah cukup;
  // kalau tidak, Kontrol Chat tetap meminta tokennya sendiri (jangan sampai terbuka tanpa kunci).
  if (p === "/chat") { res.writeHead(302, { Location: "/chat/" + (url.search || "") }); return res.end(); }
  if (p.startsWith("/chat/")) return chatcontrol.handleExternal(req, res, p.slice(5), { base: "/chat", trusted: !!TOKEN });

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
