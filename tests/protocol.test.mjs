import test from 'node:test';
import assert from 'node:assert/strict';
import {
  crc32, crc32String, encodeFrame, decodeFrame, FrameParser,
  PayloadWriter, PayloadReader, parseError, hexDump,
} from '../src/js/protocol/codec.js';
import {
  FRAME_MAGIC, HEADER_SIZE, CRC_SIZE, FLAGS, CMD, ERR, STREAM_ID,
} from '../src/js/protocol/constants.js';
import {
  decodeScopeFrame, decodeLogicFrame, infoResponse, capabilitiesResponse,
  genConfigureRequest, scopeConfigureRequest, logicConfigureRequest,
  streamAckRequest, scopeGetBlockRequest,
} from '../src/js/protocol/commands.js';
import { Lab2350Client } from '../src/js/protocol/client.js';
import { SimulatorTransport } from '../src/js/transport/simulator.js';

// performance.now exists in Node 22 global, fallback for safety
if (typeof globalThis.performance === 'undefined') globalThis.performance = (await import('node:perf_hooks')).performance;

test('CRC32 matches IEEE 802.3 test vector', () => {
  assert.equal(crc32String('123456789'), 0xcbf43926);
  assert.equal(crc32(new Uint8Array([])), 0);
});

test('GET_INFO request frame matches documented vector 2', () => {
  const frame = encodeFrame(1, CMD.GET_INFO);
  assert.equal(frame.byteLength, HEADER_SIZE + CRC_SIZE);
  const dv = new DataView(frame.buffer);
  assert.equal(dv.getUint32(0, true), 0x4c423235);
  assert.equal(dv.getUint16(4, true), 1);
  assert.equal(dv.getUint8(6), 1);
  assert.equal(dv.getUint8(7), 0x03);
  assert.equal(dv.getUint16(8, true), 0x0001);
  assert.equal(dv.getUint32(10, true), 0);
  assert.equal(dv.getUint32(16, true), crc32(frame, 0, 16));
  assert.deepEqual(Array.from(frame.subarray(0, 8)), [0x35, 0x32, 0x42, 0x4c, 0x01, 0x00, 0x01, 0x03]);
  assert.deepEqual(decodeFrame(frame), {
    seq: 1, version: 1, flags: 3, cmd: 1, length: 0,
    payload: frame.subarray(16, 16), crc: dv.getUint32(16, true), raw: frame,
  });
});

test('PING request frame matches documented vector 3', () => {
  const payload = new PayloadWriter(4).u32(0x12345678).view;
  const frame = encodeFrame(2, CMD.PING, payload, FLAGS.SINGLE_FRAME);
  assert.equal(frame.byteLength, 24);
  assert.deepEqual(Array.from(frame.subarray(16, 20)), [0x78, 0x56, 0x34, 0x12]);
  assert.ok(decodeFrame(frame));
});

test('decodeFrame rejects bad CRC, bad magic and truncation', () => {
  const frame = encodeFrame(3, CMD.PING, new PayloadWriter(4).u32(7).view);
  frame[frame.length - 1] ^= 0xff;
  assert.equal(decodeFrame(frame), null);
  const badMagic = frame.slice(); badMagic[0] = 0;
  assert.equal(decodeFrame(badMagic), null);
  assert.equal(decodeFrame(frame.subarray(0, 10)), null);
});

test('FrameParser reassembles arbitrary chunk splits and resyncs', () => {
  const frames = [
    encodeFrame(1, CMD.GET_INFO),
    encodeFrame(2, CMD.PING, new PayloadWriter(4).u32(0xabcdef01).view),
    encodeFrame(3, CMD.SET_MODE, new Uint8Array([4, 0, 0, 0])),
  ];
  const stream = new Uint8Array(frames.reduce((a, f) => a + f.length, 0) + 7);
  let off = 0;
  stream.set([1, 2, 3, 4, 5, 6, 7], 0); off = 7;
  for (const f of frames) { stream.set(f, off); off += f.length; }
  const got = [];
  const errs = [];
  const parser = new FrameParser(f => got.push(f), e => errs.push(e));
  for (let i = 0; i < stream.length; i += 3) parser.push(stream.subarray(i, Math.min(i + 3, stream.length)));
  assert.equal(got.length, 3);
  assert.equal(errs.length, 1);
  assert.equal(errs[0].type, 'DESYNC');
  assert.deepEqual(got.map(f => f.seq), [1, 2, 3]);
  assert.equal(new PayloadReader(got[1].payload).u32(), 0xabcdef01);
});

