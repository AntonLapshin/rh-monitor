#!/usr/bin/env python3
"""Shared .env parsing and validation for the RH Monitor scripts.

The repo-root .env is the single source of truth for WiFi credentials,
device ids, bearer tokens, and deployment settings. Cron/scripts import
this module so the firmware header, worker/.dev.vars, and the production
Worker secrets are all derived from one place.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_ENV = REPO_ROOT / ".env"
DEVICE_RE = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")
MIN_TOKEN_LEN = 32
PLACEHOLDER_RE = re.compile(r"^(REPLACE|CHANGEME|your-)", re.IGNORECASE)
SENSOR_MODELS = {"DHT11", "DHT22", "AM2302"}
POWER_MODES = {"always_on", "deep_sleep"}


class EnvError(RuntimeError):
    pass


def parse_env(path: Path) -> dict[str, str]:
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError as exc:
        raise EnvError(
            f"{path} not found; run ./scripts/init-env.sh or copy .env.example"
        ) from exc

    values: dict[str, str] = {}
    for lineno, raw in enumerate(text.splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].lstrip()
        key, sep, value = line.partition("=")
        if not sep:
            raise EnvError(f"{path}:{lineno}: expected KEY=VALUE")
        key = key.strip()
        value = value.strip()

        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            quote = value[0]
            value = value[1:-1]
            if quote == '"':
                value = (
                    value.replace("\\n", "\n")
                    .replace("\\t", "\t")
                    .replace('\\"', '"')
                    .replace("\\\\", "\\")
                )
        values[key] = value
    return values


def load(path: Path | None = None) -> dict[str, str]:
    env_path = Path(os.environ.get("RH_ENV_FILE", path or DEFAULT_ENV)).expanduser().resolve()
    return parse_env(env_path)


def require(values: dict[str, str], key: str) -> str:
    value = values.get(key, "").strip()
    if not value:
        raise EnvError(f"missing {key} in .env")
    return value


def int_value(
    values: dict[str, str],
    key: str,
    default: int,
    low: int,
    high: int,
) -> int:
    raw = values.get(key, "").strip()
    if not raw:
        return default
    try:
        value = int(raw, 10)
    except ValueError as exc:
        raise EnvError(f"{key} must be an integer, got {raw!r}") from exc
    if not low <= value <= high:
        raise EnvError(f"{key} must be between {low} and {high}, got {value}")
    return value


def validate_token(token: str, label: str) -> str:
    token = token.strip()
    if not token:
        raise EnvError(f"missing {label} in .env")
    if PLACEHOLDER_RE.match(token):
        raise EnvError(f"replace the placeholder {label} in .env")
    if len(token) < MIN_TOKEN_LEN:
        raise EnvError(
            f"{label} must be at least {MIN_TOKEN_LEN} characters "
            "(use: openssl rand -hex 24)"
        )
    if any(ch.isspace() for ch in token):
        raise EnvError(f"{label} must not contain whitespace")
    return token


def read_token(values: dict[str, str]) -> str:
    return validate_token(require(values, "RH_READ_TOKEN"), "RH_READ_TOKEN")


def device_ids(values: dict[str, str]) -> list[str]:
    raw = require(values, "RH_DEVICE_IDS")
    ids: list[str] = []
    for part in raw.split(","):
        device_id = part.strip()
        if not device_id:
            continue
        if not DEVICE_RE.match(device_id):
            raise EnvError(
                f"invalid device id {device_id!r} in RH_DEVICE_IDS "
                "(must match ^[a-z][a-z0-9_-]{0,31}$)"
            )
        if device_id in ids:
            raise EnvError(f"duplicate device id {device_id!r} in RH_DEVICE_IDS")
        ids.append(device_id)
    if not ids:
        raise EnvError("RH_DEVICE_IDS is empty")
    return ids


def key_for(device_id: str, prefix: str) -> str:
    return f"{prefix}_{device_id.upper().replace('-', '_')}"


def devices(values: dict[str, str]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    tokens: dict[str, str] = {}
    for device_id in device_ids(values):
        name = require(values, key_for(device_id, "RH_NAME")).strip()
        token = validate_token(
            require(values, key_for(device_id, "RH_TOKEN")),
            key_for(device_id, "RH_TOKEN"),
        )
        if token in tokens:
            raise EnvError(
                f"{key_for(device_id, 'RH_TOKEN')} must differ from "
                f"{tokens[token]}"
            )
        tokens[token] = key_for(device_id, "RH_TOKEN")
        out.append({"id": device_id, "name": name, "token": token})

    read = read_token(values)
    if read in tokens:
        raise EnvError(f"RH_READ_TOKEN must differ from {tokens[read]}")
    return out


def devices_map(values: dict[str, str]) -> dict[str, dict[str, str]]:
    return {
        device["id"]: {"name": device["name"], "token": device["token"]}
        for device in devices(values)
    }


def devices_json(values: dict[str, str], *, pretty: bool = False) -> str:
    mapping = devices_map(values)
    if pretty:
        return json.dumps(mapping, indent=2, sort_keys=True) + "\n"
    return json.dumps(mapping, separators=(",", ":"))


def api_url(values: dict[str, str]) -> str:
    url = require(values, "RH_API_URL")
    if not url.startswith(("https://", "http://")):
        raise EnvError(
            f"RH_API_URL must be a full http(s) URL, got {url!r} "
            "(e.g. https://rh.example.com)"
        )
    return url.rstrip("/")


def sensor_model(values: dict[str, str]) -> str:
    model = values.get("RH_SENSOR_MODEL", "DHT11").strip().upper()
    if model not in SENSOR_MODELS:
        raise EnvError(
            f"RH_SENSOR_MODEL must be one of {', '.join(sorted(SENSOR_MODELS))}, got {model!r}"
        )
    return model


def power_mode(values: dict[str, str]) -> str:
    mode = values.get("RH_POWER_MODE", "always_on").strip().lower()
    if mode not in POWER_MODES:
        raise EnvError(
            f"RH_POWER_MODE must be one of {', '.join(sorted(POWER_MODES))}, got {mode!r}"
        )
    return mode


def wifi(values: dict[str, str]) -> tuple[str, str]:
    ssid = require(values, "WIFI_SSID")
    password = require(values, "WIFI_PASS")
    if ssid.startswith("your-wifi") or password.startswith("your-wifi"):
        raise EnvError("edit WIFI_SSID and WIFI_PASS in .env before flashing")
    return ssid, password
