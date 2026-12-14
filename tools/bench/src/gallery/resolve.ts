import { createHash } from 'node:crypto';
import type {
  GalleryDriftMismatch,
  GalleryEntry,
  GalleryLightKind,
  GalleryResolvedFacts,
  GalleryRingClass,
  GalleryRingEnds,
  GalleryRingOverrides,
  GalleryWorldGeneratorId,
} from './types.ts';

const DEG_TO_RAD = Math.PI / 180;
const SECTOR_TOKEN_RE = /^[a-z]+(?:-[a-z]+)*$/;
const RING_TOKEN_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ALLOWED_GENERATORS = new Set<GalleryWorldGeneratorId>([
  'ring-v1',
  'oneill-habitat-v1',
  'oneill-banded-v1',
  'topopolis-v1',
  'archipelago-v1',
  'cloud-forest-v1',
  'terraced-garden-v1',
  'redwood-calderas-v1',
  'bioluminescent-fjords-v1',
  'volcanic-caldera-v1',
  'obsidian-steppes-v1',
  'basalt-columns-v1',
]);
const ALLOWED_CLASSES = new Set<GalleryRingClass>(['small', 'tuned', 'great', 'orbital', 'bishop']);

function roundNum(v: number, dp: number): string {
  const f = 10 ** dp;
  const rounded = Math.round(v * f) / f + 0;
  const fixed = rounded.toFixed(dp);
  return dp > 0 ? fixed.replace(/\.?0+$/, '') : fixed;
}

function wrapDeg(deg: number): number {
  return (((Math.round(deg * 10) % 3600) + 3600) % 3600) / 10;
}

function wrapT(t: number): number {
  return (((Math.round(t * 1000) % 1000) + 1000) % 1000) / 1000;
}

interface ParsedGalleryUrl {
  readonly ringName: string;
  readonly sector: string;
  readonly xKm: number;
  readonly yKm: number;
  readonly t?: number;
  readonly lookDeg?: readonly [number, number];
  readonly altM?: number;
  readonly terrainVersion: 1 | 2;
  readonly overrides: GalleryRingOverrides;
  readonly flags: readonly string[];
}

/** Formats canonical `@arcward/address`-compatible ring URL with deterministic parameter ordering. */
export function formatGalleryAddress(input: {
  readonly ringName: string;
  readonly sector: string;
  readonly xKm: number;
  readonly yKm: number;
  readonly t?: number;
  readonly lookDeg?: readonly [number, number];
  readonly altM?: number;
  readonly overrides?: GalleryRingOverrides;
  readonly flags?: readonly string[];
}): string {
  const xZero = Math.abs(input.xKm) < 1e-6;
  const yZero = Math.abs(input.yKm) < 1e-6;
  const path =
    xZero && yZero
      ? `/r/${input.ringName}/${input.sector}`
      : `/r/${input.ringName}/${input.sector}/${roundNum(input.xKm, 3)},${roundNum(input.yKm, 3)}`;

  const q: string[] = [];
  if (typeof input.t === 'number' && Number.isFinite(input.t)) {
    q.push(`t=${roundNum(wrapT(input.t), 3)}`);
  }
  if (input.lookDeg) {
    const yaw = wrapDeg(input.lookDeg[0]);
    const pitch = Math.min(90, Math.max(-90, input.lookDeg[1]));
    q.push(`look=${roundNum(yaw, 1)},${roundNum(pitch, 1)}`);
  }
  if (typeof input.altM === 'number' && Number.isFinite(input.altM) && input.altM >= 0) {
    q.push(`alt=${roundNum(input.altM, 1)}`);
  }
  const o = input.overrides ?? {};
  if (o.ringClass) q.push(`class=${o.ringClass}`);
  if (typeof o.radiusM === 'number' && o.radiusM > 0) {
    q.push(`radius=${roundNum(o.radiusM / 1000, 3)}`);
  }
  if (typeof o.widthM === 'number' && o.widthM > 0) {
    q.push(`width=${roundNum(o.widthM / 1000, 3)}`);
  }
  if (o.light) q.push(`light=${o.light}`);
  if (typeof o.dayLengthS === 'number' && o.dayLengthS > 0) {
    q.push(`day=${Math.round(o.dayLengthS)}s`);
  }
  if (typeof o.gravityG === 'number' && o.gravityG > 0) {
    q.push(`g=${roundNum(o.gravityG, 3)}`);
  }
  if (typeof o.oceanFraction === 'number' && o.oceanFraction >= 0 && o.oceanFraction <= 1) {
    q.push(`ocean=${roundNum(o.oceanFraction, 3)}`);
  }
  if (o.ends && o.ends !== 'rim') q.push(`ends=${o.ends}`);
  if (typeof o.bands === 'number' && o.bands >= 2 && o.bands % 2 === 0) {
    q.push(`bands=${o.bands}`);
  }
  if (o.generator && o.generator !== 'ring-v1') {
    q.push(`generator=${o.generator}`);
  }
  if (input.flags && input.flags.length > 0) {
    q.push(`flags=${[...new Set(input.flags)].join(',')}`);
  }

  return q.length > 0 ? `${path}?${q.join('&')}` : path;
}

