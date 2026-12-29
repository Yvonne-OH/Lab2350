/**
 * Lab2350 USB Protocol v1.0 — structured command payload builders & response parsers.
 */
import { PayloadWriter, PayloadReader } from './codec.js';
import { FLAGS, ERR, STREAM_ID } from './constants.js';

export function infoResponse(payload) {
  const r = new PayloadReader(payload);
  const serialBytes = new Uint8Array(32);
  if (r.remaining >= 32) serialBytes.set(r.bytes.subarray(32, 64));
  return {
    protocolVersion: r.u16(),
    firmwareVersion: r.u16(),
    hardwareRev: r.u32(),
    featureFlags: r.u32(),
    psramBytes: r.u32(),
    scopeMaxSps: r.u32(),
    logicMaxSps: r.u32(),
    genMaxSps: r.u32(),
    adcBits: r.u16(),
    dacBits: r.u16(),
    serial: new TextDecoder().decode(serialBytes).replace(/\0.*$/, ''),
  };
}

export function capabilitiesResponse(payload) {
  const r = new PayloadReader(payload);
  return {
    scopeChannels: r.u32(),
    logicChannels: r.u32(),
    genChannels: r.u32(),
    scopeMaxDepth: r.u32(),
    logicMaxDepth: r.u32(),
    arbMaxPoints: r.u32(),
    scopeRateFlags: r.u32(),
    logicRateFlags: r.u32(),
    reserved: r.u32(),
    usbHighSpeed: r.u8() === 1,
    dmaChannels: r.u8(),
    pioSmCount: r.u8(),
  };
}

export function statusResponse(payload) {
  const r = new PayloadReader(payload);
  return {
    state: r.u8(),
    activeMode: r.u8(),
    channelActiveMask: r.u8(),
    reserved: r.u8(),
    uptimeMs: r.u32(),
    temperatureMdegC: r.u32(),
    bufferUsedBytes: r.u32(),
    samplesDelivered: r.u32(),
    samplesDropped: r.u32(),
    crcErrorCount: r.u32(),
    usbErrorCount: r.u32(),
  };
}

export function diagnosticsResponse(payload) {
  const r = new PayloadReader(payload);
  return {
    framesTx: r.u32(),
    framesRx: r.u32(),
    crcErrors: r.u32(),
    timeouts: r.u32(),
    overruns: r.u32(),
    drops: r.u32(),
    retries: r.u32(),
    avgRttUs: r.u32(),
    peakRttUs: r.u32(),
    vbusMv: r.u16(),
    flags: r.u8(),
  };
}

// ---------- Payload builders ----------

export function pingRequest(nonce) {
  return new PayloadWriter(4).u32(nonce).view;
}

export function pingResponse(payload) {
  const r = new PayloadReader(payload);
  return { nonce: r.u32(), uptimeMs: r.u32() };
}

export function setModeRequest(mode) {
  return new PayloadWriter(4).u8(mode).bytes(new Uint8Array(3)).view;
}

export function setTimebaseRequest(hostEpochNs) {
  return new PayloadWriter(8).u64(hostEpochNs).view;
}

export function scopeConfigureRequest(cfg) {
  const w = new PayloadWriter(36)
    .u32(cfg.sampleRate)
    .u32(cfg.recordLength)
    .u16(cfg.channelMask)
    .u8(((cfg.coupling?.[0] ?? 0) & 3) | (((cfg.coupling?.[1] ?? 0) & 3) << 2))
    .u8(((cfg.rangeIdx?.[0] ?? 0) & 3) | (((cfg.rangeIdx?.[1] ?? 0) & 3) << 2))
    .u32(cfg.preTriggerSamples ?? 0)
    .u8(cfg.triggerMode ?? 0)
    .u8(cfg.triggerSource ?? 0)
    .u8(cfg.triggerSlope ?? 0)
    .u8(cfg.flags ?? 0)
    .f32(cfg.triggerLevel ?? 0)
    .u32(cfg.holdoffNs ?? 0)
    .u16(((cfg.probe10x?.[0] ? 1 : 0) | 0) | ((cfg.probe10x?.[1] ? 1 : 0) << 1))
    .bytes(new Uint8Array(6));
  return w.view;
}

