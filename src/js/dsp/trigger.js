/**
 * Software edge trigger for offline / imported waveforms.
 * Returns the start index aligned to pre-trigger depth.
 */
export function findEdgeTrigger(data, level, slope = 'rising', preTriggerRatio = 0.35) {
  const n = data.length;
  if (n < 4) return 0;
  const searchEnd = Math.floor(n * 0.8);
  for (let i = 1; i < searchEnd; i++) {
    const a = data[i - 1], b = data[i];
    let hit = false;
    if (slope === 'rising') hit = a < level && b >= level;
    else if (slope === 'falling') hit = a > level && b <= level;
    else hit = (a < level && b >= level) || (a > level && b <= level);
    if (hit) {
      const frac = (level - a) / (b - a || 1);
      const exact = i - 1 + frac;
      return Math.max(0, Math.round(exact - n * preTriggerRatio));
    }
  }
  return 0;
}

/** Find rising edges on a single logic channel, returning sample indices. */
export function findLogicEdges(values, channel, slope = 'rising') {
  const bit = 1 << channel;
  const edges = [];
  for (let i = 1; i < values.length; i++) {
    const a = values[i - 1] & bit, b = values[i] & bit;
    if (slope === 'rising' && !a && b) edges.push(i);
    else if (slope === 'falling' && a && !b) edges.push(i);
    else if (slope === 'either' && a !== b) edges.push(i);
  }
  return edges;
}
