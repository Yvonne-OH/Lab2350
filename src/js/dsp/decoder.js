/**
 * Logic-analyzer protocol decoders: UART, I2C, SPI.
 * Each decoder returns packets with sample-index ranges so the UI can
 * highlight the corresponding region on the timing diagram.
 */

export function decodeUART(values, sampleRate, opts = {}) {
  const {
    channel = 0, baud = 115200, dataBits = 8, parity = 'none',
    stopBits = 1, invert = false,
  } = opts;
  const bit = 1 << channel;
  const bitSamples = sampleRate / baud;
  if (bitSamples < 2) return [];
  const packets = [];
  const get = i => !!(values[Math.min(values.length - 1, Math.max(0, i))] & bit) ^ invert;
  const sampleAt = idx => get(Math.round(idx)) ? 1 : 0;

  let i = 1;
  let guard = 0;
  while (i < values.length - bitSamples * (dataBits + 3) && guard++ < 200000) {
    // Start bit = falling edge (idle high)
    if (!get(i - 1) || get(i)) { i++; continue; }
    const start = i;
    let byte = 0;
    let ok = true;
    for (let b = 0; b < dataBits; b++) {
      const s = start + bitSamples * (b + 1.5);
      if (sampleAt(s)) byte |= (1 << b);
    }
    let parityOk = true;
    if (parity !== 'none') {
      const bits = byte.toString(2).split('1').length - 1;
      const p = sampleAt(start + bitSamples * (dataBits + 1.5));
      parityOk = parity === 'even' ? (p === (bits % 2)) : (p === ((bits + 1) % 2));
    }
    const stopStart = start + bitSamples * (dataBits + (parity === 'none' ? 1 : 2));
    const stopOk = sampleAt(stopStart + bitSamples * 0.5) === 1;
    const end = Math.min(values.length - 1, Math.round(stopStart + bitSamples * stopBits));
    // Resume 0.5 bit before the next possible start edge so back-to-back frames are not missed
    const nextScan = Math.max(start + Math.ceil(bitSamples * 2),
      Math.floor(start + bitSamples * (dataBits + (parity === 'none' ? 1 : 2) + stopBits - 0.5)));
    if (stopOk && parityOk) {
      packets.push({
        type: 'UART', start, end,
        data: byte,
        text: (byte >= 32 && byte <= 126) ? String.fromCharCode(byte) : `0x${byte.toString(16).padStart(2, '0').toUpperCase()}`,
        hex: `0x${byte.toString(16).padStart(2, '0').toUpperCase()}`,
        detail: `${baud} baud · ${dataBits}N${stopBits}`,
      });
    }
    i = Math.max(start + 1, nextScan);
  }
  return packets;
}

export function decodeI2C(values, sampleRate, opts = {}) {
  const { sda = 1, scl = 2, addressBits = 7 } = opts;
  const sdaBit = 1 << sda, sclBit = 1 << scl;
  const packets = [];
  const SDA = i => !!(values[i] & sdaBit);
  const SCL = i => !!(values[i] & sclBit);
  let i = 1;
  let guard = 0;
  let active = false;
  let byte = 0, bits = 0, byteStart = 0, firstByte = true;

  const flush = end => {
    if (!active || bits < 8) return;
    const ack = !SDA(Math.min(values.length - 1, end));
    const isAddr = firstByte && addressBits === 7;
    const addr = isAddr ? (byte >> 1) : null;
    const rw = isAddr ? (byte & 1) : null;
    packets.push({
      type: isAddr ? 'I2C ADDR' : 'I2C DATA',
      start: byteStart, end,
      data: byte,
      hex: `0x${byte.toString(16).padStart(2, '0').toUpperCase()}`,
      text: isAddr ? `0x${addr.toString(16).padStart(2, '0').toUpperCase()} ${rw ? 'READ' : 'WRITE'}` : `0x${byte.toString(16).padStart(2, '0').toUpperCase()}`,
      detail: ack ? 'ACK' : 'NACK',
      ack, address: addr, rw,
    });
    firstByte = false;
    byte = 0; bits = 0;
  };

  while (i < values.length && guard++ < 1000000) {
    const prevScl = SCL(i - 1), curScl = SCL(i);
    const prevSda = SDA(i - 1), curSda = SDA(i);
    if (curScl && !prevSda && curSda) {
      // STOP
      flush(i);
      packets.push({ type: 'I2C STOP', start: i, end: i, hex: 'P', text: 'STOP', detail: '' });
      active = false; firstByte = true;
      i++; continue;
    }
    if (curScl && prevSda && !curSda) {
      // START (or repeated START)
      if (active) flush(i);
      active = true; firstByte = true; byte = 0; bits = 0;
      packets.push({ type: 'I2C START', start: i, end: i, hex: 'S', text: 'START', detail: '' });
      byteStart = i;
      i++; continue;
    }
    if (active && curScl && !prevScl) {
      // SCL rising edge -> sample SDA (9th bit is ACK)
      if (bits < 8) {
        if (bits === 0) byteStart = i;
        byte = (byte << 1) | (curSda ? 1 : 0);
        bits++;
      } else {
        flush(i);
      }
    }
    i++;
  }
  return packets;
}

