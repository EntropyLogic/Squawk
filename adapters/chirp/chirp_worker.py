#!/usr/bin/env python3
"""Squawk CHIRP worker: adapter contract v2 over line-delimited JSON on stdio.

Specification: docs/design/CHIRP-WORKER.md. Envelope and error codes:
schemas/adapter-protocol-v1.schema.json, schemas/adapter-error-codes-v1.json.

Safety properties (checked by adapters/chirp/test_chirp_worker.py):
  * There is NO write/upload method. The worker never calls sync_out and only
    opens a serial port inside read_image, after an explicit request.
  * Network is disabled in-process (socket guard) BEFORE CHIRP is imported.
  * Only chirp.directory / chirp_common / errors / memmap / platform and
    chirp.drivers.* are imported; never chirp.sources / wxui / cli / bandplan.
  * CHIRP's config dir is pinned to a worker-private temp dir, so the user's
    real ~/.chirp is never created or modified.
  * Stdout carries protocol frames only: fd 1 is re-pointed at stderr so any
    print() from a driver cannot corrupt the protocol.
  * encode is in-memory only and changes only the CHIRP fields whose Squawk
    mapping differs from the base image (lossless merge).

Launch (by the Rust supervisor):
  <venv>/bin/python -I -B adapters/chirp/chirp_worker.py --chirp-src <src>
with a scrubbed environment, CHIRP_TESTENV=1 and HOME=<session temp dir>.
"""
import argparse
import atexit
import base64
import datetime
import hashlib
import json
import logging
import os
import queue
import re
import shutil
import socket
import sys
import tempfile
import threading
import time

CONTRACT_VERSION = 4
ADAPTER_VERSION = "0.3.0"
# Contract v4 adds write_image (radio upload). The Rust core decides whether a write may
# happen (policy allowlist, human approval, fresh re-read matching the backup); this worker
# only performs a write it is asked for, and refuses images that belong to another model.
METHODS = ["hello", "probe", "capabilities", "discover", "read_image", "decode", "cancel",
           "list_models", "identify_image", "encode", "export_image", "write_image"]

# 50 standard CTCSS tones and 104 standard DCS codes (same lists as
# schemas/profile-v2.schema.json; values from chirp_common.TONES/DTCS_CODES).
STANDARD_TONES = (67.0, 69.3, 71.9, 74.4, 77.0, 79.7, 82.5, 85.4, 88.5, 91.5, 94.8, 97.4, 100.0, 103.5, 107.2,
                  110.9, 114.8, 118.8, 123.0, 127.3, 131.8, 136.5, 141.3, 146.2, 151.4, 156.7, 159.8, 162.2,
                  165.5, 167.9, 171.3, 173.8, 177.3, 179.9, 183.5, 186.2, 189.9, 192.8, 196.6, 199.5, 203.5,
                  206.5, 210.7, 218.1, 225.7, 229.1, 233.6, 241.8, 250.3, 254.1)
STANDARD_DCS = frozenset((23, 25, 26, 31, 32, 36, 43, 47, 51, 53, 54, 65, 71, 72, 73, 74, 114, 115, 116, 122, 125,
                          131, 132, 134, 143, 145, 152, 155, 156, 162, 165, 172, 174, 205, 212, 223, 225, 226, 243,
                          244, 245, 246, 251, 252, 255, 261, 263, 265, 266, 271, 274, 306, 311, 315, 325, 331, 332,
                          343, 346, 351, 356, 364, 365, 371, 411, 412, 413, 423, 431, 432, 445, 446, 452, 454, 455,
                          462, 464, 465, 466, 503, 506, 516, 523, 526, 532, 546, 565, 606, 612, 624, 627, 631, 632,
                          654, 662, 664, 703, 712, 723, 731, 732, 734, 743, 754))
SQUAWK_MODES_FROM_CHIRP = ("FM", "NFM", "WFM", "AM", "NAM", "USB", "LSB", "CW", "DV", "DIG")
MAX_HZ = 6_000_000_000
MAX_IMAGE_BYTES = 16 * 1024 * 1024


# ---- process guards (installed at import, before CHIRP is ever imported) ------------
class _NoSocket:
    """Replacement for socket.socket: the worker has no network access."""

    def __init__(self, *args, **kwargs):
        raise PermissionError("network access is disabled in the Squawk CHIRP worker")


def _blocked(*args, **kwargs):
    raise PermissionError("network access is disabled in the Squawk CHIRP worker")


_PROTO_OUT = None
_PRIVATE_DIR = None


def _install_guards():
    """Socket guard, stdout isolation and a private temp dir. Idempotent."""
    global _PROTO_OUT, _PRIVATE_DIR
    socket.socket = _NoSocket
    socket.create_connection = _blocked
    socket.getaddrinfo = _blocked
    socket.gethostbyname = _blocked
    if _PRIVATE_DIR is None:
        _PRIVATE_DIR = tempfile.mkdtemp(prefix="squawk-chirp-")
        atexit.register(shutil.rmtree, _PRIVATE_DIR, True)
    os.environ["CHIRP_TESTENV"] = "1"  # stops CHIRP redirecting output into ~/.chirp/debug.log
    if not os.environ.get("HOME"):
        os.environ["HOME"] = _PRIVATE_DIR


_install_guards()


def _isolate_stdout():
    """Keep fd 1 for protocol frames only; everything else printed goes to stderr."""
    global _PROTO_OUT
    if _PROTO_OUT is None:
        proto_fd = os.dup(1)
        os.dup2(2, 1)
        sys.stdout = sys.stderr
        _PROTO_OUT = os.fdopen(proto_fd, "w", encoding="utf-8", buffering=1)
    return _PROTO_OUT


# ---- CHIRP loading ----------------------------------------------------------------
class Chirp:
    """Lazily imported CHIRP modules (import_drivers takes a few seconds)."""

    def __init__(self, src):
        self.src = os.path.abspath(src) if src else None
        self.loaded = False
        self.error = None
        self.import_seconds = None
        self.pin = None
        if self.src and os.path.isfile(os.path.join(self.src, "SQUAWK_PIN")):
            with open(os.path.join(self.src, "SQUAWK_PIN"), encoding="ascii") as fh:
                pin = fh.read().strip()
            self.pin = pin if re.fullmatch(r"[0-9a-f]{40}", pin) else None

    def ensure(self):
        if self.loaded:
            return
        if self.error:
            raise WorkerError("NOT_INSTALLED", self.error)
        if socket.socket is not _NoSocket:  # pragma: no cover - defence in depth
            raise WorkerError("INTERNAL", "socket guard missing")
        if not self.src or not os.path.isfile(os.path.join(self.src, "chirp", "chirp_common.py")):
            self.error = "CHIRP source not found; run scripts/chirp-dev-setup.sh"
            raise WorkerError("NOT_INSTALLED", self.error)
        started = time.monotonic()
        sys.path.insert(0, self.src)
        import builtins
        if not hasattr(builtins, "_"):
            # CHIRP's UI installs a gettext "_" builtin; a few drivers (e.g. Yaesu FT-450,
            # VX-6) reference it at import or decode time. Identity translation.
            builtins._ = lambda text: text
        try:
            from chirp import platform as chirp_platform
            chirp_platform.get_platform(basepath=os.path.join(_PRIVATE_DIR, "chirp-config"))
            from chirp import chirp_common, directory, errors, memmap
            directory.import_drivers()
        except Exception as exc:  # broken checkout or interpreter mismatch
            self.error = "CHIRP import failed: %s" % type(exc).__name__
            raise WorkerError("NOT_INSTALLED", self.error)
        self.chirp_common, self.directory, self.errors, self.memmap = chirp_common, directory, errors, memmap
        self.import_seconds = round(time.monotonic() - started, 3)
        self.loaded = True

    def model_class(self, model_id):
        self.ensure()
        cls = self.directory.DRV_TO_RADIO.get(model_id) if isinstance(model_id, str) else None
        if cls is None:
            raise WorkerError("UNSUPPORTED", "unknown CHIRP model id")
        return cls

    def model_id_for(self, cls):
        try:
            return self.directory.get_driver(cls)
        except Exception:
            orig = getattr(cls, "_orig_rclass", None)
            return self.directory.get_driver(orig) if orig else None

    def is_clone(self, cls):
        return issubclass(cls, self.chirp_common.CloneModeRadio)

    def is_live(self, cls):
        return issubclass(cls, self.chirp_common.LiveRadio)

    def is_image_capable(self, cls):
        """Offline image operations (decode/encode/export/identify) work for clone-mode
        radios and for CHIRP's file-backed formats (SD-card/programming files such as the
        Yaesu FTX-1 and TYT TH-7800/9800, and CSV formats). Live-mode radios have no image.
        Serial reads stay clone-only (see m_read_image)."""
        cc = self.chirp_common
        return issubclass(cls, cc.FileBackedRadio) and not issubclass(cls, cc.LiveRadio)


