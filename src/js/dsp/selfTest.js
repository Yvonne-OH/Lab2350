/**
 * Logic analyzer built-in self-test pattern generators.
 * Produces packed 8-bit channel samples (bit i = Di) for demonstrate/verify
 * each extended protocol decoder without external hardware.
 */
import { EXTENDED_DECODERS } from './protocols.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Recommended decoder + minimum capture sample rate for each self-test pattern. */
export const SELF_TEST_PATTERNS = Object.freeze({
  can: { label: 'CAN 2.0', decoder: 'can', minSampleRate: 2000000 },
  lin: { label: 'LIN 2.x', decoder: 'lin', minSampleRate: 500000, baud: 57600 },
  onewire: { label: '1-Wire', decoder: 'onewire', minSampleRate: 100000 },
  i2s: { label: 'I²S', decoder: 'i2s', minSampleRate: 2000000 },
  ps2: { label: 'PS/2', decoder: 'ps2', minSampleRate: 100000 },
  pwm: { label: 'PWM', decoder: 'pwm', minSampleRate: 100000 },
  manchester: { label: 'Manchester', decoder: 'manchester', minSampleRate: 1000000 },
});

class WaveWriter {
  constructor(N, sampleRate, mask) {
    this.N = N;
    this.sr = sampleRate;
    this.v = new Uint8Array(N).fill(0xff & mask);
  }
  set(startS, endS, ch, level) {
    const i0 = clamp(Math.floor(startS * this.sr), 0, this.N);
    const i1 = clamp(Math.ceil(endS * this.sr), 0, this.N);
    const bit = 1 << ch;
    if (level) for (let i = i0; i < i1; i++) this.v[i] |= bit;
    else for (let i = i0; i < i1; i++) this.v[i] &= ~bit;
  }
  bits(startS, bitS, ch, bits) {
    for (let k = 0; k < bits.length; k++) {
      this.set(startS + k * bitS, startS + (k + 1) * bitS, ch, bits[k]);
    }
  }
  bytes(startS, bitS, ch, bytes) {
    const bits = [];
    for (const b of bytes) for (let k = 7; k >= 0; k--) bits.push((b >> k) & 1);
    this.bits(startS, bitS, ch, bits);
    return startS + bits.length * bitS;
  }
  uartByte(startS, bitS, ch, byte) {
    const bits = [0];
    for (let k = 0; k < 8; k++) bits.push((byte >> k) & 1);
    bits.push(1);
    this.bits(startS, bitS, ch, bits);
    return startS + bits.length * bitS;
  }
}

function canCrc15(bits) {
  let crc = 0;
  for (const b of bits) {
    const mix = ((crc >> 14) & 1) ^ b;
    crc = (crc << 1) & 0x7fff;
    if (mix) crc ^= 0x4599;
  }
  return crc;
}

/** Encode a classic CAN 2.0A/B data frame (bit-stuffed, CRC-15). */
export function encodeCanFrame({ id, extended = false, data = [] }) {
  const dlc = data.length;
  const body = [0]; // SOF
  if (!extended) {
    for (let b = 10; b >= 0; b--) body.push((id >> b) & 1);
    body.push(0, 0, 0); // RTR, IDE, r0
  } else {
    for (let b = 28; b >= 18; b--) body.push((id >> b) & 1);
    body.push(1, 1); // SRR, IDE
    for (let b = 17; b >= 0; b--) body.push((id >> b) & 1);
    body.push(0, 0, 0); // RTR, r1, r0
  }
  for (let b = 3; b >= 0; b--) body.push((dlc >> b) & 1);
  for (const byte of data) for (let b = 7; b >= 0; b--) body.push((byte >> b) & 1);
  const crc = canCrc15(body);
  const tail = [];
  for (let b = 14; b >= 0; b--) tail.push((crc >> b) & 1);
  tail.push(1, 0, 1); // CRC delimiter, ACK, ACK delimiter
  for (let k = 0; k < 10; k++) tail.push(1); // EOF(7) + IFS(3)

  const all = body.concat(tail);
  const stuffLimit = body.length + 16; // CRC sequence + CRC delimiter are stuffed
  const out = [];
  let run = 0, last = -1;
  for (let i = 0; i < all.length; i++) {
    const b = all[i];
    out.push(b);
    if (b === last) {
      run++;
      if (run === 5 && i < stuffLimit) {
        out.push(b ^ 1);
        last = b ^ 1;
        run = 1;
      }
    } else { run = 1; last = b; }
  }
  return out;
}

function linPid(id) {
  const p0 = (id ^ (id >> 1) ^ (id >> 2) ^ (id >> 4)) & 1;
  const p1 = (~((id >> 1) ^ (id >> 3) ^ (id >> 4) ^ (id >> 5))) & 1;
  return (id & 0x3f) | (p0 << 6) | (p1 << 7);
}

