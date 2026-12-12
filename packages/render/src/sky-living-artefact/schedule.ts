// Deterministic CPU scheduler for `?flags=sky-living-artefact-signals` (#180):
//   1. Shadow-plate station-keeping thruster pulses (`light.kind === 'squares'`)
//   2. Rim-wall breach atmospheric venting plumes (`rimWallHeightM > 0`, failing/wrecked)
//   3. Arch transit & survey telemetry beacons (far arch surface)
//   4. Artificial dead/dim-segment fault discharge wisps (`@arcward/light` mask anchors)
//
// Zero DOM dependencies, zero Math.random(), zero per-frame heap allocations, and strictly
// <= 0.25 Hz smooth temporal envelopes (well below the WCAG 2.2 SC 2.3.1 3 Hz threshold).
import {
  type Condition,
  floorMod,
  type LightSample,
  type RingSpec,
  type Seed,
} from '@arcward/core';
import {
  ARTIFICIAL_SEGMENTS,
  type ArtificialSegmentMasks,
  artificialSegmentMasksInto,
  createLightSample,
} from '@arcward/light';
import { ringFraction } from '../frame/view.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { windowBandPairCount } from '../sky/oneill.ts';

/** Seam margin keeping arch beacons off O'Neill Option B glass window borders. */
const ONEILL_WINDOW_SEAM_MARGIN = 0.015;

/** Returns the number of alternating land+window band pairs on O'Neill Option B cylinders (`0` otherwise). */
export function skyLivingArtefactOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  if (ring.bands === undefined && ring.generator === 'oneill-banded-v1') return 3;
  return 0;
}

/** Returns true when circumferential fraction `sNorm` falls inside an O'Neill Option B glass window bay (incl. seam margin). */
export function isSkyLivingArtefactSNormInOneillWindow(
  ring: RingSpec | null | undefined,
  sNorm: number,
): boolean {
  if (!Number.isFinite(sNorm)) return false;
  const pairs = skyLivingArtefactOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const p = floorMod(sNorm * pairs, 1);
  return (
    p >= 0.5 - ONEILL_WINDOW_SEAM_MARGIN ||
    p < ONEILL_WINDOW_SEAM_MARGIN ||
    p > 1 - ONEILL_WINDOW_SEAM_MARGIN
  );
}

/** Bounded uniform slot limits matching `signals.wgsl`. */
export const MAX_THRUSTER_SLOTS = 4;
export const MAX_VENT_SLOTS = 4;
export const MAX_BEACON_SLOTS = 4;
export const MAX_FAULT_SLOTS = 4;
export const MAX_SIGNAL_QUADS =
  MAX_THRUSTER_SLOTS + MAX_VENT_SLOTS + MAX_BEACON_SLOTS + MAX_FAULT_SLOTS;

/** Upper bound on temporal pulse frequency (Hz) for every signal slot (`<< 3 Hz` WCAG gate). */
export const MAX_ENVELOPE_HZ = 0.25;

const TWO_PI = Math.PI * 2;
const INV_TWO_PI = 1 / TWO_PI;
const ARTIFICIAL_TRACK_RADIUS_OVER_R = 0.72;

export interface ThrusterSlot {
  active: boolean;
  dirX: number;
  dirY: number;
  dirZ: number;
  axisX: number;
  axisY: number;
  axisZ: number;
  angularRadiusRad: number;
  r: number;
  g: number;
  b: number;
  pulsePhase: number;
}

export interface VentSlot {
  active: boolean;
  sNorm: number;
  sideSign: -1 | 1;
  dirX: number;
  dirY: number;
  dirZ: number;
  axisX: number;
  axisY: number;
  axisZ: number;
  angularRadiusRad: number;
  r: number;
  g: number;
  b: number;
  spreadRad: number;
}

export interface BeaconSlot {
  active: boolean;
  sNorm: number;
  uNorm: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  axisX: number;
  axisY: number;
  axisZ: number;
  angularRadiusRad: number;
  r: number;
  g: number;
  b: number;
}