export function decodeSPI(values, sampleRate, opts = {}) {
  const { sclk = 3, mosi = 4, miso = 5, cs = 6, csActiveLow = true, cpol = 0, cpha = 0, bitOrder = 'msb', bitsPerWord = 8 } = opts;
  const clkBit = 1 << sclk, mosiBit = 1 << mosi, misoBit = 1 << miso, csBit = 1 << cs;
  const CLK = i => !!(values[i] & clkBit);
  const CS_ACTIVE = i => csActiveLow ? !(values[i] & csBit) : !!(values[i] & csBit);
  const activeEdgeRising = (cpol === cpha);
  const packets = [];
  let i = 1, guard = 0;
  while (i < values.length && guard++ < 1000000) {
    if (CS_ACTIVE(i) && !CS_ACTIVE(i - 1)) {
      const start = i;
      let tx = 0, rx = 0, bits = 0, wordStart = i;
      while (i < values.length && CS_ACTIVE(i) && guard++ < 1000000) {
        const edge = activeEdgeRising ? (CLK(i) && !CLK(i - 1)) : (!CLK(i) && CLK(i - 1));
        if (edge) {
          if (bits === 0) wordStart = i;
          const m = (values[i] & mosiBit) ? 1 : 0;
          const s = (values[i] & misoBit) ? 1 : 0;
          if (bitOrder === 'msb') {
            tx = (tx << 1) | m; rx = (rx << 1) | s;
          } else {
            tx |= (m << bits); rx |= (s << bits);
          }
          bits++;
          if (bits === bitsPerWord) {
            packets.push({
              type: 'SPI', start: wordStart, end: i,
              data: tx,
              hex: `0x${tx.toString(16).padStart(bitsPerWord / 4, '0').toUpperCase()}`,
              text: `TX ${tx.toString(16).padStart(2, '0').toUpperCase()} / RX ${rx.toString(16).padStart(2, '0').toUpperCase()}`,
              detail: `Mode ${(cpol << 1) | cpha}`,
              tx, rx,
            });
            bits = 0; tx = 0; rx = 0;
          }
        }
        i++;
      }
      if (i > start) packets.push({ type: 'SPI CS', start, end: Math.min(i, values.length - 1), hex: 'CS', text: '帧结束', detail: '' });
      continue;
    }
    i++;
  }
  return packets;
}

/** Export logic values to IEEE 1364 VCD format (supports up to 12 channels D0-D11). */
export function exportVCD(values, sampleRate, channelNames = null, channelCount = 12) {
  const chN = Math.max(1, Math.min(12, channelCount || (values instanceof Uint16Array ? 12 : 8)));
  const lines = ['$date', `   ${new Date().toISOString()}`, '$end', '$version', '   Lab2350 Logic Analyzer v1.4', '$end', '$timescale 1ns $end', '$scope module logic $end'];
  for (let c = 0; c < chN; c++) {
    const name = channelNames?.[c] || `D${c}`;
    lines.push(`$var wire 1 ${String.fromCharCode(33 + c)} ${name} $end`);
  }
  lines.push('$upscope $end', '$enddefinitions $end', '#0');
  for (let c = 0; c < chN; c++) lines.push(`0${String.fromCharCode(33 + c)}`);
  const nsPerSample = 1e9 / sampleRate;
  let prev = 0;
  const step = Math.max(1, Math.floor(values.length / 200000));
  for (let i = 0; i < values.length; i += step) {
    const cur = values[i];
    const diff = cur ^ prev;
    if (diff) {
      lines.push(`#${Math.round(i * nsPerSample)}`);
      for (let c = 0; c < chN; c++) {
        if (diff & (1 << c)) lines.push(`${(cur >> c) & 1}${String.fromCharCode(33 + c)}`);
      }
      prev = cur;
    }
  }
  return lines.join('\n') + '\n';
}
