#!/usr/bin/env python3
"""Dev tool: merge the CHIRP inventory and sweep results into the published coverage matrix.

  python3 adapters/chirp/tools/coverage_report.py \
      --inventory docs/compatibility/chirp-inventory-86e9d31.json \
      --sweep <image sweep JSON from the Rust chirp_coverage_sweep test (SQUAWK_COVERAGE_OUT)> \
      --live  <live sweep JSON from test_chirp_worker.LiveDriversOfflineSweep (SQUAWK_LIVE_OUT)> \
      --out-json docs/compatibility/chirp-coverage-86e9d31.json --out-md docs/compatibility/CHIRP-COVERAGE.md

Standard library only. "Offline" means no radio hardware was involved.
"""
import argparse
import collections
import json

BAD = ("FAIL", "ERROR")


def is_bad(v):
    return isinstance(v, str) and (v.startswith("FAIL") or v == "ERROR")


def rx_label(v):
    if v in (None, "n/a"):
        return "n/a (no TX memory in test data)"
    if v == "ok":
        return "supported"
    if v == "blocked-correctly":
        return "not supported by radio (blocked)"
    if "fixed by radio" in v:
        return "blocked on regulated channels (fixed by radio)"
    if "caught by verification" in v:
        return "driver does not store it (Squawk verification blocks)"
    if v == "blocked-by-driver-validation":
        return "blocked by CHIRP validation of test data"
    return v