/** Manchester (IEEE 802.3) bit stream: 1 = low→high, 0 = high→low. */
export function encodeManchester(bytes) {
  const out = [];
  for (const byte of bytes) {
    for (let k = 7; k >= 0; k--) {
      const b = (byte >> k) & 1;
      out.push(b ? 0 : 1, b ? 1 : 0);
    }
  }
  return out;
}

function writeCan(w, N, sr, mask, ch) {
  const bitS = 1 / 500000;
  const frames = [
    encodeCanFrame({ id: 0x123, data: [0x11, 0x22] }),
    encodeCanFrame({ id: 0x18fef100, extended: true, data: [0xa5, 0x5a, 0x3c] }),
    encodeCanFrame({ id: 0x321, data: [0xde, 0xad, 0xbe, 0xef] }),
  ];
  let t = 0.00004;
  const limit = N / sr;
  for (let cycle = 0; t < limit; cycle++) {
    const bits = frames[cycle % frames.length];
    const span = 8 * bitS + bits.length * bitS + 4 * bitS;
    if (t + span > limit) break;
    w.set(t, t + 8 * bitS, ch, 1); // bus idle
    t += 8 * bitS;
    w.bits(t, bitS, ch, bits);
    t += bits.length * bitS + 4 * bitS;
  }
}

function writeLin(w, N, sr, mask, ch) {
  const bitS = 1 / 57600;
  const frames = [
    { id: 0x12, data: [0x34, 0x56] },
    { id: 0x32, data: [0xa5, 0x5a] },
  ];
  let t = 0.00005;
  const limit = N / sr;
  for (let cycle = 0; t < limit; cycle++) {
    const f = frames[cycle % frames.length];
    const pid = linPid(f.id);
    const chk = (~(f.data.reduce((a, v) => a + v, 0) + pid)) & 0xff;
    const span = (14 + 1 + 5 * 10 + 6) * bitS;
    if (t + span > limit) break;
    w.bits(t, bitS, ch, new Array(14).fill(0)); // break field
    t += 14 * bitS;
    w.set(t, t + bitS, ch, 1); // break delimiter
    t += bitS;
    t = w.uartByte(t, bitS, ch, 0x55); // sync
    t = w.uartByte(t, bitS, ch, pid);  // protected ID
    for (const b of f.data) t = w.uartByte(t, bitS, ch, b);
    t = w.uartByte(t, bitS, ch, chk);
    w.set(t, t + 6 * bitS, ch, 1); // inter-byte space
    t += 6 * bitS;
  }
}

function writeOneWire(w, N, sr, mask, ch) {
  const slotS = 1 / 16000; // 62.5 µs
  const rom = [0x28, 0x31, 0xa6, 0x4c, 0x89, 0x14, 0x02, 0x1d];
  const sequences = [
    [0xcc, 0xbe, 0x1a, 0x01], // Skip ROM + Read Scratchpad + temperature bytes
    [0x33, ...rom],           // Read ROM + 64-bit family/serial/CRC
  ];
  let t = 0.00003;
  const limit = N / sr;
  for (let s = 0; t < limit; s++) {
    const bytes = sequences[s % sequences.length];
    if (t + 0.000614 + bytes.length * 8 * slotS + 40e-6 > limit) break;
    // Master reset 480 µs + slave presence 96 µs
    w.set(t, t + 480e-6, ch, 0);
    t += 480e-6;
    w.set(t, t + 18e-6, ch, 1);
    t += 18e-6;
    w.set(t, t + 96e-6, ch, 0);
    t += 96e-6;
    w.set(t, t + 20e-6, ch, 1);
    t += 20e-6;
    for (let i = 0; i < bytes.length && t < N / sr; i++) {
      for (let b = 0; b < 8; b++) {
        const bit = (bytes[i] >> b) & 1;
        w.set(t, t + (bit ? 3e-6 : 60e-6), ch, 0);
        w.set(t + (bit ? 3e-6 : 60e-6), t + slotS, ch, 1);
        t += slotS;
      }
    }
    w.set(t, t + 120e-6, ch, 1);
    t += 120e-6;
  }
}

function writeI2S(w, N, sr, mask, { sclk, ws, sd }) {
  const fs = 8000; // 8 kHz audio slot -> 32 BCLK cycles per WS period
  const cycleS = 1 / (fs * 32);
  let leftPrevLsb = 0;
  let frame = 0;
  let t = 0.00001;
  while (t < N / sr) {
    const left = Math.round(8000 * Math.sin(2 * Math.PI * 220 * frame / fs));
    const right = Math.round(11000 * Math.sin(2 * Math.PI * 330 * frame / fs));
    const l = left & 0xffff, r = right & 0xffff;
    const lsb = c => c & 1;
    for (let c = 0; c < 32; c++) {
      const c0 = t + c * cycleS;
      const c1 = c0 + cycleS;
      const mid = c0 + cycleS / 2;
      // WS toggles on the falling edge of SCLK at c=0 and c=16
      w.set(t, t + 16 * cycleS, ws, 0);
      w.set(t + 16 * cycleS, t + 32 * cycleS, ws, 1);
      // SCLK low first half, high second half
      w.set(c0, mid, sclk, 0);
      w.set(mid, c1, sclk, 1);
      // SD changes on falling edge, sampled on rising edge (mid)
      let sdLevel;
      if (c === 0) sdLevel = leftPrevLsb;
      else if (c <= 15) sdLevel = (l >> (16 - c)) & 1;
      else if (c === 16) sdLevel = lsb(l);
      else sdLevel = (r >> (32 - c)) & 1;
      w.set(c0, c1, sd, sdLevel);
    }
    leftPrevLsb = lsb(r);
    frame++;
    t += 32 * cycleS;
  }
}

