/**
 * Lab2350 — main application controller.
 * Connects transport (WebUSB / Simulator) through Lab2350Client to the four views.
 */
import { Lab2350Client, Lab2350Error } from './protocol/client.js';
import { CMD, FLAGS, MODE, WAVEFORM, WAVEFORM_NAME, USB_FILTER, STREAM_ID } from './protocol/constants.js';
import {
  pingRequest, pingResponse, setModeRequest, statusResponse, diagnosticsResponse,
  scopeConfigureRequest, scopeGetBlockRequest, armRequest, logicConfigureRequest,
  logicGetBlockRequest, genConfigureRequest, genEnableRequest, genDisableRequest,
  genSetArbRequest, genSetModulationRequest, decodeScopeFrame, decodeLogicFrame,
  spectrumConfigureRequest, spectrumSetMarkerRequest, spectrumSetWaterfallRequest,
  decodeSpectrumFrame, decodeSpectrumPeaks,
} from './protocol/commands.js';
import { hexDump, PayloadWriter } from './protocol/codec.js';
import { WebUsbTransport } from './transport/usb.js';
import { SerialTransport } from './transport/serial.js';
import { SimulatorTransport } from './transport/simulator.js';
import { decodeUART, decodeI2C, decodeSPI, exportVCD } from './dsp/decoder.js';
import {
  EXTENDED_DECODERS, decodePWM, decodePS2, decodeOneWire,
  decodeLIN, decodeCAN, decodeI2S, decodeManchester,
} from './dsp/protocols.js';
import { SELF_TEST_PATTERNS, decodeDefaultConfig } from './dsp/selfTest.js';
import { formatSI, formatVoltage, measureChannel } from './dsp/measure.js';
import { ScopeView } from './views/scope.js';
import { LogicView, LOGIC_COLORS } from './views/logic.js';
import { GeneratorView } from './views/generator.js';
import { SpectrumView } from './views/spectrum.js';
import { initKnobs, syncKnob, syncAllKnobs } from './ui/knob.js';
import { initSelectGroups, syncSelectGroup } from './ui/controls.js';

const $ = id => document.getElementById(id);
const $$ = sel => Array.from(document.querySelectorAll(sel));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const RANGE_VDIV = [0.5, 1, 2, 5];
const DEFAULT_LOGIC_NAMES = ['UART TX', 'I²C SDA', 'I²C SCL', 'SPI SCLK', 'SPI MOSI', 'SPI MISO', 'SPI CS', 'PWM'];
const PRESETS_KEY = 'lab2350-presets-v1';
const APPEARANCE_KEY = 'lab2350-appearance';

const state = {
  currentView: 'scope',
  client: null,
  transport: null,
  connected: false,
  spectrumOnly: false,
  scope: {
    sampleRate: 1000000, recordLength: 10000, channelMask: 3,
    rangeIdx: [1, 1], coupling: [0, 0], probe10x: [false, false],
    triggerMode: 0, triggerSource: 0, triggerSlope: 0, triggerLevel: 0, holdoffNs: 0,
    running: false, singleInFlight: false, lastCaptures: 0,
  },
  logic: {
    sampleRate: 10000000, recordLength: 32768, encoding: 1,
    triggerMode: 0, pattern: 0, mask: 0, running: false, inFlight: false,
    values: new Uint8Array(0), decoder: 'uart', testPattern: 'mixed',
    uart: { channel: 0, baud: 115200 },
    i2c: { sda: 1, scl: 2 },
    spi: { sclk: 3, mosi: 4, miso: 5, cs: 6 },
    can: { channel: 0, bitRate: 500000 },
    lin: { channel: 1, baud: 57600 },
    onewire: { channel: 2 },
    i2s: { sclk: 3, ws: 4, sd: 5, wordBits: 16 },
    ps2: { clk: 6, data: 7 },
    pwm: { channel: 7 },
    manchester: { channel: 0, bitRate: 100000 },
    channelNames: [...DEFAULT_LOGIC_NAMES],
    packets: [],
  },
  gen: {
    selected: 0,
    channels: [
      { channel: 0, waveform: WAVEFORM.SINE, frequencyHz: 1000, amplitudeVpp: 3.0, offsetV: 0, phaseDeg: 0, duty: 0.5, enabled: true, arbLength: 0 },
      { channel: 1, waveform: WAVEFORM.SQUARE, frequencyHz: 1000, amplitudeVpp: 2.0, offsetV: 0, phaseDeg: 0, duty: 0.5, enabled: false, arbLength: 0 },
    ],
    mods: [
      { modType: 0, modFreqHz: 100, modDepthOrDev: 0.5, sweepStartHz: 1000, sweepStopHz: 10000, burstCycles: 8 },
      { modType: 0, modFreqHz: 100, modDepthOrDev: 0.5, sweepStartHz: 1000, sweepStopHz: 10000, burstCycles: 8 },
    ],
    spanSec: 0.002,
  },
  spectrum: {
    centerHz: 2440e6, spanHz: 100e6, rbwHz: 100e3, refLevelDbm: -20,
    attenuationDb: 0, detector: 0, avgCount: 1, fftSize: 1024,
    markerHz: 2437e6, running: false, inFlight: false,
    waterfall: true, waterfallIntervalMs: 50, loopToken: 0, cfgDirty: true, lastFrameTs: 0,
  },
  protoFilter: 'all',
  statusInfo: null,
  loopback: true,
  scopeLoopToken: 0,
  logicLoopToken: 0,
  fps: { renders: 0, captures: 0, lastT: performance.now(), value: 0 },
};

// ---------- Utilities ----------

function toast(message, kind = 'info', ms = 2600) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  $('toast-stack').appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    el.style.transition = 'all 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, ms);
}

function downloadBlob(content, filename, type = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 500);
}

