/**
 * ESP32 spectrum analyzer renderer — Apple Pro instrument aesthetic.
 * Trace + peak hold + waterfall spectrogram, O(binCount) per frame.
 */
import { formatSI } from '../dsp/measure.js';

const PAD_L = 58;
const PAD_R = 16;
const PAD_T = 18;
const PAD_B = 28;
const WF_GUTTER = 58;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Restrained thermal color ramp for waterfall: charcoal → indigo → cyan → amber → white. */
const HEAT = (() => {
  const stops = [
    [0.00, 17, 17, 19], [0.18, 30, 32, 56], [0.38, 42, 88, 140],
    [0.58, 64, 178, 214], [0.76, 255, 176, 64], [0.92, 255, 226, 150], [1.00, 255, 250, 236],
  ];
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const a = stops[k], b = stops[k + 1];
    const u = clamp((t - a[0]) / (b[0] - a[0] || 1), 0, 1);
    lut[i * 3] = Math.round(a[1] + (b[1] - a[1]) * u);
    lut[i * 3 + 1] = Math.round(a[2] + (b[2] - a[2]) * u);
    lut[i * 3 + 2] = Math.round(a[3] + (b[3] - a[3]) * u);
  }
  return lut;
})();

export class SpectrumView {
  constructor(canvas, waterfall, callbacks = {}) {
    this.canvas = canvas;
    this.waterfallCanvas = waterfall;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.wfCtx = waterfall.getContext('2d', { alpha: false });
    this.cb = callbacks;

    this.bins = new Float32Array(0);
    this.peakHold = new Float32Array(0);
    this.centerHz = 2440e6;
    this.spanHz = 100e6;
    this.rbwHz = 100e3;
    this.refLevelDbm = -20;
    this.attenuationDb = 0;
    this.sweepTimeMs = 20;
    this.markerHz = 2437e6;
    this.showPeakHold = true;
    this.showWaterfall = true;
    this.showMarkers = true;
    this.width = 800;
    this.height = 300;
    this.wfWidth = 800;
    this.wfHeight = 132;
    this.dpr = 1;
    this.wfRows = [];
    this.lastRenderMs = 0;
    this.dragMode = null;
    this.dragStart = null;

    this._bindEvents();
    this.resize();
  }

  _bindEvents() {
    const c = this.canvas;
    c.addEventListener('wheel', e => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 0.8 : 1.25;
      this.setSpan(this.spanHz * factor);
      this.cb.onConfigChange?.(this.getConfig());
    }, { passive: false });

    c.addEventListener('dblclick', () => {
      this.setCenter(2440e6);
      this.setSpan(100e6);
      this.cb.onConfigChange?.(this.getConfig());
    });

    c.addEventListener('pointerdown', e => {
      const rect = c.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      c.setPointerCapture(e.pointerId);
      if (this.showMarkers && y > PAD_T && y < rect.height - PAD_B) {
        this.setMarker(this._xToFreq(x, rect.width));
        this.cb.onMarkerChange?.(this.markerHz);
      }
      this.dragMode = 'pan';
      this.dragStart = { x, center: this.centerHz, width: rect.width };
    });

    c.addEventListener('pointermove', e => {
      if (!this.dragMode) return;
      const rect = c.getBoundingClientRect();
      const dx = e.clientX - rect.left - this.dragStart.x;
      const hzPerPx = this.spanHz / Math.max(1, rect.width - PAD_L - PAD_R);
      this.setCenter(this.dragStart.center - dx * hzPerPx);
      this.cb.onConfigChange?.(this.getConfig());
    });

