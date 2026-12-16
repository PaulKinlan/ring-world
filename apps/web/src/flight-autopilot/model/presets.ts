// Constants, preset catalogs, altitude/heading helpers, and input guards (`#6978`).
import { absS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  CRUISE_AGL_PRESETS_M,
  CRUISE_SPEED_PRESETS_MPS,
  CYLINDER_MAX_ALTITUDE_FRAC,
  type FlightAutopilotHeightSampler,
} from '@arcward/sim';
import type {
  FlightAutopilotAltitudePresetId,
  FlightAutopilotAltitudePresetMeta,
  FlightAutopilotHeadingSnapId,
  FlightAutopilotHeadingSnapMeta,
  FlightAutopilotKeyEvent,
  FlightAutopilotPresetId,
  FlightAutopilotPresetMeta,
  FlightAutopilotSession,
} from './types.ts';

/** Collision-free keyboard shortcut code for opening/closing the Flight Autopilot panel (`Alt+Shift+=`). */
export const FLIGHT_AUTOPILOT_HOTKEY_CODE = 'Equal';
/** Human-readable shortcut badge. */
export const FLIGHT_AUTOPILOT_HOTKEY_LABEL = 'Alt+Shift+=';
/** Pointer drag threshold (CSS px) that immediately disengages autopilot for manual camera control. */
export const AUTOPILOT_DRAG_YIELD_PX = 8;
/** Strict closed O'Neill cylinder altitude ceiling fraction (`<= 0.85 * R`). */
export const FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC = CYLINDER_MAX_ALTITUDE_FRAC;
/** Near-axis cruise altitude fraction on closed O'Neill cylinders (`0.72 * R`). */
export const FLIGHT_AUTOPILOT_AXIS_FRAC = 0.72;
/** Open-ring target altitude for the M6 Orbital Climb ascent profile, metres. */
export const FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M = 50_000;
/** Fraction of open-ring orbital climb target altitude at which M6 Orbital Handoff is armed. */
export const FLIGHT_AUTOPILOT_ORBITAL_HANDOFF_FRAC = 0.96;
/** Passive DOM CustomEvent name emitted by `?flags=craft` flight-envelope telemetry bridge (`#3410`). */
export const FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';
/** Supported terrain-contour target AGL choices (metres, clamped `<= 0.85 * R` on closed cylinders). */
export const FLIGHT_AUTOPILOT_CONTOUR_AGL_OPTIONS = Object.freeze([
  80, 140, 240, 360, 500,
] as const);
export const FLIGHT_AUTOPILOT_DEFAULT_CONTOUR_AGL_M = 140;
export const FLIGHT_AUTOPILOT_MIN_CONTOUR_AGL_M = 80;
export const FLIGHT_AUTOPILOT_MAX_CONTOUR_AGL_M = 500;
/** Minimum vertical clearance (m) maintained above water (h = 0) and terrain/canopy crests. */
export const FLIGHT_AUTOPILOT_MIN_CLEARANCE_M = 18;
export const TWO_PI = 2 * Math.PI;
export const INV_TILE_BASE = 1 / TILE_BASE_M;
export const RAD_TO_DEG = 180 / Math.PI;

const MANUAL_OVERRIDE_KEY_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

export const FLIGHT_AUTOPILOT_ALTITUDE_PRESETS: readonly FlightAutopilotAltitudePresetMeta[] =
  Object.freeze([
    {
      id: 'low-180',
      label: 'Low 180 m',
      shortLabel: 'Low 180 m',
      description: 'Low scenic glide over valleys, rivers & coastlines',
      baseAglM: 180,
    },
    {
      id: 'vista-650',
      label: 'Vista 650 m',
      shortLabel: 'Vista 650 m',
      description: 'Mid-high panoramic altitude across regions & biomes',
      baseAglM: 650,
    },
    {
      id: 'high-1600',
      label: 'High 1,600 m',
      shortLabel: 'High 1,600 m',
      description: 'High-altitude horizon vista (clamped <= 0.85 R on cylinders)',
      baseAglM: 1600,
    },
    {
      id: 'axis-072r',
      label: 'Axis 0.72 R',
      shortLabel: 'Axis 0.72 R',
      description: 'Low-G near-axis cruise inside closed O’Neill cylinders',
      baseAglM: null,
      cylinderFrac: FLIGHT_AUTOPILOT_AXIS_FRAC,
      cylinderOnly: true,
    },
  ]);

