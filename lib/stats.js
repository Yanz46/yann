// Statistik bot: pesan masuk, user, riwayat command, error, uptime.
// Disimpan ringan di memory + file data/stats.json (periodik).
import fs from "fs";
import path from "path";
import os from "os";
import * as settings from "./settings.js";

const DATA_DIR = process.env.YANN_DATA_DIR || "data";
const FILE = path.join(DATA_DIR, "stats.json");
const MAX_HISTORY = 200;
const MAX_ERRORS = 100;

const startedAt = Date.now();
let waStatus = "unknown"; // open | close | connecting
let messageCount = 0;
let commandCount = 0;
const users = new Set(); // nomor yang pernah chat
const cmdHistory = []; // { at, from, cmd, jid }
const errors = []; // { at, msg, where }

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, "utf8"));
    if (j.messageCount) messageCount = Number(j.messageCount) || 0;
    if (j.commandCount) commandCount = Number(j.commandCount) || 0;
    if (Array.isArray(j.users)) j.users.forEach((u) => users.add(String(u)));
    if (Array.isArray(j.cmdHistory)) cmdHistory.push(...j.cmdHistory.slice(-MAX_HISTORY));
    if (Array.isArray(j.errors)) errors.push(...j.errors.slice(-MAX_ERRORS));
  } catch {}
}
load();

function save() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(
      FILE,
      JSON.stringify(
        {
          messageCount,
          commandCount,
          users: [...users].slice(-5000),
          cmdHistory: cmdHistory.slice(-MAX_HISTORY),
          errors: errors.slice(-MAX_ERRORS),
          savedAt: Date.now(),
        },
        null,
        2
      )
    );
  } catch (e) {
    console.error("[stats] save gagal:", e.message);
  }
}
setInterval(save, 60_000);
export const flush = save; // dipanggil sebelum restart supaya statistik tidak hilang

export function setWaStatus(s) {
  waStatus = s || "unknown";
}

export function onMessage(from, jid) {
  messageCount++;
  if (from) users.add(String(from).replace(/@.*/, ""));
}

export function onCommand(from, cmd, jid) {
  commandCount++;
  cmdHistory.push({
    at: Date.now(),
    from: String(from || "").replace(/@.*/, "").slice(0, 20),
    cmd: String(cmd || "").slice(0, 40),
    jid: String(jid || "").slice(0, 40),
  });
  if (cmdHistory.length > MAX_HISTORY) cmdHistory.shift();
}

export function onError(msg, where = "") {
  errors.push({
    at: Date.now(),
    msg: String(msg || "").slice(0, 300),
    where: String(where || "").slice(0, 80),
  });
  if (errors.length > MAX_ERRORS) errors.shift();
}

export function getCpuMem() {
  const cpus = os.cpus() || [];
  const load = os.loadavg?.() || [0, 0, 0];
  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;
  return {
    cpuCount: cpus.length,
    model: cpus[0]?.model?.slice(0, 60) || "-",
    load1: load[0]?.toFixed(2),
    load5: load[1]?.toFixed(2),
    load15: load[2]?.toFixed(2),
    memTotalMb: Math.round(total / 1024 / 1024),
    memUsedMb: Math.round(used / 1024 / 1024),
    memFreeMb: Math.round(free / 1024 / 1024),
    memPercent: total ? Math.round((used / total) * 100) : 0,
    platform: os.platform(),
    arch: os.arch(),
    hostname: os.hostname(),
  };
}

export function getSnapshot() {
  const uptimeSec = Math.floor((Date.now() - startedAt) / 1000);
  const processUptime = Math.floor(process.uptime());
  return {
    startedAt,
    uptimeSec,
    processUptime,
    waStatus,
    messageCount,
    commandCount,
    userCount: users.size,
    cmdHistory: [...cmdHistory].reverse().slice(0, 50),
    errors: [...errors].reverse().slice(0, 30),
    system: getCpuMem(),
    botName: settings.get("botName") || "yann",
  };
}

export function resetCounters() {
  messageCount = 0;
  commandCount = 0;
  users.clear();
  cmdHistory.length = 0;
  errors.length = 0;
  save();
}
