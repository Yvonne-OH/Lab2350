import test from 'node:test';
import assert from 'node:assert/strict';
import { decimateMinMax, decimateLogic, movingAverage } from '../src/js/dsp/decimate.js';
import { measureChannel, formatSI } from '../src/js/dsp/measure.js';
import { findEdgeTrigger, findLogicEdges } from '../src/js/dsp/trigger.js';
import { synthPoint, synthBuffer, quantizeArb } from '../src/js/dsp/waveform.js';
import { decodeUART, decodeI2C, decodeSPI, exportVCD } from '../src/js/dsp/decoder.js';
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
