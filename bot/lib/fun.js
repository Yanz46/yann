// Fitur grup keren: cekbucin, cekjodoh, cekganteng, cekgay, dll.
// Semua acak + teks santai (bukan prediksi sungguhan).

const pct = () => Math.floor(Math.random() * 101);

function bar(n) {
  const filled = Math.round(n / 10);
  return "█".repeat(filled) + "░".repeat(10 - filled);
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function targetName(args, msg) {
  const a = String(args || "").trim();
  if (a) return a.replace(/^@/, "").slice(0, 40);
  return msg?.pushName || "kamu";
}

const FUN_CMDS = [
  "cekbucin", "cekjodoh", "cekganteng", "cekcantik", "cekgay", "ceklesbi",
  "cekkhodam", "cekstres", "cekkaya", "cekmiskin", "cekpintar", "cekbodoh",
  "ceksange", "cekjomblo", "rate", "apakah", "kapankah", "bisakah",
  "jodoh", "jadian", "truth", "dare", "quotes", "pantun",
];

export const isFunCmd = (cmd) => FUN_CMDS.includes(cmd);

export async function handle(c) {
  const { cmd, args, reply, msg } = c;
  const name = targetName(args, msg);

  if (cmd === "cekbucin") {
    const n = pct();
    const note = n >= 80 ? "parah banget, udah level fanatik 😭" : n >= 50 ? "masih normal-normal aja sih 🗿" : "dingin kayak es batu 🧊";
    return reply(`\`CEK BUCIN\`\n> ${name}\n\n${bar(n)} *${n}%*\n${note}`);
  }

  if (cmd === "cekjodoh" || cmd === "jodoh") {
    const n = pct();
    const status = n >= 85 ? "cocok banget, gas aja 💍" : n >= 60 ? "ada chemistry, coba deketin 🔥" : n >= 40 ? "masih abu-abu 🤔" : "mending temenan aja 🗿";
    return reply(`\`CEK JODOH\`\n> ${name}\n\n${bar(n)} *${n}%*\n${status}`);
  }

  if (cmd === "cekganteng") {
    const n = pct();
    const note = n >= 90 ? "gantengnya ngenes, hati-hati di jalan 😎" : n >= 70 ? "lumayan, bisa dijual 🗿" : n >= 40 ? "standar pasar malam" : "mirror-nya minta ampun 😭";
    return reply(`\`CEK GANTENG\`\n> ${name}\n\n${bar(n)} *${n}%*\n${note}`);
  }

  if (cmd === "cekcantik") {
    const n = pct();
    const note = n >= 90 ? "cantik natural, no debat ✨" : n >= 70 ? "cantik, bedak cuma pelengkap" : n >= 40 ? "masih oke, jangan insecure" : "filter IG lagi loading 🗿";
    return reply(`\`CEK CANTIK\`\n> ${name}\n\n${bar(n)} *${n}%*\n${note}`);
  }

  if (cmd === "cekgay") {
    const n = pct();
    const note = n >= 80 ? "radar mendeteksi sinyal kuat 🏳️‍🌈" : n >= 50 ? "abu-abu, jangan bully 🗿" : "hetero solid, tenang aja";
    return reply(`\`CEK GAY\`\n> ${name}\n\n${bar(n)} *${n}%*\n${note}`);
  }

  if (cmd === "ceklesbi") {
    const n = pct();
    const note = n >= 80 ? "sinyalnya kenceng 🌈" : n >= 50 ? "mungkin, siapa tau" : "enggak deteksi apa-apa";
    return reply(`\`CEK LESBI\`\n> ${name}\n\n${bar(n)} *${n}%*\n${note}`);
  }

  if (cmd === "cekkhodam") {
    const list = [
      "Tuyul Bertopi", "Genderuwo Pemalu", "Kucing Oren 3 Kaki", "Jin Botol Aqua",
      "Hantu Speaker Bluetooth", "Siluman WiFi", "Pocong Nge-gym", "Kuntilanak Shopee",
      "Wewe Gombel VIP", "Setan Slot Gacor", "Malaikat Deadline", "Hantu Kosongin Dompet",
    ];
    return reply(`\`CEK KHODAM\`\n> ${name}\n\nKhodam: *${pick(list)}*\nJangan lupa kasih sesajen (indomie).`);
  }

  if (cmd === "cekstres") {
    const n = pct();
    return reply(`\`CEK STRES\`\n> ${name}\n\n${bar(n)} *${n}%*\n${n >= 70 ? "istirahat dulu, jangan dipaksa 😔" : "masih kuat, gas terus 💪"}`);
  }

  if (cmd === "cekkaya") {
    const n = pct();
    return reply(`\`CEK KAYA\`\n> ${name}\n\n${bar(n)} *${n}%*\n${n >= 80 ? "sultan mode ON 💸" : n >= 40 ? "cukup buat jajan" : "dompet lagi diet 🗿"}`);
  }

  if (cmd === "cekmiskin") {
    const n = pct();
    return reply(`\`CEK MISKIN\`\n> ${name}\n\n${bar(n)} *${n}%*\n${n >= 70 ? "dompet tipis, semangat 🙏" : "masih aman"}`);
  }

  if (cmd === "cekpintar") {
    const n = pct();
    return reply(`\`CEK PINTAR\`\n> ${name}\n\n${bar(n)} *${n}%*\n${n >= 80 ? "otak encer, jangan sombong 🧠" : "masih bisa nambah ilmu"}`);
  }

  if (cmd === "cekbodoh") {
    const n = pct();
    return reply(`\`CEK BODOH\`\n> ${name}\n\n${bar(n)} *${n}%*\n${n >= 70 ? "levelnya mengkhawatirkan 🗿" : "masih waras"}`);
  }

  if (cmd === "ceksange") {
    const n = pct();
    return reply(`\`CEK SANGE\`\n> ${name}\n\n${bar(n)} *${n}%*\n${n >= 80 ? "bahaya, minum air dulu 🚿" : "tenang, masih stabil"}`);
  }

  if (cmd === "cekjomblo") {
    const n = pct();
    return reply(`\`CEK JOMBLO\`\n> ${name}\n\n${bar(n)} *${n}%*\n${n >= 70 ? "status: single & ready to mingle 💔" : "ada yang deket kayaknya"}`);
  }

  if (cmd === "rate") {
    const n = pct();
    const target = args.trim() || name;
    return reply(`\`RATE\`\n> ${target}\n\n${bar(n)} *${n}/100*`);
  }

  if (cmd === "apakah") {
    if (!args.trim()) return reply("Contoh: .apakah aku ganteng?");
    const ans = pick(["Ya", "Enggak", "Mungkin", "Bisa jadi", "Mustahil", "Tanya lagi nanti", "Jelas dong", "Jangan harap"]);
    return reply(`\`APAKAH\`\n> ${args}\n\nJawaban: *${ans}*`);
  }

  if (cmd === "kapankah") {
    if (!args.trim()) return reply("Contoh: .kapankah aku kaya?");
    const ans = pick(["Besok", "Minggu depan", "Tahun depan", "Tidak pernah", "Kapan-kapan", "Saat kamu siap", "5 menit lagi", "Abis lebaran"]);
    return reply(`\`KAPANKAH\`\n> ${args}\n\nJawaban: *${ans}*`);
  }

  if (cmd === "bisakah") {
    if (!args.trim()) return reply("Contoh: .bisakah aku lulus?");
    const ans = pick(["Bisa banget", "Sulit", "Coba aja dulu", "Mustahil", "Bergantung usahamu", "Jangan terlalu berharap", "Gas aja"]);
    return reply(`\`BISAKEH\`\n> ${args}\n\nJawaban: *${ans}*`);
  }

  if (cmd === "jadian") {
    const parts = args.split(/[&|,]/).map((s) => s.trim()).filter(Boolean);
    const a = parts[0] || name;
    const b = parts[1] || "dia";
    const n = pct();
    return reply(`\`JADIAN\`\n> ${a} ❤️ ${b}\n\n${bar(n)} *${n}%*\n${n >= 70 ? "gas, cocok!" : n >= 40 ? "masih bisa diperjuangin" : "mending temenan 🗿"}`);
  }

  if (cmd === "truth") {
    const list = [
      "Siapa crush kamu sekarang?",
      "Pernah bohong ke temen seberapa parah?",
      "Hal paling memalukan yang pernah kamu lakuin?",
      "Siapa orang yang paling sering kamu stalk?",
      "Pernah suka sama temen sendiri?",
      "Rahasia yang belum pernah kamu ceritain ke siapapun?",
    ];
    return reply(`\`TRUTH\`\n\n${pick(list)}`);
  }

  if (cmd === "dare") {
    const list = [
      "Kirim voice note bilang 'aku sayang kamu' ke random chat.",
      "Ganti foto profil jadi meme aneh selama 1 jam.",
      "Ketik status 'lagi galau' tanpa keterangan.",
      "Tag 3 orang dan bilang mereka ganteng/cantik.",
      "Kirim sticker random ke grup ini.",
    ];
    return reply(`\`DARE\`\n\n${pick(list)}`);
  }

  if (cmd === "quotes") {
    const list = [
      "Hidup itu sederhana. Yang ribet biasanya orangnya.",
      "Kalau cape, istirahat. Jangan nyerah.",
      "Jangan bandingin hidupmu sama highlight orang lain.",
      "Gagal itu biasa. Yang penting bangkit lagi.",
      "Kadang diam lebih keren daripada banyak alesan.",
      "Fokus ke progress, bukan kesempurnaan.",
    ];
    return reply(`\`QUOTES\`\n\n_"${pick(list)}"_`);
  }

  if (cmd === "pantun") {
    const list = [
      "Jalan-jalan ke pasar lama\nBeli baju sama celana\nKalau kamu lagi drama\nMending tidur aja",
      "Beli bakso di pinggir jalan\nPedasnya bikin keringat\nKalau hati lagi kegalauan\nChat aja, jangan diem aja",
      "Pergi ke pantai bawa papan\nOmbaknya tinggi sekali\nJangan sombong kalau jagoan\nNanti jatuh sendiri",
    ];
    return reply(`\`PANTUN\`\n\n${pick(list)}`);
  }

  return false;
}
