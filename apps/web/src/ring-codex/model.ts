// Pure physics & scale reference codex + seam-safe discovered landmarks model for
// `?flags=ring-codex` (#2330). Consumes `@arcward/core`, `@arcward/detmath`, `@arcward/content`,
// `@arcward/ringspec`, and `@arcward/address` with 0 banned `Math.*`/`Date`/`**`/`#8544` IP.
import { formatAddress } from '@arcward/address';
import {
  deltaPosS,
  floorMod,
  fromAbsS,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp, datan2, dexp, dhypot, dlog, dsqrt } from '@arcward/detmath';
import { cylinderPresets, presets, ringKey } from '@arcward/ringspec';
import { addressFromView } from '../world.ts';

export type CodexCategory = 'all' | 'open-ring' | 'cylinder';

export interface RingPhysicsProfile {
  readonly radiusM: number;
  readonly circumferenceM: number;
  readonly widthM: number;
  readonly gravityG: number;
  readonly spinSpeedKms: number;
  readonly rotationPeriodS: number;
  readonly surfaceAreaKm2: number;
  readonly earthAreaRatio: number;
  readonly scaleHeightKm: number;
  readonly minRimWallKm: number;
  readonly groundRise100KmM: number;
  readonly archApparentDeg: number;
  readonly antipodeChordKm: number;
  readonly treeHeightFactor: number;
}

export interface RingCodexClassEntry {
  readonly id: string;
  readonly name: string;
  readonly category: 'open-ring' | 'cylinder';
  readonly architectureLabel: string;
  readonly lightSummary: string;
  readonly summary: string;
  readonly physics: RingPhysicsProfile;
}

export interface CodexLandmarkSpec {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly summary: string;
  readonly sFrac: number;
  readonly uFrac: number;
}

export interface CodexLandmarkView {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly summary: string;
  readonly distanceM: number;
  readonly bearingDeg: number;
  readonly discovered: boolean;
  readonly discoveredAtWorldS: number | null;
  readonly shareUrl: string;
}

export interface CodexDiscoveryRecord {
  readonly id: string;
  readonly worldS: number;
}

export interface RingCodexSnapshot {
  readonly activeValid: boolean;
  readonly ringKey: string;
  readonly ringName: string;
  readonly activeClassLabel: string;
  readonly activePhysics: RingPhysicsProfile;
  readonly classes: readonly RingCodexClassEntry[];
  readonly landmarks: readonly CodexLandmarkView[];
  readonly discoveredCount: number;
  readonly totalLandmarks: number;
  readonly nearestUndiscoveredId: string | null;
  readonly nearestUndiscoveredDistanceM: number | null;
}

const G0_MPS2 = 9.80665;
const TWO_PI = 2 * Math.PI;
const DEG_PER_RAD = 180 / Math.PI;
const EARTH_SURFACE_AREA_KM2 = 510_072_000;
const SEA_LEVEL_SCALE_HEIGHT_KM = 8.5;
export const CODEX_STORAGE_KEY = 'arcward.ring-codex.discoveries.v1';
export const CODEX_DISCOVERY_RADIUS_M = 2_500;
export const MAX_DISCOVERY_RECORDS = 64;

const CLEAN_CLASS_DESCRIPTIONS: Readonly<
  Record<
    string,
    {
      readonly name: string;
      readonly architectureLabel: string;
      readonly lightSummary: string;
      readonly summary: string;
    }
  >