test('FrameParser handles corrupted CRC and recovers next frame', () => {
  const f1 = encodeFrame(1, CMD.GET_INFO);
  const f2 = encodeFrame(2, CMD.GET_INFO);
  f1[f1.length - 1] ^= 0xff;
  const merged = new Uint8Array(f1.length + f2.length);
  merged.set(f1); merged.set(f2, f1.length);
  const got = []; const errs = [];
  const parser = new FrameParser(f => got.push(f), e => errs.push(e));
  parser.push(merged);
  assert.equal(errs.length, 1);
  assert.equal(errs[0].type, 'BAD_CRC');
  assert.equal(got.length, 1);
  assert.equal(got[0].seq, 2);
});

test('payload writers/readers round-trip every numeric type', () => {
  const w = new PayloadWriter(21)
    .u8(0xab).u16(0xcdef).u32(0x12345678).u64(0x0102030405060708n)
    .f32(3.25).i16(-1234);
  const r = new PayloadReader(w.view);
  assert.equal(r.u8(), 0xab);
  assert.equal(r.u16(), 0xcdef);
  assert.equal(r.u32(), 0x12345678);
  assert.equal(r.u64(), 0x0102030405060708);
  assert.equal(r.f32(), 3.25);
  assert.equal(r.i16(), -1234);
});

test('error payload parsed correctly', () => {
  const w = new PayloadWriter(8).u16(ERR.BAD_PARAM).u16(CMD.GEN_CONFIGURE).u32(42);
  const frame = encodeFrame(1, CMD.GEN_CONFIGURE | 0x8000, w.view, FLAGS.ERROR);
  const err = parseError(decodeFrame(frame));
  assert.deepEqual(err, { code: ERR.BAD_PARAM, failedCmd: CMD.GEN_CONFIGURE, detail: 42 });
});

test('scope frame decoding matches documented vector 4', () => {
  const w = new PayloadWriter(8 + 8).u64(123456789);
  for (const v of [2048, 3000, 1000, 1500]) w.u16(v);
  const frame = {
    flags: FLAGS.STREAM | FLAGS.TIMESTAMPED,
    payload: w.view,
  };
  const out = decodeScopeFrame(frame, 0x03, [0, 0], [false, false]);
  assert.equal(out.hwTimeNs, 123456789);
  assert.equal(out.points, 2);
  assert.equal(out.channels[0][0], 0);
  assert.ok(Math.abs(out.channels[0][1] - (1000 - 2048) / 4095 * 4) < 1e-6);
  assert.ok(Math.abs(out.channels[1][0] - (3000 - 2048) / 4095 * 4) < 1e-5);
});

test('logic RLE16 decoding', () => {
  const w = new PayloadWriter(3 + 3 + 3).u16(100).u8(0x55).u16(2).u8(0xaa).u16(1).u8(0x00);
  const out = decodeLogicFrame({ flags: 0, payload: w.view }, 1);
  assert.equal(out.samples, 103);
  assert.equal(out.values[0], 0x55);
  assert.equal(out.values[99], 0x55);
  assert.equal(out.values[100], 0xaa);
  assert.equal(out.values[102], 0x00);
});

test('structured command builders produce spec-compliant sizes', () => {
  assert.equal(genConfigureRequest({}).byteLength, 28);
  assert.equal(scopeConfigureRequest({}).byteLength, 36);
  assert.equal(logicConfigureRequest({}).byteLength, 24);
  assert.equal(streamAckRequest(1, 64).byteLength, 10);
  assert.equal(scopeGetBlockRequest(0, 3, 64).byteLength, 8);
});

