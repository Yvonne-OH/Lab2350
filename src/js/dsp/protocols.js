/**
 * Logic analyzer extended protocol decode stack (pure JS, zero dependencies).
 * Operates on packed 8-bit channel samples (bit i = channel Di) and returns
 * Saleae-style packets: { type, text, detail, hex, data, start, end, channel }.
 */

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function levelEdges(values, channel) {
  const bit = 1 << channel;
  const n = values.length;
  const edges = [];
  if (!n) return { edges, initial: 1 };
  let prev = (values[0] & bit) ? 1 : 0;
  for (let i = 1; i < n; i++) {
    const l = (values[i] & bit) ? 1 : 0;
    if (l !== prev) { edges.push({ i, level: l }); prev = l; }
  }
  return { edges, initial: prev };
}

function levelAt(values, channel, i) {
  const idx = clamp(Math.round(i), 0, Math.max(0, values.length - 1));
  return (values[idx] & (1 << channel)) ? 1 : 0;
}

const hex2 = v => '0x' + (v & 0xff).toString(16).toUpperCase().padStart(2, '0');
const hex4 = v => '0x' + (v & 0xffff).toString(16).toUpperCase().padStart(4, '0');
const fmtTime = (samples, sr) => {
  const us = samples / sr * 1e6;
  return us >= 1000 ? `${(us / 1000).toFixed(2)} ms` : `${us.toFixed(1)} µs`;
};

// ---------- PWM ----------

export function decodePWM(values, sampleRate, { channel = 7 } = {}) {
  const { edges } = levelEdges(values, channel);
  const out = [];
  let rise = null;
  for (let k = 0; k < edges.length; k++) {
    const e = edges[k];
    if (e.level === 1) { rise = e.i; continue; }
    if (rise === null) continue;
    const high = e.i - rise;
    const next = k + 1 < edges.length ? edges[k + 1].i : values.length;
    const low = next - e.i;
    const period = high + low;
    if (period > 0 && low > 0) {
      const freq = sampleRate / period;
      const duty = (high / period) * 100;
      out.push({
        type: 'PWM', channel, start: rise, end: e.i,
        freqHz: freq, dutyPct: duty,
        text: `${freq >= 1e3 ? (freq / 1e3).toFixed(2) + ' kHz' : freq.toFixed(1) + ' Hz'} · ${duty.toFixed(1)}%`,
        detail: `高 ${fmtTime(high, sampleRate)} · 周期 ${fmtTime(period, sampleRate)}`,
      });
    }
    rise = null;
  }
  return out;
}

// ---------- PS/2 ----------

const PS2_KEYS = {
  0x15: 'Q', 0x1a: 'Z', 0x1b: 'S', 0x1c: 'A', 0x1d: 'W', 0x1e: '2', 0x21: 'C',
  0x22: 'X', 0x23: 'D', 0x24: 'E', 0x25: '4', 0x26: '3', 0x29: 'Space', 0x2a: 'V',
  0x2b: 'F', 0x2c: 'T', 0x2d: 'R', 0x2e: '5', 0x31: 'M', 0x32: 'B', 0x33: 'H',
  0x34: 'G', 0x35: 'Y', 0x36: '6', 0x3a: 'N', 0x3b: 'J', 0x3c: 'U', 0x3d: '7',
  0x3e: '8', 0x41: 'O', 0x42: 'K', 0x43: 'I', 0x45: '0', 0x46: '9', 0x49: '.',
  0x4a: ',', 0x4b: 'L', 0x4c: 'P', 0x4d: ';', 0x4e: '-', 0x52: "'", 0x54: '[',
  0x55: '=', 0x5a: 'Enter', 0x5b: ']', 0x66: 'Backspace', 0x0d: 'Tab',
};