> = {
  great: {
    name: 'Great Open Ring',
    architectureLabel: 'Solar-Centered Mega-Ring',
    lightSummary: 'Inner shadow-plate ring',
    summary:
      'Floor spans millions of kilometres with zero local horizon curl; the opposite arch narrows behind the central star.',
  },
  orbital: {
    name: 'Orbital Ring',
    architectureLabel: 'Tilted Star-Orbiting Band',
    lightSummary: 'Orbital day/night cycle',
    summary:
      'Tilted orbit around the host star creates natural dusk/dawn transitions while the lit opposite arch shines overhead at night.',
  },
  tuned: {
    name: 'Tuned Horizon Ring',
    architectureLabel: 'Balanced Visual-Scale Ring',
    lightSummary: 'Orbital or artificial solar track',
    summary:
      'Engineered to stay locally level underfoot while framing an arch several degrees wide high across the zenith sky.',
  },
  small: {
    name: 'Small Compact Ring',
    architectureLabel: 'Compact Curving Ring',
    lightSummary: 'Orbital or axial sun track',
    summary:
      'Visible upward horizon curve within tens of kilometres; coastlines and river basins trace clearly up into the overhead arch.',
  },
  bishop: {
    name: 'Minimal Ring',
    architectureLabel: 'High-Ratio Broad Arch',
    lightSummary: 'Orbital or axial lighting',
    summary:
      'Wide floor relative to radius projects a bold multi-degree ribbon across the zenith, walkable around its full circumference.',
  },
};

export const CURATED_CODEX_LANDMARKS: readonly CodexLandmarkSpec[] = [
  {
    id: 'zenith-anchor',
    name: 'Zenith Anchor Overlook',
    kind: 'survey-beacon',
    summary: 'Prime meridian survey tower aligned with the overhead arch crest.',
    sFrac: 0.0,
    uFrac: 0.0,
  },
  {
    id: 'rimwall-cascade',
    name: 'Starboard Rimwall Cascade',
    kind: 'rimwall',
    summary: 'Hydro-return spillway descending the outer containment barrier.',
    sFrac: 0.075,
    uFrac: 0.88,
  },
  {
    id: 'solar-transit-arch',
    name: 'Noon-Meridian Archway',
    kind: 'solar-marker',
    summary: 'Equatorial calibration station tracking solar plate transit.',
    sFrac: 0.25,
    uFrac: 0.0,
  },
  {
    id: 'port-basin-relay',
    name: 'Port-Edge Shelf Relay',
    kind: 'coastal-shelf',
    summary: 'Acoustic and magnetic monitoring pier anchoring the port shelf.',
    sFrac: 0.38,
    uFrac: -0.78,
  },
  {
    id: 'antipode-hollow',
    name: 'Antipode Horizon Hollow',
    kind: 'antipode',
    summary: 'Exact 180-degree antipodal station directly opposite the prime meridian.',
    sFrac: 0.5,
    uFrac: 0.0,
  },
  {
    id: 'antispin-spire',
    name: 'Antispin Convergence Ridge',
    kind: 'ridge',
    summary: 'High basalt ridge facing antispinward into prevailing trade winds.',
    sFrac: 0.78,
    uFrac: 0.32,
  },
];

function zeroFix(v: number): number {
  return v === 0 ? 0 : v;
}