    const end = () => { this.dragMode = null; this.dragStart = null; };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width && rect.height) {
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.width = Math.round(rect.width);
      this.height = Math.round(rect.height);
      this.canvas.width = Math.round(this.width * this.dpr);
      this.canvas.height = Math.round(this.height * this.dpr);
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
    const wf = this.waterfallCanvas.getBoundingClientRect();
    if (wf.width && wf.height) {
      this.wfWidth = Math.round(wf.width);
      this.wfHeight = Math.round(wf.height);
      this.waterfallCanvas.width = Math.round(this.wfWidth * this.dpr);
      this.waterfallCanvas.height = Math.round(this.wfHeight * this.dpr);
      this.wfCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
    this.render();
  }

  getConfig() {
    return { centerHz: this.centerHz, spanHz: this.spanHz, rbwHz: this.rbwHz };
  }

  setCenter(hz) {
    this.centerHz = clamp(hz, 2400e6, 2480e6);
    this.render();
  }

  setSpan(hz) {
    this.spanHz = clamp(hz, 10e6, 100e6);
    this.render();
  }

  setMarker(hz) {
    this.markerHz = clamp(hz, this.centerHz - this.spanHz / 2, this.centerHz + this.spanHz / 2);
    this.render();
  }

  clearWaterfall() {
    this.wfRows = [];
    this.renderWaterfall();
  }

  _xToFreq(x, width = this.width) {
    const pw = width - PAD_L - PAD_R;
    return this.centerHz - this.spanHz / 2 + clamp((x - PAD_L) / pw, 0, 1) * this.spanHz;
  }

  _freqToX(f, pw) {
    return PAD_L + ((f - (this.centerHz - this.spanHz / 2)) / this.spanHz) * pw;
  }

  _dbmToY(dbm, ph) {
    return PAD_T + ((this.refLevelDbm - dbm) / 80) * ph;
  }

  /**
   * Display-level Catmull-Rom smoothing: densifies a trace array into a
   * C1-continuous point list (dBm values) without shifting peaks.
   */
  _smoothTrace(arr, perSeg = 6) {
    const n = arr.length;
    if (n < 3) return arr;
    const out = new Float32Array((n - 1) * perSeg + 1);
    for (let i = 0; i < n - 1; i++) {
      const p0 = arr[Math.max(0, i - 1)];
      const p1 = arr[i];
      const p2 = arr[i + 1];
      const p3 = arr[Math.min(n - 1, i + 2)];
      for (let k = 0; k < perSeg; k++) {
        const t = k / perSeg;
        const t2 = t * t, t3 = t2 * t;
        out[i * perSeg + k] =
          0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
      }
    }
    out[out.length - 1] = arr[n - 1];
    return out;
  }

  setData(frame) {
    const bins = frame.bins;
    this.bins = bins;
    this.centerHz = frame.centerHz;
    this.spanHz = frame.spanHz;
    this.rbwHz = frame.rbwHz;
    this.refLevelDbm = frame.refLevelDbm;
    this.attenuationDb = frame.attenuationDb;
    if (this.peakHold.length !== bins.length) this.peakHold = new Float32Array(bins.length).fill(-140);
    for (let i = 0; i < bins.length; i++) {
      if(!Number.isFinite(bins[i])){this.peakHold[i]=NaN;continue;}
      if (!Number.isFinite(this.peakHold[i])||bins[i] > this.peakHold[i]) this.peakHold[i] = bins[i];
      else this.peakHold[i] = Math.max(bins[i], this.peakHold[i] - 0.35); // slow decay
    }
    if (this.showWaterfall) {
      this.wfRows.push(bins);
      const maxRows = Math.max(12, Math.ceil(this.wfHeight / 2));
      if (this.wfRows.length > maxRows) this.wfRows.shift();
    }
    this.render();
  }

  /** Compute key RF metrics from the live trace. */
  metrics() {
    const bins = this.bins;
    const n = bins.length;
    if (!n) return null;
    const df = this.spanHz / (n - 1);
    const f0 = this.centerHz - this.spanHz / 2;
    let maxVal = -Infinity, maxIdx = 0;
    for (let i = 0; i < n; i++) if (bins[i] > maxVal) { maxVal = bins[i]; maxIdx = i; }
    const sorted = Array.from(bins).filter(Number.isFinite).sort((a, b) => a - b);
    if(!sorted.length)return null;
    const noiseFloor = sorted[Math.floor(sorted.length * 0.10)];
    const threshold = noiseFloor + 10;
    let occupied = 0;
    for (let i = 0; i < n; i++) if (bins[i] > threshold) occupied += df;
    return {
      peakFreqHz: f0 + maxIdx * df,
      peakPowerDbm: maxVal,
      noiseFloorDbm: noiseFloor,
      snrDb: maxVal - noiseFloor,
      obwHz: occupied,
      sweepTimeMs: this.sweepTimeMs,
      markerDbm: this.markerAt(this.markerHz),
    };
  }

  markerAt(hz) {
    const n = this.bins.length;
    if (!n) return null;
    const f0 = this.centerHz - this.spanHz / 2;
    const idx = clamp(Math.round((hz - f0) / (this.spanHz / (n - 1))), 0, n - 1);
    return Number.isFinite(this.bins[idx])?this.bins[idx]:null;
  }

  /** Detect distinct local maxima above noise floor + 8 dB. */
  findPeaks() {
    const bins = this.bins, n = bins.length;
    if (!n) return [];
    const df = this.spanHz / (n - 1);
    const f0 = this.centerHz - this.spanHz / 2;
    const sorted = Array.from(bins).filter(Number.isFinite).sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.10)];
    const raw = [];
    for (let i = 1; i < n - 1; i++) {
      if (bins[i] > bins[i - 1] && bins[i] >= bins[i + 1] && bins[i] > floor + 8) {
        raw.push({ freqHz: f0 + i * df, powerDbm: bins[i] });
      }
    }
    raw.sort((a, b) => b.powerDbm - a.powerDbm);
    const out = [];
    for (const pk of raw) {
      if (out.some(o => Math.abs(o.freqHz - pk.freqHz) < 2e6)) continue;
      out.push(pk);
      if (out.length >= 6) break;
    }
    return out;
  }

  render() {
    const t0 = performance.now();
    const ctx = this.ctx;
    const W = this.width, H = this.height;
    if (!W || !H) return;
    ctx.fillStyle = '#111113';
    ctx.fillRect(0, 0, W, H);

    const pw = W - PAD_L - PAD_R;
    const ph = H - PAD_T - PAD_B;
    const f0 = this.centerHz - this.spanHz / 2;
    const df = this.spanHz / Math.max(1, W - PAD_L - PAD_R);

    this._grid(ctx, pw, ph, f0, df);

    const n = this.bins.length;
    if(n>1&&!this.rbwHz){
      for(let i=0;i<n;i++){
        if(!Number.isFinite(this.bins[i]))continue;
        const x=PAD_L+i*pw/(n-1),y=this._dbmToY(this.bins[i],ph);
        ctx.fillStyle='#7ddcff';
        ctx.fillRect(x-2,y,4,Math.max(1,PAD_T+ph-y));
        if(this.showPeakHold){ctx.fillStyle='#ffb84d';ctx.fillRect(x-3,this._dbmToY(this.peakHold[i],ph),6,2);}
      }
    }else if (n > 1) {
      // Smoothed traces (Catmull-Rom over the raw bins; peaks stay honest).
      const liveS = this._smoothTrace(this.bins, 6);
      const liveStep = (n - 1) / (liveS.length - 1);
      const peakHoldS = this.showPeakHold ? this._smoothTrace(this.peakHold, 6) : null;

      // Restrained area fill under the live trace
      ctx.save();
      ctx.beginPath();
      ctx.rect(PAD_L, PAD_T, pw, ph);
      ctx.clip();
      ctx.beginPath();
      const m = liveS.length;
      for (let x = 0; x < m; x++) {
        const binPos = x * liveStep;
        const binFreq = f0 + binPos * (this.spanHz / (n - 1));
        const px = this._freqToX(binFreq, pw) - PAD_L;
        const py = this._dbmToY(liveS[x], ph) - PAD_T;
        if (x === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.lineTo(pw, ph);
      ctx.lineTo(0, ph);
      ctx.closePath();
      const fill = ctx.createLinearGradient(0, 0, 0, ph);
      fill.addColorStop(0, 'rgba(100, 210, 255, 0.16)');
      fill.addColorStop(0.55, 'rgba(100, 210, 255, 0.05)');
      fill.addColorStop(1, 'rgba(100, 210, 255, 0.006)');
      ctx.fillStyle = fill;
      ctx.fill();

      // Peak-hold trace (thin amber, dashed)
      if (peakHoldS) {
        ctx.beginPath();
        const mm = peakHoldS.length;
        const pkStep = (n - 1) / (mm - 1);
        for (let x = 0; x < mm; x++) {
          const binFreq = f0 + x * pkStep * (this.spanHz / (n - 1));
          const px = this._freqToX(binFreq, pw) - PAD_L;
          const py = this._dbmToY(peakHoldS[x], ph) - PAD_T;
          if (x === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = 'rgba(255, 176, 64, 0.55)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Live trace: soft glow pass + crisp core, round joins for silk feel
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let x = 0; x < m; x++) {
        const binFreq = f0 + x * liveStep * (this.spanHz / (n - 1));
        const px = this._freqToX(binFreq, pw) - PAD_L;
        const py = this._dbmToY(liveS[x], ph) - PAD_T;
        if (x === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = 'rgba(100, 210, 255, 0.16)';
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(100, 210, 255, 0.32)';
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = '#7ddcff';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Peak tags
      if (this.showMarkers) {
        const peaks = this.findPeaks().slice(0, 3);
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'center';
        for (const pk of peaks) {
          const x = this._freqToX(pk.freqHz, pw);
          if (x < PAD_L + 24 || x > W - PAD_R - 24) continue;
          const y = this._dbmToY(pk.powerDbm, ph);
          if (y < PAD_T + 26) continue;
          const label = `${(pk.freqHz / 1e6).toFixed(0)}`;
          const tw = ctx.measureText(label).width + 10;
          ctx.fillStyle = 'rgba(28, 28, 32, 0.9)';
          ctx.strokeStyle = 'rgba(255, 159, 10, 0.55)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(x - tw / 2, y - 20, tw, 15, 3);
          ctx.fill(); ctx.stroke();
          ctx.fillStyle = '#ffb84d';
          ctx.fillText(label, x, y - 9.5);
        }
      }
      ctx.restore();

      // Marker M1
      if (this.showMarkers) {
        const mx = this._freqToX(this.markerHz, pw);
        const my = this._dbmToY(this.markerAt(this.markerHz) ?? -100, ph);
        ctx.save();
        ctx.strokeStyle = 'rgba(245, 245, 247, 0.42)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 4]);
        ctx.beginPath(); ctx.moveTo(mx, PAD_T); ctx.lineTo(mx, PAD_T + ph); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#f5f5f7';
        ctx.beginPath(); ctx.arc(mx, my, 3, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
    }
    this.renderWaterfall();
    this.lastRenderMs = performance.now() - t0;
  }

  _grid(ctx, pw, ph, f0, df) {
    ctx.save();
    ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(220, 224, 235, 0.52)';
    ctx.lineWidth = 1;
    // Horizontal dBm lines, 10 dB/div, 8 divisions (80 dB span)
    for (let j = 0; j <= 8; j++) {
      const y = Math.round(PAD_T + j * (ph / 8)) + 0.5;
      ctx.strokeStyle = j === 0 || j === 8 ? 'rgba(255,255,255,0.15)' : 'rgba(255,255,255,0.07)';
      ctx.beginPath(); ctx.moveTo(PAD_L, y); ctx.lineTo(PAD_L + pw, y); ctx.stroke();
      const dbm = this.refLevelDbm - j * 10;
      ctx.textAlign = 'right';
      ctx.fillText(`${dbm}`, PAD_L - 8, y + 3.5);
    }
    // Vertical frequency lines
    for (let i = 0; i <= 10; i++) {
      const x = Math.round(PAD_L + i * (pw / 10)) + 0.5;
      ctx.strokeStyle = i === 0 || i === 10 ? 'rgba(255,255,255,0.15)' : 'rgba(255,255,255,0.07)';
      ctx.beginPath(); ctx.moveTo(x, PAD_T); ctx.lineTo(x, PAD_T + ph); ctx.stroke();
      const hz = f0 + i * this.spanHz / 10;
      const label = formatSI(hz, 'Hz', 3);
      if (i === 0) { ctx.textAlign = 'left'; ctx.fillText(label, PAD_L, PAD_T + ph + 17); }
      else if (i === 10) { ctx.textAlign = 'right'; ctx.fillText(label, PAD_L + pw, PAD_T + ph + 17); }
      else { ctx.textAlign = 'center'; ctx.fillText(label, x, PAD_T + ph + 17); }
    }
    // dBm unit label
    ctx.fillStyle = 'rgba(220, 224, 235, 0.36)';
    ctx.textAlign = 'right';
    ctx.fillText('dBm', PAD_L - 8, PAD_T - 5);
    void df;
    ctx.restore();
  }

  renderWaterfall() {
    const ctx = this.wfCtx;
    const W = this.wfWidth, H = this.wfHeight;
    if (!W || !H) return;
    ctx.fillStyle = '#111113';
    ctx.fillRect(0, 0, W, H);
    const pw = W - WF_GUTTER - PAD_R;
    const rows = this.wfRows;
    if (!rows.length) return;
    const rowH = Math.max(1, Math.ceil(H / Math.max(rows.length, 12)));
    const lo = this.refLevelDbm - 80, hi = this.refLevelDbm;
    for (let r = 0; r < rows.length; r++) {
      const bins = rows[r];
      const y = H - (rows.length - r) * rowH;
      if (y < 0 || y > H) continue;
      const step = pw / bins.length;
      for (let i = 0; i < bins.length; i++) {
        if(!Number.isFinite(bins[i]))continue;
        const t = clamp((bins[i] - lo) / (hi - lo), 0, 1);
        const ci = Math.round(t * 255) * 3;
        ctx.fillStyle = `rgb(${HEAT[ci]},${HEAT[ci + 1]},${HEAT[ci + 2]})`;
        ctx.fillRect(WF_GUTTER + i * step, y, Math.ceil(step) + 0.5, rowH);
      }
    }
    // Frequency ticks in left gutter of waterfall
    ctx.save();
    ctx.fillStyle = '#17171a';
    ctx.fillRect(0, 0, WF_GUTTER - 4, H);
    ctx.fillStyle = 'rgba(17, 17, 19, 0.82)';
    ctx.fillRect(0, H - 18, W, 18);
    ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(220, 224, 235, 0.62)';
    const f0 = this.centerHz - this.spanHz / 2;
    for (let i = 0; i <= 4; i++) {
      const hz = f0 + i * this.spanHz / 4;
      const x = WF_GUTTER + i * (pw / 4);
      if (i === 0) { ctx.textAlign = 'left'; ctx.fillText(formatSI(hz, 'Hz', 3), WF_GUTTER + 4, H - 5); }
      else if (i === 4) { ctx.textAlign = 'right'; ctx.fillText(formatSI(hz, 'Hz', 3), W - PAD_R, H - 5); }
      else { ctx.textAlign = 'center'; ctx.fillText(formatSI(hz, 'Hz', 3), x, H - 5); }
    }
    ctx.restore();
  }
}