test('end-to-end client over simulator: link, info, capabilities, ping, status', async () => {
  const client = new Lab2350Client(new SimulatorTransport());
  const info = await client.connect();
  assert.equal(info.protocolVersion, 0x0101);
  assert.equal(info.serial, 'LAB2350-SIM0001');
  assert.equal(client.capabilities.scopeChannels, 2);
  assert.equal(client.capabilities.logicChannels, 12);
  const ping = await client.request(CMD.PING, new PayloadWriter(4).u32(0x5a5a5a5a).view);
  assert.equal(ping.cmd, CMD.PING | 0x8000);
  assert.equal(new PayloadReader(ping.payload).u32(), 0x5a5a5a5a);
  const status = await client.request(CMD.GET_STATUS);
  assert.equal(status.cmd, CMD.GET_STATUS | 0x8000);
  assert.equal(status.payload.length, 32);
  assert.equal(client.stats.crcErrors, 0);
  assert.equal(client.stats.resyncs, 0);
  await client.disconnect();
});

test('end-to-end scope acquisition streams frames then resolves', async () => {
  const client = new Lab2350Client(new SimulatorTransport());
  await client.connect();
  await client.request(CMD.SET_MODE, new Uint8Array([1]));
  await client.request(CMD.SCOPE_CONFIGURE, scopeConfigureRequest({
    sampleRate: 1000000, recordLength: 4096, channelMask: 3,
    rangeIdx: [0, 0], triggerMode: 0,
  }));
  await client.request(CMD.SCOPE_ARM, new PayloadWriter(4).u32(100).view);
  const frames = [];
  const unsub = client.setStreamHandler(f => { if (f.cmd === STREAM_ID.SCOPE) frames.push(f); });
  const resp = await client.request(CMD.SCOPE_GET_BLOCK, scopeGetBlockRequest(0, 3, 64), {
    timeout: 5000,
  });
  unsub();
  assert.equal(resp.cmd, CMD.SCOPE_GET_BLOCK | 0x8000);
  assert.ok(frames.length > 0, 'received stream frames');
  assert.ok(frames.every(f => f.flags & FLAGS.STREAM));
  const decoded = decodeScopeFrame(frames[0], 3, [0, 0]);
  assert.equal(decoded.channels[0].length, decoded.points);
  assert.ok(decoded.points > 0);
  // Data should not be all zeros
  assert.ok(decoded.channels[0].some(v => Math.abs(v) > 0.1));
  await client.disconnect();
});

test('end-to-end logic acquisition with 8-bit and 12-bit RAW/RLE16 encodings', async () => {
  for (const encoding of [0, 1, 2, 3]) {
    const client = new Lab2350Client(new SimulatorTransport());
    await client.connect();
    const wide = encoding >= 2;
    await client.request(CMD.LOGIC_CONFIGURE, logicConfigureRequest({
      sampleRate: 2000000, recordLength: 20000, channelMask: wide ? 0x0fff : 0xff, encoding,
    }));
    const frames = [];
    const unsub = client.setStreamHandler(f => { if (f.cmd === STREAM_ID.LOGIC) frames.push(f); });
    await client.request(CMD.LOGIC_GET_BLOCK,
      new PayloadWriter(8).u32(0).u8(encoding).bytes(new Uint8Array(3)).view,
      { timeout: 5000 });
    unsub();
    assert.ok(frames.length > 0);
    const decoded = decodeLogicFrame(frames[0], encoding);
    assert.ok(decoded.samples > 0);
    if (wide) assert.ok(decoded.values instanceof Uint16Array && decoded.values.some(v => (v & 0x0f00) !== 0));
    await client.disconnect();
  }
});

