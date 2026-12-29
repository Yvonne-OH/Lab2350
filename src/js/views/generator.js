/**
 * Signal generator dual-channel live preview (with AM/FM/PM/sweep/burst preview)
 * and interactive 256-point arbitrary waveform editor.
 */
import { WAVEFORM } from '../protocol/constants.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const PAD_L = 54, PAD_R = 14, PAD_T = 16, PAD_B = 24;
const COLORS = ['#64d2ff', '#ff9f0a'];

export class GeneratorView {
  constructor(canvas, arbCanvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.arbCanvas = arbCanvas;
    this.arbCtx = arbCanvas.getContext('2d');
    this.channels = [
      { channel: 0, waveform: WAVEFORM.SINE, frequencyHz: 1000, amplitudeVpp: 3.0, offsetV: 0, phaseDeg: 0, duty: 0.5, enabled: true, arb: null },
      { channel: 1, waveform: WAVEFORM.SQUARE, frequencyHz: 1000, amplitudeVpp: 2.0, offsetV: 0, phaseDeg: 0, duty: 0.5, enabled: false, arb: null },
    ];
    this.mods = [
      { modType: 0, modFreqHz: 100, modDepthOrDev: 0.5, sweepStartHz: 1000, sweepStopHz: 10000, burstCycles: 8 },
      { modType: 0, modFreqHz: 100, modDepthOrDev: 0.5, sweepStartHz: 1000, sweepStopHz: 10000, burstCycles: 8 },
    ];
    this.spanSec = 0.002;
    this.width = 800;
    this.height = 260;
    this.dpr = 1;
    this.arb = new Float32Array(256);
    for (let i = 0; i < 256; i++) this.arb[i] = Math.sin((2 * Math.PI * i) / 256);
    this.arbLength = 256;
    this.arbDrawing = false;
    this._bindArb();
    this.resize();
  }

  _bindArb() {
    const c = this.arbCanvas;
    const drawAt = e => {
      const rect = c.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width * (this.arbLength - 1);
      const y = (e.clientY - rect.top - 8) / Math.max(1, rect.height - 16);
      const val = Math.max(-1, Math.min(1, 1 - 2 * y));
      const i0 = Math.max(0, Math.floor(x - 2)), i1 = Math.min(this.arbLength - 1, Math.ceil(x + 2));
      for (let i = i0; i <= i1; i++) {
        const w = Math.exp(-((i - x) ** 2) / 2.2);
        this.arb[i] = this.arb[i] * (1 - w) + val * w;
      }
      this.renderArb();
    };
    c.addEventListener('pointerdown', e => {
      c.setPointerCapture(e.pointerId);
      this.arbDrawing = true;
      drawAt(e);
    });
    c.addEventListener('pointermove', e => { if (this.arbDrawing) drawAt(e); });
    const stop = () => { this.arbDrawing = false; };
    c.addEventListener('pointerup', stop);
    c.addEventListener('pointercancel', stop);
  }

  resize() {
    for (const [canvas, ctx, isArb] of [[this.canvas, this.ctx, false], [this.arbCanvas, this.arbCtx, true]]) {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(rect.width * this.dpr);
      canvas.height = Math.round(rect.height * this.dpr);
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      if (isArb) this._arbSize = { w: rect.width, h: rect.height };
      else { this.width = rect.width; this.height = rect.height; }
    }
    this.render();
    this.renderArb();
  }

  _sampleAt(chIdx, t) {
    const c = this.channels[chIdx];
    const m = this.mods[chIdx];
    let freq = c.frequencyHz;
    if (m.modType === 2) freq += m.modDepthOrDev * Math.sin(2 * Math.PI * m.modFreqHz * t);
    else if (m.modType === 4) {
      const ph = ((t * (m.modFreqHz || 1)) % 1 + 1) % 1;
      freq = m.sweepStartHz + ph * (m.sweepStopHz - m.sweepStartHz);
    }
    const phase = ((t * freq + c.phaseDeg / 360) % 1 + 1) % 1;
    const half = c.amplitudeVpp / 2;
    let v;
    switch (c.waveform) {
      case WAVEFORM.SQUARE: v = phase < c.duty ? half : -half; break;
      case WAVEFORM.TRIANGLE: v = phase < 0.5 ? (4 * phase - 1) * half : (3 - 4 * phase) * half; break;
      case WAVEFORM.RAMP_UP: v = (2 * phase - 1) * half; break;
      case WAVEFORM.RAMP_DOWN: v = (1 - 2 * phase) * half; break;
      case WAVEFORM.DC: v = 0; break;
      case WAVEFORM.NOISE: {
        const s = Math.sin((t * 9973.1 + chIdx) * 43758.5453) * 43758.5453;
        v = ((s - Math.floor(s)) * 2 - 1) * half; break;
      }
      case WAVEFORM.PULSE: v = phase < c.duty ? half : -half; break;
      case WAVEFORM.ARB: {
        const table = c.arb || this.arb;
        const n = table.length;
        v = table[Math.floor(phase * n) % n] * half; // this.arb normalized -1..1
        if (c.arb) v = ((c.arb[Math.floor(phase * n) % n] - 2048) / 2048) * half;
        break;
      }
      default: v = Math.sin(2 * Math.PI * phase) * half;
    }
    if (m.modType === 1) v *= 1 - m.modDepthOrDev * (0.5 - 0.5 * Math.cos(2 * Math.PI * m.modFreqHz * t));
    if (m.modType === 3) {
      v = Math.sin(2 * Math.PI * (t * freq + c.phaseDeg / 360) + m.modDepthOrDev * Math.sin(2 * Math.PI * m.modFreqHz * t)) * half;
    }
    if (m.modType === 5) {
      const gatePhase = ((t * freq) % (m.burstCycles * 2) + (m.burstCycles * 2)) % (m.burstCycles * 2);
      if (gatePhase >= m.burstCycles) v = 0;
    }
    return c.offsetV + v;
  }

