/**
 * Analytic waveform synthesis for the signal-generator live preview
 * (mirrors the RP2350 DDS output for instant, allocation-free redraw).
 */
import { WAVEFORM } from '../protocol/constants.js';

export function synthPoint(cfg, t, arbTable = null, noiseSeed = 0) {
  const { waveform, frequencyHz = 1000, amplitudeVpp = 3.3, offsetV = 0, phaseDeg = 0, duty = 0.5 } = cfg;
  const half = amplitudeVpp / 2;
  const phase = ((t * frequencyHz + phaseDeg / 360) % 1 + 1) % 1;
  switch (waveform) {
    case WAVEFORM.SQUARE: return offsetV + (phase < duty ? half : -half);
    case WAVEFORM.TRIANGLE: return offsetV + (phase < 0.5 ? (4 * phase - 1) * half : (3 - 4 * phase) * half);
    case WAVEFORM.RAMP_UP: return offsetV + (2 * phase - 1) * half;
    case WAVEFORM.RAMP_DOWN: return offsetV + (1 - 2 * phase) * half;
    case WAVEFORM.DC: return offsetV;
    case WAVEFORM.NOISE: {
      const s = Math.sin((t * 9973.1 + noiseSeed) * 43758.5453) * 43758.5453;
      return offsetV + ((s - Math.floor(s)) * 2 - 1) * half;
    }
    case WAVEFORM.PULSE: return offsetV + (phase < 0.05 ? half : -half);
    case WAVEFORM.ARB: {
      if (!arbTable || !arbTable.length) return offsetV;
      const idx = Math.floor(phase * arbTable.length) % arbTable.length;
      return offsetV + ((arbTable[idx] - 2048) / 2048) * half;
    }
    default: return offsetV + Math.sin(2 * Math.PI * phase) * half;
  }
}

/** Synthesize `count` points for preview at `viewDuration` seconds. */
export function synthBuffer(cfg, viewDuration, count, arbTable = null) {
  const out = new Float32Array(count);
  const dt = viewDuration / count;
  for (let i = 0; i < count; i++) out[i] = synthPoint(cfg, i * dt, arbTable, i * 0.001);
  return out;
}

/** Quantize a Float32 waveform to 12-bit unsigned DAC codes (0..4095). */
export function quantizeArb(samples, vpp = 6.6) {
  const out = new Uint16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    out[i] = Math.max(0, Math.min(4095, Math.round(2048 + (samples[i] / vpp) * 4095)));
  }
  return out;
}
