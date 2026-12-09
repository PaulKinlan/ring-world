// Deterministic rim-wall launch ports positioned above atmospheric height on both rims.
import { deltaPosS, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { wrapPos } from '../core/pos.ts';
import { isFiniteRingPos } from '../player/capsule.ts';
import { type RimLaunchPort, SYSTEM_SPACE_PORT_ABOVE_RIM_M } from './types.ts';

const EMPTY_PORTS: readonly RimLaunchPort[] = [];
const wrappedPosScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

const PREFIXES = [
  'Northgate',
  'Spinward',
  'Rimwatch',
  'Apsis',
  'Crown',
  'Zenith',
  'Threshold',
  'Archpoint',
  'Helios',
  'Vanguard',
  'Meridian',
  'Solstice',
] as const;

const SUFFIXES = ['Spire', 'Gate', 'Quay', 'Gantry', 'Anchor', 'Rail'] as const;

const CONDITION_FACTOR = {
  pristine: 1,
  weathered: 0.9,
  failing: 0.65,
  wrecked: 0.4,
} as const;

const portsCache = new WeakMap<RingSpec, readonly RimLaunchPort[]>();

function hashSeedU32(seed: bigint | number | undefined, salt: number): number {
  let h = (salt ^ 0x811c_9dc5) >>> 0;
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffff_ffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffff_ffffn) >>> 0;
    h = Math.imul(h ^ lo, 0x0100_0193) >>> 0;
    h = Math.imul(h ^ hi, 0x0100_0193) >>> 0;
  } else if (typeof seed === 'number' && Number.isFinite(seed)) {
    h = Math.imul(h ^ (seed | 0), 0x0100_0193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb_352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846c_a68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function portCountForRing(circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 4;
  // Data-driven scaling from circumference alone (no ring-class literal checks).
  const targetSpacingM = Math.max(5_000_000, circumferenceM / 12);
  const raw = Math.round(circumferenceM / targetSpacingM);
  const clamped = Math.max(4, Math.min(16, raw));
  return (clamped & ~1) === 0 ? 4 : clamped & ~1;
}

/**
 * Generates deterministic rim-wall launch ports perched above the rim walls and atmospheric
 * scale height (`ring.rimWallHeightM + SYSTEM_SPACE_PORT_ABOVE_RIM_M`), cached per `RingSpec`.
 */
export function rimPortsForRing(ring: RingSpec): readonly RimLaunchPort[] {
  if (
    !ring ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0
  ) {
    return EMPTY_PORTS;
  }
  const cached = portsCache.get(ring);
  if (cached) return cached;

  const count = portCountForRing(ring.circumferenceM);
  const halfWidthM = Math.max(0, ring.widthM * 0.5);
  const portU = Math.max(0, halfWidthM - Math.min(500, halfWidthM * 0.05));
  const rimWallH = Number.isFinite(ring.rimWallHeightM) ? Math.max(0, ring.rimWallHeightM) : 0;
  const rimTopH = rimWallH + SYSTEM_SPACE_PORT_ABOVE_RIM_M;
  const dockH = rimTopH + 400;
  const condFactor = CONDITION_FACTOR[ring.condition] ?? 0.9;
  const spinMps = Number.isFinite(ring.spinMps) ? ring.spinMps : 0;
  const ports: RimLaunchPort[] = [];

  for (let i = 0; i < count; i++) {
    const u32 = hashSeedU32(ring.seed, i + 1);
    const jitter = ((u32 & 0xffff) / 0xffff - 0.5) * (0.28 / count);
    const baseSNorm = (i + 0.5) / count;
    const sNorm = (((baseSNorm + jitter) % 1) + 1) % 1;
    const absS = sNorm * ring.circumferenceM;
    const ts = fromAbsS(absS, ring.circumferenceM);
    const rimSide: 'south' | 'north' = i % 2 === 0 ? 'north' : 'south';
    const u = rimSide === 'north' ? portU : -portU;
    const pos: RingPos = { ts0: ts.ts0, s: ts.s, u, h: rimTopH };
    const dockPos: RingPos = { ts0: ts.ts0, s: ts.s, u, h: dockH };
    const prefix = PREFIXES[(u32 >>> 16) % PREFIXES.length] ?? 'Rimwatch';
    const suffix = SUFFIXES[(u32 >>> 24) % SUFFIXES.length] ?? 'Gate';
    const hasBuildersGate = i % 2 === 0;
    ports.push({
      id: `rp:${i}:${rimSide}`,
      name: `${prefix} ${suffix} ${i + 1}`,
      index: i,
      rimSide,
      hasBuildersGate,
      pos,
      dockPos,
      sNorm,
      spinSpeedMps: spinMps,
      conditionFactor: condFactor,
    });
  }

  portsCache.set(ring, ports);
  return ports;
}

/** Looks up a rim launch port by `id` cleanly, or returns `null`. */
export function findRimPort(ring: RingSpec, portId: string): RimLaunchPort | null {
  if (typeof portId !== 'string') return null;
  const ports = rimPortsForRing(ring);
  for (let i = 0; i < ports.length; i++) {
    const port = ports[i];
    if (port && port.id === portId) return port;
  }
  return null;
}

export interface NearestRimPortOut {
  port: RimLaunchPort | null;
  distM: number;
}

/**
 * Finds the nearest rim launch port to `pos` accounting for `s = 0` wrap seam via `deltaPosS`
 * with zero heap allocations.
 */
export function nearestRimPortInto(
  ring: RingSpec,
  pos: Readonly<RingPos>,
  out: NearestRimPortOut,
): void {
  const ports = rimPortsForRing(ring);
  if (ports.length === 0 || !isFiniteRingPos(pos)) {
    out.port = null;
    out.distM = Number.POSITIVE_INFINITY;
    return;
  }
  const circ = ring.circumferenceM;
  wrappedPosScratch.ts0 = pos.ts0;
  wrappedPosScratch.s = pos.s;
  wrappedPosScratch.u = pos.u;
  wrappedPosScratch.h = pos.h;
  wrapPos(wrappedPosScratch, circ);

  let bestPort: RimLaunchPort | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (let i = 0; i < ports.length; i++) {
    const port = ports[i];
    if (!port) continue;
    const ds = deltaPosS(wrappedPosScratch, port.pos, circ);
    const du = wrappedPosScratch.u - port.pos.u;
    const dh = wrappedPosScratch.h - port.pos.h;
    const dSq = ds * ds + du * du + dh * dh;
    if (Number.isFinite(dSq) && dSq < bestDistSq) {
      bestDistSq = dSq;
      bestPort = port;
    }
  }

  out.port = bestPort;
  out.distM = Number.isFinite(bestDistSq) ? Math.sqrt(bestDistSq) : Number.POSITIVE_INFINITY;
}
