// Pure telemetry formatting & feature detection for the Document Picture-in-Picture HUD
// (`docs/design/38-chrome-capabilities.md`, Refs #4800).
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { App } from '../app.ts';
import { sectorOf, tAt } from '../world.ts';
import type {
  DocumentPictureInPictureLike,
  PipHudTelemetrySnapshot,
  PipOpenerWindowLike,
  PipPoseHistory,
} from './types.ts';

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
const RING_DIRECTIONS = [
  'Spinward',
  'Spinward / North Rim',
  'North Rim',
  'Antispin / North Rim',
  'Antispinward',
  'Antispin / South Rim',
  'South Rim',
  'Spinward / South Rim',
] as const;

const RAD_TO_DEG = 180 / Math.PI;
const MAX_PLAUSIBLE_SPEED_MPS = 50_000;

/**
 * Strictly progressive feature check for Chrome's Document Picture-in-Picture API
 * (`'documentPictureInPicture' in window`). Returns `false` safely on Safari, Firefox,
 * headless environments, or restricted window proxies.
 */
export function isDocumentPipSupported(
  win: PipOpenerWindowLike | null | undefined = typeof window !== 'undefined'
    ? (window as unknown as PipOpenerWindowLike)
    : null,
): boolean {
  if (!win || typeof win !== 'object') return false;
  try {
    if (!('documentPictureInPicture' in win)) return false;
    const pip = win.documentPictureInPicture;
    return Boolean(pip && typeof pip === 'object' && typeof pip.requestWindow === 'function');
  } catch {
    return false;
  }
}

/** Resolves the opener's `documentPictureInPicture` handle when supported, else `null`. */
export function resolveDocumentPipApi(
  win: PipOpenerWindowLike | null | undefined,
): DocumentPictureInPictureLike | null {
  if (!isDocumentPipSupported(win)) return null;
  try {
    return win?.documentPictureInPicture ?? null;
  } catch {
    return null;
  }
}

/** Converts yaw in radians into normalized heading degrees `[0, 360)`, compass cardinal, and ring bearing. */
export function headingFromYawRad(yawRad: number): {
  readonly headingDeg: number;
  readonly cardinal: string;
  readonly ringDirection: string;
} {
  const safeYaw = typeof yawRad === 'number' && Number.isFinite(yawRad) ? yawRad : 0;
  const rawDeg = floorMod(safeYaw * RAD_TO_DEG, 360);
  const headingDeg = Math.round(rawDeg) % 360;
  const octant = Math.floor(((rawDeg + 22.5) % 360) / 45) % 8;
  return {
    headingDeg,
    cardinal: CARDINALS[octant] ?? 'N',
    ringDirection: RING_DIRECTIONS[octant] ?? 'Spinward',
  };
}

/** Formats local solar day fraction `[0, 1)` into `HH:MM LT` and phase label (`Night`/`Dawn`/`Day`/`Dusk`). */
export function formatLocalSolarClock(dayFraction: number): {
  readonly localTimeLabel: string;
  readonly solarPhase: string;
} {
  const frac =
    typeof dayFraction === 'number' && Number.isFinite(dayFraction) ? floorMod(dayFraction, 1) : 0;
  const totalMinutes = Math.floor(frac * 24 * 60) % (24 * 60);
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  let solarPhase: string;
  if (frac >= 0.21 && frac < 0.3) {
    solarPhase = 'Dawn';
  } else if (frac >= 0.3 && frac < 0.72) {
    solarPhase = 'Day';
  } else if (frac >= 0.72 && frac < 0.81) {
    solarPhase = 'Dusk';
  } else {
    solarPhase = 'Night';
  }
  return {
    localTimeLabel: `${hh}:${mm} LT`,
    solarPhase,
  };
}

/** Human-readable Arcward hard-SF habitat label (`0` external IP terms). */
export function habitatLabelForSpec(spec: RingSpec | undefined): string {
  if (!spec || typeof spec !== 'object') return 'Open Ring';
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  if (gen === 'topopolis-v1') return 'Topopolis Loop';
  if (spec.ends === 'caps') {
    if (gen === 'oneill-banded-v1' || (typeof spec.bands === 'number' && spec.bands >= 2)) {
      return 'Banded Cylinder';
    }
    return 'Closed Cylinder';
  }
  return 'Open Ring';
}

/** Formats signed altitude in meters or kilometers cleanly. */
export function formatAltitude(altitudeM: number): string {
  const safe = typeof altitudeM === 'number' && Number.isFinite(altitudeM) ? altitudeM : 0;
  if (Math.abs(safe) >= 10_000) {
    return `${(safe / 1000).toFixed(1)} km`;
  }
  if (Math.abs(safe) >= 1_000) {
    return `${(safe / 1000).toFixed(2)} km`;
  }
  return `${Math.round(safe)} m`;
}

/** Formats scalar speed in `m/s` or `km/s`. */
export function formatSpeed(speedMps: number): string {
  const safe =
    typeof speedMps === 'number' && Number.isFinite(speedMps) && speedMps > 0 ? speedMps : 0;
  if (safe >= 1_000) {
    return `${(safe / 1000).toFixed(2)} km/s`;
  }
  if (safe >= 100) {
    return `${Math.round(safe)} m/s`;
  }
  return `${safe.toFixed(1)} m/s`;
}

