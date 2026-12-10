#!/usr/bin/env python3
"""Post synthetic readings for local web/Worker development.

    ./scripts/simulate.py --device garage --interval 5
    ./scripts/simulate.py --device garage --count 1
    ./scripts/simulate.py --url http://localhost:8787 --interval 10

Uses the device token from .env, exactly like the firmware. This is the
fastest way to iterate on the chart without flashing hardware.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import secrets
import signal
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import envlib


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env", type=Path, default=Path(os.environ.get("RH_ENV_FILE", envlib.DEFAULT_ENV)))
    parser.add_argument("--url", default=None, help="API base URL (default RH_API_URL)")
    parser.add_argument("--device", default=None, help="device id (default first in RH_DEVICE_IDS)")
    parser.add_argument("--interval", type=float, default=None, help="seconds between posts")
    parser.add_argument("--count", type=int, default=0, help="number of posts, 0 = forever")
    parser.add_argument("--sensor", default=None)
    parser.add_argument("--base-temp", type=float, default=21.0)
    parser.add_argument("--base-humidity", type=float, default=46.0)
    args = parser.parse_args()

    values = envlib.load(args.env)
    devices = envlib.devices(values)
    device_id = args.device or devices[0]["id"]
    selected = next((d for d in devices if d["id"] == device_id), None)
    if selected is None:
        raise envlib.EnvError(f"unknown device {device_id!r}; configured: {', '.join(d['id'] for d in devices)}")

    url = (args.url or envlib.api_url(values)).rstrip("/")
    interval = args.interval if args.interval is not None else envlib.int_value(
        values, "RH_INTERVAL_SECONDS", 60, 1, 86400
    )
    sensor = args.sensor or envlib.sensor_model(values)
    # The API accepts 10..3600. Report the real cadence so presence and the
    # "expected interval" shown by /devices match what the simulator does.
    reported_interval = max(10, min(3600, int(round(interval))))
    boot = secrets.token_hex(4)
    counter = 0
    stopped = False

    def stop(_signum, _frame):
        nonlocal stopped
        stopped = True

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)

    print(f"simulating device={device_id} url={url} interval={interval}s (Ctrl+C to stop)", flush=True)

    while not stopped and (args.count == 0 or counter < args.count):
        counter += 1
        phase = time.time() / 900.0
        temp = args.base_temp + 2.5 * math.sin(phase) + random.uniform(-0.35, 0.35)
        humidity = args.base_humidity + 8.0 * math.sin(phase + 1.2) + random.uniform(-1.2, 1.2)
        humidity = max(0.0, min(100.0, humidity))
        body = {
            "reading_id": f"{device_id}-{boot}-{counter}",
            "temperature_c": round(temp, 2),
            "humidity": round(humidity, 2),
            "sensor": sensor,
            "interval_s": reported_interval,
            "rssi": random.randint(-78, -51),
            "fw": "sim-1.0.0",
        }
        req = urllib.request.Request(
            f"{url}/api/v1/readings",
            data=json.dumps(body).encode("utf-8"),
            method="POST",
            headers={
                "Authorization": f"Bearer {selected['token']}",
                "Content-Type": "application/json",
                "User-Agent": "rh-monitor-simulator/1.0",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as res:
                payload = res.read().decode("utf-8", "replace")
                try:
                    data = json.loads(payload)
                except json.JSONDecodeError:
                    data = {}
                duplicate = " duplicate" if data.get("duplicate") else ""
                print(
                    f"[{counter}] {res.status} {body['temperature_c']:.2f}C "
                    f"{body['humidity']:.2f}%{duplicate}",
                    flush=True,
                )
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:300]
            print(f"[{counter}] HTTP {exc.code}: {detail}", file=sys.stderr, flush=True)
            if exc.code in (401, 403):
                return 1
            if exc.code == 429:
                time.sleep(60)
        except (urllib.error.URLError, TimeoutError) as exc:
            print(f"[{counter}] network error: {exc}", file=sys.stderr, flush=True)

        if args.count == 0 or counter < args.count:
            deadline = time.time() + interval
            while not stopped and time.time() < deadline:
                time.sleep(min(0.25, max(0.0, deadline - time.time())))

    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except envlib.EnvError as exc:
        print(f"error: {exc}", file=sys.stderr)
        raise SystemExit(1)
