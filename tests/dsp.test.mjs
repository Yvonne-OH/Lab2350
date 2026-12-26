import test from 'node:test';
import assert from 'node:assert/strict';
import { decimateMinMax, decimateLogic, movingAverage } from '../src/js/dsp/decimate.js';
import { measureChannel, formatSI } from '../src/js/dsp/measure.js';
import { findEdgeTrigger, findLogicEdges } from '../src/js/dsp/trigger.js';
import { synthPoint, synthBuffer, quantizeArb } from '../src/js/dsp/waveform.js';
import { decodeUART, decodeI2C, decodeSPI, exportVCD } from '../src/js/dsp/decoder.js';
import {
  EXTENDED_DECODERS, decodePWM, decodePS2, decodeOneWire,
  decodeLIN, decodeCAN, decodeI2S, decodeManchester,
} from '../src/js/dsp/protocols.js';
import { buildLogicSelfTest, decodeDefaultConfig, encodeCanFrame, encodeManchester, SELF_TEST_PATTERNS } from '../src/js/dsp/selfTest.js';
import { SimulatorTransport } from '../src/js/transport/simulator.js';
import { WAVEFORM } from '../src/js/protocol/constants.js';

test('min/max decimation preserves glitches at any compression ratio', () => {
  const src = new Float32Array(100000).fill(0);
  src[54321] = 5.0;
  const d = decimateMinMax(src, 500);
  assert.equal(d.columns, 500);
  assert.equal(Math.max(...d.max), 5.0);
  assert.equal(Math.min(...d.min), 0);
});

test('logic decimation preserves transitions via OR/AND masks', () => {
  const v = new Uint8Array(1000).fill(0x00);
  v[777] = 0xff;
  const d = decimateLogic(v, 100);
  assert.ok(Array.from(d.orMask).some(x => x === 0xff));
  assert.ok(Array.from(d.andMask).every(x => x === 0x00));
});

test('moving average keeps length and smooths step', () => {
  const a = new Float32Array([0, 0, 0, 10, 10, 10]);
  const b = movingAverage(a, 3);
  assert.equal(b.length, 6);
  assert.equal(b[0], 0);
  assert.ok(b[3] > b[2] && b[3] < 10);
});

test('measureChannel computes exact sine parameters', () => {
  const fs = 100000;
  const n = 10000;
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) data[i] = 1.65 * Math.sin(2 * Math.PI * 1000 * i / fs);
  const m = measureChannel(data, fs);
  assert.ok(Math.abs(m.vpp - 3.3) < 0.01);
  assert.ok(Math.abs(m.frequency - 1000) < 1);
  assert.ok(Math.abs(m.rms - 1.65 / Math.SQRT2) < 0.02);
  assert.ok(m.duty > 0.48 && m.duty < 0.52);
  assert.ok(m.riseTime > 0 && m.riseTime < 0.0002);
});

test('formatSI handles engineering prefixes', () => {
  assert.equal(formatSI(1000, 'Hz'), '1 kHz');
  assert.equal(formatSI(2500000, 'Hz'), '2.5 MHz');
  assert.equal(formatSI(0, 'V'), '0 V');
  assert.equal(formatSI(null, 'V'), '—');
});

test('software edge trigger aligns to pre-trigger ratio', () => {
  const data = new Float32Array(1000).fill(-1);
  for (let i = 350; i < 1000; i++) data[i] = 1;
  const shift = findEdgeTrigger(data, 0, 'rising', 0.35);
  assert.ok(Math.abs(shift - 0) <= 1);
});

test('logic edge detection finds both slopes', () => {
  const values = Uint8Array.from([0, 0, 1, 1, 0, 1]);
  assert.deepEqual(findLogicEdges(values, 0, 'rising'), [2, 5]);
  assert.deepEqual(findLogicEdges(values, 0, 'falling'), [4]);
});

test('waveform synthesis and quantization', () => {
  assert.equal(synthPoint({ waveform: WAVEFORM.SINE, frequencyHz: 1000, amplitudeVpp: 2, offsetV: 0, phaseDeg: 0 }, 0), 0);
  assert.equal(synthPoint({ waveform: WAVEFORM.SINE, frequencyHz: 1000, amplitudeVpp: 2, offsetV: 0, phaseDeg: 90 }, 0), 1);
  assert.equal(synthPoint({ waveform: WAVEFORM.SQUARE, frequencyHz: 1000, amplitudeVpp: 2, duty: 0.5 }, 0.0001), 1);
  assert.equal(synthPoint({ waveform: WAVEFORM.SQUARE, frequencyHz: 1000, amplitudeVpp: 2, duty: 0.5 }, 0.0006), -1);
  const buf = synthBuffer({ waveform: WAVEFORM.TRIANGLE, frequencyHz: 500, amplitudeVpp: 2 }, 0.01, 200);
  assert.equal(buf.length, 200);
  const q = quantizeArb(new Float32Array([-3.3, 0, 3.3]), 6.6);
  assert.ok(q[0] <= 1 && q[1] === 2048 && q[2] >= 4094);
});

