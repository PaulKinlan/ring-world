// Pure deterministic Flight Autopilot session model, kinematics integrator, and hotkey/yield
// guards for `?flags=flight-autopilot` (#331, #2219). Zero DOM or worker side effects.
import {
  absS,
  floorMod,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import {
  CRUISE_AGL_PRESETS_M,
  CRUISE_SPEED_PRESETS_MPS,
  type CruiseAltitudePreset,
  createFlightAutopilotState,
  type FlightAutopilotHeightSampler,
  type FlightAutopilotState,
  type FlightAutopilotTarget,
  resetFlightAutopilotState,
  stepFlightAutopilot,
} from '@arcward/sim';

/** Collision-free keyboard shortcut code for opening/closing the Flight Autopilot panel (`Alt+Shift+=`). */
export const FLIGHT_AUTOPILOT_HOTKEY_CODE = 'Equal';
/** Human-readable shortcut badge. */
export const FLIGHT_AUTOPILOT_HOTKEY_LABEL = 'Alt+Shift+=';
/** Pointer drag threshold (CSS px) that immediately disengages autopilot for manual camera control. */
export const AUTOPILOT_DRAG_YIELD_PX = 8;
/** Strict closed O'Neill cylinder altitude ceiling fraction (`<= 0.85 * R`). */
export const FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC = 0.85;
/** Near-axis cruise altitude fraction on closed O'Neill cylinders (`0.72 * R`). */
export const FLIGHT_AUTOPILOT_AXIS_FRAC = 0.72;

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const RAD_TO_DEG = 180 / Math.PI;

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

export type FlightAutopilotPresetId = 'off' | 'low-skim' | 'scenic' | 'horizon' | 'orbit';

export type FlightAutopilotAltitudePresetId = 'low-180' | 'vista-650' | 'high-1600' | 'axis-072r';

export type FlightAutopilotHeadingSnapId = 'spinward' | 'rim-plus' | 'anti-spin' | 'rim-minus';

export type FlightAutopilotYieldReason =
  | 'manual-mode'
  | 'manual-key'
  | 'pointer-drag'
  | 'escape'
  | 'ring-change'
  | 'stop';

export interface FlightAutopilotAltitudePresetMeta {
  readonly id: FlightAutopilotAltitudePresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly baseAglM: number | null;
  readonly cylinderFrac?: number;
  readonly cylinderOnly?: boolean;
}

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

export interface FlightAutopilotHeadingSnapMeta {
  readonly id: FlightAutopilotHeadingSnapId;
  readonly label: string;
  readonly shortLabel: string;
  readonly headingDeg: number;
  readonly headingRad: number;
  readonly description: string;
}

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

export interface FlightAutopilotOneillCorridorStatus {
  readonly supported: boolean;
  readonly bandPairs: number;
  readonly stripKind: 'land' | 'window' | 'open';
  readonly stripIndex: number;
  readonly stripLabel: string;
  readonly layoutLabel: string;
  readonly guardStatus: 'steering' | 'armed' | 'off' | 'n/a';
  readonly guardLabel: string;
}

export interface FlightAutopilotPresetMeta {
  readonly id: FlightAutopilotPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly altitudePreset?: CruiseAltitudePreset;
  readonly targetAglM: number;
  readonly targetSpeedMps: number;
}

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
]);