class WorkerError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


class _Done(Exception):
    """Internal: a live read finished inside the shared port-handling block."""


class Cancelled(Exception):
    pass


_PATH_RE = re.compile(r"(/dev/[^\s'\",:]+|/Users/[^\s'\",:]+|/home/[^\s'\",:]+|[A-Za-z]:\\[^\s'\",:]+|COM\d+)")


def sanitize(text, *secrets):
    text = str(text)
    for s in secrets:
        if s:
            text = text.replace(str(s), "<port>")
    text = _PATH_RE.sub("<path>", text)
    return text[:500]


def b64decode_strict(value, what="image"):
    if not isinstance(value, str) or len(value) > (MAX_IMAGE_BYTES * 4) // 3 + 8:
        raise WorkerError("INVALID_IMAGE", "%s must be base64 text within the size limit" % what)
    try:
        data = base64.b64decode(value.encode("ascii"), validate=True)
    except Exception:
        raise WorkerError("INVALID_IMAGE", "%s is not valid base64" % what)
    if not data:
        raise WorkerError("INVALID_IMAGE", "%s is empty" % what)
    return data


# ---- mapping helpers ------------------------------------------------------------
def _std_tone(value):
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    for t in STANDARD_TONES:
        if abs(t - v) < 1e-6:
            return t
    return None


def _pol(ch):
    return "N" if ch == "N" else "I"


def _chirp_pol(p):
    return "N" if p == "N" else "R"


def _ctcss(value):
    tone = _std_tone(value)
    if tone is None:
        raise _Unmapped("tone %s Hz is not one of the 50 standard CTCSS tones" % value)
    return {"type": "ctcss", "hz": tone}


def _dcs(code, pol):
    if code not in STANDARD_DCS:
        raise _Unmapped("DCS code %s is not one of the 104 standard codes" % code)
    return {"type": "dcs", "code": int(code), "polarity": _pol(pol)}


class _Unmapped(Exception):
    pass


def squelch_from_memory(mem):
    """(txSquelch, rxSquelch) per the mapping table; raises _Unmapped."""
    tmode = mem.tmode or ""
    pol = (mem.dtcs_polarity or "NN") + "NN"
    if tmode == "":
        return None, None
    if tmode == "Tone":
        return _ctcss(mem.rtone), None
    if tmode == "TSQL":
        t = _ctcss(mem.ctone)
        return t, dict(t)
    if tmode == "DTCS":
        return _dcs(mem.dtcs, pol[0]), _dcs(mem.dtcs, pol[1])
    if tmode == "Cross":
        cm = mem.cross_mode
        table = {
            "Tone->Tone": lambda: (_ctcss(mem.rtone), _ctcss(mem.ctone)),
            "Tone->": lambda: (_ctcss(mem.rtone), None),
            "->Tone": lambda: (None, _ctcss(mem.ctone)),
            "DTCS->": lambda: (_dcs(mem.dtcs, pol[0]), None),
            "->DTCS": lambda: (None, _dcs(mem.rx_dtcs, pol[1])),
            "Tone->DTCS": lambda: (_ctcss(mem.rtone), _dcs(mem.rx_dtcs, pol[1])),
            "DTCS->Tone": lambda: (_dcs(mem.dtcs, pol[0]), _ctcss(mem.ctone)),
            "DTCS->DTCS": lambda: (_dcs(mem.dtcs, pol[0]), _dcs(mem.rx_dtcs, pol[1])),
        }
        if cm not in table:
            raise _Unmapped("cross mode %s is not representable" % cm)
        return table[cm]()
    raise _Unmapped("tone mode %s is not representable" % tmode)


def tx_hz_from_memory(mem):
    """Transmit frequency in Hz, None for receive-only; raises _Unmapped."""
    duplex = mem.duplex or ""
    if duplex == "off":
        return None
    if duplex == "":
        return int(mem.freq)
    if duplex == "+":
        return int(mem.freq) + int(mem.offset)
    if duplex == "-":
        return int(mem.freq) - int(mem.offset)
    if duplex == "split":
        return int(mem.offset)
    raise _Unmapped("duplex %r is not representable" % duplex)


def channel_from_memory(mem):
    """Squawk profile v2 channel for a non-empty CHIRP memory; raises _Unmapped."""
    rx = int(mem.freq)
    if not 0 < rx <= MAX_HZ:
        raise _Unmapped("receive frequency out of range")
    tx = tx_hz_from_memory(mem)
    if tx is not None and not 0 < tx <= MAX_HZ:
        raise _Unmapped("transmit frequency out of range")
    if mem.mode not in SQUAWK_MODES_FROM_CHIRP:
        raise _Unmapped("mode %s not representable" % mem.mode)
    txs, rxs = squelch_from_memory(mem)
    name = (mem.name or "").rstrip()
    if not name.strip():
        name = "CH %d" % mem.number
    ch = {"id": "m%d" % mem.number, "name": name[:32], "rxMHz": rx / 1e6,
          "txMHz": None if tx is None else tx / 1e6, "mode": mem.mode}
    if txs:
        ch["txSquelch"] = txs
    if rxs:
        ch["rxSquelch"] = rxs
    if mem.skip == "S":
        ch["scanSkip"] = True
    ch["slot"] = int(mem.number)
    ch["source"] = "import"
    return ch


def memory_view(mem):
    """Lossless view of a CHIRP memory (docs/design/CHIRP-WORKER.md)."""
    if mem.empty:
        return {"number": int(mem.number), "empty": True}
    extra = {}
    for setting in (mem.extra or []):
        try:
            extra[str(setting.get_name())] = str(setting.value)
        except Exception:
            extra[str(getattr(setting, "get_name", lambda: "?")())] = "<unreadable>"
    return {
        "number": int(mem.number), "empty": False, "freqHz": int(mem.freq), "duplex": mem.duplex or "",
        "offsetHz": int(mem.offset or 0), "name": (mem.name or ""), "mode": mem.mode, "tmode": mem.tmode or "",
        "rtone": float(mem.rtone), "ctone": float(mem.ctone), "dtcs": int(mem.dtcs), "rxDtcs": int(mem.rx_dtcs),
        "dtcsPolarity": mem.dtcs_polarity or "NN", "crossMode": mem.cross_mode or "",
        "power": None if mem.power is None else str(mem.power), "skip": mem.skip or "",
        "tuningStep": float(mem.tuning_step or 0), "extra": extra,
    }