export function scopeConfigureResponse(payload) {
  const r = new PayloadReader(payload);
  return {
    hwTimeNs: r.u64(),
    actualSampleRate: r.u32(),
    recordLength: r.u16(),
  };
}

export function scopeSetTriggerRequest(trig) {
  return new PayloadWriter(16)
    .u8(trig.mode ?? 0).u8(trig.source ?? 0).u8(trig.slope ?? 0).u8(trig.flags ?? 0)
    .f32(trig.level ?? 0)
    .u32(trig.holdoffNs ?? 0)
    .u32(trig.preTriggerSamples ?? 0)
    .view;
}

export function armRequest(timeoutMs) {
  return new PayloadWriter(4).u32(timeoutMs).view;
}

export function timestampResponse(payload) {
  const r = new PayloadReader(payload);
  return { hwTimeNs: r.u64() };
}

export function scopeGetBlockRequest(blockIndex, channelMask, maxFrames = 64) {
  return new PayloadWriter(8).u32(blockIndex).u16(channelMask).u16(maxFrames).view;
}

export function scopeStreamStartRequest(cfg) {
  return new PayloadWriter(12)
    .u32(cfg.sampleRate)
    .u16(cfg.channelMask)
    .u16(cfg.frameSamples ?? 256)
    .u32(cfg.credits ?? 64)
    .view;
}

export function streamStartResponse(payload) {
  const r = new PayloadReader(payload);
  return { hwTimeNs: r.u64(), actualSampleRate: r.u32() };
}

export function countersResponse(payload) {
  const r = new PayloadReader(payload);
  return { delivered: r.u32(), dropped: r.u32() };
}

export function logicConfigureRequest(cfg) {
  const chMask = cfg.channelMask ?? 0xff;
  const enc = cfg.encoding ?? 0;
  const wide = enc >= 2 || chMask > 0xff;
  const pat = cfg.pattern ?? 0;
  const msk = cfg.mask ?? 0;
  const emsk = cfg.edgeMask ?? 0;
  return new PayloadWriter(24)
    .u32(cfg.sampleRate)
    .u32(cfg.recordLength)
    .u8(chMask & 0xff)
    .u8(enc)
    .u8(cfg.triggerMode ?? 0)
    .u8(wide ? ((chMask >> 8) & 0x0f) : 0)
    .u32(cfg.preTriggerSamples ?? 0)
    .u8(pat & 0xff)
    .u8(msk & 0xff)
    .u8(emsk & 0xff)
    .u8(cfg.edgeType ?? 0)
    .u8(wide ? ((pat >> 8) & 0x0f) : 0)
    .u8(wide ? ((msk >> 8) & 0x0f) : 0)
    .u8(wide ? ((emsk >> 8) & 0x0f) : 0)
    .u8(0)
    .view;
}

export function logicSetTriggerRequest(trig) {
  return new PayloadWriter(12)
    .u8(trig.mode ?? 0).u8(trig.pattern ?? 0).u8(trig.mask ?? 0).u8(trig.edgeMask ?? 0)
    .u8(trig.edgeType ?? 0).bytes(new Uint8Array(3))
    .u32(trig.preTriggerSamples ?? 0)
    .view;
}

export function logicGetBlockRequest(blockIndex, encoding = 0) {
  return new PayloadWriter(8).u32(blockIndex).u8(encoding).bytes(new Uint8Array(3)).view;
}

export function logicStreamStartRequest(cfg) {
  return new PayloadWriter(12)
    .u32(cfg.sampleRate)
    .u8(cfg.channelMask ?? 0xff)
    .u8(cfg.encoding ?? 0)
    .u16(cfg.frameSamples ?? 512)
    .u32(cfg.credits ?? 64)
    .view;
}