function posFinite(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

/**
 * Evaluates design-01 ring spin, area, atmosphere scale height, rim-wall minimum, curvature
 * rise, apparent arch angular width, and gravity-scaled tree height using `@arcward/detmath`.
 */
export function computeRingPhysicsProfile(
  rawRadiusM: number,
  rawWidthM: number,
  rawGravityG: number,
): RingPhysicsProfile {
  const radiusM = posFinite(rawRadiusM, 1_000_000);
  const widthM = posFinite(rawWidthM, 500_000);
  const gravityG = clamp(posFinite(rawGravityG, 1), 0.05, 10);

  const circumferenceM = TWO_PI * radiusM;
  const gMps2 = gravityG * G0_MPS2;
  const spinSpeedMps = dsqrt(gMps2 * radiusM);
  const spinSpeedKms = zeroFix(spinSpeedMps / 1_000);
  const rotationPeriodS = zeroFix(circumferenceM / Math.max(1e-6, spinSpeedMps));
  const surfaceAreaKm2 = zeroFix((circumferenceM * widthM) / 1_000_000);
  const earthAreaRatio = zeroFix(surfaceAreaKm2 / EARTH_SURFACE_AREA_KM2);
  const scaleHeightKm = zeroFix(SEA_LEVEL_SCALE_HEIGHT_KM / gravityG);
  const minRimWallKm = zeroFix(12 * scaleHeightKm);
  const groundRise100KmM = zeroFix((100_000 * 100_000) / (2 * radiusM));
  const archApparentDeg = zeroFix(clamp((widthM / (2 * radiusM)) * DEG_PER_RAD, 0, 180));
  const antipodeChordKm = zeroFix((2 * radiusM) / 1_000);
  const treeHeightFactor = zeroFix(dexp((-1 / 3) * dlog(gravityG)));

  return {
    radiusM,
    circumferenceM,
    widthM,
    gravityG,
    spinSpeedKms,
    rotationPeriodS,
    surfaceAreaKm2,
    earthAreaRatio,
    scaleHeightKm,
    minRimWallKm,
    groundRise100KmM,
    archApparentDeg,
    antipodeChordKm,
    treeHeightFactor,
  };
}

/** Builds the deterministic offline codex of open ring classes and closed cylinder habitats. */
export function buildCodexCatalog(): readonly RingCodexClassEntry[] {
  const entries: RingCodexClassEntry[] = [];
  for (const id of ['great', 'orbital', 'tuned', 'small', 'bishop'] as const) {
    const preset = presets[id];
    const clean = CLEAN_CLASS_DESCRIPTIONS[id];
    if (!preset || !clean) continue;
    entries.push({
      id,
      name: clean.name,
      category: 'open-ring',
      architectureLabel: clean.architectureLabel,
      lightSummary: clean.lightSummary,
      summary: clean.summary,
      physics: computeRingPhysicsProfile(
        preset.radiusM ?? 1_000_000,
        preset.widthM ?? 500_000,
        preset.gravityG ?? 1,
      ),
    });
  }

  const cylA = cylinderPresets.islandThree;
  entries.push({
    id: 'oneill-continuous',
    name: 'Closed Cylinder (Option A)',
    category: 'cylinder',
    architectureLabel: '1-Band Enclosed Cylinder Habitat',
    lightSummary: 'Axial solar mirror schedule',
    summary:
      'Continuous 360-degree inner terrain cylinder capped at both ends; zero-g axis hub along the centerline.',
    physics: computeRingPhysicsProfile(
      cylA.radiusM ?? 3_259.5,
      cylA.widthM ?? 32_000,
      cylA.gravityG ?? 1,
    ),
  });

  const cylB = cylinderPresets.islandThreeBanded;
  entries.push({
    id: 'oneill-banded',
    name: 'Banded Cylinder (Option B)',
    category: 'cylinder',
    architectureLabel: '3 Land + 3 Window Strip Habitat',
    lightSummary: '45-degree external mirrors',
    summary:
      'Six alternating longitudinal bands: three vegetated valleys paired with three transparent structural window bays.',
    physics: computeRingPhysicsProfile(
      cylB.radiusM ?? 3_259.5,
      cylB.widthM ?? 32_000,
      cylB.gravityG ?? 1,
    ),
  });

  return entries;
}

export function formatPeriodCompact(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 s';
  if (seconds < 120) return `${Math.round(seconds)} s`;
  if (seconds < 7200) return `${(seconds / 60).toFixed(1)} min`;
  if (seconds < 172_800) return `${(seconds / 3600).toFixed(1)} hr`;
  return `${(seconds / 86_400).toFixed(1)} days`;
}

export function formatDistanceCompact(metres: number): string {
  if (!Number.isFinite(metres) || metres < 0) return '0 m';
  if (metres < 1_000) return `${Math.round(metres)} m`;
  if (metres < 1_000_000) return `${(metres / 1_000).toFixed(1)} km`;
  return `${(metres / 1_000_000).toFixed(2)} Mm`;
}

function wrapSafeCodexPos(spec: RingSpec, pos: Partial<RingPos> | null | undefined): RingPos {
  const C = posFinite(spec.circumferenceM, 1_000_000);
  const halfW = posFinite(spec.widthM, 500_000) * 0.5;
  const rawTs0 = Number.isFinite(pos?.ts0) ? (pos?.ts0 as number) : 0;
  const rawS = Number.isFinite(pos?.s) ? (pos?.s as number) : 0;
  const rawU = Number.isFinite(pos?.u) ? (pos?.u as number) : 0;
  const rawH = Number.isFinite(pos?.h) ? (pos?.h as number) : 0;

  const tiles = C / TILE_BASE_M;
  const wrappedTs0 = Number.isFinite(tiles) && tiles > 0 ? zeroFix(floorMod(rawTs0, tiles)) : 0;
  const clampedU = zeroFix(clamp(rawU, -halfW, halfW));
  const norm = normalisePos({ ts0: wrappedTs0, s: rawS, u: clampedU, h: rawH }, C);
  return {
    ts0: zeroFix(norm.ts0),
    s: zeroFix(norm.s),
    u: zeroFix(norm.u),
    h: zeroFix(norm.h),
  };
}

function resolveLandmarkTargetPos(spec: RingSpec, lm: CodexLandmarkSpec): RingPos {
  const C = posFinite(spec.circumferenceM, 1_000_000);
  const halfW = posFinite(spec.widthM, 500_000) * 0.5;
  const targetAbsS = zeroFix(floorMod(lm.sFrac, 1) * C);
  const targetU = zeroFix(clamp(lm.uFrac, -0.95, 0.95) * halfW);
  return fromAbsS(targetAbsS, C, targetU, 0);
}

/**
 * Loads per-ring discovered landmark records safely from `localStorage` with
 * `Object.hasOwn` prototype-pollution protection and `try/catch` private-mode resilience.
 */
export function loadCodexDiscoveries(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  rKey: string,
): Record<string, CodexDiscoveryRecord> {
  if (!storage || typeof storage.getItem !== 'function' || !rKey) return {};
  try {
    const raw = storage.getItem(CODEX_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    if (!Object.hasOwn(parsed, rKey)) return {};
    const ringMap = (parsed as Record<string, unknown>)[rKey];
    if (!ringMap || typeof ringMap !== 'object' || Array.isArray(ringMap)) return {};

    const clean: Record<string, CodexDiscoveryRecord> = {};
    let count = 0;
    for (const lm of CURATED_CODEX_LANDMARKS) {
      if (count >= MAX_DISCOVERY_RECORDS) break;
      if (!Object.hasOwn(ringMap, lm.id)) continue;
      const entry = (ringMap as Record<string, unknown>)[lm.id];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const worldS = (entry as { worldS?: unknown }).worldS;
      const safeS = typeof worldS === 'number' && Number.isFinite(worldS) ? zeroFix(worldS) : 0;
      clean[lm.id] = { id: lm.id, worldS: safeS };
      count++;
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveCodexDiscoveries(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
  rKey: string,
  records: Readonly<Record<string, CodexDiscoveryRecord>>,
): void {
  if (!storage || typeof storage.setItem !== 'function' || !rKey) return;
  try {
    let root: Record<string, Record<string, CodexDiscoveryRecord>> = {};
    try {
      const raw = storage.getItem(CODEX_STORAGE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const key of Object.keys(parsed)) {
            if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
            if (!Object.hasOwn(parsed, key)) continue;
            const val = (parsed as Record<string, unknown>)[key];
            if (val && typeof val === 'object' && !Array.isArray(val)) {
              root[key] = val as Record<string, CodexDiscoveryRecord>;
            }
          }
        }
      }
    } catch {
      root = {};
    }
    const entries = Object.entries(records).slice(0, MAX_DISCOVERY_RECORDS);
    const cleanRing: Record<string, CodexDiscoveryRecord> = {};
    for (const [k, v] of entries) {
      cleanRing[k] = { id: v.id, worldS: zeroFix(v.worldS) };
    }
    root[rKey] = cleanRing;
    storage.setItem(CODEX_STORAGE_KEY, JSON.stringify(root));
  } catch {
    // Ignore storage quota / private-browsing exceptions cleanly.
  }
}

export function evaluateRingCodex(
  spec: RingSpec | null | undefined,
  pos: Partial<RingPos> | null | undefined,
  catalog: readonly RingCodexClassEntry[],
  discoveries: Readonly<Record<string, CodexDiscoveryRecord>>,
): RingCodexSnapshot {
  const valid =
    !!spec &&
    typeof spec === 'object' &&
    !Array.isArray(spec) &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0 &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0;

  if (!valid || !spec) {
    return {
      activeValid: false,
      ringName: 'Reference Codex',
      ringKey: '',
      activeClassLabel: 'No Active Ring',
      activePhysics: catalog[0]?.physics ?? computeRingPhysicsProfile(1e6, 5e5, 1),
      classes: catalog,
      landmarks: [],
      discoveredCount: 0,
      totalLandmarks: CURATED_CODEX_LANDMARKS.length,
      nearestUndiscoveredId: null,
      nearestUndiscoveredDistanceM: null,
    };
  }

  let rKey = '';
  try {
    rKey = ringKey(spec);
  } catch {
    rKey = `${spec.name}:${spec.circumferenceM}`;
  }

  const activePhysics = computeRingPhysicsProfile(spec.radiusM, spec.widthM, spec.gravityG ?? 1);
  const obsPos = wrapSafeCodexPos(spec, pos);
  const C = spec.circumferenceM;

  let classLabel = CLEAN_CLASS_DESCRIPTIONS[spec.ringClass]?.name ?? spec.ringClass;
  if (spec.ends === 'caps') {
    classLabel =
      (spec.bands ?? 1) > 1 ? 'Banded Cylinder (Option B)' : 'Closed Cylinder (Option A)';
  }

  let nearestUndiscoveredId: string | null = null;
  let nearestUndiscoveredDistanceM: number | null = null;
  let discoveredCount = 0;

  const landmarks: CodexLandmarkView[] = CURATED_CODEX_LANDMARKS.map((lm) => {
    const targetPos = resolveLandmarkTargetPos(spec, lm);
    const ds = deltaPosS(obsPos, targetPos, C);
    const du = zeroFix(targetPos.u - obsPos.u);
    const distM = zeroFix(dhypot(ds, du));
    const bearingDeg = zeroFix(floorMod(datan2(du, ds) * DEG_PER_RAD, 360));
    const rec = Object.hasOwn(discoveries, lm.id) ? discoveries[lm.id] : undefined;
    const discovered = rec !== undefined;
    if (discovered) {
      discoveredCount++;
    } else if (nearestUndiscoveredDistanceM === null || distM < nearestUndiscoveredDistanceM) {
      nearestUndiscoveredDistanceM = distM;
      nearestUndiscoveredId = lm.id;
    }

    let shareUrl = '';
    try {
      const addr = addressFromView(
        spec,
        { ring: spec.name, overrides: {}, flags: [] },
        { pos: targetPos, look: [0, 0], timeS: 0 },
      );
      shareUrl = formatAddress(addr);
    } catch {
      shareUrl = '';
    }

    return {
      id: lm.id,
      name: lm.name,
      kind: lm.kind,
      summary: lm.summary,
      distanceM: distM,
      bearingDeg,
      discovered,
      discoveredAtWorldS: rec ? rec.worldS : null,
      shareUrl,
    };
  });

  landmarks.sort((a, b) => a.distanceM - b.distanceM || (a.id < b.id ? -1 : 1));

  return {
    activeValid: true,
    ringKey: rKey,
    ringName: spec.name,
    activeClassLabel: classLabel,
    activePhysics,
    classes: catalog,
    landmarks,
    discoveredCount,
    totalLandmarks: landmarks.length,
    nearestUndiscoveredId,
    nearestUndiscoveredDistanceM,
  };
}
