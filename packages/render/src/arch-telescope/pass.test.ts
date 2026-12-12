// Node tests for the arch telescope eyepiece (#4931) with a stand-in device: closed costs
// nothing, the patch is lit as night when the far place is in shadow, and the geometry.
import { PASS_ORDER } from '@arcward/core';
import { lightAt } from '@arcward/light';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  clampTelescopeZoom,
  packTelescopeAux,
  telescopeAim,
  telescopeBasis,
  telescopeFootprint,
  telescopeHaze,
  telescopePatchUv,
} from './geometry.ts';
import * as passModule from './pass.ts';
import createArchTelescopePass, {
  ARCH_TELESCOPE_SHADER_WGSL,
  type ArchTelescopePass,
  flag,
} from './pass.ts';
import { makeTestPatch } from './test-patch.ts';
import {
  ARCH_TELESCOPE_MAX_ZOOM,
  ARCH_TELESCOPE_MIN_ZOOM,
  ARCH_TELESCOPE_PASS_ORDER,
  ARCH_TELESCOPE_PATCH_SIZE,
} from './types.ts';

const N = ARCH_TELESCOPE_PATCH_SIZE;
const PITCH = 0.35;

function mockDevice() {
  const bufferWrites: Float32Array[] = [];
  const textureWrites: string[] = [];
  const textureSizes: number[] = [];
  const device = {
    features: new Set<string>(),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createShaderModule: vi.fn(() => ({})),
    createRenderPipelineAsync: vi.fn(async () => ({})),
    createSampler: vi.fn(() => ({})),
    createBuffer: vi.fn((d: { label?: string }) => ({ label: d.label, destroy() {} })),
    createTexture: vi.fn((d: { label?: string }) => ({
      label: d.label,
      createView: () => ({}),
      destroy() {},
    })),
    createBindGroup: vi.fn(() => ({})),
    queue: {
      writeBuffer: vi.fn((_b: unknown, _o: number, data: Float32Array) => {
        bufferWrites.push(data.slice());
      }),
      writeTexture: vi.fn(
        (
          dst: { texture: { label: string } },
          _d: unknown,
          _l: unknown,
          size: { width: number },
        ) => {
          textureWrites.push(dst.texture.label);
          textureSizes.push(size.width);
        },
      ),
    },
  };
  return { device: device as unknown as GPUDevice, bufferWrites, textureWrites, textureSizes };
}

function frame(timeS = 0, withScene = true) {
  const rp = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    draw: vi.fn(),
    end: vi.fn(),
  };
  const encoder = { beginRenderPass: vi.fn(() => rp), copyTextureToTexture: vi.fn() };
  const ctx = {
    encoder,
    colorView: {},
    depthView: {},
    frameUniforms: {},
    view: { ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: PITCH, fovRad: 1.15 },
    origin: { absS: 0, u: 0, h: 0 },
    ring: debugRing(),
    timeS,
    quality: 'high',
    width: 1280,
    height: 720,
    targets: withScene
      ? { internalWidth: 1280, internalHeight: 720, sceneColorTexture: {} }
      : undefined,
  } as unknown as HifiFrameContext;
  return { ctx, rp, encoder };
}

const forward = (): [number, number, number] => [...telescopeBasis(0, PITCH).forward];

/** The place the test view looks at, and a patch centred on it. */
function farPlace(size?: number) {
  const ring = debugRing();
  const aim = telescopeAim(ring, { ts0: 0, s: 0, u: 0, h: 2 }, forward());
  if (!aim) throw new Error('the test aim must meet the ring');
  const patch = makeTestPatch({
    centreAbsS: aim.absS,
    centreU: aim.u,
    stepM: 64,
    circumferenceM: ring.circumferenceM,
    ...(size === undefined ? {} : { size }),
  });
  return { ring, aim, patch };
}