test('simulator bus yields decodable UART / I2C / SPI packets', () => {
  const sim = new SimulatorTransport();
  const values = sim._buildLogicSamples(40000, 2000000, 0xff);
  const uart = decodeUART(values, 2000000, { channel: 0, baud: 115200 });
  const text = uart.map(p => p.text).join('');
  assert.ok(text.includes('LAB2350'), `UART decoded: ${text}`);
  const i2c = decodeI2C(values, 2000000, { sda: 1, scl: 2 });
  const addr = i2c.find(p => p.type === 'I2C ADDR');
  assert.ok(addr, 'I2C address packet found');
  assert.equal(addr.address, 0x50);
  assert.ok(i2c.some(p => p.data === 0xab), 'I2C data 0xAB found');
  const spi = decodeSPI(values, 2000000, { sclk: 3, mosi: 4, miso: 5, cs: 6, bitsPerWord: 16 });
  assert.ok(spi.some(p => p.data === 0xa55c), `SPI word 0xA55C found in ${spi.length} packets`);
  const vcd = exportVCD(values, 2000000);
  assert.ok(vcd.includes('$timescale 1ns $end'));
  assert.ok(vcd.includes('$var wire 1 ! D0 $end'));
});

test('CAN 2.0 encoder: bit stuffing and CRC-15 destuffed vector', () => {
  const std = encodeCanFrame({ id: 0x123, data: [0x11, 0x22] });
  // Destuffed SOF..data field = 35 bits; CRC-15 (poly 0x4599) = 0x04B7
  let run = 1, last = 0, stuffPending = false, crc = 0, destuffedCount = 0;
  for (const b of std) {
    if (stuffPending) { stuffPending = false; last = b; run = 1; continue; }
    destuffedCount++;
    if (destuffedCount <= 35) {
      const mix = ((crc >> 14) & 1) ^ b;
      crc = (crc << 1) & 0x7fff;
      if (mix) crc ^= 0x4599;
    }
    if (b === last) { run++; if (run === 5) stuffPending = true; }
    else { run = 1; last = b; }
  }
  assert.equal(crc, 0x04b7);
  // No 6 consecutive identical bits from SOF through CRC delimiter (EOF/IFS are not stuffed)
  let maxRun = 0; run = 0; last = -1;
  for (const b of std.slice(0, 51)) { if (b === last) run++; else { run = 1; last = b; } maxRun = Math.max(maxRun, run); }
  assert.ok(maxRun <= 5, `CAN stuffing violated: run=${maxRun}`);
});

