#!/usr/bin/env python3
"""Regenerates src-tauri/data/nwr-transmitters.csv from NOAA's NWR coverage data.

NOAA Weather Radio data is a work of the US government (public domain). The station
listing pages on weather.gov load it from /source/nwr/JS/ccl-data.js. Download that file
yourself (Squawk never fetches it), then run:

    curl -o /tmp/ccl-data.js https://www.weather.gov/source/nwr/JS/ccl-data.js
    python3 -I scripts/nwr-transmitters.py /tmp/ccl-data.js > src-tauri/data/nwr-transmitters.csv

and update AS_OF in src-tauri/src/sources/nwr.rs to the file's Last-Modified date. The file is
parsed as JSON only; nothing in it is executed.
"""
import csv
import json
import sys

FREQS = {"162.400", "162.425", "162.450", "162.475", "162.500", "162.525", "162.550"}

def main(path):
    text = open(path, encoding="utf-8").read().strip()
    prefix = "var cclData = "
    if not (text.startswith(prefix) and text.endswith(";")):
        sys.exit("unexpected format: expected `var cclData = [...];`")
    rows = []
    for r in json.loads(text[len(prefix):-1]):
        call, freq = r.get("callsign", "").strip(), r.get("freq", "").strip()
        try:
            lat, lon, power = float(r["lat"]), float(r["lon"]), float(r.get("power") or 0)
        except (KeyError, ValueError):
            continue
        if not call or freq not in FREQS or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        clean = lambda s: " ".join(str(s or "").replace(",", " ").replace(chr(34), "").split())[:40]
        rows.append([call, freq, f"{lat:.5f}", f"{lon:.5f}", f"{power:g}", clean(r.get("sitename")), clean(r.get("siteloc")), clean(r.get("sitestate"))[:2]])
    rows.sort()
    out = csv.writer(sys.stdout, lineterminator="\n")
    out.writerow(["callsign", "mhz", "lat", "lon", "power_w", "site", "location", "state"])
    out.writerows(rows)
    print(f"{len(rows)} transmitters", file=sys.stderr)

if __name__ == "__main__":
    main(sys.argv[1])
