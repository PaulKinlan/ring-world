// Standalone deterministic simulation for No Man's Sky-style Craft Boost Overdrive,
// Supersonic Mach 0.0..2.2 Shock Cone, Thermal Slingshots, Boost-Gate Chains (1x..8x),
// and Larry Niven Ringworld Feline Sky-Rider V-Formation Escort Patrols.
//
// Zero Math.random(), zero Date.now(), zero raw performance.now(), NaN/-0-safe.

export type LabPresetId = 'orbital-dawn' | 'supersonic-mach' | 'shadow-eclipse' | 'oneill-banded';

export type RollDirection = 'left' | 'right';
export type TravelDirection = 'spinward' | 'antispinward';
export type PatrolBehaviorState = 'patrol-v' | 'wing-rock-greet' | 'flanking-escort';

export interface LabPresetSpec {
  readonly id: LabPresetId;
  readonly label: string;
  readonly subtitle: string;
  readonly radiusM: number;
  readonly gravityG: number;
  readonly isBandedCylinder: boolean;
  readonly bandPairs: number;
  readonly eclipseShadowFactor: number;
  readonly patrolCount: 3 | 4 | 5;
  readonly initialMach: number;
  readonly initialPatrolOffsetM: number;
  readonly ringLabel: string;
}

export const LAB_PRESETS: Readonly<Record<LabPresetId, LabPresetSpec>> = Object.freeze({
  'orbital-dawn': {
    id: 'orbital-dawn',
    label: 'Orbital Dawn Escort',
    subtitle: 'Great Ringworld dawn horizon · 4-craft Kzinti V-patrol closing into flanking escort',
    radiusM: 152_978_000_000,
    gravityG: 1.0,
    isBandedCylinder: false,
    bandPairs: 0,
    eclipseShadowFactor: 0.0,
    patrolCount: 4,
    initialMach: 0.58,
    initialPatrolOffsetM: 395,
    ringLabel: 'Great Ring (R = 1.53e11 m)',
  },
  'supersonic-mach': {
    id: 'supersonic-mach',
    label: 'Supersonic Mach Run',
    subtitle: 'High-Mach 1.8..2.2 shock-cone corridor · 1x..8x boost-gate chain & thermal slingshots',
    radiusM: 152_978_000_000,
    gravityG: 1.0,
    isBandedCylinder: false,
    bandPairs: 0,
    eclipseShadowFactor: 0.0,
    patrolCount: 5,
    initialMach: 1.48,
    initialPatrolOffsetM: 610,
    ringLabel: 'Great Ring (Mach Corridor)',
  },
  'shadow-eclipse': {
    id: 'shadow-eclipse',
    label: 'Shadow-Square Eclipse',
    subtitle: 'Bishop Ring twilight eclipse · 5-craft patrol & noticeable antispinward Coriolis drop',
    radiusM: 1_000_000,
    gravityG: 1.0,
    isBandedCylinder: false,
    bandPairs: 0,
    eclipseShadowFactor: 0.72,
    patrolCount: 5,
    initialMach: 0.92,
    initialPatrolOffsetM: 240,
    ringLabel: 'Bishop Ring (R = 1,000 km)',
  },
  'oneill-banded': {
    id: 'oneill-banded',
    label: "O'Neill Banded Cylinder",
    subtitle: 'Island Three 3+3 Option B strips · 3-craft patrol keeping strictly over land bands',
    radiusM: 3_200,
    gravityG: 1.0,
    isBandedCylinder: true,
    bandPairs: 3,
    eclipseShadowFactor: 0.12,
    patrolCount: 3,
    initialMach: 0.42,
    initialPatrolOffsetM: 185,
    ringLabel: 'Island Three Banded (R = 3.2 km, 3+3 strips)',
  },
});