test('end-to-end generator configuration and error response', async () => {
  const client = new Lab2350Client(new SimulatorTransport());
  await client.connect();
  await client.request(CMD.GEN_CONFIGURE, genConfigureRequest({ channel: 0, frequencyHz: 2500, amplitudeVpp: 3.3 }));
  const state = await client.request(CMD.GEN_GET_STATE);
  assert.equal(state.payload.length, 32);
  await assert.rejects(
    () => client.request(CMD.GEN_CONFIGURE, genConfigureRequest({ channel: 9 })),
    err => err.code === ERR.BAD_PARAM
  );
  await assert.rejects(
    () => client.request(0x0999),
    err => err.code === ERR.UNSUPPORTED_CMD
  );
  await client.disconnect();
});

test('hexDump produces readable output', () => {
  assert.equal(hexDump(new Uint8Array([0, 1, 15, 255])), '00 01 0f ff');
});

test('ESP32 spectrum protocol: configure, stream frame decode and peak search', async () => {
  const { Lab2350Client } = await import('../src/js/protocol/client.js');
  const { SimulatorTransport } = await import('../src/js/transport/simulator.js');
  const {
    spectrumConfigureRequest, decodeSpectrumFrame, decodeSpectrumPeaks,
    spectrumSetMarkerRequest, spectrumSetWaterfallRequest,
  } = await import('../src/js/protocol/commands.js');

  const cfg = spectrumConfigureRequest({
    centerHz: 2440e6, spanHz: 100e6, rbwHz: 100e3,
    refLevelDbm: -20, attenuationDb: 0, detector: 0, avgCount: 1, fftSize: 1024,
  });
  assert.equal(cfg.length, 20);
  assert.equal(new DataView(cfg.buffer).getUint32(0, true), 2440e6);

  const transport = new SimulatorTransport();
  const client = new Lab2350Client(transport);
  let frames = [];
  client.setStreamHandler(f => {
    if (f.cmd === STREAM_ID.SPECTRUM) frames.push(decodeSpectrumFrame(f));
  });
  const info = await client.connect();
  assert.equal(info.protocolVersion, 0x0101);
  assert.ok(info.featureFlags & 0x40);
  await client.request(CMD.SPECTRUM_CONFIGURE, cfg);
  await client.request(CMD.SPECTRUM_START);
  const response = await client.request(CMD.SPECTRUM_GET_FRAME);
  assert.equal(response.payload.length, 6);
  assert.equal(frames.length, 1);
  const s = frames[0];
  assert.equal(s.binCount, 256);
  assert.equal(s.centerHz, 2440e6);
  assert.equal(s.spanHz, 100e6);
  assert.ok(s.bins.every(v => v > -120 && v < 20));
  assert.ok(s.bins.some(v => v > -50), 'Wi-Fi / CW carrier should be visible');
  const idx = Math.floor((2437e6 - (s.centerHz - s.spanHz / 2)) / (s.spanHz / (s.binCount - 1)));
  assert.ok(s.bins[idx] > -45, `CH6 Wi-Fi peak expected near bin ${idx}, got ${s.bins[idx]}`);

  const peaksResp = await client.request(CMD.SPECTRUM_GET_PEAKS);
  const peaks = decodeSpectrumPeaks(peaksResp.payload);
  assert.ok(peaks.length >= 3 && peaks.length <= 8);
  assert.ok(peaks[0].powerDbm > -45);
  assert.ok(Math.abs(peaks[0].freqHz - 2445e6) < 5e5, 'strongest CW carrier near 2445 MHz');
  await client.request(CMD.SPECTRUM_SET_MARKER, spectrumSetMarkerRequest(2437e6));
  assert.equal(transport.spectrumCfg.markerFreqHz, 2437e6);
  await client.request(CMD.SPECTRUM_SET_WATERFALL, spectrumSetWaterfallRequest(true, 50));
  assert.equal(transport.spectrumCfg.waterfallIntervalMs, 50);
  await client.request(CMD.SPECTRUM_STOP);
  assert.equal(transport.spectrumCfg.running, false);
  await client.disconnect();
});
