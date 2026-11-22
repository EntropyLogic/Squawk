#!/usr/bin/env python3
"""TEST-ONLY Baofeng UV-5R clone-mode emulator on a pseudo-terminal (POSIX).

Serves an upstream CHIRP UV-5R test image over the clone protocol implemented
by chirp/drivers/uv5r.py at the pinned commit, so the real CHIRP driver and the
Squawk worker's real serial path (pyserial opening a device path) can be
exercised without hardware. It is NOT a radio, NOT evidence of hardware support,
and is never imported by adapters/chirp/chirp_worker.py.

Protocol (radio side): 7-byte magic -> 0x06; 0x02 -> 8-byte ident; 0x06 -> 0x06;
then 'S'+addr(2)+size(1) -> [0x06 unless first block] + 'X'+addr+size+data,
and the driver acks each block with 0x06. Upload: the PC sends 'X'+addr(2)+size(1)+data
and the radio acks 0x06. Uploads are refused (never acked) unless the emulator is
created with accept_writes=True, so read-only tests stay read-only.

Address space from the image: image[8:0x1808] -> mem[0:0x1800],
image[0x1808:0x1948] -> mem[0x1EC0:0x2000]; ident = image[0:8].

Faults: none, silent, pull (close the master fd after N blocks), garbage,
stall (stop answering after N blocks), wrong-ident (behave as a BTECH UV-5X3),
pull-write (close the master fd after N uploaded blocks).

CLI: python3 uv5r_emulator.py --image Baofeng_UV-5R.img [--fault F] [--after N]
prints the slave device path and serves until interrupted.
"""
import argparse
import os
import select
import struct
import sys
import threading

UV5R_MODEL_291 = b"\x50\xBB\xFF\x20\x12\x07\x25"
UV5R_MODEL_ORIG = b"\x50\xBB\xFF\x01\x25\x98\x4D"
BTECH_UV5X3 = b"\x50\x0D\x0C\x20\x16\x03\x28"
FAULTS = ("none", "silent", "pull", "garbage", "stall", "wrong-ident", "pull-write")
MAGIC_FIRST = 0x50