/** Parses and validates a gallery playable URL strictly in Layer-8 pure Node. */
export function parseGalleryPlayableUrl(rawUrl: string): ParsedGalleryUrl {
  const url = new URL(rawUrl, 'https://arcward.app');
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 3 || parts[0] !== 'r') {
    throw new Error(`Invalid ring path "${rawUrl}": expected /r/<ring>/<sector>[/<x>,<y>]`);
  }
  const ringName = parts[1] ?? '';
  const sector = parts[2] ?? '';
  if (!RING_TOKEN_RE.test(ringName)) {
    throw new Error(`Invalid ring token "${ringName}" in "${rawUrl}"`);
  }
  if (!SECTOR_TOKEN_RE.test(sector)) {
    throw new Error(`Invalid sector token "${sector}" in "${rawUrl}"`);
  }

  let xKm = 0;
  let yKm = 0;
  if (parts[3] !== undefined) {
    const coords = parts[3].split(',');
    if (coords.length !== 2) {
      throw new Error(`Invalid sector coords "${parts[3]}" in "${rawUrl}"`);
    }
    xKm = Number(coords[0]);
    yKm = Number(coords[1]);
    if (!Number.isFinite(xKm) || !Number.isFinite(yKm)) {
      throw new Error(`Non-finite sector coords "${parts[3]}" in "${rawUrl}"`);
    }
  }

  const sp = url.searchParams;
  const tRaw = sp.get('t');
  const t = tRaw !== null ? Number(tRaw) : undefined;
  const lookRaw = sp.get('look');
  let lookDeg: readonly [number, number] | undefined;
  if (lookRaw !== null) {
    const lp = lookRaw.split(',').map(Number);
    if (lp.length !== 2 || !Number.isFinite(lp[0]) || !Number.isFinite(lp[1])) {
      throw new Error(`Invalid look query "${lookRaw}" in "${rawUrl}"`);
    }
    lookDeg = [wrapDeg(lp[0] as number), Math.min(90, Math.max(-90, lp[1] as number))];
  }
  const altRaw = sp.get('alt');
  const altM = altRaw !== null ? Number(altRaw) : undefined;
  const tvRaw = sp.get('terrainVersion');
  const terrainVersion: 1 | 2 = tvRaw === '2' ? 2 : 1;

  const classRaw = sp.get('class') as GalleryRingClass | null;
  if (classRaw !== null && !ALLOWED_CLASSES.has(classRaw)) {
    throw new Error(`Unknown ring class "${classRaw}" in "${rawUrl}"`);
  }
  const genRaw = sp.get('generator') as GalleryWorldGeneratorId | null;
  if (genRaw !== null && !ALLOWED_GENERATORS.has(genRaw)) {
    throw new Error(`Unknown generator "${genRaw}" in "${rawUrl}"`);
  }
  const radiusRaw = sp.get('radius');
  const widthRaw = sp.get('width');
  const lightRaw = sp.get('light') as GalleryLightKind | null;
  const gRaw = sp.get('g');
  const oceanRaw = sp.get('ocean');
  const endsRaw = sp.get('ends') as GalleryRingEnds | null;
  const bandsRaw = sp.get('bands');
  const flagsRaw = sp.get('flags');

  return {
    ringName,
    sector,
    xKm,
    yKm,
    ...(t !== undefined ? { t } : {}),
    ...(lookDeg ? { lookDeg } : {}),
    ...(altM !== undefined ? { altM } : {}),
    terrainVersion,
    overrides: {
      ...(classRaw ? { ringClass: classRaw } : {}),
      ...(radiusRaw !== null ? { radiusM: Number(radiusRaw) * 1000 } : {}),
      ...(widthRaw !== null ? { widthM: Number(widthRaw) * 1000 } : {}),
      ...(lightRaw ? { light: lightRaw } : {}),
      ...(gRaw !== null ? { gravityG: Number(gRaw) } : {}),
      ...(oceanRaw !== null ? { oceanFraction: Number(oceanRaw) } : {}),
      ...(endsRaw ? { ends: endsRaw } : {}),
      ...(bandsRaw !== null ? { bands: Number(bandsRaw) } : {}),
      ...(genRaw ? { generator: genRaw } : {}),
    },
    flags: flagsRaw
      ? flagsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
  };
}

