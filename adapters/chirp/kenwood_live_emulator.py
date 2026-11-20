#!/usr/bin/env python3
"""TEST-ONLY Kenwood TM-D710 / TM-V71 live-mode CAT emulator on a pty.

Answers the read commands CHIRP's kenwood_live driver sends (ID, AI, ME nnn, MN nnn)
for a fixed set of memories, formatting each memory line with CHIRP's own
TMD710Radio._make_mem_spec so the emulator cannot drift from the driver. Every write
command (ME/MN with data) is refused with '?'. Never imported by the worker.

Faults: none, silent (never answers), pull (closes the pty after N memory reads),
wrong-id (identifies as a different model).
"""
import os
import select
import sys
import threading

FAULTS = ("none", "silent", "pull", "wrong-id")


def fixture_memories(chirp_common):
    """Deterministic fixture: (number, fields) for a handful of TM-V71 memories."""
    spec = [
        (0, dict(freq=146520000, name="CALL")),
        (1, dict(freq=145230000, duplex="-", offset=600000, tmode="Tone", rtone=100.0, name="RPT1")),
        (5, dict(freq=446000000, name="UHF")),
        (10, dict(freq=147030000, duplex="+", offset=600000, tmode="TSQL", ctone=88.5, name="TSQL")),
        (20, dict(freq=162550000, mode="NFM", skip="S", name="WX1")),
    ]
    out = {}
    for number, fields in spec:
        mem = chirp_common.Memory(number=number)
        mem.empty = False
        mem.tuning_step = 5.0
        for key, value in fields.items():
            setattr(mem, key, value)
        out[number] = mem
    return out


class KenwoodLiveEmulator:
    def __init__(self, chirp_src, model_token="TM-V71", fault="none", after=10):
        if fault not in FAULTS:
            raise ValueError("unknown fault %r" % fault)
        sys.path.insert(0, chirp_src)
        import builtins
        if not hasattr(builtins, "_"):
            builtins._ = lambda t: t
        from chirp import chirp_common
        from chirp.drivers import kenwood_live
        self._formatter = kenwood_live.TMV71Radio(None)  # offline: formats memory specs only
        self.memories = fixture_memories(chirp_common)
        self.token = "TM-D710" if fault == "wrong-id" else model_token
        self.fault, self.after = fault, after
        self.reads = 0
        self.writes_refused = 0
        self.master, self.slave = os.openpty()
        self.path = os.ttyname(self.slave)
        self.stop_flag = threading.Event()
        self.master_closed = False
        self.thread = None

    def __enter__(self):
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.stop_flag.set()
        if self.thread:
            self.thread.join(timeout=2)
        for fd, closed in ((self.master, self.master_closed), (self.slave, False)):
            if not closed:
                try:
                    os.close(fd)
                except OSError:
                    pass

    def _write(self, text):
        if not self.master_closed:
            # CHIRP's Kenwood driver reads replies 8 bytes at a time; a reply that is not a
            # multiple of 8 waits out its 0.1 s serial timeout (as on real radios). Padding
            # with spaces (stripped by the driver) keeps tests fast without changing parsing.
            body = text[:-1]
            body += " " * ((-len(text)) % 8)
            os.write(self.master, (body + "\r").encode("cp1252"))

    def _reply(self, cmd):
        if cmd == "":
            return "?\r"
        if cmd == "ID":
            return "ID %s\r" % self.token
        if cmd.startswith("AI"):
            return "AI 0\r"
        head, _, arg = cmd.partition(" ")
        if head in ("ME", "MN") and "," in arg:
            self.writes_refused += 1
            return "?\r"  # writes are never accepted by this test double
        if head == "ME" and arg.isdigit():
            self.reads += 1
            if self.fault == "pull" and self.reads > self.after:
                os.close(self.master)
                self.master_closed = True
                return None
            n = int(arg)
            mem = self.memories.get(n)
            if mem is None:
                return "N\r"
            return "ME %s\r" % ",".join(["%03i" % n] + list(self._formatter._make_mem_spec(mem)))
        if head == "MN" and arg.isdigit():
            mem = self.memories.get(int(arg))
            return "MN %03i,%s\r" % (int(arg), mem.name if mem else "")
        return "?\r"

    def _serve(self):
        buf = b""
        while not self.stop_flag.is_set() and not self.master_closed:
            try:
                ready, _, _ = select.select([self.master], [], [], 0.05)
            except (OSError, ValueError):
                return
            if not ready:
                continue
            try:
                chunk = os.read(self.master, 1024)
            except OSError:
                self.stop_flag.wait(0.02)  # EIO while the slave is closed; do not spin
                continue
            if not chunk or self.fault == "silent":
                continue
            buf += chunk
            while b"\r" in buf:
                line, buf = buf.split(b"\r", 1)
                reply = self._reply(line.decode("cp1252", "replace").strip())
                if reply is None:
                    return
                self._write(reply)
