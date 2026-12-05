// Dijalankan setiap "yarn start" / "npm start", sebelum bot dinyalakan.
// Mengecek versi terbaru @whiskeysockets/baileys di npm dan meng-upgrade
// kalau ada versi baru. Kalau gagal (tidak ada internet, dll), dilewati
// saja supaya bot tetap bisa jalan.
import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const PKG = "@whiskeysockets/baileys";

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
    timeout: 15000,
  }).trim();
  return out;
}

try {
  console.log("Mengecek update Baileys...");
  const installed = getInstalledVersion();
  const latest = getLatestVersion();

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
  console.log("Lewati pengecekan update Baileys (tidak ada internet / gagal):", e.message);
}
