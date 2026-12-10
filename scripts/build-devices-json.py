#!/usr/bin/env python3
"""Print the RH_DEVICES JSON (or the read token) from .env.

    ./scripts/build-devices-json.py              # compact JSON to stdout
    ./scripts/build-devices-json.py --pretty
    ./scripts/build-devices-json.py --read-token # for piping to wrangler

The output is a secret: pipe it to wrangler or a file, never echo it.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import envlib


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env", type=Path, default=Path(os.environ.get("RH_ENV_FILE", envlib.DEFAULT_ENV)))
    parser.add_argument("--pretty", action="store_true")
    parser.add_argument("--read-token", action="store_true")
    args = parser.parse_args()

    values = envlib.load(args.env)
    if args.read_token:
        sys.stdout.write(envlib.read_token(values))
    else:
        sys.stdout.write(envlib.devices_json(values, pretty=args.pretty))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except envlib.EnvError as exc:
        print(f"error: {exc}", file=sys.stderr)
        raise SystemExit(1)
