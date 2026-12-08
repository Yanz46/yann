import fs from "fs";
import path from "path";

// Pengaturan on/off yang disimpan permanen di data/settings.json
const DATA_DIR = process.env.YANN_DATA_DIR || "data";
const FILE = path.join(DATA_DIR, "settings.json");

let data = {};
try {
  const j = JSON.parse(fs.readFileSync(FILE, "utf8"));
  if (j && typeof j === "object") data = j;
} catch {}

export const get = (key, fallback) => (key in data ? data[key] : fallback);

export function set(key, value) {
  if (value === null || value === undefined) delete data[key];
  else data[key] = value;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
}
