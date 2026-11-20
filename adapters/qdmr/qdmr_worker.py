#!/usr/bin/env python3
"""Squawk QDMR worker: adapter contract v3 over line-delimited JSON on stdio.

Specification: docs/design/QDMR-WORKER.md. Envelope and error codes:
schemas/adapter-protocol-v3.schema.json, schemas/adapter-error-codes-v1.json.

Safety properties (checked by adapters/qdmr/test_qdmr_worker.py):
  * There is NO write method. dmrconf is only ever run with an allowlisted command
    (encode, decode, read) or the info flags --version / --list-radios; every
    argument is validated against an allowlist before execution, so device-
    changing commands and flags cannot be passed at all.
  * dmrconf runs as an argv list (never a shell), with a scrubbed environment,
    a private HOME and working directory, bounded output and timeouts; cancel
    kills its process group. Serial ports are only listed, never opened, except
    by `dmrconf read` inside read_image after an explicit request.
  * QDMR YAML is parsed with a hardened loader: no aliases/anchors, size, depth and
    node limits, YAML 1.1 yes/no/on/off kept as strings, custom scalar tags such
    as !default round-tripped verbatim.
  * encode_profile changes only the QDMR keys whose Squawk mapping differs from the
    base codeplug (lossless merge) and reports, as errors, any entity that
    QDMR's re-encode changes although Squawk did not touch it.
  * Stdout carries protocol frames only (fd 1 is re-pointed at stderr).

Launch (by the Rust supervisor):
  <venv>/bin/python -I -B adapters/qdmr/qdmr_worker.py --dmrconf <path>
with a scrubbed environment and HOME=<session temp dir>.
"""
import argparse
import atexit
import base64
import datetime
import decimal
import glob
import hashlib
import json
import logging
import os
import queue
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

CONTRACT_VERSION = 3
ADAPTER_VERSION = "0.3.0"
EXPECTED_DMRCONF = "0.15.1"
METHODS = ["hello", "probe", "capabilities", "discover", "read_image", "decode", "cancel",
           "list_models", "identify_image", "encode", "export_image", "encode_profile"]
MODEL_PREFIX = "qdmr:"
MAX_IMAGE_BYTES = 16 * 1024 * 1024
MAX_YAML_BYTES = 8 * 1024 * 1024
MAX_YAML_DEPTH = 64
MAX_YAML_NODES = 200_000
MAX_CAPTURE = 64 * 1024
TIMEOUT_INFO = 15
TIMEOUT_CODEC = 60
TIMEOUT_READ = 15 * 60
HEARTBEAT_S = 2.0
ID_RE = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")
KEY_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")

STANDARD_TONES = (67.0, 69.3, 71.9, 74.4, 77.0, 79.7, 82.5, 85.4, 88.5, 91.5, 94.8, 97.4, 100.0, 103.5, 107.2,
                  110.9, 114.8, 118.8, 123.0, 127.3, 131.8, 136.5, 141.3, 146.2, 151.4, 156.7, 159.8, 162.2, 165.5,
                  167.9, 171.3, 173.8, 177.3, 179.9, 183.5, 186.2, 189.9, 192.8, 196.6, 199.5, 203.5, 206.5, 210.7,
                  218.1, 225.7, 229.1, 233.6, 241.8, 250.3, 254.1)
STANDARD_DCS = (23, 25, 26, 31, 32, 36, 43, 47, 51, 53, 54, 65, 71, 72, 73, 74, 114, 115, 116, 122, 125, 131, 132,
                134, 143, 145, 152, 155, 156, 162, 165, 172, 174, 205, 212, 223, 225, 226, 243, 244, 245, 246, 251,
                252, 255, 261, 263, 265, 266, 271, 274, 306, 311, 315, 325, 331, 332, 343, 346, 351, 356, 364, 365,
                371, 411, 412, 413, 423, 431, 432, 445, 446, 452, 454, 455, 462, 464, 465, 466, 503, 506, 516, 523,
                526, 532, 546, 565, 606, 612, 624, 627, 631, 632, 654, 662, 664, 703, 712, 723, 731, 732, 734, 743,
                754)

# dmrconf argument allowlist: anything else is refused before execution.
_COMMANDS = ("encode", "decode", "read")
_INFO_FLAGS = ("--version", "--list-radios")
_VALUE_FLAGS = ("--radio=", "--device=", "--loglevel=")

_PRIVATE_DIR = tempfile.mkdtemp(prefix="squawk-qdmr-")
atexit.register(shutil.rmtree, _PRIVATE_DIR, True)
_PROTO_OUT = None


def _isolate_stdout():
    """Keep fd 1 for protocol frames only; everything else printed goes to stderr."""
    global _PROTO_OUT
    if _PROTO_OUT is None:
        proto_fd = os.dup(1)
        os.dup2(2, 1)
        sys.stdout = sys.stderr
        _PROTO_OUT = os.fdopen(proto_fd, "w", encoding="utf-8", buffering=1)
    return _PROTO_OUT


class WorkerError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


class Cancelled(Exception):
    pass


class _Unmapped(Exception):
    pass


_PATH_RE = re.compile(r"(/dev/[^\s'\",:]+|/Users/[^\s'\",:]+|/home/[^\s'\",:]+|/private/[^\s'\",:]+|/tmp/[^\s'\",:]+"
                      r"|/var/folders/[^\s'\",:]+|[A-Za-z]:\\[^\s'\",:]+|COM\d+)")
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


def sanitize(text, *secrets):
    text = _ANSI_RE.sub("", str(text))
    for s in secrets:
        if s:
            text = text.replace(str(s), "<port>")
    return _PATH_RE.sub("<path>", text)[:500]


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


# ---- hardened YAML ----------------------------------------------------------------
class Tagged:
    """A scalar carrying a custom YAML tag (e.g. QDMR's `!default ""`), round-tripped verbatim."""
    __slots__ = ("tag", "value")

    def __init__(self, tag, value):
        self.tag, self.value = tag, value

    def __eq__(self, other):
        return isinstance(other, Tagged) and (self.tag, self.value) == (other.tag, other.value)

    def __hash__(self):
        return hash((self.tag, self.value))

    def __repr__(self):
        return "Tagged(%r, %r)" % (self.tag, self.value)


class YamlRejected(Exception):
    pass


_YAML = {}


def _yaml():
    """Build the hardened loader/dumper once (PyYAML imported lazily so probe works without it)."""
    if _YAML:
        return _YAML
    import yaml

    # A minimal, explicit implicit-typing table (YAML 1.2 core-like). PyYAML's YAML 1.1 defaults would turn
    # QDMR's `Off`/`yes` into booleans, `0123` into octal 83, `1:20` into 80, and `<<` into a merge key,
    # silently changing the codeplug on re-dump. Anything not matched here stays a string, dumped verbatim.
    table = [
        ("tag:yaml.org,2002:bool", re.compile(r"^(?:true|True|TRUE|false|False|FALSE)$"), "tTfF"),
        ("tag:yaml.org,2002:int", re.compile(r"^[-+]?(?:0|[1-9][0-9]*)$"), "-+0123456789"),
        ("tag:yaml.org,2002:float", re.compile(r"^[-+]?(?:[0-9]+\.[0-9]*|\.[0-9]+)(?:[eE][-+]?[0-9]+)?$"), "-+0123456789."),
        ("tag:yaml.org,2002:null", re.compile(r"^(?:~|null|Null|NULL|)$"), ["~", "n", "N", ""]),
    ]

    def resolvers(_base):
        out = {}
        for tag, rx, firsts in table:
            for first in firsts:
                out.setdefault(first, []).append((tag, rx))
        return out

    class Loader(yaml.SafeLoader):
        def __init__(self, stream):
            super().__init__(stream)
            self._depth = 0
            self._nodes = 0

        def compose_node(self, parent, index):
            if self.check_event(yaml.AliasEvent):
                raise YamlRejected("YAML aliases are not allowed")
            event = self.peek_event()
            if getattr(event, "anchor", None):
                raise YamlRejected("YAML anchors are not allowed")
            self._depth += 1
            self._nodes += 1
            if self._depth > MAX_YAML_DEPTH:
                raise YamlRejected("YAML nesting is too deep")
            if self._nodes > MAX_YAML_NODES:
                raise YamlRejected("YAML document has too many nodes")
            try:
                return super().compose_node(parent, index)
            finally:
                self._depth -= 1

    Loader.yaml_implicit_resolvers = resolvers(yaml.SafeLoader)

    def construct_tagged(loader, suffix, node):
        if not isinstance(node, yaml.ScalarNode):
            raise YamlRejected("custom tags are only supported on scalars")
        return Tagged(node.tag, loader.construct_scalar(node))

    Loader.add_multi_constructor("!", construct_tagged)

    class Dumper(yaml.SafeDumper):
        pass

    Dumper.yaml_implicit_resolvers = resolvers(yaml.SafeDumper)
    # The dumper also treats `<<` and `=` as special, so such strings are quoted on output and no other YAML
    # parser (dmrconf's included) can read them as a merge key or value key.
    for tag, rx, first in (("tag:yaml.org,2002:merge", re.compile(r"^(?:<<)$"), "<"),
                           ("tag:yaml.org,2002:value", re.compile(r"^(?:=)$"), "=")):
        Dumper.yaml_implicit_resolvers.setdefault(first, []).append((tag, rx))
    Dumper.add_representer(Tagged, lambda d, t: d.represent_scalar(t.tag, t.value))
    _YAML.update(yaml=yaml, Loader=Loader, Dumper=Dumper)
    return _YAML


