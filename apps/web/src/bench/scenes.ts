import type { PathKeyframe, Quality } from '@arcward/core';
import type { BenchSceneConfig } from './types.ts';

const Q = Math.PI / 4;

/** Built-in M1 benchmark scenes for standalone `?bench=<id>` runs in the browser. */
export const BUILTIN_BENCH_SCENES: Readonly<Record<string, BenchSceneConfig>> = {
  'great-noon-walk': {
    id: 'great-noon-walk',
    description: 'Great ring, walking 60 s across a province at noon.',
    address: '/r/amber-hollow?class=great&t=0.5',
    quality: 'high',
    durationS: 60,
    keyframes: [
      { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [0, 0.05] },
      { atS: 15, pos: { ts0: 0, s: 90, u: 12, h: 1.7 }, look: [0.18, 0.08] },
      { atS: 30, pos: { ts0: 0, s: 180, u: 0, h: 1.7 }, look: [-0.15, 0.04] },
      { atS: 45, pos: { ts0: 0, s: 270, u: -12, h: 1.7 }, look: [0.12, 0.1] },
      { atS: 60, pos: { ts0: 0, s: 360, u: 0, h: 1.7 }, look: [0, 0.05] },
    ],
  },
  'great-dusk-climb': {
    id: 'great-dusk-climb',
    description: 'Great ring, flying from the ground to 40 km at a shadow edge.',
    address: '/r/amber-hollow?class=great&t=0.73',
    quality: 'high',
    durationS: 30,
    keyframes: [
      { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 2 }, look: [0, 0.08] },
      { atS: 6, pos: { ts0: 0, s: 120, u: 0, h: 120 }, look: [0.1, -0.05] },
      { atS: 14, pos: { ts0: 0, s: 800, u: 200, h: 2_000 }, look: [0.2, -0.18] },
      { atS: 22, pos: { ts0: 0, s: 3_000, u: 500, h: 12_000 }, look: [0.1, -0.28] },
      { atS: 30, pos: { ts0: 0, s: 8_000, u: 0, h: 40_000 }, look: [0, -0.2] },
    ],
  },
  'orbital-sunset-pan': {
    id: 'orbital-sunset-pan',
    description: 'Orbital, slow 360-degree pan at sunset.',
    address: '/r/amber-hollow?class=orbital&t=0.75',
    quality: 'high',
    durationS: 20,
    keyframes: [
      { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [0, 0.08] },
      { atS: 2.5, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [Q, 0.08] },
      { atS: 5, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [2 * Q, 0.1] },
      { atS: 7.5, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [3 * Q, 0.12] },
      { atS: 10, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [Math.PI, 0.1] },
      { atS: 12.5, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [-3 * Q, 0.08] },
      { atS: 15, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [-2 * Q, 0.06] },
      { atS: 17.5, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [-Q, 0.08] },
      { atS: 20, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [0, 0.08] },
    ],
  },
  'small-ring-arch': {
    id: 'small-ring-arch',
    description: 'Small ring, looking up the arch while walking.',
    address: '/r/amber-hollow?class=small&t=0.5',
    quality: 'high',
    durationS: 30,
    keyframes: [
      { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [0, 0.2] },
      { atS: 10, pos: { ts0: 0, s: 60, u: 0, h: 1.7 }, look: [0, 0.65] },
      { atS: 20, pos: { ts0: 0, s: 120, u: 10, h: 1.7 }, look: [0.08, 0.95] },
      { atS: 30, pos: { ts0: 0, s: 180, u: 0, h: 1.7 }, look: [0, 0.45] },
    ],
  },
};

const QUALITIES = new Set<Quality>(['low', 'high']);
export const MAX_BENCH_DURATION_S = 3_600;

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

/** Proportionally scales keyframe timestamps to fit `targetDurationS`. */
export function scaleKeyframes(
  keyframes: readonly PathKeyframe[],
  targetDurationS: number,
): PathKeyframe[] {
  if (!Array.isArray(keyframes) || keyframes.length === 0) return [];
  const lastAt = keyframes[keyframes.length - 1]?.atS ?? 0;
  const scale =
    Number.isFinite(lastAt) && lastAt > 0 && Number.isFinite(targetDurationS) && targetDurationS > 0
      ? targetDurationS / lastAt
      : 1;
  return keyframes
    .filter((k): k is PathKeyframe => Boolean(k && typeof k === 'object' && k.pos && k.look))
    .map((k) => {
      const safeAt = Number.isFinite(k.atS) ? k.atS : 0;
      return {
        atS: normZero(Math.round(safeAt * scale * 1000) / 1000),
        pos: { ...k.pos },
        look: [k.look[0], k.look[1]],
      };
    });
}

/** Resolves a scene from injected Playwright config or built-in M1 scenes, applying query overrides. */
export function resolveBenchScene(name: string, search = ''): BenchSceneConfig | null {
  if (typeof name !== 'string' || name.length === 0) return null;
  const injected = (globalThis as { __arcwardBenchConfig?: BenchSceneConfig }).__arcwardBenchConfig;
  const base =
    injected && typeof injected === 'object' && !Array.isArray(injected) && injected.id === name
      ? injected
      : Object.hasOwn(BUILTIN_BENCH_SCENES, name)
        ? BUILTIN_BENCH_SCENES[name]
        : undefined;
  if (!base || !Array.isArray(base.keyframes)) return null;

  const params = new URLSearchParams(typeof search === 'string' ? search : '');
  const durRaw = params.get('benchDuration');
  const durNum = durRaw !== null ? Number(durRaw) : Number.NaN;
  const durationS =
    Number.isFinite(durNum) && durNum > 0 ? Math.min(MAX_BENCH_DURATION_S, durNum) : base.durationS;
  const qRaw = params.get('quality');
  const quality = qRaw && QUALITIES.has(qRaw as Quality) ? (qRaw as Quality) : base.quality;
  const keyframes =
    durationS !== base.durationS
      ? scaleKeyframes(base.keyframes, durationS)
      : base.keyframes.map((k) => ({
          atS: k.atS,
          pos: { ...k.pos },
          look: [k.look[0], k.look[1]] as [number, number],
        }));

  return {
    ...base,
    quality,
    durationS,
    keyframes,
  };
}