class UV5REmulator:
    def __init__(self, image_path, fault="none", after=10, accept_writes=False):
        if fault not in FAULTS:
            raise ValueError("unknown fault %r" % fault)
        with open(image_path, "rb") as fh:
            image = fh.read()
        if len(image) < 0x1948:
            raise ValueError("not a UV-5R image")
        self.ident = image[0:8]
        self.mem = bytearray(b"\xff" * 0x2000)
        self.mem[0:0x1800] = image[8:0x1808]
        self.mem[0x1EC0:0x2000] = image[0x1808:0x1948]
        self.expected = bytes(image[:0x1948])
        self.fault = fault
        self.after = after
        self.accept = BTECH_UV5X3 if fault == "wrong-ident" else UV5R_MODEL_291
        self.master, self.slave = os.openpty()
        self.path = os.ttyname(self.slave)
        self.blocks_served = 0
        self.accept_writes = accept_writes
        self.blocks_written = 0
        self.stop_flag = threading.Event()
        self.thread = None
        self.master_closed = False

    # -- lifecycle ---------------------------------------------------------
    def start(self):
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()
        return self

    def stop(self):
        self.stop_flag.set()
        if self.thread:
            self.thread.join(timeout=2)
        for fd_name in ("master", "slave"):
            fd = getattr(self, fd_name)
            if fd_name == "master" and self.master_closed:
                continue
            try:
                os.close(fd)
            except OSError:
                pass
        self.master_closed = True

    def image(self):
        """The radio's current memory as a CHIRP UV-5R-family image (ident + main + aux)."""
        return bytes(self.ident) + bytes(self.mem[0:0x1800]) + bytes(self.mem[0x1EC0:0x2000])

    def __enter__(self):
        return self.start()

    def __exit__(self, *exc):
        self.stop()

    # -- io ----------------------------------------------------------------
    def _write(self, data):
        if not self.master_closed:
            os.write(self.master, data)

    def _pull_cable(self):
        os.close(self.master)
        self.master_closed = True

    def _serve(self):
        buf = b""
        state = "magic"
        first_block = True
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
                # EIO while no process has the slave open (before the worker opens the
                # port, and after it closes it). Back off instead of spinning: a hot loop
                # here starves the test process that is reading the worker's output.
                self.stop_flag.wait(0.02)
                continue
            if not chunk or self.fault == "silent":
                continue
            if self.fault == "garbage":
                self._write(bytes((0x15 + i) % 256 for i in range(len(chunk) * 2)))
                continue
            buf += chunk
            while buf:
                if state == "magic":
                    if buf[0] != MAGIC_FIRST:
                        buf = buf[1:]
                        continue
                    if len(buf) < 7:
                        break
                    magic, buf = buf[:7], buf[7:]
                    if magic == self.accept:
                        self._write(b"\x06")
                        state = "ident"
                elif state == "ident":
                    byte, buf = buf[:1], buf[1:]
                    if byte == b"\x02":
                        self._write(BTECH_UV5X3[:7] + b"\xdd" if self.fault == "wrong-ident" else self.ident)
                        state = "ack"
                    elif byte[0] == MAGIC_FIRST:
                        buf = byte + buf
                        state = "magic"
                elif state == "ack":
                    byte, buf = buf[:1], buf[1:]
                    if byte == b"\x06":
                        self._write(b"\x06")
                        state, first_block = "blocks", True
                    elif byte[0] == MAGIC_FIRST:
                        buf = byte + buf
                        state = "magic"
                elif state == "blocks":
                    if buf[0] == 0x06:  # the driver's ack of the previous block
                        buf = buf[1:]
                        continue
                    if buf[0] == MAGIC_FIRST:  # a new session
                        state = "magic"
                        continue
                    if buf[0] == ord("X") and self.accept_writes:  # upload block from the PC
                        if len(buf) < 4:
                            break
                        _cmd, addr, size = struct.unpack(">BHB", buf[:4])
                        if len(buf) < 4 + size:
                            break
                        data, buf = buf[4:4 + size], buf[4 + size:]
                        if self.fault == "pull-write" and self.blocks_written >= self.after:
                            self._pull_cable()
                            return
                        if addr + size <= len(self.mem):
                            self.mem[addr:addr + size] = data
                            self.blocks_written += 1
                            self._write(b"\x06")
                        continue
                    if buf[0] != ord("S"):
                        buf = buf[1:]
                        continue
                    if len(buf) < 4:
                        break
                    _cmd, addr, size = struct.unpack(">BHB", buf[:4])
                    buf = buf[4:]
                    if self.fault in ("pull", "stall") and self.blocks_served >= self.after:
                        if self.fault == "pull":
                            self._pull_cable()
                            return
                        buf = b""
                        continue  # stall: stop answering
                    data = bytes(self.mem[addr:addr + size])
                    if len(data) != size:
                        continue
                    if not first_block:
                        self._write(b"\x06")
                    first_block = False
                    self._write(struct.pack(">BHB", ord("X"), addr, size) + data)
                    self.blocks_served += 1


def main(argv=None):
    parser = argparse.ArgumentParser(description="TEST-ONLY UV-5R clone emulator on a pty")
    parser.add_argument("--image", required=True)
    parser.add_argument("--fault", choices=FAULTS, default="none")
    parser.add_argument("--after", type=int, default=10)
    parser.add_argument("--accept-writes", action="store_true", help="acknowledge uploads (write tests only)")
    args = parser.parse_args(argv)
    emu = UV5REmulator(args.image, args.fault, args.after, args.accept_writes).start()
    print(emu.path, flush=True)
    try:
        while emu.thread.is_alive():
            emu.thread.join(0.5)
    except KeyboardInterrupt:
        pass
    finally:
        emu.stop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