/** WCAG AA-verified color palette tokens (>= 4.5:1 on their target surfaces). */
export const LAB_PALETTE = Object.freeze({
  pageBg: '#090e17',
  panelBg: '#101827',
  viewportBg: '#070b14',
  textPrimary: '#eef4fb',
  textMuted: '#b5c6da',
  accentText: '#7dd3fc',
  activeBtnBg: '#38bdf8',
  activeBtnText: '#07111d',
  btnBg: '#172338',
  btnText: '#eef4fb',
  escortText: '#6ee7b7',
  thermalText: '#fde047',
  overheatBg: '#7f1d1d',
  overheatText: '#fee2e2',
  warningText: '#fca5a5',
  coneStroke: '#7dd3fc',
  diamondFill: '#bae6fd',
  riderFill: '#fbbf24',
  gateStroke: '#34d399',
  thermalStroke: '#facc15',
});

const STANDARD_GRAVITY_MPS2 = 9.80665;
const SPEED_OF_SOUND_MPS = 340.29;
const MAX_MACH = 2.2;
const MAX_SPEED_MPS = SPEED_OF_SOUND_MPS * MAX_MACH; // ~748.6 m/s
const CRUISE_MIN_MPS = 75;
const THERMAL_CAPTURE_HALF_S = 140;
const THERMAL_CAPTURE_HALF_H = 190;
const GATE_CAPTURE_HALF_S = 95;
const GATE_CAPTURE_HALF_H = 145;
const GREET_RADIUS_M = 420;
const ESCORT_RADIUS_M = 240;

export interface SkyRiderCraft {
  readonly id: number;
  readonly slotIndex: number;
  readonly sM: number;
  readonly uM: number;
  readonly hM: number;
  readonly speedMps: number;
  readonly bankDeg: number;
  readonly wingRockDeg: number;
  readonly behavior: PatrolBehaviorState;
  readonly greeted: boolean;
}

export interface ThermalColumn {
  readonly id: number;
  readonly sM: number;
  readonly hCenterM: number;
  readonly strengthMps: number;
}

export interface BoostGate {
  readonly id: number;
  readonly sM: number;
  readonly hM: number;
  readonly cleared: boolean;
}

export interface FlightHudState {
  readonly presetId: LabPresetId;
  readonly ringLabel: string;
  readonly simTimeS: number;
  readonly sM: number;
  readonly uM: number;
  readonly hM: number;
  readonly verticalVelMps: number;
  readonly speedMps: number;
  readonly mach: number;
  readonly direction: TravelDirection;
  readonly spinVelocityMps: number;
  readonly effectiveG: number;
  readonly sonicConeStrength: number;
  readonly shockDiamondCount: number;
  readonly shockDiamondPulse: number;
  readonly heatPct: number;
  readonly overheated: boolean;
  readonly boostActive: boolean;
  readonly boostOverdriveLevel: number;
  readonly barrelRollDir: RollDirection | null;
  readonly barrelRollPhaseRad: number;
  readonly barrelRollActive: boolean;
  readonly splitSActive: boolean;
  readonly splitSProgress: number;
  readonly comboChain: number;
  readonly comboTimerS: number;
  readonly thermalSlingshotActive: boolean;
  readonly patrolState: PatrolBehaviorState;
  readonly greetedCount: number;
  readonly onWindowStrip: boolean;
  readonly reducedMotion: boolean;
  readonly riders: readonly SkyRiderCraft[];
  readonly thermals: readonly ThermalColumn[];
  readonly gates: readonly BoostGate[];
}

export interface FlightSimControls {
  readonly boost?: boolean;
  readonly throttle?: number;
  readonly pitchTarget?: number;
}

export interface FlightSimMutableState {
  presetId: LabPresetId;
  reducedMotion: boolean;
  simTimeS: number;
  tickCount: number;
  rngState: number;
  sM: number;
  uM: number;
  hM: number;
  verticalVelMps: number;
  speedMps: number;
  directionSign: 1 | -1;
  heatPct: number;
  overheated: boolean;
  boostRequested: boolean;
  barrelRollDir: RollDirection | null;
  barrelRollTimerS: number;
  splitSTimerS: number;
  splitSFlipped: boolean;
  comboChain: number;
  comboTimerS: number;
  thermalSlingshotActive: boolean;
  riders: {
    id: number;
    slotIndex: number;
    sM: number;
    uM: number;
    hM: number;
    speedMps: number;
    bankDeg: number;
    wingRockDeg: number;
    behavior: PatrolBehaviorState;
    greeted: boolean;
  }[];
  thermals: {
    id: number;
    sM: number;
    hCenterM: number;
    strengthMps: number;
  }[];
  gates: {
    id: number;
    sM: number;
    hM: number;
    cleared: boolean;
  }[];
  nextEntityId: number;
}

