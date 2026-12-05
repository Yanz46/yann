# Yann Bot

Bot WhatsApp berbahasa Indonesia berbasis [Baileys](https://github.com/WhiskeySockets/Baileys). Dibuat untuk jalan di **Termux** (Android), tanpa server.

- Chat AI gaul (Groq), baca gambar (Gemini/OpenRouter)
- Stiker, stiker bersuara, edit foto/video/audio (ffmpeg)
- Downloader, `.play`, QRIS, pengingat, catatan, kalkulator, terjemah
- Alat grup: tagall, antilink, welcome, antimedia, dan lain-lain
- Info: jadwal sholat, gempa BMKG, kurs, Wikipedia, kode QR, password acak
- Dashboard web lokal (CPU/RAM, statistik, restart)

> Bot ini memakai WhatsApp tidak resmi. Pakai nomor cadangan, bukan nomor utama.

## Pasang di Termux

DOWNLOAD TERMUX [DISINI](https://f-droid.org/repo/com.termux_1022.apk). 

```bash
pkg upgrade && pkg update -y
pkg install ffmpeg -y
pkg install git -y
git clone https://github.com/Yanz46/yann.git
cd yann/bot
pkg install yarn -y
```
<p align="center">
  <img src="img/tekany.jpg" width="100%">
</p>
<p><span style="color:#ffff00;">Jika ada pesan tersebut ketik atau jawab</span></p>
<p><span style="color:#ff0000;">y</span></p>
<br>
Skrip itu memasang Node.js + ffmpeg, mengunduh dependensi, lalu membuka **wizard** yang menanyakan nomor bot dan API key.
Setelah selesai:

```bash
yarn start
```
<p align="center">
  <img src="img/inputno.jpg" width="100%">
</p>
<b>MASUKKAN NOMOR HP BOT KAMU PAKAI 62XXXX JANGAN +62XXXX</b>
<b></b>
Masukkan kode pairing yang tampil di WhatsApp: *Perangkat tertaut → Tautkan dengan nomor telepon*.

## API key

Semua rahasia disimpan di file `.env` (hanya ada di HP kamu, sudah masuk `.gitignore`). Ubah lewat `bash setup.sh` atau edit manual (contoh: `.env.example`).

| Variabel | Fungsi | Wajib | Dapatkan |
|---|---|---|---|
| `PAIRING_NUMBER` | Nomor WA bot (628xxx) | Ya | nomor kamu |
| `GROQ_API_KEY` | Chat AI | Ya | https://console.groq.com/keys |
| `CONTROLLER_NUMBERS` | Nomor pemilik (owner penuh) | Disarankan | nomor pribadimu |
| `GEMINI_API_KEY` | Baca gambar, `.ocr` | Tidak | https://aistudio.google.com/apikey |
| `OPENROUTER_API_KEY` | Cadangan baca gambar | Tidak | https://openrouter.ai/keys |
| `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` | Fitur `.swhd` | Tidak | lihat `swhd-supabase.sql` |
| `DASHBOARD_TOKEN` | Kunci dashboard | Otomatis dari wizard | - |

Cek status kapan saja dengan `.cekkey` (isi key tidak ditampilkan).

## Dashboard

Buka sekali `http://127.0.0.1:3080/?token=ISI_DASHBOARD_TOKEN` di browser HP. Port diatur di `config.js`.

## Perintah

Ketik `.menu` di chat. Daftar lengkap dan cara pakai: [docs/PANDUAN-FITUR.txt](docs/PANDUAN-FITUR.txt). Riwayat perubahan: [docs/CHANGELOG.txt](docs/CHANGELOG.txt). Panel/VPS: [docs/PANEL-VPS.txt](docs/PANEL-VPS.txt).

Fitur baru di v2.46: `.sholat` `.gempa` `.kurs` `.wiki` `.pass` `.short` `.qrcode` `.pilih` `.dadu` `.koin` `.cekkey`.

## Keamanan sebelum publish

- Jangan commit `.env`, `session/`, `data/` (semuanya sudah di `.gitignore`).
- Folder `session/` berisi login WhatsApp. Siapa pun yang memegangnya bisa mengambil alih nomor bot.
- Kalau key pernah terlanjur ter-upload ke GitHub, **cabut dan buat key baru**; menghapus file saja tidak cukup karena riwayat git menyimpannya.

## Lisensi

MIT. Lihat [LICENSE](LICENSE).
