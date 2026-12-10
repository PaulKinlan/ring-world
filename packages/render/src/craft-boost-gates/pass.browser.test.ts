import { fromAbsS, PASS_ORDER } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import * as localPassModule from './pass.ts';
import createCraftBoostGatesPass, {
  CRAFT_BOOST_GATES_PASS_ORDER,
  CRAFT_BOOST_GATES_SHADER_F16_WGSL,
  CRAFT_BOOST_GATES_SHADER_WGSL,
  type CraftBoostGatesPass,
  flag,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

describe('CraftBoostGatesPass (WebGPU, ?flags=craft-boost-gates)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('registers behind ?flags=craft-boost-gates and renders visible emissive boost rings', async () => {
    const all = [{ id: 'craft-boost-gates', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'craft-boost-gates');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(CRAFT_BOOST_GATES_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(CRAFT_BOOST_GATES_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft-boost-gates')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'craft-boost-gates')).toBe(
      true,
    );

    const ring = { ...debugRing(), seed: 777n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: 0,
        fovRad: 1.15,
        timeS: 12.0,
      },
      true,
    );

    const pass = createCraftBoostGatesPass() as CraftBoostGatesPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'craft-boost-gates', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    pass.setBoostGates([]);
    r.frame(100);
    expect(pass.lastInstanceCount).toBe(0);

    pass.setBoostGates([
      { pos: { ts0: 0, s: 120, u: 0, h: 42 }, radiusM: 22, fwdS: 1, fwdU: 0, state: 'next' },
      { pos: { ts0: 0, s: 280, u: 25, h: 52 }, radiusM: 20, fwdS: 1, fwdU: 0.1, state: 'upcoming' },
    ]);
    r.frame(116);
    expect(pass.lastInstanceCount).toBe(2);

    const shot = await captureFrame(r);
    expect(shot.width).toBe(160);
    expect(shot.height).toBe(90);
    expect(sumRgb(shot.rgba)).toBeGreaterThan(0);

    // Steady-state reducedMotion uploads 0 bytes on repeated frames while continuing to draw.
    pass.setReducedMotion(true);
    r.frame(200);
    expect(pass.lastInstanceCount).toBe(2);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    r.frame(5000);
    expect(pass.lastInstanceCount).toBe(2);
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('compiles prebuilt f32 & f16 WGSL cleanly on Metal 3 and excludes defaulted Option B glass-bay gates', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const hasF16 = adapter.features.has('shader-f16');
    const device = await adapter.requestDevice({
      requiredFeatures: hasF16 ? ['shader-f16'] : [],
    });
    try {
      const f32Info = await device
        .createShaderModule({ code: CRAFT_BOOST_GATES_SHADER_WGSL })
        .getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toHaveLength(0);
      if (hasF16) {
        const f16Info = await device
          .createShaderModule({ code: CRAFT_BOOST_GATES_SHADER_F16_WGSL })
          .getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toHaveLength(0);
      }
    } finally {
      device.destroy();
    }

    const base = debugRing();
    const defaultedOptionB = {
      ...base,
      ends: 'caps' as const,
      generator: 'oneill-banded-v1',
      bands: undefined,
      circumferenceM: 2 * Math.PI * 4_000,
      radiusM: 4_000,
      widthM: 32_000,
    };
    const C = defaultedOptionB.circumferenceM;
    const windowPos = fromAbsS((0.75 / 3) * C, C, 0, 42);
    const view = new FakeView();
    view.set(
      {
        ts0: windowPos.ts0,
        s: Math.max(0, windowPos.s - 120),
        u: 0,
        h: 40,
        yaw: 0,
        pitch: 0,
        fovRad: 1.15,
        timeS: 12,
      },
      true,
    );

    const pass = createCraftBoostGatesPass() as CraftBoostGatesPass;
    const r = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'craft-boost-gates', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(defaultedOptionB);
    await r.start();

    pass.setBoostGates([{ pos: windowPos, radiusM: 22, fwdS: 1, fwdU: 0, state: 'next' }]);
    r.frame(100);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('none-in-range');
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.lastUsedF16).toBe(hasF16);
  });
});
