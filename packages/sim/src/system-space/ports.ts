// Deterministic rim-wall launch ports positioned above atmospheric height on both rims.
import { deltaPosS, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { type RimLaunchPort, SYSTEM_SPACE_PORT_ABOVE_RIM_M } from './types.ts';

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
  if (!ring || typeof ring !== 'object') return [];
  const cached = portsCache.get(ring);
  if (cached) return cached;

  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const count = portCountForRing(circ);
  const halfWidthM = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 0;
  const portU = Math.max(0, halfWidthM - Math.min(500, halfWidthM * 0.05));
  const rimWallH =
    Number.isFinite(ring.rimWallHeightM) && ring.rimWallHeightM > 0 ? ring.rimWallHeightM : 0;
  const rimTopH = rimWallH + SYSTEM_SPACE_PORT_ABOVE_RIM_M;
  const dockH = rimTopH + 400;
  const condFactor = Object.hasOwn(CONDITION_FACTOR, ring.condition)
    ? CONDITION_FACTOR[ring.condition]
    : 0.9;
  const spinSpeedMps = Number.isFinite(ring.spinMps) ? ring.spinMps : 0;
  const ports: RimLaunchPort[] = [];

  for (let i = 0; i < count; i++) {
    const u32 = hashSeedU32(ring.seed, i + 1);
    const jitter = ((u32 & 0xffff) / 0xffff - 0.5) * (0.28 / count);
    const baseSNorm = (i + 0.5) / count;
    const sNorm = (((baseSNorm + jitter) % 1) + 1) % 1;
    const absS = sNorm * circ;
    const ts = fromAbsS(absS, circ);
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
      spinSpeedMps,
      conditionFactor: condFactor,
    });
  }

  portsCache.set(ring, ports);
  return ports;
}

/** Looks up a rim launch port by `id` cleanly, or returns `null`. */
export function findRimPort(ring: RingSpec, portId: string): RimLaunchPort | null {
  if (!ring || typeof portId !== 'string') return null;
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
  if (!out) return;
  if (!ring || !pos) {
    out.port = null;
    out.distM = Number.POSITIVE_INFINITY;
    return;
  }
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) {
    out.port = null;
    out.distM = Number.POSITIVE_INFINITY;
    return;
  }
  const ports = rimPortsForRing(ring);
  let bestPort: RimLaunchPort | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < ports.length; i++) {
    const port = ports[i];
    if (!port) continue;
    const ds = deltaPosS(pos, port.pos, circ);
    const du = pos.u - port.pos.u;
    const dh = pos.h - port.pos.h;
    const dist = Math.hypot(ds, du, dh);
    if (dist < bestDist) {
      bestDist = dist;
      bestPort = port;
    }
  }

  out.port = bestPort;
  out.distM = Number.isFinite(bestDist) ? bestDist : Number.POSITIVE_INFINITY;
}
