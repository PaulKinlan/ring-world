// Real-GPU check definition for task `cylinder-light-sources-shader` (docs/tasks/cylinder-light-sources-shader.md, "Needs a real GPU"; decisions 2026-12-08-rr4-real-gpu-checks and 2026-12-10-cylinder-light-sources). Discovered automatically by `pnpm bench --gpu-check cylinder-light-sources-shader`.
//
// Before and after screenshots (`?flags=cylinder-light-sources` off, then on) of every scenario:
// - the open ring: the reference views (`tools/bench/scenes/ref-*.ts`, design 33) and the
// axis-line base ring the cylinders are built from, at day, dusk and night; the flag must not change any of them;
// - each closed cylinder preset (`?flags=oneill-cylinder&cylinder=<id>`, camera at the preset's
// own axial pose from `apps/web/src/oneill-cylinder/boot.ts`), at day, dusk and night. Plus sky-pass GPU time per tier, for the default M1.5 sky (`gpu.hifi-sky`) and the M1 fallback (`gpu.sky`, `?flags=no-atmo-hifi`), each with the flag on.
//
// Times: the base ring `copper-arch` with `class=small&light=artificial` is lit by an axis-line scheme, whose clock has no offset along the ring, so the address `t` is the sources' day fraction exactly (each source takes the scheme's `dayLengthS` and `phase`, decision 2026-12-11-cylinder-light-scenario-sources). Window mirrors are open for t in (0.25, 0.75) and close over the last tenth of that span; the axial lamp is lit for t in (0.25, 0.75), fullest at 0.5. So day is t = 0.5 for both, window dusk is t = 0.72 (mirrors about two thirds open and near full tilt), lamp dusk is t = 0.28 (lamp at about 45%), and night is t = 0.9.
//
// GPU budget (design 34, "GPU budget per frame"): the sky row is 0.5 ms on the laptop tier and 0.6 ms on the hero tier. `budgetsMs` holds one figure per metric, so it states the laptop 0.5 ms for every scene; a hero (`high`) scene between 0.5 and 0.6 ms is inside its own budget. Scenes run at the gpu-check viewport (1920x1080), the laptop output; the hero budget is set at 1440p, so a hero scene within 0.6 ms here is not yet proof at 1440p.
import type { BenchScene, GpuCheckShot, GpuCheckSpec } from '../src/types.ts';
import { discoverReferenceScenes } from '../visual/runner.ts';

const FLAG = 'cylinder-light-sources';
const CYLINDER_FLAG = 'oneill-cylinder';
const BASE = '/r/copper-arch?class=small&light=artificial';
/** The cylinder swap runs after the page starts, then terrain streams in: settle longer. */
const CYLINDER_SETTLE_MS = 4000;

type CylinderId = 'island-three' | 'island-three-banded' | 'rama' | 'topopolis';

const CYLINDERS: readonly { id: CylinderId; label: string; source: 'window' | 'lamp' }[] = [
  { id: 'island-three', label: 'Island Three, continuous land', source: 'lamp' },
  { id: 'island-three-banded', label: 'Island Three, three window strips', source: 'window' },
  { id: 'rama', label: 'Three-strip cylinder (R = 8 km)', source: 'lamp' },
  { id: 'topopolis', label: 'Topopolis', source: 'lamp' },
];

const TIMES = {
  window: [
    { name: 'day', t: 0.5, what: 'mirrors open, beams square on' },
    { name: 'dusk', t: 0.72, what: 'mirrors closing at full tilt' },
    { name: 'night', t: 0.9, what: 'mirrors shut' },
  ],
  lamp: [
    { name: 'day', t: 0.5, what: 'lamp at full output' },
    { name: 'dusk', t: 0.28, what: 'lamp rising, about 45%' },
    { name: 'night', t: 0.9, what: 'lamp off' },
  ],
} as const;

const OPEN_TIMES = [
  { name: 'day', t: 0.5 },
  { name: 'dusk', t: 0.75 },
  { name: 'night', t: 0 },
] as const;

