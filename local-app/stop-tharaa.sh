#!/bin/sh
# Stops THARAA. Your data is kept and comes back on the next start.
cd "$(dirname "$0")" || exit 1
docker compose stop
echo "THARAA stopped. Data is kept. / تم إيقاف ثراء، وبياناتك محفوظة."