export function decodePS2(values, sampleRate, { clk = 6, data = 7 } = {}) {
  const { edges } = levelEdges(values, clk);
  const out = [];
  const findFalling = from => {
    for (let k = from; k < edges.length; k++) if (edges[k].level === 0) return k;
    return -1;
  };
  let e = findFalling(0);
  while (e >= 0) {
    const clockEdges = [e];
    let k = e;
    while (clockEdges.length < 11) {
      k = findFalling(k + 1);
      if (k < 0) break;
      clockEdges.push(k);
    }
    if (clockEdges.length === 11) {
      const bits = clockEdges.map(c => levelAt(values, data, edges[c].i - 1));
      const startBit = bits[0];
      const byte = bits.slice(1, 9).reduce((a, v, i) => a | (v << i), 0);
      const parity = bits[9];
      const stopBit = bits[10];
      const ones = bits.slice(1, 9).reduce((a, v) => a + v, 0);
      if (startBit === 0 && stopBit === 1 && (ones + parity) % 2 === 1) {
        out.push({
          type: 'PS2', channel: data, start: edges[clockEdges[0]].i, end: edges[clockEdges[10]].i,
          hex: hex2(byte), data: byte,
          text: `${hex2(byte)}${PS2_KEYS[byte] ? ' ' + PS2_KEYS[byte] : ''}`,
          detail: '起始位 0 · 奇校验通过 · 停止位 1',
        });
      }
      e = clockEdges[10];
    }
    e = findFalling(e + 1);
  }
  return out;
}

// ---------- 1-Wire (Dallas / Maxim) ----------

const ONEWIRE_CMD = {
  0x33: 'Read ROM', 0xcc: 'Skip ROM', 0x55: 'Match ROM', 0xf0: 'Search ROM',
  0x44: 'Convert T', 0xbe: 'Read Scratchpad', 0x4e: 'Write Scratchpad',
  0x48: 'Copy Scratchpad', 0xb8: 'Recall E²', 0xb4: 'Read Power Supply',
};

export function decodeOneWire(values, sampleRate, { channel = 2 } = {}) {
  const { edges } = levelEdges(values, channel);
  if (!edges.length) return [];
  const out = [];
  const bitPeriod = Math.round(sampleRate / 16000); // ~62.5 µs slot
  let bits = [], bitStart = 0, firstByte = true, expectFunction = false, dataIndex = 0, dataKind = '数据';

  const pushByte = (byte, start, end) => {
    const cmd = (firstByte || expectFunction) ? ONEWIRE_CMD[byte] : null;
    out.push({
      type: cmd ? '1W CMD' : '1W DATA', channel, start, end,
      hex: hex2(byte), data: byte,
      text: cmd ? `${hex2(byte)} ${cmd}` : hex2(byte),
      detail: cmd ? (firstByte ? 'ROM / 功能命令' : '功能命令') : `${dataKind} ${dataIndex + 1}`,
    });
    if (firstByte) {
      firstByte = false;
      expectFunction = byte === 0x33 || byte === 0x55 || byte === 0xf0 || byte === 0xcc;
      dataIndex = 0;
      dataKind = byte === 0x33 || byte === 0x55 || byte === 0xf0 ? 'ROM 字节'
        : byte === 0xbe || byte === 0x4e || byte === 0x48 ? '暂存器字节' : '命令参数';
    } else if (cmd) {
      expectFunction = false;
      dataIndex = 0;
      dataKind = byte === 0xbe || byte === 0x4e || byte === 0x48 ? '暂存器字节' : '命令参数';
    } else dataIndex++;
  };

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (e.level !== 0) continue;
    const lowEnd = i + 1 < edges.length ? edges[i + 1].i : values.length;
    const lowDur = lowEnd - e.i;
    if (lowDur > sampleRate * 400e-6) {
      // Reset pulse; the next low pulse is the slave presence pulse
      if (bits.length >= 8) pushByte(bits.reduce((a, v, k) => a | (v << k), 0), bitStart, e.i);
      bits = [];
      let presenceStart = -1, presenceEnd = -1;
      for (let j = i + 2; j + 1 < edges.length; j++) {
        if (edges[j].level === 0 && edges[j].i - lowEnd < Math.round(sampleRate * 300e-6)) {
          presenceStart = edges[j].i;
          presenceEnd = edges[j + 1].i;
          break;
        }
      }
      const presenceDur = presenceStart >= 0 ? presenceEnd - presenceStart : 0;
      out.push({
        type: '1W RESET', channel, start: e.i, end: presenceEnd >= 0 ? presenceEnd : lowEnd,
        text: 'Reset / Presence',
        detail: presenceDur > sampleRate * 30e-6 ? `应答脉冲 ${fmtTime(presenceDur, sampleRate)}` : '未检测到器件应答',
      });
      firstByte = true; expectFunction = false; dataIndex = 0;
      const skipTo = e.i + Math.round(sampleRate * 600e-6);
      while (i + 1 < edges.length && edges[i + 1].i < skipTo) i++;
      bitStart = skipTo;
      continue;
    }
    // Read/write time slot: sample within the 15–60 µs valid window
    const bit = levelAt(values, channel, e.i + Math.round(sampleRate * 20e-6));
    if (!bits.length) bitStart = e.i;
    bits.push(bit);
    if (bits.length === 8) {
      pushByte(bits.reduce((a, v, k) => a | (v << k), 0), bitStart, e.i + bitPeriod);
      bits = [];
    }
    const slotEnd = e.i + bitPeriod;
    while (i + 1 < edges.length && edges[i + 1].i < slotEnd) i++;
  }
  return out;
}