test('extended protocol decoders decode all self-test patterns', () => {
  const sr = 10000000, N = 32768;
  const decoders = {
    can: (v, s) => decodeCAN(v, s, decodeDefaultConfig('can')),
    lin: (v, s) => decodeLIN(v, s, decodeDefaultConfig('lin')),
    onewire: (v, s) => decodeOneWire(v, s, decodeDefaultConfig('onewire')),
    i2s: (v, s) => decodeI2S(v, s, decodeDefaultConfig('i2s')),
    ps2: (v, s) => decodePS2(v, s, decodeDefaultConfig('ps2')),
    pwm: (v, s) => decodePWM(v, s, decodeDefaultConfig('pwm')),
    manchester: (v, s) => decodeManchester(v, s, decodeDefaultConfig('manchester')),
  };
  assert.deepEqual(Object.keys(SELF_TEST_PATTERNS).sort(), Object.keys(decoders).sort());
  assert.equal(Object.keys(EXTENDED_DECODERS).length, 7);

  // CAN 2.0A/B: standard + extended IDs, bit destuffing, CRC-15, ACK
  const can = decoders.can(buildLogicSelfTest('can', N, sr), sr);
  assert.ok(can.length >= 3);
  const std = can.find(p => p.id === 0x123 && !p.extended);
  assert.ok(std && std.crcOk && std.data.join(',') === '17,34');
  const ext = can.find(p => p.id === 0x18fef100 && p.extended);
  assert.ok(ext && ext.crcOk, `extended frame missing: ${can.slice(0, 4).map(p => p.text)}`);
  assert.equal(ext.data.join(','), '165,90,60');
  const std2 = can.find(p => p.id === 0x321 && !p.extended);
  assert.ok(std2 && std2.crcOk && std2.data.join(',') === '222,173,190,239');

  // LIN 2.x: break, sync 0x55, PID parity, enhanced checksum
  const lin = decoders.lin(buildLogicSelfTest('lin', N, sr), sr);
  assert.equal(lin.length, 2);
  assert.equal(lin[0].id, 0x12);
  assert.equal(lin[0].pid, 0x92);
  assert.equal(lin[0].data.join(','), '52,86');
  assert.ok(lin[0].detail.includes('PID OK') && lin[0].detail.includes('增强校验 OK'));
  assert.equal(lin[1].id, 0x32);
  assert.equal(lin[1].pid, 0x32);
  assert.equal(lin[1].data.join(','), '165,90');
  assert.ok(lin[1].detail.includes('增强校验 OK'));

  // 1-Wire: reset/presence, ROM command, function command, scratchpad data
  const ow = decoders.onewire(buildLogicSelfTest('onewire', N, sr), sr);
  assert.equal(ow[0].type, '1W RESET');
  assert.ok(ow[0].detail.includes('应答脉冲'));
  assert.ok(ow.some(p => p.type === '1W CMD' && p.data === 0xcc));
  assert.ok(ow.some(p => p.type === '1W CMD' && p.data === 0xbe));
  assert.ok(ow.some(p => p.type === '1W DATA' && p.data === 0x1a && p.detail.includes('暂存器字节')));

  // I²S Philips: L/R assignment and signed 16-bit PCM sine samples
  const i2s = decoders.i2s(buildLogicSelfTest('i2s', N, sr), sr);
  assert.ok(i2s.length > 20);
  const left = i2s.find(p => p.side === 'L' && p.sample === 1375);
  const right = i2s.find(p => p.side === 'R' && p.sample > 0);
  assert.ok(left && right, 'L/R stereo samples missing');
  assert.ok(i2s.some(p => p.sample < 0), 'signed negative PCM sample missing');

  // PS/2: odd parity and key name mapping
  const ps2 = decoders.ps2(buildLogicSelfTest('ps2', N, sr), sr);
  assert.equal(ps2.length, 3);
  assert.equal(ps2[0].data, 0x1c);
  assert.ok(ps2[0].text.includes('A'));
  assert.ok(ps2.every(p => p.detail.includes('奇校验通过')));

  // PWM: frequency and duty cycle across segments
  const pwm = decoders.pwm(buildLogicSelfTest('pwm', N, sr), sr);
  assert.ok(pwm.some(p => Math.abs(p.freqHz - 2000) < 1 && Math.abs(p.dutyPct - 25) < 0.5));
  assert.ok(pwm.some(p => Math.abs(p.freqHz - 4000) < 1 && Math.abs(p.dutyPct - 50) < 0.5));
  assert.ok(pwm.some(p => Math.abs(p.freqHz - 1000) < 1 && Math.abs(p.dutyPct - 75) < 0.5));

  // Manchester IEEE 802.3: sync words and payload bytes
  const man = decoders.manchester(buildLogicSelfTest('manchester', N, sr), sr);
  assert.ok(man.length > 20);
  assert.ok(man.some(p => p.data === 0xaa && p.text.includes('SYNC')));
  assert.ok(man.some(p => p.data === 0xa5 && !p.text.includes('SYNC')));
  assert.ok(man.some(p => p.data === 0x3c));
});

test('self-test patterns stay decodable at multiple capture sample rates', () => {
  for (const sr of [2000000, 10000000, 50000000]) {
    const N = Math.round(sr * 0.0032768);
    const can = decodeCAN(buildLogicSelfTest('can', N, sr, 0xff), sr, decodeDefaultConfig('can'));
    assert.ok(can.length >= 3 && can.every(p => p.crcOk), `CAN at ${sr} S/s: ${can.length} frames`);
    const lin = decodeLIN(buildLogicSelfTest('lin', N, sr, 0xff), sr, decodeDefaultConfig('lin'));
    assert.ok(lin.length >= 2 && lin.every(p => p.detail.includes('增强校验 OK')), `LIN at ${sr} S/s`);
    const ps2 = decodePS2(buildLogicSelfTest('ps2', N, sr, 0xff), sr, decodeDefaultConfig('ps2'));
    assert.ok(ps2.length >= 2, `PS/2 at ${sr} S/s`);
  }
  // Manchester payload encoder alternates half-bit levels
  const bits = encodeManchester([0xaa, 0x55]);
  assert.equal(bits.length, 32);
  assert.equal(bits.join(''), '01100110011001101001100110011001');
});

test('performance: decimateMinMax & measureChannel on 1,000,000 samples', () => {
  const N = 1_000_000;
  const sig = new Float32Array(N);
  for (let i = 0; i < N; i++) sig[i] = Math.sin(2 * Math.PI * i / 1000) * 1.5;
  // warmup
  decimateMinMax(sig, 1200);
  measureChannel(sig, 1000000);
  const t0 = performance.now();
  for (let r = 0; r < 20; r++) decimateMinMax(sig, 1200);
  const decMs = (performance.now() - t0) / 20;
  const t1 = performance.now();
  for (let r = 0; r < 20; r++) measureChannel(sig, 1000000);
  const measMs = (performance.now() - t1) / 20;
  console.log(`    1M samples -> 1200px decimation: ${decMs.toFixed(2)} ms | full measure: ${measMs.toFixed(2)} ms`);
  assert.ok(decMs < 30, `decimation too slow: ${decMs} ms`);
  assert.ok(measMs < 40, `measure too slow: ${measMs} ms`);
});
