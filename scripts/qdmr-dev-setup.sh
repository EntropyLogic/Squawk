#!/usr/bin/env bash
# Provision the Squawk QDMR worker environment. QDMR's dmrconf itself is installed
# separately (macOS: `brew install qdmr`; owner-approved 2026-11-20) and is never
# vendored. This script only creates a private venv with hash-pinned PyYAML and
# records which dmrconf will be used. Idempotent. No sudo, no profile edits.
#
#   SQUAWK_QDMR_HOME   base directory (default: $HOME/.cache/squawk/qdmr)
#   PYTHON             interpreter used to create the venv (default: python3)
#   DMRCONF            dmrconf binary (default: first of PATH, /opt/homebrew/bin, /usr/local/bin)
set -euo pipefail

EXPECTED_VERSION="0.15.1"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REQS="${HERE}/../adapters/qdmr/requirements.txt"
BASE="${SQUAWK_QDMR_HOME:-$HOME/.cache/squawk/qdmr}"
PY="${PYTHON:-python3}"

mkdir -p "${BASE}"
if [ ! -x "${BASE}/venv/bin/python" ]; then
  "${PY}" -m venv "${BASE}/venv"
fi
"${BASE}/venv/bin/python" -m pip install --quiet --disable-pip-version-check --no-input \
  --require-hashes --only-binary=:all: -r "${REQS}"

DMR="${DMRCONF:-}"
if [ -z "${DMR}" ]; then
  for c in "$(command -v dmrconf || true)" /opt/homebrew/bin/dmrconf /usr/local/bin/dmrconf; do
    if [ -n "${c}" ] && [ -x "${c}" ]; then DMR="${c}"; break; fi
  done
fi
if [ -z "${DMR}" ]; then
  echo "ERROR: dmrconf not found. Install QDMR (macOS: brew install qdmr) and re-run." >&2
  exit 1
fi
VERSION="$(env -i PATH=/usr/bin:/bin HOME="${BASE}" LANG=en_US.UTF-8 "${DMR}" --version 2>/dev/null | awk '{print $2}' | head -1)"
printf '%s\n%s\n' "${DMR}" "${VERSION}" > "${BASE}/DMRCONF"
if [ "${VERSION}" != "${EXPECTED_VERSION}" ]; then
  echo "WARNING: dmrconf ${VERSION} found; Squawk is tested with ${EXPECTED_VERSION}. The worker will report it as not installed." >&2
fi
echo "SQUAWK_QDMR_HOME=${BASE}"
echo "python:   ${BASE}/venv/bin/python ($("${BASE}/venv/bin/python" -c 'import sys; print(sys.version.split()[0])'))"
echo "pyyaml:   $("${BASE}/venv/bin/python" -c 'import yaml; print(yaml.__version__)')"
echo "dmrconf:  ${DMR} (${VERSION})"