// ---------- LIN 2.x ----------

export function decodeLIN(values, sampleRate, { channel = 1, baud = 19200 } = {}) {
  const { edges } = levelEdges(values, channel);
  if (!edges.length) return [];
  const bitSamples = sampleRate / baud;
  const out = [];
  const readByte = startIdx => {
    const bits = [];
    for (let b = 0; b < 10; b++) bits.push(levelAt(values, channel, startIdx + (b + 0.5) * bitSamples));
    return {
      data: bits.slice(1, 9).reduce((a, v, k) => a | (v << k), 0),
      ok: bits[0] === 0 && bits[9] === 1,
    };
  };
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (e.level !== 0) continue;
    const next = i + 1 < edges.length ? edges[i + 1].i : values.length;
    const lowDur = next - e.i;
    if (lowDur < bitSamples * 13 || lowDur > bitSamples * 30) continue;
    const syncStart = next + bitSamples; // 1-bit break delimiter, then sync byte
    const sync = readByte(syncStart);
    if (!sync.ok || sync.data !== 0x55) continue;
    const pidStart = syncStart + 10 * bitSamples;
    const pid = readByte(pidStart);
    if (!pid.ok) continue;
    const id = pid.data & 0x3f;
    const p0 = (id ^ (id >> 1) ^ (id >> 2) ^ (id >> 4)) & 1;
    const p1 = (~((id >> 1) ^ (id >> 3) ^ (id >> 4) ^ (id >> 5))) & 1;
    const pidOk = ((pid.data >> 6) & 1) === p0 && ((pid.data >> 7) & 1) === p1;
    let dlc = id & 0x0f;
    if (dlc > 8) dlc = dlc === 9 ? 2 : dlc === 10 ? 4 : 8;
    let pos = pidStart + 10 * bitSamples;
    const bytes = [];
    for (let b = 0; b < dlc; b++) {
      bytes.push(readByte(pos).data);
      pos += 10 * bitSamples;
    }
    const chk = readByte(pos).data;
    const sum = bytes.reduce((a, v) => a + v, 0);
    const enhanced = ((~(sum + (pid.data & 0xff))) & 0xff) === chk;
    const classic = ((~sum) & 0xff) === chk;
    out.push({
      type: 'LIN', channel, start: e.i, end: pos + 10 * bitSamples,
      id, pid: pid.data, data: bytes, hex: bytes.map(hex2).join(' '),
      text: `ID 0x${id.toString(16).toUpperCase().padStart(2, '0')} · ${bytes.map(hex2).join(' ')}`,
      detail: `PID ${pidOk ? 'OK' : 'ERR'} · ${enhanced ? '增强校验 OK' : classic ? '经典校验 OK' : '校验 ERR'} · DLC ${dlc}`,
    });
    const endIdx = pos + 10 * bitSamples;
    while (i + 1 < edges.length && edges[i + 1].i < endIdx) i++;
  }
  return out;
}

// ---------- CAN 2.0A/B ----------

const CAN_CRC_POLY = 0x4599;

