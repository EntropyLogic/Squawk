#!/usr/bin/env bash
# Provision the pinned upstream CHIRP source + an isolated venv for the Squawk
# CHIRP worker. CHIRP is user-provisioned, never vendored into this repository
# (docs/design/CHIRP-WORKER.md, ADR-002). Idempotent. No sudo, no profile edits.
#
#   SQUAWK_CHIRP_HOME   base directory (default: $HOME/.cache/squawk/chirp)
#   PYTHON              interpreter used to create the venv (default: python3)
set -euo pipefail

COMMIT="86e9d31cd34f2caaf2a63e064810e2a9e52b1645"
TARBALL_SHA256="6febc381d65823762fc6d493b75b4d869815ebda38e70d5ece14229d85ba20be"
URL="https://codeload.github.com/kk7ds/chirp/tar.gz/${COMMIT}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REQS="${HERE}/../adapters/chirp/requirements.txt"
BASE="${SQUAWK_CHIRP_HOME:-$HOME/.cache/squawk/chirp}"
DEST="${BASE}/${COMMIT}"
PY="${PYTHON:-python3}"

sha256_of() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else sha256sum "$1" | awk '{print $1}'; fi
}

mkdir -p "${DEST}"
TARBALL="${DEST}/chirp-${COMMIT}.tar.gz"

if [ -f "${DEST}/src/SQUAWK_PIN" ] && [ "$(cat "${DEST}/src/SQUAWK_PIN")" = "${COMMIT}" ]; then
  echo "source: already extracted at ${DEST}/src"
else
  if [ ! -f "${TARBALL}" ] || [ "$(sha256_of "${TARBALL}")" != "${TARBALL_SHA256}" ]; then
    echo "download: ${URL}"
    TMP="${TARBALL}.partial"
    rm -f "${TMP}"
    curl --fail --silent --show-error --location --max-time 300 --proto '=https' --tlsv1.2 -o "${TMP}" "${URL}"
    mv "${TMP}" "${TARBALL}"
  fi
  GOT="$(sha256_of "${TARBALL}")"
  if [ "${GOT}" != "${TARBALL_SHA256}" ]; then
    echo "ERROR: tarball SHA-256 mismatch" >&2
    echo "  expected ${TARBALL_SHA256}" >&2
    echo "  got      ${GOT}" >&2
    rm -f "${TARBALL}"
    exit 1
  fi
  echo "verified: sha256 ${GOT}"
  rm -rf "${DEST}/src.partial" "${DEST}/src"
  mkdir -p "${DEST}/src.partial"
  tar -xzf "${TARBALL}" -C "${DEST}/src.partial" --strip-components=1
  printf '%s' "${COMMIT}" > "${DEST}/src.partial/SQUAWK_PIN"
  mv "${DEST}/src.partial" "${DEST}/src"
  echo "source: extracted to ${DEST}/src"
fi

if [ ! -x "${DEST}/venv/bin/python" ]; then
  "${PY}" -m venv "${DEST}/venv"
fi
"${DEST}/venv/bin/python" -m pip install --quiet --disable-pip-version-check --no-input \
  --require-hashes --only-binary=:all: -r "${REQS}"

echo "SQUAWK_CHIRP_HOME=${BASE}"
echo "chirp source: ${DEST}/src (pin $(cat "${DEST}/src/SQUAWK_PIN"))"
echo "python:       ${DEST}/venv/bin/python ($("${DEST}/venv/bin/python" -c 'import sys; print(sys.version.split()[0])'))"
echo "pyserial:     $("${DEST}/venv/bin/python" -c 'import serial; print(serial.__version__)')"
