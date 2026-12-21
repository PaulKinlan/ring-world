// render-compat-level (#7359) on real (or software) WebGPU: a compatibility device runs the
// cut-down list with no validation errors; a full device never selects it.
import type { RenderPass, RingSpec } from '@arcward/core';
import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { auditGpu } from '../device/compat-audit.ts';
import { enabledLazyPasses, type LazyPassEntry } from '../frame/pass-filter.ts';
import { discoverLazyPasses } from '../frame/passes-lazy.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';

/** The render flags that switch on every pass of the list. */
const LIST_FLAGS = new Set([
  'atmo-hifi',
  'render-hifi',
  'render-shadows',
  'render-terrain',
  'overview-skirt',
  'render-trees',
  'render-ground-cover',
  'arch-optics',
  'galactic-band',
  'render-water',
  'taa',
  'render-post',
  // On by default in the game, off the list: a compatibility device must not run them.
  'render-clouds',
  'render-reflections',
  'render-ambient',
]);

async function hasCompatAdapter(): Promise<boolean> {
  const opts = { featureLevel: 'compatibility' } as GPURequestAdapterOptions;
  return !!(await navigator.gpu?.requestAdapter(opts));
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function run(opts: {
  featureLevel: 'core' | 'compatibility';
  entries?: readonly LazyPassEntry[];
  frames: number;
  ring?: RingSpec;
}) {
  const capture = { errors: [] as string[], adapter: null, device: null as GPUDevice | null };
  const mode = opts.featureLevel;
  const view = new FakeView();
  view.set({ ts0: 0, s: 3, u: 2, h: 10, yaw: 0.3, pitch: -0.35, fovRad: 1.2 }, true);
  let passes: readonly RenderPass[] = [];
  const fatal: string[] = [];
  const entries =
    opts.entries ?? enabledLazyPasses(discoverLazyPasses(), LIST_FLAGS, opts.ring ?? debugRing());
  const r = new Renderer({
    size: { width: 256, height: 144 },
    flags: LIST_FLAGS,
    quality: 'low',
    lazyPasses: entries,
    view,
    input: null,
    featureLevel: opts.featureLevel,
    gpu: auditGpu(navigator.gpu, mode, capture),
    onPasses: (p) => {
      passes = p;
    },
    onFatal: (reason) => fatal.push(reason),
  });
  await r.start();
  r.setRing(opts.ring ?? debugRing());
  const t0 = performance.now();
  while (passes.length === 0 && performance.now() - t0 < 60_000) await sleep(50);
  const frameMs: number[] = [];
  for (let i = 0; i < opts.frames; i++) {
    view.set({ s: 3 + i * 0.5 });
    const f0 = performance.now();
    r.frame(performance.now() + i * 16.7);
    await capture.device?.queue.onSubmittedWorkDone();
    frameMs.push(performance.now() - f0);
    await sleep(0);
  }
  await sleep(50);
  const names = passes.map((p) => p.name);
  r.destroy();
  return { errors: capture.errors, names, fatal, frameMs };
}

describe('the compatibility level on a GPU', () => {
  it('a compatibility device runs the cut-down list with no validation errors', async (t) => {
    if (!(await hasCompatAdapter())) return t.skip();
    const res = await run({ featureLevel: 'compatibility', frames: 8 });
    expect(res.fatal).toEqual([]);
    expect(res.errors).toEqual([]);
    expect(res.names).toContain('depth-copy');
    for (const name of ['terrain', 'water', 'post']) expect(res.names).toContain(name);
    for (const name of ['clouds', 'reflections', 'ambient']) expect(res.names).not.toContain(name);
    const sorted = [...res.frameMs].sort((a, b) => a - b);
    console.info(
      '[compat-level]',
      JSON.stringify({ passes: res.names, medianFrameMs: sorted[sorted.length >> 1] }),
    );
  }, 120_000);

  it('a full device never selects the list', async (t) => {
    if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) return t.skip();
    const stub = (id: string): LazyPassEntry => ({
      id,
      load: async () => ({
        default: (): RenderPass => ({
          name: id,
          order: PASS_ORDER.debug,
          async init() {},
          setRing() {},
          encode() {},
          destroy() {},
        }),
      }),
    });
    const entries = [stub('terrain'), stub('clouds')];
    const core = await run({ featureLevel: 'core', entries, frames: 1 });
    expect(core.names).toEqual(expect.arrayContaining(['terrain', 'clouds']));
    expect(core.names).not.toContain('depth-copy');
    if (await hasCompatAdapter()) {
      const compat = await run({ featureLevel: 'compatibility', entries, frames: 1 });
      expect(compat.names).toEqual(expect.arrayContaining(['terrain', 'depth-copy']));
      expect(compat.names).not.toContain('clouds');
    }
  }, 120_000);
});
