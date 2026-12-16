#!/bin/bash
# Makes the game's sound clips (viewer/src/sounds/) from scripts/sounds.txt with ElevenLabs Sound Effects v3,
# through Cloudflare (Unified Billing: no ElevenLabs key; about $0.002 a second of sound), then trims and evens
# them out with ffmpeg: silence off both ends and peaks at -1 dB for the one-shots, -26 LUFS for the loops.
# Each line of sounds.txt: name|seconds (0.5 to 30)|loop (0/1)|what it sounds like.
# Needs CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, curl, python3 and ffmpeg. Usage: scripts/make-sounds.sh [name ...]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); out="$here/../viewer/src/sounds"; tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
while IFS='|' read -r name secs loop text; do
  [ -z "$name" ] && continue
  if [ $# -gt 0 ] && [[ ! " $* " =~ " $name " ]]; then continue; fi
  body=$(python3 -c 'import json,sys; print(json.dumps({"model":"elevenlabs/eleven-text-to-sound-v3","input":{"text":sys.argv[1],"duration_seconds":float(sys.argv[2]),"loop":sys.argv[3]=="1","output_format":"mp3_44100_128"}}))' "$text" "$secs" "$loop")
  answer=$(curl -s "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/ai/run" -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'Content-Type: application/json' --data "$body")
  url=$(echo "$answer" | python3 -c 'import json,sys; r=json.load(sys.stdin).get("result",{}); r=r.get("result",r); print(r.get("audio",""))')
  [ -z "$url" ] && { echo "$name: no sound: $answer" >&2; exit 1; }
  curl -s -o "$tmp/$name.mp3" "$url"
  if [ "$loop" = 1 ]; then
    ffmpeg -nostdin -y -loglevel error -i "$tmp/$name.mp3" -af loudnorm=I=-26:TP=-3 -ar 44100 -b:a 128k "$out/$name.mp3"
  else
    ffmpeg -nostdin -y -loglevel error -i "$tmp/$name.mp3" -af 'silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-60dB,areverse' -ar 44100 "$tmp/$name.wav"
    peak=$(ffmpeg -nostdin -i "$tmp/$name.wav" -af volumedetect -f null - 2>&1 | sed -n 's/.*max_volume: \(-\?[0-9.]*\) dB.*/\1/p')
    ffmpeg -nostdin -y -loglevel error -i "$tmp/$name.wav" -af "volume=$(python3 -c "print(-1 - ($peak))")dB" -b:a 128k "$out/$name.mp3"
  fi
  echo "$name"
done < "$here/sounds.txt"
