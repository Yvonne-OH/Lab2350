/**
 * Firmware-in-the-loop simulator: mirrors firmware/esp32_spectrum.ino behavior,
 * served over a real macOS PTY so Web Serial can pick /tmp/tty-host.
 * Run: /opt/miniconda3/bin/node scripts/fake-esp32-spectrum.mjs /tmp/tty-vdev
 */
import { openSync, readSync, writeSync, closeSync } from 'node:fs';

const devPath = process.argv[2] || '/tmp/tty-vdev';
// O_NONBLOCK (0x4004 on macOS) | O_RDWR (0x2): keeps readSync from parking the loop.
const fd = openSync(devPath, 0x4004 | 0x2);

const FRAME_MAGIC = 0x4c423235;
const CH = 16, BINS = 128, NOISE = -97;
const cfg = { centerHz: 2440e6, spanHz: 100e6, rbwHz: 100e3, refLevelDbm: -20, attn: 0, det: 0, fft: 1024 };
let devSeq = 1;
const chDbm = Array.from({ length: CH }, () => NOISE);

// ---- CRC32 ----
const T = new Uint32Array(256);
for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); T[i] = c >>> 0; }
function crc32(buf, len) { let c = 0xffffffff; for (let i = 0; i < len; i++) c = T[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

function encodeFrame(cmd, flags, payload) {
  const out = Buffer.alloc(16 + payload.length + 4);
  out.writeUInt32LE(FRAME_MAGIC, 0);
  out.writeUInt16LE(devSeq++ & 0xffff, 4);
  out[6] = 1; out[7] = flags;
  out.writeUInt16LE(cmd, 8);
  out.writeUInt32LE(payload.length, 10);
  payload.copy(out, 16);
  out.writeUInt32LE(crc32(out, 16 + payload.length), 16 + payload.length);
  return out;
}

// ---- RF model: synthetic Wi-Fi/BLE/CW environment drifting over time ----
function measure() {
  const t = Date.now() / 1000;
  // Wi-Fi APs on ch 1/6/11 → grid idx 0/5/10, BLE ads on idx 6/7, CW at 2445 (idx 8)
  const peaks = [
    { i: 0, base: -58, wob: 3.5 }, { i: 5, base: -63, wob: 2.5 }, { i: 10, base: -66, wob: 4 },
    { i: 6, base: -72, wob: 5 }, { i: 8, base: -47, wob: 1.2 },
  ];
  for (let i = 0; i < CH; i++) chDbm[i] = NOISE + Math.sin(t * 0.9 + i) * 1.5;
  for (const p of peaks) {
    const burst = 0.55 + 0.45 * Math.sin(t * 0.7 + p.i * 1.7) * Math.sin(t * 2.3 + p.i);
    chDbm[p.i] = Math.max(chDbm[p.i], p.base + Math.sin(t * 1.1 + p.i) * p.wob + (burst > 0.75 ? 6 : 0));
    if (chDbm[p.i] > NOISE + 8) chDbm[p.i + 1] = Math.max(chDbm[p.i + 1], chDbm[p.i] - 9); // skirt
    if (chDbm[p.i] > NOISE + 8) chDbm[p.i - 1] = Math.max(chDbm[p.i - 1], chDbm[p.i] - 11);
  }
}

function buildBins() {
  const f0 = cfg.centerHz - cfg.spanHz / 2;
  const step = cfg.spanHz / (BINS - 1);
  const bins = Buffer.alloc(BINS * 2);
  const t = (Date.now() % 997) / 7;
  for (let b = 0; b < BINS; b++) {
    const g = (f0 + b * step - 2405e6) / 5e6;
    let i0 = Math.floor(g); let frac = g - i0;
    if (i0 < 0) { i0 = 0; frac = 0; }
    if (i0 > CH - 2) { i0 = CH - 2; frac = 1; }
    const w = 0.5 - 0.5 * Math.cos(frac * Math.PI);
    let e = chDbm[i0] + (chDbm[i0 + 1] - chDbm[i0]) * w;
    e += ((b * 2654435761 ^ t) & 7) * 0.22 - 0.77;
    e = Math.min(e, cfg.refLevelDbm);
    bins.writeInt16LE(Math.max(-13800, Math.min(0, Math.round(e * 100))), b * 2);
  }
  return bins;
}

function spectrumPayload() {
  const p = Buffer.alloc(28 + BINS * 2);
  p.writeBigUInt64LE(BigInt(Date.now()) * 1000000n, 0);
  p.writeUInt32LE(cfg.centerHz, 8);
  p.writeUInt32LE(cfg.spanHz, 12);
  p.writeUInt32LE(cfg.rbwHz, 16);
  p.writeInt16LE(cfg.refLevelDbm, 20);
  p[22] = cfg.attn; p[23] = cfg.det;
  p.writeUInt16LE(BINS, 24);
  p.writeUInt16LE(cfg.fft, 26);
  buildBins().copy(p, 28);
  return p;
}

function getU32(buf, o) { return buf.readUInt32LE(o); }

function handle(buf) {
  const cmd = buf.readUInt16LE(8);
  const plen = buf.readUInt32LE(10);
  const payload = buf.subarray(16, 16 + plen);
  switch (cmd) {
    case 0x0001: {
      const info = Buffer.alloc(64);
      info.writeUInt16LE(0x0101, 0);
      info.writeUInt16LE(0x0101, 2);
      info.writeUInt32LE(6, 4);
      info.writeUInt32LE(1 << 6, 8);
      info.writeUInt16LE(12, 28);
      info.write('ESP32-SPEC-0001', 32, 'latin1');
      writeSync(fd, encodeFrame(cmd | 0x8000, 3, info));
      break;
    }
    case 0x0007: writeSync(fd, encodeFrame(cmd | 0x8000, 3, Buffer.alloc(48))); break;
    case 0x0003: {
      const out = Buffer.alloc(8);
      payload.copy(out, 0, 0, 4);
      out.writeUInt32LE(Date.now() % 0xffffffff, 4);
      writeSync(fd, encodeFrame(cmd | 0x8000, 3, out));
      break;
    }
    case 0x0004: {
      const st = Buffer.alloc(32);
      st[0] = 1; st[1] = 5;
      st.writeUInt32LE(Date.now() % 0xffffffff, 4);
      st.writeUInt32LE(25000, 8);
      writeSync(fd, encodeFrame(cmd | 0x8000, 3, st));
      break;
    }
    case 0x0002: writeSync(fd, encodeFrame(cmd | 0x8000, 3, Buffer.alloc(0))); break;
    case 0x0601: {
      if (plen >= 20) {
        cfg.centerHz = getU32(payload, 0); cfg.spanHz = getU32(payload, 4); cfg.rbwHz = getU32(payload, 8);
        cfg.refLevelDbm = payload.readInt16LE(12); cfg.attn = payload[14]; cfg.det = payload[15];
        cfg.fft = payload.readUInt16LE(17);
        console.log('[cfg]', cfg);
      }
      writeSync(fd, encodeFrame(cmd | 0x8000, 3, Buffer.alloc(0)));
      break;
    }
    case 0x0602: case 0x0603: case 0x0605: case 0x0607:
      writeSync(fd, encodeFrame(cmd | 0x8000, 3, Buffer.alloc(0)));
      break;
    case 0x0604: {
      measure();
      writeSync(fd, encodeFrame(0x9003, 0x10, spectrumPayload()));
      // let the OS pty drain the 296 B stream frame before the ack
      setTimeout(() => {
        try { writeSync(fd, encodeFrame(cmd | 0x8000, 3, Buffer.alloc(0))); } catch { /* peer gone */ }
      }, 6);
      break;
    }
    case 0x0606: {
      measure();
      const peaks = [];
      for (let i = 1; i < CH - 1 && peaks.length < 8; i++) {
        if (chDbm[i] > chDbm[i - 1] && chDbm[i] >= chDbm[i + 1] && chDbm[i] > NOISE + 6) peaks.push({ i, v: chDbm[i] });
      }
      const out = Buffer.alloc(1 + peaks.length * 6);
      out[0] = peaks.length;
      peaks.forEach((p, k) => {
        out.writeUInt32LE(2405e6 + p.i * 5e6, 1 + k * 6);
        out.writeInt16LE(Math.round(p.v * 100), 5 + k * 6);
      });
      writeSync(fd, encodeFrame(cmd | 0x8000, 3, out));
      break;
    }
    default:
      console.log('[unsupported cmd]', cmd.toString(16));
      const err = Buffer.alloc(8);
      err.writeUInt16LE(3, 0); err.writeUInt16LE(cmd, 2);
      writeSync(fd, encodeFrame(cmd | 0x8000, 0x08, err));
  }
}

// ---- RX pump ----
let rx = Buffer.alloc(0);
const chunk = Buffer.alloc(4096);
console.log('fake ESP32 spectrum device on', devPath);
const timer = setInterval(() => {
  try {
    const n = readSync(fd, chunk, 0, chunk.length);
    if (n > 0) {
      rx = Buffer.concat([rx, chunk.subarray(0, n)]);
      let off = 0;
      while (rx.length - off >= 20) {
        if (rx.readUInt32LE(off) !== FRAME_MAGIC) { off++; continue; }
        const plen = rx.readUInt32LE(off + 10);
        if (plen > 512) { off++; continue; }
        const total = 16 + plen + 4;
        if (rx.length - off < total) break;
        handle(rx.subarray(off, off + total));
        off += total;
      }
      rx = rx.subarray(off);
    }
  } catch (e) {
    if (e.code !== 'EAGAIN' && e.code !== 'EIO') {
      console.error('rx error', e.code || e);
    }
  }
}, 12);

process.on('SIGINT', () => { clearInterval(timer); closeSync(fd); process.exit(0); });
// keep fd non-blocking-ish: macOS readSync on pty blocks; use O_NONBLOCK via fs? We poll with interval above.
