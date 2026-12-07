#!/bin/sh
# Starts THARAA locally: creates a private sign-in secret on first run, applies database
# migrations, then serves the app. Data stays in Docker volumes on this computer.
set -e
DATA_DIR="${DATA_DIR:-/data}"
mkdir -p "$DATA_DIR/outbox"
SECRET_FILE="$DATA_DIR/auth-secret"
if [ ! -s "$SECRET_FILE" ]; then
  node -e "process.stdout.write(require('crypto').randomBytes(48).toString('base64'))" > "$SECRET_FILE"
  chmod 600 "$SECRET_FILE"
fi
BETTER_AUTH_SECRET="$(cat "$SECRET_FILE")"
export BETTER_AUTH_SECRET

i=0
until pnpm -s db:migrate; do
  i=$((i + 1))
  if [ "$i" -ge 30 ]; then echo "Database did not become ready." >&2; exit 1; fi
  echo "Waiting for the database..."
  sleep 2
done

if [ -n "$SEED_DEMO_PASSWORD" ]; then
  pnpm -s db:seed || echo "Demo seed skipped."
fi

exec pnpm start -p 3000 -H 0.0.0.0
