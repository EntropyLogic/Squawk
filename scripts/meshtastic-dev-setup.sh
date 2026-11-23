#!/usr/bin/env bash
# Provision the official Meshtastic Python client in an isolated venv for the Squawk Messages
# worker. Meshtastic (GPL-3.0-only) is installed per user from PyPI at a pinned version, never
# vendored into this repository (docs/decisions/ADR-009-meshtastic-messaging.md). Idempotent.
# No sudo, no profile edits.
#
#   SQUAWK_MESHTASTIC_HOME   base directory (default: $HOME/.cache/squawk/meshtastic)
#   PYTHON                   interpreter used to create the venv (default: python3, >= 3.9)
set -euo pipefail

VERSION="2.7.11"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOCK="${HERE}/../adapters/meshtastic/requirements.lock"
BASE="${SQUAWK_MESHTASTIC_HOME:-$HOME/.cache/squawk/meshtastic}"
DEST="${BASE}/${VERSION}"
PY="${PYTHON:-python3}"

mkdir -p "${DEST}"
if [ ! -x "${DEST}/venv/bin/python" ]; then
  "${PY}" -m venv "${DEST}/venv"
fi
"${DEST}/venv/bin/python" -m pip install --quiet --disable-pip-version-check --no-input -r "${LOCK}"
"${DEST}/venv/bin/python" -I -c "import meshtastic, meshtastic.serial_interface; from importlib.metadata import version; v = version('meshtastic'); assert v == '${VERSION}', v; print('meshtastic', v)"
echo "${VERSION}" > "${DEST}/SQUAWK_PIN"
echo "ready: ${DEST}/venv/bin/python"
