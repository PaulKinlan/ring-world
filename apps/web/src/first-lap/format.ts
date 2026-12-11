// Words and numbers for the first-lap HUD (#4929).
import type { LapMode, LapTimeEstimate } from '@arcward/sim';

export function formatLapDistance(m: number): string {
  if (!Number.isFinite(m) || m < 0) return '0 m';
  if (m < 1000) return `${Math.round(m)} m`;
  if (m < 100_000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m / 1000).toLocaleString('en')} km`;
}

export function formatLapDuration(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '0 min';
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 86_400 * 2) return `${(s / 3600).toFixed(1)} h`;
  return `${Math.round(s / 86_400)} days`;
}

export function formatLapPercent(fraction: number): string {
  const f = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
  // Never show 100% before the lap is actually complete.
  return `${f >= 0.9995 ? '99.9' : f < 0.1 ? (f * 100).toFixed(1) : Math.floor(f * 100)}%`;
}

const MODE_LABEL: Readonly<Record<LapMode, string>> = {
  foot: 'on foot',
  glider: 'by glider',
  craft: 'by craft',
  other: 'by fly camera or fast travel',
};

export function lapModeLabel(mode: LapMode): string {
  return MODE_LABEL[mode] ?? 'on foot';
}

/** One line telling the player how long a lap of this world is, by the means it suits. */
export function lapOfferLine(e: LapTimeEstimate): string {
  const length = formatLapDistance(e.circumferenceM);
  if (e.offer === 'foot') return `${length} round. About ${formatLapDuration(e.walkS)} on foot.`;
  if (e.offer === 'glider') {
    return `${length} round. About ${formatLapDuration(e.gliderS)} by glider.`;
  }
  return `${length} round. About ${formatLapDuration(e.shipMaxS)} by ship, flat out.`;
}
