#!/bin/sh
# THARAA | ثراء — start the local app (macOS / Linux). Needs Docker Desktop (or Docker Engine).
cd "$(dirname "$0")" || exit 1
PORT="${THARAA_PORT:-3000}"
if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Open Docker Desktop, wait until it says Running, then try again."
  echo "Docker غير مشغّل. افتح Docker Desktop وانتظر حتى يعمل ثم أعد المحاولة."
  exit 1
fi
echo "Starting THARAA (first start builds the app and takes a few minutes)..."
echo "جارٍ تشغيل ثراء (أول تشغيل يستغرق بضع دقائق)..."
docker compose up -d --build --wait || { echo "Start failed. Logs: docker compose -f local-app/compose.yaml logs app"; exit 1; }
URL="http://localhost:$PORT"
echo "THARAA is running: $URL"
echo "ثراء يعمل الآن: $URL"
if command -v open >/dev/null 2>&1; then open "$URL"; elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL"; fi
