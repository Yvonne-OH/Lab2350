/**
 * Lab2350 — rotary knob control (Apple Pro Instrument).
 *
 * Upgrades a range/number input inside a `.knob` host into a physical-feeling
 * instrument knob: tick ring, scale arc, value arc, halo, two-layer cap and a
 * bright pointer. The original input is kept in the DOM (visually proxied) as
 * the single source of truth, so existing `input`/`change` bindings in main.js
 * and programmatic `.value` writes keep working unchanged.
 *
 * Interaction: vertical drag (Shift = fine), mouse wheel, arrow/page keys,
 * double-click resets to the initial value. Every interaction flashes a clear
 * blue active state on the knob, its arc, halo, pointer and readout.
 */

const registry = new Map(); // input id -> record
const SVG_NS = 'http://www.w3.org/2000/svg';

const ARC_START = 135;       // degrees, bottom-left
const ARC_SWEEP = 270;       // degrees, clockwise through the top
const CX = 44, CY = 44;      // viewBox 88×88
const ARC_R = 34;
const TICK_IN = 39;
const TICK_OUT = 42.5;
const HALO_R = 29;
const BODY_R = 25;
const CAP_R = 19;

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

/** Parse input.value safely — 0 must never fall through to the fallback (min can be negative). */
function readValue(input, fallback = 0) {
  const n = Number(input.value);
  return Number.isFinite(n) ? n : fallback;
}