export interface FlightAutopilotKeyEvent {
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly code: string;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

export interface FlightAutopilotPose {
  readonly pos: RingPos;
  readonly look: readonly [number, number];
}

export interface FlightAutopilotTelemetry {
  readonly preset: FlightAutopilotPresetId;
  readonly active: boolean;
  readonly altitudeM: number;
  readonly aglM: number;
  readonly targetAglM: number;
  readonly altitudePresetId: FlightAutopilotAltitudePresetId | null;
  readonly speedMps: number;
  readonly headingDeg: number;
  readonly headingSnapId: FlightAutopilotHeadingSnapId | null;
  readonly bankDeg: number;
  readonly activeGuards: readonly string[];
  readonly stayOnLandStrip: boolean;
  readonly supportsLandStrip: boolean;
  readonly corridor: FlightAutopilotOneillCorridorStatus;
}

export interface FlightAutopilotSession {
  preset: FlightAutopilotPresetId;
  pos: RingPos;
  yawRad: number;
  pitchRad: number;
  speedMps: number;
  verticalSpeedMps: number;
  desiredHeadingRad: number;
  altitudePresetId: FlightAutopilotAltitudePresetId | null;
  targetAglOverrideM: number | null;
  headingSnapId: FlightAutopilotHeadingSnapId | null;
  orbitTarget: FlightAutopilotTarget | null;
  stayOnLandStrip: boolean;
  guidance: FlightAutopilotState;
  lastGroundH: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function wrapAngleRad(a: number): number {
  let x = a;
  while (x > Math.PI) x -= TWO_PI;
  while (x < -Math.PI) x += TWO_PI;
  return x;
}

/** Looks up metadata for a flight autopilot preset ID. */
export function getFlightAutopilotPreset(id: FlightAutopilotPresetId): FlightAutopilotPresetMeta {
  for (const p of FLIGHT_AUTOPILOT_PRESETS) {
    if (p.id === id) return p;
  }
  return FLIGHT_AUTOPILOT_PRESETS[0] as FlightAutopilotPresetMeta;
}

/**
 * Normalizes O'Neill Option B cylinder band pairs so both even (`bands: 6` = 6 total strips) and
 * odd (`bands: 3` = 3 land+window pairs) resolve consistently to `3` pairs (`3L+3W`).
 */
export function resolveOneillBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/**
 * True when the active habitat is a closed O'Neill Option B banded cylinder (`ends === 'caps'` and
 * `bands >= 2`), where the "Stay on Land Strip" corridor guard is meaningful.
 */
export function supportsLandStripGuard(
  spec: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): boolean {
  return resolveOneillBandPairs(spec) > 0;
}

/**
 * Computes the live O'Neill Option B strip corridor readout (Land vs Glass Window strip, 1-based
 * strip index, normalized `NL+NW` layout, and corridor-guard status) matching `@arcward/sim`.
 */
export function resolveOneillStripCorridor(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> | null | undefined,
  pos: RingPos,
  stayOnLandStrip: boolean,
  guardActive: boolean,
): FlightAutopilotOneillCorridorStatus {
  const bandPairs = resolveOneillBandPairs(spec);
  if (bandPairs <= 0 || !spec) {
    return {
      supported: false,
      bandPairs: 0,
      stripKind: 'open',
      stripIndex: 0,
      stripLabel: 'Open Ring',
      layoutLabel: 'Open',
      guardStatus: 'n/a',
      guardLabel: 'Open habitat',
    };
  }
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > TILE_BASE_M
      ? spec.circumferenceM
      : 20_480;
  const f = floorMod(absS(pos), C) / C;
  const pairFloat = f * bandPairs;
  const pairIdx = Math.floor(pairFloat) % bandPairs;
  const phase = pairFloat - Math.floor(pairFloat);
  const stripKind: 'land' | 'window' = phase < 0.5 ? 'land' : 'window';
  const stripIndex = pairIdx + 1;
  const layoutLabel = `${bandPairs}L+${bandPairs}W`;
  const stripLabel =
    stripKind === 'land'
      ? `Land Strip ${stripIndex}/${bandPairs}`
      : `Glass Window Strip ${stripIndex}/${bandPairs}`;

  let guardStatus: 'steering' | 'armed' | 'off';
  let guardLabel: string;
  if (!stayOnLandStrip) {
    guardStatus = 'off';
    guardLabel = 'Corridor guard off (free window flight)';
  } else if (guardActive) {
    guardStatus = 'steering';
    guardLabel = 'Corridor guard steering back to Land Strip';
  } else if (stripKind === 'window') {
    guardStatus = 'armed';
    guardLabel = 'Corridor guard armed (will steer into Land Strip)';
  } else {
    guardStatus = 'armed';
    guardLabel = 'Corridor guard armed (inside habitable Land Strip)';
  }

  return {
    supported: true,
    bandPairs,
    stripKind,
    stripIndex,
    stripLabel,
    layoutLabel,
    guardStatus,
    guardLabel,
  };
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
export function shouldToggleFlightAutopilotKey(
  e: FlightAutopilotKeyEvent & { readonly defaultPrevented?: boolean },
): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  return (
    e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === FLIGHT_AUTOPILOT_HOTKEY_CODE
  );
}

/**
 * True when a manual flight navigation key (`WASD` or Arrow keys, unmodified) is pressed,
 * signalling immediate manual yield from autopilot control.
 */
export function isAutopilotManualOverrideKey(
  e: FlightAutopilotKeyEvent & { readonly defaultPrevented?: boolean },
): boolean {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return false;
  if (e.altKey || e.ctrlKey || e.metaKey) return false;
  return MANUAL_OVERRIDE_KEY_CODES.has(e.code);
}

/** True when a canvas pointer drag exceeds the manual-override threshold. */
export function isPointerDragOverThreshold(dx: number, dy: number): boolean {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
  return Math.hypot(dx, dy) >= AUTOPILOT_DRAG_YIELD_PX;
}

/** Creates an idle flight autopilot session anchored at the given initial pose. */
export function createFlightAutopilotSession(
  initialPose?: FlightAutopilotPose,
  stayOnLandStrip = true,
): FlightAutopilotSession {
  const pos: RingPos = initialPose?.pos ? { ...initialPose.pos } : { ts0: 0, s: 0, u: 0, h: 40 };
  const yawRad = Number.isFinite(initialPose?.look[0]) ? (initialPose?.look[0] ?? 0) : 0;
  const pitchRad = clamp(
    Number.isFinite(initialPose?.look[1]) ? (initialPose?.look[1] ?? 0) : 0,
    -1.2,
    1.2,
  );
  return {
    preset: 'off',
    pos,
    yawRad,
    pitchRad,
    speedMps: 0,
    verticalSpeedMps: 0,
    desiredHeadingRad: yawRad,
    altitudePresetId: null,
    targetAglOverrideM: null,
    headingSnapId: null,
    orbitTarget: null,
    stayOnLandStrip,
    guidance: createFlightAutopilotState('cruise'),
    lastGroundH: 0,
  };
}

/**
 * Engages (or disengages) an autopilot preset from the player's current pose, computing an
 * orbit center when `'orbit'` is selected and seeding realistic initial cruise airspeed.
 */
export function engageAutopilotPreset(
  session: FlightAutopilotSession,
  preset: FlightAutopilotPresetId,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM' | 'ends' | 'bands'>,
  currentPose: FlightAutopilotPose,
): FlightAutopilotSession {
  session.pos = { ...currentPose.pos };
  session.yawRad = wrapAngleRad(Number.isFinite(currentPose.look[0]) ? currentPose.look[0] : 0);
  session.pitchRad = clamp(
    Number.isFinite(currentPose.look[1]) ? currentPose.look[1] : 0,
    -1.2,
    1.2,
  );
  session.desiredHeadingRad = session.yawRad;
  session.altitudePresetId = null;
  session.targetAglOverrideM = null;
  session.headingSnapId = null;
  session.preset = preset;
  session.verticalSpeedMps = 0;

  if (preset === 'off') {
    session.speedMps = 0;
    session.orbitTarget = null;
    resetFlightAutopilotState(session.guidance, 'cruise');
    return session;
  }

  const meta = getFlightAutopilotPreset(preset);
  session.speedMps = Math.max(24, meta.targetSpeedMps * 0.72);

  if (preset === 'orbit') {
    const orbitRadiusM = clamp(Math.min(320, spec.widthM * 0.14), 120, 420);
    // Place the orbit center slightly to the port side so the craft smoothly enters CCW orbit
    // along its current heading instead of snapping across the center.
    const centerYaw = session.yawRad + Math.PI * 0.5;
    const rawS = floorMod(
      absS(currentPose.pos) + Math.cos(centerYaw) * orbitRadiusM,
      spec.circumferenceM,
    );
    const ts0 = Math.floor(rawS * INV_TILE_BASE);
    const s = rawS - ts0 * TILE_BASE_M;
    const halfW = spec.widthM * 0.5;
    const maxU = spec.ends === 'caps' ? halfW * 0.72 : halfW * 0.88;
    const u = clamp(currentPose.pos.u + Math.sin(centerYaw) * orbitRadiusM, -maxU, maxU);
    const orbitH = Math.max(currentPose.pos.h, meta.targetAglM);
    session.orbitTarget = {
      pos: { ts0, s, u, h: orbitH },
      orbitRadiusM,
      orbitDirection: 1,
    };
    resetFlightAutopilotState(session.guidance, 'orbit');
  } else {
    session.orbitTarget = null;
    resetFlightAutopilotState(session.guidance, 'cruise');
  }

  return session;
}

/**
 * Advances an engaged autopilot session by `dtS` seconds using `@arcward/sim`'s
 * `stepFlightAutopilot`, returning the updated `FlightAutopilotPose` (or `null` when `'off'`).
 */
export function stepAutopilotSession(
  session: FlightAutopilotSession,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM' | 'ends' | 'bands'>,
  dtS: number,
  sampleHeightM: FlightAutopilotHeightSampler | null | undefined,
  reducedMotion = false,
): FlightAutopilotPose | null {
  if (session.preset === 'off') return null;

  const safeDt = clamp(Number.isFinite(dtS) ? dtS : 1 / 60, 0.001, 0.2);
  const meta = getFlightAutopilotPreset(session.preset);
  const targetSpeed = meta.targetSpeedMps * (reducedMotion ? 0.65 : 1);
  const effectiveTargetAglM = clampAutopilotAltitudeM(
    session.targetAglOverrideM ?? meta.targetAglM,
    spec,
  );
  const mode = session.preset === 'orbit' ? 'orbit' : 'cruise';
  const stripGuard = session.stayOnLandStrip && supportsLandStripGuard(spec);

  const guidance = stepFlightAutopilot(
    session.guidance,
    {
      spec,
      pos: session.pos,
      yawRad: session.yawRad,
      speedMps: Math.max(12, session.speedMps),
      verticalSpeedMps: session.verticalSpeedMps,
      mode,
      altitudePreset: session.targetAglOverrideM === null ? meta.altitudePreset : undefined,
      targetAglM: effectiveTargetAglM,
      targetSpeedMps: targetSpeed,
      desiredHeadingRad: session.desiredHeadingRad,
      target: session.orbitTarget,
      stayOnLandStrip: stripGuard,
      reducedMotion,
      sampleHeightM: sampleHeightM ?? null,
    },
    safeDt,
  );

  // Smooth airspeed toward target cruise speed modulated by throttle command.
  const speedAlpha = clamp(safeDt * 2.2, 0, 1);
  const throttleScale = clamp(0.75 + guidance.commandedThrottle01 * 0.45, 0.7, 1.2);
  const desiredSpeed = targetSpeed * throttleScale;
  session.speedMps = clamp(
    session.speedMps + (desiredSpeed - session.speedMps) * speedAlpha,
    18,
    meta.targetSpeedMps * 1.25,
  );

  // Integrate heading yaw smoothly.
  session.yawRad = wrapAngleRad(session.yawRad + guidance.commandedYawRateRadS * safeDt);
  // Keep desiredHeadingRad anchored unless a corridor safety guard is turning us back inside;
  // when an end-cap or land-strip guard finishes banking us inward, keep cruising cleanly along
  // the new safe heading so we don't oscillate straight back into the cap/window.
  if (guidance.cylinderCapGuardActive || guidance.landStripGuardActive) {
    session.desiredHeadingRad = session.yawRad;
    session.headingSnapId = null;
  }

  // Integrate horizontal (s, u) wrap-safely around circumference C.
  const distM = session.speedMps * safeDt;
  const ds = Math.cos(session.yawRad) * distM;
  const du = Math.sin(session.yawRad) * distM;
  const rawS = floorMod(absS(session.pos) + ds, spec.circumferenceM);
  const ts0 = Math.floor(rawS * INV_TILE_BASE);
  const s = rawS - ts0 * TILE_BASE_M;

  const halfW = spec.widthM * 0.5;
  const maxU = spec.ends === 'caps' ? halfW * 0.94 : halfW * 0.96;
  const u = clamp(session.pos.u + du, -maxU, maxU);

  // Integrate vertical climb with ground-floor & cylinder-ceiling safety.
  session.verticalSpeedMps = guidance.commandedClimbMps;
  const groundH = sampleHeightM ? sampleHeightM(ts0, s, u) : 0;
  const safeGroundH = Number.isFinite(groundH) ? groundH : 0;
  session.lastGroundH = safeGroundH;

  let nextH = session.pos.h + session.verticalSpeedMps * safeDt;
  const minFloorH = Math.max(0, safeGroundH) + 6;
  if (nextH < minFloorH) nextH = minFloorH;
  if (spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    const maxCylinderH = spec.radiusM * FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC;
    if (nextH > maxCylinderH) nextH = maxCylinderH;
  }

  const nextPos = normalisePos({ ts0, s, u, h: nextH }, spec.circumferenceM);
  session.pos = nextPos;

  // Gentle scenic horizon pitch (slightly nose-down in steady cruise, tracking climbs smoothly).
  const targetLookPitch = clamp(guidance.commandedPitchRad * 0.5 - 0.06, -0.36, 0.34);
  session.pitchRad += (targetLookPitch - session.pitchRad) * clamp(safeDt * 4.5, 0, 1);

  return {
    pos: nextPos,
    look: [session.yawRad, session.pitchRad],
  };
}

/** Builds a clean, display-ready telemetry snapshot for the autopilot HUD and dialog. */
export function buildAutopilotTelemetry(
  session: FlightAutopilotSession,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'ends' | 'bands'> | null | undefined,
): FlightAutopilotTelemetry {
  const active = session.preset !== 'off';
  const activeGuards: string[] = [];
  if (active) {
    if (session.guidance.cliffAvoidanceActive) activeGuards.push('Cliff Avoid');
    if (session.guidance.cylinderCapGuardActive) activeGuards.push('End-Cap Turn');
    if (session.guidance.cylinderCeilingGuardActive) activeGuards.push('Axis Ceiling');
    if (session.guidance.landStripGuardActive) activeGuards.push('Land Strip');
  }
  const headingDeg = Math.round(floorMod(session.yawRad * RAD_TO_DEG, 360));
  const bankDeg = Math.round(session.guidance.commandedBankRad * RAD_TO_DEG);
  const aglM = Math.max(0, session.pos.h - Math.max(0, session.lastGroundH));
  const meta = getFlightAutopilotPreset(session.preset);
  const targetAglM = active
    ? Math.round(clampAutopilotAltitudeM(session.targetAglOverrideM ?? meta.targetAglM, spec))
    : 0;
  const corridor = resolveOneillStripCorridor(
    spec,
    session.pos,
    session.stayOnLandStrip,
    active && session.guidance.landStripGuardActive,
  );

  return {
    preset: session.preset,
    active,
    altitudeM: Math.round(session.pos.h),
    aglM: Math.round(aglM),
    targetAglM,
    altitudePresetId: session.altitudePresetId,
    speedMps: Math.round(active ? session.speedMps : 0),
    headingDeg,
    headingSnapId: session.headingSnapId,
    bankDeg,
    activeGuards,
    stayOnLandStrip: session.stayOnLandStrip,
    supportsLandStrip: corridor.supported,
    corridor,
  };
}