/** Off then on, with the given base flags. */
function beforeAfter(
  shot: Omit<GpuCheckShot, 'name' | 'flags' | 'caption'> & { name: string; caption: string },
  baseFlags: readonly string[],
): GpuCheckShot[] {
  return [
    {
      ...shot,
      name: `${shot.name}-off`,
      ...(baseFlags.length > 0 ? { flags: baseFlags } : {}),
      caption: `${shot.caption}, flag off (before)`,
    },
    {
      ...shot,
      name: `${shot.name}-on`,
      flags: [...baseFlags, FLAG],
      caption: `${shot.caption}, flag on (after)`,
    },
  ];
}

const referenceScenes = await discoverReferenceScenes();

const openReferenceShots: GpuCheckShot[] = referenceScenes.flatMap((scene) =>
  beforeAfter(
    {
      name: `open-${scene.id}`,
      address: scene.address,
      quality: 'high',
      settleMs: 3000,
      caption: `Open ring reference view ${scene.id}: ${scene.description}`,
    },
    scene.flags ?? [],
  ),
);

const openBaseShots: GpuCheckShot[] = OPEN_TIMES.flatMap(({ name, t }) =>
  beforeAfter(
    {
      name: `open-axis-line-${name}`,
      address: `${BASE}&t=${t}&look=0,50&alt=320`,
      caption: `Open base ring (axis-line) at ${name}, t=${t}`,
    },
    [],
  ),
);

const cylinderShots: GpuCheckShot[] = CYLINDERS.flatMap(({ id, label, source }) =>
  TIMES[source].flatMap(({ name, t, what }) =>
    beforeAfter(
      {
        name: `${id}-${name}`,
        address: `${BASE}&t=${t}&cylinder=${id}`,
        settleMs: CYLINDER_SETTLE_MS,
        caption: `${label} at ${name}, t=${t} (${what})`,
      },
      [CYLINDER_FLAG],
    ),
  ),
);

/**
 * The sky pipelines test depth `equal` against the clear value, so a pixel that terrain, water or
 * the walls already cover costs the sky pass nothing. Inside a closed cylinder those cover the
 * whole frame and the pass measures 0.00 ms, which proves nothing; with them off the pass draws the
 * cylinder interior (arch, end caps, lamp) across the frame, which is its worst case.
 */
const SKY_ONLY_FLAGS = ['no-render-terrain', 'no-render-water', 'no-render-waterfalls'] as const;

/** A slow look-around 1.4 km above the floor at s = 0 of `cylinder`, at one quality and sky pass. */
function skyScene(
  id: string,
  cylinder: CylinderId,
  quality: 'low' | 'high',
  extraFlags: readonly string[],
): BenchScene {
  const tier = quality === 'high' ? 'hero' : 'laptop';
  return {
    id,
    description: `${cylinder} at noon under its own sources, ${tier} tier, sky pass GPU time`,
    address: `${BASE}&t=0.5&cylinder=${cylinder}`,
    quality,
    durationS: 8,
    flags: [CYLINDER_FLAG, FLAG, ...SKY_ONLY_FLAGS, ...extraFlags],
    keyframes: [
      { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 1_400 }, look: [Math.PI / 2, 0.2] },
      { atS: 4, pos: { ts0: 0, s: 0, u: 0, h: 1_400 }, look: [Math.PI, 0.9] },
      { atS: 8, pos: { ts0: 0, s: 0, u: 0, h: 1_400 }, look: [1.5 * Math.PI, 0.2] },
    ],
  };
}

const gpuCheck: GpuCheckSpec = {
  taskId: 'cylinder-light-sources-shader',
  budgetsMs: {
    'gpu.hifi-sky': 0.5,
    'gpu.sky': 0.5,
  },
  scenes: [
    // The banded preset runs the window strip loop (hero) or its closed form (laptop).
    skyScene('cylinder-sources-banded-hero', 'island-three-banded', 'high', []),
    skyScene('cylinder-sources-banded-laptop', 'island-three-banded', 'low', []),
    skyScene('cylinder-sources-lamp-hero', 'rama', 'high', []),
    skyScene('cylinder-sources-lamp-laptop', 'rama', 'low', []),
    skyScene('cylinder-sources-banded-hero-m1', 'island-three-banded', 'high', ['no-atmo-hifi']),
    skyScene('cylinder-sources-banded-laptop-m1', 'island-three-banded', 'low', ['no-atmo-hifi']),
  ],
  screenshots: [...openReferenceShots, ...openBaseShots, ...cylinderShots],
};

export default gpuCheck;
