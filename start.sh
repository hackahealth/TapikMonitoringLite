#!/usr/bin/env sh
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "Node.js 22.5+ لازم است: https://nodejs.org"; exit 1; }
[ -d node_modules/express ] || npm install --omit=dev --no-audit --no-fund
exec node src/index.js
