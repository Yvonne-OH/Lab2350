/**
 * Min/Max envelope decimation: renders 1M+ samples into N pixel columns
 * in O(n) time while preserving glitches and sharp edges.
 */

/**
 * @param {Float32Array} src
 * @param {number} columns target pixel width
 * @returns {{min: Float32Array, max: Float32Array, first: Float32Array, last: Float32Array, columns: number}}
 */
export function decimateMinMax(src, columns) {
  const n = src.length;
  const cols = Math.max(1, Math.min(columns, n));
  const min = new Float32Array(cols);
  const max = new Float32Array(cols);
  const first = new Float32Array(cols);
  const last = new Float32Array(cols);
  if (n === 0) return { min, max, first, last, columns: cols };
  const step = n / cols;
  for (let c = 0; c < cols; c++) {
    const s = Math.floor(c * step);
    const e = Math.min(n, Math.max(s + 1, Math.floor((c + 1) * step)));
    let lo = src[s], hi = src[s];
    for (let i = s + 1; i < e; i++) {
      const v = src[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    min[c] = lo; max[c] = hi;
    first[c] = src[s]; last[c] = src[e - 1];
  }
  return { min, max, first, last, columns: cols };
}

/** Downsample a logic byte array to N columns using OR/AND edge-preserving buckets. */
export function decimateLogic(values, columns) {
  const n = values.length;
  const cols = Math.max(1, Math.min(columns, n));
  const orMask = new Uint8Array(cols);
  const andMask = new Uint8Array(cols).fill(0xff);
  const step = n / cols;
  for (let c = 0; c < cols; c++) {
    const s = Math.floor(c * step);
    const e = Math.min(n, Math.max(s + 1, Math.floor((c + 1) * step)));
    let o = 0, a = 0xff;
    for (let i = s; i < e; i++) { o |= values[i]; a &= values[i]; }
    orMask[c] = o; andMask[c] = a;
  }
  return { orMask, andMask, columns: cols };
}

/** Simple moving average for noise reduction (O(n), in-place friendly). */
export function movingAverage(src, window = 4) {
  const n = src.length;
  const out = new Float32Array(n);
  if (window <= 1) { out.set(src); return out; }
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += src[i];
    if (i >= window) sum -= src[i - window];
    out[i] = sum / Math.min(i + 1, window);
  }
  return out;
}
