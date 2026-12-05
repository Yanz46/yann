// Menu: teks ringkas + gambar banner + tombol "Pilih Menu" (daftar yang bisa diklik).
// Klik satu perintah = WhatsApp mengirim balik perintah itu dari user, bot memprosesnya seperti diketik sendiri.
import * as baileysNs from "@whiskeysockets/baileys";
import config from "../config.js";

const B = baileysNs.generateWAMessageFromContent ? baileysNs : baileysNs.default || baileysNs;

// [judul bagian, [[perintah, keterangan singkat], ...]]
const UMUM = [
  ["Unduh & Musik", [[".download", "Unduh video/foto dari link"], [".ttmp3", "Ambil audio dari link"], [".play", "Cari & kirim lagu"], [".ytplay", "Cari & kirim audio YouTube"], [".swhd", "Video HD pribadi (database)"]]],
  ["AI", [[".ai", "Tanya AI (.ai pertanyaan)"]]],
  ["Fun Grup", [[".cekbucin", "Cek level bucin"], [".cekjodoh", "Cek kecocokan"], [".cekganteng", "Cek ganteng"], [".cekcantik", "Cek cantik"], [".cekgay", "Cek gay"], [".cekkhodam", "Cek khodam"], [".rate", "Rate sesuatu"], [".apakah", "Tanya apakah"], [".kapankah", "Tanya kapan"], [".truth", "Truth"], [".dare", "Dare"], [".quotes", "Quotes random"]]],
  ["Stiker & Gambar", [[".brat", "Stiker teks brat"], [".bratvid", "Stiker brat bergerak"], [".stcaudio", "Stiker bersuara (WM Yann)"], [".tourl", "Ubah file jadi link"], [".qr", "Bikin QRIS nominal"], [".tanyaustad", "Gambar tanya ustad"]]],
  ["Stiker Baru", [[".s", "Gambar/video jadi stiker (crop 1:1)"], [".snormal", "Jadi stiker tanpa crop"], [".sbulat", "Stiker bentuk lingkaran"], [".smeme", "Stiker meme (teks atas|bawah)"], [".swm", "Ganti nama pack stiker"], [".toimg", "Stiker jadi gambar"], [".togif", "Stiker gerak jadi video GIF"], [".tomp4", "Stiker gerak/video jadi MP4"]]],
  ["Foto & Meme", [[".meme", "Gambar meme (teks atas|bawah)"], [".efek", "Efek foto/video (bw, sepia, blur...)"], [".rotate", "Putar gambar/video"], [".resize", "Ubah ukuran"], [".crop", "Potong sesuai rasio"], [".hd", "Perbesar & pertajam gambar"], [".topdf", "Gambar jadi PDF"], [".ocr", "Salin teks dari gambar"]]],
  ["Video & Audio", [[".tomp3", "Video jadi audio MP3"], [".tovn", "Jadikan voice note"], [".kompres", "Kecilkan ukuran video"], [".potong", "Potong video/audio"], [".speed", "Percepat/perlambat"], [".reverse", "Putar mundur"], [".mute", "Hapus suara video"], [".frame", "Ambil gambar dari video"]]],
  ["Efek Audio", [[".bass", "Bass boost"], [".nightcore", "Nightcore"], [".slowed", "Slowed + reverb"], [".volume", "Atur volume"]]],
  ["Alat Chat", [[".ingatkan", "Pengingat"], [".catat", "Simpan catatan"], [".hitung", "Kalkulator"], [".tr", "Terjemah"], [".rangkum", "Rangkum chat"], [".poll", "Buat polling"], [".afk", "Mode AFK"], [".ping", "Cek bot"], [".cuaca", "Cuaca kota"], [".sholat", "Jadwal sholat"], [".gempa", "Gempa terkini BMKG"], [".kurs", "Kurs mata uang"], [".wiki", "Ringkasan Wikipedia"], [".pass", "Password acak"], [".short", "Pendekkan link"], [".qrcode", "Bikin kode QR"], [".pilih", "Bot pilihkan"], [".dadu", "Lempar dadu"], [".koin", "Lempar koin"]]],
  ["Lainnya", [[".ai", "Tanya AI"], [".jadibot", "Ikut jadi bot"], [".stopjadibot", "Matikan jadibot"]]],
];
// Perintah khusus grup (yang bukan admin grup diabaikan bot)
const GRUP = [
  ["Admin Grup", [[".tagall", "Tag semua anggota"], [".hidetag", "Tag tanpa daftar nama"], [".kick", "Keluarkan anggota"], [".promote", "Jadikan admin"], [".demote", "Cabut admin"], [".buka", "Buka grup"], [".tutup", "Tutup grup"]]],
  ["Pengaturan Grup", [[".antilink", "Hapus link otomatis"], [".welcome", "Sambutan member baru"], [".goodbye", "Pesan perpisahan"], [".linkgc", "Link undangan grup"], [".infogrup", "Info grup"]]],
];
const ADMIN = [
  ["Pengaturan", [[".botchat", "Bot chat pribadi on/off"], [".botgrup", "Bot di grup on/off"], [".self", "Mode hanya owner"], [".public", "Mode semua orang"], [".private", "Batasi bot di grup"], [".personalchat", "Batasi bot di chat pribadi"], [".log", "Log terminal on/off"], [".antispam", "Blokir otomatis spammer"], [".antimedia", "Hapus media di grup"], [".setbanner", "Ganti gambar menu"], [".setqris", "Simpan gambar QRIS"]]],
  ["Daftar & Info", [[".addpersonal", "Tambah nomor/grup"], [".delpersonal", "Hapus nomor/grup"], [".listpersonal", "Lihat daftar personal"], [".listadmin", "Lihat daftar admin"], [".cekidgb", "ID grup dari link"], [".id", "ID chat ini"], [".listjadibot", "Daftar jadibot"], [".restart", "Restart bot"]]],
];
const OWNER = [
  ["Owner", [[".addadmin", "Tambah admin bot"], [".deladmin", "Hapus admin bot"], [".kirim", "Kirim/jadwalkan pesan"], [".listkirim", "Antrian kirim terjadwal"], [".block", "Blokir nomor"], [".unblock", "Buka blokir"], [".listblock", "Daftar blokir"], [".hapuschat", "Hapus chat"], [".cekkey", "Status API key"], [".cekip", "Cek info IP"], [".ceknomor", "Cek nomor WA"], [".cariip", "Cari info nomor"]]],
];