export interface FaultSlot {
  active: boolean;
  segmentIndex: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  axisX: number;
  axisY: number;
  axisZ: number;
  angularRadiusRad: number;
  r: number;
  g: number;
  b: number;
}

export interface SignalPools {
  thrusterCount: number;
  ventCount: number;
  beaconCount: number;
  faultCount: number;
  readonly thrusters: ThrusterSlot[];
  readonly vents: VentSlot[];
  readonly beacons: BeaconSlot[];
  readonly faults: FaultSlot[];
  readonly _camLight: LightSample;
  readonly _siteLight: LightSample;
  readonly _masks: ArtificialSegmentMasks;
  readonly _candidateSegs: Int32Array;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Folds a 64-bit `Seed` (`bigint`) or number deterministically into an unsigned 32-bit seed. */
export function seedToU32(seed: Seed | number): number {
  if (typeof seed === 'bigint') {
    return Number((seed ^ (seed >> 32n)) & 0xffff_ffffn) >>> 0;
  }
  return typeof seed === 'number' && Number.isFinite(seed) ? seed >>> 0 : 0;
}

/** Pure 32-bit avalanche mixer (bit-exact across all JS engines). */
export function mix32(x: number): number {
  let h = x | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function hashFloat(seed: Seed | number, saltA: number, saltB: number): number {
  const s32 = seedToU32(seed);
  const h = mix32(s32 ^ Math.imul(saltA | 0, 0x9e3779b1) ^ Math.imul(saltB | 0, 0x27d4eb2d));
  return h / 4_294_967_296;
}

/** Smooth C1 periodic duty-cycle pulse in `[0, 1]` at frequency `1 / periodS <= 0.25 Hz`. */
function smoothPulse(timeS: number, periodS: number, phaseFrac: number, dutyFrac: number): number {
  const safePeriod = Math.max(4, periodS);
  const cyc = floorMod(timeS / safePeriod + phaseFrac, 1);
  if (cyc >= dutyFrac) return 0;
  const s = Math.sin((Math.PI * cyc) / dutyFrac);
  return s * s;
}

/** Smooth continuous breathing wave in `[floor, 1]` at `<= 0.2 Hz`. */
function smoothHarmonic(timeS: number, periodS: number, phaseFrac: number, floor: number): number {
  const safePeriod = Math.max(5, periodS);
  const phase = TWO_PI * floorMod(timeS / safePeriod + phaseFrac, 1);
  const s = 0.5 - 0.5 * Math.cos(phase);
  return floor + (1 - floor) * s;
}

interface ConditionCounts {
  readonly thrusters: number;
  readonly vents: number;
  readonly beacons: number;
  readonly faults: number;
  readonly gain: number;
}

const COUNTS_PRISTINE: ConditionCounts = { thrusters: 0, vents: 0, beacons: 0, faults: 0, gain: 0 };
const COUNTS_WEATHERED: ConditionCounts = {
  thrusters: 2,
  vents: 0,
  beacons: 2,
  faults: 1,
  gain: 0.45,
};
const COUNTS_FAILING: ConditionCounts = {
  thrusters: 3,
  vents: 2,
  beacons: 3,
  faults: 3,
  gain: 0.78,
};
const COUNTS_WRECKED: ConditionCounts = {
  thrusters: 4,
  vents: 4,
  beacons: 4,
  faults: 4,
  gain: 1.0,
};

function countsForCondition(condition: Condition): ConditionCounts {
  switch (condition) {
    case 'pristine':
      return COUNTS_PRISTINE;
    case 'weathered':
      return COUNTS_WEATHERED;
    case 'failing':
      return COUNTS_FAILING;
    case 'wrecked':
      return COUNTS_WRECKED;
    default:
      return COUNTS_PRISTINE;
  }
}

/** Allocates reusable signal slot pools for zero-allocation per-frame evaluation. */
export function createSignalPools(): SignalPools {
  const thrusters: ThrusterSlot[] = [];
  for (let i = 0; i < MAX_THRUSTER_SLOTS; i++) {
    thrusters.push({
      active: false,
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      axisX: 1,
      axisY: 0,
      axisZ: 0,
      angularRadiusRad: 0.01,
      r: 0,
      g: 0,
      b: 0,
      pulsePhase: 0,
    });
  }
  const vents: VentSlot[] = [];
  for (let i = 0; i < MAX_VENT_SLOTS; i++) {
    vents.push({
      active: false,
      sNorm: 0,
      sideSign: 1,
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      axisX: 0,
      axisY: 0,
      axisZ: 1,
      angularRadiusRad: 0.02,
      r: 0,
      g: 0,
      b: 0,
      spreadRad: 0.45,
    });
  }
  const beacons: BeaconSlot[] = [];
  for (let i = 0; i < MAX_BEACON_SLOTS; i++) {
    beacons.push({
      active: false,
      sNorm: 0,
      uNorm: 0,
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      axisX: 1,
      axisY: 0,
      axisZ: 0,
      angularRadiusRad: 0.01,
      r: 0,
      g: 0,
      b: 0,
    });
  }
  const faults: FaultSlot[] = [];
  for (let i = 0; i < MAX_FAULT_SLOTS; i++) {
    faults.push({
      active: false,
      segmentIndex: 0,
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      axisX: 1,
      axisY: 0,
      axisZ: 0,
      angularRadiusRad: 0.015,
      r: 0,
      g: 0,
      b: 0,
    });
  }
  return {
    thrusterCount: 0,
    ventCount: 0,
    beaconCount: 0,
    faultCount: 0,
    thrusters,
    vents,
    beacons,
    faults,
    _camLight: createLightSample(),
    _siteLight: createLightSample(),
    _masks: { deadMask: 0, dimMask: 0 },
    _candidateSegs: new Int32Array(ARTIFICIAL_SEGMENTS),
  };
}

function resetPools(pools: SignalPools): void {
  pools.thrusterCount = 0;
  pools.ventCount = 0;
  pools.beaconCount = 0;
  pools.faultCount = 0;
  for (let i = 0; i < pools.thrusters.length; i++) {
    const t = pools.thrusters[i];
    if (t) t.active = false;
  }
  for (let i = 0; i < pools.vents.length; i++) {
    const v = pools.vents[i];
    if (v) v.active = false;
  }
  for (let i = 0; i < pools.beacons.length; i++) {
    const b = pools.beacons[i];
    if (b) b.active = false;
  }
  for (let i = 0; i < pools.faults.length; i++) {
    const f = pools.faults[i];
    if (f) f.active = false;
  }
}

function evaluateThrustersInto(
  ring: RingSpec,
  effectiveCondition: Condition,
  camSNorm: number,
  u0OverR: number,
  rc: number,
  halfWOverR: number,
  timeS: number,
  maxCount: number,
  condGain: number,
  camSunVisible: number,
  pools: SignalPools,
): number {
  if (maxCount <= 0 || ring.light?.kind !== 'squares') return 0;
  const plates = ring.light.plates;
  if (
    !plates ||
    !(plates.count > 0) ||
    !Number.isFinite(plates.count) ||
    !(plates.plateRadiusM > 0) ||
    !Number.isFinite(plates.plateRadiusM) ||
    !(plates.periodS > 0) ||
    !Number.isFinite(plates.periodS) ||
    !Number.isFinite(plates.angularLength) ||
    !Number.isFinite(plates.phase)
  ) {
    return 0;
  }

  const pOverR = clamp(plates.plateRadiusM / ring.radiusM, 0.01, 0.99);
  const starAlpha =
    typeof ring.star?.angularRadiusRad === 'number' && Number.isFinite(ring.star.angularRadiusRad)
      ? Math.max(0.001, ring.star.angularRadiusRad)
      : 0.005;
  const zpOverR = halfWOverR * pOverR + 1.6 * starAlpha * Math.max(0, 1 - pOverR);
  const dayS = plates.periodS / plates.count;
  if (!(dayS > 0) || !Number.isFinite(dayS)) return 0;
  const rawSlotPhase = plates.count * plates.phase * INV_TWO_PI + timeS / dayS;
  if (!Number.isFinite(rawSlotPhase)) return 0;
  const slotPhase0 = floorMod(rawSlotPhase, 1);
  const halfLenNorm = 0.5 * Math.max(0, plates.angularLength) * INV_TWO_PI;
  const plateCount = Math.max(1, Math.round(plates.count));

  // Visible in twilight & night; attenuated softly at full midday glare.
  const safeCamSun = Number.isFinite(camSunVisible) ? camSunVisible : 0;
  const twilightVis = 0.25 + 0.75 * (1 - smoothstep(0.15, 0.85, safeCamSun));

  let activeCount = 0;
  for (let i = 0; i < maxCount && i < MAX_THRUSTER_SLOTS; i++) {
    const plateIdx = Math.floor(((i + hashFloat(ring.seed, 101, i)) / maxCount) * plateCount);
    const edgeSign = hashFloat(ring.seed, 111, i) < 0.5 ? -1 : 1;
    const uSign = hashFloat(ring.seed, 121, i) < 0.5 ? -1 : 1;

    const sPlateCenter = floorMod((slotPhase0 + plateIdx) / plates.count, 1);
    const sCorner = floorMod(sPlateCenter + edgeSign * halfLenNorm, 1);
    const phi = (floorMod(sCorner - camSNorm + 0.5, 1) - 0.5) * TWO_PI;

    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const vx = pOverR * sinPhi;
    const vy = uSign * zpOverR - u0OverR;
    const vz = rc - pOverR * cosPhi;
    const distOverR = Math.hypot(vx, vy, vz);
    if (!Number.isFinite(distOverR) || distOverR <= 1e-4) continue;

    const periodS = 5.5 + 3.2 * hashFloat(ring.seed, 131, i);
    const phaseFrac = hashFloat(ring.seed, 141, i);
    const duty = effectiveCondition === 'wrecked' ? 0.78 : 0.56;
    const pulse = smoothPulse(timeS, periodS, phaseFrac, duty);
    const idle =
      effectiveCondition === 'wrecked' ? 0.22 : effectiveCondition === 'failing' ? 0.12 : 0.04;
    const env = idle + (1 - idle) * pulse;
    if (env <= 0.002) continue;

    // Outward tangent jet directed along +/-s and slightly toward +/-u plate edge.
    const rawAx = edgeSign * cosPhi;
    const rawAy = uSign * 0.42;
    const rawAz = edgeSign * sinPhi;
    const aLen = Math.hypot(rawAx, rawAy, rawAz);
    const invA = aLen > 1e-6 ? 1 / aLen : 1;

    const invD = 1 / distOverR;
    const intensity = env * condGain * twilightVis * (0.95 + 0.45 * hashFloat(ring.seed, 151, i));
    if (!Number.isFinite(intensity) || intensity <= 0) continue;
    // Hot reaction-control thruster tint: ion blue-cyan core or warm amber monopropellant.
    const isIon = hashFloat(ring.seed, 161, i) > 0.42;
    const tr = isIon ? 0.42 : 1.0;
    const tg = isIon ? 0.78 : 0.62;
    const tb = isIon ? 1.0 : 0.24;

    const slot = pools.thrusters[activeCount];
    if (!slot) break;
    slot.active = true;
    slot.dirX = vx * invD;
    slot.dirY = vy * invD;
    slot.dirZ = vz * invD;
    slot.axisX = rawAx * invA;
    slot.axisY = rawAy * invA;
    slot.axisZ = rawAz * invA;
    slot.angularRadiusRad = clamp(0.011 / Math.max(distOverR, 0.25), 0.008, 0.032);
    slot.r = tr * intensity;
    slot.g = tg * intensity;
    slot.b = tb * intensity;
    slot.pulsePhase = env;
    activeCount++;
  }
  pools.thrusterCount = activeCount;
  return activeCount;
}

function evaluateRimVentsInto(
  ring: RingSpec,
  camSNorm: number,
  u0OverR: number,
  rc: number,
  halfWOverR: number,
  wallOverR: number,
  timeS: number,
  maxCount: number,
  condGain: number,
  pools: SignalPools,
  cylinderSources: boolean,
): number {
  const atmosDensity =
    typeof ring.atmosphere?.density === 'number' && Number.isFinite(ring.atmosphere.density)
      ? ring.atmosphere.density
      : 0;
  if (maxCount <= 0 || wallOverR <= 0 || atmosDensity <= 0.02) return 0;

  const rWall = Math.max(0.05, 1 - wallOverR);
  const halfW = 0.5 * ring.widthM;
  const tint = ring.atmosphere?.tintRGB;
  const safeTintR =
    typeof tint?.[0] === 'number' && Number.isFinite(tint[0]) ? clamp(tint[0], 0, 2) : 0.7;
  const safeTintG =
    typeof tint?.[1] === 'number' && Number.isFinite(tint[1]) ? clamp(tint[1], 0, 2) : 0.85;
  const safeTintB =
    typeof tint?.[2] === 'number' && Number.isFinite(tint[2]) ? clamp(tint[2], 0, 2) : 1.0;

  let activeCount = 0;
  for (let i = 0; i < maxCount && i < MAX_VENT_SLOTS; i++) {
    const sNorm = floorMod((i + 0.16 + 0.68 * hashFloat(ring.seed, 201, i)) / MAX_VENT_SLOTS, 1);
    const sideSign: -1 | 1 = (i + (hashFloat(ring.seed, 211, i) >= 0.5 ? 1 : 0)) % 2 === 0 ? 1 : -1;

    const phi = (floorMod(sNorm - camSNorm + 0.5, 1) - 0.5) * TWO_PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const ox = rWall * sinPhi;
    const oy = sideSign * halfWOverR - u0OverR;
    const oz = rc - rWall * cosPhi;
    const baseDist = Math.hypot(ox, oy, oz);
    if (!Number.isFinite(baseDist) || baseDist <= 0.008) continue;

    // Fan plume expands inward/upward above rim crest (+h radial) and slightly outward (+/-u).
    const axRaw = -sinPhi * 0.88;
    const ayRaw = sideSign * 0.47;
    const azRaw = cosPhi * 0.88;
    const aLen = Math.hypot(axRaw, ayRaw, azRaw);
    const invA = 1 / Math.max(aLen, 1e-6);
    const ax = axRaw * invA;
    const ay = ayRaw * invA;
    const az = azRaw * invA;

    const invD = 1 / baseDist;
    const odx = ox * invD;
    const ody = oy * invD;
    const odz = oz * invD;

    // Sample sunlight at the true world coordinates of the rim breach so escaping gas gleams in sun.
    let safeSkyLight = 0;
    try {
      const siteLight = frameLightAtInto(
        ring,
        sNorm * ring.circumferenceM,
        sideSign * halfW,
        timeS,
        pools._siteLight,
        cylinderSources,
      );
      if (Number.isFinite(siteLight?.skyLight)) safeSkyLight = siteLight.skyLight;
    } catch {
      safeSkyLight = 0;
    }
    const sunlit = 0.12 + 0.88 * clamp(safeSkyLight, 0, 1);

    const periodS = 10 + 6 * hashFloat(ring.seed, 221, i);
    const phaseFrac = hashFloat(ring.seed, 231, i);
    const breath = smoothHarmonic(timeS, periodS, phaseFrac, 0.48);

    const scaleBoost = clamp(0.022 / Math.max(baseDist, 0.06), 0.014, 0.062);
    // Offset cone direction slightly along plume axis so vapor extends cleanly above the crest.
    const cxRaw = odx + ax * (scaleBoost * 0.65);
    const cyRaw = ody + ay * (scaleBoost * 0.65);
    const czRaw = odz + az * (scaleBoost * 0.65);
    const cInv = 1 / Math.max(Math.hypot(cxRaw, cyRaw, czRaw), 1e-6);

    const intensity = 0.34 * condGain * breath * sunlit * clamp(0.6 + 0.4 * atmosDensity, 0.3, 1.3);
    if (!Number.isFinite(intensity) || intensity <= 0.003) continue;

    const slot = pools.vents[activeCount];
    if (!slot) break;
    slot.active = true;
    slot.sNorm = sNorm;
    slot.sideSign = sideSign;
    slot.dirX = cxRaw * cInv;
    slot.dirY = cyRaw * cInv;
    slot.dirZ = czRaw * cInv;
    slot.axisX = ax;
    slot.axisY = ay;
    slot.axisZ = az;
    slot.angularRadiusRad = scaleBoost;
    slot.r = (0.72 + 0.28 * safeTintR) * intensity;
    slot.g = (0.82 + 0.18 * safeTintG) * intensity;
    slot.b = (0.94 + 0.06 * safeTintB) * intensity;
    slot.spreadRad = 0.42 + 0.16 * hashFloat(ring.seed, 241, i);
    activeCount++;
  }
  pools.ventCount = activeCount;
  return activeCount;
}

function evaluateArchBeaconsInto(
  ring: RingSpec,
  effectiveCondition: Condition,
  camSNorm: number,
  u0OverR: number,
  rc: number,
  halfWOverR: number,
  timeS: number,
  maxCount: number,
  condGain: number,
  pools: SignalPools,
  cylinderSources: boolean,
): number {
  if (maxCount <= 0) return 0;
  const halfW = 0.5 * ring.widthM;
  const oneillPairs = skyLivingArtefactOneillBandPairCount(ring);

  let activeCount = 0;
  for (let i = 0; i < maxCount && i < MAX_BEACON_SLOTS; i++) {
    let sNorm = floorMod((i + 0.14 + 0.72 * hashFloat(ring.seed, 301, i)) / MAX_BEACON_SLOTS, 1);
    if (oneillPairs > 0 && isSkyLivingArtefactSNormInOneillWindow(ring, sNorm)) {
      const bandIdx = Math.floor(floorMod(sNorm, 1) * oneillPairs);
      const landLocal = 0.08 + 0.34 * hashFloat(ring.seed, 307, i);
      sNorm = floorMod((bandIdx + landLocal) / oneillPairs, 1);
    }
    const uNorm = (hashFloat(ring.seed, 311, i) * 2 - 1) * 0.82;

    const phi = (floorMod(sNorm - camSNorm + 0.5, 1) - 0.5) * TWO_PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const vx = sinPhi;
    const vy = uNorm * halfWOverR - u0OverR;
    const vz = rc - cosPhi;
    const distOverR = Math.hypot(vx, vy, vz);
    // Skip points immediately under the player's local ground horizon (`< 0.025 R`).
    if (!Number.isFinite(distOverR) || distOverR <= 0.025) continue;

    const periodS = 5.0 + 4.0 * hashFloat(ring.seed, 321, i);
    const phaseFrac = hashFloat(ring.seed, 331, i);
    const pulse = smoothHarmonic(timeS, periodS, phaseFrac, 0.18);

    let safeSunVis = 0;
    try {
      const siteLight = frameLightAtInto(
        ring,
        sNorm * ring.circumferenceM,
        uNorm * halfW,
        timeS,
        pools._siteLight,
        cylinderSources,
      );
      if (Number.isFinite(siteLight?.sunVisible)) safeSunVis = siteLight.sunVisible;
    } catch {
      safeSunVis = 0;
    }
    // Noticeable even across twilight/shadowed arch sections without washing out daylight.
    const archContrast = 0.45 + 0.65 * (1 - clamp(safeSunVis, 0, 1));
    const intensity = pulse * archContrast * condGain * (0.75 + 0.5 * hashFloat(ring.seed, 341, i));
    if (!Number.isFinite(intensity) || intensity <= 0.005) continue;

    const isAmber = effectiveCondition === 'wrecked' && hashFloat(ring.seed, 351, i) > 0.55;
    const br = isAmber ? 1.0 : 0.38;
    const bg = isAmber ? 0.64 : 0.86;
    const bb = isAmber ? 0.24 : 1.0;

    const invD = 1 / distOverR;
    const slot = pools.beacons[activeCount];
    if (!slot) break;
    slot.active = true;
    slot.sNorm = sNorm;
    slot.uNorm = uNorm;
    slot.dirX = vx * invD;
    slot.dirY = vy * invD;
    slot.dirZ = vz * invD;
    // Spinward diffraction axis around ring tangent (x: cos(phi), z: sin(phi)).
    slot.axisX = cosPhi;
    slot.axisY = 0;
    slot.axisZ = sinPhi;
    slot.angularRadiusRad = clamp(0.015 / Math.max(distOverR, 0.35), 0.01, 0.028);
    slot.r = br * intensity;
    slot.g = bg * intensity;
    slot.b = bb * intensity;
    activeCount++;
  }
  pools.beaconCount = activeCount;
  return activeCount;
}

function evaluateFaultArcsInto(
  ring: RingSpec,
  effectiveCondition: Condition,
  camSNorm: number,
  u0OverR: number,
  rc: number,
  timeS: number,
  maxCount: number,
  condGain: number,
  pools: SignalPools,
): number {
  if (maxCount <= 0 || ring.light?.kind !== 'artificial') return 0;
  const artCond = ring.light.artificial?.condition;
  if (typeof artCond !== 'number' || !Number.isFinite(artCond) || artCond >= 1) return 0;

  const masks = artificialSegmentMasksInto(ring.seed, artCond, pools._masks);
  const faultMask = (masks.deadMask | masks.dimMask) >>> 0;
  if (faultMask === 0) return 0;

  let candidateCount = 0;
  for (let seg = 0; seg < ARTIFICIAL_SEGMENTS; seg++) {
    if (((faultMask >>> seg) & 1) !== 0) {
      pools._candidateSegs[candidateCount++] = seg;
    }
  }
  if (candidateCount === 0) return 0;

  const q = ARTIFICIAL_TRACK_RADIUS_OVER_R;
  const slotCap = Math.min(maxCount, MAX_FAULT_SLOTS, candidateCount);
  let activeCount = 0;

  for (let i = 0; i < slotCap; i++) {
    const pick = Math.floor((i * candidateCount) / slotCap);
    const segIdx = pools._candidateSegs[pick] ?? 0;
    const isDim = ((masks.dimMask >>> segIdx) & 1) !== 0;

    // Place discharge arc right on a damaged boundary / junction of the segment.
    const edgeOffset = isDim ? 0.5 : 0.08 + 0.84 * hashFloat(ring.seed, 401, segIdx);
    const sNorm = floorMod((segIdx + edgeOffset) / ARTIFICIAL_SEGMENTS, 1);
    const phi = (floorMod(sNorm - camSNorm + 0.5, 1) - 0.5) * TWO_PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);

    const vx = q * sinPhi;
    const vy = -u0OverR;
    const vz = rc - q * cosPhi;
    const distOverR = Math.hypot(vx, vy, vz);
    if (!Number.isFinite(distOverR) || distOverR <= 1e-4) continue;

    const periodS = 4.6 + 3.4 * hashFloat(ring.seed, 411, segIdx);
    const phaseFrac = hashFloat(ring.seed, 421, segIdx);
    const rawSurge = smoothPulse(timeS, periodS, phaseFrac, 0.72);
    const idleEmber = effectiveCondition === 'wrecked' ? 0.24 : 0.12;
    const surge = idleEmber + (1 - idleEmber) * rawSurge;
    if (surge <= 0.002) continue;

    const damageBoost = clamp(1.1 - artCond * 0.7, 0.35, 1.15);
    const intensity = surge * condGain * damageBoost * 1.1;
    if (!Number.isFinite(intensity) || intensity <= 0) continue;
    const invD = 1 / distOverR;

    const slot = pools.faults[activeCount];
    if (!slot) break;
    slot.active = true;
    slot.segmentIndex = segIdx;
    slot.dirX = vx * invD;
    slot.dirY = vy * invD;
    slot.dirZ = vz * invD;
    slot.axisX = cosPhi;
    slot.axisY = 0;
    slot.axisZ = sinPhi;
    slot.angularRadiusRad = clamp(0.022 / Math.max(distOverR, 0.2), 0.012, 0.044);
    // Warm amber arc sparks on dim brownout housings, electric blue-white on dead rail seams.
    slot.r = (isDim ? 1.0 : 0.58) * intensity;
    slot.g = (isDim ? 0.58 : 0.82) * intensity;
    slot.b = (isDim ? 0.18 : 1.0) * intensity;
    activeCount++;
  }
  pools.faultCount = activeCount;
  return activeCount;
}

/**
 * Evaluates all living-artefact sky macro-signals into `pools` without heap allocation.
 * Returns total active signal count (`0` on `pristine` rings or invalid inputs).
 */
export function evaluateSignalsInto(
  ring: RingSpec,
  ts0: number,
  s: number,
  u: number,
  h: number,
  timeS: number,
  pools: SignalPools,
  cylinderSources: boolean,
  conditionOverride?: Condition,
): number {
  if (!pools) return 0;
  resetPools(pools);
  if (!ring) return 0;

  const effectiveCondition = conditionOverride ?? ring.condition;
  const counts = countsForCondition(effectiveCondition);
  if (counts.gain <= 0) return 0;

  if (
    !(ring.radiusM > 0) ||
    !Number.isFinite(ring.radiusM) ||
    !(ring.widthM > 0) ||
    !Number.isFinite(ring.widthM) ||
    !(ring.circumferenceM > 0) ||
    !Number.isFinite(ring.circumferenceM) ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h) ||
    !Number.isFinite(timeS)
  ) {
    return 0;
  }

