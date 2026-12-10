#!/usr/bin/env bash
# Install PlatformIO's `pio` CLI, which `make build`/`upload`/`monitor` use.
#
#   ./scripts/install-pio.sh           # install if missing (idempotent)
#
# Prefers an isolated install via uv or pipx. Falls back to a private venv in
# ~/.local/share/platformio when neither is available, so it never touches the
# system Python packages.
set -euo pipefail

if command -v pio >/dev/null 2>&1; then
  echo "PlatformIO already installed: $(pio --version | head -n 1)"
  exit 0
fi

if command -v uv >/dev/null 2>&1; then
  echo "Installing PlatformIO with uv..."
  uv tool install platformio
elif command -v pipx >/dev/null 2>&1; then
  echo "Installing PlatformIO with pipx..."
  pipx install platformio
elif python3 -m venv --help >/dev/null 2>&1; then
  venv="${XDG_DATA_HOME:-$HOME/.local/share}/platformio"
  echo "Installing PlatformIO into $venv..."
  python3 -m venv "$venv"
  "$venv/bin/python" -m pip install --upgrade pip >/dev/null
  "$venv/bin/python" -m pip install platformio
  mkdir -p "$HOME/.local/bin"
  ln -sf "$venv/bin/pio" "$HOME/.local/bin/pio"
  echo "Installed pio at $HOME/.local/bin/pio"
else
  echo "Could not install PlatformIO automatically." >&2
  echo "Install uv (https://docs.astral.sh/uv/) or pipx, then rerun:" >&2
  echo "  uv tool install platformio" >&2
  echo "  # or: pipx install platformio" >&2
  exit 1
fi

if ! command -v pio >/dev/null 2>&1; then
  echo "PlatformIO was installed, but 'pio' is not on PATH." >&2
  echo "Add the tool executable directory to PATH, then rerun 'make setup'." >&2
  echo "  uv tool update-shell   # or: pipx ensurepath" >&2
  exit 1
fi

echo "Installed: $(pio --version | head -n 1)"
