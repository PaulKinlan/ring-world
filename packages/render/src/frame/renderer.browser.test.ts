// The renderer in Chromium with real (or software) WebGPU: one frame of the debug grid
// read back and compared with a stored image, device-loss recovery, CPU time per frame.
// Software rendering times are never reported as performance (docs/tasks/render-core.md).
import { type FrameContext, PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { debugRing } from '../debug/ring.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import type { FrameHookPass, HifiFrameContext } from './hifi-hooks.ts';
import { discoverPasses, enabledPasses, type PassEntry } from './passes.ts';
import { MAX_RECOVERIES, Renderer } from './renderer.ts';
import { captureFrame, FakeView } from './testing.ts';

const W = 128;
const H = 72;
const GOLDEN = 'src/frame/__golden__/debug-grid-128x72.json';

const made: Renderer[] = [];
afterEach(() => {
  for (const r of made.splice(0)) r.destroy();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

function debugPasses(flags: ReadonlySet<string>): PassEntry[] {
  // Isolate render-core tests to the debug pass so unflagged real passes added in later
  // tasks (sky, terrain, atmosphere) do not perturb the debug-grid golden or pass counts.
  const entries = discoverPasses().filter((e) => e.id === 'debug');
  if (entries.length !== 1) throw new Error(`expected 1 debug pass entry, found ${entries.length}`);
  return enabledPasses(entries, flags);
}

function setup(flags = ['debug-grid'], onPasses?: (names: string[]) => void) {
  const view = new FakeView();
  // 10 m above the datum, looking along +s and 20 degrees down, near the seam of the ring.
  view.set({ ts0: 0, s: 3, u: 2, h: 10, yaw: 0.3, pitch: -0.35, fovRad: 1.2 }, true);
  let fatal = '';
  const flagSet = new Set(flags);
  // No canvas: draw into a texture. Headless Chromium on some machines (GitHub's runners)
  // loses the device when a canvas is presented; worker.browser.test.ts covers the canvas.
  const r = new Renderer({
    size: { width: W, height: H },
    flags: flagSet,
    quality: 'low',
    passes: debugPasses(flagSet),
    view,
    input: null,
    onFatal: (reason) => {
      fatal = reason;
    },
    ...(onPasses ? { onPasses: (ps) => onPasses(ps.map((p) => p.name)) } : {}),
  });
  made.push(r);
  return { view, r, fatal: () => fatal };
}

async function waitFor(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((res) => setTimeout(res, 2));
  }
}

async function pixels(r: Renderer): Promise<Uint8Array> {
  return (await captureFrame(r)).rgba;
}

function px(d: Uint8Array, x: number, y: number): number[] {
  const i = (y * W + x) * 4;
  return [d[i] ?? 0, d[i + 1] ?? 0, d[i + 2] ?? 0];
}

function toBase64(d: Uint8Array): string {
  let s = '';
  for (let i = 0; i < d.length; i++) s += String.fromCharCode(d[i] ?? 0);
  return btoa(s);
}

function fromBase64(b: string): Uint8Array {
  const s = atob(b);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

describe('Renderer (WebGPU)', () => {
  it('renders one frame of the debug grid and matches the stored image', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { r } = setup();
    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.includes('debug'));
    const d = await pixels(r);
    // Above the horizon: nothing drawn (black). Below: the ground, never black.
    expect(px(d, W / 2, 2)).toEqual([0, 0, 0]);
    const ground = px(d, W / 2, H - 3);
    expect(ground.some((c) => c > 0)).toBe(true);

    const stored = await commands.readFile(GOLDEN).catch(() => null);
    if (stored === null) {
      await commands.writeFile(GOLDEN, JSON.stringify({ width: W, height: H, rgba: toBase64(d) }));
      console.warn(`wrote ${GOLDEN}; check it in`);
      return;
    }
    const want = fromBase64((JSON.parse(stored) as { rgba: string }).rgba);
    // Software rasterisers differ slightly between versions: allow small differences.
    let bad = 0;
    for (let i = 0; i < want.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        if (Math.abs((want[i + c] ?? 0) - (d[i + c] ?? 0)) > 12) {
          bad++;
          break;
        }
      }
    }
    console.log(`golden: ${bad} of ${W * H} pixels differ`);
    expect(bad / (W * H)).toBeLessThan(0.01);
  });

  it('draws the same grid half way round a great ring as next to s = 0 (floating origin)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(9.6e11); // a great ring
    const tiles = ring.circumferenceM / 64;
    const a = setup();
    await a.r.start();
    a.r.setRing(ring);
    await waitFor(() => a.r.stats.passes.includes('debug'));
    // 2 m past the seam, looking on along +s (the green seam line is behind the camera).
    a.view.set({ ts0: 0, s: 2, u: 2, h: 10, yaw: 0, pitch: -0.35 }, true);
    const nearSeam = await pixels(a.r);
    // About 4.8e11 m round, at the same place in the 1,000 m grid: 125 tiles = 8,000 m.
    const far = 125 * Math.floor(tiles / 2 / 125);
    a.view.set({ ts0: far, s: 2, u: 2, h: 10, yaw: 0, pitch: -0.35 }, true);
    const farAway = await pixels(a.r);
    expect(a.r.stats.rebases).toBe(1);
    let differ = 0;
    for (let i = 0; i < nearSeam.length; i += 4) {
      if (Math.abs((nearSeam[i] ?? 0) - (farAway[i] ?? 0)) > 12) differ++;
    }
    console.log(`seam vs far: ${differ} of ${W * H} pixels differ`);
    expect(differ / (W * H)).toBeLessThan(0.01);
  });

  it('recovers from device loss, at most MAX_RECOVERIES times', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { r, fatal } = setup();
    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.includes('debug'));
    for (let i = 1; i <= MAX_RECOVERIES; i++) {
      const before = r.device;
      before?.destroy();
      await waitFor(() => r.device !== null && r.device !== before && r.stats.passes.length > 0);
      expect(r.stats.recoveries).toBe(i);
      r.frame();
      expect(fatal()).toBe('');
    }
    r.device?.destroy();
    await waitFor(() => fatal() !== '');
    expect(fatal()).toMatch(/lost 4 times/);
    expect(r.device).toBe(null);
  });

  it('hands each new set of passes to onPasses, again after a device recovery (#148)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const calls: string[][] = [];
    const { r } = setup(['debug-grid'], (names) => calls.push(names));
    await r.start();
    r.setRing(debugRing());
    await waitFor(() => calls.length === 1);
    expect(calls[0]).toEqual(['debug']);
    const before = r.device;
    before?.destroy();
    await waitFor(() => calls.length === 2);
    expect(calls[1]).toEqual(['debug']);
  });

  it('drops a pass that throws, abandons that frame, and keeps drawing', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    let encodes = 0;
    const bad: PassEntry = {
      id: 'bad',
      module: {
        default: () => ({
          name: 'bad',
          order: 150,
          init: async () => {},
          setRing: () => {},
          encode: (ctx) => {
            encodes++;
            // Throw with a render pass still open, as a buggy pass would.
            ctx.encoder.beginRenderPass({
              colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
            });
            throw new Error('boom');
          },
          destroy: () => {},
        }),
      },
    };
    const view = new FakeView();
    view.set({ ts0: 0, s: 3, h: 10, pitch: -0.35 }, true);
    const flags = new Set(['debug-grid']);
    const r = new Renderer({
      size: { width: W, height: H },
      flags,
      quality: 'low',
      passes: [...debugPasses(flags), bad],
      view,
    });
    made.push(r);
    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.length === 2);
    r.frame();
    expect(encodes).toBe(1);
    expect(r.stats.passes).toEqual(['debug']);
    expect(r.stats.frames).toBe(0); // abandoned
    const d = await pixels(r);
    expect(r.stats.frames).toBe(1);
    expect(px(d, W / 2, H - 3).some((c) => c > 0)).toBe(true);
  });

  it('keeps CPU time per frame small', async (t) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return t.skip();
    const software = isSoftwareWebGpuAdapter(adapter);
    const { r, view } = setup();
    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.includes('debug'));
    const warmupFrames = software ? 4 : 30;
    for (let i = 0; i < warmupFrames; i++) r.frame(); // warm up
    const framesPerRound = software ? 8 : 30;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < framesPerRound; i++) {
          view.set({ s: (i * 0.1) % 64 });
          r.frame();
        }
      },
      { warmups: 0, ...(software ? { rounds: 1 } : {}) },
    );
    const mean = m.normalisedMs / framesPerRound;
    console.log(
      `render CPU per frame (software WebGPU, not a performance figure): ${mean.toFixed(3)} ms (raw=${(m.ms / framesPerRound).toFixed(3)} ms, factor=${m.runnerFactor.toFixed(2)}x)`,
    );
    // Real budget: under 1 ms on a laptop (task) and FRAME_BUDGET_MS.renderCpu = 3 ms.
    // Shared CI machines: fail only at ten times the 1 ms target, normalised by measureBudget.
    expect(mean).toBeLessThan(10);
  });

  it('coalesces compatible post-opaque colorView render passes via ctx.sharedColorPass (#736)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    let sawNoDepth: boolean | undefined;
    let sawWithDepth: boolean | undefined;
    let coalesceDrawPipe: GPURenderPipeline | null = null;
    let hostPassBegun = 0;

    const noDepthHost: PassEntry = {
      id: 'coalesce-host-nodepth',
      module: {
        default: () => ({
          name: 'coalesce-host-nodepth',
          order: PASS_ORDER.clouds,
          init: async (device) => {
            const mod = device.createShaderModule({
              code: `
                @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
                  let x = select(-1.0, 3.0, i == 1u);
                  let y = select(-1.0, 3.0, i == 2u);
                  return vec4<f32>(x, y, 0.5, 1.0);
                }
                @fragment fn fs() -> @location(0) vec4<f32> {
                  return vec4<f32>(0.0, 0.5, 0.0, 1.0);
                }
              `,
            });
            coalesceDrawPipe = device.createRenderPipeline({
              layout: 'auto',
              vertex: { module: mod, entryPoint: 'vs' },
              fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
            });
          },
          setRing: () => {},
          encode: (ctx) => {
            hostPassBegun++;
            const rp = ctx.encoder.beginRenderPass({
              label: 'host-nodepth',
              colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
            });
            rp.end();
          },
          destroy: () => {
            coalesceDrawPipe = null;
          },
        }),
      },
    };

    const guest: PassEntry = {
      id: 'coalesce-guest',
      module: {
        default: () => ({
          name: 'coalesce-guest',
          order: PASS_ORDER.clouds + 10,
          init: async () => {},
          setRing: () => {},
          encode: (ctx) => {
            const shared = (ctx as HifiFrameContext).sharedColorPass;
            sawNoDepth = shared?.hasDepth;
            if (shared && !shared.hasDepth && coalesceDrawPipe) {
              shared.encoder.setPipeline(coalesceDrawPipe);
              shared.encoder.draw(3);
            }
          },
          destroy: () => {},
        }),
      },
    };

    const view = new FakeView();
    view.set({ ts0: 0, s: 3, h: 10, pitch: -0.35 }, true);
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set(),
      quality: 'low',
      passes: [noDepthHost, guest],
      view,
    });
    made.push(r);
    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.length === 2);
    const out = await pixels(r);
    expect(hostPassBegun).toBe(1);
    expect(sawNoDepth).toBe(false);
    // Guest drew green (G channel > 100) directly inside host's deferred pass.
    expect(px(out, W / 2, H / 2)[1]).toBeGreaterThan(100);

    // Also verify hasDepth=true propagation on a depth-attached host pass.
    const depthHost: PassEntry = {
      id: 'coalesce-host-depth',
      module: {
        default: () => ({
          name: 'coalesce-host-depth',
          order: PASS_ORDER.atmosphere,
          init: async () => {},
          setRing: () => {},
          encode: (ctx) => {
            const rp = ctx.encoder.beginRenderPass({
              label: 'host-depth',
              colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
              depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
            });
            rp.end();
          },
          destroy: () => {},
        }),
      },
    };
    const depthGuest: PassEntry = {
      id: 'coalesce-guest-depth',
      module: {
        default: () => ({
          name: 'coalesce-guest-depth',
          order: PASS_ORDER.clouds + 10,
          init: async () => {},
          setRing: () => {},
          encode: (ctx) => {
            sawWithDepth = (ctx as HifiFrameContext).sharedColorPass?.hasDepth;
          },
          destroy: () => {},
        }),
      },
    };
    const r2 = new Renderer({
      size: { width: W, height: H },
      flags: new Set(),
      quality: 'low',
      passes: [depthHost, depthGuest],
      view,
    });
    made.push(r2);
    await r2.start();
    r2.setRing(debugRing());
    await waitFor(() => r2.stats.passes.length === 2);
    r2.frame();
    expect(sawWithDepth).toBe(true);
  });

  it('coalesces pre-sceneCopy sky passes (260..269) and flushes before sceneCopy (#794)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    let skyGuestHasDepth: boolean | undefined;
    let sceneCopyShared: unknown = 'unset';
    let guestPipe: GPURenderPipeline | null = null;
    let hostPassBegun = 0;

    const skyHost: PassEntry = {
      id: 'coalesce-sky-host',
      module: {
        default: () => ({
          name: 'coalesce-sky-host',
          order: 260,
          init: async (device) => {
            const mod = device.createShaderModule({
              code: `
                @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
                  let x = select(-1.0, 3.0, i == 1u);
                  let y = select(-1.0, 3.0, i == 2u);
                  return vec4<f32>(x, y, 0.0, 1.0);
                }
                @fragment fn fs() -> @location(0) vec4<f32> {
                  return vec4<f32>(0.0, 0.5, 0.0, 1.0);
                }
              `,
            });
            guestPipe = device.createRenderPipeline({
              layout: 'auto',
              vertex: { module: mod, entryPoint: 'vs' },
              fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
              depthStencil: {
                format: 'depth32float',
                depthWriteEnabled: false,
                depthCompare: 'always',
              },
            });
          },
          setRing: () => {},
          encode: (ctx) => {
            hostPassBegun++;
            const rp = ctx.encoder.beginRenderPass({
              label: 'sky-host-depth',
              colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
              depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
            });
            rp.end();
          },
          destroy: () => {
            guestPipe = null;
          },
        }),
      },
    };

    const skyGuest: PassEntry = {
      id: 'coalesce-sky-guest',
      module: {
        default: () => ({
          name: 'coalesce-sky-guest',
          order: 265,
          init: async () => {},
          setRing: () => {},
          encode: (ctx) => {
            const shared = (ctx as HifiFrameContext).sharedColorPass;
            skyGuestHasDepth = shared?.hasDepth;
            if (shared?.hasDepth && guestPipe) {
              shared.encoder.setPipeline(guestPipe);
              shared.encoder.draw(3);
            }
          },
          destroy: () => {},
        }),
      },
    };

    const sceneCopyBarrier: PassEntry = {
      id: 'coalesce-scenecopy-barrier',
      module: {
        default: () => ({
          name: 'coalesce-scenecopy-barrier',
          order: PASS_ORDER.sceneCopy,
          init: async () => {},
          setRing: () => {},
          encode: (ctx) => {
            sceneCopyShared = (ctx as HifiFrameContext).sharedColorPass;
          },
          destroy: () => {},
        }),
      },
    };

    const view = new FakeView();
    view.set({ ts0: 0, s: 3, h: 10, pitch: -0.35 }, true);
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set(),
      quality: 'low',
      passes: [skyHost, skyGuest, sceneCopyBarrier],
      view,
    });
    made.push(r);
    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.length === 3);
    const out = await pixels(r);
    expect(hostPassBegun).toBe(1);
    expect(skyGuestHasDepth).toBe(true);
    expect(sceneCopyShared).toBeUndefined();
    expect(px(out, W / 2, H / 2)[1]).toBeGreaterThan(100);
  });

  it('runs preparePreComposite before order >= water and shares depthless pass with order 310 (#736)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const events: string[] = [];
    let guestPipe: GPURenderPipeline | null = null;
    let guestSawDepth: boolean | undefined;
    let preCompSawShared: unknown = 'unset';
    let atmoHostBegun = 0;

    const preRefl: PassEntry = {
      id: 'precomp-refl',
      module: {
        default: () => ({
          name: 'precomp-refl',
          order: PASS_ORDER.reflections,
          init: async () => {},
          setRing: () => {},
          encode: () => {
            events.push('encode:reflections');
          },
          destroy: () => {},
        }),
      },
    };

    const preWater: PassEntry = {
      id: 'precomp-water',
      module: {
        default: () => ({
          name: 'precomp-water',
          order: PASS_ORDER.water,
          init: async () => {},
          setRing: () => {},
          encode: (ctx) => {
            events.push('encode:water');
            const rp = ctx.encoder.beginRenderPass({
              label: 'water-depth',
              colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
              depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
            });
            rp.end();
          },
          destroy: () => {},
        }),
      },
    };

    const atmoApplyHost: PassEntry = {
      id: 'precomp-atmo',
      module: {
        default: () => ({
          name: 'precomp-atmo',
          order: PASS_ORDER.atmosphere,
          init: async () => {},
          setRing: () => {},
          encode: (ctx) => {
            events.push('encode:atmo');
            atmoHostBegun++;
            const rp = ctx.encoder.beginRenderPass({
              label: 'atmo-nodepth',
              colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
            });
            rp.end();
          },
          destroy: () => {},
        }),
      },
    };

    const cloudsPreGuest: PassEntry = {
      id: 'precomp-clouds',
      module: {
        default: (): FrameHookPass & RenderPass => ({
          name: 'precomp-clouds',
          order: PASS_ORDER.clouds,
          init: async (device) => {
            const mod = device.createShaderModule({
              code: `
                @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
                  let x = select(-1.0, 3.0, i == 1u);
                  let y = select(-1.0, 3.0, i == 2u);
                  return vec4<f32>(x, y, 0.5, 1.0);
                }
                @fragment fn fs() -> @location(0) vec4<f32> {
                  return vec4<f32>(0.0, 0.5, 0.0, 1.0);
                }
              `,
            });
            guestPipe = device.createRenderPipeline({
              layout: 'auto',
              vertex: { module: mod, entryPoint: 'vs' },
              fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
            });
          },
          setRing: () => {},
          preparePreComposite: (ctx: FrameContext) => {
            events.push('preparePreComposite:clouds');
            preCompSawShared = (ctx as HifiFrameContext).sharedColorPass;
            const cp = ctx.encoder.beginComputePass({ label: 'clouds-compute-stub' });
            cp.end();
          },
          encode: (ctx) => {
            events.push('encode:clouds');
            const shared = (ctx as HifiFrameContext).sharedColorPass;
            guestSawDepth = shared?.hasDepth;
            if (shared && !shared.hasDepth && guestPipe) {
              shared.encoder.setPipeline(guestPipe);
              shared.encoder.draw(3);
            }
          },
          destroy: () => {
            guestPipe = null;
          },
        }),
      },
    };

    const view = new FakeView();
    view.set({ ts0: 0, s: 3, h: 10, pitch: -0.35 }, true);
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set(),
      quality: 'low',
      passes: [preRefl, preWater, atmoApplyHost, cloudsPreGuest],
      view,
    });
    made.push(r);
    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.length === 4);
    const out = await pixels(r);
    expect(events).toEqual([
      'encode:reflections',
      'preparePreComposite:clouds',
      'encode:water',
      'encode:atmo',
      'encode:clouds',
    ]);
    expect(preCompSawShared).toBeUndefined();
    expect(atmoHostBegun).toBe(1);
    expect(guestSawDepth).toBe(false);
    expect(px(out, W / 2, H / 2)[1]).toBeGreaterThan(100);
  });
});