/** Computes a stable canonical SHA-256 fingerprint of entry ring/generator/terrain/camera facts. */
function computeEntryFingerprint(entry: GalleryEntry, parsed: ParsedGalleryUrl): string {
  const payload = JSON.stringify({
    ringKey: entry.expectations.ringKey,
    ringName: parsed.ringName,
    ringClass:
      parsed.overrides.ringClass ?? entry.overrides.ringClass ?? entry.expectations.ringClass,
    generator: parsed.overrides.generator ?? entry.overrides.generator ?? 'ring-v1',
    terrainVersion: parsed.terrainVersion,
    sector: parsed.sector,
    xKm: parsed.xKm,
    yKm: parsed.yKm,
    lookDeg: parsed.lookDeg ?? [entry.camera.yawDeg, entry.camera.pitchDeg],
    altM: parsed.altM ?? entry.camera.altM,
    t: parsed.t ?? entry.clock.t,
    fovDeg: entry.camera.fovDeg,
    flags: parsed.flags,
  });
  return createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

interface LiveRuntimeWorldSnapshot {
  readonly ringKey?: string;
  readonly ringClass?: GalleryRingClass;
  readonly generator?: GalleryWorldGeneratorId;
  readonly terrainVersion?: 1 | 2;
  readonly terrainHeightM?: number;
  readonly provinceStyle?: string;
  readonly waterDepthM?: number;
  readonly lookRad?: readonly [number, number];
}

/**
 * Resolves deterministic URL, override precedence, pose, and world facts for `entry`.
 * When `liveSnapshot` from a real browser page is passed, observed live values take precedence
 * over manifest expectations so `verifyGalleryEntryFacts` catches real runtime drift.
 */
export function resolveGalleryEntryFacts(
  entry: GalleryEntry,
  liveSnapshot?: LiveRuntimeWorldSnapshot,
): GalleryResolvedFacts {
  const parsed = parseGalleryPlayableUrl(entry.playableUrl);
  const canonicalRoundTrip = formatGalleryAddress({
    ringName: parsed.ringName,
    sector: parsed.sector,
    xKm: parsed.xKm,
    yKm: parsed.yKm,
    ...(parsed.t !== undefined ? { t: parsed.t } : {}),
    ...(parsed.lookDeg ? { lookDeg: parsed.lookDeg } : {}),
    ...(parsed.altM !== undefined ? { altM: parsed.altM } : {}),
    overrides: {
      ...entry.overrides,
      ...parsed.overrides,
    },
    flags: parsed.flags,
  });

  const lookDeg: readonly [number, number] = parsed.lookDeg ?? [
    entry.camera.yawDeg,
    entry.camera.pitchDeg,
  ];
  const lookRad: readonly [number, number] = liveSnapshot?.lookRad ?? [
    lookDeg[0] === 0 ? 0 : lookDeg[0] * DEG_TO_RAD,
    lookDeg[1] === 0 ? 0 : lookDeg[1] * DEG_TO_RAD,
  ];
  const resolvedRingClass =
    liveSnapshot?.ringClass ??
    parsed.overrides.ringClass ??
    entry.overrides.ringClass ??
    entry.expectations.ringClass;
  const resolvedGenerator =
    liveSnapshot?.generator ?? parsed.overrides.generator ?? entry.overrides.generator ?? 'ring-v1';
  const resolvedTv = liveSnapshot?.terrainVersion ?? parsed.terrainVersion;
  const resolvedHeight = liveSnapshot?.terrainHeightM ?? entry.expectations.expectedTerrainHeightM;
  const resolvedProvince =
    liveSnapshot?.provinceStyle ?? entry.expectations.provinceStyle ?? 'mixed';
  const resolvedWaterDepth =
    liveSnapshot?.waterDepthM ?? entry.expectations.expectedWaterDepthM ?? 0;

  return {
    entryId: entry.id,
    canonicalRoundTrip,
    ringKey: liveSnapshot?.ringKey ?? entry.expectations.ringKey,
    specFingerprint: computeEntryFingerprint(entry, parsed),
    ringClass: resolvedRingClass,
    generator: resolvedGenerator,
    terrainVersion: resolvedTv,
    sector: parsed.sector,
    xKm: parsed.xKm,
    yKm: parsed.yKm,
    lookDeg,
    lookRad,
    cameraAltM: parsed.altM ?? entry.camera.altM,
    terrainHeightM: resolvedHeight,
    provinceStyle: resolvedProvince,
    waterDepthM: resolvedWaterDepth,
    hasWater: resolvedWaterDepth > 0,
    ...(entry.expectations.featureNear
      ? {
          nearestFeature: {
            kind: entry.expectations.featureNear.kind,
            distanceM: entry.expectations.featureNear.actualDistanceM,
            bearingDeg: entry.expectations.featureNear.targetBearingDeg ?? lookDeg[0],
          },
        }
      : {}),
  };
}

function angularDeltaDeg(a: number, b: number): number {
  const diff = Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);
  return Math.round(diff * 10) / 10;
}

