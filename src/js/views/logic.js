/**
 * 12-channel (D0-D11) logic timing renderer with Saleae-style protocol decode bubbles,
 * channel label gutter, value bus readout and click-to-inspect packets.
 */
import { formatSI } from '../dsp/measure.js';

const X_DIVS = 10;
const PAD_L = 124;
const PAD_R = 16;
const PAD_T = 22;
const PAD_B = 30;
export const LOGIC_COLORS = [
  '#64d2ff', '#ff9f0a', '#30d158', '#ff6482',
  '#bf5af2', '#40c8e0', '#ffd60a', '#8e8e93',
  '#5e5ce6', '#ff375f', '#ac8e68', '#66d4cf',
];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

export class LogicView {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.cb = callbacks;
    this.width = 800;
    this.height = 420;
    this.dpr = 1;
    this.values = new Uint16Array(0);
    this.channelCount = 12;
    this.sampleRate = 10000000;
    this.timebase = 0.00033;
    this.horizOffset = 0;
    this.channelNames = ['UART TX', 'I²C SDA', 'I²C SCL', 'SPI SCLK', 'SPI MOSI', 'SPI MISO', 'SPI CS', 'PWM', 'LA D8', 'LA D9', 'LA D10', 'LA D11'];
    this.enabled = new Array(12).fill(true);
    this.packets = [];
    this.selectedPacket = -1;
    this.hoverPacket = -1;
    this.showBus = true;
    this.cursors = [0.18, 0.52];
    this.showCursors = true;
    this.dragMode = null;
    this.dragStart = null;
    this.hitBoxes = [];
    this.lastRenderMs = 0;
    this._bgCache = null;
    this._bindEvents();
    this.resize();
  }

  _bindEvents() {
    const c = this.canvas;
    c.addEventListener('wheel', e => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 0.8 : 1.25;
      this.timebase = clamp(this.timebase * factor, 1e-7, 10);
      this.cb.onTimebaseChange?.(this.timebase);
      this.render();
    }, { passive: false });

    c.addEventListener('dblclick', () => this.autofit());

    c.addEventListener('pointerdown', e => {
      const rect = c.getBoundingClientRect();
      const lx = e.clientX - rect.left - PAD_L;
      const x = lx / Math.max(1, rect.width - PAD_L - PAD_R);
      c.setPointerCapture(e.pointerId);
      for (let i = 0; i < this.hitBoxes.length; i++) {
        const b = this.hitBoxes[i];
        if (e.clientX - rect.left >= b.x && e.clientX - rect.left <= b.x + b.w &&
            e.clientY - rect.top >= b.y && e.clientY - rect.top <= b.y + b.h) {
          this.selectedPacket = b.index;
          this.cb.onSelectPacket?.(this.packets[b.index], b.index);
          this.render();
          return;
        }
      }
      if (this.showCursors) {
        const d0 = Math.abs(x - this.cursors[0]), d1 = Math.abs(x - this.cursors[1]);
        if (Math.min(d0, d1) < 0.03) {
          this.dragMode = d0 < d1 ? 'cursor0' : 'cursor1';
          return;
        }
      }
      this.dragMode = 'pan';
      this.dragStart = { x, offset: this.horizOffset };
    });

    c.addEventListener('pointermove', e => {
      const rect = c.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const x = (mx - PAD_L) / Math.max(1, rect.width - PAD_L - PAD_R);
      let hover = -1;
      for (let i = 0; i < this.hitBoxes.length; i++) {
        const b = this.hitBoxes[i];
        if (mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h) { hover = b.index; break; }
      }
      this.hoverPacket = hover;
      c.style.cursor = hover >= 0 ? 'pointer' : (this.dragMode ? 'grabbing' : 'crosshair');
      if (!this.dragMode) { if (hover !== this._lastHover) { this._lastHover = hover; this.render(); } return; }
      if (this.dragMode === 'cursor0' || this.dragMode === 'cursor1') {
        const i = this.dragMode === 'cursor0' ? 0 : 1;
        this.cursors[i] = clamp(x, 0.01, 0.99);
      } else if (this.dragMode === 'pan') {
        const total = this.values.length / this.sampleRate;
        const visible = this.timebase * X_DIVS;
        const maxOffset = Math.max(0, (total - visible) / (total || 1));
        this.horizOffset = clamp(this.dragStart.offset - (x - this.dragStart.x) * 0.6, 0, maxOffset);
      }
      this._emitCursorReadout();
      this.render();
    });

    const end = () => { this.dragMode = null; this.dragStart = null; };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  _emitCursorReadout() {
    const total = this.values.length / this.sampleRate;
    const visible = Math.min(this.timebase * X_DIVS, total || 1);
    const startSec = this.horizOffset * Math.max(0, total - visible);
    const tA = startSec + this.cursors[0] * visible;
    const tB = startSec + this.cursors[1] * visible;
    const n = this.values.length;
    const at = t => n ? this.values[clamp(Math.round(t * this.sampleRate), 0, n - 1)] : 0;
    const hexW = this.channelCount > 8 ? 3 : 2;
    const bus = `0x${(at((tA + tB) / 2) & ((1 << this.channelCount) - 1)).toString(16).toUpperCase().padStart(hexW, '0')}`;
    this.cb.onCursorChange?.({ dt: Math.abs(tB - tA), bus });
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.round(rect.width);
    this.height = Math.round(rect.height);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this._buildBackground();
    this.render();
  }

  _buildBackground() {
    const W = this.width, H = this.height;
    if (!W || !H) return;
    const off = document.createElement('canvas');
    off.width = W; off.height = H;
    const ctx = off.getContext('2d');
    const grad = ctx.createRadialGradient(W * 0.5, H * 0.4, 20, W * 0.5, H * 0.5, Math.max(W, H) * 0.8);
    grad.addColorStop(0, '#17171a');
    grad.addColorStop(1, '#101012');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    this._bgCache = off;
  }

  setData(values, sampleRate, channelCount = null) {
    this.values = values || new Uint16Array(0);
    if (channelCount) this.channelCount = clamp(channelCount, 1, 12);
    if (sampleRate) this.sampleRate = sampleRate;
    const total = this.values.length / this.sampleRate;
    this.timebase = total / X_DIVS || 0.00033;
    this.horizOffset = 0;
    this._emitCursorReadout();
    this.render();
  }

  setPackets(packets) {
    this.packets = packets || [];
    this.selectedPacket = -1;
    this.render();
  }

  setChannelNames(names) {
    this.channelNames = names.slice(0, 12);
    this.render();
  }

  autofit() {
    const total = this.values.length / this.sampleRate;
    if (total > 0) this.timebase = total / X_DIVS;
    this.horizOffset = 0;
    this.render();
  }

  selectPacket(index, scrollIntoView = true) {
    if (index < 0 || index >= this.packets.length) return;
    const p = this.packets[index];
    const total = this.values.length / this.sampleRate;
    if (total > 0 && scrollIntoView) {
      const visible = this.timebase * X_DIVS;
      const tMid = (p.start / this.sampleRate);
      if (visible < total) {
        const targetStart = clamp(tMid - visible / 2, 0, total - visible);
        this.horizOffset = targetStart / Math.max(total - visible, 1e-12);
      }
    }
    this.selectedPacket = index;
    this.render();
  }

  _packetChannel(packet) {
    const type = typeof packet === 'string' ? packet : packet.type;
    if (type.startsWith('UART')) return 0;   // bubbles under D0 UART TX
    if (type.includes('START') || type.includes('STOP')) return 2; // S/P markers under SCL
    if (type.startsWith('I2C')) return 1;    // I²C data under SDA
    if (type === 'SPI CS') return -1;        // CS events skipped (visual noise)
    if (type.startsWith('SPI')) return 4;    // SPI data under MOSI
    if (typeof packet === 'object' && Number.isInteger(packet.channel)) {
      return clamp(packet.channel, 0, this.channelCount - 1);
    }
    return 0;
  }

  _rgba(hex, a) {
    const v = parseInt(hex.slice(1), 16);
    return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${a})`;
  }

  _typeColor(type, idx) {
    if (type.includes('START')) return '#30d158';
    if (type.includes('STOP') || type === 'SPI CS') return '#ff9f0a';
    if (type.includes('ADDR')) return '#bf5af2';
    if (type.startsWith('SPI')) return '#ff6482';
    if (type.startsWith('CAN')) return '#ff9f0a';
    if (type.startsWith('LIN')) return '#30d158';
    if (type.startsWith('1W')) return '#bf5af2';
    if (type.startsWith('I2S')) return '#64d2ff';
    if (type.startsWith('PS2')) return '#ff6482';
    if (type.startsWith('PWM')) return '#ffd60a';
    if (type.startsWith('MANCHESTER')) return '#40c8e0';
    return idx % 2 === 0 ? '#64d2ff' : '#40c8e0';
  }

  render() {
    const t0 = performance.now();
    const ctx = this.ctx;
    const W = this.width, H = this.height;
    if (!W || !H) return;
    if (!this._bgCache) this._buildBackground();
    if (this._bgCache) ctx.drawImage(this._bgCache, 0, 0, W, H);
    else { ctx.fillStyle = '#111113'; ctx.fillRect(0, 0, W, H); }

    const pw = W - PAD_L - PAD_R;
    const ph = H - PAD_T - PAD_B;
    const total = this.values.length / this.sampleRate;
    const visible = Math.min(this.timebase * X_DIVS, total || this.timebase * X_DIVS);
    const startSec = this.horizOffset * Math.max(0, total - visible);
    const startIdx = startSec * this.sampleRate;
    const endIdx = (startSec + visible) * this.sampleRate;
    const samplesPerPx = (endIdx - startIdx) / pw;

    // Vertical grid lines
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= X_DIVS; i++) {
      const x = Math.round(PAD_L + i * (pw / X_DIVS)) + 0.5;
      ctx.moveTo(x, PAD_T); ctx.lineTo(x, PAD_T + ph);
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.075)';
    ctx.stroke();

    const chCount = this.channelCount || 12;
    const rowH = ph / chCount;
    const laneH = chCount > 8 ? 13 : 18; // dedicated decode-bubble lane at the bottom of each row
    const traceSpan = Math.max(10, rowH - laneH - 2);
    const trackH = traceSpan * 0.55;
    const lowOffset = traceSpan * 0.84;
    const highOffset = lowOffset - trackH;
    const n = this.values.length;
    this.hitBoxes = [];

    // Waveforms
    for (let ch = 0; ch < chCount; ch++) {
      const baseY = PAD_T + ch * rowH;
      // Row separator
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
      ctx.beginPath(); ctx.moveTo(PAD_L, baseY + rowH); ctx.lineTo(W - PAD_R, baseY + rowH); ctx.stroke();

      if (!this.enabled[ch] || !n) continue;
      const color = LOGIC_COLORS[ch];
      const bit = 1 << ch;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.6;
      ctx.lineJoin = 'miter';

      // Column-based rendering: crisp edges for sparse regions, translucent
      // "high-activity" bands for dense regions (Saleae compressed style).
      const yFor = lvl => baseY + (lvl ? highOffset : lowOffset);
      const colCount = Math.max(1, Math.floor(pw));
      const colSpan = (endIdx - startIdx) / colCount;
      const bands = [];
      ctx.save();
      ctx.beginPath();
      let runLvl = null;
      for (let c = 0; c < colCount; c++) {
        const sA = startIdx + c * colSpan;
        const a = clamp(Math.floor(sA), 0, n - 1);
        const b = clamp(Math.ceil(sA + colSpan), a + 1, n);
        let trans = 0;
        let cur = (this.values[a] & bit) ? 1 : 0;
        const first = cur;
        const step = Math.max(1, Math.floor((b - a) / 512));
        for (let i = a + step; i < b; i += step) {
          const l = (this.values[i] & bit) ? 1 : 0;
          if (l !== cur) { trans++; cur = l; }
        }
        const last = (this.values[b - 1] & bit) ? 1 : 0;
        const x = PAD_L + c;
        if (trans <= 1) {
          if (runLvl === null) ctx.moveTo(x + 0.5, yFor(first));
          else if (first !== runLvl) ctx.lineTo(x + 0.5, yFor(runLvl));
          ctx.lineTo(x + 1.5, yFor(last));
          runLvl = last;
        } else {
          if (runLvl !== null) { ctx.lineTo(x + 0.5, yFor(runLvl)); runLvl = null; }
          bands.push(x);
        }
      }
      if (runLvl !== null) ctx.lineTo(PAD_L + colCount, yFor(runLvl));
      ctx.globalAlpha = 0.16; ctx.lineWidth = 4.5; ctx.stroke();
      ctx.globalAlpha = 1; ctx.lineWidth = 1.55; ctx.stroke();
      if (bands.length) {
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.42;
        for (const x of bands) ctx.fillRect(x, yFor(1), 1.2, lowOffset - highOffset);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    }

    // Protocol bubbles — dedicated lane under each decoder row (Saleae style)
    if (this.packets.length) {
      ctx.save();
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      const lastRight = new Array(chCount).fill(-Infinity);
      for (let idx = 0; idx < this.packets.length; idx++) {
        const p = this.packets[idx];
        const ch = this._packetChannel(p);
        if (ch < 0) continue;
        const x0 = PAD_L + (p.start - startIdx) * (pw / (endIdx - startIdx));
        const x1 = PAD_L + (p.end - startIdx) * (pw / (endIdx - startIdx));
        if (x1 < PAD_L - 60 || x0 > W - PAD_R) continue;
        let label;
        if (p.type.includes('START')) label = 'S';
        else if (p.type.includes('STOP')) label = 'P';
        else label = (p.hex || p.text || '').slice(0, 10);
        const isNarrow = label === 'S' || label === 'P';
        const bw = isNarrow ? 20 : Math.max(24, ctx.measureText(label).width + 12);
        const bx = isNarrow ? clamp(x0 - 5, PAD_L + 1, W - PAD_R - bw - 1)
          : clamp(Math.max(PAD_L + 1, x0 - 2), PAD_L + 1, W - PAD_R - bw - 1);
        if (bx < lastRight[ch] + 3) continue;
        if (bx + bw > W - PAD_R - 2) continue;
        lastRight[ch] = bx + bw;
        const laneY = PAD_T + ch * rowH + rowH - laneH;
        const bh = laneH - 3;
        const selected = idx === this.selectedPacket;
        const hovered = idx === this.hoverPacket;
        const tc = this._typeColor(p.type, idx);
        ctx.beginPath();
        roundRect(ctx, bx, laneY, bw, bh, 4);
        if (selected || hovered) {
          ctx.shadowColor = tc; ctx.shadowBlur = 10;
          ctx.fillStyle = tc;
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#0b1220';
        } else {
          ctx.fillStyle = this._rgba(tc, 0.16);
          ctx.fill();
          ctx.strokeStyle = this._rgba(tc, 0.85);
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = this._rgba(tc, 0.95);
        }
        ctx.fillText(label, bx + bw / 2, laneY + bh / 2 + 3.5);
        this.hitBoxes.push({ x: bx, y: laneY, w: bw, h: bh, index: idx });
      }
      ctx.restore();
    }

    // Time ruler labels
    ctx.save();
    ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(220, 224, 235, 0.54)';
    for (let i = 0; i <= X_DIVS; i++) {
      const t = startSec + i * (visible / X_DIVS);
      const x = PAD_L + i * (pw / X_DIVS);
      if (i === 0) { ctx.textAlign = 'left'; ctx.fillText(formatSI(t, 's', 2), PAD_L, H - 9); }
      else if (i === X_DIVS) { ctx.textAlign = 'right'; ctx.fillText(formatSI(t, 's', 2), W - PAD_R, H - 9); }
      else { ctx.textAlign = 'center'; ctx.fillText(formatSI(t, 's', 2), x, H - 9); }
    }
    ctx.restore();

    // Cursors
    if (this.showCursors) {
      for (let i = 0; i < 2; i++) {
        const x = PAD_L + this.cursors[i] * pw;
        ctx.save();
        ctx.setLineDash([3, 4]);
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.75)';
        ctx.beginPath(); ctx.moveTo(x, PAD_T - 6); ctx.lineTo(x, PAD_T + ph); ctx.stroke();
        ctx.restore();
        ctx.fillStyle = '#7dd3fc';
        roundRect(ctx, x - 9, 3, 20, 14, 4); ctx.fill();
        ctx.fillStyle = '#111113'; ctx.font = '700 9px ui-monospace, monospace';
        ctx.textAlign = 'left'; ctx.fillText(`A${i + 1}`, x - 6, 13);
      }
    }

    // Channel label gutter
    this._drawGutter(ctx, base => base, rowH);
    this.lastRenderMs = performance.now() - t0;
  }

  _drawGutter(ctx, _fn, rowH) {
    const chCount = this.channelCount || 12;
    ctx.save();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#17171a';
    ctx.fillRect(0, 0, PAD_L - 6, this.height);
    const compact = chCount > 8;
    const pillH = compact ? 15 : 18;
    const pillYOff = Math.max(2, Math.round((rowH - pillH) / 2));
    for (let ch = 0; ch < chCount; ch++) {
      const y = PAD_T + ch * rowH;
      const color = LOGIC_COLORS[ch % LOGIC_COLORS.length];
      const pillW = ch >= 10 ? 27 : 24;
      ctx.fillStyle = color;
      roundRect(ctx, 8, y + pillYOff, pillW, pillH, 5); ctx.fill();
      ctx.fillStyle = '#111113';
      ctx.font = compact ? '700 9.5px ui-monospace, monospace' : '700 10px ui-monospace, monospace';
      ctx.fillText(`D${ch}`, 12, y + pillYOff + pillH - 4);
      ctx.fillStyle = this.enabled[ch] ? '#e8eefc' : 'rgba(200,210,230,0.4)';
      ctx.font = compact ? '500 10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif' : '500 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      const name = (this.channelNames[ch] || `D${ch}`).slice(0, 8);
      ctx.fillText(name, 40, y + pillYOff + pillH - 4);
      // Current level dot at cursor A1
      if (this.values.length) {
        const total = this.values.length / this.sampleRate;
        const visible = Math.min(this.timebase * X_DIVS, total || 1);
        const startSec = this.horizOffset * Math.max(0, total - visible);
        const idx = clamp(Math.round((startSec + this.cursors[0] * visible) * this.sampleRate), 0, this.values.length - 1);
        const high = !!(this.values[idx] & (1 << ch));
        ctx.fillStyle = high ? color : 'rgba(140,160,190,0.28)';
        ctx.beginPath(); ctx.arc(PAD_L - 16, y + pillYOff + pillH / 2, 2.8, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
  }
}