function concatFloat(chunks) {
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Float32Array(n);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

function concatBytes(chunks) {
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Uint8Array(n);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

function formatRtt(us) {
  return us < 1000 ? `${us} µs` : `${(us / 1000).toFixed(2)} ms`;
}

function syncRangeFill(input) {
  const min = Number(input.min || 0), max = Number(input.max || 100);
  const pct = ((Number(input.value) - min) / Math.max(1e-9, max - min)) * 100;
  input.style.setProperty('--fill', `${clamp(pct, 0, 100).toFixed(1)}%`);
  syncKnob(input);
}

function refreshAllRangeFills() {
  $$('input[type="range"]').forEach(syncRangeFill);
  syncAllKnobs();
}

/** Update a status pill: text + LED kind ('ok' | 'stopped' | 'err'). */
function setPill(el, text, kind = 'ok') {
  if (!el) return;
  const t = el.querySelector('.pill-text');
  if (t) t.textContent = text; else el.textContent = text;
  el.classList.toggle('stopped', kind === 'stopped');
  el.classList.toggle('err', kind === 'err');
  const led = el.querySelector('.led');
  if (led) led.className = `led ${kind === 'ok' ? 'on' : kind === 'stopped' ? 'warn' : 'err'}`;
}

/** Set a meter bar width (0..1) on the bar element belonging to `id`. */
function setBarOf(id, t) {
  const el = $(id);
  const bar = el?.closest('.measure-item, .stat-cell')?.querySelector('.m-bar, .stat-bar');
  if (bar) bar.style.setProperty('--w', `${(clamp(t, 0, 1) * 100).toFixed(1)}%`);
}

/** Set a gauge-strip / VU bar width (0..1). */
function setBarW(barId, t) {
  const bar = $(barId);
  if (bar) bar.style.setProperty('--w', `${(clamp(t, 0, 1) * 100).toFixed(1)}%`);
}

function bindSegmented(container, onChange) {
  container.addEventListener('click', e => {
    const btn = e.target.closest('.seg-btn');
    if (!btn || !container.contains(btn)) return;
    for (const b of container.querySelectorAll('.seg-btn')) b.classList.toggle('active', b === btn);
    onChange(btn.dataset.value);
  });
}

function setSegmentedValue(container, value) {
  for (const b of container.querySelectorAll('.seg-btn')) b.classList.toggle('active', b.dataset.value === String(value));
}

// ---------- Views ----------

const scopeView = new ScopeView($('scope-canvas'), {
  onTimebaseChange: tb => {
    $('scope-timebase').textContent = formatSI(tb, 's', 2) + '/div';
    refreshMeasurementStrip();
  },
  onCursorChange: r => updateScopeCursorLabel(r),
  onVerticalChange: (ch, vdiv) => {
    const sel = ch === 0 ? $('scope-ch1-vdiv') : $('scope-ch2-vdiv');
    // snap select to closest option or leave custom label in legend
    const opts = Array.from(sel.options).map(o => RANGE_VDIV[Number(o.value)]);
    let best = 0;
    opts.forEach((v, i) => { if (Math.abs(v - vdiv) < Math.abs(opts[best] - vdiv)) best = i; });
    if (Math.abs(opts[best] - vdiv) < 1e-6) sel.value = String(best);
    syncSelectGroup(sel.id);
    updateScopeLegends();
  },
});

const logicView = new LogicView($('logic-canvas'), {
  onCursorChange: ({ dt, bus }) => {
    $('logic-cursor-readout').textContent = `Δt ${formatSI(dt, 's', 2)} · Bus ${bus}`;
  },
  onSelectPacket: (p, idx) => selectPacketInTable(idx),
});

const genView = new GeneratorView($('gen-canvas'), $('arb-canvas'));

const spectrumView = new SpectrumView($('spectrum-canvas'), $('waterfall-canvas'), {
  onConfigChange: cfg => {
    const sp = state.spectrum;
    sp.centerHz = cfg.centerHz; sp.spanHz = cfg.spanHz; sp.rbwHz = cfg.rbwHz;
    $('spec-center').value = String(Math.round(cfg.centerHz / 1e6));
    syncKnob($('spec-center'));
    $('spec-span').value = String(Math.round(cfg.spanHz / 1e6));
    $('spec-rbw').value = String(cfg.rbwHz);
    syncSelectGroup('spec-span');
    syncSelectGroup('spec-rbw');
    updateSpectrumReadouts();
    sp.cfgDirty = true;   // pushed once by the next sweep iteration
  },
  onMarkerChange: hz => {
    state.spectrum.markerHz = hz;
    $('spec-marker-freq').value = String((hz / 1e6).toFixed(1));
    syncKnob($('spec-marker-freq'));
    updateSpectrumReadouts();
    state.spectrum.cfgDirty = true;
  },
});

function updateScopeLegends() {
  const s = state.scope;
  const v1 = scopeView.vdiv[0], v2 = scopeView.vdiv[1];
  $('scope-legend-ch1').textContent = `${v1.toFixed(2)} V/div${s.probe10x[0] ? ' (10×)' : ''}`;
  $('scope-legend-ch2').textContent = `${v2.toFixed(2)} V/div${s.probe10x[1] ? ' (10×)' : ''}`;
}

function updateScopeCursorLabel(r) {
  if (!r) r = scopeView.getCursorReadout();
  $('scope-cursor-readout').textContent = `Δt ${formatSI(r.dt, 's', 2)} · ΔV ${r.dv == null ? '—' : formatVoltage(r.dv, 3)}`;
}

function refreshMeasurementStrip() {
  const m = scopeView.measure();
  const map = {
    'm-vpp': m ? formatVoltage(m.vpp, 2) : '—',
    'm-vmax': m ? formatVoltage(m.max, 2) : '—',
    'm-vmin': m ? formatVoltage(m.min, 2) : '—',
    'm-vavg': m ? formatVoltage(m.mean, 2) : '—',
    'm-vrms': m ? formatVoltage(m.rms, 2) : '—',
    'm-freq': m && m.frequency ? formatSI(m.frequency, 'Hz', 2) : '—',
    'm-period': m && m.period ? formatSI(m.period, 's', 2) : '—',
    'm-duty': m && m.duty != null ? `${(m.duty * 100).toFixed(1)}%` : '—',
    'm-rise': m && m.riseTime != null ? formatSI(m.riseTime, 's', 2) : '—',
  };
  // Bar gauges: voltage items normalize to the visible full scale (vdiv × 8 divs),
  // frequency/period/rise-time use logarithmic scales over the instrument range.
  const ch = scopeView.enabled[0] ? 0 : 1;
  const vdiv = scopeView.vdiv[ch] || 1;
  const vs = vdiv * 4;              // ±full scale from centre
  const ppFs = vdiv * 8;            // top-to-bottom full scale
  const lg = (v, lo, hi) => clamp((Math.log10(Math.max(v, 1e-12)) - lo) / (hi - lo), 0, 1);
  const bars = m ? {
    'm-vpp': m.vpp / ppFs,
    'm-vmax': Math.abs(m.max) / vs,
    'm-vmin': Math.abs(m.min) / vs,
    'm-vavg': Math.abs(m.mean) / vs,
    'm-vrms': m.rms / vs,
    'm-freq': m.frequency ? lg(m.frequency, 0, 6) : 0,
    'm-period': m.period ? lg(1 / m.period, 0, 6) : 0,
    'm-duty': m.duty != null ? m.duty : 0,
    'm-rise': m.riseTime != null ? clamp((Math.log10(m.riseTime) + 7) / 4, 0, 1) : 0,
  } : {};
  for (const [id, val] of Object.entries(map)) {
    $(id).textContent = val;
    setBarOf(id, bars[id] ?? 0);
  }
  if (scopeView.xy) updateXYReadouts();
}

/** Lissajous analysis: fundamental of each axis, Y:X ratio and phase difference. */
function updateXYReadouts() {
  const a = scopeView.data[0], b = scopeView.data[1];
  const sr = scopeView.sampleRate;
  if (!a || !b || !a.length || !b.length) {
    $('xy-freq-x').textContent = '—'; $('xy-freq-y').textContent = '—';
    $('xy-ratio').textContent = '—'; $('xy-phase').textContent = '—';
    for (const id of ['xy-bar-x', 'xy-bar-y', 'xy-bar-ratio', 'xy-bar-phase']) setBarW(id, 0);
    for (const id of ['xy-led-x', 'xy-led-y', 'xy-led-ratio', 'xy-led-phase']) $(id).className = 'led idle';
    return;
  }
  const mx = measureChannel(a, sr), my = measureChannel(b, sr);
  const fx = mx?.frequency || null, fy = my?.frequency || null;

  // X axis (CH1)
  if (fx) {
    $('xy-freq-x').textContent = formatSI(fx, 'Hz', 3);
    setBarW('xy-bar-x', clamp((Math.log10(fx) - 1) / 5, 0, 1));
    $('xy-led-x').className = 'led on';
  } else {
    $('xy-freq-x').textContent = '—'; setBarW('xy-bar-x', 0); $('xy-led-x').className = 'led idle';
  }
  // Y axis (CH2)
  if (fy) {
    $('xy-freq-y').textContent = formatSI(fy, 'Hz', 3);
    setBarW('xy-bar-y', clamp((Math.log10(fy) - 1) / 5, 0, 1));
    $('xy-led-y').className = 'led on';
  } else {
    $('xy-freq-y').textContent = '—'; setBarW('xy-bar-y', 0); $('xy-led-y').className = 'led idle';
  }

  // Frequency ratio Y : X
  if (fx && fy) {
    const ratio = fy / fx;
    const locked = Math.abs(ratio - Math.round(ratio)) / Math.max(1, ratio) < 0.03;
    $('xy-ratio').textContent = `${ratio.toFixed(2)} : 1`;
    setBarW('xy-bar-ratio', clamp(ratio / 4, 0, 1));
    $('xy-led-ratio').className = `led ${locked ? 'on' : 'warn'}`;
  } else {
    $('xy-ratio').textContent = '—'; setBarW('xy-bar-ratio', 0); $('xy-led-ratio').className = 'led idle';
  }

  // Phase difference: only meaningful when both axes share the same fundamental
  const sameFreq = fx && fy && Math.abs(fx - fy) / Math.max(fx, fy) < 0.03;
  if (sameFreq) {
    const f = (fx + fy) / 2, w = (2 * Math.PI * f) / sr;
    const n = Math.min(a.length, b.length);
    let ma = 0, mb = 0;
    for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    let xc = 0, xs = 0, yc = 0, ys = 0;
    for (let i = 0; i < n; i++) {
      const c = Math.cos(w * i), s = Math.sin(w * i);
      const av = a[i] - ma, bv = b[i] - mb;
      xc += av * c; xs += av * s; yc += bv * c; ys += bv * s;
    }
    let dphi = (Math.atan2(ys, yc) - Math.atan2(xs, xc)) * 180 / Math.PI;
    while (dphi > 180) dphi -= 360;
    while (dphi < -180) dphi += 360;
    $('xy-phase').textContent = `${dphi >= 0 ? '+' : ''}${dphi.toFixed(1)}°`;
    const phaseFrac = (dphi + 180) / 360;
    setBarW('xy-bar-phase', phaseFrac);
    $('xy-led-phase').className = `led ${Math.abs(Math.abs(dphi) - 90) < 8 ? 'on' : 'warn'}`;
  } else {
    $('xy-phase').textContent = '非同频';
    setBarW('xy-bar-phase', 0);
    $('xy-led-phase').className = 'led idle';
  }
}

// ---------- Connection management ----------

function updateConnectionUI() {
  const pill = $('connection-pill');
  const dotLabel = $('connection-label');
  const badge = $('device-kind-badge');
  if (state.connected && state.client?.info) {
    const kind = state.transport?.kind === 'usb' ? 'USB' : 'SIM';
    pill.classList.add('connected'); pill.classList.remove('error');
    dotLabel.textContent = kind === 'USB' ? 'USB 已连接' : '虚拟仪器在线';
    $('device-name').textContent = state.transport?.kind === 'usb'
      ? (state.transport?.device?.productName || state.transport?.label || 'Lab2350 USB 设备')
      : 'Lab2350 虚拟仪器';
    badge.textContent = kind;
    badge.classList.add('ok');
    $('device-meta').textContent = `SN ${state.client.info.serial} · FW v${((state.client.info.firmwareVersion >> 8) & 0xff)}.${(state.client.info.firmwareVersion & 0xff).toString().padStart(2, '0')}`;
    $('btn-connect').textContent = '断开连接';
    $('btn-connect').classList.add('btn-secondary');
    $('btn-connect').classList.remove('btn-primary');
    $('btn-simulator').textContent = '重新连接模拟器';
  } else {
    pill.classList.remove('connected');
    dotLabel.textContent = '未连接';
    $('device-name').textContent = '等待连接';
    badge.textContent = '—'; badge.classList.remove('ok');
    $('device-meta').textContent = 'RP2350 WebUSB · ESP32 Web Serial';
    $('btn-connect').textContent = '连接 USB';
    $('btn-connect').classList.remove('btn-secondary');
    $('btn-connect').classList.add('btn-primary');
    $('btn-simulator').textContent = '虚拟仪器';
  }
  const pat = $('logic-pattern');
  if (pat) pat.disabled = state.connected && state.transport?.kind === 'usb';
  renderProtocolOverview();
}

async function connectTransport(transport, { silent = false } = {}) {
  if (state.connected && state.client) {
    try { await state.client.disconnect(); } catch { /* ignore */ }
  }
  stopScopeRun(false);
  stopLogicRun(false);
  stopSpectrumRun(false);
  state.transport = transport;
  const client = new Lab2350Client(transport);
  state.client = client;
  client.on('log', entry => onProtocolLog(entry));
  client.on('parserError', e => onProtocolLog({ dir: 'WARN', t: Date.now(), label: `解析告警 ${e.type}`, hex: '', len: 0 }));
  client.on('disconnected', () => {
    state.connected = false;
    stopScopeRun(false);
    stopLogicRun(false);
    stopSpectrumRun(false);
    updateConnectionUI();
  });
  try {
    await client.connect();
    if (transport.kind === 'simulator') {
      transport.loopback = state.loopback;
      transport.logicPattern = state.logic.testPattern;
    }
    // Spectrum-only front-ends (ESP32 over Web Serial) report zero scope/logic
    // capabilities — skip instrument loops that the device cannot serve.
    const spectrumOnly = !!client.capabilities
      && !client.capabilities.scopeChannels
      && !client.capabilities.logicChannels
      && !client.capabilities.genChannels
      && !client.capabilities.scopeMaxDepth
      && !client.capabilities.logicMaxDepth
      && !client.capabilities.arbMaxPoints;
    state.spectrumOnly = spectrumOnly;
    state.connected = true;
    updateConnectionUI();
    if (!silent) {
      const how = transport instanceof SerialTransport ? 'Web Serial' : transport.kind === 'usb' ? 'WebUSB' : '虚拟仪器';
      toast(`已连接（${how} · ${client.info.serial}）`, 'success');
    }
    renderProtocolOverview();
    if (spectrumOnly) {
      await Promise.allSettled([pushSpectrumConfig()]);
      startSpectrumRun(false);
      return true;
    }
    await Promise.allSettled([pushScopeConfig(), pushGenAll(), captureLogicOnce(), pushSpectrumConfig()]);
    if (transport.kind === 'simulator' || true) startScopeRun(false);
    startSpectrumRun(false);
    return true;
  } catch (err) {
    state.connected = false;
    updateConnectionUI();
    if (!silent) toast(`连接失败：${err.message}`, 'error', 4200);
    return false;
  }
}

async function connectUsb() {
  if (state.connected && state.transport?.kind === 'usb') {
    await state.client.disconnect();
    state.connected = false;
    updateConnectionUI();
    return;
  }
  // ESP32 spectrum front-end first: Web Serial CDC (C3/C6). The picker lets
  // the user pick either the ESP32 or (later) an RP2350 CDC build.
  if (SerialTransport.supported()) {
    try {
      await connectTransport(new SerialTransport());
      return;
    } catch (err) {
      if (err?.name === 'NotFoundError') return; // user cancelled port picker
      toast(`串口连接失败：${err.message}，回退 USB 模式`, 'error', 4200);
    }
  }
  const t = new WebUsbTransport();
  await connectTransport(t);
}

async function connectSimulator() {
  if (state.connected && state.transport?.kind === 'simulator') {
    // already on simulator: keep link, just ensure capture running
    if (state.currentView === 'scope') startScopeRun(false);
    toast('虚拟仪器已在线', 'success');
    return;
  }
  await connectTransport(new SimulatorTransport({ loopback: state.loopback }));
}

// ---------- Scope operations ----------

function buildScopeCfg() {
  const s = state.scope;
  return {
    sampleRate: s.sampleRate, recordLength: s.recordLength,
    channelMask: (s.channelMask & 3) || 1,
    coupling: s.coupling, rangeIdx: s.rangeIdx, probe10x: s.probe10x,
    triggerMode: s.triggerMode, triggerSource: s.triggerSource, triggerSlope: s.triggerSlope,
    triggerLevel: s.triggerLevel, holdoffNs: s.holdoffNs,
    preTriggerSamples: Math.floor(s.recordLength * 0.3), flags: 0,
  };
}

async function pushScopeConfig() {
  if (!state.connected) return;
  const s = state.scope;
  s.channelMask = (scopeView.enabled[0] ? 1 : 0) | (scopeView.enabled[1] ? 2 : 0);
  const res = await state.client.request(CMD.SCOPE_CONFIGURE, scopeConfigureRequest(buildScopeCfg()), { timeout: 2000, retry: 0 });
  // scopeConfigureResponse actualSampleRate is at offset 8 (after u64 hwTimeNs)
  const dv = new DataView(res.payload.buffer, res.payload.byteOffset, res.payload.byteLength);
  if (res.payload.byteLength >= 12) {
    const actual = dv.getUint32(8, true);
    $('scope-sampling').textContent = formatSI(actual || s.sampleRate, 'S/s', 2);
  }
  $('scope-points').textContent = String(s.recordLength);
}

async function captureScopeOnce() {
  const s = state.scope;
  if (!state.connected || s.singleInFlight) return false;
  s.singleInFlight = true;
  const trigEl = $('scope-trig-state');
  try {
    await pushScopeConfig();
    await state.client.request(CMD.SCOPE_ARM, armRequest(500), { timeout: 1500, retry: 0 });
    const mask = s.channelMask || 1;
    const chunks = { 0: [], 1: [] };
    await state.client.request(CMD.SCOPE_GET_BLOCK, scopeGetBlockRequest(0, mask, 1024), {
      timeout: 5000, retry: 0,
      onStreamFrame: f => {
        if (f.cmd !== 0x9000) return;
        const dec = decodeScopeFrame(f, mask, s.rangeIdx, s.probe10x);
        for (const k of Object.keys(dec.channels)) chunks[k].push(dec.channels[k]);
      },
    });
    const out = {};
    for (const ch of [0, 1]) {
      if (!chunks[ch].length) { out[ch] = null; continue; }
      let arr = concatFloat(chunks[ch]);
      if (s.coupling[ch] === 1 && arr.length) {
        let mean = 0;
        for (let i = 0; i < arr.length; i++) mean += arr[i];
        mean /= arr.length;
        const ac = new Float32Array(arr.length);
        for (let i = 0; i < arr.length; i++) ac[i] = arr[i] - mean;
        arr = ac;
      }
      out[ch] = arr;
    }
    scopeView.sampleRate = s.sampleRate;
    scopeView.setData(out, s.sampleRate);
    $('scope-points').textContent = String(out[0]?.length || out[1]?.length || 0);
    $('scope-sampling').textContent = formatSI(s.sampleRate, 'S/s', 2);
    if (!scopeView._userAdjustedTimebase && !s._initialFitDone) {
      const total = (out[0]?.length || out[1]?.length || 0) / s.sampleRate;
      if (total > 0) {
        scopeView.timebase = total / 50; // ~5 cycles of 1 kHz sine on screen
        scopeView.horizOffset = 0.12;
        $('scope-timebase').textContent = formatSI(scopeView.timebase, 's', 2) + '/div';
      }
      const arr = out[0] || out[1];
      if (arr?.length) {
        let min = Infinity, max = -Infinity;
        for (let i = 0; i < arr.length; i += 4) { if (arr[i] < min) min = arr[i]; if (arr[i] > max) max = arr[i]; }
        const target = [0.05, 0.1, 0.2, 0.5, 1, 2, 5].find(v => (max - min) <= v * 8 * 0.8) || 5;
        scopeView.vdiv = [target, scopeView.vdiv[1]];
        $('scope-ch1-vdiv').value = String(RANGE_VDIV.indexOf(target) >= 0 ? RANGE_VDIV.indexOf(target) : 1);
        syncSelectGroup('scope-ch1-vdiv');
        updateScopeLegends();
      }
      s._initialFitDone = true;
    }
    scopeView.render();
    refreshMeasurementStrip();
    updateScopeCursorLabel();
    state.fps.captures++;
    setPill(trigEl, s.triggerMode === 2 ? 'SINGLE' : s.triggerMode === 1 ? 'TRIG' : 'AUTO', 'ok');
    return true;
  } catch (err) {
    setPill(trigEl, 'TRIG ERR', 'err');
    if (err instanceof Lab2350Error && err.code === 0x0007) {
      toast('触发超时：请检查触发电平或切换为自动触发', 'error');
    } else {
      toast(`示波器采集失败：${err.message}`, 'error');
    }
    return false;
  } finally {
    s.singleInFlight = false;
  }
}

function startScopeRun(toastUser = true) {
  if (!state.connected) { toast('请先连接 USB 或虚拟仪器', 'error'); return; }
  if (state.spectrumOnly) { toast('当前设备仅支持频谱分析（ESP32 前端）', 'error'); return; }
  if (state.scope.running) return;
  state.scope.running = true;
  const token = ++state.scopeLoopToken;
  const btn = $('scope-run');
  btn.textContent = '运行中';
  btn.classList.add('running');
  setSegmentedValue($('scope-trig-mode'), state.scope.triggerMode);

  const loop = async () => {
    if (!state.scope.running || token !== state.scopeLoopToken) return;
    if (state.currentView === 'scope') {
      const t0 = performance.now();
      await captureScopeOnce();
      const elapsed = performance.now() - t0;
      state.fps.renders++;
      const wait = Math.max(25, 95 - elapsed); // ~10 Hz acquisition updates
      setTimeout(loop, wait);
    } else {
      setTimeout(loop, 160);
    }
  };
  loop();
  if (toastUser) toast('示波器连续采集已启动');
}

function stopScopeRun(toastUser = true) {
  state.scope.running = false;
  state.scopeLoopToken++;
  const btn = $('scope-run');
  btn.textContent = '连续运行';
  btn.classList.remove('running');
  const trigEl = $('scope-trig-state');
  setPill(trigEl, 'STOP', 'stopped');
  if (state.client?.connected) state.client.sendRaw(CMD.SCOPE_ABORT).catch(() => {});
  if (toastUser) toast('示波器已停止');
}

// ---------- ESP32 Spectrum Analyzer operations ----------

async function pushSpectrumConfig() {
  const sp = state.spectrum;
  if (!state.connected) return;
  await state.client.request(CMD.SPECTRUM_CONFIGURE, spectrumConfigureRequest(sp));
  await state.client.request(CMD.SPECTRUM_SET_MARKER, spectrumSetMarkerRequest(sp.markerHz));
  await state.client.request(CMD.SPECTRUM_SET_WATERFALL, spectrumSetWaterfallRequest(sp.waterfall, sp.waterfallIntervalMs));
}

function updateSpectrumReadouts() {
  const sp = state.spectrum;
  const m = spectrumView.metrics();
  $('spec-center-readout').textContent = formatSI(sp.centerHz, 'Hz', 3);
  $('spec-span-readout').textContent = formatSI(sp.spanHz, 'Hz', 2);
  $('spec-rbw-readout').textContent = formatSI(sp.rbwHz, 'Hz', 2);
  if (!m) return;
  $('sp-peak-freq').textContent = formatSI(m.peakFreqHz, 'Hz', 3);
  $('sp-peak-power').textContent = `${m.peakPowerDbm.toFixed(1)} dBm`;
  $('sp-noisefloor').textContent = `${m.noiseFloorDbm.toFixed(1)} dBm`;
  $('sp-snr').textContent = `${m.snrDb.toFixed(1)} dB`;
  $('sp-obw').textContent = formatSI(m.obwHz, 'Hz', 2);
  $('sp-sweeptime').textContent = `${m.sweepTimeMs} ms`;
  // Bar gauges: power items map −90…0 dBm, peak-frequency shows the marker's
  // position inside the current span, the rest normalize to their natural range.
  const f0 = sp.centerHz - sp.spanHz / 2;
  setBarOf('sp-peak-freq', (m.peakFreqHz - f0) / Math.max(1, sp.spanHz));
  setBarOf('sp-peak-power', (m.peakPowerDbm + 90) / 90);
  setBarOf('sp-noisefloor', (m.noiseFloorDbm + 90) / 90);
  setBarOf('sp-snr', m.snrDb / 40);
  setBarOf('sp-obw', m.obwHz / Math.max(1, sp.spanHz));
  setBarOf('sp-sweeptime', m.sweepTimeMs / 500);
  $('spec-marker-power').value = m.markerDbm == null ? '—' : m.markerDbm.toFixed(1);
  $('spec-cursor-readout').textContent = `M1 ${formatSI(sp.markerHz, 'Hz', 3)} · ${m.markerDbm == null ? '—' : m.markerDbm.toFixed(1) + ' dBm'}`;
  // Gauge strip: headroom below reference, averaging, attenuation
  const refDbm = Number(sp.refLevelDbm ?? -20);
  const margin = m.peakPowerDbm - refDbm;
  setBarW('spec-bar-level', (m.peakPowerDbm - (refDbm - 60)) / 60);
  $('spec-level-margin').textContent = `${margin >= 0 ? '+' : ''}${margin.toFixed(1)} dB`;
  $('spec-led-level').className = `led ${margin > -1 ? 'err' : margin > -8 ? 'warn' : 'on'}`;
  const avgN = Number(sp.avgCount || 1);
  setBarW('spec-bar-avg', avgN / 16);
  $('spec-avg-gauge').textContent = `${avgN}×`;
  $('spec-led-avg').className = `led ${avgN > 1 ? 'on' : 'idle'}`;
  const attnDb = Number(sp.attenuationDb || 0);
  setBarW('spec-bar-attn', attnDb / 30);
  $('spec-attn-gauge').textContent = `${attnDb} dB`;
  $('spec-led-attn').className = `led ${attnDb > 0 ? 'warn' : 'idle'}`;
  renderPeakList();
}

function setSpectrumSweepUI(running) {
  const bar = $('spec-bar-sweep');
  if (bar) bar.classList.toggle('is-live', running);
  const led = $('spec-led-sweep');
  if (led) led.className = `led ${running ? 'on' : 'warn'}`;
  const pct = $('spec-sweep-pct');
  if (pct) pct.textContent = running ? '扫描中' : '100%';
}

function renderPeakList() {
  const peaks = spectrumView.findPeaks();
  const list = $('peak-list');
  list.innerHTML = peaks.length
    ? peaks.map(pk => `<span class="peak-tag">${formatSI(pk.freqHz, 'Hz', 3)} · <b>${pk.powerDbm.toFixed(1)} dBm</b></span>`).join('')
    : '<span class="peak-tag">未检测到显著信号峰</span>';
}

async function captureSpectrumOnce() {
  const sp = state.spectrum;
  if (!state.connected || sp.inFlight) return false;
  sp.inFlight = true;
  const t0 = performance.now();
  try {
    // Config push only when parameters actually changed — keeps the sweep
    // loop at one round-trip per frame instead of four.
    if (sp.cfgDirty) {
      await pushSpectrumConfig();
      sp.cfgDirty = false;
    }
    let frame = null;
    await state.client.request(CMD.SPECTRUM_GET_FRAME, null, {
      timeout: 3000, retry: 0,
      onStreamFrame: f => { if (f.cmd === STREAM_ID.SPECTRUM) frame = decodeSpectrumFrame(f); },
    });
    if (frame) {
      // Sweep time = gap between consecutive device measurements when the
      // timestamps allow it; fall back to the request round-trip otherwise.
      const ts = Number(frame.hwTimeNs) / 1e6;
      if (Number.isFinite(ts) && sp.lastFrameTs && ts > sp.lastFrameTs) {
        spectrumView.sweepTimeMs = Math.min(5000, Math.round(ts - sp.lastFrameTs));
      } else {
        spectrumView.sweepTimeMs = Math.round(performance.now() - t0);
      }
      sp.lastFrameTs = ts;
      spectrumView.setData(frame);
      updateSpectrumReadouts();
      state.fps.captures++;
      state.fps.renders++;
    }
    return !!frame;
  } catch (err) {
    toast(`频谱扫描失败：${err.message}`, 'error');
    return false;
  } finally {
    sp.inFlight = false;
  }
}

function startSpectrumRun(toastUser = true) {
  if (!state.connected) { toast('请先连接 USB 或虚拟仪器', 'error'); return; }
  if (state.spectrum.running) return;
  state.spectrum.running = true;
  const token = ++state.spectrum.loopToken;
  const btn = $('spec-run');
  btn.textContent = '扫描中';
  btn.classList.add('running');
  setPill($('spec-state'), '扫描中', 'ok');
  setSpectrumSweepUI(true);
  const loop = async () => {
    if (!state.spectrum.running || token !== state.spectrum.loopToken) return;
    if (state.currentView === 'spectrum') {
      const t0 = performance.now();
      await captureSpectrumOnce();
      setTimeout(loop, Math.max(25, 90 - (performance.now() - t0)));
    } else {
      setTimeout(loop, 200);
    }
  };
  loop();
  if (toastUser) toast('频谱连续扫描已启动');
}

function stopSpectrumRun(toastUser = true) {
  state.spectrum.running = false;
  state.spectrum.loopToken++;
  const btn = $('spec-run');
  btn.textContent = '连续扫描';
  btn.classList.remove('running');
  setPill($('spec-state'), '已停止', 'stopped');
  setSpectrumSweepUI(false);
  if (state.client?.connected) state.client.sendRaw(CMD.SPECTRUM_STOP).catch(() => {});
  if (toastUser) toast('频谱扫描已停止');
}

function exportSpectrumCsv() {
  const bins = spectrumView.bins;
  if (!bins.length) { toast('暂无频谱数据', 'error'); return; }
  const f0 = spectrumView.centerHz - spectrumView.spanHz / 2;
  const df = spectrumView.spanHz / (bins.length - 1);
  const lines = ['frequency_hz,power_dbm,peak_hold_dbm'];
  for (let i = 0; i < bins.length; i++) {
    lines.push(`${(f0 + i * df).toFixed(0)},${bins[i].toFixed(2)},${(spectrumView.peakHold[i] ?? '').toFixed(2)}`);
  }
  downloadBlob(lines.join('\n'), `lab2350-spectrum-${Date.now()}.csv`, 'text/csv;charset=utf-8');
  toast('频谱 CSV 已导出', 'success');
}

function exportSpectrumPng() {
  const a = document.createElement('canvas');
  a.width = spectrumView.canvas.width;
  a.height = spectrumView.canvas.height + spectrumView.waterfallCanvas.height;
  const ctx = a.getContext('2d');
  ctx.drawImage(spectrumView.canvas, 0, 0);
  ctx.drawImage(spectrumView.waterfallCanvas, 0, spectrumView.canvas.height);
  a.toBlob(b => {
    if (b) downloadBlob(b, `lab2350-spectrum-${Date.now()}.png`, 'image/png');
    toast('频谱 PNG 已导出', 'success');
  }, 'image/png');
}

// ---------- Logic operations & decoding ----------

function runLogicDecoder() {
  const L = state.logic;
  const v = L.values;
  if (!v.length) { L.packets = []; updateLogicGauges(); return []; }
  let pkts = [];
  switch (L.decoder) {
    case 'uart': pkts = decodeUART(v, L.sampleRate, { channel: L.uart.channel, baud: L.uart.baud }); break;
    case 'i2c': pkts = decodeI2C(v, L.sampleRate, { sda: L.i2c.sda, scl: L.i2c.scl }); break;
    case 'spi': pkts = decodeSPI(v, L.sampleRate, { ...L.spi, bitsPerWord: 8 }); break;
    case 'can': pkts = decodeCAN(v, L.sampleRate, L.can); break;
    case 'lin': pkts = decodeLIN(v, L.sampleRate, L.lin); break;
    case 'onewire': pkts = decodeOneWire(v, L.sampleRate, L.onewire); break;
    case 'i2s': pkts = decodeI2S(v, L.sampleRate, L.i2s); break;
    case 'ps2': pkts = decodePS2(v, L.sampleRate, L.ps2); break;
    case 'pwm': pkts = decodePWM(v, L.sampleRate, L.pwm); break;
    case 'manchester': pkts = decodeManchester(v, L.sampleRate, L.manchester); break;
    default: break;
  }
  L.packets = pkts;
  logicView.setPackets(pkts);
  $('logic-packet-count').textContent = `${pkts.length} 个解码包`;
  renderPacketTable(pkts);
  updateLogicGauges();
  return pkts;
}

/** Refresh logic analyzer activity LEDs, micro meters and the gauge strip. */
function updateLogicGauges() {
  const L = state.logic, v = L.values, n = v.length;
  let active = 0;
  for (let ch = 0; ch < 8; ch++) {
    let edges = 0;
    if (n > 1) {
      const bit = 1 << ch;
      let prev = (v[0] & bit) !== 0;
      for (let i = 1; i < n; i++) {
        const cur = (v[i] & bit) !== 0;
        if (cur !== prev) { edges++; prev = cur; }
      }
    }
    const on = edges > 0;
    if (on) active++;
    const led = $(`logic-led-d${ch}`);
    if (led) led.className = `led ch-led ${on ? 'on' : 'idle'}`;
    const act = $(`logic-act-d${ch}`);
    if (act) act.style.setProperty('--w', `${(clamp(Math.sqrt(edges / Math.max(1, n)) * 6, 0, 1) * 100).toFixed(1)}%`);
    const row = led?.closest('.channel-name-row');
    if (row) row.title = `D${ch} · ${on ? `${edges} 次翻转` : '无跳变'}`;
  }
  setBarW('logic-bar-active', active / 8);
  $('logic-active-channels').textContent = `${active} / 8`;
  $('logic-led-active').className = `led ${active ? 'on' : 'idle'}`;

  const fill = Math.min(1, n / Math.max(1, L.recordLength));
  setBarW('logic-bar-buffer', fill);
  $('logic-buffer-pct').textContent = `${Math.round(fill * 100)}%`;
  $('logic-led-buffer').className = `led ${fill > 0.98 ? 'on' : fill > 0 ? 'warn' : 'idle'}`;

  let runs = 0;
  for (let i = 0; i < n; i++) if (i === 0 || v[i] !== v[i - 1]) runs++;
  const encoded = L.encoding === 1 ? runs * 3 : n;
  const saved = n ? Math.max(0, 1 - encoded / n) : 0;
  setBarW('logic-bar-compress', L.encoding === 1 ? saved : 0);
  $('logic-compress-ratio').textContent = L.encoding === 1 ? `节省 ${Math.round(saved * 100)}%` : 'RAW';
  $('logic-led-compress').className = `led ${L.encoding === 1 ? (saved > 0.3 ? 'on' : 'warn') : 'idle'}`;

  const pk = L.packets.length;
  setBarW('logic-bar-packets', Math.min(1, pk / 32));
  $('logic-packet-gauge').textContent = String(pk);
  $('logic-led-packets').className = `led ${pk ? 'on' : 'idle'}`;
}

function packetTypeColor(p) {
  const t = p.type || '';
  if (t.includes('START')) return '#30d158';
  if (t.includes('STOP') || t === 'SPI CS') return '#ff9f0a';
  if (t.includes('ADDR') || t.startsWith('1W')) return '#bf5af2';
  if (t.startsWith('SPI') || t.startsWith('PS2')) return '#ff6482';
  if (t.startsWith('CAN')) return '#ff9f0a';
  if (t.startsWith('LIN')) return '#30d158';
  if (t.startsWith('I2S') || t.startsWith('MANCHESTER')) return '#40c8e0';
  if (t.startsWith('PWM')) return '#ffd60a';
  return '#4da6ff';
}

function renderPacketTable(pkts) {
  const tbody = $('decoder-tbody');
  tbody.textContent = '';
  if (!pkts.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty">${state.logic.decoder === 'off' ? '协议解码已关闭' : '当前窗口未检出数据包（可调整采样深度或协议参数）'}</td></tr>`;
    return;
  }
  const frag = document.createDocumentFragment();
  const limit = Math.min(pkts.length, 600);
  for (let i = 0; i < limit; i++) {
    const p = pkts[i];
    const tr = document.createElement('tr');
    tr.dataset.idx = String(i);
    const color = packetTypeColor(p);
    const timeStr = formatSI(p.start / state.logic.sampleRate, 's', 3);
    const ackHtml = p.ack != null ? `<span class="pkt-badge" style="background:${p.ack ? 'rgba(48,209,88,.15)' : 'rgba(255,69,58,.16)'};color:${p.ack ? '#4ade80' : '#ff6b63'};margin-left:6px">${p.detail}</span>` : '';
    tr.innerHTML = `<td class="mono" style="color:var(--label-tertiary)">${i + 1}</td>` +
      `<td class="mono">${timeStr}</td>` +
      `<td><span class="pkt-badge" style="background:${color}22;color:${color}">${escapeHtml(p.type)}</span>${ackHtml}</td>` +
      `<td style="color:#e8f0ff">${escapeHtml(p.text || p.hex || '')}</td>` +
      `<td style="color:var(--label-secondary)">${escapeHtml(p.detail && p.ack == null ? p.detail : (p.hex || ''))}</td>`;
    tr.addEventListener('click', () => {
      logicView.selectPacket(i, true);
      selectPacketInTable(i, false);
    });
    frag.appendChild(tr);
  }
  tbody.appendChild(frag);
  if (pkts.length > limit) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td colspan="5" class="empty">仅显示前 ${limit} 条，共 ${pkts.length} 条（已导出完整数据见 CSV/VCD）</td>`;
    tbody.appendChild(tr);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function selectPacketInTable(index, scrollTable = true) {
  const tbody = $('decoder-tbody');
  for (const tr of tbody.querySelectorAll('tr.selected')) tr.classList.remove('selected');
  const row = tbody.querySelector(`tr[data-idx="${index}"]`);
  if (row) {
    row.classList.add('selected');
    if (scrollTable) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  const p = state.logic.packets[index];
  if (p) $('logic-cursor-readout').textContent = `${p.type} ${p.text || ''} @ ${formatSI(p.start / state.logic.sampleRate, 's', 3)}`;
}

const CHANNEL_OPTIONS = Array.from({ length: 8 }, (_, i) => [i, `D${i}`]);
const DECODER_FIELDS = {
  uart: [['波特率', 'baud', [[9600, '9600'], [19200, '19200'], [38400, '38400'], [57600, '57600'], [115200, '115200'], [230400, '230400'], [460800, '460800'], [921600, '921600']]], ['RX', 'channel', CHANNEL_OPTIONS]],
  i2c: [['SDA', 'sda', CHANNEL_OPTIONS], ['SCL', 'scl', CHANNEL_OPTIONS]],
  spi: [['SCLK', 'sclk', CHANNEL_OPTIONS], ['MOSI', 'mosi', CHANNEL_OPTIONS], ['CS', 'cs', CHANNEL_OPTIONS]],
  can: [['RX', 'channel', CHANNEL_OPTIONS], ['位速率', 'bitRate', [[125000, '125 kbit/s'], [250000, '250 kbit/s'], [500000, '500 kbit/s'], [1000000, '1 Mbit/s']]]],
  lin: [['RX', 'channel', CHANNEL_OPTIONS], ['波特率', 'baud', [[9600, '9600'], [19200, '19200'], [38400, '38400'], [57600, '57600'], [115200, '115200']]]],
  onewire: [['DQ', 'channel', CHANNEL_OPTIONS]],
  i2s: [['SCLK', 'sclk', CHANNEL_OPTIONS], ['WS', 'ws', CHANNEL_OPTIONS], ['SD', 'sd', CHANNEL_OPTIONS]],
  ps2: [['CLK', 'clk', CHANNEL_OPTIONS], ['DATA', 'data', CHANNEL_OPTIONS]],
  pwm: [['PWM', 'channel', CHANNEL_OPTIONS]],
  manchester: [['DATA', 'channel', CHANNEL_OPTIONS], ['位速率', 'bitRate', [[10000, '10 kbit/s'], [50000, '50 kbit/s'], [100000, '100 kbit/s'], [250000, '250 kbit/s']]]],
};

function applyDecoderChannelNames(decoder) {
  const L = state.logic;
  const names = [...DEFAULT_LOGIC_NAMES];
  const def = EXTENDED_DECODERS[decoder];
  if (def) {
    const cfg = L[decoder] || {};
    const keys = def.channelKeys || [];
    def.channels.forEach((label, i) => {
      const ch = cfg[keys[i]];
      if (Number.isInteger(ch) && ch >= 0 && ch < 8) names[ch] = label;
    });
  }
  L.channelNames = names;
  logicView.setChannelNames(names);
  const nameHost = $('logic-channel-names');
  if (nameHost) {
    Array.from(nameHost.querySelectorAll('input')).forEach((inp, i) => { inp.value = names[i]; });
  }
}

function renderDecoderConfig() {
  const host = $('decoder-config');
  host.textContent = '';
  const L = state.logic;
  const fields = DECODER_FIELDS[L.decoder];
  if (!fields) return;
  for (const [label, key, options] of fields) {
    const wrap = document.createElement('label');
    wrap.className = 'field-row';
    wrap.innerHTML = `<span style="font-size:11px;color:var(--label-secondary)">${label}</span>`;
    const sel = document.createElement('select');
    sel.className = 'select';
    for (const [v, t] of options) {
      const o = document.createElement('option');
      o.value = String(v); o.textContent = t;
      if (String(v) === String(L[L.decoder][key])) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => {
      L[L.decoder][key] = Number(sel.value);
      if (key !== 'baud' && key !== 'bitRate') applyDecoderChannelNames(L.decoder);
      runLogicDecoder();
    });
    wrap.appendChild(sel);
    host.appendChild(wrap);
  }
}

function selectLogicDecoder(decoder, { capture = false } = {}) {
  const L = state.logic;
  L.decoder = decoder;
  setSegmentedValue($('decoder-type'), decoder);
  applyDecoderChannelNames(decoder);
  renderDecoderConfig();
  runLogicDecoder();
  if (capture && state.connected && state.transport?.kind === 'simulator') captureLogicOnce();
}

async function selectLogicPattern(pattern, { quiet = false } = {}) {
  const L = state.logic;
  const meta = SELF_TEST_PATTERNS[pattern];
  if (!state.connected || state.transport?.kind !== 'simulator') {
    if (!quiet) toast('自检图案仅虚拟仪器可用，连接 USB 时请采集真实总线信号', 'error', 3600);
    $('logic-pattern').value = L.testPattern;
    return false;
  }
  L.testPattern = pattern;
  state.transport.logicPattern = pattern;
  $('logic-pattern').value = pattern;
  if (meta) {
    const cfg = decodeDefaultConfig(pattern);
    Object.assign(L[meta.decoder], cfg);
    if (cfg.baud) L.lin.baud = cfg.baud;
    const rate = Number($('logic-rate').value);
    if (rate < meta.minSampleRate) {
      L.sampleRate = meta.minSampleRate;
      $('logic-rate').value = String(meta.minSampleRate);
      syncSelectGroup('logic-rate');
    }
    selectLogicDecoder(meta.decoder);
  } else {
    selectLogicDecoder('uart');
  }
  await captureLogicOnce();
  if (!quiet) toast(`已切换逻辑自检图案：${meta ? meta.label : '综合总线'}`, 'success', 1800);
  return true;
}

async function captureLogicOnce() {
  const L = state.logic;
  if (!state.connected || L.inFlight) return false;
  L.inFlight = true;
  try {
    const pat = parseInt(String($('logic-trig-pattern').value).replace(/^0x/i, ''), 16) & 0xff;
    const msk = parseInt(String($('logic-trig-mask').value).replace(/^0x/i, ''), 16) & 0xff;
    L.pattern = Number.isFinite(pat) ? pat : 0;
    L.mask = Number.isFinite(msk) ? msk : 0;
    L.encoding = Number($('logic-enc').value) ? 1 : 0;
    L.triggerMode = Number($('logic-trig-mode').value);
    await state.client.request(CMD.LOGIC_CONFIGURE, logicConfigureRequest({
      sampleRate: L.sampleRate, recordLength: L.recordLength, channelMask: 0xff,
      encoding: L.encoding, triggerMode: L.triggerMode, pattern: L.pattern, mask: L.mask,
      preTriggerSamples: Math.floor(L.recordLength * (clamp(Number($('logic-pretrigger')?.value || 10), 0, 90) / 100)),
    }), { timeout: 3000, retry: 0 });
    await state.client.request(CMD.LOGIC_ARM, armRequest(500), { timeout: 2000, retry: 0 });
    const chunks = [];
    await state.client.request(CMD.LOGIC_GET_BLOCK, logicGetBlockRequest(0, L.encoding), {
      timeout: 6000, retry: 0,
      onStreamFrame: f => {
        if (f.cmd !== 0x9001) return;
        const dec = decodeLogicFrame(f, L.encoding);
        if (dec.values.length) chunks.push(dec.values);
      },
    });
    L.values = concatBytes(chunks);
    logicView.setData(L.values, L.sampleRate);
    $('logic-sampling').textContent = formatSI(L.sampleRate, 'S/s', 2);
    $('logic-depth').textContent = String(L.values.length);
    $('logic-encoding').textContent = L.encoding === 1 ? 'RLE16' : 'RAW';
    runLogicDecoder();
    state.fps.renders++;
    setPill($('logic-state'), L.running ? '采集中' : '已就绪', 'ok');
    return true;
  } catch (err) {
    setPill($('logic-state'), '采集错误', 'err');
    toast(`逻辑采集失败：${err.message}`, 'error');
    return false;
  } finally {
    L.inFlight = false;
  }
}

function startLogicRun() {
  if (!state.connected) { toast('请先连接 USB 或虚拟仪器', 'error'); return; }
  if (state.spectrumOnly) { toast('当前设备仅支持频谱分析（ESP32 前端）', 'error'); return; }
  if (state.logic.running) return;
  state.logic.running = true;
  const token = ++state.logicLoopToken;
  $('logic-run').textContent = '运行中';
  $('logic-run').classList.add('running');
  setPill($('logic-state'), '采集中', 'ok');
  const loop = async () => {
    if (!state.logic.running || token !== state.logicLoopToken) return;
    await captureLogicOnce();
    setTimeout(loop, 220);
  };
  loop();
}

function stopLogicRun() {
  state.logic.running = false;
  state.logicLoopToken++;
  $('logic-run').textContent = '连续采集';
  $('logic-run').classList.remove('running');
  setPill($('logic-state'), '已停止', 'stopped');
}

// ---------- Generator operations ----------

let genTimer = null;
function scheduleGenPush(ch, includeMod = false) {
  clearTimeout(genTimer);
  genTimer = setTimeout(() => pushGenChannel(ch, includeMod).catch(e => toast(e.message, 'error')), 70);
}

async function pushGenChannel(ch, includeMod = false) {
  if (!state.connected) return;
  const c = state.gen.channels[ch];
  const m = state.gen.mods[ch];
  await state.client.request(CMD.GEN_CONFIGURE, genConfigureRequest({
    channel: ch, waveform: c.waveform, flags: 0,
    frequencyHz: c.frequencyHz, amplitudeVpp: c.amplitudeVpp, offsetV: c.offsetV,
    phaseDeg: c.phaseDeg, duty: c.duty, arbLength: c.arbLength || 0,
  }), { timeout: 2000 });
  if (includeMod) await pushModulation(ch);
  const mask = (state.gen.channels[0].enabled ? 1 : 0) | (state.gen.channels[1].enabled ? 2 : 0);
  await state.client.request(CMD.GEN_DISABLE, new PayloadWriter(1).u8(3).view, { timeout: 2000 });
  if (mask !== 0) {
    await state.client.request(CMD.GEN_ENABLE, genEnableRequest(mask).subarray(0, 1), { timeout: 2000 });
  }
  updateGenLegends();
}

async function pushModulation(ch) {
  if (!state.connected) return;
  const c = state.gen.channels[ch];
  const m = state.gen.mods[ch];
  const depth = m.modType === 2 && m.modDepthOrDev < 5 ? 500 : m.modDepthOrDev;
  await state.client.request(CMD.GEN_SET_MODULATION, genSetModulationRequest({
    channel: ch, modType: m.modType,
    modFreqHz: m.modFreqHz, modDepthOrDev: m.modType === 0 ? 0 : depth,
    sweepStartHz: c.frequencyHz, sweepStopHz: m.sweepStopHz,
    burstCycles: m.burstCycles || 8,
  }), { timeout: 2000 });
}

async function pushGenAll() {
  if (!state.connected) return;
  for (let ch = 0; ch < 2; ch++) {
    await state.client.request(CMD.GEN_CONFIGURE, genConfigureRequest({
      channel: ch, waveform: state.gen.channels[ch].waveform,
      frequencyHz: state.gen.channels[ch].frequencyHz, amplitudeVpp: state.gen.channels[ch].amplitudeVpp,
      offsetV: state.gen.channels[ch].offsetV, phaseDeg: state.gen.channels[ch].phaseDeg,
      duty: state.gen.channels[ch].duty, arbLength: state.gen.channels[ch].arbLength || 0,
    }), { timeout: 2000 }).catch(() => {});
  }
  await state.client.request(CMD.GEN_DISABLE, new PayloadWriter(1).u8(3).view).catch(() => {});
  const mask = (state.gen.channels[0].enabled ? 1 : 0) | (state.gen.channels[1].enabled ? 2 : 0);
  await state.client.request(CMD.GEN_ENABLE, new PayloadWriter(1).u8(mask).view).catch(() => {});
  updateGenLegends();
}

function updateGenLegends() {
  const g0 = state.gen.channels[0], g1 = state.gen.channels[1];
  $('gen-legend-ch1').textContent = `${formatSI(g0.frequencyHz, 'Hz', 2)} · ${g0.amplitudeVpp.toFixed(2)} Vpp${g0.waveform === WAVEFORM.ARB ? ' · ARB' : ''}`;
  $('gen-legend-ch2').textContent = `${formatSI(g1.frequencyHz, 'Hz', 2)} · ${g1.amplitudeVpp.toFixed(2)} Vpp${g1.waveform === WAVEFORM.ARB ? ' · ARB' : ''}`;
  const on = [];
  if (g0.enabled) on.push('CH1');
  if (g1.enabled) on.push('CH2');
  $('gen-active-state').textContent = on.length ? `${on.join(' + ')} 开启` : '全部关闭';
  // Output level meters + LED per channel
  for (const [i, c] of [g0, g1].entries()) {
    const n = i + 1;
    const bar = $(`vu-bar-ch${n}`);
    if (bar) bar.style.setProperty('--w', `${(clamp(c.amplitudeVpp / 10, 0, 1) * 100).toFixed(1)}%`);
    const val = $(`vu-val-ch${n}`);
    if (val) val.textContent = `${c.amplitudeVpp.toFixed(2)} Vpp`;
    const led = $(`vu-led-ch${n}`);
    if (led) led.className = `led ${c.enabled ? 'on' : 'idle'}`;
    bar?.closest('.gauge-cell')?.classList.toggle('is-dim', !c.enabled);
    $(`gen-legend-ch${n}`)?.closest('.legend-chip')?.classList.toggle('off', !c.enabled);
  }
  updateGenGauges();
  genView.channels = state.gen.channels.map(c => ({ ...c }));
  genView.mods = state.gen.mods.map(m => ({ ...m }));
  genView.spanSec = state.gen.spanSec;
  genView.render();
}

/** Generator gauge strip: duty cycle + modulation depth/level beside the VU meters. */
function updateGenGauges() {
  const ch = state.gen.selected;
  const c = state.gen.channels[ch], m = state.gen.mods[ch];
  const dutyOn = c.waveform === WAVEFORM.SQUARE;
  const dutyPct = clamp(c.duty * 100, 0, 100);
  setBarW('gen-bar-duty', dutyPct / 100);
  $('gen-duty-gauge').textContent = `${Math.round(dutyPct)}%`;
  $('gen-led-duty').className = `led ${dutyOn ? 'on' : 'idle'}`;
  $('gen-duty-gauge').closest('.gauge-cell').classList.toggle('is-dim', !dutyOn);

  let modFrac = 0, modText = '关闭';
  let modLed = 'idle';
  switch (m.modType) {
    case 1: modFrac = m.modDepthOrDev; modText = `${Math.round(clamp(modFrac, 0, 1) * 100)}%`; break;
    case 2: modFrac = Math.abs(m.modDepthOrDev) / 5000; modText = `±${formatSI(Math.abs(m.modDepthOrDev), 'Hz', 2)}`; break;
    case 3: modFrac = Math.abs(m.modDepthOrDev) / Math.PI; modText = `${Number(m.modDepthOrDev).toFixed(2)} rad`; break;
    case 4: modFrac = Math.max(0, m.sweepStopHz - c.frequencyHz) / Math.max(1, m.sweepStopHz); modText = `至 ${formatSI(m.sweepStopHz, 'Hz', 2)}`; break;
    case 5: modFrac = (m.burstCycles || 8) / 32; modText = `${m.burstCycles || 8} 次`; break;
    default: break;
  }
  if (m.modType !== 0) modLed = 'warn';
  setBarW('gen-bar-mod', modFrac);
  $('gen-mod-gauge').textContent = modText;
  $('gen-led-mod').className = `led ${modLed}`;
  $('gen-mod-gauge').closest('.gauge-cell').classList.toggle('is-dim', m.modType === 0);
}

function loadGenChannelToInspector(ch) {
  state.gen.selected = ch;
  setSegmentedValue($('gen-channel'), ch);
  const c = state.gen.channels[ch], m = state.gen.mods[ch];
  $('gen-output-en').checked = c.enabled;
  $$('#gen-waveform-grid .wave-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.value) === c.waveform));
  $('gen-freq').value = String(c.frequencyHz);
  $('gen-amp').value = String(c.amplitudeVpp);
  $('gen-offset').value = String(c.offsetV);
  $('gen-phase').value = String(c.phaseDeg);
  $('gen-duty').value = String(Math.round(c.duty * 100));
  $('gen-mod-type').value = String(m.modType);
  updateGenSliderLabels();
  refreshModVisibility();
  refreshAllRangeFills();
}

function updateGenSliderLabels() {
  $('gen-amp-val').textContent = `${Number($('gen-amp').value).toFixed(2)} V`;
  $('gen-offset-val').textContent = `${Number($('gen-offset').value).toFixed(2)} V`;
  $('gen-phase-val').textContent = `${Math.round(Number($('gen-phase').value))}°`;
  $('gen-duty-val').textContent = `${Math.round(Number($('gen-duty').value))}%`;
  const w = state.gen.channels[state.gen.selected].waveform;
  $('gen-duty-row').style.opacity = (w === WAVEFORM.SQUARE) ? '1' : '0.45';
}

function refreshModVisibility() {
  const type = Number($('gen-mod-type').value);
  const label = $('gen-mod-depth-label');
  const unit = $('gen-mod-depth-unit');
  const depthInput = $('gen-mod-depth');
  $('gen-sweep-row').hidden = type !== 4;
  const disabled = type === 0;
  $('gen-mod-params').style.opacity = disabled ? '0.4' : '1';
  depthInput.disabled = disabled;
  $('gen-mod-freq').disabled = disabled;
  $('gen-mod-freq').closest('.knob')?.classList.toggle('is-disabled', disabled);
  if (type === 1) { label.textContent = '调制深度'; unit.textContent = '0–1'; }
  else if (type === 2) { label.textContent = '频率偏移'; unit.textContent = 'Hz'; if (Number(depthInput.value) < 5) depthInput.value = '500'; }
  else if (type === 3) { label.textContent = '相位偏移'; unit.textContent = 'rad'; if (Number(depthInput.value) > 5) depthInput.value = '1'; }
  else if (type === 5) { label.textContent = '突发周期'; unit.textContent = '次'; }
  else { label.textContent = '调制深度'; unit.textContent = '0–1'; }
  state.gen.mods[state.gen.selected].modDepthOrDev = Number(depthInput.value);
  updateGenGauges();
}

async function uploadArbToChannel(ch = 0) {
  if (!state.connected) { toast('请先连接设备', 'error'); return false; }
  const codes = genView.quantizeArb();
  const total = codes.length;
  for (let offset = 0; offset < total; offset += 128) {
    const part = codes.subarray(offset, Math.min(total, offset + 128));
    await state.client.request(CMD.GEN_SET_ARB, genSetArbRequest(ch, total, offset, part), { timeout: 3000 });
  }
  state.gen.channels[ch].arb = codes;
  state.gen.channels[ch].waveform = WAVEFORM.ARB;
  state.gen.channels[ch].arbLength = total;
  state.gen.channels[ch].enabled = true;
  genView.arbLength = total;
  await pushGenChannel(ch, false);
  await state.client.request(CMD.GEN_ENABLE, new PayloadWriter(1).u8(
    (state.gen.channels[0].enabled ? 1 : 0) | (state.gen.channels[1].enabled ? 2 : 0)
  ).view);
  $('gen-arb-state').textContent = `CH1 ${total} pts 已加载`;
  loadGenChannelToInspector(ch);
  updateGenLegends();
  toast(`任意波形（${total} 点）已上传至 CH${ch + 1}`, 'success');
  return true;
}

function readPresets() {
  try { return JSON.parse(localStorage.getItem(PRESETS_KEY) || '[]'); } catch { return []; }
}

function writePresets(list) {
  localStorage.setItem(PRESETS_KEY, JSON.stringify(list.slice(-30)));
}

function applyPresetData(data) {
  if (!data?.channels) return;
  for (let i = 0; i < 2; i++) {
    Object.assign(state.gen.channels[i], data.channels[i] || {});
    Object.assign(state.gen.mods[i], data.mods?.[i] || {});
  }
  loadGenChannelToInspector(state.gen.selected);
  pushGenAll();
  for (let ch = 0; ch < 2; ch++) pushModulation(ch).catch(() => {});
  updateGenLegends();
}

const BUILTIN_PRESETS = [
  {
    name: '双音叠加 · 1 kHz + 2.5 kHz',
    channels: [
      { waveform: WAVEFORM.SINE, frequencyHz: 1000, amplitudeVpp: 3.0, offsetV: 0, phaseDeg: 0, duty: 0.5, enabled: true },
      { waveform: WAVEFORM.SINE, frequencyHz: 2500, amplitudeVpp: 2.0, offsetV: 0, phaseDeg: 90, duty: 0.5, enabled: true },
    ],
    mods: [{ modType: 0 }, { modType: 0 }],
  },
  {
    name: '方波时钟 + 脉冲序列',
    channels: [
      { waveform: WAVEFORM.SQUARE, frequencyHz: 10000, amplitudeVpp: 3.3, offsetV: 1.65, phaseDeg: 0, duty: 0.5, enabled: true },
      { waveform: WAVEFORM.PULSE, frequencyHz: 10000, amplitudeVpp: 3.3, offsetV: 1.65, phaseDeg: 0, duty: 0.1, enabled: true },
    ],
    mods: [{ modType: 0 }, { modType: 0 }],
  },
  {
    name: 'AM 调幅 · 1 kHz 载波 100 Hz',
    channels: [{ waveform: WAVEFORM.SINE, frequencyHz: 1000, amplitudeVpp: 4, offsetV: 0, phaseDeg: 0, duty: 0.5, enabled: true }, { channel: 1, enabled: false, waveform: 0, frequencyHz: 1000, amplitudeVpp: 2, offsetV: 0, phaseDeg: 0, duty: 0.5 }],
    mods: [{ modType: 1, modFreqHz: 100, modDepthOrDev: 0.85 }, { modType: 0 }],
  },
  {
    name: 'FM 调频 + 扫频啁啾',
    channels: [
      { waveform: WAVEFORM.SINE, frequencyHz: 2000, amplitudeVpp: 3, offsetV: 0, phaseDeg: 0, duty: 0.5, enabled: true },
      { waveform: WAVEFORM.SINE, frequencyHz: 1000, amplitudeVpp: 2, offsetV: 0, phaseDeg: 0, duty: 0.5, enabled: true },
    ],
    mods: [{ modType: 2, modFreqHz: 120, modDepthOrDev: 600 }, { modType: 4, modFreqHz: 40, sweepStopHz: 8000 }],
  },
];

// ---------- Protocol center ----------

let logFlushTimer = null;
let pendingLogEntries = [];

function onProtocolLog(entry) {
  if (entry === null) {
    renderProtoConsole();
    return;
  }
  pendingLogEntries.push(entry);
  if (!logFlushTimer) {
    logFlushTimer = setTimeout(() => {
      logFlushTimer = null;
      if (state.currentView === 'protocol') renderProtoConsoleAppend(pendingLogEntries.splice(0));
      else pendingLogEntries = [];
      $('proto-log-count').textContent = `${state.client?.log.length || 0} 条日志`;
    }, 90);
  }
}

function logMatchesFilter(e) {
  const f = state.protoFilter;
  if (f === 'all') return true;
  if (f === 'WARN') return e.dir === 'WARN' || e.dir === 'LINK';
  return e.dir === f;
}

function makeLogRow(e) {
  const row = document.createElement('div');
  row.className = 'log-row';
  const time = new Date(e.t).toISOString().slice(11, 23);
  const dirLabel = e.dir === 'STREAM' ? 'DATA' : e.dir;
  row.innerHTML = `<span class="log-time">${time}</span>` +
    `<span class="log-dir ${e.dir}">${dirLabel}</span>` +
    `<span class="log-label" title="${escapeHtml(e.label)}">${escapeHtml(e.label)}${e.rttUs != null ? ` <span style="color:rgba(140,170,220,.5);font-size:10px">${e.rttUs}µs</span>` : ''}</span>` +
    `<span class="log-hex" title="${escapeHtml(e.hex || '')}">${escapeHtml(e.hex || '')}</span>`;
  return row;
}

function renderProtoConsole() {
  const box = $('proto-console');
  box.textContent = '';
  if (!state.client) return;
  const list = state.client.log.filter(logMatchesFilter).slice(-260);
  const frag = document.createDocumentFragment();
  for (const e of list) frag.appendChild(makeLogRow(e));
  box.appendChild(frag);
  box.scrollTop = box.scrollHeight;
  $('proto-log-count').textContent = `${state.client.log.length} 条日志`;
}

function renderProtoConsoleAppend(entries) {
  const box = $('proto-console');
  const list = entries.filter(logMatchesFilter);
  if (!list.length) return;
  const frag = document.createDocumentFragment();
  for (const e of list) frag.appendChild(makeLogRow(e));
  box.appendChild(frag);
  while (box.children.length > 300) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}

function renderProtocolOverview() {
  const host = $('protocol-overview');
  if (!host) return;
  const info = state.client?.info;
  const caps = state.client?.capabilities;
  const st = state.statusInfo;
  const stats = state.client?.stats;
  const tiles = [
    { label: 'DEVICE SERIAL', value: info ? info.serial : '未连接', sub: info ? `硬件版本 Rev ${info.hardwareRev} · ${state.transport?.kind === 'usb' ? 'WebUSB 直连' : '虚拟仪器'}` : 'VID 0x2E8A / PID 0x2350' },
    { label: 'FIRMWARE / PROTOCOL', value: info ? `FW v${(info.firmwareVersion >> 8)}.${(info.firmwareVersion & 0xff).toString().padStart(2, '0')} · P1.1` : 'Protocol v1.1', sub: '帧头 16 B + CRC32-IEEE · 小端序' },
    { label: 'ANALOG FRONTEND', value: info ? `${info.adcBits}-bit ADC / ${info.dacBits}-bit DAC` : '12-bit ADC / DAC', sub: caps ? `最大深度 ${(caps.scopeMaxDepth / 1024).toFixed(0)} kpts · ARB ${(caps.arbMaxPoints / 1024).toFixed(0)} kpts` : '2 CH · ±10 V 输入范围' },
    { label: 'LOGIC ENGINE', value: info ? `${formatSI(info.logicMaxSps, 'S/s', 0)} · 8 CH` : '50 MS/s · 8 CH', sub: caps ? `PSRAM ${(caps.logicMaxDepth ? 8 : 0)} MB · DMA ${caps.dmaChannels} 通道 · PIO ${caps.pioSmCount} SM` : 'RLE16 无损压缩传输' },
    { label: 'LINK LATENCY (RTT)', value: stats && stats.avgRttUs ? formatRtt(stats.avgRttUs) : '—', sub: stats ? `峰值 ${formatRtt(stats.peakRttUs)} · 重试 ${stats.retries}` : '请求-响应自动重传机制' },
    { label: 'FRAMES & CRC', value: stats ? `${stats.framesTx} TX / ${stats.framesRx} RX` : '0 / 0', sub: stats ? `CRC 错误 ${stats.crcErrors} · 重同步 ${stats.resyncs}` : 'CRC32 硬件级校验' },
    { label: 'CORE TEMPERATURE', value: st ? `${(st.temperatureMdegC / 1000).toFixed(2)} °C` : '—', sub: st ? `运行 ${(st.uptimeMs / 1000).toFixed(0)} s · 丢样 ${st.samplesDropped}` : '点击「发送 PING」测试链路' },
    { label: 'TRANSPORT ENDPOINTS', value: 'EP1 Bulk · EP2/EP3 Stream', sub: caps ? `${caps.usbHighSpeed ? 'USB 2.0 High-Speed 480M' : 'USB Full-Speed'} · 示波器/逻辑/频谱流` : 'EP0 Control · EP1 控制 · EP2/EP3 数据流' },
  ];
  host.innerHTML = tiles.map(t => `<div class="info-tile"><div class="tile-label">${t.label}</div><div class="tile-value">${escapeHtml(t.value)}</div><div class="tile-sub">${escapeHtml(t.sub)}</div></div>`).join('');
}

async function pollStatus() {
  if (!state.connected || !state.client) return;
  try {
    const f = await state.client.request(CMD.GET_STATUS, null, { timeout: 1200, retry: 0 });
    state.statusInfo = statusResponse(f.payload);
  } catch { /* non-fatal */ }
}

// ---------- Modal & Command Palette ----------

function openModal(title, node) {
  $('modal-title').textContent = title;
  const body = $('modal-body');
  body.textContent = '';
  if (typeof node === 'string') body.innerHTML = node;
  else if (node) body.appendChild(node);
  $('modal-backdrop').hidden = false;
  setTimeout(() => body.querySelector('input, button')?.focus(), 30);
}

function closeModal() { $('modal-backdrop').hidden = true; }

function showCommandPalette() {
  const wrap = document.createElement('div');
  wrap.style.padding = '12px';
  const input = document.createElement('input');
  input.className = 'palette-input';
  input.placeholder = '输入命令或功能名称…（↑↓ 选择，Enter 执行）';
  input.setAttribute('aria-label', '搜索命令');
  const list = document.createElement('div');
  list.className = 'command-list';
  list.style.padding = '0';
  wrap.appendChild(input); wrap.appendChild(list);
  const commands = [
    ['切换到示波器', '视图 · 快捷键 1', () => switchView('scope')],
    ['切换到逻辑分析仪', '视图 · 快捷键 2', () => switchView('logic')],
    ['切换到频谱分析仪', '视图 · 快捷键 3', () => switchView('spectrum')],
    ['切换到信号发生器', '视图 · 快捷键 4', () => switchView('generator')],
    ['打开协议中心', '视图 · 快捷键 5', () => switchView('protocol')],
    ['频谱峰值搜索', 'ESP32 · 频谱', () => { switchView('spectrum'); $('spec-marker-peak').click(); }],
    ...Object.entries(SELF_TEST_PATTERNS).map(([key, meta]) => [
      `逻辑自检 · ${meta.label} 协议解码`, '逻辑分析仪 · 自检图案',
      () => { switchView('logic'); selectLogicPattern(key); },
    ]),
    ['逻辑自检 · 综合总线 (UART/I²C/SPI)', '逻辑分析仪 · 自检图案', () => { switchView('logic'); selectLogicPattern('mixed'); }],
    ['示波器单次触发', '采集 · T', () => { switchView('scope'); stopScopeRun(false); captureScopeOnce(); }],
    ['示波器连续运行 / 停止切换', '采集 · 空格', () => toggleScopeRun()],
    ['示波器自适应（时基与垂直档位）', '视图 · A', () => { switchView('scope'); scopeView.autofit(); updateScopeLegends(); refreshMeasurementStrip(); }],
    ['切换游标显示', '视图 · C', () => toggleScopeCursors()],
    ['切换余辉（Persistence）显示', '显示', () => { scopeView.persistence = !scopeView.persistence; $('scope-persistence').classList.toggle('active', scopeView.persistence); scopeView.render(); }],
    ['切换 XY 李萨如模式', '显示', () => toggleScopeXY()],
    ['连接 USB 设备', '设备 · WebUSB', () => connectUsb()],
    ['连接 / 启用虚拟仪器', '设备 · Simulator', () => connectSimulator()],
    ['切换信号发生器 → 示波器回环', '演示 · 联动', () => { state.loopback = !state.loopback; $('chk-loopback').checked = state.loopback; if (state.transport) state.transport.loopback = state.loopback; toast(`信号回环：${state.loopback ? '开启' : '关闭'}`); }],
    ['信号发生器：全部输出关闭', '安全 · 急停输出', () => { state.gen.channels.forEach(c => c.enabled = false); pushGenAll(); loadGenChannelToInspector(state.gen.selected); toast('信号发生器输出已全部关闭'); }],
    ['发送 PING 测试链路', '协议', () => sendPing()],
    ['导出当前波形 CSV', '导出', () => exportScopeCsv()],
    ['导出当前波形 PNG', '导出', () => exportScopePng()],
    ['外观切换为浅色', '外观', () => setAppearance('light')],
    ['外观切换为深色', '外观', () => setAppearance('dark')],
    ['外观跟随系统', '外观', () => setAppearance('auto')],
  ];
  let filtered = commands;
  let active = 0;
  const renderList = () => {
    const q = input.value.trim().toLowerCase();
    filtered = commands.filter(c => (c[0] + c[1]).toLowerCase().includes(q));
    active = clamp(active, 0, Math.max(0, filtered.length - 1));
    list.innerHTML = '';
    filtered.forEach((c, i) => {
      const b = document.createElement('button');
      b.className = 'command-item' + (i === active ? ' focused' : '');
      if (i === active) b.style.background = 'var(--blue-soft)';
      b.innerHTML = `<span>${escapeHtml(c[0])}</span><small>${escapeHtml(c[1])}</small>`;
      b.addEventListener('click', () => { closeModal(); c[2](); });
      list.appendChild(b);
    });
  };
  input.addEventListener('input', () => { active = 0; renderList(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(filtered.length - 1, active + 1); renderList(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); renderList(); }
    else if (e.key === 'Enter') { e.preventDefault(); const c = filtered[active]; if (c) { closeModal(); c[2](); } }
  });
  openModal('命令面板', wrap);
  renderList();
  input.focus();
}

// ---------- Navigation & Appearance ----------

function switchView(view) {
  state.currentView = view;
  $('main-area').scrollTop = 0;
  $$('.view').forEach(v => v.classList.toggle('active', v.id === `view-${view}`));
  $$('.seg-btn[data-view]').forEach(b => {
    const on = b.dataset.view === view;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  $$('.nav-item[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  requestAnimationFrame(() => {
    if (view === 'scope') { scopeView.resize(); scopeView.render(); refreshMeasurementStrip(); }
    else if (view === 'logic') { logicView.resize(); logicView.render(); if (!logicView.values.length && state.connected && !state.spectrumOnly) captureLogicOnce(); }
    else if (view === 'spectrum') { spectrumView.resize(); if (!spectrumView.bins.length && state.connected) captureSpectrumOnce(); }
    else if (view === 'generator') { genView.resize(); updateGenLegends(); }
    else if (view === 'protocol') { renderProtocolOverview(); renderProtoConsole(); pollStatus(); }
  });
}

function setAppearance(mode) {
  document.documentElement.dataset.appearance = mode;
  $$('.appearance-switch .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.appearance === mode));
  try { localStorage.setItem(APPEARANCE_KEY, mode); } catch { /* ignore */ }
}

function toggleScopeRun() {
  if (state.scope.running) stopScopeRun();
  else startScopeRun();
}

function toggleScopeCursors() {
  scopeView.showCursors = !scopeView.showCursors;
  $('scope-cursors').classList.toggle('active', scopeView.showCursors);
  $('scope-cursors').setAttribute('aria-pressed', String(scopeView.showCursors));
  scopeView.render();
  updateScopeCursorLabel();
}

function toggleScopeXY() {
  scopeView.xy = !scopeView.xy;
  $('scope-xy').classList.toggle('active', scopeView.xy);
  $('scope-xy').setAttribute('aria-pressed', String(scopeView.xy));
  $('xy-gauges').hidden = !scopeView.xy;
  $('scope-hint').textContent = scopeView.xy
    ? 'XY 李萨如：X = CH1 · Y = CH2 · 双击自适应 · 按 X 退出'
    : '滚轮缩放时基 · 拖拽平移 · 双击自适应';
  scopeView.render();
  if (scopeView.xy) updateXYReadouts();
}

async function sendPing() {
  if (!state.connected) { toast('设备未连接，先启动虚拟仪器或连接 USB', 'error'); return; }
  const nonce = Math.floor(Math.random() * 0xffffffff) >>> 0;
  const resp = await state.client.request(CMD.PING, pingRequest(nonce), { timeout: 1500 });
  const parsed = pingResponse(resp.payload);
  toast(`PING 应答 nonce=0x${parsed.nonce.toString(16).toUpperCase()} · RTT ${state.client.stats.avgRttUs} µs`, 'success');
  renderProtocolOverview();
}

// ---------- Export ----------

function exportScopeCsv() {
  const c0 = scopeView.data[0], c1 = scopeView.data[1];
  if (!c0 && !c1) { toast('暂无可导出的波形数据', 'error'); return; }
  const n = Math.max(c0?.length || 0, c1?.length || 0);
  const lines = ['time_s,ch1_V,ch2_V'];
  const step = Math.max(1, Math.floor(n / 100000));
  for (let i = 0; i < n; i += step) {
    lines.push(`${(i / scopeView.sampleRate).toFixed(9)},${c0 ? c0[i].toFixed(5) : ''},${c1 ? c1[i].toFixed(5) : ''}`);
  }
  downloadBlob(lines.join('\n'), `lab2350-scope-${Date.now()}.csv`, 'text/csv;charset=utf-8');
  toast(`已导出 CSV（${Math.ceil(n / step)} 点）`, 'success');
}

function exportScopePng() {
  const out = document.createElement('canvas');
  out.width = scopeView.canvas.width;
  out.height = scopeView.canvas.height + 64;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#0b101b';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(scopeView.canvas, 0, 0);
  ctx.fillStyle = '#e8eefc';
  ctx.font = '600 22px -apple-system, sans-serif';
  ctx.fillText('Lab2350 Oscilloscope', 24, out.height - 24);
  ctx.fillStyle = '#8ea0c2';
  ctx.font = '16px monospace';
  ctx.fillText(`${formatSI(scopeView.sampleRate, 'S/s', 2)}  |  ${formatSI(scopeView.timebase, 's', 2)}/div  |  ${new Date().toISOString()}`, 340, out.height - 24);
  out.toBlob(blob => { if (blob) downloadBlob(blob, `lab2350-scope-${Date.now()}.png`); });
  toast('已导出波形 PNG', 'success');
}

function exportLogicCsv() {
  const v = state.logic.values;
  if (!v.length) { toast('暂无逻辑采样数据', 'error'); return; }
  const lines = ['time_s,value_hex'];
  for (let i = 0; i < v.length; i++) lines.push(`${(i / state.logic.sampleRate).toFixed(9)},0x${v[i].toString(16).padStart(2, '0')}`);
  downloadBlob(lines.join('\n'), `lab2350-logic-${Date.now()}.csv`, 'text/csv;charset=utf-8');
  toast('已导出逻辑 CSV', 'success');
}

// ---------- Event bindings ----------

function bindUI() {
  // Instrument controls: rotary knobs + button-group selectors
  initKnobs();
  initSelectGroups();

  // View navigation
  $$('.seg-btn[data-view], .nav-item[data-view]').forEach(b => b.addEventListener('click', () => switchView(b.dataset.view)));

  // Appearance
  $$('.appearance-switch .seg-btn').forEach(b => b.addEventListener('click', () => setAppearance(b.dataset.appearance)));
  try { setAppearance(localStorage.getItem(APPEARANCE_KEY) || 'dark'); } catch { /* ignore */ }

  // Connection
  $('btn-connect').addEventListener('click', () => connectUsb().catch(e => toast(e.message, 'error')));
  $('btn-simulator').addEventListener('click', () => connectSimulator());
  $('chk-loopback').addEventListener('change', e => {
    state.loopback = e.target.checked;
    if (state.transport) state.transport.loopback = state.loopback;
    toast(`信号回环已${state.loopback ? '开启（信号源 CH1/CH2 → ADC CH1/CH2）' : '关闭（模拟独立信号）'}`);
  });

  // Scope controls
  $('scope-run').addEventListener('click', toggleScopeRun);
  $('scope-single').addEventListener('click', async () => { stopScopeRun(false); await captureScopeOnce(); toast('单次采集完成', 'success', 1500); });
  $('scope-stop').addEventListener('click', () => stopScopeRun());
  $('scope-export-csv').addEventListener('click', exportScopeCsv);
  $('scope-export-png').addEventListener('click', exportScopePng);
  $('scope-cursors').addEventListener('click', toggleScopeCursors);
  $('scope-persistence').addEventListener('click', e => {
    scopeView.persistence = !scopeView.persistence;
    e.currentTarget.classList.toggle('active', scopeView.persistence);
    e.currentTarget.setAttribute('aria-pressed', String(scopeView.persistence));
    scopeView.render();
  });
  $('scope-xy').addEventListener('click', toggleScopeXY);
  $('scope-autofit').addEventListener('click', () => { scopeView.autofit(); updateScopeLegends(); refreshMeasurementStrip(); toast('已自适应时基与垂直刻度', 'success', 1500); });

  scopeView.canvas.addEventListener('wheel', () => { scopeView._userAdjustedTimebase = true; }, { passive: true });

  for (const ch of [0, 1]) {
    const p = ch === 0 ? 'scope-ch1' : 'scope-ch2';
    $(`${p}-en`).addEventListener('change', e => {
      scopeView.enabled[ch] = e.target.checked;
      updateScopeLegends();
      captureScopeOnce();
    });
    $(`${p}-vdiv`).addEventListener('change', e => {
      const idx = Number(e.target.value);
      scopeView.vdiv[ch] = RANGE_VDIV[idx];
      state.scope.rangeIdx[ch] = idx;
      updateScopeLegends();
      scopeView.render();
      refreshMeasurementStrip();
      pushScopeConfig().catch(() => {});
    });
    $(`${p}-offset`).addEventListener('change', e => {
      scopeView.offsetV[ch] = Number(e.target.value) || 0;
      scopeView.render();
    });
    $(`${p}-coupling`).addEventListener('change', e => {
      state.scope.coupling[ch] = e.target.value === 'AC' ? 1 : 0;
      captureScopeOnce();
    });
    $(`${p}-probe`).addEventListener('change', e => {
      state.scope.probe10x[ch] = e.target.value === '10';
      scopeView.probe10x[ch] = state.scope.probe10x[ch];
      pushScopeConfig().catch(() => {});
    });
  }

  bindSegmented($('scope-trig-mode'), v => {
    state.scope.triggerMode = Number(v);
    if (state.scope.triggerMode !== 2 && !state.scope.running && state.connected) startScopeRun(false);
  });
  $('scope-trig-src').addEventListener('change', e => {
    state.scope.triggerSource = Number(e.target.value);
    scopeView.triggerSourceIndex = Number(e.target.value);
  });
  $('scope-trig-slope').addEventListener('change', e => { state.scope.triggerSlope = Number(e.target.value); scopeView.triggerSlope = state.scope.triggerSlope; });
  $('scope-trig-level').addEventListener('input', e => {
    state.scope.triggerLevel = Number(e.target.value);
    scopeView.triggerLevel = state.scope.triggerLevel;
    $('scope-trig-level-val').textContent = `${state.scope.triggerLevel.toFixed(2)} V`;
    syncRangeFill(e.target);
    scopeView.render();
  });
  $('scope-trig-level').addEventListener('change', () => { if (state.scope.running) captureScopeOnce(); });
  $('scope-rate').addEventListener('change', async e => {
    state.scope.sampleRate = Number(e.target.value);
    $('scope-sampling').textContent = formatSI(state.scope.sampleRate, 'S/s', 2);
    scopeView._userAdjustedTimebase = false;
    await captureScopeOnce();
  });
  $('scope-depth').addEventListener('change', async e => {
    state.scope.recordLength = Number(e.target.value);
    scopeView._userAdjustedTimebase = false;
    await captureScopeOnce();
  });
  $('scope-holdoff').addEventListener('input', e => {
    state.scope.holdoffNs = Number(e.target.value) * 1000;
    $('scope-holdoff-val').textContent = `${e.target.value} µs`;
    syncRangeFill(e.target);
  });

  // Logic controls
  $('logic-run').addEventListener('click', () => state.logic.running ? stopLogicRun() : startLogicRun());
  $('logic-single').addEventListener('click', async () => { stopLogicRun(); const ok = await captureLogicOnce(); if (ok) toast(`捕获完成，解码出 ${state.logic.packets.length} 个数据包`, 'success'); });
  $('logic-stop').addEventListener('click', () => { stopLogicRun(); toast('逻辑分析仪已停止'); });
  $('logic-autofit').addEventListener('click', () => logicView.autofit());
  $('logic-bus').addEventListener('click', e => {
    logicView.showBus = !logicView.showBus;
    e.currentTarget.classList.toggle('active', logicView.showBus);
    $('logic-cursor-readout').textContent = logicView.showBus ? '总线值显示已开启' : '总线值显示已关闭';
  });
  $('logic-rate').addEventListener('change', e => { state.logic.sampleRate = Number(e.target.value); captureLogicOnce(); });
  $('logic-depth-select').addEventListener('change', e => { state.logic.recordLength = Number(e.target.value); captureLogicOnce(); });
  $('logic-enc').addEventListener('change', () => captureLogicOnce());
  $('logic-trig-mode').addEventListener('change', () => captureLogicOnce());
  $('logic-pretrigger').addEventListener('input', e => {
    state.logic.preTriggerPct = Number(e.target.value);
    $('logic-pretrigger-val').textContent = `${e.target.value}%`;
  });
  $('logic-pretrigger').addEventListener('change', () => captureLogicOnce());
  bindSegmented($('decoder-type'), v => {
    const L = state.logic;
    if (state.transport?.kind === 'simulator') {
      const target = EXTENDED_DECODERS[v] ? v : 'mixed';
      if (L.testPattern !== target) { selectLogicPattern(target); return; }
    }
    selectLogicDecoder(v);
  });
  $('logic-pattern').addEventListener('change', e => selectLogicPattern(e.target.value));
  $('logic-export-vcd').addEventListener('click', () => {
    if (!state.logic.values.length) { toast('请先捕获逻辑数据', 'error'); return; }
    downloadBlob(exportVCD(state.logic.values, state.logic.sampleRate, state.logic.channelNames), `lab2350-logic-${Date.now()}.vcd`);
    toast('已导出 IEEE 1364 VCD 文件', 'success');
  });
  $('logic-export-csv').addEventListener('click', exportLogicCsv);

  // Channel name inputs
  const nameHost = $('logic-channel-names');
  state.logic.channelNames.forEach((nm, i) => {
    const row = document.createElement('div');
    row.className = 'channel-name-row';
    row.innerHTML = `<i class="led ch-led idle" id="logic-led-d${i}" style="--led:${LOGIC_COLORS[i]}" aria-hidden="true"></i><span style="color:${LOGIC_COLORS[i]}">D${i}</span>`;
    const inp = document.createElement('input');
    inp.type = 'text'; inp.value = nm; inp.maxLength = 12;
    inp.setAttribute('aria-label', `D${i} 通道标签`);
    inp.addEventListener('input', () => {
      state.logic.channelNames[i] = inp.value || `D${i}`;
      logicView.setChannelNames(state.logic.channelNames);
    });
    row.appendChild(inp);
    const act = document.createElement('i');
    act.className = 'ch-activity';
    act.id = `logic-act-d${i}`;
    act.setAttribute('aria-hidden', 'true');
    act.style.setProperty('--ch-color', LOGIC_COLORS[i]);
    act.innerHTML = '<em></em>';
    row.appendChild(act);
    nameHost.appendChild(row);
  });

  // Generator controls
  bindSegmented($('gen-channel'), v => loadGenChannelToInspector(Number(v)));
  $('gen-output-en').addEventListener('change', e => {
    const ch = state.gen.selected;
    state.gen.channels[ch].enabled = e.target.checked;
    pushGenChannel(ch).catch(err => toast(err.message, 'error'));
    updateGenLegends();
  });
  $('gen-waveform-grid').addEventListener('click', async e => {
    const btn = e.target.closest('.wave-btn');
    if (!btn) return;
    const ch = state.gen.selected;
    const w = Number(btn.dataset.value);
    if (w === WAVEFORM.ARB) {
      await uploadArbToChannel(ch);
      return;
    }
    state.gen.channels[ch].waveform = w;
    loadGenChannelToInspector(ch);
    scheduleGenPush(ch);
    updateGenLegends();
  });
  $('gen-freq').addEventListener('input', e => {
    const v = clamp(Number(e.target.value) || 1, 0.001, 10000000);
    state.gen.channels[state.gen.selected].frequencyHz = v;
    scheduleGenPush(state.gen.selected);
    updateGenLegends();
  });
  for (const [id, key, scale] of [['gen-amp', 'amplitudeVpp', 1], ['gen-offset', 'offsetV', 1], ['gen-phase', 'phaseDeg', 1], ['gen-duty', 'duty', 0.01]]) {
    $(id).addEventListener('input', e => {
      const v = Number(e.target.value);
      state.gen.channels[state.gen.selected][key] = key === 'duty' ? v * scale : v;
      updateGenSliderLabels();
      syncRangeFill(e.target);
      updateGenLegends();
      scheduleGenPush(state.gen.selected);
    });
  }
  $('gen-mod-type').addEventListener('change', () => {
    const ch = state.gen.selected;
    state.gen.mods[ch].modType = Number($('gen-mod-type').value);
    refreshModVisibility();
    pushModulation(ch).catch(() => {});
  });
  $('gen-mod-freq').addEventListener('input', e => {
    state.gen.mods[state.gen.selected].modFreqHz = Math.max(0.001, Number(e.target.value) || 1);
    scheduleGenPush(state.gen.selected, true);
    updateGenLegends();
  });
  $('gen-mod-depth').addEventListener('input', e => {
    state.gen.mods[state.gen.selected].modDepthOrDev = Number(e.target.value) || 0;
    scheduleGenPush(state.gen.selected, true);
  });
  $('gen-sweep-stop').addEventListener('input', e => {
    state.gen.mods[state.gen.selected].sweepStopHz = Number(e.target.value) || 10000;
    scheduleGenPush(state.gen.selected, true);
  });
  $$('[data-gen-span]').forEach(b => b.addEventListener('click', () => {
    state.gen.spanSec = Number(b.dataset.genSpan);
    $$('[data-gen-span]').forEach(x => x.classList.toggle('active', x === b));
    updateGenLegends();
  }));
  $('gen-sync').addEventListener('click', async () => {
    if (!state.connected) return toast('请先连接设备', 'error');
    await state.client.request(CMD.GEN_SYNC_PHASE, null);
    $('gen-phase-readout').textContent = '相位已同步 0°';
    toast('双通道 DDS 相位累加器已同步', 'success');
  });
  $('arb-clear').addEventListener('click', () => { genView.arb.fill(0); genView.renderArb(); });
  $('arb-sine').addEventListener('click', () => {
    for (let i = 0; i < genView.arbLength; i++) genView.arb[i] = Math.sin((2 * Math.PI * i) / genView.arbLength);
    genView.renderArb();
  });
  $('arb-upload').addEventListener('click', () => uploadArbToChannel(0));

  // Presets modal
  $('gen-save-preset').addEventListener('click', () => {
    const wrap = document.createElement('div');
    wrap.className = 'preset-list';
    wrap.innerHTML = `<label style="font-size:12px;color:var(--label-secondary)">预设名称</label>`;
    const inp = document.createElement('input');
    inp.className = 'palette-input'; inp.style.marginBottom = '8px';
    inp.value = `预设 ${readPresets().length + 1}`;
    const save = document.createElement('button');
    save.className = 'btn btn-primary'; save.textContent = '保存到本机';
    const doSave = () => {
      const list = readPresets();
      list.push({ name: inp.value.trim() || `预设 ${list.length + 1}`, channels: JSON.parse(JSON.stringify(state.gen.channels.map(c => ({ ...c, arb: undefined })))), mods: JSON.parse(JSON.stringify(state.gen.mods)), savedAt: Date.now() });
      writePresets(list);
      closeModal();
      toast('预设已保存', 'success');
    };
    save.addEventListener('click', doSave);
    wrap.appendChild(inp); wrap.appendChild(save);
    openModal('保存信号源预设', wrap);
  });

  $('gen-load-preset').addEventListener('click', () => {
    const wrap = document.createElement('div');
    wrap.className = 'preset-list';
    const user = readPresets().map((p, idx) => ({ ...p, custom: true, idx }));
    const all = [...BUILTIN_PRESETS.map(p => ({ ...p, custom: false })), ...user];
    for (const p of all) {
      const item = document.createElement('div');
      item.className = 'preset-item';
      item.innerHTML = `<span>${escapeHtml(p.name)}</span>`;
      const actions = document.createElement('div');
      actions.style.display = 'flex'; actions.style.gap = '6px';
      const load = document.createElement('button');
      load.className = 'btn btn-primary btn-sm'; load.textContent = '载入';
      load.addEventListener('click', () => { closeModal(); applyPresetData(p); toast(`已载入预设：${p.name}`, 'success'); });
      actions.appendChild(load);
      if (p.custom) {
        const del = document.createElement('button');
        del.className = 'btn btn-secondary btn-sm'; del.textContent = '删除';
        del.addEventListener('click', () => {
          const list = readPresets(); list.splice(p.idx, 1); writePresets(list);
          closeModal(); toast('预设已删除');
        });
        actions.appendChild(del);
      }
      item.appendChild(actions);
      wrap.appendChild(item);
    }
    openModal('信号发生器预设', wrap);
  });

  // Protocol center
  bindSegmented($('proto-filter'), v => { state.protoFilter = v; renderProtoConsole(); });
  $('proto-ping').addEventListener('click', () => sendPing().catch(e => toast(e.message, 'error')));
  $('proto-clear').addEventListener('click', () => { state.client?.clearLog(); renderProtoConsole(); });
  $('proto-export').addEventListener('click', () => {
    if (!state.client) return;
    downloadBlob(JSON.stringify(state.client.log, null, 2), `lab2350-protocol-log-${Date.now()}.json`, 'application/json');
    toast('协议日志已导出为 JSON', 'success');
  });
  $('proto-send-raw').addEventListener('click', async () => {
    if (!state.connected) return toast('请先连接设备', 'error');
    const cmdStr = $('proto-cmd-input').value.trim();
    const cmd = cmdStr.toLowerCase().startsWith('0x') ? parseInt(cmdStr.slice(2), 16) : parseInt(cmdStr, 10);
    if (!Number.isFinite(cmd) || cmd < 0 || cmd > 0xffff) return toast('命令码格式无效（示例 0x0003）', 'error');
    const hex = $('proto-payload-input').value.replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, '');
    if (hex.length % 2) return toast('Payload HEX 位数必须为偶数', 'error');
    const payload = new Uint8Array(hex.length / 2);
    for (let i = 0; i < payload.length; i++) payload[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    try {
      const frame = await state.client.request(cmd, payload.length ? payload : null, { timeout: 2000, retry: 0 });
      toast(`0x${cmd.toString(16).padStart(4, '0')} 响应：${hexDump(frame.payload, 24) || '(空)'}`);
      renderProtocolOverview();
    } catch (err) {
      toast(`命令失败：${err.message}`, 'error', 3600);
    }
  });

  // Spectrum analyzer
  $('spec-run').addEventListener('click', () => state.spectrum.running ? stopSpectrumRun() : startSpectrumRun());
  $('spec-single').addEventListener('click', async () => { stopSpectrumRun(false); const ok = await captureSpectrumOnce(); if (ok) toast('单次频谱扫描完成', 'success'); });
  $('spec-stop').addEventListener('click', () => stopSpectrumRun());
  $('spec-export-csv').addEventListener('click', exportSpectrumCsv);
  $('spec-export-png').addEventListener('click', exportSpectrumPng);
  $('spec-peakhold').addEventListener('click', e => {
    spectrumView.showPeakHold = !spectrumView.showPeakHold;
    e.currentTarget.classList.toggle('active', spectrumView.showPeakHold);
    e.currentTarget.setAttribute('aria-pressed', String(spectrumView.showPeakHold));
    spectrumView.render();
  });
  $('spec-waterfall').addEventListener('click', e => {
    spectrumView.showWaterfall = !spectrumView.showWaterfall;
    state.spectrum.waterfall = spectrumView.showWaterfall;
    $('waterfall-wrap').hidden = !spectrumView.showWaterfall;
    e.currentTarget.classList.toggle('active', spectrumView.showWaterfall);
    e.currentTarget.setAttribute('aria-pressed', String(spectrumView.showWaterfall));
    pushSpectrumConfig();
    if (spectrumView.showWaterfall) spectrumView.render();
  });
  $('spec-markers').addEventListener('click', e => {
    spectrumView.showMarkers = !spectrumView.showMarkers;
    e.currentTarget.classList.toggle('active', spectrumView.showMarkers);
    e.currentTarget.setAttribute('aria-pressed', String(spectrumView.showMarkers));
    spectrumView.render();
  });
  $('spec-peaksearch').addEventListener('click', () => {
    const peaks = spectrumView.findPeaks();
    if (peaks.length) {
      spectrumView.setMarker(peaks[0].freqHz);
      $('spec-marker-freq').value = String((peaks[0].freqHz / 1e6).toFixed(1));
      syncKnob($('spec-marker-freq'));
      updateSpectrumReadouts();
      toast(`已定位最高峰 ${formatSI(peaks[0].freqHz, 'Hz', 3)}`, 'success', 1800);
    } else toast('当前频段未检测到显著信号峰');
  });
  $('spec-center').addEventListener('change', async e => {
    const hz = clamp(Number(e.target.value) * 1e6, 2400e6, 2480e6);
    state.spectrum.centerHz = hz;
    spectrumView.setCenter(hz);
    await pushSpectrumConfig();
    updateSpectrumReadouts();
  });
  $('spec-span').addEventListener('change', async e => {
    const hz = Number(e.target.value) * 1e6;
    state.spectrum.spanHz = hz;
    spectrumView.setSpan(hz);
    await pushSpectrumConfig();
    updateSpectrumReadouts();
  });
  $('spec-rbw').addEventListener('change', async e => {
    state.spectrum.rbwHz = Number(e.target.value);
    spectrumView.rbwHz = state.spectrum.rbwHz;
    await pushSpectrumConfig();
    updateSpectrumReadouts();
  });
  $('spec-ref').addEventListener('change', async e => {
    const dbm = clamp(Number(e.target.value), -90, 0);
    state.spectrum.refLevelDbm = dbm;
    spectrumView.refLevelDbm = dbm;
    spectrumView.render();
    await pushSpectrumConfig();
    updateSpectrumReadouts();
  });
  $('spec-attn').addEventListener('change', async e => {
    state.spectrum.attenuationDb = Number(e.target.value);
    spectrumView.attenuationDb = state.spectrum.attenuationDb;
    pushSpectrumConfig();
  });
  $('spec-detector').addEventListener('change', async e => {
    state.spectrum.detector = Number(e.target.value);
    pushSpectrumConfig();
  });
  $('spec-avg').addEventListener('change', async e => {
    state.spectrum.avgCount = Number(e.target.value);
    pushSpectrumConfig();
  });
  $('spec-marker-freq').addEventListener('change', async e => {
    const hz = clamp(Number(e.target.value) * 1e6, 2400e6, 2480e6);
    state.spectrum.markerHz = hz;
    spectrumView.setMarker(hz);
    pushSpectrumConfig();
    updateSpectrumReadouts();
  });
  $('spec-marker-peak').addEventListener('click', () => {
    const peaks = spectrumView.findPeaks();
    if (!peaks.length) { toast('未检测到信号峰'); return; }
    state.spectrum.markerHz = peaks[0].freqHz;
    spectrumView.setMarker(peaks[0].freqHz);
    $('spec-marker-freq').value = String((peaks[0].freqHz / 1e6).toFixed(1));
    syncKnob($('spec-marker-freq'));
    updateSpectrumReadouts();
    pushSpectrumConfig();
  });

  // Modal & Palette
  $('btn-palette').addEventListener('click', showCommandPalette);
  $('modal-close').addEventListener('click', closeModal);
  $('modal-backdrop').addEventListener('click', e => { if (e.target === $('modal-backdrop')) closeModal(); });

  window.addEventListener('keydown', e => {
    const tag = e.target?.tagName;
    const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if ($('modal-backdrop').hidden) showCommandPalette(); else closeModal();
      return;
    }
    if (e.key === 'Escape') { closeModal(); return; }
    if (inField || !$('modal-backdrop').hidden) return;
    if (e.key === '1') switchView('scope');
    else if (e.key === '2') switchView('logic');
    else if (e.key === '3') switchView('spectrum');
    else if (e.key === '4') switchView('generator');
    else if (e.key === '5') switchView('protocol');
    else if (e.key === ' ') { e.preventDefault(); toggleScopeRun(); }
    else if (e.key === 't' || e.key === 'T') { switchView('scope'); stopScopeRun(false); captureScopeOnce(); }
    else if (e.key === 'a' || e.key === 'A') { scopeView.autofit(); updateScopeLegends(); refreshMeasurementStrip(); }
    else if (e.key === 'x' || e.key === 'X') { switchView('scope'); toggleScopeXY(); }
    else if (e.key === 'c' || e.key === 'C') toggleScopeCursors();
  });

  window.addEventListener('resize', () => {
    if (state.currentView === 'scope') scopeView.resize();
    else if (state.currentView === 'logic') logicView.resize();
    else if (state.currentView === 'spectrum') spectrumView.resize();
    else if (state.currentView === 'generator') genView.resize();
  });

  // Periodic sidebar stats & status polling
  setInterval(() => {
    const now = performance.now();
    const dt = (now - state.fps.lastT) / 1000;
    if (dt >= 0.5) {
      const rate = state.fps.renders / dt;
      const running = state.scope.running || state.logic.running || state.spectrum.running;
      $('stat-fps').textContent = running ? `${rate.toFixed(0)} fps` : '—';
      setBarOf('stat-fps', running ? rate / 60 : 0);
      state.fps.renders = 0;
      state.fps.lastT = now;
    }
    if (state.connected && state.client) {
      const rateVal = state.currentView === 'spectrum' ? state.spectrum.rbwHz
        : (state.currentView === 'logic' ? state.logic.sampleRate : state.scope.sampleRate);
      $('stat-rate').textContent = state.currentView === 'spectrum' ? formatSI(state.spectrum.rbwHz, 'Hz', 0) + ' RBW' : formatSI(rateVal, 'S/s', 0);
      setBarOf('stat-rate', clamp(Math.log10(Math.max(rateVal, 10)) / 7.7, 0, 1));
      $('stat-rtt').textContent = formatRtt(state.client.stats.avgRttUs);
      setBarOf('stat-rtt', state.client.stats.avgRttUs / 2000);
      const crc = state.client.stats.crcErrors;
      $('stat-crc').textContent = String(crc);
      setBarOf('stat-crc', crc > 0 ? Math.max(0.12, Math.min(1, crc / 5)) : 0);
      const crcBar = $('stat-crc').closest('.stat-cell')?.querySelector('.stat-bar');
      if (crcBar) crcBar.classList.toggle('err', crc > 0);
      const crcLed = $('stat-crc-led');
      if (crcLed) crcLed.className = `led ${crc > 0 ? 'err' : 'on'}`;
    } else {
      $('stat-fps').textContent = '—'; $('stat-rate').textContent = '—'; $('stat-rtt').textContent = '—';
      setBarOf('stat-fps', 0); setBarOf('stat-rate', 0); setBarOf('stat-rtt', 0);
      setBarOf('stat-crc', 0);
      const crcLed = $('stat-crc-led');
      if (crcLed) crcLed.className = 'led idle';
    }
  }, 600);

  setInterval(() => {
    if (state.connected && (state.currentView === 'protocol' || Date.now() % 4000 < 1300)) pollStatus();
    if (state.currentView === 'protocol') renderProtocolOverview();
  }, 2000);
}

// ---------- Boot ----------

async function boot() {
  bindUI();
  loadGenChannelToInspector(0);
  updateGenLegends();
  renderDecoderConfig();
  renderProtocolOverview();
  refreshAllRangeFills();
  // Start with a clean light-friendly scope timebase label
  $('scope-timebase').textContent = formatSI(scopeView.timebase, 's', 2) + '/div';

  // Auto-connect virtual instrument for immediate interactive experience.
  await connectTransport(new SimulatorTransport({ loopback: state.loopback }), { silent: true });
  toast('已就绪 · 虚拟仪器演示中；点「连接 USB」选择 ESP32 真机（Web Serial）', 'success', 3600);

  window.__lab2350 = {
    state, scopeView, logicView, genView, spectrumView,
    get client() { return state.client; },
    switchView, setAppearance, connectSimulator, connectUsb,
    captureScopeOnce, captureLogicOnce, captureSpectrumOnce, runLogicDecoder, selectLogicDecoder, selectLogicPattern,
    pushScopeConfig, stopScopeRun, startScopeRun, loadGenChannelToInspector,
    pushGenChannel, pushGenAll, uploadArbToChannel, pushSpectrumConfig, startSpectrumRun, stopSpectrumRun,
    openPalette: showCommandPalette, sendPing, toast, setPill, syncAllKnobs,
    updateLogicGauges, updateGenGauges, toggleScopeXY, updateXYReadouts,
  };
  window.dispatchEvent(new CustomEvent('lab2350-ready'));
}

boot().catch(err => {
  console.error('Lab2350 boot failed', err);
  toast(`启动失败：${err.message}`, 'error', 8000);
});