export function normZero(v: number, fallback = 0): number {
  if (!Number.isFinite(v)) return fallback;
  return v + 0;
}

export function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return x < lo ? lo : x > hi ? hi : x;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Deterministic SplitMix32 PRNG returning [0, 1) without Math.random(). */
export function nextDeterministicUnit(state: { rngState: number }): number {
  let z = (state.rngState + 0x9e37_79b9) | 0;
  state.rngState = z;
  z = Math.imul(z ^ (z >>> 16), 0x85eb_ca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2_ae35);
  z = z ^ (z >>> 16);
  return (z >>> 0) / 4_294_967_296;
}

/**
 * Rule-7 centrifugal spin speed `v_spin = sqrt(g0 * R)` and apparent gravity
 * `g_eff = ((v_spin + dirSign * v_ground)^2) / (R * g0)`.
 */
export function computeRingCoriolisGravity(
  radiusM: number,
  gravityG: number,
  signedGroundSpeedMps: number,
): { readonly spinVelocityMps: number; readonly effectiveG: number } {
  const safeR = Math.max(100, normZero(radiusM, 1_000_000));
  const safeG = Math.max(0.01, normZero(gravityG, 1));
  const safeV = normZero(signedGroundSpeedMps, 0);
  const g0 = safeG * STANDARD_GRAVITY_MPS2;
  const spinVelocityMps = Math.sqrt(g0 * safeR);
  const effectiveSpeed = Math.max(0, spinVelocityMps + safeV);
  const effectiveG = (effectiveSpeed * effectiveSpeed) / (safeR * STANDARD_GRAVITY_MPS2);
  return { spinVelocityMps: normZero(spinVelocityMps), effectiveG: normZero(effectiveG) };
}

/** Checks whether coordinate `sM` falls on an Option B O'Neill transparent window strip. */
export function isOneillWindowBand(preset: LabPresetSpec, sM: number): boolean {
  if (!preset.isBandedCylinder || preset.bandPairs <= 0) return false;
  const circumferenceM = 2 * Math.PI * preset.radiusM;
  const stripCount = preset.bandPairs * 2;
  const stripWidth = circumferenceM / stripCount;
  const wrapped = ((normZero(sM, 0) % circumferenceM) + circumferenceM) % circumferenceM;
  const idx = Math.floor(wrapped / stripWidth) % stripCount;
  return idx % 2 === 1;
}

/** Snaps an sM coordinate onto the nearest Option B land strip center if it falls in a window strip. */
export function clampToOneillLandStrip(preset: LabPresetSpec, sM: number): number {
  if (!preset.isBandedCylinder || preset.bandPairs <= 0) return sM;
  const circumferenceM = 2 * Math.PI * preset.radiusM;
  const stripCount = preset.bandPairs * 2;
  const stripWidth = circumferenceM / stripCount;
  const wrapped = ((normZero(sM, 0) % circumferenceM) + circumferenceM) % circumferenceM;
  const idx = Math.floor(wrapped / stripWidth) % stripCount;
  if (idx % 2 === 0) return sM;
  const distPrev = wrapped - idx * stripWidth;
  const distNext = (idx + 1) * stripWidth - wrapped;
  const delta = distPrev <= distNext ? -(distPrev + 45) : distNext + 45;
  return sM + delta;
}

