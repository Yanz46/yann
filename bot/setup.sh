#!/data/data/com.termux/files/usr/bin/bash
# Wizard pengisian .env (nomor bot, API key, dll).
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "Node.js belum ada. Jalankan dulu: bash install-termux.sh"; exit 1; }
node scripts/setup.js