describe('ArchTelescopePass (?flags=arch-telescope)', () => {
  it('is registered behind the flag, over the finished scene and before the resolve', () => {
    const all = [{ id: 'arch-telescope', module: passModule }] satisfies PassEntry[];
    expect(flag).toBe('arch-telescope');
    expect(ARCH_TELESCOPE_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(ARCH_TELESCOPE_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).length).toBe(0);
    expect(enabledPasses(all, new Set([flag])).length).toBe(1);
    expect(ARCH_TELESCOPE_SHADER_WGSL).toContain('struct FrameUniforms');
  });

  it('closed costs zero draws, zero uploads, no copy and no render pass', async () => {
    const { device, bufferWrites, textureWrites } = mockDevice();
    const pass = createArchTelescopePass() as ArchTelescopePass;
    await pass.init(device, debugRing());
    const f = frame();
    pass.encode(f.ctx);
    // Opened and closed again: still nothing.
    pass.setView({ dir: forward(), zoom: 40, patch: farPlace().patch });
    pass.setView(null);
    pass.encode(f.ctx);
    expect(pass.open).toBe(false);
    expect(pass.lastDraws).toBe(0);
    expect(f.rp.draw).not.toHaveBeenCalled();
    expect(f.encoder.beginRenderPass).not.toHaveBeenCalled();
    expect(f.encoder.copyTextureToTexture).not.toHaveBeenCalled();
    expect(bufferWrites).toEqual([]);
    expect(textureWrites).toEqual([]);
  });

  it('open is one draw inside the eyepiece square, with one small copy of the scene', async () => {
    const { device, textureWrites } = mockDevice();
    const pass = createArchTelescopePass() as ArchTelescopePass;
    await pass.init(device, debugRing());
    const { patch } = farPlace();
    pass.setView({ dir: forward(), zoom: 40, patch });
    const f = frame();
    pass.encode(f.ctx);
    expect(pass.lastDraws).toBe(1);
    expect(pass.lastPatchDrawn).toBe(true);
    expect(f.rp.draw).toHaveBeenCalledTimes(1);
    expect(f.rp.draw).toHaveBeenCalledWith(3);
    const scissor = f.rp.setScissorRect.mock.calls.at(-1) as number[];
    expect(scissor[2]).toBeLessThan(720 * 0.7);
    expect(scissor[3]).toBeLessThan(720 * 0.7);
    const copy = f.encoder.copyTextureToTexture.mock.calls[0] as unknown[];
    expect((copy[2] as { width: number }).width).toBeLessThanOrEqual(256);
    // The patch goes up once; the same patch next frame is not sent again.
    expect(textureWrites).toEqual(['arch-telescope-albedo', 'arch-telescope-aux']);
    pass.setView({ dir: forward(), zoom: 41, patch });
    pass.encode(frame().ctx);
    expect(textureWrites.length).toBe(2);
    // A new patch is.
    pass.setView({ dir: forward(), zoom: 41, patch: farPlace().patch });
    pass.encode(frame().ctx);
    expect(textureWrites.length).toBe(4);
  });

  it('draws the magnified scene alone while the patch is being made, or without a scene copy', async () => {
    const { device, bufferWrites } = mockDevice();
    const pass = createArchTelescopePass() as ArchTelescopePass;
    await pass.init(device, debugRing());
    pass.setView({ dir: forward(), zoom: 8, patch: null });
    const f = frame(0, false);
    pass.encode(f.ctx);
    expect(pass.lastDraws).toBe(1);
    expect(pass.lastPatchDrawn).toBe(false);
    expect(f.encoder.copyTextureToTexture).not.toHaveBeenCalled();
    const u = bufferWrites.at(-1) as Float32Array;
    expect(u[7]).toBe(0); // no scene copy
    expect(u[14]).toBe(0); // no patch
  });

  it('the patch is lit as night when the far place is in shadow, and as day when it is not', async () => {
    const { ring, aim, patch } = farPlace();
    // Find a night and a day at the far place from the shared light model.
    let nightS = -1;
    let dayS = -1;
    for (let t = 0; t < 86_400 && (nightS < 0 || dayS < 0); t += 600) {
      const l = lightAt(ring, aim.absS, aim.u, t);
      if (nightS < 0 && l.sunVisible < 0.001) nightS = t;
      if (dayS < 0 && l.sunVisible > 0.999) dayS = t;
    }
    expect(nightS).toBeGreaterThanOrEqual(0);
    expect(dayS).toBeGreaterThanOrEqual(0);

    const { device, bufferWrites } = mockDevice();
    const pass = createArchTelescopePass() as ArchTelescopePass;
    await pass.init(device, ring);
    pass.setView({ dir: forward(), zoom: 60, patch });

    pass.encode(frame(nightS).ctx);
    const night = bufferWrites.at(-1) as Float32Array;
    expect(pass.lastPatchDrawn).toBe(true);
    expect(pass.lastFarSunVisible).toBeLessThan(0.001);
    expect(night[19]).toBeLessThan(0.001); // star visible at the far place
    expect(night[20]).toBeLessThan(0.2); // sky light there

    pass.encode(frame(dayS).ctx);
    const day = bufferWrites.at(-1) as Float32Array;
    expect(pass.lastFarSunVisible).toBeGreaterThan(0.999);
    expect(day[19]).toBeGreaterThan(0.999);
    expect(day[20]).toBeGreaterThan(night[20] as number);
    // The shader multiplies the star's light by that number, and adds only the night fill.
    expect(ARCH_TELESCOPE_SHADER_WGSL).toContain('let diffuse = sunVisible *');
  });

  it('aimed off the side of the ring or at the ground at your feet, no patch is drawn', async () => {
    const { device } = mockDevice();
    const pass = createArchTelescopePass() as ArchTelescopePass;
    await pass.init(device, debugRing());
    const { patch } = farPlace();
    pass.setView({ dir: [0.05, 1, 0.05], zoom: 20, patch });
    pass.encode(frame().ctx);
    expect(pass.lastDraws).toBe(1);
    expect(pass.lastPatchDrawn).toBe(false);
    pass.setView({ dir: [0.6, 0, -0.8], zoom: 20, patch });
    pass.encode(frame().ctx);
    expect(pass.lastPatchDrawn).toBe(false);
  });

  it('a new ring drops the old ring patch', async () => {
    const { device } = mockDevice();
    const pass = createArchTelescopePass() as ArchTelescopePass;
    await pass.init(device, debugRing());
    pass.setView({ dir: forward(), zoom: 20, patch: farPlace().patch });
    pass.setRing(debugRing());
    pass.encode(frame().ctx);
    expect(pass.lastDraws).toBe(1);
    expect(pass.lastPatchDrawn).toBe(false);
  });
});