export const FLIGHT_AUTOPILOT_HEADING_SNAPS: readonly FlightAutopilotHeadingSnapMeta[] =
  Object.freeze([
    {
      id: 'spinward',
      label: 'Spinward 0°',
      shortLabel: 'Spinward 0°',
      headingDeg: 0,
      headingRad: 0,
      description: 'Cruise spinward (+s) along the ring circumference',
    },
    {
      id: 'rim-plus',
      label: '+Rim 90°',
      shortLabel: '+Rim 90°',
      headingDeg: 90,
      headingRad: Math.PI * 0.5,
      description: 'Cruise cross-ring toward +Rim (+u)',
    },
    {
      id: 'anti-spin',
      label: 'Anti-Spin 180°',
      shortLabel: 'Anti-Spin 180°',
      headingDeg: 180,
      headingRad: Math.PI,
      description: 'Cruise anti-spinward (-s) along the ring circumference',
    },
    {
      id: 'rim-minus',
      label: '-Rim 270°',
      shortLabel: '-Rim 270°',
      headingDeg: 270,
      headingRad: -Math.PI * 0.5,
      description: 'Cruise cross-ring toward -Rim (-u)',
    },
  ]);

export const FLIGHT_AUTOPILOT_PRESETS: readonly FlightAutopilotPresetMeta[] = Object.freeze([
  {
    id: 'off',
    label: 'Off',
    shortLabel: 'Off',
    description: 'Manual flight control',
    targetAglM: 0,
    targetSpeedMps: 0,
  },
  {
    id: 'low-skim',
    label: 'Low Skim (35 m)',
    shortLabel: 'Low Skim 35 m',
    description: 'Terrain-hugging valley & coastline flight with forward cliff avoidance',
    altitudePreset: 'low-skim',
    targetAglM: CRUISE_AGL_PRESETS_M['low-skim'],
    targetSpeedMps: CRUISE_SPEED_PRESETS_MPS['low-skim'],
  },
  {
    id: 'scenic',
    label: 'Scenic Cruise (240 m)',
    shortLabel: 'Scenic 240 m',
    description: 'Balanced mid-altitude terrain-following tour over ridges and oceans',
    altitudePreset: 'scenic',
    targetAglM: CRUISE_AGL_PRESETS_M.scenic,
    targetSpeedMps: CRUISE_SPEED_PRESETS_MPS.scenic,
  },
  {
    id: 'horizon',
    label: 'Horizon Cruise (900 m)',
    shortLabel: 'Horizon 900 m',
    description: 'High-speed panoramic cruise showing the full curving ring or cylinder arch',
    altitudePreset: 'horizon',
    targetAglM: CRUISE_AGL_PRESETS_M.horizon,
    targetSpeedMps: CRUISE_SPEED_PRESETS_MPS.horizon,
  },
  {
    id: 'orbit',
    label: 'Orbit Here',
    shortLabel: 'Orbit Here',
    description: 'Smooth circular sightseeing loiter around your current position',
    targetAglM: 180,
    targetSpeedMps: 65,
  },
  {
    id: 'circuit',
    label: '4-Stop Scenic Circuit',
    shortLabel: 'Circuit 4-Stop',
    description: 'Wrap-safe 4-waypoint generator tour with Option B land-strip safety',
    targetAglM: 180,
    targetSpeedMps: 90,
  },
  {
    id: 'orbital-climb',
    label: 'Orbital Climb (50 km)',
    shortLabel: 'Orbital Climb',
    description:
      'High-rate atmospheric-to-RCS climb to M6 Orbital Handoff (clamped <= 0.85 R on cylinders)',
    targetAglM: FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M,
    targetSpeedMps: 360,
  },
]);

