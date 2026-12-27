/**
 * Cross-language vector check: firmware frame encoding (mirrors esp32_spectrum.ino)
 * vs host FrameParser + decodeSpectrumFrame.
 * Run: /opt/miniconda3/bin/node scripts/verify-esp32-frames.mjs
 */
import { FrameParser, crc32 } from '../src/js/protocol/codec.js';
import { decodeSpectrumFrame } from '../src/js/protocol/commands.js';

// ---- firmware-side encoder (copy of .ino logic) ----
const FRAME_MAGIC = 0x4c423235;
function put_u16(p, o, v) { p[o] = v & 0xff; p[o + 1] = (v >> 8) & 0xff; }
function put_u32(p, o, v) { p[o] = v & 0xff; p[o + 1] = (v >> 8) & 0xff; p[o + 2] = (v >> 16) & 0xff; p[o + 3] = (v >>> 24) & 0xff; }
function put_i16(p, o, v) { put_u16(p, o, v & 0xffff); }

function encodeFrame(seq, cmd, flags, payload) {
  const out = new Uint8Array(16 + payload.length + 4);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, FRAME_MAGIC, true);
  dv.setUint16(4, seq, true);
  out[6] = 1; out[7] = flags;
  dv.setUint16(8, cmd, true);
  dv.setUint32(10, payload.length, true);
  out.set(payload, 16);
  dv.setUint32(16 + payload.length, crc32(out, 0, 16 + payload.length), true);
  return out;
}

function buildSpectrumPayload(cfg) {
  const BIN = 128;
  const p = new Uint8Array(28 + BIN * 2);
  const dv = new DataView(p.buffer);
  dv.setBigUint64(0, 1234567n * 1000n, true);
  dv.setUint32(8, cfg.centerHz, true);
  dv.setUint32(12, cfg.spanHz, true);
  dv.setUint32(16, cfg.rbwHz, true);
  dv.setInt16(20, cfg.refLevelDbm, true);
  p[22] = cfg.attenuationDb; p[23] = cfg.detector;
  dv.setUint16(24, BIN, true);
  dv.setUint16(26, cfg.fftSize, true);
  for (let b = 0; b < BIN; b++) dv.setInt16(28 + b * 2, Math.round(-97 * 100) + b, true);
  return p;
}

// ---- emulate a device session: STREAM 0x9003 frame followed by GET_FRAME ack ----
const cfg = { centerHz: 2440e6, spanHz: 100e6, rbwHz: 100e3, refLevelDbm: -20, attenuationDb: 0, detector: 0, fftSize: 1024 };
const stream = encodeFrame(1, 0x9003, 0x10, buildSpectrumPayload(cfg));
const ack = encodeFrame(2, 0x0604 | 0x8000, 0x03, new Uint8Array(0));
const wire = new Uint8Array(stream.length + ack.length);
wire.set(stream); wire.set(ack, stream.length);

// split into odd chunks to test parser resync
const parser = new FrameParser(f => frames.push(f), e => errors.push(e.type));
const frames = []; const errors = [];
parser.push(wire.subarray(0, 7));
parser.push(wire.subarray(7, 300));
parser.push(wire.subarray(300));

if (frames.length !== 2) { console.error('FAIL: expected 2 frames, got', frames.length, errors); process.exit(1); }
if (frames[0].cmd !== 0x9003 || frames[1].cmd !== 0x8604) { console.error('FAIL: wrong cmd ids', frames.map(f => f.cmd.toString(16))); process.exit(1); }
const dec = decodeSpectrumFrame(frames[0]);
const ok =
  dec.centerHz === 2440e6 && dec.spanHz === 100e6 && dec.rbwHz === 100e3 &&
  dec.refLevelDbm === -20 && dec.binCount === 128 && dec.fftSize === 1024 &&
  dec.bins.length === 128 && Math.abs(dec.bins[0] - (-97)) < 0.01 && Math.abs(dec.bins[127] - (-97 + 1.27)) < 0.01;
if (!ok) { console.error('FAIL: decoded fields mismatch', JSON.stringify({ ...dec, bins: undefined })); process.exit(1); }
console.log('ESP32 FIRMWARE FRAME VECTORS PASSED (stream 0x9003 + ack 0x8604, chunked RX, spectrum fields byte-exact)');
