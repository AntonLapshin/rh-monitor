#!/usr/bin/env bash
# Compile (and optionally flash) RH Monitor with arduino-cli.
#
#   ./build-arduino-cli.sh                      # compile only
#   ./build-arduino-cli.sh --upload             # compile + flash auto-detected port
#   ./build-arduino-cli.sh --device garage --upload
#   ./build-arduino-cli.sh --device garage --upload /dev/ttyUSB0
#
# PlatformIO (`make build` / `make upload`) is the preferred path; this wrapper
# is for machines that only have arduino-cli. Requires the esp8266 core:
#   arduino-cli core install esp8266:esp8266
# and the libraries:
#   arduino-cli lib install "DHT sensor library" ArduinoJson
set -euo pipefail
cd "$(dirname "$0")"

if [[ $EUID -eq 0 ]]; then
  echo "Don't run this with sudo: arduino-cli reads the core from your user's ~/.arduino15." >&2
  exit 1
fi

FQBN=esp8266:esp8266:nodemcuv2
SKETCH=/tmp/rh-monitor-sketch/rh-monitor
BUILD=/tmp/rh-monitor-sketch/build
UPLOAD=0
PORT="${UPLOAD_PORT:-}"
DEVICE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --device)
      [[ $# -ge 2 ]] || { echo "missing device id after $1" >&2; exit 2; }
      DEVICE="$2"; shift 2 ;;
    --device=*) DEVICE="${1#*=}"; shift ;;
    --upload)
      UPLOAD=1; shift
      if [[ $# -gt 0 && "$1" != --* ]]; then PORT="$1"; shift; fi ;;
    --upload=*) UPLOAD=1; PORT="${1#*=}"; shift ;;
    -p|--port)
      [[ $# -ge 2 ]] || { echo "missing port after $1" >&2; exit 2; }
      PORT="$2"; shift 2 ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

if [[ -n "$DEVICE" ]]; then
  ../scripts/gen-secrets.py "$DEVICE" --force
fi

if [[ -z "$PORT" ]]; then
  for p in /dev/ttyUSB* /dev/ttyACM*; do
    if [[ -e "$p" ]]; then PORT="$p"; break; fi
  done
fi

if ! arduino-cli core list 2>/dev/null | grep -q '^esp8266:esp8266'; then
  echo "Missing esp8266 core. Run: arduino-cli core install esp8266:esp8266" >&2
  exit 1
fi

rm -rf "$SKETCH"
mkdir -p "$SKETCH"
cp src/main.cpp "$SKETCH/rh-monitor.ino"
cp src/sensor.cpp src/net.cpp src/sensor.h src/net.h src/config.h src/log.h \
   src/reading.h "$SKETCH/"
if [[ -f src/secrets.h ]]; then cp src/secrets.h "$SKETCH/"; fi

echo "Compiling rh-monitor for $FQBN ..."
arduino-cli compile --fqbn "$FQBN" --output-dir "$BUILD" "$SKETCH"

if [[ "$UPLOAD" -eq 1 ]]; then
  if [[ -z "$PORT" ]]; then
    echo "No serial port found. Plug in the board or pass a port." >&2
    exit 1
  fi
  echo "Uploading to $PORT ..."
  arduino-cli upload -p "$PORT" --fqbn "$FQBN" --input-dir "$BUILD" "$SKETCH"
  echo "Done. Monitor with: arduino-cli monitor -p $PORT -c baudrate=115200"
else
  echo "Compile OK. Flash with: $0 --upload ${PORT:-/dev/ttyUSB0}"
fi
