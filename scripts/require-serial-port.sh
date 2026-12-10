#!/usr/bin/env bash
# Resolve (and validate) the USB serial port used by `make upload` / `make monitor`.
#
#   ./scripts/require-serial-port.sh              # auto-detect; print the port
#   ./scripts/require-serial-port.sh /dev/ttyUSB1 # validate an explicit port
#   ./scripts/require-serial-port.sh --list       # list every candidate port
#
# Exits non-zero with a hardware checklist when there is no usable port, so a
# charge-only cable / failed USB enumeration is reported directly instead of
# surfacing as an esptool traceback ("could not open port /dev/ttyUSB0").
set -euo pipefail

list_ports() {
  local p
  # Prefer stable /dev/serial/by-id links: they survive ttyUSB renumbering and
  # are unambiguous when several adapters are attached.
  for p in /dev/serial/by-id/*; do
    if [ -e "$p" ]; then printf '%s\n' "$p"; fi
  done
  # CH340/CP210x/FTDI -> ttyUSB*, native-USB MCUs -> ttyACM*,
  # newer WCH bridges (CH343/CH9102) -> ttyCH343USB*.
  for p in /dev/ttyUSB* /dev/ttyACM* /dev/ttyCH343USB*; do
    if [ -e "$p" ]; then printf '%s\n' "$p"; fi
  done
  return 0
}

ports="$(list_ports)"

if [ "${1:-}" = "--list" ]; then
  if [ -n "$ports" ]; then
    printf '%s\n' "$ports"
    exit 0
  fi
  echo "No USB serial devices attached." >&2
  exit 1
fi

want="${1:-}"

if [ -n "$want" ]; then
  if [ -e "$want" ]; then
    printf '%s\n' "$want"
    exit 0
  fi
  echo "Serial port '$want' does not exist." >&2
elif [ -n "$ports" ]; then
  printf '%s\n' "$ports" | head -n 1
  exit 0
else
  echo "No USB serial device detected." >&2
fi

cat >&2 <<'EOF'

The board is not enumerating as a serial device, so there is nothing to flash.
Check these in order:

  1. Cable: use a USB *data* cable. Charge-only cables still power the board but
     never create /dev/ttyUSB* — this is the most common cause.
  2. Port: try another USB port, preferably one directly on the machine.
  3. Kernel log: after replugging, `sudo dmesg | tail` should show
     "ch341-uart converter now attached to ttyUSB0" (CH340 boards). If there are
     no new USB lines at all, the host never saw the device.
  4. USB bridge: `lsusb | grep -Ei '1a86|10c4|0403|303a'`
     (1a86 = CH340/CH343, 10c4 = CP210x, 0403 = FTDI, 303a = Espressif).
  5. Permissions: `ls -l /dev/ttyUSB0`; your user must be in the port's group
     (uucp on Arch/Omarchy, dialout on Debian/Ubuntu).
  6. Close anything else holding the port (screen, minicom, an open `make monitor`).

Once the port appears:
  make upload DEVICE=... PORT=/dev/ttyUSB0
  make ports
EOF
exit 1