function polar(r, deg) {
  const a = (deg * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
}

function arcPath(r, a0, a1) {
  const [x0, y0] = polar(r, a0);
  const [x1, y1] = polar(r, a1);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function decimalsFromStep(step) {
  const s = String(step);
  const i = s.indexOf('.');
  return i >= 0 ? Math.min(6, s.length - i - 1) : 0;
}

function formatValue(v, decimals, unit) {
  const n = decimals > 0 ? v.toFixed(decimals) : String(Math.round(v));
  if (!unit) return n;
  return (unit === '%' || unit === '°') ? `${n}${unit}` : `${n} ${unit}`;
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function buildSvg(host) {
  const svg = svgEl('svg', { viewBox: '0 0 88 88', 'aria-hidden': 'true', focusable: 'false' });

  // Soft blue halo that lights up while the knob is engaged.
  svg.appendChild(svgEl('circle', { class: 'knob-halo', cx: CX, cy: CY, r: HALO_R }));

  // Tick ring
  const ticks = svgEl('g', { class: 'knob-ticks' });
  for (let i = 0; i <= 20; i++) {
    const a = ARC_START + (ARC_SWEEP * i) / 20;
    const major = i % 5 === 0;
    const [x0, y0] = polar(TICK_IN, a);
    const [x1, y1] = polar(TICK_OUT, a);
    ticks.appendChild(svgEl('line', {
      class: major ? 'knob-tick major' : 'knob-tick',
      x1: x0.toFixed(2), y1: y0.toFixed(2), x2: x1.toFixed(2), y2: y1.toFixed(2),
    }));
  }
  svg.appendChild(ticks);

  // Scale track + value arc
  svg.appendChild(svgEl('path', { class: 'knob-track', d: arcPath(ARC_R, ARC_START, ARC_START + ARC_SWEEP) }));
  svg.appendChild(svgEl('path', { class: 'knob-arc', d: '' }));

  // Cap layers: outer ring, body, inner cap, center pin
  svg.appendChild(svgEl('circle', { class: 'knob-ring', cx: CX, cy: CY, r: BODY_R + 2.5 }));
  svg.appendChild(svgEl('circle', { class: 'knob-body', cx: CX, cy: CY, r: BODY_R }));
  svg.appendChild(svgEl('circle', { class: 'knob-cap', cx: CX, cy: CY, r: CAP_R }));
  svg.appendChild(svgEl('circle', { class: 'knob-pin', cx: CX, cy: CY, r: 2.4 }));

  // Pointer: bright radial needle with a tip dot
  const g = svgEl('g', { class: 'knob-pointer-wrap' });
  g.appendChild(svgEl('line', { class: 'knob-pointer', x1: CX + 7, y1: CY, x2: CX + CAP_R + 1, y2: CY }));
  g.appendChild(svgEl('circle', { class: 'knob-pointer-tip', cx: CX + CAP_R + 1, cy: CY, r: 2.3 }));
  svg.appendChild(g);

  host.insertBefore(svg, host.firstChild);
  return svg;
}

function upgradeKnob(host) {
  const input = host.querySelector('input');
  if (!input || registry.has(input.id)) return null;

  const min = Number(input.min ?? 0);
  const max = Number(input.max ?? 100);
  const rawStep = Number(input.step);
  const step = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : (max - min) / 100;
  const forcedDecimals = Number(host.dataset.decimals);
  const decimals = Number.isInteger(forcedDecimals) && forcedDecimals >= 0
    ? forcedDecimals : decimalsFromStep(step);
  const unit = host.dataset.unit || '';
  const name = host.dataset.label
    || host.closest('.knob-cell, .field-row')?.querySelector('.knob-name, label')?.textContent?.trim()
    || input.id;

  // Proxy the original input: kept in DOM, out of layout & tab order.
  input.classList.add('knob-proxy');
  input.setAttribute('tabindex', '-1');
  input.setAttribute('aria-hidden', 'true');

  // Readout: reuse an existing <output> inside the host, or create one.
  let readout = host.querySelector('output, .knob-readout');
  if (!readout) {
    readout = document.createElement('span');
    readout.className = 'knob-readout';
    host.appendChild(readout);
  }

  const svg = buildSvg(host);
  const arc = svg.querySelector('.knob-arc');
  const pointer = svg.querySelector('.knob-pointer-wrap');

  host.classList.add('knob');
  host.setAttribute('role', 'slider');
  host.setAttribute('tabindex', '0');
  host.setAttribute('aria-label', name);
  host.setAttribute('aria-orientation', 'vertical');
  host.setAttribute('aria-valuemin', String(min));
  host.setAttribute('aria-valuemax', String(max));

  const rec = {
    host, input, svg, arc, pointer, readout,
    min, max, step, decimals, unit,
    initial: readValue(input, min),
    changeTimer: 0,
    idleTimer: 0,
    dragging: false,
    sync: null,
  };

  function sync() {
    const v = clamp(readValue(input, min), min, max);
    const t = (v - min) / Math.max(1e-9, max - min);
    const end = ARC_START + ARC_SWEEP * t;
    arc.setAttribute('d', t <= 0.001 ? '' : arcPath(ARC_R, ARC_START, end));
    pointer.setAttribute('transform', `rotate(${(ARC_START + ARC_SWEEP * t).toFixed(2)} ${CX} ${CY})`);
    const text = formatValue(v, decimals, unit);
    readout.textContent = text;
    host.setAttribute('aria-valuenow', String(v));
    host.setAttribute('aria-valuetext', text);
    host.classList.toggle('at-min', t <= 0.001);
    host.classList.toggle('at-max', t >= 0.999);
  }

  /** Enter the bright active state; auto-dismiss for keyboard / wheel flashes. */
  function engage(linger = 0) {
    host.classList.add('active');
    host.closest('.knob-cell')?.classList.add('active');
    clearTimeout(rec.idleTimer);
    if (linger > 0) {
      rec.idleTimer = setTimeout(() => disengage(), linger);
    }
  }

  function disengage() {
    clearTimeout(rec.idleTimer);
    if (rec.dragging) return;
    host.classList.remove('active');
    host.closest('.knob-cell')?.classList.remove('active');
  }

  /** Brief scale pulse to make value changes visible at a glance. */
  function pulse() {
    host.classList.remove('bump');
    // Force a reflow so the CSS animation restarts on every change.
    void host.offsetWidth;
    host.classList.add('bump');
  }

  function commit(v) {
    let nv = Math.round((clamp(v, min, max) - min) / step) * step + min;
    nv = clamp(nv, min, max);
    // kill float noise from step arithmetic (0.30000000000000004 → "0.3")
    nv = Number(nv.toFixed(decimals + 2));
    if (readValue(input, min) === nv) { sync(); return; }
    input.value = String(nv);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    sync();
    pulse();
  }

  function commitEnd(immediate = false) {
    clearTimeout(rec.changeTimer);
    if (immediate) {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      rec.changeTimer = setTimeout(() => input.dispatchEvent(new Event('change', { bubbles: true })), 140);
    }
  }

  // ---- Pointer drag (vertical displacement) ----
  let drag = null;
  svg.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    engage(); // stay active until pointerup
    try { svg.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    drag = { y: e.clientY, v: readValue(input, min), moved: false, fine: e.shiftKey };
    rec.dragging = true;
    host.classList.add('dragging');
  });
  svg.addEventListener('pointermove', e => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    if (Math.abs(dy) > 2) drag.moved = true;
    const span = max - min;
    const div = (drag.fine || e.shiftKey) ? 1600 : 160; // full-scale over 160px (fine: 1600px)
    commit(drag.v + (dy / div) * span);
  });
  const endDrag = e => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    rec.dragging = false;
    host.classList.remove('dragging');
    try { svg.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (moved) commitEnd(true);
    // keep the highlight briefly after release so a click/drag is unmistakable
    engage(520);
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);

  // ---- Wheel ----
  host.addEventListener('wheel', e => {
    e.preventDefault();
    const mult = e.shiftKey ? 10 : 1;
    engage(650);
    commit(readValue(input, min) + (e.deltaY < 0 ? step : -step) * mult);
    commitEnd();
  }, { passive: false });

  // ---- Keyboard ----
  host.addEventListener('keydown', e => {
    const mult = e.shiftKey ? 10 : 1;
    const cur = readValue(input, min);
    switch (e.key) {
      case 'ArrowUp': case 'ArrowRight': engage(650); commit(cur + step * mult); break;
      case 'ArrowDown': case 'ArrowLeft': engage(650); commit(cur - step * mult); break;
      case 'PageUp': engage(650); commit(cur + step * 10 * mult); break;
      case 'PageDown': engage(650); commit(cur - step * 10 * mult); break;
      case 'Home': engage(650); commit(min); break;
      case 'End': engage(650); commit(max); break;
      case 'Enter': case ' ': engage(650); commitEnd(true); e.preventDefault(); return;
      default: return;
    }
    e.preventDefault();
    commitEnd();
  });

  host.addEventListener('blur', () => { host.classList.remove('focused'); disengage(); });

  // ---- Double-click resets ----
  host.addEventListener('dblclick', () => { engage(650); commit(rec.initial); commitEnd(true); });

  // External value writes that dispatch events resync the knob.
  input.addEventListener('input', sync);
  input.addEventListener('change', sync);

  registry.set(input.id, rec);
  rec.sync = sync;
  sync();
  return rec;
}

/** Upgrade every `.knob` host present in the document. */
export function initKnobs(root = document) {
  root.querySelectorAll('.knob').forEach(upgradeKnob);
}

/** Resync one knob after a programmatic `.value` write. */
export function syncKnob(input) {
  if (!input || !input.id) return;
  const rec = registry.get(input.id);
  if (rec && rec.sync) rec.sync();
}

/** Resync every registered knob. */
export function syncAllKnobs() {
  for (const id of registry.keys()) syncKnob(document.getElementById(id));
}
