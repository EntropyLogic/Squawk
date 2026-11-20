#!/usr/bin/env python3
"""Read-only CHIRP dependency probe (Phase 0).

Never imports or executes CHIRP and never touches hardware. Evidence for each
restriction is recorded in docs/evidence/phase-0/spikes/chirp.md:

* Executing ``chirpc`` is unsafe for a probe: when stdin is not a TTY, CHIRP's
  logger redirects stdout/stderr into ``$HOME/.chirp/debug.log`` (overwriting it).
  Importing the ``chirp`` package also creates ``$HOME/.chirp``.
* The PyPI distribution named ``chirp`` is an unrelated project, so a bare
  ``find_spec("chirp")`` is not proof that CHIRP (kk7ds) is installed. We check the
  package layout on disk instead (``chirp_common.py`` + ``drivers/``) without
  executing any of its code.

Phase 1: also reports the Squawk-managed setup created by scripts/chirp-dev-setup.sh
(``$SQUAWK_CHIRP_HOME/<pinned commit>/{src,venv}``) by checking files only. The probe
never runs the venv interpreter or the worker.
"""
import importlib.util
import json
import os
import shutil

PROBE_VERSION = 3
PINNED_COMMIT = "86e9d31cd34f2caaf2a63e064810e2a9e52b1645"


def locate_squawk_setup():
    """Inspect the setup directory by file presence only (no execution)."""
    base = os.environ.get("SQUAWK_CHIRP_HOME") or os.path.join(os.path.expanduser("~"), ".cache", "squawk", "chirp")
    root = os.path.join(base, PINNED_COMMIT)
    src = os.path.join(root, "src")
    pin = None
    pin_file = os.path.join(src, "SQUAWK_PIN")
    if os.path.isfile(pin_file):
        with open(pin_file, encoding="ascii", errors="replace") as fh:
            pin = fh.read(64).strip()
    layout = os.path.isfile(os.path.join(src, "chirp", "chirp_common.py")) and os.path.isdir(os.path.join(src, "chirp", "drivers"))
    python = os.path.join(root, "venv", "Scripts" if os.name == "nt" else "bin", "python.exe" if os.name == "nt" else "python")
    return {
        "present": bool(layout and pin == PINNED_COMMIT),
        "pin": pin,
        "pin_matches": pin == PINNED_COMMIT,
        "source_layout_ok": layout,
        "worker_python_present": os.path.isfile(python),
    }


def locate_chirp_package():
    """Return (found, is_upstream_chirp, path) without executing the package."""
    try:
        spec = importlib.util.find_spec("chirp")  # top-level find_spec does not run __init__
    except (ImportError, ValueError):
        return False, False, None
    if spec is None or not spec.submodule_search_locations:
        return spec is not None, False, None
    for location in spec.submodule_search_locations:
        has_common = os.path.isfile(os.path.join(location, "chirp_common.py"))
        has_drivers = os.path.isdir(os.path.join(location, "drivers"))
        if has_common and has_drivers:
            return True, True, location
    return True, False, None


def main():
    found, upstream, path = locate_chirp_package()
    setup = locate_squawk_setup()
    chirpc = shutil.which("chirpc")
    status = {
        "adapter": "chirp",
        "probe_version": PROBE_VERSION,
        "installed": upstream or setup["present"],
        "squawk_setup": setup,
        "python_package_named_chirp_found": found,
        "is_upstream_kk7ds_chirp": upstream,
        "package_path_present": path is not None,
        "chirpc_on_path": chirpc is not None,
        "chirpc_executed": False,
        "version": None,
        "version_note": "Not read: executing chirpc/importing chirp has side effects; see probe docstring.",
        "hardware_write_enabled": False,
        "safe_probe": True,
    }
    print(json.dumps(status, indent=2))


if __name__ == "__main__":
    main()
