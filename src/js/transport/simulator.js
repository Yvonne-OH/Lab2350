/**
 * Lab2350 virtual instrument — speaks the exact same binary protocol as the
 * RP2350 firmware, so every feature can be exercised and verified without hardware.
 */
import { encodeFrame, decodeFrame, FrameParser, crc32 } from '../protocol/codec.js';
import { FLAGS, CMD, STREAM_ID, ERR, MODE, DEFAULT_INFO, WAVEFORM } from '../protocol/constants.js';
import { PayloadWriter, PayloadReader } from '../protocol/codec.js';
import { buildLogicSelfTest } from '../dsp/selfTest.js';
import {
  pingResponse, setModeRequest, scopeConfigureRequest, scopeSetTriggerRequest,
  armRequest, scopeGetBlockRequest, scopeStreamStartRequest, logicConfigureRequest,
  logicSetTriggerRequest, logicGetBlockRequest, logicStreamStartRequest,
  genConfigureRequest, genEnableRequest, genSetArbRequest, genSetModulationRequest,
  streamAckRequest, setLedRequest, genStateResponse,
} from '../protocol/commands.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SimulatorTransport {
  constructor(options = {}) {
    this.kind = 'simulator';
    this.onReceive = null;
    this.onDisconnect = null;
    this.connected = false;
    this.deviceSeq = 1;
    this.loopback = options.loopback ?? true;
    this.logicPattern = options.logicPattern ?? 'mixed';
    this.latencyMs = options.latencyMs ?? 0.18;
    this.state = MODE.IDLE;
    this.uptimeStart = Date.now();
    this.lastError = 0;
    this.stats = { framesTx: 0, framesRx: 0, crcErrors: 0, drops: 0, overruns: 0 };
    this.scopeCfg = {
      sampleRate: 1000000, recordLength: 10000, channelMask: 3,
      coupling: [0, 0], rangeIdx: [0, 0], probe10x: [false, false],
      triggerMode: 0, triggerSource: 0, triggerSlope: 0, triggerLevel: 0,
      holdoffNs: 0, preTriggerSamples: 0, flags: 0,
    };
    this.logicCfg = {
      sampleRate: 2000000, recordLength: 65536, channelMask: 0xff,
      encoding: 1, triggerMode: 0, preTriggerSamples: 0,
      pattern: 0, mask: 0, edgeMask: 0, edgeType: 0,
    };
    this.gen = [
      { channel: 0, waveform: WAVEFORM.SINE, frequencyHz: 1000, amplitudeVpp: 3.0, offsetV: 0, phaseDeg: 0, duty: 0.5, flags: 0, arbLength: 0, arb: null, enabled: true },
      { channel: 1, waveform: WAVEFORM.SQUARE, frequencyHz: 1000, amplitudeVpp: 2.0, offsetV: 0, phaseDeg: 0, duty: 0.5, flags: 0, arbLength: 0, arb: null, enabled: false },
    ];
    this.mod = [
      { modType: 0, modFreqHz: 0, modDepthOrDev: 0, sweepStartHz: 0, sweepStopHz: 0, burstCycles: 0 },
      { modType: 0, modFreqHz: 0, modDepthOrDev: 0, sweepStartHz: 0, sweepStopHz: 0, burstCycles: 0 },
    ];
    this.spectrumCfg = {
      centerHz: 2440e6, spanHz: 100e6, rbwHz: 100e3, refLevelDbm: -20,
      attenuationDb: 0, detector: 0, avgCount: 1, fftSize: 1024,
      binCount: 256, running: false, waterfall: true, waterfallIntervalMs: 50,
      markerFreqHz: 2437e6,
    };
    this.spectrumBins = new Float32Array(256);
    this.led = { mode: 0, brightness: 180, rgb565: 0x03e0, blinkMs: 0 };
    this.parser = new FrameParser(f => this._dispatch(f), e => {
      if (e.type === 'BAD_CRC') this.stats.crcErrors++;
    });
    this._pending = [];
  }

  get isConnected() { return this.connected; }

  async connect() {
    this.connected = true;
    await this._delay(2);
    return { vid: 0x2e8a, pid: 0x2350, product: 'Lab2350 Virtual Instrument' };
  }

  async disconnect() {
    this.connected = false;
    this.onDisconnect?.('已断开虚拟仪器');
  }

  async send(bytes) {
    if (!this.connected) throw new Error('虚拟仪器未连接');
    this.stats.framesRx++;
    this.parser.push(bytes);
  }

  _delay(ms = this.latencyMs) {
    if (!ms || ms <= 0.2) return Promise.resolve(); // microtask yield avoids browser 4 ms timer clamping
    return new Promise(r => setTimeout(r, ms));
  }

  _emitFrame(cmd, payload = null, flags = FLAGS.SINGLE_FRAME) {
    const frame = encodeFrame(this.deviceSeq++ & 0xffff, cmd, payload, flags);
    this.stats.framesTx++;
    this.onReceive?.(frame);
    return frame;
  }

  _emitError(reqCmd, code, detail = 0, flags = FLAGS.SINGLE_FRAME) {
    const w = new PayloadWriter(8).u16(code).u16(reqCmd).u32(detail);
    this._emitFrame(reqCmd | 0x8000, w.view, flags | FLAGS.ERROR);
    this.lastError = code;
  }

  _ack(cmd, payload = null, flags = FLAGS.SINGLE_FRAME) {
    this._emitFrame(cmd | 0x8000, payload, flags);
  }

  async _dispatch(frame) {
    await this._delay();
    const cmd = frame.cmd;
    const p = frame.payload;
    try {
      switch (cmd) {
        case CMD.GET_INFO: {
          const w = new PayloadWriter(64)
            .u16(DEFAULT_INFO.protocolVersion).u16(DEFAULT_INFO.firmwareVersion)
            .u32(DEFAULT_INFO.hardwareRev).u32(DEFAULT_INFO.featureFlags)
            .u32(DEFAULT_INFO.psramBytes).u32(DEFAULT_INFO.scopeMaxSps)
            .u32(DEFAULT_INFO.logicMaxSps).u32(DEFAULT_INFO.genMaxSps)
            .u16(DEFAULT_INFO.adcBits).u16(DEFAULT_INFO.dacBits);
          const serial = new Uint8Array(32);
          serial.set(new TextEncoder().encode(DEFAULT_INFO.serial));
          w.bytes(serial);
          this._ack(cmd, w.view);
          break;
        }
        case CMD.GET_CAPABILITIES: {
          const w = new PayloadWriter(48)
            .u32(2).u32(12).u32(2)
            .u32(262144).u32(8388608).u32(65536)
            .u32(0x1f).u32(0xff).u32(0)
            .u8(1).u8(12).u8(4).bytes(new Uint8Array(9));
          this._ack(cmd, w.view);
          break;
        }
        case CMD.SET_MODE: {
          const r = new PayloadReader(p);
          this.state = r.u8();
          this._ack(cmd);
          break;
        }
        case CMD.PING: {
          const r = new PayloadReader(p);
          const nonce = r.u32();
          this._ack(cmd, new PayloadWriter(8).u32(nonce).u32(Date.now() - this.uptimeStart).view);
          break;
        }
        case CMD.GET_STATUS: {
          const w = new PayloadWriter(32)
            .u8(this.state).u8(this.state).u8(this.gen.reduce((a, g, i) => a | (g.enabled ? 1 << i : 0), 0)).u8(0)
            .u32(Date.now() - this.uptimeStart).u32(41200)
            .u32(0).u32(this.stats.framesTx * 256).u32(this.stats.drops)
            .u32(this.stats.crcErrors).u32(0);
          this._ack(cmd, w.view);
          break;
        }
        case CMD.SET_TIMEBASE: {
          const r = new PayloadReader(p);
          r.u64();
          this._ack(cmd, new PayloadWriter(8).u64(Date.now() - this.uptimeStart).view);
          break;
        }
        case CMD.RESET:
          this.state = MODE.IDLE;
          break;
        case CMD.GET_DIAGNOSTICS: {
          const w = new PayloadWriter(40)
            .u32(this.stats.framesTx).u32(this.stats.framesRx)
            .u32(this.stats.crcErrors).u32(0).u32(this.stats.overruns).u32(this.stats.drops)
            .u32(0).u32(Math.round(this.latencyMs * 2000)).u32(Math.round(this.latencyMs * 4000))
            .u16(5000).u8(0).bytes(new Uint8Array(1));
          this._ack(cmd, w.view);
          break;
        }
        case CMD.SET_LED: {
          const r = new PayloadReader(p);
          this.led = { mode: r.u8(), brightness: r.u8(), rgb565: r.u16(), blinkMs: r.u32() };
          this._ack(cmd);
          break;
        }

        // ---------- Scope ----------
        case CMD.SCOPE_CONFIGURE: {
          const r = new PayloadReader(p);
          this.scopeCfg.sampleRate = clamp(r.u32(), 1000, 1000000);
          this.scopeCfg.recordLength = clamp(r.u32(), 64, 262144);
          this.scopeCfg.channelMask = r.u16() || 1;
          const cp = r.u8(), rg = r.u8();
          this.scopeCfg.coupling = [cp & 3, (cp >> 2) & 3];
          this.scopeCfg.rangeIdx = [rg & 3, (rg >> 2) & 3];
          this.scopeCfg.preTriggerSamples = r.u32();
          this.scopeCfg.triggerMode = r.u8();
          this.scopeCfg.triggerSource = r.u8();
          this.scopeCfg.triggerSlope = r.u8();
          this.scopeCfg.flags = r.u8();
          this.scopeCfg.triggerLevel = r.f32();
          this.scopeCfg.holdoffNs = r.u32();
          const pa = r.u16();
          this.scopeCfg.probe10x = [!!(pa & 1), !!(pa & 2)];
          const w = new PayloadWriter(16).u64(Date.now() - this.uptimeStart)
            .u32(this.scopeCfg.sampleRate).u16(this.scopeCfg.recordLength).u16(0);
          this._ack(cmd, w.view);
          break;
        }
        case CMD.SCOPE_SET_TRIGGER: {
          const r = new PayloadReader(p);
          Object.assign(this.scopeCfg, {
            triggerMode: r.u8(), triggerSource: r.u8(), triggerSlope: r.u8(), flags: r.u8(),
            triggerLevel: r.f32(), holdoffNs: r.u32(), preTriggerSamples: r.u32(),
          });
          this._ack(cmd);
          break;
        }
        case CMD.SCOPE_ARM:
        case CMD.SCOPE_FORCE: {
          // In NORMAL mode, verify trigger level is reachable (otherwise timeout)
          if (cmd === CMD.SCOPE_ARM && this.scopeCfg.triggerMode === 1) {
            const maxV = [4, 8, 16, 40][this.scopeCfg.rangeIdx[this.scopeCfg.triggerSource] ?? 0] / 2;
            if (Math.abs(this.scopeCfg.triggerLevel) > maxV) {
              this._emitError(cmd, ERR.TIMEOUT, 0);
              break;
            }
          }
          this._ack(cmd, new PayloadWriter(8).u64(Date.now() - this.uptimeStart).view);
          break;
        }
        case CMD.SCOPE_ABORT:
          this._ack(cmd);
          break;
        case CMD.SCOPE_GET_BLOCK: {
          const r = new PayloadReader(p);
          const blockIndex = r.u32();
          const channelMask = r.u16();
          const maxFrames = r.u16();
          if(await this._streamScope(channelMask, maxFrames, blockIndex)===false)return this._emitError(cmd,ERR.TIMEOUT);
          this._ack(cmd, new PayloadWriter(8).u64(Date.now() - this.uptimeStart).view);
          break;
        }
        case CMD.SCOPE_STREAM_START: {
          const r = new PayloadReader(p);
          this.scopeCfg.sampleRate = r.u32();
          this.scopeCfg.channelMask = r.u16() || 1;
          this._ack(cmd, new PayloadWriter(12).u64(Date.now() - this.uptimeStart).u32(this.scopeCfg.sampleRate).view);
          break;
        }
        case CMD.SCOPE_STREAM_STOP:
          this._ack(cmd, new PayloadWriter(8).u32(0).u32(0).view);
          break;

        // ---------- Logic ----------
        case CMD.LOGIC_CONFIGURE: {
          const r = new PayloadReader(p);
          this.logicCfg.sampleRate = clamp(r.u32(), 1000, 50000000);
          this.logicCfg.recordLength = clamp(r.u32(), 64, 8388608);
          const chLo = r.u8() || 0xff;
          this.logicCfg.encoding = r.u8();
          this.logicCfg.triggerMode = r.u8();
          const chHi = r.u8() & 0x0f;
          this.logicCfg.channelMask = chLo | (chHi << 8);
          this.logicCfg.preTriggerSamples = r.u32();
          const patLo = r.u8(), mskLo = r.u8(), emskLo = r.u8();
          this.logicCfg.edgeType = r.u8();
          const patHi = r.u8() & 0x0f, mskHi = r.u8() & 0x0f, emskHi = r.u8() & 0x0f;
          this.logicCfg.pattern = patLo | (patHi << 8);
          this.logicCfg.mask = mskLo | (mskHi << 8);
          this.logicCfg.edgeMask = emskLo | (emskHi << 8);
          this._ack(cmd, new PayloadWriter(12).u64(Date.now() - this.uptimeStart).u32(this.logicCfg.sampleRate).view);
          break;
        }
        case CMD.LOGIC_SET_TRIGGER: {
          const r = new PayloadReader(p);
          Object.assign(this.logicCfg, {
            triggerMode: r.u8(), pattern: r.u8(), mask: r.u8(), edgeMask: r.u8(), edgeType: r.u8(),
          });
          r.skip(3);
          this.logicCfg.preTriggerSamples = r.u32();
          this._ack(cmd);
          break;
        }
        case CMD.LOGIC_ARM:
        case CMD.LOGIC_FORCE:
          this._ack(cmd, new PayloadWriter(8).u64(Date.now() - this.uptimeStart).view);
          break;
        case CMD.LOGIC_ABORT:
          this._ack(cmd);
          break;
        case CMD.LOGIC_GET_BLOCK: {
          const r = new PayloadReader(p);
          const blockIndex = r.u32();
          const encoding = r.u8();
          if(await this._streamLogic(encoding, 4096, blockIndex)===false)return this._emitError(cmd,ERR.TIMEOUT);
          this._ack(cmd, new PayloadWriter(8).u64(Date.now() - this.uptimeStart).view);
          break;
        }
        case CMD.LOGIC_STREAM_START: {
          const r = new PayloadReader(p);
          this.logicCfg.sampleRate = r.u32();
          this.logicCfg.channelMask = r.u8() || 0xff;
          this.logicCfg.encoding = r.u8();
          this._ack(cmd, new PayloadWriter(12).u64(Date.now() - this.uptimeStart).u32(this.logicCfg.sampleRate).view);
          break;
        }
        case CMD.LOGIC_STREAM_STOP:
          this._ack(cmd, new PayloadWriter(8).u32(0).u32(0).view);
          break;

        // ---------- Generator ----------
        case CMD.GEN_CONFIGURE: {
          const r = new PayloadReader(p);
          const ch = r.u8();
          if (ch > 1) { this._emitError(cmd, ERR.BAD_PARAM, ch); break; }
          const g = this.gen[ch];
          g.waveform = r.u8(); g.flags = r.u8(); r.u8();
          g.frequencyHz = clamp(r.f32(), 0.001, 10000000);
          g.amplitudeVpp = clamp(r.f32(), 0, 10);
          g.offsetV = clamp(r.f32(), -5, 5);
          g.phaseDeg = r.f32();
          g.duty = clamp(r.f32(), 0.01, 0.99);
          g.arbLength = r.u32();
          this._ack(cmd);
          break;
        }
        case CMD.GEN_ENABLE:
        case CMD.GEN_DISABLE: {
          const r = new PayloadReader(p);
          const mask = r.u8();
          for (let i = 0; i < 2; i++) {
            if (mask & (1 << i)) this.gen[i].enabled = cmd === CMD.GEN_ENABLE;
          }
          const active = this.gen.reduce((a, g, i) => a | (g.enabled ? 1 << i : 0), 0);
          this._ack(cmd, new PayloadWriter(1).u8(active).view);
          break;
        }
        case CMD.GEN_SET_ARB: {
          const r = new PayloadReader(p);
          const ch = r.u8(); r.u8();
          const total = r.u16(), offset = r.u16(), count = r.u16();
          if (!this.gen[ch].arb || this.gen[ch].arb.length < total) this.gen[ch].arb = new Uint16Array(total);
          for (let i = 0; i < count; i++) this.gen[ch].arb[offset + i] = r.u16() & 0x0fff;
          this._ack(cmd);
          break;
        }
        case CMD.GEN_SET_MODULATION: {
          const r = new PayloadReader(p);
          const ch = r.u8();
          if (ch > 1) { this._emitError(cmd, ERR.BAD_PARAM, ch); break; }
          this.mod[ch] = {
            modType: r.u8(),
          };
          r.skip(2);
          this.mod[ch].modFreqHz = r.f32();
          this.mod[ch].modDepthOrDev = r.f32();
          this.mod[ch].sweepStartHz = r.f32();
          this.mod[ch].sweepStopHz = r.f32();
          this.mod[ch].burstCycles = r.u32();
          this._ack(cmd);
          break;
        }
        case CMD.GEN_SYNC_PHASE:
          this._ack(cmd);
          break;
        case CMD.GEN_GET_STATE: {
          const w = new PayloadWriter(32)
            .u8(0x03).u8(this.gen.reduce((a, g, i) => a | (g.enabled ? 1 << i : 0), 0))
            .u16(this.gen[0].arbLength)
            .f32(this.gen[0].frequencyHz).u32(41500).u32(0).u32(crc32(new Uint8Array([1, 2, 3]))).u16(this.lastError)
            .bytes(new Uint8Array(10));
          this._ack(cmd, w.view);
          break;
        }
        case CMD.STREAM_ACK:
        case CMD.STREAM_ABORT:
          this._ack(cmd);
          break;
        case CMD.SPECTRUM_CONFIGURE: {
          const r = new PayloadReader(p);
          const c = this.spectrumCfg;
          c.centerHz = r.u32();
          c.spanHz = clamp(r.u32(), 1e6, 100e6);
          c.rbwHz = clamp(r.u32(), 10000, 500000);
          c.refLevelDbm = r.i16();
          c.attenuationDb = r.u8();
          c.detector = r.u8();
          c.avgCount = clamp(r.u8(), 1, 16);
          c.fftSize = r.u16();
          this._ack(cmd);
          break;
        }
        case CMD.SPECTRUM_START:
          this.spectrumCfg.running = true;
          this.state = MODE.SPECTRUM;
          this._ack(cmd);
          break;
        case CMD.SPECTRUM_STOP:
          this.spectrumCfg.running = false;
          this._ack(cmd);
          break;
        case CMD.SPECTRUM_GET_FRAME: {
          const bins = this._buildSpectrumBins();
          this.spectrumBins = bins;
          this._emitSpectrumFrame(bins);
          this._ack(cmd, new PayloadWriter(6).u16(bins.length).u16(this.spectrumCfg.fftSize).u16(0).view);
          break;
        }
        case CMD.SPECTRUM_SET_MARKER: {
          const r = new PayloadReader(p);
          const idx = r.u8();
          const freqHz = r.u32();
          if (idx === 0) this.spectrumCfg.markerFreqHz = freqHz;
          this._ack(cmd);
          break;
        }
        case CMD.SPECTRUM_GET_PEAKS: {
          const peaks = this._spectrumPeaks(this.spectrumBins);
          const w = new PayloadWriter(1 + peaks.length * 6).u8(peaks.length);
          for (const pk of peaks) w.u32(pk.freqHz).i16(Math.round(pk.powerDbm * 100));
          this._ack(cmd, w.view);
          break;
        }
        case CMD.SPECTRUM_SET_WATERFALL: {
          const r = new PayloadReader(p);
          this.spectrumCfg.waterfall = r.u8() === 1;
          this.spectrumCfg.waterfallIntervalMs = clamp(r.u16(), 20, 1000);
          this._ack(cmd);
          break;
        }
        case CMD.DFU_ENTER:
          this._emitError(cmd, ERR.NOT_IMPLEMENTED, 0);
          break;
        default:
          this._emitError(cmd, ERR.UNSUPPORTED_CMD, 0);
      }
    } catch (err) {
      this._emitError(cmd, ERR.BAD_LENGTH, err.message?.length || 0);
    }
  }

  /** Generate simulated 12-bit ADC samples and emit EP2 stream frames. */
  async _streamScope(channelMask, maxFrames = 64, blockIndex = 0) {
    const cfg = this.scopeCfg;
    const N = clamp(cfg.recordLength, 64, 262144);
    const dt = 1 / cfg.sampleRate;
    const rng = mulberry32(0x2350 + blockIndex * 7919);
    const channels = [];
    for (let bit = 0; bit < 2; bit++) if (channelMask & (1 << bit)) channels.push(bit);

    const fullScale = [4, 8, 16, 40];
    const raw = {};
    for (const ch of channels) raw[ch] = new Uint16Array(N*2);
    for (let i = 0; i < N*2; i++) {
      const t = (i + blockIndex * 37) * dt;
      for (const ch of channels) {
        let v;
        if (this.loopback && ch === 0 && this.gen[0].enabled) {
          v = this._genSample(0, t);
        } else if (this.loopback && ch === 1 && this.gen[1].enabled) {
          v = this._genSample(1, t);
        } else {
          v = ch === 0
            ? 1.65 * Math.sin(2 * Math.PI * 1000 * t) + 0.12 * Math.sin(2 * Math.PI * 3000 * t)
            : (Math.sin(2 * Math.PI * 2500 * t) >= 0 ? 0.9 : -0.9);
        }
        const norm = v / (fullScale[cfg.rangeIdx[ch] ?? 0] * (cfg.probe10x[ch] ? 10 : 1));
        raw[ch][i] = clamp(Math.round(2048 + norm * 4095 + (rng() - 0.5) * 1.2), 0, 4095);
      }
    }

    // Apply trigger alignment: find threshold crossing in first 60% of record
    const srcCh = channels.includes(cfg.triggerSource) ? cfg.triggerSource : channels[0];
    const threshold = 2048 + (cfg.triggerLevel / (fullScale[cfg.rangeIdx[srcCh] ?? 0] * (cfg.probe10x[srcCh] ? 10 : 1))) * 4095;
    const pre=clamp(cfg.preTriggerSamples,0,N-1);
    let triggerIdx=-1;
    {
      for(let i=Math.max(1,pre,Math.ceil(cfg.holdoffNs*1e-9*cfg.sampleRate));i<pre+N;i++){
        const a = raw[srcCh][i - 1], b = raw[srcCh][i];
        const hit = cfg.triggerSlope === 1
          ? (a >= threshold && b < threshold)
          : (cfg.triggerSlope === 2 ? ((a < threshold && b >= threshold) || (a >= threshold && b < threshold)) : (a < threshold && b >= threshold));
        if (hit) { triggerIdx = i; break; }
      }
    }
    if(triggerIdx<0&&cfg.triggerMode)return false;
    const shift=Math.max(0,triggerIdx-pre);
    for(const ch of channels)raw[ch]=raw[ch].subarray(shift,shift+N);
    // Pack into stream frames (interleaved int16)
    const bytesPerPoint = channels.length * 2;
    const frameSamples = clamp(Math.floor(400 / bytesPerPoint), 32, 256);
    const perFrameBytes = frameSamples * bytesPerPoint;
    const totalFrames = Math.ceil(N / frameSamples);
    const sendFrames = Math.min(totalFrames, maxFrames || 64);
    const baseNs = Date.now() - this.uptimeStart;
    for (let f = 0; f < sendFrames; f++) {
      const start = f * frameSamples;
      const count = Math.min(frameSamples, N - start);
      const w = new PayloadWriter(8 + count * bytesPerPoint);
      if (f === 0) w.u64(baseNs);
      for (let i = 0; i < count; i++) {
        for (const ch of channels) w.u16(raw[ch][start + i]);
      }
      let flags = FLAGS.STREAM | FLAGS.SINGLE_FRAME;
      if (f === 0) flags |= FLAGS.TIMESTAMPED;
      if (f === sendFrames - 1) flags |= 0x40; // END marker (custom stream-end hint)
      this._emitFrame(STREAM_ID.SCOPE, w.view, flags);
      if (f % 16 === 15) await Promise.resolve();
    }
  }

  _genSample(ch, t) {
    const g = this.gen[ch];
    const mod = this.mod[ch];
    let freq = g.frequencyHz;
    if (mod.modType === 4) {
      const span = Math.max(1, mod.sweepStopHz - mod.sweepStartHz);
      const phase = ((t * (mod.modFreqHz || 1)) % 1 + 1) % 1;
      freq = mod.sweepStartHz + (mod.modType === 4 ? phase * span : 0);
    } else if (mod.modType === 2) {
      freq += (mod.modDepthOrDev || 0) * Math.sin(2 * Math.PI * (mod.modFreqHz || 1) * t);
    }
    const phase = ((t * freq + g.phaseDeg / 360) % 1 + 1) % 1;
    let val;
    const half = g.amplitudeVpp / 2;
    switch (g.waveform) {
      case WAVEFORM.SQUARE: val = phase < g.duty ? half : -half; break;
      case WAVEFORM.TRIANGLE: val = phase < 0.5 ? (4 * phase - 1) * half : (3 - 4 * phase) * half; break;
      case WAVEFORM.RAMP_UP: val = (2 * phase - 1) * half; break;
      case WAVEFORM.RAMP_DOWN: val = (1 - 2 * phase) * half; break;
      case WAVEFORM.DC: val = 0; break;
      case WAVEFORM.NOISE: val = (Math.sin(t * 123456.789 * 7) * 0.6 + Math.sin(t * 98765.432 * 13) * 0.4) * half; break;
      case WAVEFORM.PULSE: val = phase < g.duty ? half : -half; break;
      case WAVEFORM.ARB: {
        const arb = g.arb;
        if (arb && arb.length) {
          const idx = Math.floor(phase * arb.length) % arb.length;
          val = ((arb[idx] - 2048) / 2048) * half;
        } else val = 0;
        break;
      }
      default: val = Math.sin(2 * Math.PI * phase) * half;
    }
    if (mod.modType === 1) val *= 1 - (mod.modDepthOrDev || 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * (mod.modFreqHz || 1) * t));
    if (mod.modType === 3) {
      const pm = (mod.modDepthOrDev || 0) * Math.sin(2 * Math.PI * (mod.modFreqHz || 1) * t);
      val = Math.sin(2 * Math.PI * (phase + pm / (2 * Math.PI))) * half;
    }
    return g.offsetV + (mod.modType === 5 && (Math.floor(t * freq) % Math.max(2, 2*(mod.burstCycles || 4))) >= (mod.burstCycles || 4) ? 0 : val);
  }

  /** Build a realistic 12-channel digital bus (D0-D7 protocols + D8-D11 auxiliary clocks/pulses). */
  _buildLogicSamples(N, sampleRate, mask) {
    if (this.logicPattern && this.logicPattern !== 'mixed') {
      const base = buildLogicSelfTest(this.logicPattern, N, sampleRate, mask & 0xff);
      if (mask <= 0xff) return base;
      const out16 = new Uint16Array(N);
      for (let i = 0; i < N; i++) {
        let hi = 0;
        const t = i / sampleRate;
        if (Math.floor(t * 20000) % 2 === 0) hi |= 0x100; // D8
        if (Math.floor(t * 5000) % 4 === 0) hi |= 0x400;  // D10
        out16[i] = (base[i] | hi) & mask;
      }
      return out16;
    }
    const wide = mask > 0xff;
    const out = wide ? new Uint16Array(N) : new Uint8Array(N);
    // Schedule buses sequentially so a ~3.3 ms window shows all three protocols clearly.
    const tUart = 0.12e-3;
    const tI2C = 1.34e-3;
    const tSpi = 1.82e-3;
    const uartBit = 1 / 115200;
    const i2cHalf = 1 / 200000; // 100 kHz SCL
    const spiHalf = 1 / 500000; // 250 kHz SCLK
    const message = 'LAB2350 OK\n';
    // UART frame bytes: start(0) + 8 data LSB-first + stop(1)
    const uartBits = [];
    for (const ch of message) {
      uartBits.push(0);
      for (let b = 0; b < 8; b++) uartBits.push((ch.charCodeAt(0) >> b) & 1);
      uartBits.push(1);
    }
    // I2C: START, 0x50<<1|0, ACK, 0x12, ACK, 0xAB, ACK, STOP
    const i2cBytes = [(0x50 << 1) | 0, 0x12, 0xab];
    const i2cSeq = []; // {sda, scl}
    for (let b = 7; b >= 0; b--) {
      i2cSeq.push({ sda: (i2cBytes[0] >> b) & 1, scl: 0 });
      i2cSeq.push({ sda: (i2cBytes[0] >> b) & 1, scl: 1 });
    }
    i2cSeq.push({ sda: 0, scl: 0 }, { sda: 0, scl: 1 }); // ACK clock pulse
    for (let b = 7; b >= 0; b--) {
      i2cSeq.push({ sda: (i2cBytes[1] >> b) & 1, scl: 0 });
      i2cSeq.push({ sda: (i2cBytes[1] >> b) & 1, scl: 1 });
    }
    i2cSeq.push({ sda: 0, scl: 0 }, { sda: 0, scl: 1 }); // ACK clock pulse
    for (let b = 7; b >= 0; b--) {
      i2cSeq.push({ sda: (i2cBytes[2] >> b) & 1, scl: 0 });
      i2cSeq.push({ sda: (i2cBytes[2] >> b) & 1, scl: 1 });
    }
    i2cSeq.push({ sda: 0, scl: 0 }, { sda: 0, scl: 1 }); // ACK clock pulse
    i2cSeq.push({ sda: 0, scl: 0 });
    i2cSeq.push({ sda: 0, scl: 1 });
    i2cSeq.push({ sda: 1, scl: 1 }); // STOP: SDA rises while SCL high
    const spiWords = [0xa55c, 0x3c69];
    const spiBits = [];
    for (const w of spiWords) for (let b = 15; b >= 0; b--) spiBits.push((w >> b) & 1);

    for (let i = 0; i < N; i++) {
      const t = i / sampleRate;
      let v = 0x80 | 0x40 | 0x06 | 0x01; // idle: D7=1, CS=1, SCL=1, SDA=1, UART TX=1
      if (t >= tUart) {
        // D0: UART TX
        v &= ~0x01;
        const ut = (t - tUart) / uartBit;
        const ub = Math.floor(ut);
        if (ub >= uartBits.length || uartBits[ub]) v |= 1;
        // D1: I2C SDA, D2: I2C SCL
        const it = (t - tI2C) / i2cHalf;
        if (it < 1) { v |= 0x06; }                       // idle: SDA=1, SCL=1
        else if (it < 2) { v &= ~0x02; v |= 0x04; }      // START: SDA falls while SCL high
        else {
          const idx = Math.floor(it) - 2;
          if (idx < i2cSeq.length) {
            const s = i2cSeq[idx];
            if (s.sda) v |= 0x02; else v &= ~0x02;
            if (s.scl) v |= 0x04; else v &= ~0x04;
          } else { v |= 0x06; }
        }
        // D3: SPI SCLK, D4: MOSI, D5: MISO, D6: CS (active low)
        const st = (t - tSpi) / spiHalf;
        if (st >= 0 && st < spiBits.length * 2) {
          const idx = Math.floor(st);
          const bit = spiBits[Math.floor(idx / 2)];
          v &= ~0x40; // CS low
          if (idx % 2 === 1) v |= 0x08; // SCLK high on odd half
          if (bit) { v |= 0x10; v |= 0x20; } // MOSI/MISO loopback
        } else v |= 0x40;
        // D7: slow PWM (~3.3 kHz)
        if (Math.floor((t - tUart) * 6600) % 2 === 0) v |= 0x80; else v &= ~0x80;
        if (wide) {
          // D8: 20 kHz clock, D10: 5 kHz strobe pulse (D9/D11 idle low for realistic contrast)
          if (Math.floor((t - tUart) * 40000) % 2 === 0) v |= 0x100;
          if (Math.floor((t - tUart) * 10000) % 4 === 0) v |= 0x400;
        }
      }
      out[i] = v & mask;
    }
    return out;
  }

  async _streamLogic(encoding, maxFrames = 1024, blockIndex = 0) {
    const cfg = this.logicCfg;
    const N = clamp(cfg.recordLength, 64, 262144);
    const wide = encoding >= 2;
    const chMask = wide ? (cfg.channelMask || 0x0fff) : (cfg.channelMask & 0xff || 0xff);
    let raw = this._buildLogicSamples(cfg.triggerMode ? N * 2 : N, cfg.sampleRate, chMask);
    if (cfg.triggerMode) {
      if (!cfg.mask && !cfg.edgeMask) return false;
      const pre = cfg.preTriggerSamples;
      let i = Math.max(1, pre);
      const allBits = wide ? 0x0fff : 0xff;
      for (; i < pre + N; i++) {
        const diff = (raw[i] ^ raw[i - 1]) & cfg.edgeMask;
        if (!((raw[i] ^ cfg.pattern) & cfg.mask) && (!cfg.edgeMask ||
            (diff & (cfg.edgeType === 2 ? allBits : cfg.edgeType ? ~raw[i] : raw[i])))) break;
      }
      if (i === pre + N) return false;
      raw = raw.subarray(i - pre, i - pre + N);
    }
    const frames = [];
    const baseNs = Date.now() - this.uptimeStart;

    if (encoding === 1) {
      // RLE16 8-bit packed runs: [uint16 run][uint8 mask]
      let run = 1;
      let i = 0;
      let w = new PayloadWriter(720);
      let runsInFrame = 0;
      while (i < N) {
        while (i + run < N && (raw[i + run] & 0xff) === (raw[i] & 0xff) && run < 65535) run++;
        if (runsInFrame >= 240) {
          frames.push(w.view);
          w = new PayloadWriter(720);
          runsInFrame = 0;
        }
        w.u16(run).u8(raw[i] & 0xff);
        runsInFrame++;
        i += run;
        run = 1;
      }
      if (runsInFrame > 0) frames.push(w.view);
    } else if (encoding === 3) {
      // RLE16 12-bit packed runs: [uint16 run][uint16 mask]
      let run = 1;
      let i = 0;
      let w = new PayloadWriter(960);
      let runsInFrame = 0;
      while (i < N) {
        while (i + run < N && (raw[i + run] & 0x0fff) === (raw[i] & 0x0fff) && run < 65535) run++;
        if (runsInFrame >= 240) {
          frames.push(w.view);
          w = new PayloadWriter(960);
          runsInFrame = 0;
        }
        w.u16(run).u16(raw[i] & 0x0fff);
        runsInFrame++;
        i += run;
        run = 1;
      }
      if (runsInFrame > 0) frames.push(w.view);
    } else if (encoding === 2) {
      const chunk = 512;
      for (let s = 0; s < N; s += chunk) {
        const cnt = Math.min(chunk, N - s);
        const w = new PayloadWriter(cnt * 2);
        for (let k = 0; k < cnt; k++) w.u16(raw[s + k] & 0x0fff);
        frames.push(w.view);
      }
    } else {
      const chunk = 1024;
      for (let s = 0; s < N; s += chunk) {
        if (raw instanceof Uint8Array) frames.push(raw.subarray(s, Math.min(N, s + chunk)));
        else {
          const cnt = Math.min(chunk, N - s);
          const b = new Uint8Array(cnt);
          for (let k = 0; k < cnt; k++) b[k] = raw[s + k] & 0xff;
          frames.push(b);
        }
      }
    }

    const send = Math.min(frames.length, maxFrames || 1024);
    for (let f = 0; f < send; f++) {
      let flags = FLAGS.STREAM | FLAGS.SINGLE_FRAME;
      if (f === 0) flags |= FLAGS.TIMESTAMPED;
      if (f === send - 1) flags |= 0x40;
      const payload = frames[f];
      let out;
      if (f === 0) {
        out = new PayloadWriter(8 + payload.byteLength).u64(baseNs).bytes(payload).view;
      } else out = payload;
      this._emitFrame(STREAM_ID.LOGIC, out, flags);
      if (f % 16 === 15) await Promise.resolve();
    }
  }

  /** Realistic 2.4 GHz ISM RF spectrum for the ESP32 spectrum analyzer simulator. */
  _buildSpectrumBins() {
    const c = this.spectrumCfg;
    const N = c.binCount;
    const f0 = c.centerHz - c.spanHz / 2;
    const df = c.spanHz / (N - 1);
    const rbwMHz = c.rbwHz / 1e6;
    const noiseBase = -96 + 10 * Math.log10(c.rbwHz / 100e3) - c.attenuationDb;
    const t = (Date.now() - this.uptimeStart) / 1000;
    const rng = mulberry32(0x5ec7 + Math.floor(t * 4));

    const sources = [
      { f: 2412e6, peak: -52, w: 9.5e6, flat: true },   // Wi-Fi CH1
      { f: 2437e6, peak: -38, w: 9.5e6, flat: true },   // Wi-Fi CH6 (strongest)
      { f: 2462e6, peak: -56, w: 9.5e6, flat: true },   // Wi-Fi CH11
      { f: 2402e6, peak: -67, w: 1.1e6, flat: false },  // BLE adv
      { f: 2426e6, peak: -71, w: 1.1e6, flat: false },  // BLE adv
      { f: 2480e6, peak: -64, w: 1.1e6, flat: false },  // BLE adv
      { f: 2445e6, peak: -33, w: Math.max(0.25e6, rbwMHz * 0.6e6), flat: false }, // CW carrier
      { f: 2420e6, peak: -74, w: Math.max(0.3e6, rbwMHz * 0.8e6), flat: false },  // spur
      { f: 2451e6 + Math.sin(t * 0.9) * 4e6, peak: -60 + Math.sin(t * 2.1) * 8, w: 2.2e6, flat: false }, // hopping
    ];

    const bins = new Float32Array(N);
    const noiseLin = 10 ** (noiseBase / 10);
    for (let i = 0; i < N; i++) {
      const f = f0 + i * df;
      let p = noiseLin * (0.6 + rng() * 0.8);
      for (const s of sources) {
        const u = (f - s.f) / s.w;
        const shape = s.flat ? Math.exp(-0.5 * u ** 6) : Math.exp(-0.5 * u ** 2);
        if (shape > 1e-4) p += 10 ** (s.peak / 10) * shape;
      }
      let dbm = 10 * Math.log10(Math.max(p, 1e-12));
      if (c.detector === 1) {
        // RMS detector: average neighbouring bin powers
        let sum = 0, cnt = 0;
        for (let k = -1; k <= 1; k++) {
          const j = i + k;
          if (j < 0 || j >= N) continue;
          const ff = f0 + j * df;
          let pp = noiseLin;
          for (const s of sources) {
            const u = (ff - s.f) / s.w;
            pp += 10 ** (s.peak / 10) * (s.flat ? Math.exp(-0.5 * u ** 6) : Math.exp(-0.5 * u ** 2));
          }
          sum += pp; cnt++;
        }
        dbm = dbm * 0.35 + 10 * Math.log10(sum / cnt) * 0.65;
      } else if (c.detector === 2) {
        dbm -= 1.4 + rng() * 1.2; // sample detector loses transient peaks
      }
      bins[i] = clamp(dbm, -120, 20);
    }
    if (c.avgCount > 1) {
      // Exponential averaging reduces noise variance
      for (let i = 0; i < N; i++) bins[i] -= 2.5 * Math.log10(c.avgCount);
    }
    return bins;
  }

  /** Find up to 8 local maxima above noise floor + 8 dB. */
  _spectrumPeaks(bins) {
    const c = this.spectrumCfg;
    if (!bins || !bins.length) return [];
    const f0 = c.centerHz - c.spanHz / 2;
    const df = c.spanHz / (bins.length - 1);
    const sorted = Array.from(bins).sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.25)];
    const peaks = [];
    for (let i = 1; i < bins.length - 1; i++) {
      if (bins[i] > bins[i - 1] && bins[i] >= bins[i + 1] && bins[i] > floor + 8) {
        peaks.push({ freqHz: Math.round(f0 + i * df), powerDbm: bins[i] });
      }
    }
    peaks.sort((a, b) => b.powerDbm - a.powerDbm);
    // Merge peaks within 2 MHz
    const out = [];
    for (const pk of peaks) {
      if (out.some(o => Math.abs(o.freqHz - pk.freqHz) < 2e6)) continue;
      out.push(pk);
      if (out.length >= 8) break;
    }
    return out;
  }

  /** Emit one EP3 spectrum stream frame. */
  _emitSpectrumFrame(bins) {
    const c = this.spectrumCfg;
    const w = new PayloadWriter(28 + bins.length * 2)
      .u64(Date.now() - this.uptimeStart)
      .u32(c.centerHz).u32(c.spanHz).u32(c.rbwHz)
      .i16(c.refLevelDbm).u8(c.attenuationDb).u8(c.detector)
      .u16(bins.length).u16(c.fftSize);
    for (let i = 0; i < bins.length; i++) w.i16(Math.round(clamp(bins[i], -327.68, 327.67) * 100));
    this._emitFrame(STREAM_ID.SPECTRUM, w.view, FLAGS.STREAM | FLAGS.SINGLE_FRAME);
  }
}
