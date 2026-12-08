// Pure heading and tape-offset math for the Spinward Compass Tape panel (#301).
// Matches `@arcward/core`'s local ring frame: 0° = +s Spinward, 90° = +u Rim, 180° = Anti-spinward,
// 270° = -u Rim.

/** Pixels per degree on the horizontal azimuth ruler. */
export const COMPASS_PX_PER_DEG = 2.5;
/** Visible width of the clipped compass viewport, CSS px. */
export const COMPASS_VIEW_WIDTH_PX = 240;

export interface CompassTick {
  readonly deg: number;
  readonly label: string;
  readonly major: boolean;
}

const MAJOR_LABELS: Readonly<Record<number, string>> = {
  0: 'SPIN',
  90: '+RIM',
  180: 'ANTI',
  270: '-RIM',
};

const COMPASS_SECTORS = [
  'Spinward',
  'Spin · +Rim',
  'Rim +u',
  'Anti · +Rim',
  'Anti-spin',
  'Anti · -Rim',
  'Rim -u',
  'Spin · -Rim',
] as const;

/** Wraps an arbitrary degree heading cleanly into `[0, 360)`. */
export function normaliseHeadingDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const wrapped = ((deg % 360) + 360) % 360;
  return wrapped >= 360 || wrapped === 0 ? 0 : wrapped;
}

/** Short human-readable ring heading label for a degree azimuth in `[0, 360)`. */
export function compassSectorLabel(deg: number): string {
  const h = normaliseHeadingDeg(deg);
  return COMPASS_SECTORS[Math.floor(((h + 22.5) % 360) / 45)] ?? 'Spinward';
}

/** Compact center pill text, e.g. `"000° Spinward"` or `"090° Rim +u"`. */
export function formatCompassReadout(deg: number): string {
  const h = Math.round(normaliseHeadingDeg(deg)) % 360;
  return `${String(h).padStart(3, '0')}° ${compassSectorLabel(h)}`;
}

/**
 * Generates repeating azimuth ticks every `15°` across `[-180°, 540°]` (two full cycles
 * centered on `[0°, 360°)`) so the tape wraps seamlessly across `0° / 360°` without jumps.
 */
export function buildCompassTicks(stepDeg = 15): CompassTick[] {
  if (!Number.isFinite(stepDeg) || stepDeg <= 0) return [];
  const ticks: CompassTick[] = [];
  for (let raw = -180; raw <= 540; raw += stepDeg) {
    const wrapped = normaliseHeadingDeg(raw);
    const majorLabel = MAJOR_LABELS[wrapped];
    const isMajor = majorLabel !== undefined;
    const isMid = wrapped % 45 === 0;
    ticks.push({
      deg: raw,
      label: majorLabel ?? (isMid ? `${wrapped}°` : ''),
      major: isMajor,
    });
  }
  return ticks;
}

/**
 * Returns the CSS `translateX` offset in pixels placing `headingDeg` at the exact horizontal
 * center of a `viewWidthPx` viewport when ticks are positioned at `(tick.deg + 180) * pxPerDeg`.
 */
export function compassTapeOffsetPx(
  headingDeg: number,
  pxPerDeg = COMPASS_PX_PER_DEG,
  viewWidthPx = COMPASS_VIEW_WIDTH_PX,
): number {
  const h = normaliseHeadingDeg(headingDeg);
  const px = Number.isFinite(pxPerDeg) && pxPerDeg > 0 ? pxPerDeg : COMPASS_PX_PER_DEG;
  const vw = Number.isFinite(viewWidthPx) && viewWidthPx > 0 ? viewWidthPx : COMPASS_VIEW_WIDTH_PX;
  return vw * 0.5 - (h + 180) * px;
}
