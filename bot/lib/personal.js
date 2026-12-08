import fs from "fs";
import path from "path";

// Daftar disimpan sebagai JSON di folder data/ (samping bot), jadi tetap ada
// walau Termux di-reinstall.
const DATA_DIR = process.env.YANN_DATA_DIR || "data";

export const userPart = (jid) => String(jid || "").split("@")[0].split(":")[0];

// Nomor: 08xxx -> 628xxx, buang +, spasi, strip.
export function normalizeNumber(raw) {
  let d = String(raw).replace(/\D/g, "");
  if (!d) return null;
  if (d.startsWith("0")) d = "62" + d.slice(1);
  return d;
}

function makeList(file) {
  const FILE = path.join(DATA_DIR, file);
  let list = [];
  try {
    const j = JSON.parse(fs.readFileSync(FILE, "utf8"));
    if (Array.isArray(j)) list = j.map(String);
  } catch {}
  const save = () => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(list, null, 2));
  };
  return {
    getList: () => [...list],
    has: (id) => list.includes(id),
    add(ids) {
      const added = [];
      for (const id of ids) if (id && !list.includes(id)) { list.push(id); added.push(id); }
      if (added.length) save();
      return added;
    },
    remove(ids) {
      const removed = [];
      for (const id of ids) {
        const i = list.indexOf(id);
        if (i !== -1) { list.splice(i, 1); removed.push(id); }
      }
      if (removed.length) save();
      return removed;
    },
  };
}

const personal = makeList("personal.json");
export const getList = personal.getList;
export const has = personal.has;
export const add = personal.add;
export const remove = personal.remove;
export const admins = makeList("admins.json");
