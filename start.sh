#!/usr/bin/env sh
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "Node.js 22.5+ لازم است: https://nodejs.org"; exit 1; }
while :; do
  if [ ! -d node_modules/express ] || [ -f .update-npm ]; then
    npm install --omit=dev --no-audit --no-fund && rm -f .update-npm
  fi
  node src/index.js
  code=$?
  # 75 = an update was installed from GitHub: start the new version.
  [ "$code" -eq 75 ] || exit "$code"
done
