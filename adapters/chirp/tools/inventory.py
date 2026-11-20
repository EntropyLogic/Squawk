#!/usr/bin/env python3
"""Dev tool: inventory every driver in the pinned CHIRP tree for the coverage sweep.

Run with the CHIRP venv created by scripts/chirp-dev-setup.sh, e.g.:
  $H/venv/bin/python -I -B adapters/chirp/tools/inventory.py --chirp-src $H/src --out docs/compatibility/chirp-inventory-<pin>.json

For each model id: clone/live mode, sub-devices, whether an upstream test image exists,
and (for imageless clone models) a sibling model whose image shares the driver code
(nearest registered ancestor class, else same module + memory size). Read-only; no
ports, no network (socket guard), CHIRP config in a private temp dir.
"""
import argparse, json, os, socket, sys, tempfile

def _blocked(*a, **k):
    raise PermissionError("network disabled")
socket.socket = _blocked  # type: ignore[assignment]
socket.create_connection = _blocked

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--chirp-src", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    os.environ["CHIRP_TESTENV"] = "1"
    sys.path.insert(0, a.chirp_src)
    import builtins
    if not hasattr(builtins, "_"):
        builtins._ = lambda t: t
    from chirp import platform as plat
    plat.get_platform(basepath=tempfile.mkdtemp(prefix="squawk-inv-"))
    from chirp import directory, chirp_common
    directory.import_drivers()
    pin = open(os.path.join(a.chirp_src, "SQUAWK_PIN")).read().strip()
    images = {os.path.splitext(i)[0] for i in os.listdir(os.path.join(a.chirp_src, "tests", "images")) if i.endswith(".img")}
    cls_to_id = {}
    for mid, cls in directory.DRV_TO_RADIO.items():
        cls_to_id.setdefault(cls, mid)
    models = []
    for mid, cls in sorted(directory.DRV_TO_RADIO.items()):
        clone = issubclass(cls, chirp_common.CloneModeRadio)
        live = issubclass(cls, chirp_common.LiveRadio)
        subdev = None
        if clone:
            try:
                subdev = bool(cls(None).get_features().has_sub_devices)
            except Exception:
                subdev = None
        sibling = None
        if clone and mid not in images:
            for anc in cls.__mro__[1:]:
                aid = cls_to_id.get(anc)
                if aid and aid in images:
                    sibling = aid
                    break
            if sibling is None:
                for oid, ocls in sorted(directory.DRV_TO_RADIO.items()):
                    if oid in images and ocls.__module__ == cls.__module__ and getattr(ocls, "_memsize", None) == getattr(cls, "_memsize", object()):
                        sibling = oid
                        break
        kind = "clone" if clone else "live" if live else "other"
        models.append({"id": mid, "vendor": cls.VENDOR, "model": cls.MODEL, "variant": getattr(cls, "VARIANT", "") or "",
                       "kind": kind, "subDevices": subdev, "image": mid in images, "siblingImage": sibling})
    doc = {"chirpPin": pin, "generatedBy": "adapters/chirp/tools/inventory.py", "models": models,
           "summary": {"total": len(models), "clone": sum(m["kind"] == "clone" for m in models), "live": sum(m["kind"] == "live" for m in models),
                       "other": sum(m["kind"] == "other" for m in models), "cloneWithImage": sum(m["kind"] == "clone" and m["image"] for m in models),
                       "cloneWithSiblingImage": sum(m["kind"] == "clone" and bool(m["siblingImage"]) for m in models),
                       "cloneUntestableOffline": sum(m["kind"] == "clone" and not m["image"] and not m["siblingImage"] for m in models),
                       "subDevices": sum(1 for m in models if m["subDevices"])}}
    with open(a.out, "w") as fh:
        json.dump(doc, fh, indent=1)
        fh.write("\n")
    print(json.dumps(doc["summary"]))

if __name__ == "__main__":
    main()