  const R = ring.radiusM;
  const halfW = 0.5 * ring.widthM;
  const camSNorm = ringFraction(ts0, s, ring.circumferenceM);
  const rc = 1 - h / R;
  const halfWOverR = halfW / R;
  const u0OverR = u / R;
  if (
    !Number.isFinite(camSNorm) ||
    !Number.isFinite(rc) ||
    !Number.isFinite(halfWOverR) ||
    !Number.isFinite(u0OverR)
  ) {
    return 0;
  }
  const wallOverR =
    Number.isFinite(ring.rimWallHeightM) && ring.rimWallHeightM > 0 ? ring.rimWallHeightM / R : 0;

  const camUClamped = clamp(u, -halfW, halfW);
  let camSunVisible = 0;
  try {
    const camLight = frameLightAtInto(
      ring,
      camSNorm * ring.circumferenceM,
      camUClamped,
      timeS,
      pools._camLight,
      cylinderSources,
    );
    if (Number.isFinite(camLight?.sunVisible)) camSunVisible = camLight.sunVisible;
  } catch {
    camSunVisible = 0;
  }

  const tCount = evaluateThrustersInto(
    ring,
    effectiveCondition,
    camSNorm,
    u0OverR,
    rc,
    halfWOverR,
    timeS,
    counts.thrusters,
    counts.gain,
    camSunVisible,
    pools,
  );
  const vCount = evaluateRimVentsInto(
    ring,
    camSNorm,
    u0OverR,
    rc,
    halfWOverR,
    wallOverR,
    timeS,
    counts.vents,
    counts.gain,
    pools,
    cylinderSources,
  );
  const bCount = evaluateArchBeaconsInto(
    ring,
    effectiveCondition,
    camSNorm,
    u0OverR,
    rc,
    halfWOverR,
    timeS,
    counts.beacons,
    counts.gain,
    pools,
    cylinderSources,
  );
  const fCount = evaluateFaultArcsInto(
    ring,
    effectiveCondition,
    camSNorm,
    u0OverR,
    rc,
    timeS,
    counts.faults,
    counts.gain,
    pools,
  );

  return Math.min(MAX_SIGNAL_QUADS, tCount + vCount + bCount + fCount);
}