  render() {
    const ctx = this.ctx;
    const W = this.width, H = this.height;
    if (!W || !H) return;
    const grad = ctx.createRadialGradient(W * 0.5, H * 0.4, 20, W * 0.5, H * 0.5, Math.max(W, H) * 0.8);
    grad.addColorStop(0, '#17171a'); grad.addColorStop(1, '#101012');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    const pw = W - PAD_L - PAD_R, ph = H - PAD_T - PAD_B;
    ctx.save();
    ctx.translate(PAD_L, PAD_T);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 10; i++) { const x = Math.round(i * pw / 10) + 0.5; ctx.moveTo(x, 0); ctx.lineTo(x, ph); }
    for (let j = 1; j < 8; j++) { const y = Math.round(j * ph / 8) + 0.5; ctx.moveTo(0, y); ctx.lineTo(pw, y); }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.beginPath(); ctx.moveTo(0, Math.round(ph / 2) + 0.5); ctx.lineTo(pw, Math.round(ph / 2) + 0.5); ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.13)'; ctx.strokeRect(0.5, 0.5, pw - 1, ph - 1);

    // Determine common scale (max Vpp of enabled channels)
    let maxV = 2;
    for (const c of this.channels) if (c.enabled) maxV = Math.max(maxV, Math.abs(c.offsetV) + c.amplitudeVpp / 2 + 0.5);
    const scale = (ph / 2 * 0.86) / maxV;
    const N = Math.min(2000, Math.round(pw * 2));

    this.channels.forEach((c, idx) => {
      if (!c.enabled) return;
      ctx.beginPath();
      for (let i = 0; i <= N; i++) {
        const t = (i / N) * this.spanSec;
        const x = (i / N) * pw;
        const y = ph / 2 - this._sampleAt(idx, t) * scale;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = COLORS[idx];
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.2; ctx.lineWidth = 6; ctx.stroke();
      ctx.globalAlpha = 1; ctx.lineWidth = 1.8; ctx.stroke();
    });
    ctx.restore();

    // Labels
    ctx.font = '500 10px ui-monospace, SFMono-Regular, monospace';
    for (let i = 0; i <= 10; i++) {
      const t = (i / 10) * this.spanSec * 1000;
      ctx.fillStyle = 'rgba(220, 224, 235, 0.54)';
      const x = PAD_L + i * pw / 10;
      if (i === 0) { ctx.textAlign = 'left'; ctx.fillText(`${t.toFixed(t >= 10 ? 1 : 2)} ms`, PAD_L, H - 8); }
      else if (i === 10) { ctx.textAlign = 'right'; ctx.fillText(`${t.toFixed(t >= 10 ? 1 : 2)} ms`, W - PAD_R, H - 8); }
      else { ctx.textAlign = 'center'; ctx.fillText(`${t.toFixed(t >= 10 ? 1 : 2)} ms`, x, H - 8); }
    }
    ctx.fillStyle = 'rgba(220, 224, 235, 0.68)';
    ctx.fillText(`±${maxV.toFixed(1)}V`, 8, 14);
  }

  renderArb() {
    const ctx = this.arbCtx;
    const { w, h } = this._arbSize || { w: this.arbCanvas.clientWidth || 600, h: this.arbCanvas.clientHeight || 120 };
    if (!w || !h) return;
    ctx.fillStyle = '#111113';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 16; i++) { const x = (i / 16) * w; ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    ctx.moveTo(0, h / 2 + 0.5); ctx.lineTo(w, h / 2 + 0.5);
    ctx.stroke();

    const pts = this.arbLength;
    const xOf = i => 8 + (i / (pts - 1)) * (w - 16);
    const yOf = v => 8 + ((1 - v) / 2) * (h - 16);
    ctx.beginPath();
    ctx.moveTo(xOf(0), h - 8);
    for (let i = 0; i < pts; i++) ctx.lineTo(xOf(i), yOf(this.arb[i]));
    ctx.lineTo(xOf(pts - 1), h - 8);
    ctx.closePath();
    const fillG = ctx.createLinearGradient(0, 0, 0, h);
    fillG.addColorStop(0, 'rgba(100, 210, 255, 0.22)');
    fillG.addColorStop(1, 'rgba(100, 210, 255, 0.01)');
    ctx.fillStyle = fillG;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < pts; i++) {
      const x = xOf(i), y = yOf(this.arb[i]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#64d2ff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  quantizeArb(vpp = 6.6) {
    const out = new Uint16Array(this.arbLength);
    for (let i = 0; i < this.arbLength; i++) {
      out[i] = Math.max(0, Math.min(4095, Math.round(2048 + this.arb[i] * 2047)));
    }
    void vpp;
    return out;
  }
}
