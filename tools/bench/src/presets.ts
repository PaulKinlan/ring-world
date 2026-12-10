import type { BenchKeyframe, BenchScene, BenchViewport } from './types.ts';

/** Standard 13-inch / 14-inch MacBook Retina viewport at DPR 2 (`1440x900` -> `2880x1800` backing). */
export const MACBOOK_RETINA_VIEWPORT: Readonly<BenchViewport> = Object.freeze({
  width: 1440,
  height: 900,
  deviceScaleFactor: 2,
});

const GREAT_BARE_KEYFRAMES = [
  { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [0, 0.05] as [number, number] },
  { atS: 3, pos: { ts0: 0, s: 72, u: 4, h: 1.7 }, look: [0.12, 0.06] as [number, number] },
  { atS: 6, pos: { ts0: 0, s: 144, u: 0, h: 1.7 }, look: [0, 0.05] as [number, number] },
] as const;

const COASTAL_KEYFRAMES = [
  { atS: 0, pos: { ts0: 0, s: 0, u: -42, h: 14 }, look: [0.68, -0.16] as [number, number] },
  { atS: 3, pos: { ts0: 0, s: 12, u: -40, h: 14 }, look: [0.78, -0.14] as [number, number] },
  { atS: 6, pos: { ts0: 0, s: 24, u: -42, h: 14 }, look: [0.72, -0.16] as [number, number] },
] as const;

const INTO_GROUND_POS = { ts0: 974_848, s: 0, u: 1_048_576, h: 175 } as const;
const INTO_GROUND_KEYFRAMES = [
  { atS: 0, pos: { ...INTO_GROUND_POS }, look: [0.244, 0.07] as [number, number] },
  { atS: 6, pos: { ...INTO_GROUND_POS }, look: [0.244, 0.07] as [number, number] },
] as const;

function cloneKeyframes(frames: readonly BenchKeyframe[]): BenchKeyframe[] {
  return frames.map((k) => ({
    atS: k.atS,
    pos: { ...k.pos },
    look: [k.look[0], k.look[1]] as [number, number],
  }));
}

/**
 * MacBook Retina (`1440x900 @ DPR 2`) presets across both tiers (`low` laptop / `high` hero)
 * with dynamic resolution left ON (`no ?scale=fixed`) on the scoreboard's core scenes (#4575).
 */
export const MACBOOK_RETINA_SCENES: readonly BenchScene[] = [
  {
    id: 'macbook-great-bare-low',
    description: 'MacBook Retina 1440x900@2x low tier (dynres ON) on great bare /.',
    address: '/r/amber-hollow?class=great&t=0.5',
    quality: 'low',
    durationS: 6,
    viewport: { ...MACBOOK_RETINA_VIEWPORT },
    keyframes: cloneKeyframes(GREAT_BARE_KEYFRAMES),
  },
  {
    id: 'macbook-great-bare-high',
    description: 'MacBook Retina 1440x900@2x high tier (dynres ON) on great bare /.',
    address: '/r/amber-hollow?class=great&t=0.5',
    quality: 'high',
    durationS: 6,
    viewport: { ...MACBOOK_RETINA_VIEWPORT },
    keyframes: cloneKeyframes(GREAT_BARE_KEYFRAMES),
  },
  {
    id: 'macbook-coastal-low',
    description: 'MacBook Retina 1440x900@2x low tier (dynres ON) on coastal tidewater-basin.',
    address: '/r/tidewater-basin?class=bishop&t=0.5',
    quality: 'low',
    durationS: 6,
    viewport: { ...MACBOOK_RETINA_VIEWPORT },
    keyframes: cloneKeyframes(COASTAL_KEYFRAMES),
  },
  {
    id: 'macbook-coastal-high',
    description: 'MacBook Retina 1440x900@2x high tier (dynres ON) on coastal tidewater-basin.',
    address: '/r/tidewater-basin?class=bishop&t=0.5',
    quality: 'high',
    durationS: 6,
    viewport: { ...MACBOOK_RETINA_VIEWPORT },
    keyframes: cloneKeyframes(COASTAL_KEYFRAMES),
  },
  {
    id: 'macbook-into-the-ground-low',
    description: 'MacBook Retina 1440x900@2x low tier (dynres ON) on ref-into-the-ground.',
    address: '/r/amber-hollow/fes-du?class=tuned&t=0.35&alt=175&look=14,4',
    quality: 'low',
    durationS: 6,
    flags: ['digging'],
    viewport: { ...MACBOOK_RETINA_VIEWPORT },
    keyframes: cloneKeyframes(INTO_GROUND_KEYFRAMES),
  },
  {
    id: 'macbook-into-the-ground-high',
    description: 'MacBook Retina 1440x900@2x high tier (dynres ON) on ref-into-the-ground.',
    address: '/r/amber-hollow/fes-du?class=tuned&t=0.35&alt=175&look=14,4',
    quality: 'high',
    durationS: 6,
    flags: ['digging'],
    viewport: { ...MACBOOK_RETINA_VIEWPORT },
    keyframes: cloneKeyframes(INTO_GROUND_KEYFRAMES),
  },
];

export const BENCH_PRESET_PACKS: Readonly<Record<string, readonly BenchScene[]>> = {
  macbook: MACBOOK_RETINA_SCENES,
};
