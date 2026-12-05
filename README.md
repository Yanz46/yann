# Yann Bot

Bot WhatsApp berbahasa Indonesia berbasis [Baileys](https://github.com/WhiskeySockets/Baileys). Dibuat untuk jalan di **Termux** (Android), tanpa server.

- Chat AI gaul (Groq), baca gambar (Gemini/OpenRouter)
- Stiker, stiker bersuara, edit foto/video/audio (ffmpeg)
- Downloader, `.play`, QRIS, pengingat, catatan, kalkulator, terjemah
- Alat grup: tagall, antilink, welcome, antimedia, dan lain-lain
- Info: jadwal sholat, gempa BMKG, kurs, Wikipedia, kode QR, password acak
- Dashboard web lokal (CPU/RAM, statistik, restart)

> Bot ini memakai WhatsApp tidak resmi. Pakai nomor **cadangan**, bukan nomor utama.

---

## Pasang di Termux

### 1. Update & pasang tools

```bash
pkg update -y && pkg upgrade -y
pkg install -y git nodejs-lts ffmpeg
termux-setup-storage
```

### 2. Download bot (folder `yann`)

```bash
cd \~
git clone https://github.com/Yanz46/yann.git yann
cd yann
```

### 3. Install otomatis

```bash
bash install-termux.sh
```

Skrip itu memasang Node.js + ffmpeg, mengunduh dependensi, lalu membuka wizard nomor bot & API key (jika `.env` belum ada).

### 4. Jalankan

```bash
bash start.sh
```

Masukkan **kode pairing** yang tampil di WhatsApp:  
**Perangkat tertaut → Tautkan perangkat → Tautkan dengan nomor telepon**.

---

## Ringkasan copy-paste

```bash
pkg update -y && pkg upgrade -y
pkg install -y git nodejs-lts ffmpeg
termux-setup-storage
cd \~
git clone https://github.com/Yanz46/yann.git yann
cd yann
bash install-termux.sh
bash start.sh
```

---

## API key

Semua rahasia disimpan di file `.env` (hanya di HP kamu, sudah masuk `.gitignore`).  
Ubah lewat `bash setup.sh` atau edit manual (lihat `.env.example`).

| Variabel | Fungsi | Wajib |
| :--- | :--- | :---: |
| `PAIRING_NUMBER` | Nomor WA bot (`628xxx`) | Ya |
| `GROQ_API_KEY` | Chat AI | Ya |
| `CONTROLLER_NUMBERS` | Nomor pemilik (owner penuh) | Disarankan |
| `GEMINI_API_KEY` | Baca gambar, `.ocr` | Tidak |
| `OPENROUTER_API_KEY` | Cadangan baca gambar | Tidak |
| `SUPABASE_URL` | Fitur `.swhd` | Tidak |
| `SUPABASE_SERVICE_KEY` | Fitur `.swhd` | Tidak |
| `DASHBOARD_TOKEN` | Kunci dashboard | Opsional |

**Ambil key gratis**

| Layanan | Link |
| :--- | :--- |
| Groq | https://console.groq.com/keys |
| Gemini | https://aistudio.google.com/apikey |
| OpenRouter | https://openrouter.ai/keys |

Cek status kapan saja dengan `.cekkey` (isi key **tidak** ditampilkan).

---

## Dashboard

Buka di browser HP:

```text
http://127.0.0.1:3080/?token=ISI_DASHBOARD_TOKEN
```

Port diatur di `config.js`.

---

## Perintah

Ketik `.menu` di chat.

| Perintah | Keterangan |
| :--- | :--- |
| `.menu` | Daftar fitur |
| `.ai on` / `.ai off` | Nyalakan / matikan AI |
| `.ai [pertanyaan]` | Tanya AI (wajib pakai `.ai`) |
| `.cekkey` | Status API key |
| `.botchat on` | Izinkan chat pribadi |
| `.botgrup on` | Izinkan di grup |
| `.restart` | Restart bot (owner) |

Daftar lengkap: [docs/PANDUAN-FITUR.txt](docs/PANDUAN-FITUR.txt)  
Riwayat perubahan: [docs/CHANGELOG.txt](docs/CHANGELOG.txt)  
Panel / VPS: [docs/PANEL-VPS.txt](docs/PANEL-VPS.txt)

Fitur baru di **v2.46**: `.sholat` `.gempa` `.kurs` `.wiki` `.pass` `.short` `.qrcode` `.pilih` `.dadu` `.koin` `.cekkey`

---

## Trouble cepat

| Masalah | Solusi |
| :--- | :--- |
| `GROQ_API_KEY belum diisi` | Jalankan `bash setup.sh` atau isi `.env` |
| Error model / AI 404 | Isi di `.env`: `GROQ_MODEL=openai/gpt-oss-120b` |
| Gagal `npm install` | Cek internet, lalu `bash start.sh --install-only` |
| Bot mati saat Termux ditutup | Jangan di-swipe; biarkan sesi hidup / pakai `tmux` |
| Ganti key | `bash setup.sh` |

---

## Keamanan sebelum publish

- Jangan commit `.env`, `session/`, `data/` (sudah di `.gitignore`).
- Folder `session/` berisi login WhatsApp. Siapa pun yang memegangnya bisa mengambil alih nomor bot.
- Kalau key pernah terlanjur ter-upload ke GitHub, **cabut dan buat key baru**. Menghapus file saja tidak cukup karena riwayat git masih menyimpannya.

---

## Lisensi

MIT. Lihat [LICENSE](LICENSE).
