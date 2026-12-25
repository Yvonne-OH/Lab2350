/**
 * Oscilloscope automatic measurements (single channel, uniform sample rate).
 */

export function measureChannel(data, sampleRate, triggerLevel = 0) {
  const n = data.length;
  if (!n) return null;
  let min = Infinity, max = -Infinity, sum = 0, sumSq = 0;
  for (let i = 0; i < n; i++) {
    const v = data[i];
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
    sumSq += v * v;
  }
  const mean = sum / n;
  const rms = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  const vpp = max - min;

  // Frequency / period via hysteresis Schmitt crossing around mid-level
  const mid = (max + min) / 2;
  const hyst = Math.max(vpp * 0.08, 0.005);
  const crossings = [];
  let state = data[0] > mid ? 1 : 0;
  for (let i = 1; i < n; i++) {
    const v = data[i];
    if (state === 0 && v > mid + hyst) { crossings.push({ i, edge: 1 }); state = 1; }
    else if (state === 1 && v < mid - hyst) { crossings.push({ i, edge: 0 }); state = 0; }
  }
  const rising = crossings.filter(c => c.edge === 1);
  let frequency = null, period = null, duty = null, riseTime = null;
  if (rising.length >= 2) {
    const periods = [];
    for (let i = 1; i < rising.length; i++) periods.push(rising[i].i - rising[i - 1].i);
    const avgPeriodSamples = periods.reduce((a, b) => a + b, 0) / periods.length;
    period = avgPeriodSamples / sampleRate;
    frequency = 1 / period;
    // Duty: fraction of time above mid over whole periods
    let highSamples = 0, counted = 0;
    for (let k = 1; k < rising.length; k++) {
      const s = rising[k - 1].i, e = rising[k].i;
      for (let i = s; i < e; i++) if (data[i] > mid) highSamples++;
      counted += e - s;
    }
    if (counted) duty = highSamples / counted;
    // Rise time: 10% → 90% of first clean rising edge
    const lo = min + vpp * 0.1, hi = min + vpp * 0.9;
    for (let k = 1; k < rising.length; k++) {
      const start = rising[k - 1].i;
      let i10 = -1, i90 = -1;
      for (let i = Math.max(0, start - 2); i < Math.min(n, rising[k].i + 4); i++) {
        if (i10 < 0 && data[i] >= lo) i10 = i;
        if (i10 >= 0 && data[i] >= hi) { i90 = i; break; }
      }
      if (i10 >= 0 && i90 > i10) { riseTime = (i90 - i10) / sampleRate; break; }
    }
  }
  return {
    min, max, mean, rms, vpp, frequency, period, duty, riseTime,
    triggerLevel,
  };
}

/** Format engineering units (Hz, V, s) with SI prefixes. */
export function formatSI(value, unit, digits = 3) {
  if (value == null || !Number.isFinite(value)) return '—';
  const prefixes = [
    [-12, 'p'], [-9, 'n'], [-6, 'µ'], [-3, 'm'],
    [0, ''], [3, 'k'], [6, 'M'], [9, 'G'],
  ];
  const abs = Math.abs(value);
  if (abs === 0) return `0 ${unit}`;
  let chosen = prefixes[0];
  for (const p of prefixes) if (abs >= 10 ** p[0]) chosen = p;
  const scaled = value / (10 ** chosen[0]);
  let s = Math.abs(scaled) >= 100 ? scaled.toFixed(1) : scaled.toFixed(digits);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return `${s} ${chosen[1]}${unit}`;
}

export function formatVoltage(v, digits = 3) {
  if (v == null || !Number.isFinite(v)) return '—';
  if (Math.abs(v) < Math.pow(10, -digits) / 2) v = 0;
  return `${v.toFixed(digits)} V`;
}
