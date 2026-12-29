#!/usr/bin/env python3
"""Checks Squawk's "best NOAA channel" choice against NOAA's own county coverage.

For each sample city (a county seat), the transmitter Squawk would pick (the same scoring as
src-tauri/src/sources/nwr.rs: distance / (65 km x sqrt(power / 1000 W))) should be one NOAA
lists as covering that county. Uses the same ccl-data.js as nwr-transmitters.py:

    python3 -I scripts/nwr-check.py /tmp/ccl-data.js
"""
import json
import math
import sys

CITIES = {  # name: ((lat, lon), county SAME code)
    "Springfield IL": ((39.80, -89.65), "017167"), "Denver CO": ((39.74, -104.99), "008031"), "Lincoln NE": ((40.81, -96.70), "031109"),
    "Austin TX": ((30.27, -97.74), "048453"), "Portland OR": ((45.52, -122.68), "041051"), "Boise ID": ((43.62, -116.20), "016001"),
    "Nashville TN": ((36.16, -86.78), "047037"), "Albany NY": ((42.65, -73.76), "036001"), "Des Moines IA": ((41.59, -93.62), "019153"),
    "Tulsa OK": ((36.15, -95.99), "040143"), "Atlanta GA": ((33.75, -84.39), "013121"), "Phoenix AZ": ((33.45, -112.07), "004013"),
}

def haversine(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371.0088 * math.asin(math.sqrt(h))

def main(path):
    text = open(path, encoding="utf-8").read().strip()
    data = [r for r in json.loads(text[len("var cclData = "):-1]) if r.get("callsign") and r.get("lat")]
    ok = 0
    for name, (at, same) in CITIES.items():
        score = lambda r: haversine(at, (float(r["lat"]), float(r["lon"]))) / (65 * math.sqrt(max(float(r["power"] or 0), 10) / 1000))
        best = min(data, key=score)
        covers = {r["callsign"] for r in data if any(c["same"] == same for c in r["counties"])}
        ok += best["callsign"] in covers
        print(f"{name:15} {best['callsign']:7} {best['freq']}  covers the county: {best['callsign'] in covers}")
    print(f"{ok}/{len(CITIES)}")
    sys.exit(0 if ok == len(CITIES) else 1)

if __name__ == "__main__":
    main(sys.argv[1])