function writePS2(w, N, sr, mask, { clk, data }) {
  const halfS = 1 / 25000; // 12.5 kHz clock, 40 µs per half period
  const keys = [0x1c, 0x1b, 0x15, 0x24, 0x5a]; // A, S, Q, E, Enter
  let t = 0.00004;
  for (let cycle = 0; t < N / sr; cycle++) {
    const byte = keys[cycle % keys.length];
    const ones = byte.toString(2).replace(/0/g, '').length;
    const parity = (ones % 2 === 0) ? 1 : 0; // odd parity
    const bits = [0];
    for (let k = 0; k < 8; k++) bits.push((byte >> k) & 1);
    bits.push(parity, 1);
    for (let k = 0; k < bits.length; k++) {
      const c0 = t + k * 2 * halfS;
      // DATA changes while CLK is high (before falling edge)
      w.set(c0, c0 + halfS, data, bits[k]);
      w.set(c0, c0 + halfS, clk, 1);
      w.set(c0 + halfS, c0 + 2 * halfS, clk, 0);
    }
    t += bits.length * 2 * halfS + 200e-6;
    w.set(t - 200e-6, t, clk, 1);
    w.set(t - 200e-6, t, data, 1);
  }
}

function writePWM(w, N, sr, mask, ch) {
  const segments = [
    { freq: 2000, duty: 0.25, cycles: 2 },
    { freq: 4000, duty: 0.50, cycles: 4 },
    { freq: 1000, duty: 0.75, cycles: 1 },
  ];
  let t = 0.00001;
  for (const { freq, duty, cycles } of segments) {
    const period = 1 / freq;
    for (let c = 0; c < cycles; c++) {
      const t0 = t + c * period;
      w.set(t0, t0 + period * duty, ch, 1);
      w.set(t0 + period * duty, t0 + period, ch, 0);
    }
    t += cycles * period;
  }
}

function writeManchester(w, N, sr, mask, ch) {
  const bitS = 1 / 100000; // 100 kbit/s
  const halfS = bitS / 2;
  const payload = [0xaa, 0xaa, 0x55, 0xa5, 0x3c, 0x18, 0xaa, 0x55];
  const bits = encodeManchester(payload);
  let t = 0.00002;
  const limit = N / sr;
  while (t < limit) {
    const span = 8 * halfS + bits.length * halfS + 40e-6;
    if (t + span > limit) break;
    w.set(t, t + 8 * halfS, ch, 0); // idle low, first bit starts with low→high
    t += 8 * halfS;
    w.bits(t, halfS, ch, bits);
    t += bits.length * halfS + 40e-6;
  }
}

/** Generate a self-test waveform for the requested pattern. */
export function buildLogicSelfTest(pattern, N, sampleRate, mask = 0xff) {
  const w = new WaveWriter(N, sampleRate, mask);
  const def = EXTENDED_DECODERS[pattern];
  const cfg = def ? decodeDefaultConfig(pattern) : {};
  switch (pattern) {
    case 'can': writeCan(w, N, sampleRate, mask, cfg.channel); break;
    case 'lin': writeLin(w, N, sampleRate, mask, cfg.channel); break;
    case 'onewire': writeOneWire(w, N, sampleRate, mask, cfg.channel); break;
    case 'i2s': writeI2S(w, N, sampleRate, mask, cfg); break;
    case 'ps2': writePS2(w, N, sampleRate, mask, cfg); break;
    case 'pwm': writePWM(w, N, sampleRate, mask, cfg.channel); break;
    case 'manchester': writeManchester(w, N, sampleRate, mask, cfg.channel); break;
    default: break;
  }
  return w.v;
}

/** Default channel/pin mapping for each extended protocol. */
export function decodeDefaultConfig(pattern) {
  switch (pattern) {
    case 'can': return { channel: 0, bitRate: 500000 };
    case 'lin': return { channel: 1, baud: 57600 };
    case 'onewire': return { channel: 2 };
    case 'i2s': return { sclk: 3, ws: 4, sd: 5, wordBits: 16 };
    case 'ps2': return { clk: 6, data: 7 };
    case 'pwm': return { channel: 7 };
    case 'manchester': return { channel: 0, bitRate: 100000 };
    default: return {};
  }
}