def classify_image(row):
    if row.get("stage") == "inconclusive-sibling-layout":
        return "inconclusive", "sibling image does not load with this driver class"
    if row.get("stage"):
        return "FAIL", "import failed: %s" % row.get("error")
    bad = [k for k in ("noop", "rename", "rxOnly", "export") if is_bad(row.get(k))]
    if bad:
        if row.get("viaSibling"):
            return "inconclusive", "sibling data does not fit this model (%s)" % ", ".join(bad)
        return "FAIL", "stages failing: %s" % ", ".join(bad)
    notes = []
    if row.get("rename") == "gap-sub-device-editing":
        return "partial", "sub-device radio: import/backup/export work; editing memories through sub-devices is not supported yet"
    if row.get("rename") == "blocked-by-driver-validation":
        notes.append("rename of the test image's first memory blocked by CHIRP validation of that memory")
    if row.get("unmapped"):
        notes.append("%d memories kept but not editable (%s)" % (row["unmapped"], "; ".join(row.get("unmappedReasons", [])[:2])))
    status = "offline-verified-sibling" if row.get("viaSibling") else "offline-verified"
    return status, "; ".join(notes)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--inventory", required=True)
    ap.add_argument("--sweep", required=True)
    ap.add_argument("--live", required=True)
    ap.add_argument("--out-json", required=True)
    ap.add_argument("--out-md", required=True)
    a = ap.parse_args()
    inv = json.load(open(a.inventory))
    sweep = {r["model"]: r for r in json.load(open(a.sweep))}
    live = json.load(open(a.live))
    live_results, live_problems = live["results"], {p[0]: p for p in live["problems"]}
    out = []
    for m in inv["models"]:
        mid, kind = m["id"], m["kind"]
        rec = {"id": mid, "vendor": m["vendor"], "model": m["model"], "variant": m["variant"], "kind": kind}
        if kind == "clone" or (kind == "other" and mid in sweep):
            row = sweep.get(mid)
            if row is None:
                rec.update(status="untestable-offline", detail="no upstream test image and no sibling image sharing its driver",
                           rxOnly=None, evidence=None)
            else:
                status, detail = classify_image(row)
                rec.update(status=status, detail=detail, rxOnly=rx_label(row.get("rxOnly")) if status.startswith("offline") else None,
                           evidence=("sibling " + row["image"]) if row.get("viaSibling") else row["image"], channels=row.get("channels"))
            rec["serialRead"] = "clone-mode download (CHIRP driver); unverified on hardware" if kind == "clone" else "file-based; no serial read"
        elif kind == "live":
            r = live_results.get(mid)
            if mid in live_problems or r is None:
                rec.update(status="FAIL", detail=str(live_problems.get(mid)), rxOnly=None)
            else:
                blocked = str(r.get("rename", "")).startswith("blocked")
                rec.update(status="live-offline-verified",
                           detail=("synthetic snapshot edit blocked: " + r["rename"][9:]) if blocked else "synthetic snapshot: decode, verified rename, CSV export",
                           rxOnly=None)
            rec["serialRead"] = ("emulated over pty (Kenwood live protocol); unverified on hardware" if mid == "Kenwood_TM-V71"
                                 else "memory-by-memory read via CHIRP driver; not emulated; unverified on hardware")
        else:
            rec.update(status="file-format", detail="CHIRP file format; " + ("exercised by the live CSV export tests" if mid == "Generic_CSV" else "not exercised"),
                       rxOnly=None, serialRead="n/a")
        out.append(rec)
    counts = collections.Counter(r["status"] for r in out)
    doc = {"chirpPin": inv["chirpPin"], "squawkVerifiedOnHardware": 0, "counts": dict(counts), "models": out}
    with open(a.out_json, "w") as fh:
        json.dump(doc, fh, indent=1)
        fh.write("\n")

    order = ["offline-verified", "offline-verified-sibling", "live-offline-verified", "partial", "inconclusive",
             "untestable-offline", "file-format", "FAIL"]
    titles = {
        "offline-verified": "Offline-verified with the radio's own upstream test image",
        "offline-verified-sibling": "Offline-verified using a sibling driver's image (same driver code)",
        "live-offline-verified": "Live-mode radios: snapshot path verified offline",
        "partial": "Partial (works with limitations)",
        "inconclusive": "Inconclusive (sibling data does not fit this model)",
        "untestable-offline": "Not testable offline",
        "file-format": "CHIRP file formats (not radios)",
        "FAIL": "Failing (Squawk bug: must be zero)",
    }
    lines = [
        "# CHIRP radio coverage in Squawk",
        "",
        "Generated by `adapters/chirp/tools/coverage_report.py` from the pinned CHIRP inventory and the sweeps "
        "(CHIRP `%s`). **No radio has been verified on hardware with Squawk (0 models).** "
        "\"Offline-verified\" means Squawk's full pipeline ran against CHIRP's real driver code with upstream test data: "
        "identify → import with immutable backup → decode → strict profile validation → no-op preview → "
        "one-memory edit verified by an independent re-decode → receive-only edit → export reloads as the same model. "
        "It does **not** prove the serial protocol works with a physical radio: that remains CHIRP's code plus "
        "`docs/design/PHYSICAL-TEST-PROTOCOL.md`." % inv["chirpPin"][:7],
        "",
        "| Status | Models |",
        "|---|---|",
    ]
    for st in order:
        if counts.get(st):
            lines.append("| %s | %d |" % (titles[st], counts[st]))
    lines.append("| **Total CHIRP drivers** | **%d** |" % len(out))
    lines += ["", "## By status", ""]
    for st in order:
        group = [r for r in out if r["status"] == st]
        if not group:
            continue
        lines += ["### %s (%d)" % (titles[st], len(group)), ""]
        if st in ("offline-verified", "offline-verified-sibling", "live-offline-verified"):
            by_vendor = collections.defaultdict(list)
            for r in group:
                by_vendor[r["vendor"]].append(r["model"] + (" (%s)" % r["variant"] if r["variant"] else ""))
            for vendor in sorted(by_vendor):
                lines.append("- **%s:** %s" % (vendor, ", ".join(sorted(by_vendor[vendor]))))
        else:
            for r in group:
                lines.append("- `%s`: %s" % (r["id"], r.get("detail") or ""))
        lines.append("")
    notes = [r for r in out if r["status"].startswith("offline") and r.get("detail")]
    if notes:
        lines += ["## Notes on verified models", ""]
        for r in notes:
            lines.append("- `%s`: %s" % (r["id"], r["detail"]))
        lines.append("")
    rx = collections.Counter(r["rxOnly"] for r in out if r.get("rxOnly"))
    lines += ["## Receive-only (TX inhibit) support among offline-verified models", "", "| Result | Models |", "|---|---|"]
    for k, v in rx.most_common():
        lines.append("| %s | %d |" % (k, v))
    lines += ["", "Squawk never stores a receive-only channel as able to transmit: when a driver accepts `duplex=off` but "
              "does not store it, Squawk's independent re-decode detects it and blocks the plan.", ""]
    with open(a.out_md, "w") as fh:
        fh.write("\n".join(lines) + "\n")
    print(json.dumps(dict(counts)))


if __name__ == "__main__":
    main()
