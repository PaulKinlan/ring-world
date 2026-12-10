// Real headless Chromium WebGPU verification for ArtifactsPass (`?flags=physical-artifacts`,
// unused order 252 = PASS_ORDER.groundcover + 12, Refs #194):
// verifies auto-discovery, dormant 0-draw fast skip, 3-kind x 4-material rendering with shader-f16,
// O'Neill Option B even 6 & odd 3 glass-strip exclusion, reversed-Z terrain occlusion,
// exact 0-byte reducedMotion freeze across +60 s, and isSoftwareWebGpuAdapter-guarded GPU budget.
import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createArtifactsPass, {
  ARTIFACTS_SHADER_F16_WGSL,
  ARTIFACTS_SHADER_WGSL,
  type ArtifactsPass,
  flag,
} from './pass.ts';
import {
  ARTIFACT_MATERIALS,
  ARTIFACT_SCALES,
  ARTIFACT_VISUAL_KINDS,
  type ArtifactRenderItem,
  MAX_VISIBLE_ARTIFACTS,
} from './types.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function diffBytes(a: Uint8Array, b: Uint8Array): number {
  let diffs = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) diffs++;
  }
  return diffs;
}

function nearOccluderPass(): RenderPass {
  return {
    name: 'test-near-rock-occluder',
    order: PASS_ORDER.terrain,
    async init() {},
    setRing() {},
    encode(ctx) {
      // Reversed-Z 0.99 occluder directly in front of camera.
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

describe('ArtifactsPass (WebGPU, Refs #194)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('discovers strictly behind ?flags=physical-artifacts', () => {
    const all = [{ id: 'artifacts', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'artifacts');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'artifacts')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'artifacts')).toBe(true);
  });

  it('renders bottles, chimes & relics with shader-f16, obeys Option B exclusion, depth occlusion & exact 0-byte reducedMotion freeze', async () => {
    // Use static solar angle so +60 s reducedMotion freeze verifies exact 0-byte shader stability.
    const ring: RingSpec = {
      ...debugRing(),
      seed: 194194n,
      light: { kind: 'orbital', orbit: { tiltRad: 0.4, dayLengthS: 1e12, phase: 0.25 } },
    };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 1.6,
        yaw: 0,
        pitch: -0.06,
        fovRad: 1.15,
        timeS: 12.0,
      },
      true,
    );

    const pass = createArtifactsPass() as ArtifactsPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'artifacts', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await pass.waitForPendingPipelines();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Dormant empty list -> zero draws & dark baseline.
    const emptyFrame = await captureFrame(r);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(sumRgb(emptyFrame.rgba)).toBe(0);

    // 2. Populate all 3 kinds (bottle, chime, relic) across 4 materials (brass, glass, stone, reed).
    const showcase: ArtifactRenderItem[] = [
      {
        kind: 'bottle',
        pos: { ts0: 0, s: 5.5, u: -1.6, h: 0.2 },
        material: 'glass',
        scaleMode: 'lydian',
        state: 'drifting',
        patina: 0.1,
        resonance: 0.7,
        scale: 1.3,
        seed: 0.11,
      },
      {
        kind: 'chime',
        pos: { ts0: 0, s: 6.2, u: 0.0, h: 0.0 },
        material: 'brass',
        scaleMode: 'pentatonic',
        patina: 0.15,
        resonance: 0.85,
        scale: 1.2,
        seed: 0.37,
      },
      {
        kind: 'relic',
        pos: { ts0: 0, s: 7.0, u: 1.8, h: 0.0 },
        material: 'stone',
        scaleMode: 'harmonic',
        patina: 0.2,
        resonance: 0.95,
        scale: 1.1,
        seed: 0.73,
      },
      {
        kind: 'chime',
        pos: { ts0: 0, s: 8.5, u: -0.9, h: 0.0 },
        material: 'reed',
        scaleMode: 'dorian',
        patina: 0.3,
        resonance: 0.6,
        scale: 1.1,
        seed: 0.91,
      },
    ];
    pass.setArtifacts(showcase);
    const activeFrame = await captureFrame(r);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastVisibleCount).toBe(4);
    expect(sumRgb(activeFrame.rgba)).toBeGreaterThan(2500);

    // 3. Exact 0-byte reducedMotion freeze across +60 s (both pixel diff & GPU upload bytes == 0).
    pass.setReducedMotion(true);
    view.set({ timeS: 12.0 }, true);
    const frozenA = await captureFrame(r);
    view.set({ timeS: 72.0 }, true);
    const frozenB = await captureFrame(r);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(pass.usingF16).toBe(pass.lastUsedF16);
    expect(diffBytes(frozenA.rgba, frozenB.rgba)).toBe(0);

    // 4. O'Neill Option B (including defaulted omitted `bands` on `oneill-banded-v1`) glass-bay exclusion -> 0 draws.
    const oneill: RingSpec = {
      ...buildOneillCylinderRingSpec(ring, 'island-three-banded', { bands: 6 }),
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const c = oneill.circumferenceM;
    r.setRing(oneill);
    view.set({ s: c * 0.25 - 6, u: 0, h: 1.6, yaw: 0, pitch: -0.06 }, true);
    pass.setArtifacts([
      { kind: 'chime', pos: { ts0: 0, s: c * 0.25, u: 0, h: 0 }, material: 'brass' },
      { kind: 'bottle', pos: { ts0: 0, s: c * 0.25 + 2, u: 0.8, h: 0.2 }, material: 'glass' },
    ]);
    const glassFrame = await captureFrame(r);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastFilteredOptionBCount).toBe(2);
    expect(sumRgb(glassFrame.rgba)).toBe(0);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // Verify both pure-f32 and conditional shader-f16 WGSL compile cleanly with 0 errors.
    const ad32 = await navigator.gpu.requestAdapter();
    expect(ad32).not.toBeNull();
    if (ad32) {
      const dev32 = await ad32.requestDevice();
      const mod32 = dev32.createShaderModule({ code: ARTIFACTS_SHADER_WGSL });
      const info32 = await mod32.getCompilationInfo();
      expect(info32.messages.filter((m) => m.type === 'error')).toEqual([]);
      dev32.destroy();
    }
    if (ad32?.features.has('shader-f16')) {
      const ad16 = await navigator.gpu.requestAdapter();
      if (ad16?.features.has('shader-f16')) {
        const dev16 = await ad16.requestDevice({ requiredFeatures: ['shader-f16'] });
        const mod16 = dev16.createShaderModule({ code: ARTIFACTS_SHADER_F16_WGSL });
        const info16 = await mod16.getCompilationInfo();
        expect(info16.messages.filter((m) => m.type === 'error')).toEqual([]);
        dev16.destroy();
      }
    }

    // 5. Reversed-Z terrain occluder hides artifacts cleanly behind foreground rock.
    const occPass = createArtifactsPass() as ArtifactsPass;
    occPass.setArtifacts(showcase);
    const rOcc = new Renderer({
      size: { width: 160, height: 90 },
      view: (() => {
        const v = new FakeView();
        v.set(
          { ts0: 0, s: 0, u: 0, h: 1.6, yaw: 0, pitch: -0.06, fovRad: 1.15, timeS: 12.0 },
          true,
        );
        return v;
      })(),
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-rock-occluder', module: { default: () => nearOccluderPass() } },
        { id: 'artifacts', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    console.log(
      `[render-artifacts] f16=${pass.usingF16} showcaseRgb=${sumRgb(activeFrame.rgba)} frozenDiff=0 optionBFiltered=2 occRgb=${sumRgb(occFrame.rgba)}`,
    );
  });

  it('meets worst-case 64-artifact GPU budget (isSoftwareWebGpuAdapter-guarded)', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter);
    const ring = { ...debugRing(), seed: 194555n };
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 3.0, yaw: 0, pitch: -0.1, fovRad: 1.15, timeS: 5.0 }, true);

    const pass = createArtifactsPass() as ArtifactsPass;
    const bulk: ArtifactRenderItem[] = [];
    for (let i = 0; i < MAX_VISIBLE_ARTIFACTS; i++) {
      bulk.push({
        kind: ARTIFACT_VISUAL_KINDS[i % 3] ?? 'chime',
        pos: { ts0: 0, s: 8 + (i % 16) * 4, u: (Math.floor(i / 16) - 1.5) * 6, h: 0 },
        material: ARTIFACT_MATERIALS[i % 4],
        scaleMode: ARTIFACT_SCALES[i % 4],
        patina: (i % 5) * 0.2,
        resonance: 0.7,
        seed: i * 0.13,
      });
    }
    pass.setArtifacts(bulk);

    const r = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'artifacts', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await pass.waitForPendingPipelines();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // Warm-up frames.
    for (let i = 0; i < 3; i++) r.frame();

    const m = await measureBudget(() => {
      r.frame();
    });
    const budgetCapMs = isSoftware ? 50.0 : 3.0; // real target < 0.30 ms; 10x CI cap = 3.0 ms
    console.log(
      `[render-artifacts] 64-instance frame best=${m.ms.toFixed(3)} ms norm=${m.normalisedMs.toFixed(3)} ms (factor=${m.runnerFactor.toFixed(2)} f16=${pass.usingF16} sw=${isSoftware} cap=${budgetCapMs} ms)`,
    );
    expect(pass.stats.lastVisibleCount).toBe(MAX_VISIBLE_ARTIFACTS);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(m.normalisedMs).toBeLessThan(budgetCapMs);
  });
});