describe('arch telescope geometry', () => {
  const ring = debugRing();
  const R = ring.radiusM;
  const eye = { ts0: 0, s: 0, u: 0, h: 2 };

  it('clamps zoom to 4 and up, deep enough for the far side of the biggest ring', () => {
    expect(clampTelescopeZoom(1)).toBe(ARCH_TELESCOPE_MIN_ZOOM);
    expect(clampTelescopeZoom(1e9)).toBe(ARCH_TELESCOPE_MAX_ZOOM);
    expect(clampTelescopeZoom(Number.NaN)).toBe(ARCH_TELESCOPE_MIN_ZOOM);
    expect(clampTelescopeZoom(37.5)).toBe(37.5);
    expect(clampTelescopeZoom(150_000)).toBe(150_000);
  });

  it('takes a 256 patch whole, and puts a 128 patch in the corner of its texture', async () => {
    const { device, textureSizes, bufferWrites } = mockDevice();
    const pass = createArchTelescopePass() as ArchTelescopePass;
    await pass.init(device, debugRing());
    pass.setView({ dir: forward(), zoom: 40, patch: farPlace(256).patch });
    pass.encode(frame().ctx);
    expect(pass.lastPatchDrawn).toBe(true);
    expect(textureSizes).toEqual([256, 256]);
    expect(bufferWrites.at(-1)?.[23]).toBe(1);
    // The aim is the patch's middle either way.
    expect(bufferWrites.at(-1)?.[12]).toBeCloseTo(0.5 + 0.5 / 256, 3);
    pass.setView({ dir: forward(), zoom: 40, patch: farPlace().patch });
    pass.encode(frame().ctx);
    expect(textureSizes.slice(2)).toEqual([128, 128]);
    expect(bufferWrites.at(-1)?.[23]).toBe(0.5);
    expect(bufferWrites.at(-1)?.[12]).toBeCloseTo(0.5 + 0.5 / 128, 3);
  });

  it('refuses a patch whose arrays are smaller than its size says', async () => {
    const { device, textureSizes } = mockDevice();
    const pass = createArchTelescopePass() as ArchTelescopePass;
    await pass.init(device, debugRing());
    const { patch } = farPlace();
    pass.setView({ dir: forward(), zoom: 40, patch: { ...patch, size: 256 } });
    pass.encode(frame().ctx);
    expect(pass.lastPatchDrawn).toBe(false);
    expect(textureSizes).toEqual([]);
  });

  it('straight up is the far side of the ring; an elevation e along the ring is 2e round it', () => {
    const up = telescopeAim(ring, eye, [0, 0, 1]);
    expect(up?.rangeM).toBeCloseTo(2 * R - 2, 3);
    expect(up?.absS).toBeCloseTo(ring.circumferenceM / 2, 0);
    expect(up?.cosIncidence).toBeCloseTo(1, 6);
    for (const e of [0.1, 0.35, 1.2]) {
      const aim = telescopeAim(ring, eye, [Math.cos(e), 0, Math.sin(e)]);
      expect((aim?.absS as number) / R).toBeCloseTo(2 * e, 4);
      expect(aim?.cosIncidence).toBeCloseTo(Math.sin(e), 4);
      // And the same against the spin, wrapped.
      const back = telescopeAim(ring, eye, [-Math.cos(e), 0, Math.sin(e)]);
      expect((ring.circumferenceM - (back?.absS as number)) / R).toBeCloseTo(2 * e, 4);
    }
  });

  it('gives no place off the side of the ring or along the axis', () => {
    expect(telescopeAim(ring, eye, [0, 1, 0])).toBeNull();
    expect(telescopeAim(ring, eye, [0.3, 0.9, 0.3])).toBeNull();
    expect(telescopeAim(ring, eye, [0, 0, 0])).toBeNull();
    const nearEdge = telescopeAim(ring, { ...eye, u: ring.widthM / 2 - 10 }, [0, 0.001, 1]);
    expect(nearEdge).toBeNull();
  });

  it('measures how the ground moves under the aim', () => {
    const e = 0.35;
    const b = telescopeBasis(0, e);
    const foot = telescopeFootprint(ring, eye, b.forward, b.right, b.up, 1e-3);
    const range = telescopeAim(ring, eye, b.forward)?.rangeM as number;
    // Up moves the place round the ring by 2R a radian; right moves it across by the range.
    expect((foot?.sUp as number) / (2 * R)).toBeCloseTo(1, 2);
    expect((foot?.uRight as number) / range).toBeCloseTo(1, 2);
    expect(Math.abs(foot?.sRight as number)).toBeLessThan(range * 0.01);
    expect(Math.abs(foot?.uUp as number)).toBeLessThan(range * 0.01);
    expect(telescopeFootprint(ring, eye, [0, 1, 0], b.right, b.up, 1e-3)).toBeNull();
  });

  it('puts a place in the patch, across the wrap too', () => {
    const patch = makeTestPatch({
      centreAbsS: 10,
      centreU: 0,
      stepM: 64,
      circumferenceM: ring.circumferenceM,
    });
    const uv = { x: 0, y: 0 };
    telescopePatchUv(patch, 10, 0, uv);
    expect(uv.x).toBeCloseTo(0.5 + 0.5 / N, 6);
    expect(uv.y).toBeCloseTo(0.5 + 0.5 / N, 6);
    telescopePatchUv(patch, ring.circumferenceM - 54, 64 * 32, uv);
    expect(uv.x).toBeCloseTo(0.5 + 0.5 / N - 1 / N, 6);
    expect(uv.y).toBeCloseTo(0.75 + 0.5 / N, 6);
  });

  it('packs slopes round 128, cloud, and what is off the ring', () => {
    const patch = makeTestPatch({
      centreAbsS: 5000,
      centreU: 0,
      stepM: 10,
      circumferenceM: ring.circumferenceM,
      cloud: 0.5,
      halfWidthM: 300,
    });
    // A plane rising one in two along s.
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) patch.heights[j * N + i] = i * 5;
    const aux = packTelescopeAux(patch, new Uint8Array(N * N * 4));
    const mid = (64 * N + 64) * 4;
    expect(aux[mid]).toBe(128 + Math.round((0.5 * 127) / 2));
    expect(aux[mid + 1]).toBe(128);
    expect(aux[mid + 2]).toBe(128);
    expect(aux[mid + 3]).toBe(255);
    expect(aux[3]).toBe(0); // row 0 is 640 m from the middle: past the edge
  });

  it('hazes more along a grazing line of sight and in thicker air', () => {
    const clear = telescopeHaze(ring, 0.9, 0.9);
    const grazing = telescopeHaze(ring, 0.05, 0.05);
    expect(grazing).toBeGreaterThan(clear);
    expect(grazing).toBeLessThanOrEqual(0.85);
    const thick = { atmosphere: { ...ring.atmosphere, density: 3 } };
    expect(telescopeHaze(thick, 0.9, 0.9)).toBeGreaterThan(clear);
  });
});