/** Formats signed cross-ring rim offset in kilometers. */
export function formatRimOffset(rimOffsetKm: number): string {
  const safe = typeof rimOffsetKm === 'number' && Number.isFinite(rimOffsetKm) ? rimOffsetKm : 0;
  if (Math.abs(safe) < 0.05) return '0.0 km (Axis)';
  const sign = safe > 0 ? '+' : '';
  return `${sign}${safe.toFixed(1)} km`;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return Boolean(
    pos &&
      typeof pos === 'object' &&
      Number.isFinite(pos.ts0) &&
      Number.isFinite(pos.s) &&
      Number.isFinite(pos.u) &&
      Number.isFinite(pos.h),
  );
}

/** Computes circumferential ring arc position in `[0, 360)` degrees. */
function computeArcDeg(spec: RingSpec | undefined, pos: RingPos | null): number {
  if (!spec || !pos || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return 0;
  }
  const tiles = spec.circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return 0;
  const tilePos = floorMod(pos.ts0 + pos.s / TILE_BASE_M, tiles);
  const rounded = Math.round(floorMod((tilePos / tiles) * 360, 360) * 10) / 10;
  return rounded >= 360 ? 0 : rounded;
}

/**
 * Samples a complete, finite Telemetry / Compass / Ring Coordinates snapshot from `app`
 * and updates `prev` for seam-wrapped velocity estimation.
 */
export function samplePipTelemetry(
  app: App | null | undefined,
  prev: PipPoseHistory | null,
  wallMs: number,
  fallbackSpeedMps = 0,
): {
  readonly snapshot: PipHudTelemetrySnapshot;
  readonly nextHistory: PipPoseHistory | null;
} {
  const spec = app?.spec;
  const ringName =
    (typeof spec?.name === 'string' && spec.name.trim()) ||
    (typeof app?.address?.ring === 'string' && app.address.ring.trim()) ||
    'Arcward Ring';
  const ringClass = typeof spec?.ringClass === 'string' && spec.ringClass ? spec.ringClass : 'ring';
  const habitatLabel = habitatLabelForSpec(spec);

  let pos: RingPos | null = null;
  let yawRad = 0;
  let timeS = 0;
  let modeLabel = 'Walk';

  let currentView: ReturnType<NonNullable<App['readCurrentView']>> = null;
  try {
    currentView = app?.readCurrentView?.() ?? null;
  } catch {
    currentView = null;
  }

  let liveView: ReturnType<App['readLiveView']> = null;
  try {
    liveView = app?.readLiveView?.() ?? null;
  } catch {
    liveView = null;
  }

  if (liveView && isFinitePos(liveView.pos)) {
    pos = liveView.pos;
    yawRad = Number.isFinite(liveView.look[0]) ? liveView.look[0] : 0;
  } else if (currentView && isFinitePos(currentView.pos)) {
    pos = currentView.pos;
    yawRad = Number.isFinite(currentView.look[0]) ? currentView.look[0] : 0;
  }

  if (currentView) {
    if (Number.isFinite(currentView.timeS)) timeS = currentView.timeS;
    modeLabel = currentView.mode === 'fly' ? 'Fly' : 'Walk';
  }

  let sectorWord = '--';
  let localTimeLabel = '--:-- LT';
  let solarPhase = 'Day';
  if (spec && pos) {
    try {
      sectorWord = sectorOf(spec, pos).sector;
    } catch {
      sectorWord = '--';
    }
    try {
      const clock = formatLocalSolarClock(tAt(spec, pos, timeS, app?.flags));
      localTimeLabel = clock.localTimeLabel;
      solarPhase = clock.solarPhase;
    } catch {
      localTimeLabel = '--:-- LT';
    }
  }

  let speedMps =
    typeof fallbackSpeedMps === 'number' &&
    Number.isFinite(fallbackSpeedMps) &&
    fallbackSpeedMps >= 0
      ? fallbackSpeedMps
      : 0;
  let nextHistory: PipPoseHistory | null = prev;

  if (pos && Number.isFinite(wallMs)) {
    if (
      prev &&
      wallMs > prev.wallMs &&
      spec &&
      Number.isFinite(spec.circumferenceM) &&
      spec.circumferenceM > 0
    ) {
      const dtS = (wallMs - prev.wallMs) / 1000;
      if (dtS >= 10) {
        speedMps = 0;
      } else if (dtS > 0.005) {
        const ds = deltaPosS(prev.pos, pos, spec.circumferenceM);
        const du = pos.u - prev.pos.u;
        const dh = pos.h - prev.pos.h;
        const dist = Math.hypot(ds, du, dh);
        if (Number.isFinite(dist)) {
          speedMps = Math.min(MAX_PLAUSIBLE_SPEED_MPS, dist / dtS);
        }
      }
    }
    nextHistory = {
      pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
      wallMs,
    };
  }

  const { headingDeg, cardinal, ringDirection } = headingFromYawRad(yawRad);
  const altitudeM = pos && Number.isFinite(pos.h) ? pos.h : 0;
  const rimOffsetKm = pos && Number.isFinite(pos.u) ? pos.u / 1000 : 0;
  const arcDeg = computeArcDeg(spec, pos);

  return {
    snapshot: {
      ringName,
      ringClass,
      habitatLabel,
      sectorWord,
      headingDeg,
      cardinal,
      ringDirection,
      altitudeM,
      speedMps,
      modeLabel,
      localTimeLabel,
      solarPhase,
      arcDeg,
      rimOffsetKm,
    },
    nextHistory,
  };
}
