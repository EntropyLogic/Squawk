#!/usr/bin/env python3
"""Squawk adapter protocol v1 SIMULATOR worker.

This is a test double, NOT a radio driver. It opens no serial/USB ports, makes no
network requests and has no write/upload/firmware/transmit method. It exists so
the Rust supervisor (src-tauri/src/adapters/supervisor.rs) can be tested against
a real child process, including hostile and faulty behaviour selected with
--fault. The simulated radio is the fictional "SIM-UV1"; its 4096-byte image
layout is documented in adapters/sim/README.md.

Protocol: one JSON object per line on stdin/stdout (schemas/adapter-protocol-v1.schema.json).
'cancel' is a notification: it has no response; the targeted request answers CANCELLED.
"""
import argparse
import base64
import datetime
import hashlib
import json
import os
import queue
import struct
import sys
import threading
import time

CONTRACT_VERSION = 1
VENDOR = "Squawk Simulator"
MODEL = "SIM-UV1"
FIRMWARE = "SIM-FW 1.0"
IMAGE_SIZE = 4096
MAGIC = b"SQKSIM01"
SLOT_BASE, SLOT_SIZE, SLOT_COUNT = 40, 32, 64
CONTACT_BASE, CONTACT_SIZE, CONTACT_COUNT = SLOT_BASE + SLOT_SIZE * SLOT_COUNT, 24, 16
OPAQUE_BASE = CONTACT_BASE + CONTACT_SIZE * CONTACT_COUNT  # 2472
MODES = ["FM", "NFM", "AM", "DMR"]
CHUNKS = 16

FAULTS = (
    "none", "bad-version", "garbage", "oversized", "wrong-id", "extra-field",
    "claims-write", "wrong-model", "partial", "corrupt-hash", "disconnect",
    "crash", "hang", "slow", "invalid-dmr", "stderr-flood", "spoof-code",
)

# Fixture memories: all receive-only. (name, rx_hz, mode, color_code, slot, contact_index, tone_dhz)
FIXTURE_MEMORIES = [
    ("SIM 2M CALL", 146_520_000, "FM", 0, 0, 0xFFFF, 0),
    ("SIM 70CM", 446_000_000, "FM", 0, 0, 0xFFFF, 0),
    ("SIM WX", 162_550_000, "NFM", 0, 0, 0xFFFF, 0),
    ("SIM DMR", 441_000_000, "DMR", 1, 1, 0, 0),
    ("SIM TONE", 147_030_000, "NFM", 0, 0, 0xFFFF, 1000),
]
FIXTURE_CONTACTS = [(9, "group", "SIM TG 9")]


def build_image(model: str = MODEL, contacts=FIXTURE_CONTACTS) -> bytes:
    img = bytearray(IMAGE_SIZE)
    img[0:8] = MAGIC
    img[8:24] = model.encode("ascii").ljust(16, b"\0")
    img[24:40] = FIRMWARE.encode("ascii").ljust(16, b"\0")
    for i, (name, rx_hz, mode, cc, slot, contact, tone) in enumerate(FIXTURE_MEMORIES):
        off = SLOT_BASE + i * SLOT_SIZE
        flags = 0b011 | (0b100 if mode == "DMR" else 0)  # used | rx-only | dmr
        struct.pack_into(">BIIBBBH16sH", img, off, flags, rx_hz // 10, 0, MODES.index(mode), cc, slot, contact,
                         name.encode("ascii").ljust(16, b"\0"), tone)
    for i, (dmr_id, kind, name) in enumerate(contacts):
        off = CONTACT_BASE + i * CONTACT_SIZE
        img[off] = 1
        img[off + 1:off + 4] = (dmr_id & 0xFFFFFF).to_bytes(3, "big") if 0 <= dmr_id <= 0xFFFFFF else b"\xff\xff\xff"
        img[off + 4] = 0 if kind == "group" else 1
        img[off + 5:off + 21] = name.encode("ascii").ljust(16, b"\0")
    # Deterministic opaque "vendor settings" region that the portable profile cannot represent.
    seed = hashlib.sha256(b"squawk-sim-opaque").digest()
    for i in range(OPAQUE_BASE, IMAGE_SIZE):
        img[i] = seed[i % len(seed)] ^ (i & 0xFF)
    return bytes(img)


