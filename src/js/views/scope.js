/**
 * High-performance oscilloscope canvas renderer (Apple pro-instrument aesthetic).
 * Min/Max envelope decimation keeps rendering O(pixel width) for 1M+ samples.
 */
import { decimateMinMax } from '../dsp/decimate.js';
import { measureChannel, formatSI } from '../dsp/measure.js';

const X_DIVS = 10;
const Y_DIVS = 8;
const PAD_L = 56;
const PAD_R = 14;
const PAD_T = 18;
const PAD_B = 26;

const COLORS = {
  grid: 'rgba(255, 255, 255, 0.075)',
  gridMajor: 'rgba(255, 255, 255, 0.16)',
  axis: 'rgba(255, 255, 255, 0.24)',
  text: 'rgba(220, 224, 235, 0.54)',
  ch1: '#64d2ff',
  ch2: '#ff9f0a',
  trigger: '#30d158',
  cursor: '#8e8e93',
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export class ScopeView {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.cb = callbacks;
    this.width = 800;
    this.height = 400;
    this.dpr = 1;
    this.data = { 0: null, 1: null };
    this.sampleRate = 1000000;
    this.timebase = 0.0002; // s/div
    this.horizOffset = 0;
    this.vdiv = [1, 1];
    this.offsetV = [0, 0];
    this.probe10x = [false, false];
    this.enabled = [true, true];
    this.triggerSourceIndex = 0;
    this.cursors = [0.28, 0.72];
    this.showCursors = true;
    this.persistence = false;
    this.xy = false;
    this.showTrigger = true;
    this.triggerLevel = 0;
    this.triggerSlope = 0;
    this.triggered = true;
    this.dragMode = null;
    this.dragStart = null;
    this.lastRenderMs = 0;
    this._persistCanvas = document.createElement('canvas');
    this._persistCtx = this._persistCanvas.getContext('2d', { alpha: false });
    this._bgCache = null;
    this._bindEvents();
    this.resize();
  }

  _bindEvents() {
    const c = this.canvas;
    c.addEventListener('wheel', e => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 0.82 : 1.22;
      this.setTimebase(this.timebase * factor);
      this.cb.onTimebaseChange?.(this.timebase);
    }, { passive: false });

    c.addEventListener('dblclick', () => this.autofit());

    c.addEventListener('pointerdown', e => {
      const rect = c.getBoundingClientRect();
      const x = (e.clientX - rect.left - PAD_L) / (rect.width - PAD_L - PAD_R);
      const y = (e.clientY - rect.top) / rect.height;
      c.setPointerCapture(e.pointerId);
      if (this.showCursors && !this.xy) {
        const d0 = Math.abs(x - this.cursors[0]), d1 = Math.abs(x - this.cursors[1]);
        if (Math.min(d0, d1) < 0.035) {
          this.dragMode = d0 < d1 ? 'cursor0' : 'cursor1';
          this.dragStart = { x, y };
          return;
        }
      }
      this.dragMode = 'pan';
      this.dragStart = { x, y, offset: this.horizOffset };
    });

    c.addEventListener('pointermove', e => {
      const rect = c.getBoundingClientRect();
      const x = (e.clientX - rect.left - PAD_L) / (rect.width - PAD_L - PAD_R);
      const y = (e.clientY - rect.top) / rect.height;
      if (!this.dragMode) {
        this.cb.onHover?.({ x, y });
        return;
      }
      if (this.dragMode === 'cursor0' || this.dragMode === 'cursor1') {
        const i = this.dragMode === 'cursor0' ? 0 : 1;
        this.cursors[i] = clamp(x, 0.01, 0.99);
        this.cb.onCursorChange?.(this.getCursorReadout());
        this.render();
      } else if (this.dragMode === 'pan') {
        const visible = this.timebase * X_DIVS;
        const total = this._totalDuration();
        const maxOffset = Math.max(0, (total - visible) / (total || 1));
        this.horizOffset = clamp(this.dragStart.offset - (x - this.dragStart.x) * 0.6, 0, maxOffset);
        this.render();
      }
    });

    const end = () => { this.dragMode = null; this.dragStart = null; };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.round(rect.width);
    this.height = Math.round(rect.height);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this._persistCanvas.width = this.canvas.width;
    this._persistCanvas.height = this.canvas.height;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this._persistCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this._buildBackground();
    this.render();
  }

  _buildBackground() {
    const W = this.width, H = this.height;
    if (!W || !H) return;
    const off = document.createElement('canvas');
    off.width = W; off.height = H;
    const ctx = off.getContext('2d');
    const grad = ctx.createRadialGradient(W * 0.5, H * 0.42, 20, W * 0.5, H * 0.5, Math.max(W, H) * 0.78);
    grad.addColorStop(0, '#17171a');
    grad.addColorStop(1, '#101012');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    this._bgCache = off;
  }

  _plotSize() {
    return { w: Math.max(10, this.width - PAD_L - PAD_R), h: Math.max(10, this.height - PAD_T - PAD_B) };
  }

  _totalDuration() {
    const n = this.data[0]?.length || this.data[1]?.length || 0;
    return n / this.sampleRate;
  }

  setTimebase(secPerDiv) {
    this.timebase = clamp(secPerDiv, 1e-7, 10);
    const visible = this.timebase * X_DIVS;
    const total = this._totalDuration();
    this.horizOffset = clamp(this.horizOffset, 0, Math.max(0, (total - visible) / (total || 1)));
    this.render();
  }

  setData(channels, sampleRate) {
    this.data = channels;
    if (sampleRate) this.sampleRate = sampleRate;
    this.render();
  }

  autofit() {
    const total = this._totalDuration();
    if (total > 0) {
      this.setTimebase(total / X_DIVS);
      this.horizOffset = 0;
      this.cb.onTimebaseChange?.(this.timebase);
    }
    for (const ch of [0, 1]) {
      const arr = this.data[ch];
      if (!this.enabled[ch] || !arr || !arr.length) continue;
      let min = Infinity, max = -Infinity;
      const step = Math.max(1, Math.floor(arr.length / 4000));
      for (let i = 0; i < arr.length; i += step) { if (arr[i] < min) min = arr[i]; if (arr[i] > max) max = arr[i]; }
      const vpp = max - min;
      const mid = (max + min) / 2;
      const choices = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10];
      const target = choices.find(v => vpp <= v * 8 * 0.82) || 10;
      this.vdiv[ch] = target;
      this.offsetV[ch] = 0; // center around ground reference, signal itself carries offset
      void mid;
      this.cb.onVerticalChange?.(ch, target);
    }
    this.render();
  }

  getCursorReadout() {
    const total = this._totalDuration();
    const visible = Math.min(this.timebase * X_DIVS, total || this.timebase * X_DIVS);
    const t0 = this.horizOffset * Math.max(0, total - visible);
    const tA = t0 + this.cursors[0] * visible;
    const tB = t0 + this.cursors[1] * visible;
    const dt = tB - tA;
    const n = this.data[0]?.length || this.data[1]?.length || 1;
    const sampleIdx = t => clamp(Math.round(t * this.sampleRate), 0, n - 1);
    const iA = sampleIdx(tA), iB = sampleIdx(tB);
    const dV = this.enabled[0] && this.data[0]
      ? this.data[0][iB] - this.data[0][iA]
      : (this.enabled[1] && this.data[1] ? this.data[1][iB] - this.data[1][iA] : null);
    return { dt, dv: dV, tA, tB };
  }

  measure() {
    const ch = this.enabled[0] ? 0 : 1;
    const data = this.data[ch];
    if (!data || !data.length) return null;
    const visible = Math.min(this.timebase * X_DIVS, data.length / this.sampleRate);
    const total = data.length / this.sampleRate;
    const start = clamp(Math.floor(this.horizOffset * Math.max(0, total - visible) * this.sampleRate), 0, Math.max(0, data.length - 2));
    const end = clamp(Math.ceil(start + visible * this.sampleRate), start + 1, data.length);
    return measureChannel(data.subarray(start, end), this.sampleRate, this.triggerLevel);
  }

  render() {
    const t0 = performance.now();
    const ctx = this.ctx;
    const W = this.width, H = this.height;
    if (!W || !H) return;
    if (!this._bgCache) this._buildBackground();
    if (this._bgCache) ctx.drawImage(this._bgCache, 0, 0, W, H);
    else { ctx.fillStyle = '#111113'; ctx.fillRect(0, 0, W, H); }

    if (this.persistence) {
      // Fade previous frame on main canvas softly then draw (also carries XY trails)
      ctx.fillStyle = 'rgba(17, 17, 19, 0.55)';
      ctx.fillRect(PAD_L, PAD_T, W - PAD_L - PAD_R, H - PAD_T - PAD_B);
    }

    const { w: pw, h: ph } = this._plotSize();
    ctx.save();
    ctx.translate(PAD_L, PAD_T);
    this._drawGrid(ctx, pw, ph);

    const total = this._totalDuration();
    const visible = Math.min(this.timebase * X_DIVS, total || this.timebase * X_DIVS);
    const startSec = this.horizOffset * Math.max(0, total - visible);

    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, pw, ph); ctx.clip();
    if (this.xy) {
      this._drawXY(ctx, pw, ph, startSec, visible);
    } else {
      for (const ch of [0, 1]) {
        if (!this.enabled[ch] || !this.data[ch]?.length) continue;
        this._drawChannel(ctx, ch, pw, ph, startSec, visible);
      }
      if (this.showTrigger) this._drawTrigger(ctx, pw, ph);
      if (this.showCursors) this._drawCursors(ctx, pw, ph);
    }
    ctx.restore();
    this._drawAxisLabels(ctx, pw, ph, startSec, visible);
    ctx.restore();
    this._drawGutter(ctx, W, H);
    this.lastRenderMs = performance.now() - t0;
  }

  _drawGrid(ctx, pw, ph) {
    const dx = pw / X_DIVS, dy = ph / Y_DIVS;
    // Sub-division dotted minor lines (5 subdivisions)
    ctx.save();
    ctx.setLineDash([1, 5]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < X_DIVS * 5; i++) {
      const x = Math.round(i * dx / 5) + 0.5;
      ctx.moveTo(x, 0); ctx.lineTo(x, ph);
    }
    for (let j = 0; j < Y_DIVS * 5; j++) {
      const y = Math.round(j * dy / 5) + 0.5;
      ctx.moveTo(0, y); ctx.lineTo(pw, y);
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
    ctx.stroke();
    ctx.restore();

    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < X_DIVS; i++) {
      const x = Math.round(i * dx) + 0.5;
      ctx.moveTo(x, 0); ctx.lineTo(x, ph);
    }
    for (let j = 1; j < Y_DIVS; j++) {
      const y = Math.round(j * dy) + 0.5;
      ctx.moveTo(0, y); ctx.lineTo(pw, y);
    }
    ctx.strokeStyle = COLORS.grid;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, Math.round(ph / 2) + 0.5); ctx.lineTo(pw, Math.round(ph / 2) + 0.5);
    ctx.moveTo(Math.round(pw / 2) + 0.5, 0); ctx.lineTo(Math.round(pw / 2) + 0.5, ph);
    ctx.strokeStyle = COLORS.gridMajor;
    ctx.stroke();

    // Border frame of graticule
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.13)';
    ctx.strokeRect(0.5, 0.5, pw - 1, ph - 1);
  }

  _drawChannel(ctx, ch, pw, ph, startSec, visible) {
    const arr = this.data[ch];
    const n = arr.length;
    const s0 = clamp(Math.floor(startSec * this.sampleRate), 0, n - 1);
    const s1 = clamp(Math.ceil((startSec + visible) * this.sampleRate), s0 + 1, n);
    const view = arr.subarray(s0, s1);
    if (!view.length) return;
    const { w, h } = this._plotSize();
    const env = decimateMinMax(view, Math.round(w));
    const divH = ph / Y_DIVS;
    const scale = divH / (this.vdiv[ch] * (this.probe10x[ch] ? 10 : 1));
    const center = ph / 2 - this.offsetV[ch] * scale;
    const color = ch === 0 ? COLORS.ch1 : COLORS.ch2;
    const yOf = v => clamp(center - v * scale, -ph * 0.5, ph * 1.5);

    ctx.beginPath();
    let prevLo = null, prevHi = null;
    for (let c = 0; c < env.columns; c++) {
      const x = (c + 0.5) * (pw / env.columns);
      const yHi = yOf(env.max[c]), yLo = yOf(env.min[c]);
      if (c === 0) ctx.moveTo(x, yHi);
      else {
        ctx.lineTo(x, yHi);
        if (prevLo !== null) {
          // fill vertical gap for continuity on sharp edges
        }
      }
      if (Math.abs(yLo - yHi) > 0.35) ctx.lineTo(x, yLo);
      prevLo = yLo; prevHi = yHi;
      void prevHi;
    }
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.20;
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.globalAlpha = 0.38;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  _drawXY(ctx, pw, ph, startSec, visible) {
    const cx = pw / 2, cy = ph / 2;

    // XY graticule: axis cross-hair + 25/50/75 % concentric ellipses
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.beginPath();
    ctx.moveTo(cx, 0); ctx.lineTo(cx, ph);
    ctx.moveTo(0, cy); ctx.lineTo(pw, cy);
    ctx.stroke();
    ctx.setLineDash([3, 5]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
    for (const k of [1, 2, 3]) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, (pw / 2) * (k / 4), (ph / 2) * (k / 4), 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    // Axis tick marks along both axes
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    for (let i = 1; i < X_DIVS; i++) {
      const x = (pw / X_DIVS) * i;
      if (i === X_DIVS / 2) continue;
      ctx.beginPath(); ctx.moveTo(x, cy - 3); ctx.lineTo(x, cy + 3); ctx.stroke();
    }
    for (let i = 1; i < Y_DIVS; i++) {
      const y = (ph / Y_DIVS) * i;
      if (i === Y_DIVS / 2) continue;
      ctx.beginPath(); ctx.moveTo(cx - 3, y); ctx.lineTo(cx + 3, y); ctx.stroke();
    }
    ctx.restore();

    const a = this.data[0], b = this.data[1];
    if (!a || !b || !a.length || !b.length) return;
    const s0 = clamp(Math.floor(startSec * this.sampleRate), 0, Math.min(a.length, b.length) - 1);
    const s1 = clamp(Math.ceil((startSec + visible) * this.sampleRate), s0 + 1, Math.min(a.length, b.length));
    const step = Math.max(1, Math.floor((s1 - s0) / 24000));
    const scaleX = (pw / X_DIVS) / Math.max(1e-9, this.vdiv[0]);
    const scaleY = (ph / Y_DIVS) / Math.max(1e-9, this.vdiv[1]);

    let lx = cx, ly = cy;
    ctx.save();
    ctx.beginPath();
    for (let i = s0; i < s1; i += step) {
      const x = cx + a[i] * scaleX;
      const y = cy - b[i] * scaleY;
      if (i === s0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      lx = x; ly = y;
    }
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = COLORS.ch1;
    ctx.globalAlpha = 0.14; ctx.lineWidth = 8; ctx.stroke();
    ctx.globalAlpha = 0.32; ctx.lineWidth = 3.6; ctx.stroke();
    ctx.globalAlpha = 1; ctx.lineWidth = 1.7; ctx.stroke();
    // Latest sample marker (Y-axis colour) so the trace direction is readable
    ctx.fillStyle = COLORS.ch2;
    ctx.beginPath(); ctx.arc(lx, ly, 2.8, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  _drawTrigger(ctx, pw, ph) {
    const ch = this.triggerSourceIndex ?? 0;
    const scale = (ph / Y_DIVS) / this.vdiv[ch];
    const y = clamp(ph / 2 - this.triggerLevel * scale, 6, ph - 6);
    ctx.save();
    ctx.setLineDash([4, 5]);
    ctx.strokeStyle = 'rgba(48, 209, 88, 0.42)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(pw, y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = COLORS.trigger;
    ctx.beginPath(); ctx.moveTo(pw - 2, y - 5); ctx.lineTo(pw - 10, y); ctx.lineTo(pw - 2, y + 5); ctx.closePath(); ctx.fill();
    // Top-center trigger position marker
    ctx.beginPath(); ctx.moveTo(pw / 2 - 5, 0); ctx.lineTo(pw / 2 + 5, 0); ctx.lineTo(pw / 2, 6); ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  _drawCursors(ctx, pw, ph) {
    ctx.save();
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (let i = 0; i < 2; i++) {
      const x = this.cursors[i] * pw;
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = COLORS.cursor;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, ph); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = COLORS.cursor;
      ctx.beginPath(); ctx.roundRect(x - 10, 4, 22, 16, 5); ctx.fill();
      ctx.fillStyle = '#111113';
      ctx.fillText(i === 0 ? 'C1' : 'C2', x - 6, 15.5);
    }
    ctx.restore();
  }

  _drawAxisLabels(ctx, pw, ph, startSec, visible) {
    if (this.xy) {
      ctx.save();
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = COLORS.text;
      ctx.textAlign = 'left';
      ctx.fillText(`X · CH1  ${this.vdiv[0].toFixed(2)} V/div`, 2, ph + 17);
      ctx.textAlign = 'right';
      ctx.fillText(`Y · CH2  ${this.vdiv[1].toFixed(2)} V/div`, pw - 2, ph + 17);
      ctx.textAlign = 'center';
      ctx.fillStyle = COLORS.trigger;
      ctx.fillText('LISSAJOUS  X–Y', pw / 2, ph + 17);
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = COLORS.text;
    const tPerDiv = visible / X_DIVS;
    ctx.textAlign = 'left';
    for (let i = 0; i <= X_DIVS; i++) {
      const t = startSec + i * tPerDiv;
      const label = formatSI(t, 's', 2);
      const x = i * (pw / X_DIVS);
      if (i === 0) { ctx.textAlign = 'left'; ctx.fillText(label, 2, ph + 17); }
      else if (i === X_DIVS) { ctx.textAlign = 'right'; ctx.fillText(label, pw - 2, ph + 17); }
      else { ctx.textAlign = 'center'; ctx.fillText(label, x, ph + 17); }
    }
    ctx.restore();
  }

  _drawGutter(ctx, W, H) {
    const { h: ph } = this._plotSize();
    ctx.save();
    ctx.textAlign = 'left';
    // Vertical scale pills on left gutter + ground reference tags
    for (const ch of [0, 1]) {
      if (!this.enabled[ch]) continue;
      const color = ch === 0 ? COLORS.ch1 : COLORS.ch2;
      const divH = ph / Y_DIVS;
      const gy = PAD_T + clamp(ph / 2 - this.offsetV[ch] * (divH / this.vdiv[ch]), 12, ph - 12);
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.roundRect(4, gy - 9, 20, 18, 5); ctx.fill();
      ctx.fillStyle = '#111113';
      ctx.font = '700 10px ui-monospace, monospace';
      ctx.fillText(`${ch + 1}`, 11, gy + 3.5);
      // Arrow pointing right into graticule
      ctx.beginPath(); ctx.moveTo(25, gy - 5); ctx.lineTo(29, gy); ctx.lineTo(25, gy + 5); ctx.closePath();
      ctx.fillStyle = color; ctx.fill();
    }
    ctx.restore();
  }
}
