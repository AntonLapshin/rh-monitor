# RH Monitor firmware (ESP8266 + DHT11)

Reads temperature and relative humidity and POSTs one JSON reading per interval to the
Cloudflare Worker. The firmware sends **Celsius** only; Fahrenheit is derived server-side.

## Hardware

| DHT11 | NodeMCU / Wemos D1 mini |
|---|---|
| VCC | 3V3 |
| DATA | D2 / GPIO4 (`RH_SENSOR_PIN=4`) |
| GND | GND |

- Use a **10 kΩ pull-up** from DATA to 3V3 if the module does not already include one.
- The ESP8266 is 3.3 V only. Do not power the DHT from 5 V and feed its data pin directly
  into the ESP.
- DHT11 accuracy is roughly ±2 °C / ±5 %RH. Treat readings as comfort indicators, not
  lab measurements.
- Deep sleep requires a wire from **D0 (GPIO16) to RST**. Without it, leave
  `RH_POWER_MODE=always_on` (the default).

## Configuration

All deployment values come from the repo-root `.env`:

```bash
cd ..
$EDITOR .env                 # WIFI_SSID, WIFI_PASS, RH_API_URL, device names
make secrets DEVICE=garage   # writes firmware/src/secrets.h (mode 0600)
```

`secrets.h` is generated and gitignored. `config.h` supplies `#ifndef` defaults so the
project still compiles without it (but a board built that way cannot join WiFi).

Relevant `.env` keys:

| Key | Meaning |
|---|---|
| `RH_API_URL` | `https://rh.example.com` (or `http://localhost:8787` for LAN dev) |
| `RH_INTERVAL_SECONDS` | 10–3600, default 60 |
| `RH_SENSOR_PIN` | Default 4 (D2 / GPIO4) |
| `RH_SENSOR_MODEL` | `DHT11`, `DHT22`, or `AM2302` |
| `RH_POWER_MODE` | `always_on` or `deep_sleep` |
| `RH_HTTP_TIMEOUT_MS` | HTTP timeout, default 10000 |
| `RH_DEBUG` | `1` enables info logs, `0` silences them |

## Build and flash

### PlatformIO (preferred)

Install the `pio` CLI once. From the repo root, `make setup` (or `make pio-install`)
installs it automatically via `uv`, `pipx`, or a private venv:

```bash
make pio-install
```

To install it manually instead:

```bash
uv tool install platformio     # or: pipx install platformio
# python3 -m pip install --user platformio   # fallback; may be blocked by PEP 668
```

Then compile and flash:

```bash
cd firmware
pio run                       # compile
pio run -t upload             # flash (auto-detected port)
pio device monitor -b 115200  # serial log
```

or from the repo root:

```bash
make build DEVICE=garage
make upload DEVICE=garage          # auto-detects the serial port
make monitor
make ports                         # show attached USB serial ports
```

`PORT` is optional (`PORT=/dev/ttyUSB0` forces a specific device). The Makefile prefers
`/dev/serial/by-id/*` and otherwise uses the first `ttyUSB*`/`ttyACM*`/`ttyCH343USB*`
port. If nothing is attached it stops with a hardware checklist rather than an esptool
traceback.

`make build`/`upload`/`monitor` install PlatformIO automatically if `pio` is missing.
On a machine that only runs the Worker/web app, skip it during setup with
`SKIP_PIO=1 make setup`.

### arduino-cli

```bash
arduino-cli core install esp8266:esp8266
arduino-cli lib install "DHT sensor library" ArduinoJson

./build-arduino-cli.sh --device garage --upload /dev/ttyUSB0
```

The wrapper copies the `.cpp`/`.h` sources into a temporary sketch directory because
`arduino-cli` expects a `.ino` entry point.

Serial runs at **115200** baud.

## Behavior

- Boot banner shows firmware version, device id, API host, interval, and power mode.
- First reading is sent about 5 s after boot (immediately if WiFi setup already took
  longer); later readings use a fixed cadence (`lastSend += interval`) so a slow POST
  does not shift the schedule.
- On each interval: read DHT up to 3 times (2 s apart), validate the range, then POST.
- `reading_id` is `<device-id>-<boot-tag>-<counter>`, where the boot tag is a random
  32-bit value and the counter increments per attempted reading. Retries reuse the same
  id, so the Durable Object stores at most one row.
- Success (`200`/`201`) clears the pending reading. `200` with `"duplicate": true` means
  the original POST committed and the retry was harmless.
- Failures:
  - `400`: log the response and drop the reading.
  - `401`/`403`: auth error; back off 60 s (a read token was probably flashed).
  - `429`: rate limited; back off 60 s.
  - `5xx` / timeout / TLS / DNS: retry with 5/10/20/30 s backoff, then drop the reading.
  - DHT `NaN` or out-of-range: retry the sensor; skip the interval if it stays bad.
- Always-on mode keeps WiFi associated; the loop only reconnects when needed.

### Deep sleep (optional)

Set `RH_POWER_MODE=deep_sleep` **and** wire D0 to RST. Each wake connects from scratch,
sends, and sleeps for the configured interval (30 s after a failure). v1 does not persist
pending readings across sleep, so a failed reading is lost. Do not enable deep sleep on a
board without the D0→RST jumper; the firmware logs an error and continues running.

## TLS tradeoff

`net.cpp` uses `WiFiClientSecure::setInsecure()`. TLS traffic is encrypted, but the
certificate chain is **not verified**, so an active network attacker could impersonate
the API and capture the device token. ESP8266 RAM is tight and Cloudflare rotates
certificates, which makes pinning fragile. Future work: bundle the ISRG/Cloudflare root
and use `setTrustAnchors()`/`setCACert()`, or move to an ESP32.

If handshakes fail with memory errors, the firmware already sets
`setBufferSizes(1024, 1024)`. If the board still cannot sustain TLS, an ESP32 is the
pragmatic upgrade.

## Troubleshooting

| Symptom | Check |
|---|---|
| `make upload` says no serial device / port does not exist | Use a USB **data** cable (charge-only cables create no `/dev/ttyUSB*`), try another port, check `make ports` and `sudo dmesg \| tail` for `ch341-uart` |
| No serial output | Correct port, 115200 baud, USB **data** cable, `RH_DEBUG=1` |
| `missing secrets.h values` | Run `make secrets DEVICE=<id>` and re-flash |
| WiFi timeout | 2.4 GHz SSID only; guest networks often isolate clients |
| `401` auth rejected | Token in `secrets.h` does not match `worker/.dev.vars` / production secret |
| `403` | A read token was flashed instead of the device token |
| `429` | Interval too short; the Worker allows 120 readings/minute/device |
| `400 validation` | Temperature/humidity out of range or malformed payload |
| TLS/heap errors | ESP8266 TLS is memory-hungry; power-cycle and retry, or move to an ESP32 |
| DHT always `NaN` | Loose data wire, missing pull-up, or >1 Hz reads; power-cycle |
| Deep sleep never wakes | D0 is not wired to RST |
