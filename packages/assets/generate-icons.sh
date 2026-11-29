#!/bin/sh
set -eu

cd "$(dirname "$0")"

temporary_directory=$(mktemp -d .icons.XXXXXX)
trap 'rm -rf "$temporary_directory"' EXIT

resize_icon() {
  ffmpeg -nostdin -v error -y -i logo-512x512.png \
    -vf "scale=$1:$1:flags=bicubic+accurate_rnd" -frames:v 1 -pix_fmt rgba -threads 1 \
    -update 1 "$2"
}

resize_icon 16 "$temporary_directory/favicon-16x16.png"
resize_icon 32 "$temporary_directory/favicon-32x32.png"
resize_icon 48 "$temporary_directory/favicon-48x48.png"
resize_icon 180 "$temporary_directory/apple-touch-icon.png"
resize_icon 192 "$temporary_directory/android-chrome-192x192.png"
resize_icon 400 "$temporary_directory/favicon.png"

ffmpeg -nostdin -v error -y \
  -i "$temporary_directory/favicon-16x16.png" \
  -i "$temporary_directory/favicon-32x32.png" \
  -i "$temporary_directory/favicon-48x48.png" \
  -map 0:v -map 1:v -map 2:v -c:v copy "$temporary_directory/favicon.ico"

mv "$temporary_directory"/apple-touch-icon.png "$temporary_directory"/favicon.ico \
  "$temporary_directory"/favicon-16x16.png "$temporary_directory"/favicon-32x32.png public/shared/
mv "$temporary_directory"/android-chrome-192x192.png "$temporary_directory"/favicon.png public/landing/