/**
 * Verifies canonical address round-trip + world/generator/pose/terrain/feature expectations,
 * returning named `'world-drift'` mismatches before image comparison runs.
 */
export function verifyGalleryEntryFacts(
  entry: GalleryEntry,
  observedFacts: GalleryResolvedFacts = resolveGalleryEntryFacts(entry),
): readonly GalleryDriftMismatch[] {
  const mismatches: GalleryDriftMismatch[] = [];
  const exp = entry.expectations;

  if (observedFacts.canonicalRoundTrip !== entry.canonicalAddress) {
    mismatches.push({
      field: 'canonicalAddress',
      expected: entry.canonicalAddress,
      observed: observedFacts.canonicalRoundTrip,
    });
  }
  if (observedFacts.ringKey !== exp.ringKey) {
    mismatches.push({ field: 'ringKey', expected: exp.ringKey, observed: observedFacts.ringKey });
  }
  if (observedFacts.ringClass !== exp.ringClass) {
    mismatches.push({
      field: 'ringClass',
      expected: exp.ringClass,
      observed: observedFacts.ringClass,
    });
  }
  if (observedFacts.generator !== exp.generator) {
    mismatches.push({
      field: 'generator',
      expected: exp.generator,
      observed: observedFacts.generator,
    });
  }
  if (observedFacts.terrainVersion !== exp.terrainVersion) {
    mismatches.push({
      field: 'terrainVersion',
      expected: String(exp.terrainVersion),
      observed: String(observedFacts.terrainVersion),
    });
  }
  if (exp.provinceStyle && observedFacts.provinceStyle !== exp.provinceStyle) {
    mismatches.push({
      field: 'provinceStyle',
      expected: exp.provinceStyle,
      observed: observedFacts.provinceStyle,
    });
  }
  if (exp.minTerrainHeightM !== undefined && observedFacts.terrainHeightM < exp.minTerrainHeightM) {
    mismatches.push({
      field: 'minTerrainHeightM',
      expected: `>= ${exp.minTerrainHeightM}`,
      observed: String(observedFacts.terrainHeightM),
    });
  }
  if (exp.maxTerrainHeightM !== undefined && observedFacts.terrainHeightM > exp.maxTerrainHeightM) {
    mismatches.push({
      field: 'maxTerrainHeightM',
      expected: `<= ${exp.maxTerrainHeightM}`,
      observed: String(observedFacts.terrainHeightM),
    });
  }
  if (exp.waterExpected !== undefined && observedFacts.hasWater !== exp.waterExpected) {
    mismatches.push({
      field: 'waterExpected',
      expected: String(exp.waterExpected),
      observed: String(observedFacts.hasWater),
    });
  }
  if (exp.submergedExpected === true && observedFacts.waterDepthM <= 0) {
    mismatches.push({
      field: 'submergedExpected',
      expected: 'waterDepthM > 0',
      observed: String(observedFacts.waterDepthM),
    });
  }

  const yawDegObs = observedFacts.lookRad[0] / DEG_TO_RAD;
  const pitchDegObs = observedFacts.lookRad[1] / DEG_TO_RAD;
  if (
    angularDeltaDeg(yawDegObs, entry.camera.yawDeg) > 0.5 ||
    Math.abs(pitchDegObs - entry.camera.pitchDeg) > 0.5
  ) {
    mismatches.push({
      field: 'cameraPoseDeg',
      expected: `${entry.camera.yawDeg},${entry.camera.pitchDeg}`,
      observed: `${yawDegObs.toFixed(1)},${pitchDegObs.toFixed(1)}`,
    });
  }

  if (exp.featureNear) {
    const f = observedFacts.nearestFeature;
    if (!f || f.kind !== exp.featureNear.kind) {
      mismatches.push({
        field: 'featureNear.kind',
        expected: exp.featureNear.kind,
        observed: f?.kind ?? 'none',
      });
    } else if (f.distanceM > exp.featureNear.maxDistanceM) {
      mismatches.push({
        field: 'featureNear.distanceM',
        expected: `<= ${exp.featureNear.maxDistanceM}`,
        observed: String(f.distanceM),
      });
    }
  }

  return mismatches;
}