export function decodeCAN(values, sampleRate, { channel = 0, bitRate = 500000 } = {}) {
  const { edges } = levelEdges(values, channel);
  if (!edges.length) return [];
  const bitSamples = sampleRate / bitRate;
  const out = [];

  for (let e = 0; e < edges.length; e++) {
    const ed = edges[e];
    if (ed.level !== 0) continue;
    const prevEdge = e > 0 ? edges[e - 1].i : 0;
    if (ed.i - prevEdge < bitSamples * 3) continue; // interframe / SOF check
    const start = ed.i;
    let bitIdx = 0;
    let lastRaw = 0; // SOF = dominant (0) is the first bit of the stuffed stream
    let run = 1;
    let stuffPending = false;
    let crc = 0;
    let overrun = false;
    const rawBit = () => {
      const v = levelAt(values, channel, start + (bitIdx++ + 0.5) * bitSamples);
      if (start + bitIdx * bitSamples > values.length) overrun = true;
      return v;
    };
    const feedCrc = b => {
      // Classic CAN 2.0: CRC-15 covers SOF..data field on the destuffed bit stream.
      const mix = ((crc >> 14) & 1) ^ b;
      crc = (crc << 1) & 0x7fff;
      if (mix) crc ^= CAN_CRC_POLY;
    };
    // Returns exactly one destuffed bit per call, so a stuff bit immediately before
    // the CRC delimiter cannot consume the delimiter itself.
    const readBit = (withCrc = true) => {
      let b;
      while (true) {
        b = rawBit();
        if (!stuffPending) break;
        stuffPending = false;
        lastRaw = b; // complementary stuff bit ends the previous run
        run = 1;
      }
      if (b === lastRaw) {
        run++;
        if (run === 5) stuffPending = true;
      } else {
        run = 1;
        lastRaw = b;
      }
      if (withCrc) feedCrc(b);
      return b;
    };
    const readBits = (n, withCrc = true) => {
      let v = 0;
      for (let k = 0; k < n; k++) v = (v << 1) | readBit(withCrc);
      return v;
    };

    if (readBit() !== 0) { e++; continue; } // SOF (dominant)
    const base11 = readBits(11); // ID10..ID0 (std) or ID28..ID18 (ext)
    const srrOrRtr = readBit();
    const ide = readBit();
    const extended = srrOrRtr === 1 && ide === 1;
    let id, rtr, dlc;
    if (extended) {
      // ID28..ID18 (11) + SRR(1) + IDE(1) + ID17..ID0 (18) + RTR + r1 + r0 + DLC
      const extLow = readBits(18);
      rtr = readBit();
      const r1 = readBit(), r0 = readBit();
      id = (base11 << 18) | extLow;
      dlc = readBits(4);
      void r1; void r0;
    } else if (ide === 0) {
      // ID10..ID0 (11) + RTR + IDE(0) + r0 + DLC
      id = base11;
      rtr = 0;
      const r0 = readBit();
      dlc = readBits(4);
      void r0;
    } else { e++; continue; }
    if (dlc > 8 || overrun) { e++; continue; }
    const data = [];
    for (let b = 0; b < dlc; b++) data.push(readBits(8));
    const crcRx = readBits(15, false); // CRC field is stuffed too, but not fed into CRC
    const crcDelim = readBit(false);
    const ack = readBit(false);        // ACK field is not bit-stuffed
    const ackDelim = readBit(false);
    if (crcDelim !== 1 || ackDelim !== 1) { e++; continue; }
    const end = start + bitIdx * bitSamples;
    out.push({
      type: 'CAN', channel, start, end, id, rtr, extended, data, crcOk: crc === crcRx,
      hex: data.map(hex2).join(' '),
      text: `${extended ? '29-bit ' : ''}ID 0x${id.toString(16).toUpperCase().padStart(extended ? 8 : 4, '0')} · ${data.map(hex2).join(' ') || (rtr ? 'RTR' : 'DLC 0')}`,
      detail: `DLC ${dlc} · CRC ${crc === crcRx ? 'OK' : 'ERR'} · ACK ${ack === 0 ? 'OK' : '无应答'}`,
    });
    while (e + 1 < edges.length && edges[e + 1].i < end) e++;
  }
  return out;
}

// ---------- I2S ----------