/** Creates initial deterministic flight & patrol state for any preset. */
export function createFlightSimState(
  presetId: LabPresetId = 'orbital-dawn',
  reducedMotion = false,
): FlightSimMutableState {
  const preset = LAB_PRESETS[presetId] ?? LAB_PRESETS['orbital-dawn'];
  const seedMap: Record<LabPresetId, number> = {
    'orbital-dawn': 0x4b5a_1101,
    'supersonic-mach': 0x4b5a_2202,
    'shadow-eclipse': 0x4b5a_3303,
    'oneill-banded': 0x4b5a_4404,
  };
  const state: FlightSimMutableState = {
    presetId: preset.id,
    reducedMotion: Boolean(reducedMotion),
    simTimeS: 0,
    tickCount: 0,
    rngState: seedMap[preset.id],
    sM: preset.isBandedCylinder ? 1_250 : 0,
    uM: 0,
    hM: preset.isBandedCylinder ? 320 : 620,
    verticalVelMps: 0,
    speedMps: clamp(preset.initialMach * SPEED_OF_SOUND_MPS, CRUISE_MIN_MPS, MAX_SPEED_MPS),
    directionSign: 1,
    heatPct: preset.id === 'supersonic-mach' ? 32 : 8,
    overheated: false,
    boostRequested: false,
    barrelRollDir: null,
    barrelRollTimerS: 0,
    splitSTimerS: 0,
    splitSFlipped: false,
    comboChain: 1,
    comboTimerS: 0,
    thermalSlingshotActive: false,
    riders: [],
    thermals: [],
    gates: [],
    nextEntityId: 1,
  };

  for (let i = 0; i < preset.patrolCount; i += 1) {
    const rowRank = Math.ceil(i / 2);
    const side = i === 0 ? 0 : i % 2 === 1 ? -1 : 1;
    const rawS = state.sM + preset.initialPatrolOffsetM - rowRank * 68;
    const safeS = preset.isBandedCylinder ? clampToOneillLandStrip(preset, rawS) : rawS;
    state.riders.push({
      id: state.nextEntityId++,
      slotIndex: i,
      sM: safeS,
      uM: side * rowRank * 55,
      hM: state.hM + 38 - rowRank * 8,
      speedMps: Math.max(125, state.speedMps * 0.92),
      bankDeg: side * 6,
      wingRockDeg: 0,
      behavior: 'patrol-v',
      greeted: false,
    });
  }

  for (let i = 0; i < 4; i += 1) {
    const jitter = (nextDeterministicUnit(state) - 0.5) * 180;
    state.thermals.push({
      id: state.nextEntityId++,
      sM: state.sM + 480 + i * 760 + jitter,
      hCenterM: state.hM - 40 + nextDeterministicUnit(state) * 180,
      strengthMps: 18 + Math.round(nextDeterministicUnit(state) * 14),
    });
  }

  for (let i = 0; i < 5; i += 1) {
    const wave = Math.sin(i * 1.15) * 75;
    state.gates.push({
      id: state.nextEntityId++,
      sM: state.sM + 420 + i * 540,
      hM: clamp(state.hM + wave, 140, 1_400),
      cleared: false,
    });
  }

  return state;
}

export function triggerBarrelRoll(state: FlightSimMutableState, dir: RollDirection): void {
  if (state.barrelRollTimerS > 0.05) return;
  state.barrelRollDir = dir;
  state.barrelRollTimerS = 0.85;
  state.uM += (dir === 'left' ? -1 : 1) * 42;
}

export function triggerSplitSReversal(state: FlightSimMutableState): void {
  if (state.splitSTimerS > 0.05) return;
  state.splitSTimerS = 1.15;
  state.splitSFlipped = false;
}

export function triggerManualOverheatVent(state: FlightSimMutableState): void {
  state.heatPct = Math.max(0, state.heatPct - 42);
  if (state.heatPct < 45) state.overheated = false;
}

