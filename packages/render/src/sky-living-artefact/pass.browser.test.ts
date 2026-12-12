import type { Condition, RenderPass, RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createSignals, {
  createSkyLivingArtefactPass,
  flag,
  SKY_LIVING_ARTEFACT_SHADER_F16_WGSL,
  SKY_LIVING_ARTEFACT_SHADER_WGSL,
  type SkyLivingArtefactPass,
} from './pass.ts';
import { createSignalPools, evaluateSignalsInto } from './schedule.ts';

function makeRing(condition: Condition, lightKind: 'squares' | 'artificial' = 'squares'): RingSpec {
  const base = debugRing();
  if (lightKind === 'artificial') {
    return {
      ...base,
      seed: 8018377477595250805n,
      condition,
      light: {
        kind: 'artificial',
        artificial: {
          kind: 'track-sun',
          dayLengthS: 3_600,
          phase: 0,
          condition: condition === 'wrecked' ? 0.2 : condition === 'failing' ? 0.5 : 1,
        },
      },
    };
  }
  return {
    ...base,
    seed: 5659365706050884342n,
    condition,
    light: {
      kind: 'squares',
      plates: {
        count: 20,
        plateRadiusM: base.radiusM * 0.24,
        angularLength: Math.PI / 20,
        periodS: 86_400,
        phase: 0,
      },
    },
  };
}

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function opaqueDepthOccluderPass(): RenderPass {
  return {
    name: 'test-depth-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.5,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('SkyLivingArtefactPass (WebGPU, #180)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('is auto-discovered strictly behind ?flags=sky-living-artefact-signals', () => {
    const all = [{ id: 'sky-living-artefact', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'sky-living-artefact');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'sky-living-artefact')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'sky-living-artefact')).toBe(
      true,
    );
  });

  it('skips pristine rings, renders failing/wrecked macro-signals on open sky, and honors early-Z occlusion', async () => {
    const wreckedSq = makeRing('wrecked', 'squares');
    const pools = createSignalPools();
    let targetYaw = 0;
    let targetPitch = 0.6;
    const sampleTimeS = 3.5;
    evaluateSignalsInto(wreckedSq, 0, 0, 0, 20, sampleTimeS, pools, false);
    const beacon = pools.beacons[0] ?? pools.vents[0] ?? pools.thrusters[0];
    expect(beacon).toBeDefined();
    if (beacon) {
      targetYaw = Math.atan2(beacon.dirY, beacon.dirX);
      targetPitch = Math.asin(Math.min(0.95, Math.max(-0.95, beacon.dirZ)));
    }

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 20,
        yaw: targetYaw,
        pitch: targetPitch,
        fovRad: 1.15,
        timeS: sampleTimeS,
      },
      true,
    );

    const pass = createSignals() as SkyLivingArtefactPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-living-artefact', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(makeRing('pristine', 'squares'));
    await r.start();

    // 1. Pristine ring emits 0 draw calls and 0 added pixel energy.
    const pristineFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(sumRgb(pristineFrame.rgba)).toBe(0);

    // 2. Failing and wrecked squares rings draw bounded additive signals cleanly.
    r.setRing(makeRing('failing', 'squares'));
    const failingFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(failingFrame.rgba)).toBeGreaterThan(20);

    r.setRing(wreckedSq);
    const wreckedFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(wreckedFrame.rgba)).toBeGreaterThan(30);

    // 3. Artificial-light wrecked ring aims directly at an active fault discharge arc cleanly.
    const wreckedArt = makeRing('wrecked', 'artificial');
    evaluateSignalsInto(wreckedArt, 0, 0, 0, 20, sampleTimeS, pools, false);
    const fault = pools.faults[0];
    expect(fault).toBeDefined();
    if (fault) {
      view.set(
        {
          ts0: 0,
          s: 0,
          u: 0,
          h: 20,
          yaw: Math.atan2(fault.dirY, fault.dirX),
          pitch: Math.asin(Math.min(0.95, Math.max(-0.95, fault.dirZ))),
          fovRad: 1.15,
          timeS: sampleTimeS,
        },
        true,
      );
    }
    r.setRing(wreckedArt);
    const artFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(artFrame.rgba)).toBeGreaterThan(20);

    // 4. Opaque geometry writing depth = 0.5 occludes all signals via early-Z equal-0.0 test.
    const occPass = createSignals() as SkyLivingArtefactPass;
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depth-occluder', module: { default: () => opaqueDepthOccluderPass() } },
        { id: 'sky-living-artefact', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(wreckedArt);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);
  });

  it('compiles F16/F32 WGSL with 0 GPU validation errors, drains waitForPendingPipelines, and freezes reducedMotion bit-exact across +60 s', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    expect(adapter).not.toBeNull();
    if (!adapter) return;
    const sw = isSoftwareWebGpuAdapter(adapter);
    const supportsF16 = adapter.features.has('shader-f16');

    const device = await adapter.requestDevice(
      supportsF16 ? { requiredFeatures: ['shader-f16'] } : undefined,
    );
    try {
      device.pushErrorScope('validation');
      device.createShaderModule({
        label: 'sky-living-artefact-f32-check',
        code: SKY_LIVING_ARTEFACT_SHADER_WGSL,
      });
      if (supportsF16) {
        device.createShaderModule({
          label: 'sky-living-artefact-f16-check',
          code: SKY_LIVING_ARTEFACT_SHADER_F16_WGSL,
        });
      }
      const err = await device.popErrorScope();
      expect(err).toBeNull();
    } finally {
      device.destroy();
    }

    const wreckedSq = makeRing('wrecked', 'squares');
    const pools = createSignalPools();
    evaluateSignalsInto(wreckedSq, 0, 0, 0, 20, 0, pools, false);
    const target = pools.beacons[0] ?? pools.vents[0] ?? pools.thrusters[0];
    expect(target).toBeDefined();
    const yaw = target ? Math.atan2(target.dirY, target.dirX) : 0;
    const pitch = target ? Math.asin(Math.min(0.95, Math.max(-0.95, target.dirZ))) : 0.45;

    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 20, yaw, pitch, fovRad: 1.15, timeS: 3.5 }, true);

    const pass = createSkyLivingArtefactPass({ reducedMotion: true });
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-living-artefact', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(wreckedSq);
    await r.start();
    expect(pass.usingF16).toBe(supportsF16);

    const f0 = await captureFrame(r);
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(f0.rgba)).toBeGreaterThan(20);

    // Advance +60 s with reducedMotion enabled -> bit-exact 0-byte frame diff.
    view.set({ ts0: 0, s: 0, u: 0, h: 20, yaw, pitch, fovRad: 1.15, timeS: 63.5 }, true);
    const f60 = await captureFrame(r);
    let frozenDiffBytes = 0;
    for (let i = 0; i < f0.rgba.length; i++) {
      if (f0.rgba[i] !== f60.rgba[i]) frozenDiffBytes++;
    }
    expect(frozenDiffBytes).toBe(0);

    console.info(
      `sky-living-artefact real-gpu: f16=${pass.usingF16} sw=${sw} draws=${pass.lastDrawCalls} frozenDiffBytes=${frozenDiffBytes}`,
    );
  });
});
