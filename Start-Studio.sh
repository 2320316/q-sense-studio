#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -x .venv/bin/python ]; then
  if ! command -v python3 >/dev/null 2>&1; then
    echo "Install Python 3.11 or newer and retry." >&2
    exit 1
  fi
  if ! python3 -m venv .venv; then
    echo "Failed to create .venv. On Debian/Ubuntu install python3-venv and retry." >&2
    exit 1
  fi
fi

req_hash="$(.venv/bin/python -c 'import hashlib, pathlib; print(hashlib.sha256(pathlib.Path("requirements.txt").read_bytes()).hexdigest())')"
marker_hash=""
if [ -f .venv/qs-requirements.sha256 ]; then
  marker_hash="$(cat .venv/qs-requirements.sha256)"
fi

if [ "$req_hash" != "$marker_hash" ]; then
  .venv/bin/python -m pip install -r requirements.txt
  printf '%s' "$req_hash" > .venv/qs-requirements.sha256
fi

exec .venv/bin/python start.py "$@"
