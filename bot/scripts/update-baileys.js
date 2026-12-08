// Dijalankan setiap "yarn start" / "npm start", sebelum bot dinyalakan.
// Mengecek versi terbaru @whiskeysockets/baileys di npm dan meng-upgrade
// kalau ada versi baru. Kalau gagal (tidak ada internet, dll), dilewati
// saja supaya bot tetap bisa jalan.
//
// Supaya bot cepat nyala: pengecekan lewat internet hanya dilakukan paling sering tiap 12 jam
// (1 jam kalau sebelumnya gagal). Paksa cek sekarang: bash start.sh --update
import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const PKG = "@whiskeysockets/baileys";
const FORCE = process.argv.includes("--update");
const OK_EVERY_MS = 12 * 3600 * 1000;
const FAIL_EVERY_MS = 3600 * 1000;
const stampFile = path.join(process.env.YANN_DATA_DIR || ".", ".baileys-check.json");
const readStamp = () => { try { return JSON.parse(fs.readFileSync(stampFile, "utf8")); } catch { return null; } };
const writeStamp = (ok) => { try { fs.mkdirSync(path.dirname(stampFile), { recursive: true }); fs.writeFileSync(stampFile, JSON.stringify({ at: Date.now(), ok })); } catch {} };

function getInstalledVersion() {
  try {
    const p = path.join("node_modules", PKG, "package.json");
    return JSON.parse(fs.readFileSync(p, "utf8")).version;
  } catch {
    return null;
  }
}

function getLatestVersion() {
  // --silent: jangan tampilkan progress bar npm
  const out = execSync(`npm view ${PKG} version --silent`, {
    encoding: "utf8",
    timeout: 6000,
  }).trim();
  return out;
}

const stamp = readStamp();
if (!FORCE && getInstalledVersion() && stamp && Date.now() - stamp.at < (stamp.ok ? OK_EVERY_MS : FAIL_EVERY_MS)) {
  console.log(`Baileys ${getInstalledVersion()} (cek update dilewati, terakhir ${Math.round((Date.now() - stamp.at) / 60000)} menit lalu)`);
  process.exit(0);
}

try {
  console.log("Mengecek update Baileys...");
  const installed = getInstalledVersion();
  const latest = getLatestVersion();
  writeStamp(true);

  if (!installed) {
    console.log("Baileys belum terpasang, akan diinstall saat yarn install.");
  } else if (installed === latest) {
    console.log(`Baileys sudah versi terbaru (${installed}).`);
  } else {
    console.log(`Update Baileys: ${installed} -> ${latest}`);
    const manager = fs.existsSync("yarn.lock") ? "yarn add" : "npm install";
    execSync(`${manager} ${PKG}@${latest}`, { stdio: "inherit" });
    console.log("Baileys berhasil diupdate.");
  }
} catch (e) {
  writeStamp(false);
  console.log("Lewati pengecekan update Baileys (tidak ada internet / gagal):", e.message);
}
