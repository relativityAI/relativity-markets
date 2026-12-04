#!/usr/bin/env bash
# Vendor the PDF font TTFs into services/api/fonts/ (checked in — no runtime network).
# A UA with no woff2 support (plain "Mozilla/5.0") makes fonts.googleapis.com
# answer with truetype instead of woff2.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=services/api/fonts
mkdir -p "$OUT"
UA="Mozilla/5.0"

fetch() { # family, weight, italic(0|1), dest-file
  local q="family=${1// /+}:ital,wght@${3},${2}"
  local url
  url=$(curl -sS -A "$UA" "https://fonts.googleapis.com/css2?${q}" | grep -o 'https://[^)]*' | head -1)
  [ -n "$url" ] || { echo "MISS ${1} ${2} ital=${3}"; exit 1; }
  curl -sS -o "$OUT/$4" "$url"
  echo "ok $4"
}

fetch "Newsreader" 400 0 Newsreader-Regular.ttf
fetch "Newsreader" 400 1 Newsreader-Italic.ttf
fetch "Newsreader" 600 0 Newsreader-SemiBold.ttf
fetch "Newsreader" 700 0 Newsreader-Bold.ttf
fetch "Inter" 300 0 Inter-Light.ttf
fetch "Inter" 400 0 Inter-Regular.ttf
fetch "Inter" 500 0 Inter-Medium.ttf
fetch "Inter" 600 0 Inter-SemiBold.ttf
ls -la "$OUT"