export function genConfigureRequest(cfg) {
  return new PayloadWriter(28)
    .u8(cfg.channel ?? 0)
    .u8(cfg.waveform ?? 0)
    .u8(cfg.flags ?? 0)
    .u8(0)
    .f32(cfg.frequencyHz ?? 1000)
    .f32(cfg.amplitudeVpp ?? 3.3)
    .f32(cfg.offsetV ?? 0)
    .f32(cfg.phaseDeg ?? 0)
    .f32(cfg.duty ?? 0.5)
    .u32(cfg.arbLength ?? 0)
    .view;
}

export function genEnableRequest(mask) {
  return new PayloadWriter(1).u8(mask).view;
}

export function maskResponse(payload) {
  return { activeMask: payload.length ? payload[0] : 0 };
}

export function genSetArbRequest(channel, totalPoints, offsetPoints, samples) {
  const n = Math.min(samples.length, 8192);
  const w = new PayloadWriter(8 + n * 2)
    .u8(channel).u8(0).u16(totalPoints).u16(offsetPoints).u16(n);
  for (let i = 0; i < n; i++) w.u16(samples[i] & 0x0fff);
  return w.view;
}

export function genSetModulationRequest(mod) {
  return new PayloadWriter(24)
    .u8(mod.channel ?? 0).u8(mod.modType ?? 0).bytes(new Uint8Array(2))
    .f32(mod.modFreqHz ?? 0)
    .f32(mod.modDepthOrDev ?? 0)
    .f32(mod.sweepStartHz ?? 0)
    .f32(mod.sweepStopHz ?? 0)
    .u32(mod.burstCycles ?? 0)
    .view;
}

export function genStateResponse(payload) {
  const r = new PayloadReader(payload);
  return {
    channelMask: r.u8(),
    activeMask: r.u8(),
    arbPoints: r.u16(),
    actualFreqHz: r.f32(),
    temperatureMdegC: r.u32(),
    reserved: r.u32(),
    arbChecksum: r.u32(),
    lastError: r.u16(),
  };
}

export function streamAckRequest(lastSeq, credits, resumeSeq = 0xffffffff) {
  return new PayloadWriter(10).u16(lastSeq).u32(credits).u32(resumeSeq).view;
}

export function setLedRequest(mode, brightness, rgb565, blinkMs) {
  return new PayloadWriter(8).u8(mode).u8(brightness).u16(rgb565).u32(blinkMs).view;
}

/** Decode a scope stream frame into per-channel Float32Array voltage values. */
export function decodeScopeFrame(frame, channelMask, rangeIdx = [0, 0], probe10x = [false, false]) {
  const r = new PayloadReader(frame.payload);
  let hwTimeNs = null;
  if (frame.flags & FLAGS.TIMESTAMPED) hwTimeNs = r.u64();
  const channels = [];
  for (let bit = 0; bit < 2; bit++) {
    if (!(channelMask & (1 << bit))) continue;
    channels.push(bit);
  }
  const samplesPerPoint = channels.length;
  const remainingBytes = r.remaining;
  const points = Math.floor(remainingBytes / (2 * samplesPerPoint));
  const out = {};
  for (const ch of channels) out[ch] = new Float32Array(points);
  const fullScale = [4, 8, 16, 40]; // 8-div span for 0.5/1/2/5 V/div (±2/4/8/20 V)
  for (let i = 0; i < points; i++) {
    for (let c = 0; c < channels.length; c++) {
      const raw = r.u16();
      const ch = channels[c];
      const v = ((raw - 2048) / 4095) * fullScale[rangeIdx[ch] ?? 0] * (probe10x[ch] ? 10 : 1);
      out[ch][i] = v;
    }
  }
  return { hwTimeNs, points, channels: out };
}