export function decodeI2S(values, sampleRate, { sclk = 3, ws = 4, sd = 5, wordBits = 16 } = {}) {
  const { edges } = levelEdges(values, sclk);
  const out = [];
  let bits = [], channelSide = null, wordStart = 0;
  for (let k = 0; k < edges.length; k++) {
    const e = edges[k];
    if (e.level !== 1) continue; // sample SD on SCLK rising edge
    const side = levelAt(values, ws, e.i) ? 'R' : 'L';
    const bit = levelAt(values, sd, e.i - 1);
    if (channelSide !== null && side !== channelSide) {
      // Philips I²S: WS changes one BCLK before the MSB, so the first rising edge
      // after the WS transition carries the LSB of the previous channel's word.
      if (bits.length === wordBits - 1) {
        bits.push(bit);
        const shift = bits.reduce((a, v) => (a << 1) | v, 0);
        const val = shift >= (1 << (wordBits - 1)) ? shift - (1 << wordBits) : shift;
        out.push({
          type: 'I2S', channel: sd, start: wordStart, end: e.i,
          hex: hex4(shift & 0xffff), sample: val, side: channelSide,
          text: `${channelSide}: ${val >= 0 ? '+' : ''}${val}`,
          detail: `${wordBits}-bit 有符号 PCM · Philips 标准 1 BCLK 延迟`,
        });
      }
      bits = [];
      channelSide = side;
      wordStart = e.i;
      continue;
    }
    if (!bits.length) { channelSide = side; wordStart = e.i; }
    if (bits.length < wordBits) bits.push(bit);
  }
  void sampleRate;
  return out;
}

// ---------- Manchester (IEEE 802.3 / G.E. Thomas) ----------

export function decodeManchester(values, sampleRate, { channel = 0, bitRate = 100000 } = {}) {
  const { edges } = levelEdges(values, channel);
  if (!edges.length) return [];
  const half = sampleRate / (bitRate * 2);
  const out = [];
  const buf = values;
  const n = buf.length;
  const hasMidTransition = c =>
    levelAt(buf, channel, c + half * 0.45) !== levelAt(buf, channel, c + half * 1.55);

  // Align to a bit boundary: candidate = mid-bit transition minus half a bit.
  let cursor = -1;
  for (const e of edges) {
    const c = e.i - half;
    if (c < 0) continue;
    let ok = true;
    for (let k = 0; k < 8 && c + (k + 1) * half * 2 < n; k++) {
      if (!hasMidTransition(c + k * half * 2)) { ok = false; break; }
    }
    if (ok) { cursor = c; break; }
  }
  if (cursor < 0) return [];

  let bits = [], byteStart = 0, syncCount = 0;
  while (cursor + half * 2 < n) {
    if (!hasMidTransition(cursor)) { // loss of lock: re-align to next valid boundary
      bits = []; syncCount = 0;
      const ne = edges.find(x => x.i > cursor + half);
      if (!ne) break;
      cursor = ne.i - half;
      if (cursor < 0) break;
      continue;
    }
    const before = levelAt(buf, channel, cursor + half * 0.45);
    const after = levelAt(buf, channel, cursor + half * 1.55);
    const bit = after === 1 ? 1 : 0; // IEEE 802.3: 0 = high→low, 1 = low→high
    if (!bits.length) byteStart = cursor;
    bits.push(bit);
    if (bits.length === 8) {
      const byte = bits.reduce((a, v, i) => a | (v << (7 - i)), 0);
      if (byte === 0xaa || byte === 0x55) syncCount++;
      else syncCount = 0;
      out.push({
        type: 'MANCHESTER', channel, start: byteStart, end: cursor + half * 2,
        hex: hex2(byte), data: byte,
        text: syncCount > 0 ? `${hex2(byte)} SYNC` : hex2(byte),
        detail: `${(bitRate / 1000).toFixed(0)} kbit/s · IEEE 802.3 曼彻斯特`,
      });
      bits = [];
    }
    cursor += half * 2;
  }
  return out;
}

export const EXTENDED_DECODERS = Object.freeze({
  can: { label: 'CAN 2.0', channels: ['CAN_H'], channelKeys: ['channel'], params: { bitRate: 500000 } },
  lin: { label: 'LIN 2.x', channels: ['LIN'], channelKeys: ['channel'], params: { baud: 57600 } },
  onewire: { label: '1-Wire', channels: ['DQ'], channelKeys: ['channel'], params: {} },
  i2s: { label: 'I²S', channels: ['SCLK', 'WS', 'SD'], channelKeys: ['sclk', 'ws', 'sd'], params: { wordBits: 16 } },
  ps2: { label: 'PS/2', channels: ['CLK', 'DATA'], channelKeys: ['clk', 'data'], params: {} },
  pwm: { label: 'PWM', channels: ['PWM'], channelKeys: ['channel'], params: {} },
  manchester: { label: 'Manchester', channels: ['DATA'], channelKeys: ['channel'], params: { bitRate: 100000 } },
});