/** Advances the simulation deterministically by `dtS` seconds and returns the HUD snapshot. */
export function stepFlightSim(
  state: FlightSimMutableState,
  dtS: number,
  controls: FlightSimControls = {},
): FlightHudState {
  const preset = LAB_PRESETS[state.presetId] ?? LAB_PRESETS['orbital-dawn'];
  const dt = clamp(normZero(dtS, 1 / 60), 0, 0.1);
  state.simTimeS = normZero(state.simTimeS + dt);
  state.tickCount += 1;

  if (controls.boost !== undefined) state.boostRequested = Boolean(controls.boost);
  const boostActive = state.boostRequested && !state.overheated;

  // 1. Speed, Boost Overdrive, and Thermal Capacitor dynamics.
  const cruiseBase = preset.id === 'supersonic-mach' ? 460 : 215;
  const comboBonus = (state.comboChain - 1) * 28;
  const targetMaxSpeed = boostActive
    ? Math.min(MAX_SPEED_MPS, 690 + comboBonus * 0.45)
    : clamp(cruiseBase + comboBonus * 0.35, CRUISE_MIN_MPS, 490);

  if (boostActive) {
    const accel = 225 + (state.comboChain - 1) * 14;
    state.speedMps = Math.min(MAX_SPEED_MPS, state.speedMps + accel * dt);
    state.heatPct = Math.min(100, state.heatPct + 24.5 * dt);
    if (state.heatPct >= 100) {
      state.overheated = true;
    }
  } else {
    const bleed = state.overheated ? 26.0 : 19.5;
    state.heatPct = Math.max(0, state.heatPct - bleed * dt);
    if (state.overheated && state.heatPct <= 28) {
      state.overheated = false;
    }
    const drag = (state.speedMps - targetMaxSpeed) * (state.speedMps > targetMaxSpeed ? 1.45 : 2.1);
    state.speedMps = clamp(state.speedMps - drag * dt, CRUISE_MIN_MPS, MAX_SPEED_MPS);
  }

  // 2. Barrel-Roll Evade & Split-S Reversal timers.
  if (state.barrelRollTimerS > 0) {
    state.barrelRollTimerS = Math.max(0, state.barrelRollTimerS - dt);
    if (state.barrelRollTimerS === 0) state.barrelRollDir = null;
  }
  if (state.splitSTimerS > 0) {
    state.splitSTimerS = Math.max(0, state.splitSTimerS - dt);
    if (!state.splitSFlipped && state.splitSTimerS <= 0.575) {
      state.directionSign = state.directionSign === 1 ? -1 : 1;
      state.splitSFlipped = true;
      state.hM = Math.max(95, state.hM - 34);
    }
  }

  // 3. Position integration & Thermal Slingshot updrafts.
  const dirSign = state.directionSign;
  state.sM = normZero(state.sM + dirSign * state.speedMps * dt);

  let inThermal = false;
  let thermalLift = 0;
  for (const th of state.thermals) {
    const ds = Math.abs(th.sM - state.sM);
    const dh = Math.abs(th.hCenterM - state.hM);
    if (ds <= THERMAL_CAPTURE_HALF_S && dh <= THERMAL_CAPTURE_HALF_H) {
      inThermal = true;
      thermalLift = Math.max(thermalLift, th.strengthMps);
    }
  }
  state.thermalSlingshotActive = inThermal;
  if (inThermal) {
    state.verticalVelMps = clamp(state.verticalVelMps + thermalLift * 2.4 * dt, -35, 58);
    state.heatPct = Math.max(0, state.heatPct - 11.0 * dt);
    state.speedMps = Math.min(MAX_SPEED_MPS, state.speedMps + 22 * dt);
  } else {
    const pitchBias = clamp(normZero(controls.pitchTarget ?? 0, 0), -1, 1) * 42;
    const cruiseHeight = preset.isBandedCylinder ? 320 : 640;
    const levelRestore = (cruiseHeight - state.hM) * 0.16 + pitchBias;
    state.verticalVelMps += (levelRestore - state.verticalVelMps * 2.2) * dt;
  }
  const maxAlt = preset.isBandedCylinder ? preset.radiusM * 0.45 : 2_400;
  state.hM = clamp(state.hM + state.verticalVelMps * dt, 70, maxAlt);

  // Recycle thermals smoothly ahead of travel direction.
  for (const th of state.thermals) {
    const ahead = (th.sM - state.sM) * dirSign;
    if (ahead < -420) {
      th.sM = state.sM + dirSign * (2_150 + nextDeterministicUnit(state) * 650);
      th.hCenterM = clamp(
        state.hM + (nextDeterministicUnit(state) - 0.5) * 260,
        140,
        Math.min(1_250, maxAlt * 0.8),
      );
      th.strengthMps = 18 + Math.round(nextDeterministicUnit(state) * 14);
    }
  }

  // 4. Boost-Gate Combo Chain (1x..8x).
  if (state.comboTimerS > 0) {
    state.comboTimerS = Math.max(0, state.comboTimerS - dt);
    if (state.comboTimerS === 0) state.comboChain = 1;
  }
  for (const gate of state.gates) {
    const ds = Math.abs(gate.sM - state.sM);
    const dh = Math.abs(gate.hM - state.hM);
    if (!gate.cleared && ds <= GATE_CAPTURE_HALF_S && dh <= GATE_CAPTURE_HALF_H) {
      gate.cleared = true;
      state.comboChain = Math.min(8, state.comboChain + 1);
      state.comboTimerS = 6.5;
      state.speedMps = Math.min(MAX_SPEED_MPS, state.speedMps + 36);
      state.heatPct = Math.max(0, state.heatPct - 14);
    }
    const ahead = (gate.sM - state.sM) * dirSign;
    if (ahead < -320) {
      gate.cleared = false;
      gate.sM = state.sM + dirSign * (2_250 + nextDeterministicUnit(state) * 420);
      gate.hM = clamp(
        state.hM + (nextDeterministicUnit(state) - 0.5) * 210,
        140,
        Math.min(1_250, maxAlt * 0.8),
      );
    }
  }

  // 5. Feline Sky-Rider 3..5-craft V-Formation Patrol, Wing-Rock Greeting, and Flanking Escort.
  let patrolState: PatrolBehaviorState = 'patrol-v';
  let greetedCount = 0;
  for (const rider of state.riders) {
    const rowRank = Math.ceil(rider.slotIndex / 2);
    const side = rider.slotIndex === 0 ? 0 : rider.slotIndex % 2 === 1 ? -1 : 1;
    const dist = Math.hypot(rider.sM - state.sM, rider.hM - state.hM);

    if (dist <= ESCORT_RADIUS_M) {
      rider.behavior = 'flanking-escort';
      rider.greeted = true;
      patrolState = 'flanking-escort';
    } else if (dist <= GREET_RADIUS_M) {
      rider.behavior = 'wing-rock-greet';
      rider.greeted = true;
      if (patrolState !== 'flanking-escort') patrolState = 'wing-rock-greet';
    } else {
      rider.behavior = 'patrol-v';
    }
    if (rider.greeted) greetedCount += 1;

    const targetOffsetS =
      rider.behavior === 'flanking-escort'
        ? -dirSign * (48 + rowRank * 52)
        : dirSign * (180 - rowRank * 58);
    const desiredS = state.sM + targetOffsetS;
    const closingDelta = desiredS - rider.sM;
    const matchSpeed = clamp(state.speedMps + closingDelta * 1.15 * dirSign, 110, MAX_SPEED_MPS);
    rider.speedMps += (matchSpeed - rider.speedMps) * Math.min(1, 5.0 * dt);
    rider.sM += dirSign * rider.speedMps * dt + closingDelta * Math.min(1, 1.4 * dt);

    if (preset.isBandedCylinder && isOneillWindowBand(preset, rider.sM)) {
      rider.sM = clampToOneillLandStrip(preset, rider.sM);
    }

    const desiredH = clamp(state.hM + 34 - rowRank * 10, 90, maxAlt);
    rider.hM += (desiredH - rider.hM) * Math.min(1, 3.2 * dt);
    rider.uM += (side * rowRank * 52 - rider.uM) * Math.min(1, 2.5 * dt);

    const baseBank = side * (rider.behavior === 'flanking-escort' ? 14 : 7);
    const rock =
      !state.reducedMotion && rider.behavior === 'wing-rock-greet'
        ? Math.sin(state.simTimeS * 9.5 + rider.slotIndex * 0.9) * 18
        : 0;
    rider.bankDeg = normZero(baseBank + rock);
    rider.wingRockDeg = normZero(rock);
  }

  const mach = clamp(state.speedMps / SPEED_OF_SOUND_MPS, 0, MAX_MACH);
  const sonicConeStrength = smoothstep(0.92, 1.18, mach);
  const shockDiamondCount =
    mach >= 0.96 ? Math.min(7, 2 + Math.floor((mach - 0.9) * 3.8) + (boostActive ? 1 : 0)) : 0;
  const shockDiamondPulse =
    state.reducedMotion || shockDiamondCount === 0
      ? 1
      : 0.72 + 0.28 * Math.sin(state.simTimeS * 14);

  const barrelProgress = state.barrelRollTimerS > 0 ? 1 - state.barrelRollTimerS / 0.85 : 0;
  const barrelRollPhaseRad =
    !state.reducedMotion && state.barrelRollTimerS > 0
      ? (state.barrelRollDir === 'left' ? -1 : 1) * barrelProgress * 2 * Math.PI
      : 0;

  const { spinVelocityMps, effectiveG } = computeRingCoriolisGravity(
    preset.radiusM,
    preset.gravityG,
    dirSign * state.speedMps,
  );

  return snapshotHudState(state, preset, {
    mach,
    sonicConeStrength,
    shockDiamondCount,
    shockDiamondPulse,
    barrelRollPhaseRad,
    boostActive,
    spinVelocityMps,
    effectiveG,
    patrolState,
    greetedCount,
  });
}