/** Clamps `v` into `[lo, hi]`. */
export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Wraps an angle in radians into `[-Math.PI, Math.PI]`. */
export function wrapAngleRad(a: number): number {
  let x = a;
  while (x > Math.PI) x -= TWO_PI;
  while (x < -Math.PI) x += TWO_PI;
  return x;
}

/** Overflow-safe wrapped along-ring coordinate in `[0, circumferenceM)`. */
export function wrapAutopilotAbsS(pos: RingPos, circumferenceM: number): number {
  if (!(circumferenceM > 0) || !Number.isFinite(circumferenceM)) return 0;
  const tiles = circumferenceM * INV_TILE_BASE;
  if (tiles > 0 && Number.isFinite(tiles)) {
    const wrapped = floorMod(
      floorMod(pos.ts0, tiles) * TILE_BASE_M + floorMod(pos.s, circumferenceM),
      circumferenceM,
    );
    if (Number.isFinite(wrapped)) return wrapped;
  }
  const raw = absS(pos);
  return Number.isFinite(raw) ? floorMod(raw, circumferenceM) : 0;
}

/** Evaluates a terrain height sampler defensively, returning `0` on missing/non-finite samples. */
export function safeSampleHeight(
  sampleHeightM: FlightAutopilotHeightSampler | null | undefined,
  ts0: number,
  s: number,
  u: number,
): number {
  if (!sampleHeightM) return 0;
  try {
    const h = sampleHeightM(ts0, s, u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

/** Looks up metadata for a flight autopilot preset ID. */
export function getFlightAutopilotPreset(id: FlightAutopilotPresetId): FlightAutopilotPresetMeta {
  for (const p of FLIGHT_AUTOPILOT_PRESETS) {
    if (p.id === id) return p;
  }
  return FLIGHT_AUTOPILOT_PRESETS[0] as FlightAutopilotPresetMeta;
}

/** Looks up metadata for a 1-click altitude preset ID. */
export function getFlightAutopilotAltitudePreset(
  id: FlightAutopilotAltitudePresetId,
): FlightAutopilotAltitudePresetMeta {
  for (const preset of FLIGHT_AUTOPILOT_ALTITUDE_PRESETS) {
    if (preset.id === id) return preset;
  }
  return FLIGHT_AUTOPILOT_ALTITUDE_PRESETS[0] as FlightAutopilotAltitudePresetMeta;
}

/** Looks up metadata for a cardinal heading snap ID. */
export function getFlightAutopilotHeadingSnap(
  id: FlightAutopilotHeadingSnapId,
): FlightAutopilotHeadingSnapMeta {
  for (const snap of FLIGHT_AUTOPILOT_HEADING_SNAPS) {
    if (snap.id === id) return snap;
  }
  return FLIGHT_AUTOPILOT_HEADING_SNAPS[0] as FlightAutopilotHeadingSnapMeta;
}

/** Clamps a target autopilot altitude safely (`<= 0.85 * R` on closed O'Neill cylinders). */
export function clampAutopilotAltitudeM(
  targetM: number,
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
): number {
  const safeTarget = Number.isFinite(targetM) ? Math.max(10, targetM) : 180;
  if (spec?.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    const maxCylinderM = Math.max(
      10,
      Math.floor(spec.radiusM * FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC),
    );
    return Math.min(safeTarget, maxCylinderM);
  }
  return safeTarget;
}

/**
 * Resolves the target altitude for the M6 `orbital-climb` ascent profile: `50,000 m` on open
 * Ringworlds, strictly clamped `<= 0.85 * R` on closed O'Neill cylinders.
 */
export function resolveOrbitalClimbTargetAltM(
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
): number {
  return clampAutopilotAltitudeM(FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M, spec);
}

/** Resolves a 1-click altitude preset to target meters, clamped strictly `<= 0.85 * R` on cylinders. */
export function resolveAutopilotAltitudePresetM(
  id: FlightAutopilotAltitudePresetId,
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
): number {
  const meta = getFlightAutopilotAltitudePreset(id);
  if (meta.cylinderFrac !== undefined) {
    if (spec?.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
      return clampAutopilotAltitudeM(Math.round(spec.radiusM * meta.cylinderFrac), spec);
    }
    return clampAutopilotAltitudeM(1600, spec);
  }
  return clampAutopilotAltitudeM(meta.baseAglM ?? 180, spec);
}

/** Returns the altitude presets visible for the active habitat (`Axis 0.72 R` on closed cylinders only). */
export function getVisibleAltitudePresets(
  spec: Pick<RingSpec, 'ends'> | null | undefined,
): readonly FlightAutopilotAltitudePresetMeta[] {
  const isCylinder = spec?.ends === 'caps';
  return FLIGHT_AUTOPILOT_ALTITUDE_PRESETS.filter((p) => !p.cylinderOnly || isCylinder);
}

/** Applies a 1-click altitude preset to an autopilot session, returning the clamped target meters. */
export function applyAutopilotAltitudePreset(
  session: FlightAutopilotSession,
  id: FlightAutopilotAltitudePresetId,
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
): number {
  const targetM = resolveAutopilotAltitudePresetM(id, spec);
  session.altitudePresetId = id;
  session.targetAglOverrideM = targetM;
  if (session.orbitTarget) {
    session.orbitTarget = {
      ...session.orbitTarget,
      pos: {
        ...session.orbitTarget.pos,
        h: targetM,
      },
    };
  }
  return targetM;
}

/** Snaps an autopilot session's desired cruise heading to a cardinal ring direction (`0°/90°/180°/270°`). */
export function applyAutopilotHeadingSnap(
  session: FlightAutopilotSession,
  id: FlightAutopilotHeadingSnapId,
): FlightAutopilotHeadingSnapMeta {
  const snap = getFlightAutopilotHeadingSnap(id);
  session.headingSnapId = snap.id;
  session.desiredHeadingRad = snap.headingRad;
  return snap;
}

/**
 * Collision-free hotkey guard: strictly `Alt+Shift+=` (`Equal`), rejecting bare `Equal`,
 * `Shift+Equal`, `Ctrl/Meta` chords, repeats, and IME composition.
 */
export function shouldToggleFlightAutopilotKey(e: FlightAutopilotKeyEvent): boolean {
  if (e.repeat || e.isComposing || e.keyCode === 229) return false;
  return (
    e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === FLIGHT_AUTOPILOT_HOTKEY_CODE
  );
}

/**
 * True when a manual flight navigation key (`WASD` or Arrow keys, unmodified) is pressed,
 * signalling immediate manual yield from autopilot control.
 */
export function isAutopilotManualOverrideKey(e: FlightAutopilotKeyEvent): boolean {
  if (e.isComposing || e.keyCode === 229) return false;
  if (e.altKey || e.ctrlKey || e.metaKey) return false;
  return MANUAL_OVERRIDE_KEY_CODES.has(e.code);
}

/** True when a canvas pointer drag exceeds the manual-override threshold. */
export function isPointerDragOverThreshold(dx: number, dy: number): boolean {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
  return Math.hypot(dx, dy) >= AUTOPILOT_DRAG_YIELD_PX;
}

/** Clamps a terrain-contour AGL target into `[80, 500] m` and `<= 0.85 * R` on closed cylinders. */
export function clampContourAglM(
  aglM: number,
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
): number {
  const safe = Number.isFinite(aglM)
    ? clamp(
        Math.round(aglM),
        FLIGHT_AUTOPILOT_MIN_CONTOUR_AGL_M,
        FLIGHT_AUTOPILOT_MAX_CONTOUR_AGL_M,
      )
    : FLIGHT_AUTOPILOT_DEFAULT_CONTOUR_AGL_M;
  return clampAutopilotAltitudeM(safe, spec);
}
