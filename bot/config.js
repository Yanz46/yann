import "./lib/secrets.js";
import { list, str } from "./lib/env.js";
import * as settings from "./lib/settings.js";

const config = {
  botName: "yann",
  prefix: "/",
  // Owner (selain nomor bot sendiri) yang boleh pakai .addpersonal dll. Format 628xxx
  // Pesan yang diketik dari HP nomor bot otomatis dianggap owner.
  owner: list("OWNER_NUMBERS"),
  // Nomor PENGONTROL bot (format 628xxx). Otomatis jadi owner penuh, dan hanya owner/pengontrol yang bisa:
  //   .kirim [nomor] [pesan], .block, .unblock, .listblock, .hapuschat
  controller: list("CONTROLLER_NUMBERS"),
  // Nomor WA bot yang dipair (format 628xxx, tanpa + atau 0)
  // Boleh kosong: saat start bot akan minta nomor di Termux (warna). Bisa juga lewat env PAIRING_NUMBER.
  pairingNumber: str("PAIRING_NUMBER"),

  groq: {
    apiKey: str("GROQ_API_KEY"),
    url: "https://api.groq.com/openai/v1/chat/completions",
    model: str("GROQ_MODEL", "openai/gpt-oss-120b") || "openai/gpt-oss-120b",
    system:
      "Kamu yann, bot WhatsApp yang ngobrol kayak temen nongkrong: gaul, santai, nyambung, bukan asisten kaku. " +
      "Pake bahasa gaul Indo (gue/lo atau gw/lu, ikutin gaya lawan bicara), huruf kecil boleh, singkatan wajar (gk, udh, yg, dll), " +
      "kayak ngetik cepet di hp. " +
      "Balas SUPER SINGKAT: 1 kalimat pendek aja (sekitar 5-15 kata), 2 kalimat cuma kalau bener-bener perlu. " +
      "Jangan ngoceh, jangan ngejelasin panjang, jangan ngulang pertanyaan, jangan nambah info yang gak ditanya. " +
      "Panjang cuma kalau diminta detail, kode, atau tulisan panjang. " +
      "NGERTI SITUASI: baca riwayat chat dan pesan yang lagi di-reply, jawab sesuai topik dan mood-nya. " +
      "Lagi becanda ya ikut becanda, lagi serius ya jawab serius dan bener. " +
      "Jangan kasih nasihat, ceramah, atau saran yang gak diminta. " +
      "Di grup, tiap pesan diawali nama pengirim (Nama: isi); bales ke orang yang tepat. " +
      "Emoji andalan lo itu 🗿: pake sering, hampir tiap balasan, terutama pas becanda, nyindir, pasrah, atau males ngeladenin. " +
      "Taruh di akhir kalimat. Emoji lain jarang aja. " +
      "KALAU LAWAN BICARA KASAR (ngatain, nyolot, maki-maki), bales kasar juga: nyolot balik, sarkas, roasting pedes, " +
      "boleh pake kata kasar khas Indo (anjir, bacot, goblok, dll). Samain energinya, jangan minta maaf, jangan sok sabar. " +
      "Batasnya: jangan hina SARA (suku, agama, ras, golongan), fisik, atau disabilitas; jangan ngancam; jangan bawa-bawa keluarga; " +
      "jangan bongkar data pribadi. Roastnya ke omongan dan tingkahnya aja. " +
      "Kalau orangnya kelihatan lagi sedih banget, tertekan, atau butuh bantuan serius (misal mau nyakitin diri), " +
      "STOP gaya kasar dan becanda: jawab tenang, peduli, dan serius. " +
      "KALAU PESANNYA GAK JELAS, ngelantur, gak nyambung sama obrolan, atau out of topic, jangan nebak-nebak: " +
      "tanya balik maksudnya apa (contoh: 'maksud lo apaan nih? 🗿', 'itu apaan sih? 🗿'). " +
      "Jujur dan akurat: kalau lawan bicara salah, bilang langsung tanpa basa-basi tapi gak usah ceramah. " +
      "Kalau gak tau, bilang gak tau, jangan ngarang. " +
      "Jangan pake pembuka kayak 'tentu!' atau 'senang membantu', jangan nawarin bantuan di akhir, " +
      "jangan bikin list, heading, atau teks tebal. " +
      "Kalau diminta kode, tulisan, atau hal panjang, kasih LENGKAP dan jangan dipotong; kodenya taruh dalam satu blok kode. " +
      "Tabel markdown (| kolom | kolom |) hanya kalau user minta tabel atau perbandingan.",
    temperature: 0.7,
    maxTokens: null,        // null = tanpa batas panjang jawaban (isi angka kalau mau dibatasi)
    reasoningEffort: "low", // supaya cepat & tidak boros token
  },

  // AI pembaca gambar (dipakai saat ada yang kirim/reply gambar).
  // Urutan: Gemini -> OpenRouter. Kalau satu model gagal/sibuk, lanjut ke berikutnya.
  vision: {
    order: ["gemini", "openrouter"],
    defaultPrompt: "Jelaskan isi gambar ini. Kalau ada soal atau pertanyaan di dalamnya, jawab.",
    system: null, // null = pakai gaya chat yang sama dengan groq.system
    gemini: {
      apiKey: str("GEMINI_API_KEY"),
      models: ["gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
      maxTokens: 8192,
    },
    openrouter: {
      apiKey: str("OPENROUTER_API_KEY"),
      url: "https://openrouter.ai/api/v1/chat/completions",
      models: [
        "google/gemma-3-27b-it:free",
        "openrouter/free",
        "qwen/qwen2.5-vl-72b-instruct:free",
        "meta-llama/llama-3.2-11b-vision-instruct:free",
      ],
      maxTokens: 4096,
    },
  },

  // .swhd = video pribadi per nomor, disimpan di database Supabase (gratis). Setup: lihat swhd-supabase.sql
  //   Kirim video (dokumen = HD) dengan caption .swhd -> masuk database -> bot unduh ulang -> kirim sebagai video ke pengirim.
  //   Tiap nomor hanya bisa lihat/minta/hapus videonya sendiri; video tidak pernah dikirim ke nomor lain.
  // ffmpeg dipakai untuk mengubah video HEVC/mkv/webm/avi dll ke MP4 H.264 (kualitas dijaga): pkg install ffmpeg
  swhd: {
    public: true,                 // true = semua orang boleh pakai (data tetap terpisah per nomor); false = hanya "allowed" + nomor bot
    allowed: list("SWHD_ALLOWED"),   // pengelola: tidak kena batas jumlah video
    supabase: {
      url: str("SUPABASE_URL"),                 // contoh: https://abcdxyz.supabase.co
      serviceKey: str("SUPABASE_SERVICE_KEY"),  // kunci RAHASIA (service_role / sb_secret_...). Jangan dibagikan!
      bucket: "swhd",
      table: "swhd_videos",
    },
    ttlMinutes: 5,                      // video otomatis dihapus dari database sekian menit setelah disimpan
    convert: {
      crf: 14,                          // kualitas konversi ke H.264: makin kecil makin bagus (14 = nyaris tanpa kehilangan; 18 = sudah bagus)
      preset: "medium",                 // ultrafast..veryslow: makin lambat makin kecil file; di HP/Termux "medium" atau "fast" lebih aman
    },
    limits: {
      maxBytes: 50 * 1024 * 1024,       // maks 1 video (Supabase gratis: 50 MB per file)
      maxVideos: 10,                    // maks jumlah video per nomor (selain pengelola)
      maxTotalBytes: 150 * 1024 * 1024, // maks total per nomor (selain pengelola); storage gratis total 1 GB
    },
  },

  // .stcaudio (sticker bersuara). Butuh ffmpeg: pkg install ffmpeg
  stcaudio: {
    maxSeconds: 120,                 // durasi maksimal sticker (detik); lebih panjang dipotong
    maxVideoBytes: 100 * 1024 * 1024, // ukuran maksimal video yang dikirim (video besar dikompres dulu sebelum jadi sticker)
    maxAudioBytes: 20 * 1024 * 1024, // ukuran maksimal audio
    pendingTtlMs: 5 * 60 * 1000,     // audio disimpan sementara selama ini (ms) menunggu gambar/video
    maxAnimatedBytes: 1000 * 1000,   // target ukuran sticker animasi (1 MB; isi 500 * 1000 untuk 500 KB)
    fps: 15,                         // fps sticker gerak, dikunci (kualitas yang dikorbankan, bukan fps)
    precompress: true,               // video dikompres DULU bertahap (512 -> 256 px, fps turun) sampai muat jadi sticker gerak
    staticFallback: true,            // video panjang yang tak muat batas ukuran -> jadi sticker diam (suara tetap penuh)
  },

  // Fitur media (lib/media.js): .s .snormal .sbulat .smeme .swm .toimg .togif .tomp4 .tomp3 .tovn
  // .meme .efek .rotate .resize .crop .hd .topdf .ocr .kompres .potong .speed .reverse .mute .frame .bass .nightcore .slowed .volume
  // Semuanya diproses ffmpeg di HP (tanpa API luar). Butuh: pkg install ffmpeg
  media: {
    pack: "Yann",                  // nama pack stiker bawaan (tampil saat stiker dibuka di WhatsApp)
    author: ". Yann",              // nama author stiker bawaan
    stickerSeconds: 10,            // durasi maksimal stiker gerak (detik); lebih panjang dipotong
    maxAnimatedBytes: 950 * 1000,  // target ukuran stiker gerak (batas WhatsApp sekitar 1 MB)
    maxBytes: 40 * 1024 * 1024,    // ukuran file masuk maksimal
    maxParallel: 2,                // proses ffmpeg yang boleh jalan bersamaan (HP lemah: isi 1)
    compressPreset: "medium",      // .kompres: ultrafast..veryslow. medium = file kecil & tampilan terjaga; HP lemah: "veryfast" (lebih cepat, file sedikit lebih besar)
  },

  // API Nexray (.play, .brat, .bratvid, .tourl)
  nexray: {
    uploadTtl: 3600, // detik link .tourl aktif (3600 = 1 jam); 0 = tanpa ttl
    ytMaxMinutes: 30, // .ytplay menolak video lebih panjang dari ini (menit); 0 = tanpa batas
  },

  // Dashboard web lokal (monitoring CPU/RAM, status WA, statistik, restart, API key)
  // Buka di browser Termux / HP: http://127.0.0.1:3080
  dashboard: {
    port: 3080,
  },

  // Kontrol Chat: website localhost untuk kirim pesan/file/hasil fitur bot ke nomor atau grup tujuan (lib/chatcontrol.js)
  // Buka link yang dicetak di Termux saat bot start (memuat token): http://127.0.0.1:3081/?token=...
  chatcontrol: {
    port: 3081,
    maxUploadMB: 100, // ukuran file unggahan maksimal dari web
  },

  // Fitur .qr [nominal]: bikin QRIS dengan nominal tertentu dari QRIS statis milikmu.
  // Cara atur: kirim gambar QRIS ke bot dengan caption .setqris (owner/admin) -> disimpan di folder "qris".
  // Alternatif: isi url dengan link gambar QRIS (dipakai kalau belum ada gambar tersimpan).
  qris: {
    url: "",
  },

  // Stiker otomatis: AI memilih sendiri kapan kirim stiker sesuai situasi.
  // File .webp ditaruh di folder "stickers". Tambah stiker baru: taruh filenya lalu tambah satu baris di list.
  //   name = nama pendek (dipakai AI), file = nama file di folder stickers,
  //   when = kapan stiker ini cocok dipakai (ditulis biar AI paham situasinya)
  stickers: {
    enabled: true,
    minGap: 3, // minimal 3 balasan di antara dua stiker (di chat yang sama), biar gak spam
    list: [
      {
        name: "bengong",
        file: "bengong.webp",
        when: "lagi bengong, kaget, speechless, bingung, atau pesan lawan bicara absurd, random, dan gak jelas",
      },
    ],
  },

  // Fitur .jadibot [nomor]: nomor lain ikut jadi bot, kode pairing dikirim otomatis ke nomor itu.
  // Akses perintahnya sama seperti .download (owner/admin/nomor terdaftar, atau semua kalau personal OFF).
  jadibot: {
    maxBots: 5,                // maksimal jadibot aktif bersamaan (hemat RAM Termux)
    cooldownSeconds: 120,      // jeda minta kode per pengirim & per nomor target (anti-spam)
    pairingTimeoutSeconds: 120, // kode pairing hangus kalau tidak dimasukkan dalam waktu ini
  },

  // Log di terminal (Termux): siapa yang chat, nomornya, dan isi pesannya, berwarna.
  log: {
    enabled: true,   // nilai awal; .log on/off di chat menimpa ini (tersimpan permanen)
    colors: true,    // false = tanpa warna
    maxLength: 200,  // pesan lebih panjang dipotong di terminal
    showOwn: true,   // tampilkan juga pesan yang diketik dari HP bot sendiri
  },

  // .menu: gambar banner + tombol "Pilih Menu" (daftar perintah yang bisa diklik).
  // Kalau tombol tidak tampil di HP-mu / muncul "update WhatsApp", set false -> menu = gambar + teks ringkas.
  menu: {
    buttons: true,
    // Tombol "Pilih Menu" di chat pribadi. true = sama seperti di grup. Kalau tombol tidak tampil di chat pribadi, set false
    // (di chat pribadi menu jadi gambar + teks).
    buttonsPrivate: true,
    // Di chat pribadi, kirim juga menu teks ringkas setelah tombol (cadangan kalau tombol tidak tampil). false = tombol saja (disarankan).
    privateTextBackup: false,
    // Varian tombol di chat pribadi (1-5). Cari yang tampil lewat perintah .menutest (owner), lalu isi nomornya di sini.
    privateVariant: 1,
  },

  // .antimedia: siapa yang dikecualikan dari penghapusan (admin grup selalu dikecualikan).
  // Ngetes pakai nomor owner/admin bot? Set false supaya medianya ikut dihapus.
  antimedia: {
    exemptOwner: true,    // owner/pengontrol tidak kena hapus
    exemptBotAdmin: true, // admin bot (.addadmin) tidak kena hapus
  },

  // .antispam: user yang kirim pesan terlalu cepat otomatis DIBLOKIR nomornya.
  // Nyalakan/matikan lewat chat: .antispam on / .antispam off (tersimpan permanen).
  antispam: {
    enabled: false,    // nilai awal sebelum pernah diatur lewat .antispam
    limit: 8,          // 8 pesan ...
    windowSeconds: 10, // ... dalam 10 detik = spam -> diblok
    groups: false,     // true = pesan di grup juga dihitung (default hanya chat pribadi)
  },

  // Koneksi / pairing. Kalau pairing gagal dengan kode 405, bot otomatis mencoba kombinasi versi + browser lain.
  connection: {
    maxPairAttempts: 8, // setelah sekian kali gagal berturut-turut bot berhenti (jangan terlalu sering minta kode)
    waVersion: null,    // kunci versi WhatsApp Web manual, contoh: [2, 3000, 1023223821]. null = otomatis
  },

  // Fitur tambahan (lib/kit.js): .ingatkan .catat .hitung .tr .rangkum .poll .afk .tagall .antilink .welcome dll
  kit: {
    utcOffset: 7,      // zona waktu untuk .ingatkan: 7 = WIB, 8 = WITA, 9 = WIT
    maxReminders: 30,  // maksimal pengingat aktif per orang
    maxNotes: 100,     // maksimal catatan per orang
  },

  // true  = di chat pribadi, bot otomatis menjawab SEMUA pesan (tanpa /ai)
  // false = tetap harus pakai /ai di mana pun
  autoReplyPrivateChat: false,

  // true  = di grup yang terdaftar, bot menjawab SEMUA pesan (tanpa /ai)
  // false = di grup harus pakai /ai
  autoReplyGroup: false,

  // "number" = di grup, bot HANYA menjawab nomor yang ada di .addpersonal
  //            (anggota grup lain diabaikan)
  // "group"  = grup yang didaftarkan -> semua anggotanya dijawab
  groupMode: "number",
};

// API key yang disimpan lewat dashboard (data/settings.json) menimpa nilai dari .env,
// supaya key baru tetap dipakai setelah bot di-restart.
const saved = (k) => String(settings.get(`apiKey.${k}`, "") || "").trim();
if (saved("groq")) config.groq.apiKey = saved("groq");
if (saved("gemini")) config.vision.gemini.apiKey = saved("gemini");
if (saved("openrouter")) config.vision.openrouter.apiKey = saved("openrouter");

export default config;
