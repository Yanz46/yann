#!/data/data/com.termux/files/usr/bin/bash
# Jalankan bot dari penyimpanan internal (/sdcard).
# Kode & config.js & session tetap di folder ini (mudah diedit lewat file manager),
# sedangkan node_modules dijalankan dari home Termux karena /sdcard tidak
# mendukung symlink & file native.
SRC="$(cd "$(dirname "$0")" && pwd)"
RUN="$HOME/.yann-run"

sync_code() {
  cp -f "$SRC/index.js" "$SRC/config.js" "$SRC/package.json" "$RUN/"
  rm -rf "$RUN/lib" "$RUN/scripts"
  cp -r "$SRC/lib" "$SRC/scripts" "$RUN/"
}

# File rahasia (.env) tinggal di folder ini, tidak ikut disalin ke $RUN
export YANN_ENV_FILE="$SRC/.env"
if [ ! -f "$YANN_ENV_FILE" ] && [ "$1" != "--install-only" ]; then
  if command -v node >/dev/null 2>&1; then
    echo "File .env belum ada, jalankan wizard setup dulu..."
    node "$SRC/scripts/setup.js" || exit 1
  else
    echo "Node.js belum terpasang. Jalankan: bash install-termux.sh"; exit 1
  fi
fi

mkdir -p "$RUN" "$SRC/session" "$SRC/data" "$SRC/stickers" "$SRC/qris" "$SRC/banner"
sync_code
cd "$RUN" || exit 1

[ -d node_modules ] || npm install || exit 1

[ "$1" = "--install-only" ] && exit 0

export YANN_SESSION_DIR="$SRC/session"
export YANN_DATA_DIR="$SRC/data"
export YANN_QRIS_DIR="$SRC/qris"   # gambar QRIS dari .setqris
export YANN_BANNER_DIR="$SRC/banner"   # gambar banner menu dari .setbanner
export YANN_STICKER_DIR="$SRC/stickers"   # stiker dibaca langsung dari folder ini (tidak perlu disalin)
export YANN_SUPERVISED=1   # supaya .restart bisa menyalakan ulang lewat loop di bawah

[ "$1" = "--skip-update" ] || node scripts/update-baileys.js "$1"   # cek update dibatasi tiap 12 jam; paksa: bash start.sh --update

# Kode keluar 42 = diminta restart (.restart). Selain itu berhenti.
while true; do
  node index.js
  code=$?
  [ "$code" -eq 42 ] || exit "$code"
  echo "[start.sh] restart..."
  sleep 1
  sync_code
done