/** Decode a logic stream frame into {hwTimeNs, values: Uint8Array|Uint16Array, samples, encoding}. */
export function decodeLogicFrame(frame, encoding = 0) {
  const r = new PayloadReader(frame.payload);
  let hwTimeNs = null;
  if (frame.flags & FLAGS.TIMESTAMPED) hwTimeNs = r.u64();
  if (encoding === 1) {
    const vals = [];
    while (r.remaining >= 3) {
      const run = r.u16();
      const mask = r.u8();
      for (let i = 0; i < run && vals.length < 1 << 20; i++) vals.push(mask);
    }
    return { hwTimeNs, values: Uint8Array.from(vals), samples: vals.length, encoding };
  }
  if (encoding === 3) {
    const vals = [];
    while (r.remaining >= 4) {
      const run = r.u16();
      const mask = r.u16() & 0x0fff;
      for (let i = 0; i < run && vals.length < 1 << 20; i++) vals.push(mask);
    }
    return { hwTimeNs, values: Uint16Array.from(vals), samples: vals.length, encoding };
  }
  if (encoding === 2) {
    const n = Math.floor(r.remaining / 2);
    const values = new Uint16Array(n);
    for (let i = 0; i < n; i++) values[i] = r.u16() & 0x0fff;
    return { hwTimeNs, values, samples: n, encoding };
  }
  const values = r.bytes.subarray(r.off);
  return { hwTimeNs, values, samples: values.length, encoding };
}

// ---------- ESP32 Spectrum Analyzer (Protocol v1.1) ----------

/** SpectrumConfigPayload (20 B): center/span/rbw, ref level, attenuation, detector, avg, fft size. */
export function spectrumConfigureRequest(cfg) {
  return new PayloadWriter(20)
    .u32(cfg.centerHz ?? 2440e6)
    .u32(cfg.spanHz ?? 100e6)
    .u32(cfg.rbwHz ?? 100e3)
    .i16(cfg.refLevelDbm ?? -20)
    .u8(cfg.attenuationDb ?? 0)
    .u8(cfg.detector ?? 0)
    .u8(cfg.avgCount ?? 1)
    .u16(cfg.fftSize ?? 1024)
    .u8(0)
    .view;
}

export function spectrumSetMarkerRequest(freqHz, markerIndex = 0) {
  return new PayloadWriter(5).u8(markerIndex).u32(freqHz).view;
}

export function spectrumSetWaterfallRequest(enabled = true, intervalMs = 50) {
  return new PayloadWriter(3).u8(enabled ? 1 : 0).u16(intervalMs).view;
}

/**
 * Decode an EP3 spectrum stream frame.
 * Header (28 B): timestampNs u64, centerHz u32, spanHz u32, rbwHz u32,
 * refLevelDbm i16, attenuationDb u8, detector u8, binCount u16, fftSize u16.
 * Data: binCount × int16 centi-dBm (dBm × 100), little-endian.
 */
export function decodeSpectrumFrame(frame) {
  const r = new PayloadReader(frame.payload);
  const hwTimeNs = r.u64();
  const centerHz = r.u32();
  const spanHz = r.u32();
  const rbwHz = r.u32();
  const refLevelDbm = r.i16();
  const attenuationDb = r.u8();
  const detector = r.u8();
  const binCount = r.u16();
  const fftSize = r.u16();
  const bins = new Float32Array(binCount);
  if(!binCount||r.remaining!==binCount*2)throw Error('频谱数据不完整');
  for(let i=0;i<binCount;i++){const v=r.i16();bins[i]=v===-32768?NaN:v/100;}
  return { hwTimeNs, centerHz, spanHz, rbwHz, refLevelDbm, attenuationDb, detector, binCount, fftSize, bins };
}

/** Decode GET_PEAKS response: count u8 + N × { freqHz u32, powerCentiDbm i16 }. */
export function decodeSpectrumPeaks(payload) {
  const r = new PayloadReader(payload);
  const count = Math.min(16, r.u8());
  const peaks = [];
  for (let i = 0; i < count && r.remaining >= 6; i++) {
    peaks.push({ freqHz: r.u32(), powerDbm: r.i16() / 100 });
  }
  return peaks;
}

export { ERR, STREAM_ID };
