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
"""
import importlib.util
import json
import os
import shutil

PROBE_VERSION = 2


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
    chirpc = shutil.which("chirpc")
    status = {
        "adapter": "chirp",
        "probe_version": PROBE_VERSION,
        "installed": upstream,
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
