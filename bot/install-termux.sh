#!/data/data/com.termux/files/usr/bin/bash
# Pasang semua kebutuhan bot di Termux, lalu jalankan wizard pengisian .env.
cd "$(dirname "$0")" || exit 1
[ -d "$HOME/storage" ] || termux-setup-storage
pkg update -y && pkg upgrade -y
pkg install -y nodejs-lts git ffmpeg || { echo "Gagal memasang paket. Cek internet lalu coba lagi."; exit 1; }
bash start.sh --install-only || { echo "Gagal npm install. Cek internet lalu jalankan: bash start.sh --install-only"; exit 1; }
[ -f .env ] || node scripts/setup.js
echo ""
echo "Selesai. Jalankan bot dengan: bash start.sh"