def yaml_load(text):
    if len(text.encode("utf-8")) > MAX_YAML_BYTES:
        raise WorkerError("INVALID_IMAGE", "codeplug YAML exceeds %d bytes" % MAX_YAML_BYTES)
    y = _yaml()
    loader = y["Loader"](text)
    try:
        doc = loader.get_single_data()
    except YamlRejected as exc:
        raise WorkerError("INVALID_IMAGE", "codeplug YAML rejected: %s" % exc)
    except (y["yaml"].YAMLError, RecursionError, ValueError, TypeError) as exc:
        raise WorkerError("INVALID_IMAGE", "codeplug YAML could not be parsed (%s)" % type(exc).__name__)
    finally:
        loader.dispose()
    if not isinstance(doc, dict):
        raise WorkerError("INVALID_IMAGE", "codeplug YAML is not a mapping")
    return doc


def yaml_dump(doc):
    y = _yaml()
    return y["yaml"].dump(doc, Dumper=y["Dumper"], sort_keys=False, allow_unicode=True,
                          default_flow_style=False, explicit_start=True, width=4096)


def to_json(obj):
    """QDMR YAML value -> JSON-safe value (Tagged -> {"$tag", "value"})."""
    if isinstance(obj, Tagged):
        return {"$tag": obj.tag, "value": to_json(obj.value)}
    if isinstance(obj, dict):
        return {str(k): to_json(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [to_json(v) for v in obj]
    if isinstance(obj, float) and (obj != obj or obj in (float("inf"), float("-inf"))):
        return str(obj)
    if obj is None or isinstance(obj, (bool, int, float, str)):
        return obj
    return str(obj)


def looks_like_yaml(data):
    head = data[:64].lstrip()
    return head.startswith(b"---") or head.startswith(b"version:")


# ---- dmrconf ------------------------------------------------------------------------
class Dmrconf:
    def __init__(self, path, worker):
        self.path = path
        self.worker = worker
        self._version = None
        self._version_checked = False
        self._radios = None

    def _env(self):
        home = os.environ.get("HOME") or _PRIVATE_DIR
        return {"PATH": "/usr/bin:/bin", "HOME": home, "LANG": "en_US.UTF-8", "LC_ALL": "en_US.UTF-8",
                "QT_QPA_PLATFORM": "offscreen", "TMPDIR": _PRIVATE_DIR}

    @staticmethod
    def _check_args(args):
        if not args:
            raise WorkerError("INTERNAL", "empty dmrconf command")
        if args[0] in _INFO_FLAGS and len(args) == 1:
            return
        positional = [a for a in args if not a.startswith("-")]
        if not positional or positional[0] not in _COMMANDS:
            raise WorkerError("INTERNAL", "dmrconf command is not allowlisted")
        for a in args:
            if a.startswith("-"):
                if not any(a.startswith(p) and len(a) > len(p) for p in _VALUE_FLAGS):
                    raise WorkerError("INTERNAL", "dmrconf option is not allowlisted")
                if a.startswith("--radio=") and not KEY_RE.match(a[len("--radio="):]):
                    raise WorkerError("INTERNAL", "dmrconf radio key is not valid")
                if a.startswith("--loglevel=") and a != "--loglevel=warning":
                    raise WorkerError("INTERNAL", "dmrconf log level is fixed")
                if a.startswith("--device=") and positional[0] != "read":
                    raise WorkerError("INTERNAL", "a device is only passed to read")
        if len(positional) != (2 if positional[0] == "read" else 3):
            raise WorkerError("INTERNAL", "dmrconf file arguments are not as expected")
        for a in positional[1:]:
            if not os.path.realpath(a).startswith(os.path.realpath(_PRIVATE_DIR) + os.sep):
                raise WorkerError("INTERNAL", "dmrconf file argument outside the private directory")

    def run(self, args, timeout, heartbeat=None, timeout_code="INTERNAL"):
        """Run dmrconf (argv list, no shell) for the current request. Returns (exit code, stdout, stderr).

        A cancel for the current request kills dmrconf's whole process group."""
        self._check_args(args)
        rid = self.worker.current
        if rid is not None and self.worker.is_cancelled(rid):
            raise Cancelled()
        try:
            proc = subprocess.Popen([self.path] + list(args), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, env=self._env(), cwd=_PRIVATE_DIR, start_new_session=True)
        except OSError as exc:
            raise WorkerError("NOT_INSTALLED", "dmrconf could not be started (%s)" % type(exc).__name__)
        if rid is not None:
            self.worker.set_active(rid, proc)
            if self.worker.is_cancelled(rid):  # cancel raced with the start
                self._kill(proc)
        out_chunks, err_chunks = [], []

        def drain(stream, sink):
            total = 0
            for chunk in iter(lambda: stream.read(4096), b""):
                if total < MAX_CAPTURE:
                    sink.append(chunk[: MAX_CAPTURE - total])
                total += len(chunk)

        threads = [threading.Thread(target=drain, args=(proc.stdout, out_chunks), daemon=True),
                   threading.Thread(target=drain, args=(proc.stderr, err_chunks), daemon=True)]
        for t in threads:
            t.start()
        started = time.monotonic()
        last_beat = started
        beats = 0
        try:
            while True:
                try:
                    proc.wait(timeout=0.2)
                    break
                except subprocess.TimeoutExpired:
                    pass
                if rid is not None and self.worker.is_cancelled(rid):
                    self._kill(proc)
                    raise Cancelled()
                now = time.monotonic()
                if now - started > timeout:
                    self._kill(proc)
                    raise WorkerError(timeout_code, "dmrconf did not finish within %d s; it was stopped" % timeout)
                if heartbeat and now - last_beat >= HEARTBEAT_S:
                    beats += 1
                    last_beat = now
                    heartbeat(beats)
        finally:
            if rid is not None:
                self.worker.set_active(None, None)
            for t in threads:
                t.join(timeout=2)
        if rid is not None and self.worker.is_cancelled(rid):
            raise Cancelled()
        return proc.returncode, b"".join(out_chunks).decode("utf-8", "replace"), b"".join(err_chunks).decode("utf-8", "replace")

    @staticmethod
    def _kill(proc):
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            try:
                proc.kill()
            except OSError:
                pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass

    def version(self):
        if not self._version_checked:
            self._version_checked = True
            if self.path and os.path.isfile(self.path) and os.access(self.path, os.X_OK):
                try:
                    code, out, err = self.run(["--version"], TIMEOUT_INFO)
                    m = re.search(r"dmrconf\s+(\d+\.\d+(?:\.\d+)?)", out + err)
                    self._version = m.group(1) if (code == 0 and m) else None
                except WorkerError:
                    self._version = None
        return self._version

    def ensure(self):
        v = self.version()
        if v is None:
            raise WorkerError("NOT_INSTALLED", "dmrconf was not found or did not report a version; run scripts/qdmr-dev-setup.sh")
        if v != EXPECTED_DMRCONF:
            raise WorkerError("NOT_INSTALLED", "dmrconf %s found; Squawk is tested with %s" % (v, EXPECTED_DMRCONF))

    def radios(self):
        """{key: (name, manufacturer)} from `dmrconf --list-radios`."""
        if self._radios is None:
            self.ensure()
            code, out, err = self.run(["--list-radios"], TIMEOUT_INFO)
            radios = {}
            for line in out.splitlines():
                parts = [p.strip() for p in line.split("|")]
                if len(parts) == 3 and KEY_RE.match(parts[0]) and parts[0] != "key":
                    radios[parts[0]] = (parts[1], parts[2])
            if code != 0 or not radios:
                raise WorkerError("NOT_INSTALLED", "dmrconf --list-radios returned no radios")
            self._radios = radios
        return self._radios


_DMRCONF_LINE = re.compile(r"^(ERROR|WARNING|FATAL|Error|Warning|Fatal)\b(?: in [^:]*)?:\s*(.*)$")


def dmrconf_messages(stderr):
    """dmrconf stderr ("ERROR in file@line: text") -> contract messages (codeplug-level: number -1)."""
    out = []
    for line in _ANSI_RE.sub("", stderr).splitlines():
        m = _DMRCONF_LINE.match(line.strip())
        if not m:
            continue
        level = "warning" if m.group(1).upper().startswith("WARN") else "error"
        out.append({"number": -1, "level": level, "text": sanitize("dmrconf: " + m.group(2))})
    return out[:50]


# ---- mapping helpers ----------------------------------------------------------------
_UNITS = {"hz": 1, "khz": 1_000, "mhz": 1_000_000, "ghz": 1_000_000_000}


def parse_freq_hz(value):
    """QDMR frequency ("439.5625 MHz", "145 MHz" or a bare MHz number) -> integer Hz."""
    if isinstance(value, bool) or value is None:
        raise _Unmapped("frequency missing")
    if isinstance(value, (int, float)):
        num, unit = decimal.Decimal(repr(value)), "mhz"
    else:
        m = re.fullmatch(r"\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]*)\s*", str(value))
        if not m:
            raise _Unmapped("frequency %r not understood" % str(value)[:30])
        num, unit = decimal.Decimal(m.group(1)), (m.group(2) or "MHz").lower()
    if unit not in _UNITS:
        raise _Unmapped("frequency unit %r not understood" % unit)
    hz = num * _UNITS[unit]
    if hz != hz.to_integral_value():
        raise _Unmapped("frequency finer than 1 Hz")
    hz = int(hz)
    if not 0 < hz <= 6_000_000_000:
        raise _Unmapped("frequency out of range")
    return hz


def fmt_freq(hz):
    d = (decimal.Decimal(int(hz)) / decimal.Decimal(1_000_000)).normalize()
    text = format(d, "f")
    return "%s MHz" % text


def mhz(hz):
    return hz / 1e6


def _tone_hz(value):
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        v = float(value)
    else:
        m = re.fullmatch(r"\s*([0-9]+(?:\.[0-9]+)?)\s*(?:Hz)?\s*", str(value))
        if not m:
            raise _Unmapped("tone %r not understood" % str(value)[:20])
        v = float(m.group(1))
    for t in STANDARD_TONES:
        if abs(t - v) < 1e-6:
            return t
    raise _Unmapped("tone %s Hz is not one of the 50 standard CTCSS tones" % v)


def _dcs(value):
    if isinstance(value, int) and not isinstance(value, bool):
        code, pol = abs(value), ("I" if value < 0 else "N")
    else:
        m = re.fullmatch(r"\s*([niNI]?)0*([0-7]{1,3})([niNI]?)\s*", str(value))
        if not m:
            raise _Unmapped("DCS %r not understood" % str(value)[:20])
        flag = (m.group(1) or m.group(3) or "n").upper()
        code, pol = int(m.group(2)), ("I" if flag == "I" else "N")
    if code not in STANDARD_DCS:
        raise _Unmapped("DCS code %s is not one of the 104 standard codes" % code)
    return {"type": "dcs", "code": code, "polarity": pol}


def squelch_from_tone(tone):
    if tone is None:
        return None
    if isinstance(tone, Tagged):
        raise _Unmapped("tagged tone values are not represented")
    if not isinstance(tone, dict) or len(tone) != 1:
        raise _Unmapped("tone setting not understood")
    (kind, value), = tone.items()
    if kind == "ctcss":
        return {"type": "ctcss", "hz": _tone_hz(value)}
    if kind == "dcs":
        return _dcs(value)
    raise _Unmapped("%s tones are not represented" % kind)


def tone_from_squelch(sq):
    if sq is None:
        return None
    if sq.get("type") == "ctcss":
        return {"ctcss": "%s Hz" % format(decimal.Decimal(repr(float(sq["hz"]))), "f")}
    if sq.get("type") == "dcs":
        return {"dcs": "%s%03d" % ("i" if sq.get("polarity") == "I" else "n", int(sq["code"]))}
    raise WorkerError("UNSUPPORTED", "squelch type not understood")


def _good_name(name, limit):
    return isinstance(name, str) and name.strip() != "" and len(name) <= limit


ADMIT_TO_SQUAWK = {"Always": "always", "Free": "channel-free", "ColorCode": "color-code"}
ADMIT_TO_QDMR = {v: k for k, v in ADMIT_TO_SQUAWK.items()}
CONTACT_TYPES = {"GroupCall": "group", "PrivateCall": "private", "AllCall": "all-call"}
CONTACT_TYPES_QDMR = {v: k for k, v in CONTACT_TYPES.items()}
DMR_CHANNEL_KINDS = ("dmr", "digital")
FM_CHANNEL_KINDS = ("fm", "analog")


def _single(item):
    """{"dmr": {...}} -> ("dmr", {...}); raises _Unmapped otherwise."""
    if isinstance(item, dict) and len(item) == 1:
        (kind, data), = item.items()
        if isinstance(data, dict):
            return kind, data
    raise _Unmapped("entry structure not understood")


def _ref(value):
    """A reference value that is set (not a tagged default / empty)."""
    if value is None or isinstance(value, Tagged) or value == "":
        return None
    return str(value)


def map_channel(item, index, contact_ids, group_ids, radio_ids):
    kind, d = _single(item)
    cid = d.get("id")
    if not isinstance(cid, str) or not ID_RE.match(cid):
        raise _Unmapped("channel id not representable")
    name = d.get("name")
    if not isinstance(name, str) or not name.strip():
        raise _Unmapped("channel has no name")
    if len(name) > 32:
        raise _Unmapped("name longer than 32 characters")
    rx = parse_freq_hz(d.get("rxFrequency"))
    rx_only = d.get("rxOnly") is True
    tx = None if rx_only else parse_freq_hz(d.get("txFrequency"))
    ch = {"id": cid, "name": name, "rxMHz": mhz(rx), "txMHz": None if tx is None else mhz(tx), "source": "import", "slot": index}
    admit = ADMIT_TO_SQUAWK.get(d.get("admit")) if isinstance(d.get("admit"), str) else None
    if kind in DMR_CHANNEL_KINDS:
        cc = d.get("colorCode")
        if not isinstance(cc, int) or isinstance(cc, bool) or not 0 <= cc <= 15:
            raise _Unmapped("colour code missing or out of range")
        ts = {"TS1": 1, "TS2": 2}.get(d.get("timeSlot"))
        if ts is None:
            raise _Unmapped("time slot missing or not TS1/TS2")
        ch.update(mode="DMR", colorCode=cc, timeSlot=ts)
        contact = _ref(d.get("contact"))
        if contact and contact in contact_ids:
            ch["contactId"] = contact
        group = _ref(d.get("groupList"))
        if group and group in group_ids:
            ch["groupListId"] = group
        rid = _ref(d.get("radioId"))
        if rid and rid in radio_ids:
            ch["radioId"] = rid
        if admit:
            ch["admit"] = admit
    elif kind in FM_CHANNEL_KINDS:
        bw = d.get("bandwidth")
        if bw not in ("Narrow", "Wide"):
            raise _Unmapped("bandwidth %r not represented" % str(bw)[:20])
        ch["mode"] = "NFM" if bw == "Narrow" else "FM"
        tx_sq = squelch_from_tone(d.get("txTone"))
        rx_sq = squelch_from_tone(d.get("rxTone"))
        if tx_sq:
            ch["txSquelch"] = tx_sq
        if rx_sq:
            ch["rxSquelch"] = rx_sq
        if admit:
            ch["admit"] = admit
    else:
        raise _Unmapped("%s channels are not represented" % kind)
    return ch


def map_contact(item):
    kind, d = _single(item)
    if kind != "dmr":
        raise _Unmapped("%s contacts are not represented" % kind)
    cid, name, number, ctype = d.get("id"), d.get("name"), d.get("number"), d.get("type")
    if not isinstance(cid, str) or not ID_RE.match(cid):
        raise _Unmapped("contact id not representable")
    if not _good_name(name, 64):
        raise _Unmapped("contact name empty or longer than 64 characters")
    if ctype not in CONTACT_TYPES:
        raise _Unmapped("contact type %r not represented" % str(ctype)[:20])
    if not isinstance(number, int) or isinstance(number, bool) or not 1 <= number <= 16777215:
        raise _Unmapped("DMR number out of range")
    kind_s = CONTACT_TYPES[ctype]
    if kind_s == "all-call" and number != 16777215:
        raise _Unmapped("all-call contact must be 16777215")
    return {"id": cid, "name": name, "dmrId": number, "kind": kind_s}


def map_radio_id(item):
    kind, d = _single(item)
    if kind != "dmr":
        raise _Unmapped("%s radio IDs are not represented" % kind)
    rid, name, number = d.get("id"), d.get("name"), d.get("number")
    if not isinstance(rid, str) or not ID_RE.match(rid):
        raise _Unmapped("radio id not representable")
    if not _good_name(name, 64):
        raise _Unmapped("radio ID name empty or longer than 64 characters")
    if not isinstance(number, int) or isinstance(number, bool) or not 1 <= number <= 16777215:
        raise _Unmapped("DMR ID out of range")
    return {"id": rid, "name": name, "dmrId": number}


def map_group_list(item, contact_ids):
    if not isinstance(item, dict):
        raise _Unmapped("group list structure not understood")
    gid, name, contacts = item.get("id"), item.get("name"), item.get("contacts") or []
    if not isinstance(gid, str) or not ID_RE.match(gid):
        raise _Unmapped("group list id not representable")
    if not _good_name(name, 70):
        raise _Unmapped("group list name empty or longer than 70 characters")
    if not isinstance(contacts, list):
        raise _Unmapped("group list contacts not a list")
    members = []
    for c in contacts:
        c = _ref(c)
        if c in contact_ids and c not in members:
            members.append(c)
    return {"id": gid, "name": name, "contactIds": members}


def map_zone(item, channel_ids):
    if not isinstance(item, dict):
        raise _Unmapped("zone structure not understood")
    zid, name = item.get("id"), item.get("name")
    if not isinstance(zid, str) or not ID_RE.match(zid):
        raise _Unmapped("zone id not representable")
    if not _good_name(name, 70):
        raise _Unmapped("zone name empty or longer than 70 characters")

    def members(key):
        out = []
        for c in item.get(key) or []:
            c = _ref(c)
            if c in channel_ids and c not in out:
                out.append(c)
        return out

    zone = {"id": zid, "name": name, "channelIds": members("A")}
    b = members("B")
    if b:
        zone["channelIdsB"] = b
    return zone


ENTITY_LISTS = (("radioIDs", "radioId"), ("contacts", "contact"), ("groupLists", "groupList"), ("channels", "channel"),
                ("zones", "zone"), ("positioning", "positioning"), ("roamingChannels", "roamingChannel"),
                ("roamingZones", "roamingZone"), ("scanLists", "scanList"))
LIST_KIND = dict(ENTITY_LISTS)


def _item_id(item):
    if isinstance(item, dict):
        if isinstance(item.get("id"), str):
            return item["id"]
        if len(item) == 1:
            inner = next(iter(item.values()))
            if isinstance(inner, dict) and isinstance(inner.get("id"), str):
                return inner["id"]
    return None


def entity_views(doc):
    """Lossless per-entity views keyed "<kind>:<id>" (docs/design/QDMR-WORKER.md)."""
    views, seen = [], set()

    def add(kind, eid, data):
        key = "%s:%s" % (kind, eid)
        n = 2
        while key in seen:
            key = "%s:%s#%d" % (kind, eid, n)
            n += 1
        seen.add(key)
        views.append({"key": key, "kind": kind, "id": eid, "data": to_json(data)})

    for top, value in doc.items():
        top = str(top)
        if top == "settings":
            add("settings", "", value)
        elif top in LIST_KIND and isinstance(value, list):
            for i, item in enumerate(value):
                add(LIST_KIND[top], _item_id(item) or "#%d" % i, item)
        else:
            add("other", top, value)
    return views


MAPPED_KINDS = (("radioIDs", "radioIds", "radioId"), ("contacts", "contacts", "contact"),
                ("groupLists", "groupLists", "groupList"), ("channels", "channels", "channel"), ("zones", "zones", "zone"))
PKEY_OF_KIND = {kind: pkey for _top, pkey, kind in MAPPED_KINDS}


def map_doc(doc):
    """QDMR doc -> (mapped Squawk lists, unmapped list, unmappable {kind: {id: reason}}). Does not modify doc."""
    unmapped = []
    unmappable = {kind: {} for _t, _p, kind in MAPPED_KINDS}

    def skip(kind, eid, reason, number):
        unmapped.append({"number": number, "reason": sanitize("%s %s: %s" % (kind, eid or "?", reason))})
        if eid:
            unmappable[kind].setdefault(eid, reason)

    def collect(top, kind, fn):
        out, ids = [], set()
        items = doc.get(top)
        if items is None:
            return out, ids
        if not isinstance(items, list):
            skip(kind, None, "%s is not a list" % top, -1)
            return out, ids
        for i, item in enumerate(items):
            eid = _item_id(item)
            number = i if kind == "channel" else -1
            try:
                obj = fn(item, i)
            except _Unmapped as exc:
                skip(kind, eid, str(exc), number)
                continue
            if obj["id"] in ids:
                skip(kind, eid, "duplicate id", number)
                continue
            ids.add(obj["id"])
            out.append(obj)
        return out, ids

    radio_ids, rid_set = collect("radioIDs", "radioId", lambda it, i: map_radio_id(it))
    contacts, contact_set = collect("contacts", "contact", lambda it, i: map_contact(it))
    groups, group_set = collect("groupLists", "groupList", lambda it, i: map_group_list(it, contact_set))
    channels, channel_set = collect("channels", "channel", lambda it, i: map_channel(it, i, contact_set, group_set, rid_set))
    zones, _ = collect("zones", "zone", lambda it, i: map_zone(it, channel_set))
    settings = doc.get("settings") if isinstance(doc.get("settings"), dict) else {}
    default_id = _ref(settings.get("defaultID"))
    mapped = {"radioIds": radio_ids, "contacts": contacts, "groupLists": groups, "channels": channels, "zones": zones,
              "defaultRadioId": default_id if default_id in rid_set else None}
    return mapped, unmapped, unmappable


def build_profile(doc, model_id, info, raw):
    """QDMR doc -> (profile v3, unmapped list)."""
    mapped, unmapped, _ = map_doc(doc)
    sha = hashlib.sha256(raw).hexdigest()
    name, manufacturer = info
    profile = {
        "schemaVersion": 3, "id": "radio-%s" % sha[:12], "name": ("%s %s codeplug" % (manufacturer, name))[:70],
        "revision": 1, "targetRadioModel": model_id, "channels": mapped["channels"], "contacts": mapped["contacts"],
        "zones": mapped["zones"], "radioIds": mapped["radioIds"], "groupLists": mapped["groupLists"],
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    if mapped["defaultRadioId"]:
        profile["defaultRadioId"] = mapped["defaultRadioId"]
    return profile, unmapped


# ---- lossless merge ---------------------------------------------------------------------
class MergeProblem(Exception):
    pass


def _squelch_eq(a, b):
    if a is None or b is None:
        return a is None and b is None
    if not isinstance(a, dict) or not isinstance(b, dict) or a.get("type") != b.get("type"):
        return False
    if a["type"] == "ctcss":
        try:
            return abs(float(a["hz"]) - float(b["hz"])) < 1e-6
        except (KeyError, TypeError, ValueError):
            return False
    return a.get("code") == b.get("code") and a.get("polarity", "N") == b.get("polarity", "N")


def _field_eq(field, a, b):
    if field in ("txSquelch", "rxSquelch"):
        return _squelch_eq(a, b)
    if field in ("rxMHz", "txMHz"):
        if a is None or b is None:
            return a is None and b is None
        try:
            return _want_hz(a, field) == _want_hz(b, field)
        except MergeProblem:
            return False
    return a == b


def _want_hz(value, what):
    """Profile MHz float -> exact integer Hz (Decimal; sub-Hz values are refused)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise MergeProblem("%s must be a number" % what)
    d = decimal.Decimal(repr(float(value))) * 1_000_000
    if d != d.to_integral_value():
        raise MergeProblem("%s is finer than 1 Hz" % what)
    hz = int(d)
    if not 0 < hz <= 6_000_000_000:
        raise MergeProblem("%s is out of range" % what)
    return hz


def _want_name(want, limit):
    name = want.get("name")
    if not _good_name(name, limit):
        raise MergeProblem("name must be 1 to %d characters and not blank" % limit)
    return name


def _want_dmr_id(want):
    value = want.get("dmrId")
    if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= 16777215:
        raise MergeProblem("dmrId must be 1 to 16777215")
    return value


def _want_ids(want, key, optional=False):
    value = want.get(key)
    if value is None and optional:
        return []
    if not isinstance(value, list) or not all(isinstance(x, str) and ID_RE.match(x) for x in value):
        raise MergeProblem("%s must be a list of ids" % key)
    if len(set(value)) != len(value):
        raise MergeProblem("%s lists an id twice" % key)
    return list(value)


def _want_squelch(sq):
    if sq is None:
        return None
    if not isinstance(sq, dict):
        raise MergeProblem("squelch must be an object")
    if sq.get("type") == "ctcss":
        hz = sq.get("hz")
        if isinstance(hz, bool) or not isinstance(hz, (int, float)) or not any(abs(t - hz) < 1e-6 for t in STANDARD_TONES):
            raise MergeProblem("CTCSS tone must be one of the 50 standard tones")
    elif sq.get("type") == "dcs":
        if sq.get("code") not in STANDARD_DCS or sq.get("polarity", "N") not in ("N", "I"):
            raise MergeProblem("DCS code must be one of the 104 standard codes with polarity N or I")
    else:
        raise MergeProblem("squelch type must be ctcss or dcs")
    return tone_from_squelch(sq)


MAPPED_QDMR_KEYS = {"radioId": ("id", "name", "number"), "contact": ("id", "name", "number", "type"),
                    "groupList": ("id", "name", "contacts"), "zone": ("id", "name", "A", "B"),
                    "channel": ("id", "name", "rxFrequency", "txFrequency", "rxOnly", "admit", "colorCode", "timeSlot",
                                "contact", "groupList", "radioId", "bandwidth", "rxTone", "txTone")}


class Merge:
    """Applies a profile v3 to a decoded QDMR doc (docs/design/QDMR-WORKER.md, Merge rules).

    Only Squawk-mapped fields whose value differs are written; every other key is left untouched."""

    def __init__(self, doc, profile):
        self.doc = doc
        self.profile = profile
        self.base, _unmapped, self.unmappable = map_doc(doc)
        self.messages = []
        self.touched = set()   # entity keys Squawk wrote, created or deleted
        self.created = set()
        self.deleted = {}      # id -> kind
        self.wanted = {}       # kind -> {id: profile entity}
        self.base_channel_index = {}
        for i, item in enumerate(doc.get("channels") or [] if isinstance(doc.get("channels"), list) else []):
            eid = _item_id(item)
            if eid is not None:
                self.base_channel_index.setdefault(eid, i)

    def error(self, text):
        self.messages.append({"number": -1, "level": "error", "text": sanitize(text)})

    def warn(self, text):
        self.messages.append({"number": -1, "level": "warning", "text": sanitize(text)})

    def _list(self, top):
        value = self.doc.get(top)
        if value is None:
            value = []
            self.doc[top] = value
        if not isinstance(value, list):
            raise WorkerError("INVALID_IMAGE", "codeplug %s is not a list" % top)
        return value

    def _plist(self, key):
        value = self.profile.get(key, [])
        if not isinstance(value, list) or not all(isinstance(x, dict) and isinstance(x.get("id"), str) for x in value):
            raise WorkerError("UNSUPPORTED", "profile %s must be a list of objects with string ids" % key)
        return value

    def apply(self):
        for top, pkey, kind in MAPPED_KINDS:
            self._sync(top, pkey, kind)
        self._order_channels()
        self._default_radio_id()
        self._check_new_ids()
        self._check_references()
        return self.doc

    def _sync(self, top, pkey, kind):
        items = self._list(top)
        base = {o["id"]: o for o in self.base[pkey]}
        wanted = self.wanted.setdefault(kind, {})
        for want in self._plist(pkey):
            eid = want["id"]
            key = "%s:%s" % (kind, eid)
            if not ID_RE.match(eid):
                self.error("%s id %r is not a valid id" % (kind, eid[:64]))
                continue
            if eid in wanted:
                self.error("%s %s appears twice in the profile" % (kind, eid))
                continue
            wanted[eid] = want
            try:
                if eid in base:
                    item = next(it for it in items if _item_id(it) == eid)
                    if getattr(self, "_update_" + kind)(item, base[eid], want):
                        self.touched.add(key)
                elif eid in self.unmappable[kind]:
                    self.error("%s %s exists in the codeplug but cannot be edited by Squawk (%s)"
                               % (kind, eid, self.unmappable[kind][eid]))
                else:
                    items.append(getattr(self, "_new_" + kind)(want))
                    self.touched.add(key)
                    self.created.add(key)
            except MergeProblem as exc:
                self.error("%s %s: %s" % (kind, eid, exc))
        for eid in base:
            if eid not in wanted:
                for i, it in enumerate(items):
                    if _item_id(it) == eid:
                        del items[i]
                        break
                self.deleted[eid] = kind
                self.touched.add("%s:%s" % (kind, eid))

    # radio IDs / contacts ---------------------------------------------------------------
    def _update_radioId(self, item, base, want):
        _, d = _single(item)
        writes = {}
        name, number = _want_name(want, 64), _want_dmr_id(want)
        if name != base["name"]:
            writes["name"] = name
        if number != base["dmrId"]:
            writes["number"] = number
        d.update(writes)
        return bool(writes)

    def _new_radioId(self, want):
        return {"dmr": {"id": want["id"], "name": _want_name(want, 64), "number": _want_dmr_id(want)}}

    @staticmethod
    def _contact_kind(want, number):
        kind = want.get("kind")
        if kind not in CONTACT_TYPES_QDMR:
            raise MergeProblem("contact kind must be group, private or all-call")
        if kind == "all-call" and number != 16777215:
            raise MergeProblem("all-call contacts use DMR ID 16777215")
        return kind

    def _update_contact(self, item, base, want):
        _, d = _single(item)
        writes = {}
        name, number = _want_name(want, 64), _want_dmr_id(want)
        kind = self._contact_kind(want, number)
        if name != base["name"]:
            writes["name"] = name
        if number != base["dmrId"]:
            writes["number"] = number
        if kind != base["kind"]:
            writes["type"] = CONTACT_TYPES_QDMR[kind]
        d.update(writes)
        return bool(writes)

    def _new_contact(self, want):
        name, number = _want_name(want, 64), _want_dmr_id(want)
        kind = self._contact_kind(want, number)
        return {"dmr": {"id": want["id"], "name": name, "ring": False, "type": CONTACT_TYPES_QDMR[kind], "number": number}}

    # group lists / zones ----------------------------------------------------------------
    @staticmethod
    def _members(base_list, base_mapped, wanted):
        """Squawk's member list plus base members Squawk could not represent (kept, never dropped)."""
        kept = [m for m in (base_list if isinstance(base_list, list) else [])
                if _ref(m) is not None and _ref(m) not in base_mapped]
        return list(wanted) + [m for m in kept if m not in wanted]

    def _update_groupList(self, item, base, want):
        changed = False
        name, members = _want_name(want, 70), _want_ids(want, "contactIds")
        if name != base["name"]:
            item["name"] = name
            changed = True
        if members != base["contactIds"]:
            item["contacts"] = self._members(item.get("contacts"), set(base["contactIds"]), members)
            changed = True
        return changed

    def _new_groupList(self, want):
        return {"id": want["id"], "name": _want_name(want, 70), "contacts": _want_ids(want, "contactIds")}

    def _update_zone(self, item, base, want):
        changed = False
        name = _want_name(want, 70)
        if name != base["name"]:
            item["name"] = name
            changed = True
        for side, key in (("A", "channelIds"), ("B", "channelIdsB")):
            members = _want_ids(want, key, optional=(key == "channelIdsB"))
            if members != list(base.get(key, [])):
                item[side] = self._members(item.get(side), set(base.get(key, [])), members)
                changed = True
        return changed

    def _new_zone(self, want):
        return {"id": want["id"], "name": _want_name(want, 70), "A": _want_ids(want, "channelIds"),
                "B": _want_ids(want, "channelIdsB", optional=True)}

    # channels ---------------------------------------------------------------------------
    def _check_channel(self, want, is_dmr):
        eid, mode = want["id"], want.get("mode")
        if is_dmr:
            cc, ts = want.get("colorCode"), want.get("timeSlot")
            if not isinstance(cc, int) or isinstance(cc, bool) or not 0 <= cc <= 15:
                raise MergeProblem("colorCode must be 0 to 15")
            if ts not in (1, 2) or isinstance(ts, bool):
                raise MergeProblem("timeSlot must be 1 or 2")
            for field in ("txSquelch", "rxSquelch"):
                if want.get(field) is not None:
                    self.warn("channel %s: %s applies to analog channels only; ignored" % (eid, field))
        else:
            if mode not in ("NFM", "FM"):
                raise MergeProblem("mode %s is not available in QDMR codeplugs (DMR, FM or NFM only)" % mode)
            for field in ("colorCode", "timeSlot", "contactId", "groupListId", "radioId"):
                if want.get(field) is not None:
                    self.warn("channel %s: %s applies to DMR channels only; ignored" % (eid, field))
        admit = want.get("admit")
        if admit is not None and admit not in ADMIT_TO_QDMR:
            raise MergeProblem("admit must be always, channel-free or color-code")
        if want.get("scanSkip"):
            self.warn("channel %s: scan skip is not stored in QDMR channels; use a scan list; ignored" % eid)
        name = want.get("name")
        if not _good_name(name, 32):
            raise MergeProblem("name must be 1 to 32 characters and not blank")
        for field in ("contactId", "groupListId", "radioId"):
            value = want.get(field)
            if value is not None and not (isinstance(value, str) and ID_RE.match(value)):
                raise MergeProblem("%s must be an id" % field)

    def _update_channel(self, item, base, want):
        kind, d = _single(item)
        is_dmr = kind in DMR_CHANNEL_KINDS
        if (want.get("mode") == "DMR") != is_dmr:
            raise MergeProblem("changing between DMR and analog is not supported; delete the channel and add a new one")
        self._check_channel(want, is_dmr)
        writes = {}
        if want["name"] != base["name"]:
            writes["name"] = want["name"]
        rx = _want_hz(want.get("rxMHz"), "rxMHz")
        if not _field_eq("rxMHz", base["rxMHz"], want.get("rxMHz")):
            writes["rxFrequency"] = fmt_freq(rx)
        tx = want.get("txMHz")
        if not _field_eq("txMHz", base.get("txMHz"), tx):
            if tx is None:
                writes["rxOnly"] = True  # the stored TX frequency is kept: Squawk never invents one
                if d.get("txFrequency") in (None, ""):
                    writes["txFrequency"] = writes.get("rxFrequency", d.get("rxFrequency"))
            else:
                writes["txFrequency"] = fmt_freq(_want_hz(tx, "txMHz"))
                writes["rxOnly"] = False
        admit = want.get("admit")
        if admit is not None and admit != base.get("admit"):
            writes["admit"] = ADMIT_TO_QDMR[admit]
        if is_dmr:
            if want["colorCode"] != base["colorCode"]:
                writes["colorCode"] = want["colorCode"]
            if want["timeSlot"] != base["timeSlot"]:
                writes["timeSlot"] = "TS%d" % want["timeSlot"]
            for field, qkey in (("contactId", "contact"), ("groupListId", "groupList")):
                if want.get(field) != base.get(field):
                    writes[qkey] = want.get(field)
            if want.get("radioId") != base.get("radioId"):
                writes["radioId"] = want["radioId"] if want.get("radioId") else Tagged("!default", "")
        else:
            if want["mode"] != base["mode"]:
                writes["bandwidth"] = "Narrow" if want["mode"] == "NFM" else "Wide"
            for field, qkey in (("txSquelch", "txTone"), ("rxSquelch", "rxTone")):
                if not _squelch_eq(base.get(field), want.get(field)):
                    writes[qkey] = _want_squelch(want.get(field))
        for k, v in writes.items():
            if v is None and k in ("contact", "groupList"):
                d.pop(k, None)
            else:
                d[k] = v
        return bool(writes)

    def _new_channel(self, want):
        mode = want.get("mode")
        is_dmr = mode == "DMR"
        self._check_channel(want, is_dmr)
        rx = _want_hz(want.get("rxMHz"), "rxMHz")
        tx_mhz = want.get("txMHz")
        tx = rx if tx_mhz is None else _want_hz(tx_mhz, "txMHz")
        d = {"id": want["id"], "name": want["name"], "rxFrequency": fmt_freq(rx), "txFrequency": fmt_freq(tx),
             "timeout": Tagged("!default", ""), "rxOnly": tx_mhz is None, "vox": Tagged("!default", "")}
        admit = ADMIT_TO_QDMR[want.get("admit") or "always"]
        if is_dmr:
            d.update(admit=admit, colorCode=want["colorCode"], timeSlot="TS%d" % want["timeSlot"],
                     radioId=want["radioId"] if want.get("radioId") else Tagged("!default", ""))
            if want.get("groupListId"):
                d["groupList"] = want["groupListId"]
            if want.get("contactId"):
                d["contact"] = want["contactId"]
            d["power"] = "High"
            return {"dmr": d}
        d.update(squelch=Tagged("!default", ""), admit=admit, rxTone=_want_squelch(want.get("rxSquelch")),
                 txTone=_want_squelch(want.get("txSquelch")), bandwidth="Narrow" if mode == "NFM" else "Wide",
                 power="High")
        return {"fm": d}

    def _order_channels(self):
        """Profile slot order; base-only (unmappable) channels keep their original position as a tie-break."""
        items = self.doc.get("channels")
        if not isinstance(items, list):
            return
        wanted = {c["id"]: (i, c.get("slot")) for i, c in enumerate(self._plist("channels"))}
        inf = float("inf")

        def sort_key(pair):
            pos, item = pair
            eid = _item_id(item)
            if eid in wanted:
                i, slot = wanted[eid]
                return (slot if isinstance(slot, int) and not isinstance(slot, bool) else inf, 0, i)
            return (self.base_channel_index.get(eid, inf), 1, pos)

        ordered = [item for _pos, item in sorted(enumerate(items), key=sort_key)]
        if any(a is not b for a, b in zip(ordered, items)):
            items[:] = ordered
            self.warn("channel order changes to follow the profile's slot order")

    def _default_radio_id(self):
        want, current = self.profile.get("defaultRadioId"), self.base["defaultRadioId"]
        if want == current:
            return
        if want is None:
            self.warn("the default radio ID cannot be cleared in a QDMR codeplug; kept")
            return
        settings = self.doc.get("settings")
        if not isinstance(settings, dict):
            self.error("the codeplug has no settings block for a default radio ID")
            return
        settings["defaultID"] = want
        self.touched.add("settings:")

    # consistency --------------------------------------------------------------------------
    def _ids_by_kind(self):
        out = {}
        for top, kind in ENTITY_LISTS:
            items = self.doc.get(top)
            if isinstance(items, list):
                for item in items:
                    eid = _item_id(item)
                    if eid is not None:
                        out.setdefault(eid, []).append(kind)
        return out

    def _check_new_ids(self):
        ids = self._ids_by_kind()
        for key in sorted(self.created):
            kind, eid = key.split(":", 1)
            if len(ids.get(eid, [])) > 1:
                self.error("new %s id %s is already used in the codeplug (%s); choose another id"
                           % (kind, eid, ", ".join(k for k in ids[eid])))

    def _check_references(self):
        ids = self._ids_by_kind()

        def exists(eid, kind):
            return kind in ids.get(eid, [])

        for kind, wanted in self.wanted.items():
            for eid, want in wanted.items():
                if "%s:%s" % (kind, eid) not in self.touched:
                    continue
                refs = []
                if kind == "channel" and want.get("mode") == "DMR":
                    refs = [("contactId", "contact"), ("groupListId", "groupList"), ("radioId", "radioId")]
                    refs = [(want.get(f), k) for f, k in refs if want.get(f)]
                elif kind == "groupList":
                    refs = [(c, "contact") for c in want.get("contactIds") or []]
                elif kind == "zone":
                    refs = [(c, "channel") for c in (want.get("channelIds") or []) + (want.get("channelIdsB") or [])]
                for ref, ref_kind in refs:
                    if not exists(ref, ref_kind):
                        self.error("%s %s refers to %s %s, which is not in the codeplug" % (kind, eid, ref_kind, ref))
        want_default = self.profile.get("defaultRadioId")
        if want_default and "settings:" in self.touched and not exists(want_default, "radioId"):
            self.error("default radio ID %s is not in the codeplug" % want_default)
        if not self.deleted:
            return
        for view in entity_views(self.doc):
            hits = set()

            def walk(v):
                if isinstance(v, str) and v in self.deleted:
                    hits.add(v)
                elif isinstance(v, dict):
                    for k, x in v.items():
                        if k not in ("id", "name"):
                            walk(x)
                elif isinstance(v, list):
                    for x in v:
                        walk(x)

            walk(view["data"])
            for h in sorted(hits):
                self.error("%s %s cannot be removed: it is still used by %s" % (self.deleted[h], h, view["key"]))

    # verification of the re-decoded candidate -----------------------------------------------
    def verify(self, intended_views, cand_views, cand_mapped):
        """Compare the candidate (decoded from the new binary) with what the merge intended."""
        msgs = []
        intended = {v["key"]: v["data"] for v in intended_views}
        cand = {v["key"]: v["data"] for v in cand_views}
        for key, data in intended.items():
            if key in self.created:
                continue
            if key not in cand:
                msgs.append("QDMR re-encoding would drop %s" % key)
            elif cand[key] != data:
                if key in self.touched:
                    msgs.append("QDMR would not store %s as edited (%s)" % (key, _diff_summary(data, cand[key])))
                else:
                    msgs.append("QDMR re-encoding would change %s, which you did not edit (%s)"
                                % (key, _diff_summary(data, cand[key])))
        for key in cand:
            if key not in intended:
                msgs.append("QDMR re-encoding would add %s" % key)
        got_by_kind = {kind: {o["id"]: o for o in cand_mapped[pkey]} for kind, pkey in PKEY_OF_KIND.items()}
        for key in sorted(self.created):
            kind, eid = key.split(":", 1)
            want, got = self.wanted[kind][eid], got_by_kind[kind].get(eid)
            if got is None:
                msgs.append("QDMR could not store new %s %s in a form Squawk can read back" % (kind, eid))
                continue
            if kind == "channel":
                fields = (("name", "rxMHz", "txMHz", "mode", "colorCode", "timeSlot", "contactId", "groupListId",
                           "radioId") if want.get("mode") == "DMR" else ("name", "rxMHz", "txMHz", "mode", "txSquelch",
                                                                         "rxSquelch"))
                fields += ("admit",) if want.get("admit") else ()
            elif kind == "zone":
                fields = ("name", "channelIds", "channelIdsB")
            elif kind == "groupList":
                fields = ("name", "contactIds")
            elif kind == "contact":
                fields = ("name", "dmrId", "kind")
            else:
                fields = ("name", "dmrId")
            bad = []
            for f in fields:
                a, b = want.get(f), got.get(f)
                if f == "channelIdsB":
                    a, b = a or [], b or []
                if not _field_eq(f, a, b):
                    bad.append("%s %s -> %s" % (f, json.dumps(a)[:40], json.dumps(b)[:40]))
            if bad:
                msgs.append("QDMR would not store new %s %s as edited (%s)" % (kind, eid, ", ".join(bad[:4])))
        out = [{"number": -1, "level": "error", "text": sanitize(m)} for m in msgs[:MAX_VERIFY_MESSAGES]]
        if len(msgs) > MAX_VERIFY_MESSAGES:
            out.append({"number": -1, "level": "error",
                        "text": "and %d more entities QDMR would change" % (len(msgs) - MAX_VERIFY_MESSAGES)})
        return out


MAX_VERIFY_MESSAGES = 200
_NO_TRANSLATE = ("name", "introLine1", "introLine2")


def align_ids(intended, candidate):
    """QDMR renumbers ids when it decodes a binary codeplug (ch1, ch2, ...). Map each candidate id back to the
    intended id at the same position in the same list. Returns (idmap, problems)."""
    idmap, problems = {}, []
    for top, kind in ENTITY_LISTS:
        a = intended.get(top) if isinstance(intended.get(top), list) else []
        b = candidate.get(top) if isinstance(candidate.get(top), list) else []
        if len(a) != len(b):
            problems.append("the radio's codeplug would hold %d %s entries instead of %d" % (len(b), kind, len(a)))
        for x, y in zip(a, b):
            ia, ib = _item_id(x), _item_id(y)
            if ia is not None and ib is not None:
                idmap[ib] = ia
    return idmap, problems


def translate_ids(obj, idmap):
    if isinstance(obj, dict):
        return {k: (v if k in _NO_TRANSLATE else translate_ids(v, idmap)) for k, v in obj.items()}
    if isinstance(obj, list):
        return [translate_ids(v, idmap) for v in obj]
    if isinstance(obj, str) and obj in idmap:
        return idmap[obj]
    return obj


def _diff_summary(a, b, path="", out=None):
    out = [] if out is None else out
    if len(out) >= 4:
        return ", ".join(out)
    if isinstance(a, dict) and isinstance(b, dict):
        for k in list(a) + [k for k in b if k not in a]:
            if a.get(k) != b.get(k) and len(out) < 4:
                _diff_summary(a.get(k), b.get(k), "%s.%s" % (path, k) if path else k, out)
    elif a != b:
        def short(v):
            s = json.dumps(v)
            return s if len(s) <= 40 else s[:37] + "..."
        out.append("%s: %s -> %s" % (path or "value", short(a), short(b)))
    return ", ".join(out[:4])


# ---- worker ------------------------------------------------------------------------
class Worker:
    def __init__(self, dmrconf_path, out):
        self.out = out
        self.out_lock = threading.Lock()
        self.cancel_lock = threading.Lock()
        self.cancelled = set()
        self.active = None  # (request id, Popen) while dmrconf runs for a request
        self.inbox = queue.Queue()
        self.current = None  # id of the request being handled
        self.tmp_counter = 0
        self.dmrconf = Dmrconf(dmrconf_path, self)

    # output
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

    # cancel
    def set_active(self, rid, proc):
        with self.cancel_lock:
            self.active = (rid, proc) if rid is not None else None

    def is_cancelled(self, rid):
        with self.cancel_lock:
            return rid in self.cancelled

    def reader(self):
        for line in sys.stdin:
            if len(line) > 48 * 1024 * 1024:
                sys.stderr.write("qdmr-worker: dropping oversized request\n")
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                sys.stderr.write("qdmr-worker: ignoring malformed request line\n")
                continue
            if isinstance(msg, dict) and msg.get("method") == "cancel":
                target = (msg.get("params") or {}).get("target")
                with self.cancel_lock:
                    self.cancelled.add(target)
                    active = self.active
                if active and active[0] == target:
                    Dmrconf._kill(active[1])
                continue
            self.inbox.put(msg)
        self.inbox.put(None)

    def run(self):
        threading.Thread(target=self.reader, daemon=True).start()
        while True:
            msg = self.inbox.get()
            if msg is None:
                return
            if not isinstance(msg, dict) or msg.get("v") != 1 or not isinstance(msg.get("id"), str):
                sys.stderr.write("qdmr-worker: ignoring request without v=1/id\n")
                continue
            rid, method, params = msg["id"], msg.get("method"), msg.get("params")
            if not isinstance(params, dict):
                params = {}
            if method not in METHODS or method == "cancel":
                self.err(rid, "UNSUPPORTED", "method is not part of contract v3")
                continue
            self.current = rid
            try:
                getattr(self, "m_" + method)(rid, params)
            except Cancelled:
                self.err(rid, "CANCELLED", "cancelled; nothing was written")
            except WorkerError as exc:
                self.err(rid, exc.code, exc.message)
            except Exception as exc:  # never leak tracebacks to stdout
                logging.getLogger("squawk.qdmr").exception("internal error")
                self.err(rid, "INTERNAL", "worker internal error (%s)" % type(exc).__name__)
            finally:
                self.current = None

    # helpers
    def _tmp(self, suffix, data=None):
        self.tmp_counter += 1
        path = os.path.join(_PRIVATE_DIR, "f%d%s" % (self.tmp_counter, suffix))
        if data is not None:
            with open(path, "wb") as fh:
                fh.write(data)
        return path

    def _model(self, model_id):
        """'qdmr:<key>' -> (key, (name, manufacturer)); unknown ids are INVALID_IMAGE for image methods."""
        radios = self.dmrconf.radios()
        if isinstance(model_id, str) and model_id.startswith(MODEL_PREFIX) and model_id[len(MODEL_PREFIX):] in radios:
            key = model_id[len(MODEL_PREFIX):]
            return key, radios[key]
        raise WorkerError("INVALID_IMAGE", "unknown QDMR model id")

    @staticmethod
    def _unlink(*paths):
        for p in paths:
            try:
                os.unlink(p)
            except OSError:
                pass

    def _decode_binary(self, key, binary):
        """Binary codeplug -> (YAML text, messages)."""
        src, dst = self._tmp(".dfu", binary), self._tmp(".yaml")
        try:
            code, _out, err = self.dmrconf.run(["--loglevel=warning", "decode", "--radio=" + key, src, dst], TIMEOUT_CODEC)
            if code != 0 or not os.path.isfile(dst):
                raise WorkerError("INVALID_IMAGE", "dmrconf could not decode this codeplug for %s: %s"
                                  % (key, "; ".join(m["text"] for m in dmrconf_messages(err)) or "no detail"))
            with open(dst, "r", encoding="utf-8") as fh:
                return fh.read(), dmrconf_messages(err)
        finally:
            self._unlink(src, dst)

    def _encode_yaml(self, key, text):
        """YAML text -> (binary or None, messages)."""
        src, dst = self._tmp(".yaml", text.encode("utf-8")), self._tmp(".dfu")
        try:
            code, _out, err = self.dmrconf.run(["--loglevel=warning", "encode", "--radio=" + key, src, dst], TIMEOUT_CODEC)
            msgs = dmrconf_messages(err)
            if code != 0 or not os.path.isfile(dst) or os.path.getsize(dst) == 0:
                if not any(m["level"] == "error" for m in msgs):
                    msgs.append({"number": -1, "level": "error", "text": "dmrconf could not encode the codeplug (exit %d)" % code})
                return None, msgs
            with open(dst, "rb") as fh:
                data = fh.read()
            if len(data) > MAX_IMAGE_BYTES:
                return None, msgs + [{"number": -1, "level": "error", "text": "encoded codeplug is too large"}]
            return data, msgs
        finally:
            self._unlink(src, dst)

    def _yaml_of(self, key, data):
        """Image bytes (binary codeplug or QDMR YAML) -> (normalized YAML text, doc, format)."""
        if len(data) > MAX_IMAGE_BYTES:
            raise WorkerError("INVALID_IMAGE", "codeplug is too large")
        if looks_like_yaml(data):
            try:
                text = data.decode("utf-8")
            except UnicodeDecodeError:
                raise WorkerError("INVALID_IMAGE", "codeplug YAML is not UTF-8")
            yaml_load(text)  # reject hostile YAML before dmrconf ever sees it
            binary, msgs = self._encode_yaml(key, text)
            if binary is None:
                raise WorkerError("INVALID_IMAGE", "dmrconf rejected this YAML for %s: %s"
                                  % (key, "; ".join(m["text"] for m in msgs if m["level"] == "error")[:300]))
            text, _ = self._decode_binary(key, binary)
            return text, yaml_load(text), "yaml"
        text, _ = self._decode_binary(key, data)
        return text, yaml_load(text), "binary"

    # methods -------------------------------------------------------------------------
    def m_hello(self, rid, _params):
        self.dmrconf.ensure()  # spec: hello refuses a missing dmrconf or any version other than 0.15.1
        self.ok(rid, {
            "contractVersion": CONTRACT_VERSION,
            "adapter": {"id": "qdmr", "name": "QDMR dmrconf worker", "version": ADAPTER_VERSION},
            "upstream": {"name": "QDMR dmrconf", "version": self.dmrconf.version(), "license": "GPL-3.0-or-later"},
            "methods": list(METHODS), "simulated": False,
        })

    def m_probe(self, rid, _params):
        v = self.dmrconf.version()
        try:
            pyyaml = _yaml()["yaml"].__version__
        except Exception:
            pyyaml = None
        self.ok(rid, {"installed": v == EXPECTED_DMRCONF and pyyaml is not None, "version": v,
                      "details": {"dmrconf": os.path.basename(self.dmrconf.path or "") or None, "dmrconfVersion": v,
                                  "expected": EXPECTED_DMRCONF, "pyyaml": pyyaml}})

    def m_list_models(self, rid, _params):
        radios = self.dmrconf.radios()
        models = [{"id": MODEL_PREFIX + k, "vendor": man, "model": name, "variant": "", "cloneMode": True}
                  for k, (name, man) in sorted(radios.items())]
        self.ok(rid, {"models": models})

    def m_capabilities(self, rid, params):
        radios = self.dmrconf.radios()
        mid = params.get("model")
        if not (isinstance(mid, str) and mid.startswith(MODEL_PREFIX) and mid[len(MODEL_PREFIX):] in radios):
            raise WorkerError("UNSUPPORTED", "unknown QDMR model id")
        self.ok(rid, {"model": mid, "imageSize": None, "read": "upstream-reference", "decode": "upstream-reference",
                      "encode": "upstream-reference", "write": "disabled", "firmware": "disabled", "transmit": "disabled",
                      "sdrReceive": "unsupported",
                      "notes": "QDMR dmrconf %s; not verified by Squawk on hardware. QDMR re-encoding is not guaranteed "
                               "lossless for every radio: Squawk reports and blocks settings that change without an edit."
                               % (self.dmrconf.version() or "?")})

    def m_discover(self, rid, _params):
        """Lists serial device nodes without opening them; no dmrconf command that probes devices is ever run."""
        candidates = []
        patterns = ("/dev/cu.*", "/dev/ttyUSB*", "/dev/ttyACM*") if os.name == "posix" else ()
        for pattern in patterns:
            for port in sorted(glob.glob(pattern)):
                permission = "ok" if os.access(port, os.R_OK | os.W_OK) else "denied"
                candidates.append({"port": port, "description": "serial device", "vid": None, "pid": None,
                                   "permission": permission, "simulated": False})
        self.ok(rid, {"candidates": candidates})

    def m_read_image(self, rid, params):
        port, mid = params.get("port"), params.get("expectedModel")
        if not isinstance(port, str) or not re.fullmatch(r"(/dev/[A-Za-z0-9._-]+|COM[0-9]{1,3})", port):
            raise WorkerError("DEVICE_NOT_FOUND", "a device path such as /dev/cu.usbmodem… is required")
        key, info = self._model(mid)
        if os.name == "posix" and not os.path.exists(port):
            raise WorkerError("DEVICE_NOT_FOUND", "device does not exist; check the cable and discover again")
        dst = self._tmp(".dfu")

        def beat(n):
            self.event(rid, "progress", {"done": n, "total": n + 1, "stage": "reading (dmrconf)"})

        try:
            code, _out, err = self.dmrconf.run(["--loglevel=warning", "read", "--radio=" + key, "--device=" + port, dst],
                                               TIMEOUT_READ, heartbeat=beat, timeout_code="DISCONNECTED")
            text = sanitize(err, port)
            if code != 0 or not os.path.isfile(dst) or os.path.getsize(dst) == 0:
                detail = "; ".join(m["text"] for m in dmrconf_messages(text))[-300:] or "exit %s" % code
                low = detail.lower()
                if "permission" in low or "access denied" in low:
                    raise WorkerError("PERMISSION_DENIED", "no permission to open the device: %s" % detail)
                if any(s in low for s in ("no matching usb", "no such", "cannot open", "not found", "no device")):
                    raise WorkerError("DEVICE_NOT_FOUND", "radio not found on that port: %s" % detail)
                if "radio" in low and any(s in low for s in ("unknown", "match", "unexpected", "identify", "wrong")):
                    raise WorkerError("INVALID_IMAGE", "radio did not identify as the selected model: %s" % detail)
                text = detail
                raise WorkerError("DISCONNECTED", "reading the codeplug failed; nothing was written: %s" % text[-200:])
            with open(dst, "rb") as fh:
                image = fh.read()
        finally:
            self._unlink(dst)
        if len(image) > MAX_IMAGE_BYTES:
            raise WorkerError("PARTIAL_READ", "codeplug is larger than the size limit")
        self.ok(rid, {"identity": {"vendor": info[1], "model": mid, "firmwareVersion": None, "hardwareRevision": None},
                      "imageB64": base64.b64encode(image).decode("ascii"), "size": len(image),
                      "sha256": hashlib.sha256(image).hexdigest()})

    def m_identify_image(self, rid, params):
        data = b64decode_strict(params.get("imageB64"))
        metadata = {}
        if looks_like_yaml(data):
            metadata["format"] = "qdmr-yaml"
            m = re.search(rb"^version:\s*([0-9][0-9A-Za-z.\-]{0,20})", data[:4096], re.M)
            if m:
                metadata["version"] = m.group(1).decode("ascii", "replace")
        self.ok(rid, {"model": None, "vendor": None, "modelName": None, "variant": None,
                      "hasMetadata": bool(metadata), "metadata": metadata, "rawSize": len(data)})

    def m_decode(self, rid, params):
        data = b64decode_strict(params.get("imageB64"))
        mid = params.get("model")
        key, info = self._model(mid)
        _text, doc, fmt = self._yaml_of(key, data)
        profile, unmapped = build_profile(doc, mid, info, data)
        settings = doc.get("settings")
        opaque = {"rawSize": len(data), "yamlVersion": str(doc.get("version")) if doc.get("version") else None,
                  "settingsSha256": hashlib.sha256(json.dumps(to_json(settings), sort_keys=True).encode()).hexdigest()}
        self.ok(rid, {"profile": profile, "memories": entity_views(doc), "unmapped": unmapped, "opaque": opaque})

    def m_export_image(self, rid, params):
        data = b64decode_strict(params.get("imageB64"))
        key, _info = self._model(params.get("model"))
        text, _doc, _fmt = self._yaml_of(key, data)
        self.ok(rid, {"imageB64": base64.b64encode(text.encode("utf-8")).decode("ascii"),
                      "fileName": "%s_%s.yaml" % (key, hashlib.sha256(data).hexdigest()[:12])})

    def m_encode(self, rid, _params):
        raise WorkerError("UNSUPPORTED", "QDMR codeplugs are edited with encode_profile, not slot-based encode")

    def m_encode_profile(self, rid, params):
        data = b64decode_strict(params.get("imageB64"))
        key, _info = self._model(params.get("model"))
        profile = params.get("profile")
        if not isinstance(profile, dict) or profile.get("schemaVersion") != 3:
            raise WorkerError("UNSUPPORTED", "encode_profile needs a profile v3 object")
        _text, doc, _fmt = self._yaml_of(key, data)
        base_views = entity_views(doc)
        merge = Merge(doc, profile)
        merge.apply()
        messages = list(merge.messages)
        if any(m["level"] == "error" for m in messages):
            self._unchanged(rid, data, base_views, messages)
            return
        intended_views = entity_views(doc)
        candidate, enc_msgs = self._encode_yaml(key, yaml_dump(doc))
        messages += enc_msgs
        if candidate is None:
            self._unchanged(rid, data, base_views, messages)
            return
        cand_text, dec_msgs = self._decode_binary(key, candidate)
        messages += [{"number": -1, "level": "warning", "text": sanitize("re-decode: " + m["text"])} for m in dec_msgs]
        cand_doc = yaml_load(cand_text)
        idmap, problems = align_ids(doc, cand_doc)
        cand_doc = translate_ids(cand_doc, idmap)
        cand_views = entity_views(cand_doc)
        cand_mapped, _unmapped, _unmappable = map_doc(cand_doc)
        messages += [{"number": -1, "level": "error", "text": sanitize(p)} for p in problems]
        messages += merge.verify(intended_views, cand_views, cand_mapped)
        self.ok(rid, {"imageB64": base64.b64encode(candidate).decode("ascii"), "size": len(candidate),
                      "sha256": hashlib.sha256(candidate).hexdigest(), "memories": cand_views, "messages": messages})

    def _unchanged(self, rid, data, base_views, messages):
        """Merge or encode failed: the base image is returned unchanged, with error messages."""
        self.ok(rid, {"imageB64": base64.b64encode(data).decode("ascii"), "size": len(data),
                      "sha256": hashlib.sha256(data).hexdigest(), "memories": base_views, "messages": messages})


def main(argv=None):
    parser = argparse.ArgumentParser(description="Squawk QDMR worker (adapter contract v3)")
    parser.add_argument("--dmrconf", required=True, help="path to the dmrconf binary (QDMR 0.15.1)")
    args = parser.parse_args(argv)
    out = _isolate_stdout()
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    Worker(args.dmrconf, out).run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