const groupsFor = (owner, admin) => [...UMUM, ...GRUP, ...(owner || admin ? ADMIN : []), ...(owner ? OWNER : [])];

// Menu teks ringkas: satu baris per bagian (dipakai kalau tombol dimatikan/gagal)
export function buildText(owner, admin) {
  const L = [`\`MENU ${String(config.botName).toUpperCase()}\``];
  for (const [title, cmds] of groupsFor(owner, admin)) L.push(`> ${title}`, cmds.map(([c]) => c).join("  "));
  return L.join("\n");
}

// Teks singkat di bawah gambar saat memakai tombol
const buttonCaption = () => `\`MENU ${String(config.botName).toUpperCase()}\`\nTekan *Pilih Menu* di bawah, lalu klik perintahnya.`;

const buttonsOn = () => config.menu?.buttons !== false;

// Kirim menu bertombol (gambar + daftar pilihan). Melempar error kalau gagal -> pemanggil pakai cadangan.
// variant (dipakai di chat pribadi; grup selalu 1):
//   1 = tombol di dalam viewOnce + node biz + node bot   2 = viewOnce + biz (tanpa node bot)
//   3 = tanpa viewOnce + biz + bot                       4 = tanpa viewOnce + biz saja
//   5 = daftar lama (listMessage) + biz + bot, tanpa gambar
async function sendInteractive(sock, msg, jid, image, owner, admin, variant = 1, caption = buttonCaption()) {
  const { proto, prepareWAMessageMedia, generateWAMessageFromContent } = B;
  if (!proto?.Message?.InteractiveMessage || !generateWAMessageFromContent) throw new Error("Baileys tidak mendukung pesan tombol");
  const isGroup = jid.endsWith("@g.us");
  if (isGroup) variant = 1;

  const sections = groupsFor(owner, admin).map(([title, cmds]) => ({
    title,
    rows: cmds.map(([c, d]) => ({ title: c, description: d, id: c })), // id = perintah yang akan "diketik" user saat klik
  }));
  const ctx = { deviceListMetadata: {}, deviceListMetadataVersion: 2 };
  const wrap = (inner) => (variant === 3 || variant === 4 ? { messageContextInfo: ctx, ...inner } : { viewOnceMessage: { message: { messageContextInfo: ctx, ...inner } } });

  let content;
  let bizNode = { tag: "biz", attrs: {}, content: [{ tag: "interactive", attrs: { type: "native_flow", v: "1" }, content: [{ tag: "native_flow", attrs: { v: "9", name: "mixed" }, content: [] }] }] };
  if (variant === 5) {
    const LM = proto.Message.ListMessage;
    if (!LM) throw new Error("Baileys tidak mendukung listMessage");
    content = wrap({
      listMessage: LM.create({
        title: `MENU ${String(config.botName).toUpperCase()}`,
        description: "Tekan Pilih Menu di bawah, lalu klik perintahnya.",
        footerText: config.botName,
        buttonText: "📋 Pilih Menu",
        listType: LM.ListType?.SINGLE_SELECT ?? 1,
        sections: sections.map((s) => ({ title: s.title, rows: s.rows.map((r) => ({ title: r.title, description: r.description, rowId: r.id })) })),
      }),
    });
    bizNode = { tag: "biz", attrs: {}, content: [{ tag: "list", attrs: { v: "2", type: "product_list" } }] };
  } else {
    const media = await prepareWAMessageMedia({ image: image.buffer }, { upload: sock.waUploadToServer });
    const IM = proto.Message.InteractiveMessage;
    content = wrap({
      interactiveMessage: IM.create({
        body: IM.Body.create({ text: caption }),
        footer: IM.Footer.create({ text: config.botName }),
        header: IM.Header.create({ hasMediaAttachment: true, imageMessage: media.imageMessage }),
        nativeFlowMessage: IM.NativeFlowMessage.create({
          buttons: [{ name: "single_select", buttonParamsJson: JSON.stringify({ title: "📋 Pilih Menu", sections }) }],
          messageParamsJson: "",
        }),
      }),
    });
  }
  const full = generateWAMessageFromContent(jid, content, { userJid: sock.user?.id, quoted: msg });
  const nodes = [bizNode];
  if (!isGroup && [1, 3, 5].includes(variant)) nodes.push({ tag: "bot", attrs: { biz_bot: "1" } }); // chat pribadi
  await sock.relayMessage(jid, full.message, { messageId: full.key.id, additionalNodes: nodes });
}

