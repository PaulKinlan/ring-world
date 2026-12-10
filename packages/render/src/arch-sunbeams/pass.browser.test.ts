import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createArchSunbeamsPass, {
  ARCH_SUNBEAMS_PASS_ORDER,
  type ArchSunbeamsPass,
  flag,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function diffBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  let diff = 0;
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) diff++;
  }
  return diff;
}

function nearDepthOccluderPass(): RenderPass {
  return {
    name: 'test-near-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.99,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('ArchSunbeamsPass (WebGPU, ?flags=arch-sunbeams)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders volumetric crepuscular sunbeams on Metal 3, honors dormant/full-eclipse/vacuum/reducedMotion/occlusion, and coalesces cleanly', async () => {
    const all = [{ id: 'arch-sunbeams', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'arch-sunbeams')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'arch-sunbeams')).toBe(true);
    expect(ARCH_SUNBEAMS_PASS_ORDER).toBe(PASS_ORDER.clouds + 32);

    const ring = { ...debugRing(), seed: 736999n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 45,
        yaw: 0,
        pitch: 0.08,
        fovRad: 1.15,
        timeS: 7.4,
      },
      true,
    );

    const sampleShafts = [
      {
        pos: { ts0: 0, s: 120, u: 0, h: 0 },
        radiusM: 42,
        lengthM: 520,
        intensity: 1.05,
        palette: 'amber-gold' as const,
      },
      {
        pos: { ts0: 0, s: 185, u: 28, h: 0 },
        radiusM: 38,
        lengthM: 480,
        intensity: 0.95,
        palette: 'zenith-crisp' as const,
      },
    ];

    const pass = createArchSunbeamsPass() as ArchSunbeamsPass;
    pass.setShafts(sampleShafts);
    pass.setLighting({
      skyLight: 0.55,
      sunVisible: true,
      sunDirLocal: [0.22, 0.08, 0.96],
      penumbraFactor: 0.9,
    });

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'arch-sunbeams', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();
    const device = r.device;
    if (!device) throw new Error('expected WebGPU device');
    device.pushErrorScope('validation');

    // 1. Vacuum ring skips cleanly.
    const vacFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 2. Dormant setActive(false) skips cleanly.
    r.setRing(ring);
    pass.setActive(false);
    const mutedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(mutedFrame.rgba)).toBe(0);

    // 3. Full eclipse (!sunVisible && skyLight <= 0.03) emits zero draws.
    pass.setActive(true);
    pass.setLighting({
      skyLight: 0.01,
      sunVisible: false,
      sunDirLocal: [0.2, 0.08, 0.96],
      penumbraFactor: 0,
    });
    const eclipseFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('full-eclipse');
    expect(sumRgb(eclipseFrame.rgba)).toBe(0);

    // 4. Penumbra / terminator active rays draw glowing volumetric light shafts.
    pass.setLighting({
      skyLight: 0.52,
      sunVisible: true,
      sunDirLocal: [0.22, 0.08, 0.96],
      penumbraFactor: 1.0,
    });
    const activeFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(activeFrame.rgba)).toBeGreaterThan(80);

    // 5. Reduced motion freezes drift byte-for-byte across +60 s while retaining visible light shafts.
    pass.setReducedMotion(true);
    const reducedFrameA = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2);
    expect(sumRgb(reducedFrameA.rgba)).toBeGreaterThan(80);
    view.set({ timeS: 67.4 }, true);
    const reducedFrameB = await captureFrame(r);
    expect(diffBytes(reducedFrameA.rgba, reducedFrameB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    view.set({ timeS: 7.4 }, true);
    pass.setReducedMotion(false);

    // 5b. O'Neill Option A & Option B (bands: 1, 6, 3) skip cleanly with cylinder-shielded & 0 pixels.
    for (const bands of [1, 6, 3]) {
      r.setRing({ ...ring, ends: 'caps', bands });
      const cylFrame = await captureFrame(r);
      expect(pass.lastInstanceCount).toBe(0);
      expect(pass.lastSkipReason).toBe('cylinder-shielded');
      expect(sumRgb(cylFrame.rgba)).toBe(0);
    }
    const validationErr = await device.popErrorScope();
    expect(validationErr).toBeNull();
    r.setRing(ring);

    // 6. Reversed-Z near occluder (depth = 0.99) occludes every sunbeam cleanly.
    const occPass = createArchSunbeamsPass() as ArchSunbeamsPass;
    occPass.setShafts(sampleShafts);
    occPass.setLighting({
      skyLight: 0.52,
      sunVisible: true,
      sunDirLocal: [0.22, 0.08, 0.96],
      penumbraFactor: 1.0,
    });
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'arch-sunbeams', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 7. Coalescing into preceding depthless pass (Clouds order) succeeds cleanly.
    const depthlessHost = (): RenderPass => ({
      name: 'test-depthless-clouds-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'depthless-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        });
        rp.end();
      },
      destroy() {},
    });
    const coalPass = createArchSunbeamsPass() as ArchSunbeamsPass;
    coalPass.setShafts(sampleShafts);
    coalPass.setLighting({
      skyLight: 0.52,
      sunVisible: true,
      sunDirLocal: [0.22, 0.08, 0.96],
      penumbraFactor: 1.0,
    });
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'arch-sunbeams', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(60);

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    // 8. 1080p high warm encode budget check (isSoftwareWebGpuAdapter-guarded).
    const benchPass = createArchSunbeamsPass() as ArchSunbeamsPass;
    benchPass.setShafts(sampleShafts);
    benchPass.setLighting({
      skyLight: 0.52,
      sunVisible: true,
      sunDirLocal: [0.22, 0.08, 0.96],
      penumbraFactor: 1.0,
    });
    const rBench = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'arch-sunbeams', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(ring);
    await rBench.start();

    const m = await measureBudget(() => rBench.frame(), { rounds: 5, warmups: 1, pauseMs: 10 });
    console.log(
      `[arch-sunbeams 1080p] ms=${m.ms.toFixed(4)} normalised=${m.normalisedMs.toFixed(4)} factor=${m.runnerFactor.toFixed(2)} f16=${benchPass.usingF16} sw=${isSoftware}`,
    );
    expect(m.normalisedMs).toBeLessThan(isSoftware ? 250 : 50);
  });
});