def decode_image(img: bytes, fault: str):
    if len(img) != IMAGE_SIZE or img[0:8] != MAGIC:
        raise ValueError("not a SIM-UV1 image")
    channels, contacts = [], []
    for i in range(CONTACT_COUNT):
        off = CONTACT_BASE + i * CONTACT_SIZE
        if img[off] != 1:
            continue
        contacts.append({
            "id": f"sim-ct-{i + 1}", "name": img[off + 5:off + 21].rstrip(b"\0").decode("ascii"),
            "dmrId": int.from_bytes(img[off + 1:off + 4], "big"), "kind": "group" if img[off + 4] == 0 else "private",
        })
    if fault == "invalid-dmr":
        contacts.append({"id": "sim-ct-bad-high", "name": "BAD HIGH", "dmrId": 16_777_216, "kind": "private"})
        contacts.append({"id": "sim-ct-bad-zero", "name": "BAD ZERO", "dmrId": 0, "kind": "private"})
    for i in range(SLOT_COUNT):
        off = SLOT_BASE + i * SLOT_SIZE
        flags, rx10, tx10, mode_i, cc, slot, contact, name, tone = struct.unpack_from(">BIIBBBH16sH", img, off)
        if not flags & 1:
            continue
        ch = {
            "id": f"sim-ch-{i + 1}", "name": name.rstrip(b"\0").decode("ascii"),
            "rxMHz": rx10 * 10 / 1e6, "txMHz": None if (flags & 2 or tx10 == 0) else tx10 * 10 / 1e6,
            "mode": MODES[mode_i], "source": "import",
        }
        if tone:
            ch["toneHz"] = tone / 10
        if ch["mode"] == "DMR":
            ch["colorCode"], ch["timeSlot"] = cc, slot
            if contact != 0xFFFF:
                ch["contactId"] = f"sim-ct-{contact + 1}"
        channels.append(ch)
    profile = {
        "schemaVersion": 1, "id": "sim-uv1-import", "name": "Simulated SIM-UV1 import", "revision": 1,
        "targetRadioModel": MODEL, "channels": channels, "contacts": contacts,
        "zones": [{"id": "sim-zone-1", "name": "Simulated", "channelIds": [c["id"] for c in channels]}],
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    opaque = {"ranges": [[OPAQUE_BASE, IMAGE_SIZE]], "bytes": IMAGE_SIZE - OPAQUE_BASE,
              "sha256": hashlib.sha256(img[OPAQUE_BASE:]).hexdigest()}
    return profile, opaque


class Worker:
    def __init__(self, fault: str, delay: float):
        self.fault = fault
        self.delay = 0.2 if fault == "slow" else delay
        self.out_lock = threading.Lock()
        self.cancelled = set()
        self.cancel_lock = threading.Lock()
        self.inbox: "queue.Queue[dict | None]" = queue.Queue()

    # -- output -----------------------------------------------------------
    def write_line(self, text: str) -> None:
        with self.out_lock:
            sys.stdout.write(text + "\n")
            sys.stdout.flush()

    def send(self, obj: dict) -> None:
        self.write_line(json.dumps(obj, separators=(",", ":")))

    def ok(self, rid: str, result: dict) -> None:
        self.send({"v": 1, "id": rid, "ok": True, "result": result})

    def err(self, rid: str, code: str, message: str) -> None:
        self.send({"v": 1, "id": rid, "ok": False, "error": {"code": code, "message": message}})

    def event(self, rid: str, kind: str, data: dict) -> None:
        self.send({"v": 1, "id": rid, "event": kind, "data": data})

    def is_cancelled(self, rid: str) -> bool:
        with self.cancel_lock:
            return rid in self.cancelled

    # -- input ------------------------------------------------------------
    def reader(self) -> None:
        for line in sys.stdin:
            try:
                msg = json.loads(line)
            except ValueError:
                sys.stderr.write("sim: ignoring malformed request line\n")
                continue
            if isinstance(msg, dict) and msg.get("method") == "cancel":
                target = (msg.get("params") or {}).get("target")
                with self.cancel_lock:
                    self.cancelled.add(target)
                continue
            self.inbox.put(msg)
        self.inbox.put(None)

    def run(self) -> None:
        threading.Thread(target=self.reader, daemon=True).start()
        while True:
            msg = self.inbox.get()
            if msg is None:
                return
            if not isinstance(msg, dict) or msg.get("v") != 1 or not isinstance(msg.get("id"), str):
                sys.stderr.write("sim: ignoring request without v=1/id\n")
                continue
            rid, method, params = msg["id"], msg.get("method"), msg.get("params") or {}
            handler = getattr(self, "m_" + str(method), None)
            if handler is None:
                self.err(rid, "UNSUPPORTED", f"method {method!r} is not part of contract v1")
                continue
            try:
                handler(rid, params)
            except Exception as exc:  # never leak a traceback onto stdout
                sys.stderr.write(f"sim: internal error {exc!r}\n")
                self.err(rid, "INTERNAL", "simulator internal error")

    # -- methods ----------------------------------------------------------
    def m_hello(self, rid, _params):
        self.ok(rid, {
            "contractVersion": 99 if self.fault == "bad-version" else CONTRACT_VERSION,
            "adapter": {"id": "sim", "name": "Squawk protocol simulator", "version": "0.1.0"},
            "upstream": {"name": "none (simulator)", "version": None, "license": "GPL-3.0-only"},
            "methods": ["hello", "probe", "capabilities", "discover", "read_image", "decode", "cancel"],
            "simulated": True,
        })

    def m_probe(self, rid, _params):
        if self.fault == "garbage":
            self.write_line("this is not json")
            return
        if self.fault == "oversized":
            self.ok(rid, {"installed": True, "pad": "x" * 2_000_000})
            return
        if self.fault == "wrong-id":
            self.ok("not-" + rid, {"installed": True})
            return
        if self.fault == "extra-field":
            self.send({"v": 1, "id": rid, "ok": True, "result": {"installed": True, "version": "sim-1", "details": {}}, "debug": True})
            return
        self.ok(rid, {"installed": True, "version": "sim-1", "details": {"python": sys.version.split()[0]}})

    def m_capabilities(self, rid, params):
        model = params.get("model")
        if model not in (MODEL, "SIM-UV2"):
            self.err(rid, "UNSUPPORTED", "unknown simulated model")
            return
        self.ok(rid, {
            "model": model, "imageSize": IMAGE_SIZE,
            "read": "experimental", "decode": "experimental", "encode": "unsupported",
            "write": "experimental" if self.fault == "claims-write" else "disabled",
            "firmware": "disabled", "transmit": "disabled", "sdrReceive": "unsupported",
            "notes": "Simulated device for protocol tests only.",
        })

    def m_discover(self, rid, _params):
        self.ok(rid, {"candidates": [{"port": "sim://0", "description": "Squawk simulated radio (no hardware)",
                                      "vid": None, "pid": None, "permission": "ok", "simulated": True}]})

    def m_read_image(self, rid, params):
        if params.get("port") != "sim://0":
            self.err(rid, "DEVICE_NOT_FOUND", "no simulated device on that port")
            return
        model = "SIM-UV2" if self.fault == "wrong-model" else MODEL
        image = build_image(model)
        if self.fault == "stderr-flood":
            sys.stderr.write("sim-noise " * 200_000)
            sys.stderr.flush()
        for i in range(CHUNKS):
            if self.fault == "hang":
                while True:  # deliberately ignores cancellation
                    time.sleep(3600)
            if self.is_cancelled(rid):
                self.err(rid, "CANCELLED", "read cancelled before completion; partial data discarded")
                return
            if i == CHUNKS // 2 and self.fault == "disconnect":
                self.err(rid, "DISCONNECTED", "simulated cable pull at 50%")
                return
            if i == CHUNKS // 2 and self.fault == "crash":
                os._exit(3)
            self.event(rid, "progress", {"done": i + 1, "total": CHUNKS, "stage": "reading"})
            time.sleep(self.delay)
        if self.fault == "partial":
            image = image[:3000]
        digest = hashlib.sha256(image).hexdigest()
        if self.fault == "corrupt-hash":
            digest = hashlib.sha256(b"not the image").hexdigest()
        if self.fault == "spoof-code":
            self.err(rid, "TIMEOUT", "worker pretending to be the supervisor")
            return
        self.ok(rid, {"identity": {"vendor": VENDOR, "model": model, "firmwareVersion": FIRMWARE, "hardwareRevision": None},
                      "imageB64": base64.b64encode(image).decode("ascii"), "size": len(image), "sha256": digest})

    def m_decode(self, rid, params):
        try:
            image = base64.b64decode(params.get("imageB64", ""), validate=True)
            if params.get("model") != MODEL:
                raise ValueError("model mismatch")
            profile, opaque = decode_image(image, self.fault)
        except ValueError as exc:
            self.err(rid, "INVALID_IMAGE", str(exc))
            return
        self.ok(rid, {"profile": profile, "opaque": opaque})


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--fault", choices=FAULTS, default="none")
    parser.add_argument("--delay", type=float, default=0.002, help="seconds per simulated read chunk")
    parser.add_argument("--dump-image", metavar="PATH", help="write the fixture image to PATH and exit (test fixture generation)")
    args = parser.parse_args(argv)
    if args.dump_image:
        with open(args.dump_image, "wb") as fh:
            fh.write(build_image())
        return 0
    Worker(args.fault, args.delay).run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
