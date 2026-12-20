#!/bin/sh
# Explicit opt-in. Download model data only, verify before installing per user.
set -eu
case "$#:${1:-}" in
  0:|1:--audio-only) ;;
  *) echo 'Usage: voice-models.sh [--audio-only]' >&2; exit 2 ;;
esac
umask 077
dest="${HOME}/.cache/rig/voice-v1"
mkdir -p "$dest"
cd "$dest"
tmp="$(mktemp -d .fetch-XXXXXXXX)"
trap 'rm -rf "$tmp"' EXIT
if [ ! -f "ggml-base.en.bin" ]; then
  curl -q --proto '=https' -fsSL --max-filesize 147964211 --max-time 360 -o "$tmp/ggml-base.en.bin" "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.en.bin"
  echo 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002  '"$tmp/ggml-base.en.bin" | shasum -a 256 -c -
  mv -n "$tmp/ggml-base.en.bin" ./
fi
echo 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002  ggml-base.en.bin' |shasum -a 256 -c -
if [ "${1:-}" = --audio-only ]; then exit 0; fi
if [ ! -f "Qwen3-0.6B-Q8_0.gguf" ]; then
  curl -q --proto '=https' -fsSL --max-filesize 639446688 --max-time 360 -o "$tmp/Qwen3-0.6B-Q8_0.gguf" "https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/resolve/23749fefcc72300e3a2ad315e1317431b06b590a/Qwen3-0.6B-Q8_0.gguf"
  echo '9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031  '"$tmp/Qwen3-0.6B-Q8_0.gguf" | shasum -a 256 -c -
  mv -n "$tmp/Qwen3-0.6B-Q8_0.gguf" ./
fi
echo '9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031  Qwen3-0.6B-Q8_0.gguf' |shasum -a 256 -c -