LIVE_MAGIC = b"SQKLIVE1\n"
LIVE_FORMAT = "squawk-chirp-live-snapshot"
MAX_LIVE_MEMORIES = 20000


def memory_from_view(view, rf, cc):
    """Rebuild a CHIRP Memory from a memory_view() dict (live-mode snapshots)."""
    mem = cc.Memory(number=int(view["number"]))
    if view.get("empty", True):
        mem.empty = True
        return mem
    mem.empty = False
    mem.freq = int(view["freqHz"])
    mem.duplex = str(view.get("duplex", ""))
    mem.offset = int(view.get("offsetHz", 0))
    mem.name = str(view.get("name", ""))
    mem.mode = str(view.get("mode", "FM"))
    mem.tmode = str(view.get("tmode", ""))
    mem.rtone = float(view.get("rtone", 88.5))
    mem.ctone = float(view.get("ctone", 88.5))
    mem.dtcs = int(view.get("dtcs", 23))
    mem.rx_dtcs = int(view.get("rxDtcs", 23))
    mem.dtcs_polarity = str(view.get("dtcsPolarity", "NN"))
    mem.cross_mode = str(view.get("crossMode", "Tone->Tone")) or "Tone->Tone"
    mem.skip = str(view.get("skip", ""))
    if view.get("tuningStep"):
        mem.tuning_step = float(view["tuningStep"])
    label = view.get("power")
    if label is not None:
        for level in (rf.valid_power_levels or []):
            if str(level) == label:
                mem.power = level
                break
    return mem


