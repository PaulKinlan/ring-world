// Workbench scenes for signal fires (`workbench/signal-fires.html`): a ring of fires seen
// from the ground, and a few fires close by.
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { SignalFireRenderInput } from './types.ts';

function onRing(ring: RingSpec, absS: number, u: number): RingPos {
  const wrapped = ((absS % ring.circumferenceM) + ring.circumferenceM) % ring.circumferenceM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  return { ts0, s: wrapped - ts0 * TILE_BASE_M, u, h: 0 };
}

const hash = (n: number): number => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * `count` fires round the whole ring, gathered loosely around sixty places the way fires
 * gather along coasts and valleys, with a few strays. Deterministic.
 */
export function ringOfFires(ring: RingSpec, count: number): SignalFireRenderInput[] {
  const fires: SignalFireRenderInput[] = [];
  const n = Math.max(0, Math.floor(count));
  for (let i = 0; i < n; i++) {
    const place = i % 60;
    const stray = i % 9 === 0 ? 6 : 1;
    const t = hash(place) + (hash(i * 3 + 0.5) - 0.5) * 0.004 * stray;
    const u =
      ring.widthM * ((hash(place + 100) - 0.5) * 0.7 + (hash(i * 5 + 0.25) - 0.5) * 0.06 * stray);
    fires.push({
      pos: onRing(ring, t * ring.circumferenceM, u),
      strength: 0.5 + 0.5 * hash(i * 7 + 0.75),
    });
  }
  return fires;
}

/** Up to four fires a short walk in front of a camera at `camAbsS`, looking along +s. */
export function firesNearby(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
): SignalFireRenderInput[] {
  return [
    { pos: onRing(ring, camAbsS + 9, camU - 1.5) },
    { pos: onRing(ring, camAbsS + 30, camU + 8), strength: 0.8 },
    { pos: onRing(ring, camAbsS + 90, camU - 20), strength: 0.6 },
    { pos: onRing(ring, camAbsS + 400, camU + 60) },
  ];
}
