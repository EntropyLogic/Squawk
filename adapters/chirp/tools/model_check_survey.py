#!/usr/bin/env python3
"""Survey of the wrong-model rule over CHIRP's test images (docs/compatibility/MODEL-CHECK.md).

Usage (pinned CHIRP from scripts/chirp-dev-setup.sh):
  HOME=$(mktemp -d) CHIRP_TESTENV=1 ~/.cache/squawk/chirp/<pin>/venv/bin/python -I -B \
      adapters/chirp/tools/model_check_survey.py ~/.cache/squawk/chirp/<pin>/src
Offline: reads CHIRP's own test images only. Mirrors Worker._model_conflict in chirp_worker.py.
"""
import os, sys, json, inspect
chirp_src = sys.argv[1]
sys.path.insert(0, chirp_src)
from chirp import directory, chirp_common
directory.import_drivers()
imgdir = os.path.join(chirp_src, 'tests', 'images')
DEFAULTS = {getattr(chirp_common.FileBackedRadio, 'match_model', None), getattr(chirp_common.CloneModeRadio, 'match_model', None)}
def own_detector(cls):
    fn = getattr(cls.match_model, '__func__', cls.match_model)
    return fn not in {getattr(d, '__func__', d) for d in DEFAULTS if d}
def claims(data, path):
    out = []
    for mid, cls in directory.DRV_TO_RADIO.items():
        try:
            if cls.match_model(data, path): out.append(mid)
        except Exception: pass
    return out
def refuse(expected, data, path, c):
    ecls = directory.DRV_TO_RADIO[expected]
    if expected in c or not c: return None
    try:
        if not own_detector(ecls): return None
    except Exception: return None
    others = [m for m in c if not issubclass(ecls, directory.DRV_TO_RADIO[m])]
    return others or None
files = sorted(f for f in os.listdir(imgdir) if f.endswith('.img'))
false_rej, imgs, caught, pairs = [], 0, 0, 0
cache = {}
for f in files:
    own = f[:-4]
    if own not in directory.DRV_TO_RADIO: continue
    path = os.path.join(imgdir, f)
    raw = open(path, 'rb').read().split(b'\x00\xffchirp\xeeimg\x00\x01')[0]
    c = claims(raw, path); cache[own] = (raw, path, c); imgs += 1
    if refuse(own, raw, path, c): false_rej.append((own, c[:3]))
# detection: misfile each image as another model from the same vendor
for own, (raw, path, c) in cache.items():
    vendor = directory.DRV_TO_RADIO[own].VENDOR
    for e, ecls in directory.DRV_TO_RADIO.items():
        if e == own or ecls.VENDOR != vendor: continue
        pairs += 1
        if refuse(e, raw, path, c): caught += 1
print(json.dumps({"images": imgs, "false_rejections": len(false_rej), "same_vendor_misfiles": pairs, "misfiles_caught": caught}))
for r in false_rej: print("  false rejection:", r)
r = cache.get('Baofeng_BF-F8HP')
if r: print("BF-F8HP test image chosen as UV-5R ->", refuse('Baofeng_UV-5R', *r))