// .menutest : kirim semua varian ke chat ini; lihat mana yang tampil lalu isi config.js -> menu.privateVariant
export async function test(sock, msg, jid, { owner, admin, image }) {
  for (const v of [1, 2, 3, 4, 5]) {
    try {
      await sendInteractive(sock, msg, jid, image, owner, admin, v, `VARIAN ${v}\nTekan *Pilih Menu* di bawah.`);
    } catch (e) {
      await sock.sendMessage(jid, { text: `Varian ${v} gagal dikirim: ${e.message}` }).catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  await sock.sendMessage(jid, { text: "Varian mana yang tampil bertombol? Isi config.js -> menu.privateVariant: <nomor>, lalu restart bot." }, { quoted: msg }).catch(() => {});
}

// ---------- menu chat pribadi: banner + daftar teks ----------
const PRIV_UMUM = [".menu", ".download", ".ttmp3", ".swhd", ".play", ".ytplay", ".brat", ".bratvid", ".tanyaustad", ".qr", ".tourl", ".stcaudio", ".s", ".snormal", ".sbulat", ".smeme", ".swm", ".toimg", ".togif", ".tomp4", ".meme", ".efek", ".rotate", ".resize", ".crop", ".hd", ".topdf", ".ocr", ".tomp3", ".tovn", ".kompres", ".potong", ".speed", ".reverse", ".mute", ".frame", ".bass", ".nightcore", ".slowed", ".volume", ".jadibot", ".stopjadibot", ".ai", ".ingatkan", ".listingatkan", ".catat", ".catatan", ".hitung", ".tr", ".rangkum", ".poll", ".ping", ".cuaca"];
const PRIV_GRUP = [".afk", ".infogrup", ".tagall", ".hidetag", ".kick", ".promote", ".demote", ".buka", ".tutup", ".linkgc", ".antilink", ".welcome", ".goodbye", ".setwelcome", ".setgoodbye"];
const PRIV_ADMIN = [".addpersonal", ".delpersonal", ".listpersonal", ".listadmin", ".cekidgb", ".id", ".personalchat", ".personalgrup", ".ai on/off", ".antispam on/off", ".antimedia on/off", ".antiimage", ".antivideo", ".antisticker", ".antiaudio", ".antidoc", ".setqris", ".listjadibot", ".restart"];
const PRIV_OWNER = [".addadmin", ".deladmin", ".kirim [nomor] [pesan]", ".block", ".unblock", ".listblock", ".hapuschat"];

// Bagian Admin hanya untuk owner/admin bot, bagian Owner hanya untuk owner/pengontrol
export function buildPrivateText(owner, admin) {
  const sec = (title, list) => [`> ${title}`, ...list.map((c) => `- ${c}`)].join("\n");
  const parts = [`\`MENU ${String(config.botName).toUpperCase()}\``, sec("Umum", PRIV_UMUM)];
  parts.push(sec("Khusus grup", PRIV_GRUP));
  if (owner || admin) parts.push(sec("Admin", PRIV_ADMIN));
  if (owner) parts.push(sec("Owner / Pengontrol", PRIV_OWNER));
  return parts.join("\n\n");
}

async function sendPrivate(sock, msg, jid, image, owner, admin) {
  const text = buildPrivateText(owner, admin);
  if (image) {
    try {
      if (text.length <= 1000) {
        await sock.sendMessage(jid, { image: image.buffer, mimetype: image.mime, caption: text }, { quoted: msg });
      } else {
        // caption gambar WhatsApp dibatasi ±1024 karakter -> banner dulu, daftar menu menyusul
        await sock.sendMessage(jid, { image: image.buffer, mimetype: image.mime }, { quoted: msg });
        await sock.sendMessage(jid, { text }, { quoted: msg });
      }
      return "image";
    } catch (e) {
      console.error("Gagal kirim menu bergambar, kirim teks:", e.message);
    }
  }
  await sock.sendMessage(jid, { text }, { quoted: msg });
  return "text";
}

// Kirim menu: bertombol -> (gagal) gambar + teks ringkas -> (gagal) teks saja
export async function send(sock, msg, jid, { owner, admin, image }) {
  if (!jid.endsWith("@g.us")) return sendPrivate(sock, msg, jid, image, owner, admin); // chat pribadi: banner + daftar teks
  const text = buildText(owner, admin);
  // Tombol dipakai di grup dan chat pribadi (matikan di chat pribadi lewat config.js -> menu.buttonsPrivate: false)
  const isGroup = jid.endsWith("@g.us");
  if (image && buttonsOn() && (isGroup || config.menu?.buttonsPrivate !== false)) {
    try {
      // batas waktu: kalau kirim tombol menggantung, jangan bikin menu tidak muncul sama sekali
      await Promise.race([
        sendInteractive(sock, msg, jid, image, owner, admin, isGroup ? 1 : Number(config.menu?.privateVariant) || 1),
        new Promise((_, rej) => setTimeout(() => rej(new Error("kirim tombol terlalu lama (>20 dtk)")), 20000)),
      ]);
      if (isGroup || config.menu?.privateTextBackup !== true) return "button";
      // Chat pribadi: WhatsApp kadang menerima pesan tombol tapi tidak menampilkannya. Karena itu menu teks ringkas ikut dikirim
      // sebagai cadangan (matikan kalau tombolnya sudah tampil: config.js -> menu.privateTextBackup: false)
      await sock.sendMessage(jid, { text }, { quoted: msg }).catch(() => {});
      return "button+text";
    } catch (e) {
      console.error("Menu bertombol gagal, pakai menu biasa:", e.message);
    }
  }
  if (image) {
    try {
      await sock.sendMessage(jid, { image: image.buffer, mimetype: image.mime, caption: text }, { quoted: msg });
      return "image";
    } catch (e) {
      console.error("Gagal kirim menu bergambar, kirim teks:", e.message);
    }
  }
  await sock.sendMessage(jid, { text }, { quoted: msg });
  return "text";
}

// Perintah yang dipilih user dari tombol/daftar (kosong kalau bukan balasan tombol)
export function pickedCommand(message = {}) {
  const nf = message.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  if (nf) {
    try {
      const j = JSON.parse(nf);
      const v = j.id || j.selectedId || j.selected_id || j.row_id || "";
      if (v) return String(v);
      if (/^[./]/.test(j.title || "")) return String(j.title);
    } catch {}
  }
  return (
    message.buttonsResponseMessage?.selectedButtonId ||
    message.templateButtonReplyMessage?.selectedId ||
    message.listResponseMessage?.singleSelectReply?.selectedRowId ||
    ""
  );
}
