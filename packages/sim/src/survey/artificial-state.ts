// Per-world artificial-light segment repair bitmask and rimward relay substation helpers (#264).
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { ARTIFICIAL_SEGMENTS, artificialSegmentMasksInto } from '@arcward/light';
import type { World } from '../core/types.ts';
import { isFiniteRingPos } from '../player/capsule.ts';
import {
  normaliseSurveyPosSafe,
  resolveSurveyOptionBBandPairs,
  snapSurveyPosToLandStripInto,
  wrapSurveyPosInto,
} from './option-b.ts';

export const ARTIFICIAL_SEGMENTS_COUNT = ARTIFICIAL_SEGMENTS;
export const ALL_ARTIFICIAL_SEGMENTS_MASK = (1 << ARTIFICIAL_SEGMENTS_COUNT) - 1;
/** Default horizontal proximity radius (metres) around a rimward relay substation site. */
export const RELAY_SUBSTATION_RADIUS_M = 120;

interface ArtificialRepairRuntime {
  lastRing: RingSpec | null;
  repairedMask: number;
}

const runtimes = new WeakMap<World, ArtificialRepairRuntime>();
const _masks = { deadMask: 0, dimMask: 0 };
const _wrappedQueryPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function runtime(world: World): ArtificialRepairRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = { lastRing: world.ring, repairedMask: 0 };
    runtimes.set(world, rt);
  }
  if (rt.lastRing !== world.ring) {
    rt.lastRing = world.ring;
    rt.repairedMask = 0;
  }
  return rt;
}

/** Returns the 24-bit repaired-segment mask for `world`, automatically cleared on ring switches. */
export function getArtificialRepairedMask(world: World): number {
  return runtime(world).repairedMask;
}

/** Marks one artificial-light segment (`0..23`) repaired and returns the updated bitmask. */
export function repairArtificialSegment(
  world: World,
  segmentIndex: number,
): { mask: number; changed: boolean } {
  if (
    !Number.isInteger(segmentIndex) ||
    segmentIndex < 0 ||
    segmentIndex >= ARTIFICIAL_SEGMENTS_COUNT
  ) {
    const cur = getArtificialRepairedMask(world);
    return { mask: cur, changed: false };
  }
  const rt = runtime(world);
  const next = (rt.repairedMask | (1 << segmentIndex)) & ALL_ARTIFICIAL_SEGMENTS_MASK;
  const changed = next !== rt.repairedMask;
  rt.repairedMask = next;
  return { mask: next, changed };
}

/**
 * Deterministic terrain site for segment `segmentIndex`'s rimward relay substation.
 * Alternates between `+0.44 * widthM` and `-0.44 * widthM` rimward corridors centred on the segment arc.
 * On O'Neill Option B cylinders, sites that would land inside transparent glass skylight bays are
 * snapped onto the nearest safe solid land strip.
 */
export function relaySubstationPosForSegment(spec: RingSpec, segmentIndex: number): RingPos {
  if (!spec || typeof spec !== 'object') {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const idx = Number.isFinite(segmentIndex)
    ? ((Math.trunc(segmentIndex) % ARTIFICIAL_SEGMENTS_COUNT) + ARTIFICIAL_SEGMENTS_COUNT) %
      ARTIFICIAL_SEGMENTS_COUNT
    : 0;
  const circ =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 64;
  const widthM = Number.isFinite(spec.widthM) && spec.widthM >= 0 ? spec.widthM : 0;
  const s = ((idx + 0.5) / ARTIFICIAL_SEGMENTS_COUNT) * circ;
  const u = (idx % 2 === 0 ? 1 : -1) * (widthM * 0.44);
  const pos = normaliseSurveyPosSafe({ ts0: 0, s, u, h: 0 }, circ);
  if (
    resolveSurveyOptionBBandPairs(spec) > 0 &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
  ) {
    snapSurveyPosToLandStripInto(spec, pos, pos);
  }
  return pos;
}

/**
 * Returns the segment index (`0..23`) of an unrepaired faulted segment whose rimward relay
 * substation is within `maxDistM` horizontally of `pos`, or `null` on non-artificial rings.
 */
export function findRepairableRelayNear(
  spec: RingSpec,
  pos: RingPos,
  repairedMask: number,
  maxDistM = RELAY_SUBSTATION_RADIUS_M,
): number | null {
  if (
    !spec ||
    typeof spec !== 'object' ||
    spec.light?.kind !== 'artificial' ||
    !spec.light.artificial ||
    !Number.isFinite(maxDistM) ||
    !(maxDistM > 0) ||
    !isFiniteRingPos(pos) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM < 0
  ) {
    return null;
  }
  const art = spec.light.artificial;
  const cond = Number.isFinite(art.condition) ? Math.max(0, Math.min(1, art.condition)) : 1;
  artificialSegmentMasksInto(spec.seed, cond, _masks);
  const safeMask = Number.isFinite(repairedMask) ? repairedMask >>> 0 : 0;
  const maskCleared = ~safeMask & ALL_ARTIFICIAL_SEGMENTS_MASK;
  const faultMask =
    cond < 0.95 ? maskCleared : ((_masks.deadMask | _masks.dimMask) & maskCleared) >>> 0;
  if (faultMask === 0) return null;

  const wrappedPos = wrapSurveyPosInto(pos, spec.circumferenceM, _wrappedQueryPos);
  const maxDistSq = maxDistM * maxDistM;
  let bestIdx: number | null = null;
  let bestDistSq = maxDistSq;
  for (let i = 0; i < ARTIFICIAL_SEGMENTS_COUNT; i++) {
    if ((faultMask & (1 << i)) === 0) continue;
    const sub = relaySubstationPosForSegment(spec, i);
    const ds = deltaPosS(sub, wrappedPos, spec.circumferenceM);
    const du = wrappedPos.u - sub.u;
    const dSq = ds * ds + du * du;
    if (Number.isFinite(dSq) && dSq <= bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }
  return bestIdx;
}
