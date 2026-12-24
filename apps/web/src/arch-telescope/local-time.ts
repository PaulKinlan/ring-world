/** "HH:MM" on a 24 hour dial for a day fraction. */
export function formatLocalTime(dayFraction: number): string {
  const f = Number.isFinite(dayFraction) ? dayFraction - Math.floor(dayFraction) : 0;
  const minutes = Math.floor(f * 1440 + 1e-6) % 1440;
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function dayPartOf(dayFraction: number): 'night' | 'dawn' | 'day' | 'dusk' {
  const f = Number.isFinite(dayFraction) ? dayFraction - Math.floor(dayFraction) : 0;
  if (f < 0.22 || f >= 0.8) return 'night';
  if (f < 0.3) return 'dawn';
  if (f < 0.72) return 'day';
  return 'dusk';
}