function snapshotHudState(
  state: FlightSimMutableState,
  preset: LabPresetSpec,
  derived: {
    mach: number;
    sonicConeStrength: number;
    shockDiamondCount: number;
    shockDiamondPulse: number;
    barrelRollPhaseRad: number;
    boostActive: boolean;
    spinVelocityMps: number;
    effectiveG: number;
    patrolState: PatrolBehaviorState;
    greetedCount: number;
  },
): FlightHudState {
  return {
    presetId: preset.id,
    ringLabel: preset.ringLabel,
    simTimeS: normZero(state.simTimeS),
    sM: normZero(state.sM),
    uM: normZero(state.uM),
    hM: normZero(state.hM),
    verticalVelMps: normZero(state.verticalVelMps),
    speedMps: normZero(state.speedMps),
    mach: normZero(derived.mach),
    direction: state.directionSign === 1 ? 'spinward' : 'antispinward',
    spinVelocityMps: derived.spinVelocityMps,
    effectiveG: derived.effectiveG,
    sonicConeStrength: normZero(derived.sonicConeStrength),
    shockDiamondCount: derived.shockDiamondCount,
    shockDiamondPulse: normZero(derived.shockDiamondPulse),
    heatPct: normZero(state.heatPct),
    overheated: state.overheated,
    boostActive: derived.boostActive,
    boostOverdriveLevel: derived.boostActive ? clamp((derived.mach - 0.8) / 1.4, 0.15, 1) : 0,
    barrelRollDir: state.barrelRollDir,
    barrelRollPhaseRad: normZero(derived.barrelRollPhaseRad),
    barrelRollActive: state.barrelRollTimerS > 0,
    splitSActive: state.splitSTimerS > 0,
    splitSProgress: state.splitSTimerS > 0 ? normZero(1 - state.splitSTimerS / 1.15) : 0,
    comboChain: state.comboChain,
    comboTimerS: normZero(state.comboTimerS),
    thermalSlingshotActive: state.thermalSlingshotActive,
    patrolState: derived.patrolState,
    greetedCount: derived.greetedCount,
    onWindowStrip: isOneillWindowBand(preset, state.sM),
    reducedMotion: state.reducedMotion,
    riders: state.riders.map((r) => ({ ...r })),
    thermals: state.thermals.map((t) => ({ ...t })),
    gates: state.gates.map((g) => ({ ...g })),
  };
}

/** Returns current HUD snapshot without advancing simulation clock (`dt = 0`). */
export function readFlightHudState(state: FlightSimMutableState): FlightHudState {
  return stepFlightSim(state, 0);
}

/** Parses hex `#rrggbb` into WCAG relative luminance `0.2126 R + 0.7152 G + 0.0722 B`. */
export function relativeLuminance(hex: string): number {
  const clean = hex.trim().replace(/^#/, '');
  const r8 = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g8 = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b8 = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r8) + 0.7152 * lin(g8) + 0.0722 * lin(b8);
}

/** Computes WCAG 2.1 contrast ratio `(L1 + 0.05) / (L2 + 0.05)`. */
export function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}
