#!/usr/bin/env python3
"""Hardware-path smoke test: raw Lab2350 frames over a real serial device.

Talks to the ESP32 spectrum firmware (or the fake-firmware PTY) using pyserial
(DTR/RTS handling included) and validates every command the browser host sends.
Usage: python3 scripts/serial-smoke.py /dev/cu.usbmodem1301
"""
import sys
import time
import struct
import zlib

try:
    import serial
except ImportError:
    print("pyserial required: pip3 install --user pyserial")
    sys.exit(2)

MAGIC = 0x4C423235
HDR, CRCSZ = 16, 4


def frame(cmd, payload=b"", flags=0x03, seq=1):
    hdr = struct.pack("<IHBBHIH", MAGIC, seq, 1, flags, cmd, len(payload), 0)
    body = hdr + payload
    return body + struct.pack("<I", zlib.crc32(body) & 0xFFFFFFFF)


def parse_frames(buf):
    out, off = [], 0
    while len(buf) - off >= HDR + CRCSZ:
        magic, seq, ver, flags, cmd, plen, _rsv = struct.unpack_from("<IHBBHIH", buf, off)
        if magic != MAGIC:
            off += 1
            continue
        total = HDR + plen + CRCSZ
        if len(buf) - off < total:
            break
        chunk = buf[off:off + total]
        crc_exp = struct.unpack_from("<I", chunk, HDR + plen)[0]
        if zlib.crc32(chunk[:HDR + plen]) & 0xFFFFFFFF == crc_exp:
            out.append((cmd, flags, chunk[HDR:HDR + plen]))
        off += total
    return out, buf[off:]


def main(port):
    s = serial.Serial(port, 921600, timeout=0.05, write_timeout=1)
    s.dtr = True
    s.rts = True
    time.sleep(1.5)
    s.reset_input_buffer()
    buf = bytearray()
    ok = fail = 0

    def call(name, cmd, payload=b"", expect=None, wait=1.2):
        nonlocal ok, fail, buf
        buf.clear()
        s.write(frame(cmd, payload))
        t0 = time.time()
        got = []
        while time.time() - t0 < wait:
            chunk = s.read(65536)
            if chunk:
                buf.extend(chunk)
            parsed, rest = parse_frames(bytes(buf))
            buf = bytearray(rest)
            got = parsed
            if any((f[0] & 0x7FFF) == cmd for f in got):
                break
            time.sleep(0.01)
        stream = [f for f in got if (f[0] & 0xF000) == 0x9000]
        resp = [f for f in got if (f[0] & 0x7FFF) == cmd]
        if resp and (expect is None or expect(stream, resp)):
            ok += 1
            print(f"[PASS] {name}")
            return resp[0], stream
        fail += 1
        print(f"[FAIL] {name} — resp={resp} stream={len(stream)} raw={len(buf)}")
        return None, stream

    def check_info(stream, resp):
        info = resp[0][2]
        return len(info) == 64 and struct.unpack_from("<H", info)[0] == 0x0101

    def check_spectrum(stream, resp):
        if not stream:
            return False
        p = stream[0][2]
        if len(p) < 28:
            return False
        center, span, rbw = struct.unpack_from("<III", p, 8)
        bins = struct.unpack_from("<H", p, 24)[0]
        return center == 2440000000 and span == 100000000 and bins == 128 and len(p) == 28 + bins * 2

    call("GET_INFO", 0x0001, expect=check_info)
    call("GET_CAPABILITIES", 0x0007)
    call("PING", 0x0003, struct.pack("<I", 0xDEADBEEF))
    call("GET_STATUS", 0x0004)
    call("SPECTRUM_CONFIGURE", 0x0601, struct.pack("<IIIhBBBH", 2440000000, 100000000, 100000, -20, 0, 0, 1, 1024))
    call("SPECTRUM_START", 0x0602)
    call("SPECTRUM_GET_FRAME", 0x0604, expect=check_spectrum)
    call("SPECTRUM_GET_FRAME (2nd)", 0x0604, expect=check_spectrum)
    call("SPECTRUM_GET_PEAKS", 0x0606)
    call("SPECTRUM_STOP", 0x0603)
    call("UNSUPPORTED (0x0101)", 0x0101)
    print(f"\nsummary: {ok} passed, {fail} failed")
    s.close()
    sys.exit(1 if fail else 0)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/dev/cu.usbmodem1301")