class LiveSnapshot:
    """Radio-like view over a logical snapshot of a CHIRP live-mode radio.

    Live radios (e.g. Kenwood TM-V71, Icom IC-7300) have no memory image: CHIRP reads
    and writes them one memory at a time. Squawk stores an immutable, hashed snapshot
    of every memory instead (LIVE_MAGIC + canonical JSON). Features and validation
    come from an offline driver instance (cls(None)); nothing here touches a port.
    """

    def __init__(self, cls, doc, cc):
        self.cls, self.cc = cls, cc
        self.VENDOR, self.MODEL, self.VARIANT = cls.VENDOR, cls.MODEL, getattr(cls, "VARIANT", "")
        self._offline = cls(None)
        self._views = {int(v["number"]): v for v in doc["memories"]}
        self._model_id = doc["model"]

    @classmethod
    def parse(cls_, data, radio_cls, model_id, cc):
        if not data.startswith(LIVE_MAGIC) or len(data) > MAX_IMAGE_BYTES:
            raise WorkerError("INVALID_IMAGE", "not a Squawk live-mode snapshot")
        try:
            doc = json.loads(data[len(LIVE_MAGIC):].decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise WorkerError("INVALID_IMAGE", "snapshot is not valid JSON")
        mems = doc.get("memories") if isinstance(doc, dict) else None
        if not (isinstance(doc, dict) and doc.get("format") == LIVE_FORMAT and doc.get("version") == 1
                and isinstance(mems, list) and len(mems) <= MAX_LIVE_MEMORIES
                and all(isinstance(m, dict) and isinstance(m.get("number"), int) and not isinstance(m.get("number"), bool) for m in mems)):
            raise WorkerError("INVALID_IMAGE", "snapshot structure is not recognised")
        if doc.get("model") != model_id:
            raise WorkerError("INVALID_IMAGE", "snapshot was taken from %s, not the selected model" % str(doc.get("model"))[:60])
        return cls_(radio_cls, doc, cc)

    def get_features(self):
        return self._offline.get_features()

    def validate_memory(self, mem):
        try:
            return self._offline.validate_memory(mem)
        except Exception:
            # Some live drivers (e.g. AOR AR8200) query the radio to validate a memory.
            # Offline we cannot, so the change is blocked rather than trusted unvalidated.
            return [self.cc.ValidationError(
                "CHIRP's driver for this radio can only validate changes while the radio is connected")]

    def get_memory(self, number):
        return memory_from_view(self._views.get(number, {"number": number, "empty": True}), self.get_features(), self.cc)

    def set_memory(self, mem):
        view = memory_view(mem)
        old = self._views.get(mem.number)
        if old and not view.get("empty") and not view.get("extra") and old.get("extra"):
            view["extra"] = old["extra"]  # extra settings are kept verbatim (not editable via Squawk)
        self._views[mem.number] = view

    def erase_memory(self, number):
        self._views[number] = {"number": number, "empty": True}

    def get_settings(self):
        raise NotImplementedError("live snapshots do not include radio-wide settings")

    def serialize(self):
        doc = {"format": LIVE_FORMAT, "version": 1, "model": self._model_id,
               "memories": [self._views[n] for n in sorted(self._views)]}
        return LIVE_MAGIC + json.dumps(doc, sort_keys=True, separators=(",", ":")).encode("utf-8")

    def views(self):
        return [self._views[n] for n in sorted(self._views)]


def _save_file(radio, path):
    """Clone-mode radios write with save_mmap(); CHIRP file-backed formats use save()."""
    saver = getattr(radio, "save_mmap", None) or getattr(radio, "save")
    saver(path)


def _features_dict(rf):
    lo, hi = rf.memory_bounds
    return {
        "memoryBounds": [int(lo), int(hi)],
        "validModes": list(rf.valid_modes), "validTmodes": list(rf.valid_tmodes),
        "validDuplexes": list(rf.valid_duplexes), "validCrossModes": list(rf.valid_cross_modes),
        "validNameLength": int(rf.valid_name_length), "validCharacters": str(rf.valid_characters),
        "validBands": [[int(a), int(b)] for a, b in rf.valid_bands], "validSkips": list(rf.valid_skips),
        "hasSettings": bool(rf.has_settings), "rxOnlyRepresentable": "off" in rf.valid_duplexes,
    }


def _count_settings(group):
    """Number of leaf RadioSetting objects (a RadioSetting is itself a group subclass)."""
    n = 0
    for item in group:
        if any(c.__name__ == "RadioSetting" for c in type(item).__mro__):
            n += 1
        else:
            n += _count_settings(item)
    return n


def _same_squelch(a, b):
    return (a or None) == (b or None)


# ---- the worker -------------------------------------------------------------------
class Worker:
    def __init__(self, chirp, out):
        self.chirp = chirp
        self.out = out
        self.out_lock = threading.Lock()
        self.cancel_lock = threading.Lock()
        self.cancelled = set()
        self.active = None  # (request id, pipe) while read_image runs
        self.inbox = queue.Queue()
        self.tmp_counter = 0

    # output ------------------------------------------------------------------
    def send(self, obj):
        line = json.dumps(obj, separators=(",", ":"), allow_nan=False)
        with self.out_lock:
            self.out.write(line + "\n")
            self.out.flush()

    def ok(self, rid, result):
        self.send({"v": 1, "id": rid, "ok": True, "result": result})

    def err(self, rid, code, message):
        self.send({"v": 1, "id": rid, "ok": False, "error": {"code": code, "message": sanitize(message)}})

    def event(self, rid, kind, data):
        self.send({"v": 1, "id": rid, "event": kind, "data": data})

    # input -------------------------------------------------------------------
    def reader(self):
        for line in sys.stdin:
            if len(line) > 48 * 1024 * 1024:
                sys.stderr.write("chirp-worker: dropping oversized request\n")
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                sys.stderr.write("chirp-worker: ignoring malformed request line\n")
                continue
            if isinstance(msg, dict) and msg.get("method") == "cancel":
                target = (msg.get("params") or {}).get("target")
                with self.cancel_lock:
                    self.cancelled.add(target)
                    active = self.active
                if active and active[0] == target:
                    pipe = active[1]
                    for fn in ("cancel_read", "cancel_write"):
                        try:
                            getattr(pipe, fn)()
                        except Exception:
                            pass
                continue
            self.inbox.put(msg)
        self.inbox.put(None)

    def is_cancelled(self, rid):
        with self.cancel_lock:
            return rid in self.cancelled

    def run(self):
        threading.Thread(target=self.reader, daemon=True).start()
        while True:
            msg = self.inbox.get()
            if msg is None:
                return
            if not isinstance(msg, dict) or msg.get("v") != 1 or not isinstance(msg.get("id"), str):
                sys.stderr.write("chirp-worker: ignoring request without v=1/id\n")
                continue
            rid, method, params = msg["id"], msg.get("method"), msg.get("params")
            if not isinstance(params, dict):
                params = {}
            if method not in METHODS or method == "cancel":
                self.err(rid, "UNSUPPORTED", "method is not part of contract v4")
                continue
            try:
                getattr(self, "m_" + method)(rid, params)
            except WorkerError as exc:
                self.err(rid, exc.code, exc.message)
            except Exception as exc:  # never leak tracebacks to stdout
                logging.getLogger("squawk.chirp").exception("internal error")
                self.err(rid, "INTERNAL", "worker internal error (%s)" % type(exc).__name__)

    # helpers -----------------------------------------------------------------
    def _tmpfile(self, data, suffix=".img"):
        self.tmp_counter += 1
        path = os.path.join(_PRIVATE_DIR, "work-%d%s" % (self.tmp_counter, suffix))
        with open(path, "wb") as fh:
            fh.write(data)
        return path

    def _split(self, data):
        cc = self.chirp.chirp_common
        raw, metadata = cc.CloneModeRadio._strip_metadata(data)
        return raw, metadata if isinstance(metadata, dict) else {}

    def _class_matches_metadata(self, cls, metadata):
        vendor, model = metadata.get("vendor"), metadata.get("model")
        if not vendor or not model:
            return True
        vendor, model = self.chirp.directory.MODEL_COMPAT.get((vendor, model), (vendor, model))
        for alias in list(getattr(cls, "ALIASES", [])) + [cls]:
            if alias.VENDOR == vendor and alias.MODEL == model:
                return True
        return False

    def _load(self, cls, raw):
        """Fresh driver instance from raw mmap bytes (file path handles compat mmaps)."""
        if raw.startswith(LIVE_MAGIC):
            return LiveSnapshot.parse(raw, cls, self.chirp.model_id_for(cls), self.chirp.chirp_common)
        path = self._tmpfile(raw)
        try:
            radio = cls(path)
            # Some drivers (e.g. Icom IC-E90) finish initialising in get_features();
            # CHIRP's UI always calls it before get_memory, so we do too.
            radio.get_features()
            return radio
        finally:
            try:
                os.unlink(path)
            except OSError:
                pass

    def _load_checked(self, model_id, data):
        try:
            cls = self.chirp.model_class(model_id)
        except WorkerError as exc:
            if exc.code == "UNSUPPORTED":
                raise WorkerError("INVALID_IMAGE", "unknown CHIRP model id")
            raise
        if self.chirp.is_live(cls):
            if not data.startswith(LIVE_MAGIC):
                raise WorkerError("INVALID_IMAGE", "live-mode radios have no image file; read the radio to create a Squawk snapshot")
            return cls, data, {}, LiveSnapshot.parse(data, cls, model_id, self.chirp.chirp_common)
        if not self.chirp.is_image_capable(cls):
            raise WorkerError("UNSUPPORTED", "this CHIRP model does not support image operations")
        raw, metadata = self._split(data)
        if not self._class_matches_metadata(cls, metadata):
            raise WorkerError("INVALID_IMAGE", "image metadata names %s %s, not the selected model" % (
                metadata.get("vendor"), metadata.get("model")))
        try:
            radio = self._load(cls, raw)
        except Exception as exc:
            raise WorkerError("INVALID_IMAGE", "image does not load with the selected driver (%s)" % type(exc).__name__)
        return cls, raw, metadata, radio

    def _packed(self, radio):
        """Image bytes exactly as CHIRP writes them to a file (metadata trailer stripped).

        For most drivers this equals get_mmap().get_packed(), but some (e.g. Icom ID-5100,
        IC-2730) keep a different in-memory representation; only save_mmap() produces bytes
        that reload. Found by the coverage sweep (docs/compatibility/CHIRP-COVERAGE.md).
        """
        if isinstance(radio, LiveSnapshot):
            return radio.serialize()
        path = self._tmpfile(b"")
        try:
            _save_file(radio, path)
            with open(path, "rb") as fh:
                data = fh.read()
        finally:
            try:
                os.unlink(path)
            except OSError:
                pass
        raw, _metadata = self._split(data)
        return raw

    def _model_name(self, mid):
        cls = self.chirp.directory.DRV_TO_RADIO.get(mid)
        return ("%s %s" % (cls.VENDOR, cls.MODEL)) if cls else mid

    def _model_conflict(self, mid, raw):
        """Other models whose CHIRP detector claims this image when the chosen model's own
        detector does not. None when the image confirms the model, or when CHIRP cannot tell.

        Rule chosen from a survey of CHIRP's 378 test images (docs/compatibility/
        MODEL-CHECK.md): a claim by a parent driver class is not evidence of another radio,
        and models without their own detector are never refused.
        """
        directory, cc = self.chirp.directory, self.chirp.chirp_common
        cls = directory.DRV_TO_RADIO.get(mid)
        if cls is None or self.chirp.is_live(cls) or raw.startswith(LIVE_MAGIC):
            return None
        defaults = set()
        for name in ("Radio", "FileBackedRadio", "CloneModeRadio"):
            fn = getattr(getattr(cc, name, None), "match_model", None)
            if fn is not None:
                defaults.add(getattr(fn, "__func__", fn))
        if getattr(cls.match_model, "__func__", cls.match_model) in defaults:
            return None
        path = self._tmpfile(raw)

        def claims(c):
            try:
                return bool(c.match_model(raw, path))
            except Exception:
                return False
        try:
            if claims(cls):
                return None
            others = [m for m, c in directory.DRV_TO_RADIO.items()
                      if m != mid and not issubclass(cls, c) and claims(c)]
        finally:
            try:
                os.unlink(path)
            except OSError:
                pass
        return others or None

    def _conflict_message(self, mid, conflict):
        names = " or ".join(self._model_name(m) for m in conflict[:3])
        return "the radio's memory looks like a %s, not a %s; choose that model and try again" % (names, self._model_name(mid))

    # methods -----------------------------------------------------------------
    def m_hello(self, rid, _params):
        self.ok(rid, {
            "contractVersion": CONTRACT_VERSION,
            "adapter": {"id": "chirp", "name": "CHIRP worker", "version": ADAPTER_VERSION},
            "upstream": {"name": "CHIRP", "version": self.chirp.pin, "license": "GPL-3.0"},
            "methods": list(METHODS), "simulated": False,
        })

    def m_probe(self, rid, _params):
        try:
            self.chirp.ensure()
        except WorkerError as exc:
            self.ok(rid, {"installed": False, "version": self.chirp.pin, "details": {"reason": exc.message}})
            return
        try:
            import serial
            pyserial = getattr(serial, "__version__", None)
        except Exception:
            pyserial = None
        self.ok(rid, {"installed": True, "version": self.chirp.pin, "details": {
            "python": sys.version.split()[0], "pyserial": pyserial,
            "drivers": len(self.chirp.directory.DRV_TO_RADIO), "importSeconds": self.chirp.import_seconds}})

    def m_list_models(self, rid, _params):
        self.chirp.ensure()
        models = []
        for mid, cls in sorted(self.chirp.directory.DRV_TO_RADIO.items()):
            models.append({"id": mid, "vendor": cls.VENDOR, "model": cls.MODEL, "variant": cls.VARIANT or "",
                           "cloneMode": self.chirp.is_clone(cls)})
        self.ok(rid, {"models": models})

    def m_capabilities(self, rid, params):
        mid = params.get("model")
        cls = self.chirp.model_class(mid)
        clone = self.chirp.is_clone(cls)
        live = self.chirp.is_live(cls)
        imageable = self.chirp.is_image_capable(cls) or live
        level = "upstream-reference" if (clone or live) else "unsupported"
        offline = "upstream-reference" if imageable else "unsupported"
        result = {"model": mid, "imageSize": None, "read": level, "decode": offline, "encode": offline,
                  "write": "disabled", "firmware": "disabled", "transmit": "disabled", "sdrReceive": "unsupported"}
        notes = "CHIRP %s driver; not verified by Squawk on hardware." % (self.chirp.pin or "unpinned")
        try:
            result["features"] = _features_dict(cls(None).get_features())
        except Exception as exc:
            notes += " Features unavailable without an image (%s)." % type(exc).__name__
        if live:
            notes += (" Live-mode radio: Squawk reads every memory over serial into a logical snapshot"
                      " (not a raw image); radio-wide settings are not included; export is CHIRP CSV.")
        elif not clone and imageable:
            notes += " File-based format: import/export files; there is no serial read."
        result["notes"] = notes
        self.ok(rid, result)

    def m_discover(self, rid, _params):
        try:
            from serial.tools import list_ports
        except Exception:
            raise WorkerError("NOT_INSTALLED", "pyserial is not available in the worker environment")
        candidates = []
        for info in list_ports.comports():
            port = info.device
            if os.name == "posix":
                permission = "ok" if os.access(port, os.R_OK | os.W_OK) else "denied"
            else:
                permission = "unknown"
            candidates.append({"port": port, "description": sanitize(info.description or "", port)[:120],
                               "vid": info.vid, "pid": info.pid, "permission": permission, "simulated": False})
        self.ok(rid, {"candidates": candidates})

    def m_read_image(self, rid, params):
        port, mid = params.get("port"), params.get("expectedModel")
        if not isinstance(port, str) or not port or len(port) > 512:
            raise WorkerError("DEVICE_NOT_FOUND", "no port given")
        cls = self.chirp.model_class(mid)
        live = self.chirp.is_live(cls)
        if not self.chirp.is_clone(cls) and not live:
            raise WorkerError("UNSUPPORTED", "this CHIRP model is file-based; import its file instead of reading a radio")
        import serial

        def stop_if_cancelled():
            if self.is_cancelled(rid):
                raise Cancelled()

        class ReadPipe(serial.Serial):
            """Every driver read and write stops once the user cancels. Without this, a driver that is
            still identifying the radio keeps trying other idents (18 s for the UV-5R family)."""

            def read(self, size=1):
                data = super().read(size)
                stop_if_cancelled()
                return data

            def write(self, data):
                stop_if_cancelled()
                return super().write(data)

        pipe = ReadPipe(baudrate=cls.BAUD_RATE, rtscts=cls.HARDWARE_FLOW, timeout=0.25, write_timeout=2,
                             exclusive=True)
        pipe.rts = cls.WANTS_RTS
        pipe.dtr = cls.WANTS_DTR
        pipe.port = port
        try:
            pipe.open()
        except Exception as exc:
            raise WorkerError(*self._classify_open_error(exc, port))
        progress = {"blocks": 0, "last": None}
        try:
            with self.cancel_lock:
                self.active = (rid, pipe)
            if self.is_cancelled(rid):
                raise Cancelled()
            if live:
                image, radio = self._read_live(rid, cls, mid, pipe, port, progress)
                raise _Done()
            radio = cls(pipe)

            def status_fn(status):
                if self.is_cancelled(rid):
                    raise Cancelled()
                total = max(int(getattr(status, "max", 0) or 0), 1)
                done = min(max(int(getattr(status, "cur", 0) or 0), 0), total)
                progress["blocks"] += 1
                if progress["last"] != (done, total):
                    progress["last"] = (done, total)
                    self.event(rid, "progress", {"done": done, "total": total, "stage": "reading"})

            radio.status_fn = status_fn
            try:
                radio.sync_in()
            except Exception as exc:
                if self.is_cancelled(rid) or isinstance(exc, Cancelled):
                    raise Cancelled()
                raise WorkerError(*self._classify_read_error(exc, port, progress["blocks"]))
            if self.is_cancelled(rid):
                raise Cancelled()
            image = self._packed(radio)
        except _Done:
            pass
        except Cancelled:
            raise WorkerError("CANCELLED", "read cancelled; partial data discarded; nothing was written")
        finally:
            with self.cancel_lock:
                self.active = None
            try:
                pipe.close()
            except Exception:
                pass
        if not image or len(image) > MAX_IMAGE_BYTES:
            raise WorkerError("PARTIAL_READ", "driver returned an empty or oversized image")
        conflict = None if live else self._model_conflict(mid, image)
        if conflict and params.get("allowModelMismatch") is not True:
            raise WorkerError("WRONG_MODEL", self._conflict_message(mid, conflict))
        self.ok(rid, {"identity": {"vendor": cls.VENDOR, "model": mid, "firmwareVersion": self._firmware(radio, image),
                                   "hardwareRevision": None, "modelConflict": conflict},
                      "imageB64": base64.b64encode(image).decode("ascii"), "size": len(image),
                      "sha256": hashlib.sha256(image).hexdigest()})

    def _read_live(self, rid, cls, mid, pipe, port, progress):
        """Live-mode radio: read every memory into a logical snapshot (read-only commands)."""
        try:
            radio = cls(pipe)  # live drivers identify the radio here (e.g. Kenwood 'ID')
            rf = radio.get_features()
        except Exception as exc:
            if self.is_cancelled(rid) or isinstance(exc, Cancelled):
                raise Cancelled()
            raise WorkerError(*self._classify_read_error(exc, port, 0))
        lo, hi = rf.memory_bounds
        total = hi - lo + 1
        if total <= 0 or total > MAX_LIVE_MEMORIES:
            raise WorkerError("UNSUPPORTED", "unexpected memory range for a live-mode radio")
        views = []
        for i, n in enumerate(range(lo, hi + 1)):
            if self.is_cancelled(rid):
                raise Cancelled()
            try:
                views.append(memory_view(radio.get_memory(n)))
            except Exception as exc:
                if self.is_cancelled(rid) or isinstance(exc, Cancelled):
                    raise Cancelled()
                raise WorkerError(*self._classify_read_error(exc, port, i + 1))
            progress["blocks"] = i + 1
            self.event(rid, "progress", {"done": i + 1, "total": total, "stage": "reading"})
        snap = LiveSnapshot(cls, {"format": LIVE_FORMAT, "version": 1, "model": mid, "memories": views}, self.chirp.chirp_common)
        return snap.serialize(), snap

    @staticmethod
    def _firmware(radio, image):
        start, stop = getattr(radio, "_fw_ver_file_start", None), getattr(radio, "_fw_ver_file_stop", None)
        if isinstance(start, int) and isinstance(stop, int) and 0 <= start < stop <= len(image):
            text = "".join(chr(b) for b in image[start:stop] if 32 <= b < 127).strip()
            return text[:80] or None
        return None

    @staticmethod
    def _errno_of(exc):
        e = getattr(exc, "errno", None)
        if e is None:
            m = re.search(r"\[Errno (\d+)\]", str(exc))
            e = int(m.group(1)) if m else None
        return e

    def _classify_open_error(self, exc, port):
        import errno as E
        e, text = self._errno_of(exc), str(exc)
        if "exclusively lock" in text or e in (E.EBUSY, E.EAGAIN, getattr(E, "EWOULDBLOCK", E.EAGAIN)):
            return "BUSY", "port is in use by another program"
        if e == E.ENOENT or "No such file" in text or "FileNotFoundError" in text:
            return "DEVICE_NOT_FOUND", "port does not exist; check the cable and discover again"
        if e in (E.EACCES, E.EPERM) or "Permission denied" in text:
            return "PERMISSION_DENIED", "no permission to open the port"
        return "INTERNAL", "could not open port: %s" % sanitize(text, port)

    def _classify_read_error(self, exc, port, blocks):
        errors = self.chirp.errors
        text = sanitize(str(exc), port)
        if isinstance(exc, errors.RadioNoContactLikelyK1) or isinstance(exc, getattr(errors, "RadioNoResponse", ())):
            return "DISCONNECTED", "no response from the radio (check cable, power and clone mode): %s" % text
        identity_words = ("identif", "Unexpected response", "refused clone", "model", "Radio reports")
        if blocks == 0 and any(w in text for w in identity_words):
            return "INVALID_IMAGE", "radio did not identify as the selected model: %s" % text
        return "DISCONNECTED", "communication with the radio failed mid-transfer; nothing was written: %s" % text

    def m_write_image(self, rid, params):
        """Uploads an image to a clone-mode radio with CHIRP's own driver (sync_out).

        The core calls this only after its policy allowlist, a human approval bound to the
        plan, and a fresh read matching the plan's original backup. No retry: any failure
        is reported and the transaction ends.
        """
        port, mid = params.get("port"), params.get("expectedModel")
        if not isinstance(port, str) or not port or len(port) > 512:
            raise WorkerError("DEVICE_NOT_FOUND", "no port given")
        cls = self.chirp.model_class(mid)
        if self.chirp.is_live(cls) or not self.chirp.is_clone(cls):
            raise WorkerError("UNSUPPORTED", "only clone-mode radios can be written")
        data = b64decode_strict(params.get("imageB64"))
        if hashlib.sha256(data).hexdigest() != params.get("expectedSha256"):
            raise WorkerError("INVALID_IMAGE", "the image to write does not match its expected SHA-256")
        cls, raw, _meta, radio = self._load_checked(mid, data)
        conflict = self._model_conflict(mid, raw)
        if conflict:
            raise WorkerError("WRONG_MODEL", self._conflict_message(mid, conflict))
        import serial
        pipe = serial.Serial(baudrate=cls.BAUD_RATE, rtscts=cls.HARDWARE_FLOW, timeout=0.25, write_timeout=2,
                             exclusive=True)
        pipe.rts = cls.WANTS_RTS
        pipe.dtr = cls.WANTS_DTR
        pipe.port = port
        try:
            pipe.open()
        except Exception as exc:
            raise WorkerError(*self._classify_open_error(exc, port))
        progress = {"blocks": 0, "last": None}
        try:
            with self.cancel_lock:
                self.active = (rid, pipe)
            if self.is_cancelled(rid):
                raise WorkerError("CANCELLED", "write cancelled before anything was sent")
            radio.set_pipe(pipe)

            def status_fn(status):
                if self.is_cancelled(rid):
                    raise Cancelled()
                total = max(int(getattr(status, "max", 0) or 0), 1)
                done = min(max(int(getattr(status, "cur", 0) or 0), 0), total)
                progress["blocks"] += 1
                if progress["last"] != (done, total):
                    progress["last"] = (done, total)
                    self.event(rid, "progress", {"done": done, "total": total, "stage": "writing"})

            radio.status_fn = status_fn
            try:
                radio.sync_out()
            except Exception as exc:
                if self.is_cancelled(rid) or isinstance(exc, Cancelled):
                    raise WorkerError("CANCELLED", "write cancelled part-way; the radio may be partly written")
                text = sanitize(str(exc), port)
                if progress["blocks"] == 0:
                    raise WorkerError("DISCONNECTED", "the radio did not accept the first block; nothing was written: %s" % text)
                raise WorkerError("DISCONNECTED", "the write stopped part-way; the radio may be partly written: %s" % text)
        finally:
            with self.cancel_lock:
                self.active = None
            try:
                pipe.close()
            except Exception:
                pass
        self.ok(rid, {"written": len(raw), "progressEvents": progress["blocks"]})

    def m_identify_image(self, rid, params):
        self.chirp.ensure()
        data = b64decode_strict(params.get("imageB64"))
        if data.startswith(LIVE_MAGIC):
            try:
                doc = json.loads(data[len(LIVE_MAGIC):].decode("utf-8"))
                mid = doc.get("model") if isinstance(doc, dict) else None
                cls = self.chirp.directory.DRV_TO_RADIO.get(mid) if isinstance(mid, str) else None
            except (UnicodeDecodeError, ValueError):
                cls = mid = None
            result = {"model": None, "vendor": None, "modelName": None, "variant": None, "hasMetadata": True,
                      "metadata": {"format": LIVE_FORMAT}, "rawSize": len(data)}
            if cls is not None:
                result.update({"model": mid, "vendor": cls.VENDOR, "modelName": cls.MODEL, "variant": cls.VARIANT or ""})
            self.ok(rid, result)
            return
        raw, metadata = self._split(data)
        found = None
        if metadata.get("vendor") and metadata.get("model"):
            for mid, cls in self.chirp.directory.DRV_TO_RADIO.items():
                if self._class_matches_metadata(cls, metadata) and (
                        metadata.get("variant") in (None, "", cls.VARIANT) or not cls.VARIANT):
                    found = (mid, cls)
                    if metadata.get("rclass") == cls.__name__:
                        break
        else:
            path = self._tmpfile(data)
            try:
                radio = self.chirp.directory.get_radio_by_image(path)
                mid = self.chirp.model_id_for(type(radio))
                if mid:
                    found = (mid, self.chirp.directory.DRV_TO_RADIO[mid])
            except Exception:
                found = None
            finally:
                os.unlink(path)
        safe_meta = {k: str(metadata[k])[:80] for k in ("chirp_version", "rclass", "vendor", "model", "variant")
                     if k in metadata and metadata[k] is not None}
        result = {"model": None, "vendor": None, "modelName": None, "variant": None, "hasMetadata": bool(metadata),
                  "metadata": safe_meta, "rawSize": len(raw)}
        if found:
            mid, cls = found
            result.update({"model": mid, "vendor": cls.VENDOR, "modelName": cls.MODEL, "variant": cls.VARIANT or ""})
        self.ok(rid, result)

    def _decode(self, cls, radio, raw):
        rf = radio.get_features()
        lo, hi = rf.memory_bounds
        memories, channels, unmapped = [], [], []
        for n in range(lo, hi + 1):
            try:
                mem = radio.get_memory(n)
            except Exception as exc:
                unmapped.append({"number": n, "reason": "driver could not decode memory (%s)" % type(exc).__name__})
                continue
            view = memory_view(mem)
            memories.append(view)
            if mem.empty:
                continue
            try:
                channels.append(channel_from_memory(mem))
            except _Unmapped as exc:
                unmapped.append({"number": n, "reason": str(exc)})
            except Exception as exc:
                unmapped.append({"number": n, "reason": "not representable (%s)" % type(exc).__name__})
        settings_count = None
        if rf.has_settings:
            try:
                settings_count = _count_settings(radio.get_settings())
            except Exception:
                settings_count = None
        sha = hashlib.sha256(raw).hexdigest()
        profile = {
            "schemaVersion": 2, "id": "radio-%s" % sha[:12],
            "name": ("%s %s image" % (cls.VENDOR, cls.MODEL))[:70], "revision": 1,
            "targetRadioModel": self.chirp.model_id_for(cls), "channels": sorted(channels, key=lambda c: c["slot"]),
            "contacts": [], "zones": [],
            "updatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
        opaque = {"rawSize": len(raw), "hasSettings": bool(rf.has_settings), "settingsCount": settings_count,
                  "hasSubDevices": bool(rf.has_sub_devices)}
        return profile, memories, unmapped, opaque

    def m_decode(self, rid, params):
        data = b64decode_strict(params.get("imageB64"))
        cls, raw, _meta, radio = self._load_checked(params.get("model"), data)
        profile, memories, unmapped, opaque = self._decode(cls, radio, raw)
        self.ok(rid, {"profile": profile, "memories": memories, "unmapped": unmapped, "opaque": opaque,
                      "modelConflict": self._model_conflict(params.get("model"), raw)})

    def m_export_image(self, rid, params):
        data = b64decode_strict(params.get("imageB64"))
        cls, raw, _meta, radio = self._load_checked(params.get("model"), data)
        if isinstance(radio, LiveSnapshot):
            return self._export_live_csv(rid, cls, radio, data)
        path = os.path.join(_PRIVATE_DIR, "export-%d.img" % (self.tmp_counter + 1))
        self.tmp_counter += 1
        try:
            _save_file(radio, path)
            with open(path, "rb") as fh:
                out = fh.read()
        finally:
            if os.path.exists(path):
                os.unlink(path)
        name = re.sub(r"[^A-Za-z0-9.-]+", "_", "%s_%s" % (cls.VENDOR, cls.MODEL))
        self.ok(rid, {"imageB64": base64.b64encode(out).decode("ascii"),
                      "fileName": "%s_%s.img" % (name, hashlib.sha256(data).hexdigest()[:12])})

    def _export_live_csv(self, rid, cls, snap, data):
        """Live radios have no image: export CHIRP Generic CSV, which upstream CHIRP can
        import and upload to the radio (radio-wide settings are not included)."""
        from chirp.drivers import generic_csv
        csv_radio = generic_csv.CSVRadio(None)
        rf = snap.get_features()
        for view in snap.views():
            if not view.get("empty"):
                csv_radio.set_memory(memory_from_view(view, rf, self.chirp.chirp_common))
        self.tmp_counter += 1
        path = os.path.join(_PRIVATE_DIR, "export-%d.csv" % self.tmp_counter)
        try:
            csv_radio.save(path)
            with open(path, "rb") as fh:
                out = fh.read()
        finally:
            if os.path.exists(path):
                os.unlink(path)
        name = re.sub(r"[^A-Za-z0-9.-]+", "_", "%s_%s" % (cls.VENDOR, cls.MODEL))
        self.ok(rid, {"imageB64": base64.b64encode(out).decode("ascii"),
                      "fileName": "%s_%s.csv" % (name, hashlib.sha256(data).hexdigest()[:12])})

    # encode ------------------------------------------------------------------
    def m_encode(self, rid, params):
        data = b64decode_strict(params.get("imageB64"))
        cls, raw, metadata, radio = self._load_checked(params.get("model"), data)
        rf = radio.get_features()
        lo, hi = rf.memory_bounds
        sets, erases = params.get("set", []), params.get("erase", [])
        if not isinstance(sets, list) or not isinstance(erases, list):
            raise WorkerError("UNSUPPORTED", "set and erase must be lists")
        slots = []
        for ch in sets:
            if not isinstance(ch, dict) or not isinstance(ch.get("slot"), int) or isinstance(ch.get("slot"), bool):
                raise WorkerError("UNSUPPORTED", "every set channel needs an integer slot")
            slots.append(ch["slot"])
        for s in erases:
            if not isinstance(s, int) or isinstance(s, bool):
                raise WorkerError("UNSUPPORTED", "erase entries must be integer slots")
            slots.append(s)
        if len(set(slots)) != len(slots):
            raise WorkerError("UNSUPPORTED", "a slot appears more than once in set/erase")
        for s in slots:
            if not lo <= s <= hi:
                raise WorkerError("UNSUPPORTED", "slot %d is outside this radio's memory range %d-%d" % (s, lo, hi))

        messages, changed = [], []
        immutable_error = self.chirp.chirp_common.ImmutableValueError
        for ch in sets:
            try:
                radio = self._apply_set(cls, radio, rf, ch, messages, changed)
            except immutable_error as exc:
                # The driver fixes this field on this memory (e.g. regulated GMRS/FRS/PMR
                # channels). Fields are set on a detached Memory before set_memory, so the
                # image is unchanged; report a blocking finding instead of crashing.
                m = re.search(r"Field (\w+) is not", str(exc))
                field = m.group(1) if m else "a setting"
                messages.append({"number": ch.get("slot"), "level": "error",
                                 "text": "the radio fixes %s on this memory; it cannot be changed" % field})
        for slot in erases:
            radio = self._apply_erase(cls, radio, rf, slot, messages, changed)

        candidate = self._packed(radio)
        fresh = self._load(cls, candidate)
        memories = []
        for n in sorted(set(changed)):
            memories.append(memory_view(fresh.get_memory(n)))
        self.ok(rid, {"imageB64": base64.b64encode(candidate).decode("ascii"), "size": len(candidate),
                      "sha256": hashlib.sha256(candidate).hexdigest(), "memories": memories,
                      "messages": messages})

    def _guarded(self, cls, radio, slot, action, messages):
        """Run a driver mutation; on exception restore the pre-mutation image."""
        snapshot = self._packed(radio)
        try:
            action()
            return radio, True
        except Exception as exc:
            messages.append({"number": slot, "level": "error",
                             "text": sanitize("radio driver rejected the change (%s: %s)" % (type(exc).__name__, exc))})
            return self._load(cls, snapshot), False

    def _apply_erase(self, cls, radio, rf, slot, messages, changed):
        mem = radio.get_memory(slot)
        if mem.empty:
            return radio
        if not getattr(rf, "can_delete", True):
            messages.append({"number": slot, "level": "error", "text": "this radio does not support deleting memories"})
            return radio
        radio, ok = self._guarded(cls, radio, slot, lambda: radio.erase_memory(slot), messages)
        if ok:
            changed.append(slot)
        return radio

    def _apply_set(self, cls, radio, rf, ch, messages, changed):
        slot = ch["slot"]

        def fail(text):
            messages.append({"number": slot, "level": "error", "text": text})
            return radio

        try:
            name, rx_mhz, tx_mhz, mode = ch["name"], ch["rxMHz"], ch["txMHz"], ch["mode"]
        except KeyError as exc:
            return fail("channel is missing required field %s" % exc)
        if not isinstance(name, str) or not isinstance(rx_mhz, (int, float)) or isinstance(rx_mhz, bool) \
                or not (tx_mhz is None or (isinstance(tx_mhz, (int, float)) and not isinstance(tx_mhz, bool))) \
                or not isinstance(mode, str):
            return fail("channel fields have the wrong types")
        rx_hz = int(round(rx_mhz * 1e6))
        tx_hz = None if tx_mhz is None else int(round(tx_mhz * 1e6))
        if not 0 < rx_hz <= MAX_HZ or (tx_hz is not None and not 0 < tx_hz <= MAX_HZ):
            return fail("frequency out of range")
        if mode not in SQUAWK_MODES_FROM_CHIRP:
            return fail("mode %s cannot be written through the CHIRP mapping" % mode)
        want_tx_sq, want_rx_sq = ch.get("txSquelch"), ch.get("rxSquelch")
        for sq in (want_tx_sq, want_rx_sq):
            err = _check_squelch(sq)
            if err:
                return fail(err)
        want_skip = bool(ch.get("scanSkip", False))

        mem = radio.get_memory(slot)
        new = mem.empty
        base = None
        if not new:
            try:
                base = channel_from_memory(mem)
            except _Unmapped:
                base = None
        if new:
            mem = self.chirp.chirp_common.Memory(number=slot)
            mem.empty = False
            if rf.valid_power_levels:
                mem.power = min(rf.valid_power_levels, key=float)  # lowest power for new memories
        touched = new or base is None

        if touched or base["name"] != name:
            mem.name = name
        if touched or int(round(base["rxMHz"] * 1e6)) != rx_hz:
            mem.freq = rx_hz
        # Transmit: only touch duplex/offset if the derived TX would otherwise be wrong.
        try:
            current_tx = tx_hz_from_memory(mem)
        except _Unmapped:
            current_tx = object()
        if touched or current_tx != tx_hz:
            if tx_hz is None:
                if "off" not in rf.valid_duplexes:
                    return fail("radio cannot store receive-only memories")
                mem.duplex = "off"
            elif tx_hz == rx_hz:
                mem.duplex = ""
            else:
                delta = tx_hz - rx_hz
                sign = "+" if delta > 0 else "-"
                if sign in rf.valid_duplexes and abs(delta) <= 70_000_000:
                    mem.duplex, mem.offset = sign, abs(delta)
                elif "split" in rf.valid_duplexes:
                    mem.duplex, mem.offset = "split", tx_hz
                else:
                    return fail("radio cannot represent this transmit frequency")
        if touched or base["mode"] != mode:
            mem.mode = mode
        base_tx_sq = None if touched else base.get("txSquelch")
        base_rx_sq = None if touched else base.get("rxSquelch")
        if touched or not _same_squelch(base_tx_sq, want_tx_sq) or not _same_squelch(base_rx_sq, want_rx_sq):
            if touched and not want_tx_sq and not want_rx_sq:
                mem.tmode = ""
            else:
                err = _apply_squelch(mem, rf, want_tx_sq, want_rx_sq)
                if err:
                    return fail(err)
        if touched or bool(base.get("scanSkip", False)) != want_skip:
            if want_skip:
                if "S" not in rf.valid_skips:
                    return fail("radio does not support scan skip")
                mem.skip = "S"
            elif mem.skip == "S" or touched:
                mem.skip = ""

        # Did anything actually change? (unchanged memories are never re-written)
        if not new:
            before = memory_view(radio.get_memory(slot))
            if memory_view(mem) == before:
                return radio
        for msg in radio.validate_memory(mem):
            level = "error" if isinstance(msg, self.chirp.chirp_common.ValidationError) else "warning"
            messages.append({"number": slot, "level": level, "text": sanitize(msg)})
        if any(m["number"] == slot and m["level"] == "error" for m in messages):
            return radio
        radio, ok = self._guarded(cls, radio, slot, lambda: radio.set_memory(mem), messages)
        if ok:
            changed.append(slot)
        return radio


def _check_squelch(sq):
    if sq is None:
        return None
    if not isinstance(sq, dict):
        return "squelch must be an object"
    if sq.get("type") == "ctcss":
        if set(sq) != {"type", "hz"} or _std_tone(sq.get("hz")) is None:
            return "CTCSS tone must be one of the 50 standard tones"
        return None
    if sq.get("type") == "dcs":
        if set(sq) != {"type", "code", "polarity"} or sq.get("code") not in STANDARD_DCS or sq.get("polarity") not in ("N", "I"):
            return "DCS must use a standard code with polarity N or I"
        return None
    return "unknown squelch type"


def _apply_squelch(mem, rf, tx, rx):
    """Pick the simplest CHIRP tone mode for the (tx, rx) pair; returns an error text or None."""
    def kind(s):
        return None if s is None else s["type"]

    pol = list((mem.dtcs_polarity or "NN") + "NN")[:2]
    tmode, cross = None, None
    if tx is None and rx is None:
        tmode = ""
    elif kind(tx) == "ctcss" and rx is None:
        tmode = "Tone"
    elif kind(tx) == "ctcss" and kind(rx) == "ctcss" and _std_tone(tx["hz"]) == _std_tone(rx["hz"]):
        tmode = "TSQL"
    elif kind(tx) == "dcs" and kind(rx) == "dcs" and tx["code"] == rx["code"]:
        tmode = "DTCS"
    else:
        tmode = "Cross"
        cross = "%s->%s" % ({"ctcss": "Tone", "dcs": "DTCS", None: ""}[kind(tx)],
                            {"ctcss": "Tone", "dcs": "DTCS", None: ""}[kind(rx)])
    if tmode not in rf.valid_tmodes:
        return "radio does not support tone mode %s" % (tmode or "none")
    if cross is not None and cross not in rf.valid_cross_modes:
        return "radio does not support cross mode %s" % cross
    if tmode == "Tone":
        mem.rtone = _std_tone(tx["hz"])
    elif tmode == "TSQL":
        mem.ctone = _std_tone(tx["hz"])
    elif tmode == "DTCS":
        mem.dtcs = tx["code"]
        pol = [_chirp_pol(tx["polarity"]), _chirp_pol(rx["polarity"])]
    elif tmode == "Cross":
        if kind(tx) == "ctcss":
            mem.rtone = _std_tone(tx["hz"])
        elif kind(tx) == "dcs":
            mem.dtcs = tx["code"]
            pol[0] = _chirp_pol(tx["polarity"])
        if kind(rx) == "ctcss":
            mem.ctone = _std_tone(rx["hz"])
        elif kind(rx) == "dcs":
            mem.rx_dtcs = rx["code"]
            pol[1] = _chirp_pol(rx["polarity"])
        mem.cross_mode = cross
    mem.tmode = tmode
    mem.dtcs_polarity = "".join(pol)
    return None


def main(argv=None):
    parser = argparse.ArgumentParser(description="Squawk CHIRP worker (adapter contract v2)")
    parser.add_argument("--chirp-src", required=True, help="path to the pinned CHIRP source tree")
    args = parser.parse_args(argv)
    out = _isolate_stdout()
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    Worker(Chirp(args.chirp_src), out).run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
