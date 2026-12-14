// Pure heading and tape-offset math for the Spinward Compass Tape panel (#301).
// Matches `@arcward/core`'s local ring frame: 0° = +s Spinward, 90° = +u Rim, 180° = Anti-spinward,
// 270° = -u Rim.

/** Pixels per degree on the horizontal azimuth ruler. */
export const COMPASS_PX_PER_DEG = 2.5;
/** Visible width of the clipped compass viewport, CSS px. */
export const COMPASS_VIEW_WIDTH_PX = 240;
/** Minimum accepted tick spacing (degrees) to prevent float stagnation / OOM allocations. */
export const COMPASS_MIN_STEP_DEG = 1;
/** Maximum ticks generated over the two-cycle `[-180°, 540°]` tape span (`720 / 1 + 1`). */
export const COMPASS_MAX_TICKS = 721;
/** Horizontal edge padding (CSS px) keeping an off-axis compass target pip inside the visible mask. */
export const COMPASS_PIP_EDGE_PAD_PX = 18;
/** DOM event dispatched on `document` / `window` to update the compass bearing pip (`#6306`). */
export const COMPASS_TARGET_EVENT = 'arcward:compass-target';
/** DOM event dispatched on `document` when the compass panel mounts and begins listening (`#6306`). */
export const COMPASS_READY_EVENT = 'arcward:compass-ready';

export interface CompassTargetDetail {
  readonly bearingDeg?: number | null;
  readonly label?: string;
}

export interface CompassTargetPipLayout {
  readonly visible: boolean;
  readonly leftPx: number;
  readonly clamped: 'none' | 'left' | 'right';
}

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
  if (!Number.isFinite(stepDeg) || stepDeg < COMPASS_MIN_STEP_DEG) return [];
  const spanDeg = 720;
  const steps = Math.min(Math.floor(spanDeg / stepDeg + 1e-9), COMPASS_MAX_TICKS - 1);
  const ticks: CompassTick[] = [];
  for (let i = 0; i <= steps; i++) {
    const raw = -180 + i * stepDeg;
    if (raw > 540 + 1e-9) break;
    const deg = raw === 0 ? 0 : raw;
    const wrapped = normaliseHeadingDeg(deg);
    const majorLabel = Object.hasOwn(MAJOR_LABELS, wrapped) ? MAJOR_LABELS[wrapped] : undefined;
    const isMajor = majorLabel !== undefined;
    const isMid = wrapped % 45 === 0;
    ticks.push({
      deg,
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
  const offset = vw * 0.5 - (h + 180) * px;
  if (!Number.isFinite(offset)) {
    const fallback = COMPASS_VIEW_WIDTH_PX * 0.5 - (h + 180) * COMPASS_PX_PER_DEG;
    return fallback === 0 ? 0 : fallback;
  }
  return offset === 0 ? 0 : offset;
}

/**
 * Computes the shortest signed azimuth delta `targetDeg - headingDeg` wrapped into `(-180°, 180°]`
 * so compass target bearings slide smoothly across the `0° / 360°` seam without wrap jumps.
 */
export function compassRelativeBearingDeg(headingDeg: number, targetDeg: number): number {
  if (!Number.isFinite(targetDeg)) return 0;
  const h = normaliseHeadingDeg(headingDeg);
  const t = normaliseHeadingDeg(targetDeg);
  let delta = ((t - h + 540) % 360) - 180;
  if (delta <= -180) delta += 360;
  return delta === 0 ? 0 : delta;
}

/**
 * Computes CSS X placement and clamping state for the subtle compass target pip inside
 * `.aw-compass-window` (`hidden` whenever `targetBearingDeg` is null/undefined/non-finite).
 */
export function compassTargetPipLayout(
  headingDeg: number,
  targetBearingDeg: number | null | undefined,
  pxPerDeg = COMPASS_PX_PER_DEG,
  viewWidthPx = COMPASS_VIEW_WIDTH_PX,
  edgePadPx = COMPASS_PIP_EDGE_PAD_PX,
): CompassTargetPipLayout {
  if (typeof targetBearingDeg !== 'number' || !Number.isFinite(targetBearingDeg)) {
    return { visible: false, leftPx: 0, clamped: 'none' };
  }
  const px = Number.isFinite(pxPerDeg) && pxPerDeg > 0 ? pxPerDeg : COMPASS_PX_PER_DEG;
  const vw = Number.isFinite(viewWidthPx) && viewWidthPx > 0 ? viewWidthPx : COMPASS_VIEW_WIDTH_PX;
  const pad =
    Number.isFinite(edgePadPx) && edgePadPx >= 0
      ? Math.min(vw * 0.45, edgePadPx)
      : COMPASS_PIP_EDGE_PAD_PX;
  const delta = compassRelativeBearingDeg(headingDeg, targetBearingDeg);
  const rawX = vw * 0.5 + delta * px;
  const minX = pad;
  const maxX = vw - pad;
  if (rawX < minX) {
    return { visible: true, leftPx: minX === 0 ? 0 : minX, clamped: 'left' };
  }
  if (rawX > maxX) {
    return { visible: true, leftPx: maxX === 0 ? 0 : maxX, clamped: 'right' };
  }
  const safeX = Number.isFinite(rawX) ? rawX : vw * 0.5;
  return { visible: true, leftPx: safeX === 0 ? 0 : safeX, clamped: 'none' };
}
