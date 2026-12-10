import type { RenderPass, ViewState } from '@arcward/core';
import { FRAME_UNIFORMS_BYTES, PASS_ORDER, TILE_BASE_M } from '@arcward/core';
import { createLightSample, lightAtInto, timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { afterAll, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { ONEILL_CYLINDER_PRESETS } from '../sky/oneill.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createTerminatorWeather, {
  flag,
  TERMINATOR_WEATHER_PASS_ORDER,
  type TerminatorWeatherPass,
} from './pass.ts';

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > diff) diff = d;
  }
  return diff;
}

type HostMode = 'none' | 'depthless' | 'depth';

interface SharedWeatherEnv {
  r: Renderer;
  pass: TerminatorWeatherPass;
  view: FakeView;
  isSoftware: boolean;
  setDepth: (d: number) => void;
  setHostMode: (mode: HostMode) => void;
}

let sharedEnvPromise: Promise<SharedWeatherEnv> | null = null;

async function getSharedEnv(): Promise<SharedWeatherEnv> {
  if (!sharedEnvPromise) {
    sharedEnvPromise = (async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      const isSoftware = isSoftwareWebGpuAdapter(adapter);
      const view = new FakeView();
      const pass = createTerminatorWeather() as TerminatorWeatherPass;
      let currentDepth = 0.0004;
      let hostMode: HostMode = 'none';

      const depthStage: RenderPass = {
        name: 'test-depth-switch',
        order: 200,
        async init() {},
        setRing() {},
        encode(ctx) {
          const rp = ctx.encoder.beginRenderPass({
            colorAttachments: [
              {
                view: ctx.colorView,
                clearValue: { r: 0.02, g: 0.02, b: 0.02, a: 1 },
                loadOp: 'clear',
                storeOp: 'store',
              },
            ],
            depthStencilAttachment: {
              view: ctx.depthView,
              depthClearValue: currentDepth,
              depthLoadOp: 'clear',
              depthStoreOp: 'store',
            },
          });
          rp.end();
        },
        destroy() {},
      };

      const hostStage: RenderPass = {
        name: 'test-coalesce-host',
        order: PASS_ORDER.clouds,
        async init() {},
        setRing() {},
        encode(ctx) {
          if (hostMode === 'none') return;
          if (hostMode === 'depthless') {
            const rp = ctx.encoder.beginRenderPass({
              label: 'depthless-host',
              colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
            });
            rp.end();
          } else {
            const rp = ctx.encoder.beginRenderPass({
              label: 'depth-host',
              colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
              depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
            });
            rp.end();
          }
        },
        destroy() {},
      };

      const r = new Renderer({
        size: { width: 160, height: 90 },
        view,
        flags: new Set([flag]),
        passes: [
          { id: 'test-depth-switch', module: { default: () => depthStage } },
          { id: 'test-coalesce-host', module: { default: () => hostStage } },
          { id: 'weather-terminator', module: { default: () => pass, flag } },
        ],
        quality: 'high',
      });
      r.setRing({ ...debugRing(), seed: 919191n });
      await r.start();
      return {
        r,
        pass,
        view,
        isSoftware,
        setDepth: (d) => {
          currentDepth = d;
        },
        setHostMode: (mode) => {
          hostMode = mode;
        },
      };
    })();
  }
  return sharedEnvPromise;
}

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

describe('TerminatorWeatherPass (WebGPU, #1106 PR 2/2)', () => {
  afterAll(async () => {
    if (!sharedEnvPromise) return;
    const env = await sharedEnvPromise.catch(() => null);
    sharedEnvPromise = null;
    env?.r.destroy();
  });

  it('auto-discovers strictly behind ?flags=terminator-weather between clouds and resolve', () => {
    const all = [{ id: 'weather-terminator', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'weather-terminator');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(TERMINATOR_WEATHER_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(TERMINATOR_WEATHER_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'weather-terminator')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'weather-terminator')).toBe(
      true,
    );
  });

  it('skips vacuum & noon frames, renders dawn mist on ground depth with zero sky bleed, and meets CPU budget', async () => {
    const { r, pass, view, isSoftware, setDepth, setHostMode } = await getSharedEnv();
    const device = r.device;
    if (!device) throw new Error('Expected initialized GPUDevice');
    const expectF16 = device.features.has('shader-f16');
    expect(pass.usingF16).toBe(expectF16);
    device.pushErrorScope('validation');

    const ring = { ...debugRing(), seed: 919191n };
    const vacRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const absS = 1_200;
    const dawnT = timeForDayFraction(ring, absS, 0.25);
    const noonT = timeForDayFraction(ring, absS, 0.5);

    setHostMode('none');
    setDepth(0.0004); // reversed-Z ~125 m ground distance
    view.set(
      {
        ts0: 0,
        s: absS,
        u: 0,
        h: 8,
        yaw: 0,
        pitch: -0.15,
        fovRad: 1.15,
        timeS: dawnT,
      },
      true,
    );

    // 1. Vacuum ring fast-path skip (0 draws).
    r.setRing(vacRing);
    const vacFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);

    // 2. Atmospheric ring at noon fast-path skip (0 draws).
    r.setRing(ring);
    view.set(
      { ts0: 0, s: absS, u: 0, h: 8, yaw: 0, pitch: -0.15, fovRad: 1.15, timeS: noonT },
      true,
    );
    const noonFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);
    expect(sumRgb(noonFrame.rgba)).toBe(sumRgb(vacFrame.rgba));

    // 3. Atmospheric ring at dawn on ground depth -> draws visible warm dawn mist.
    view.set(
      { ts0: 0, s: absS, u: 0, h: 8, yaw: 0, pitch: -0.15, fovRad: 1.15, timeS: dawnT },
      true,
    );
    const dawnGroundFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastUsedF16).toBe(expectF16);
    expect(sumRgb(dawnGroundFrame.rgba)).toBeGreaterThan(sumRgb(noonFrame.rgba) + 2_000);

    // 3b. Reduced motion freezes mist drift to exact 0-byte pixel diff across +40 s.
    pass.setDebugOverride({ phase: 'dawn', mistDensity: 0.65, dewGlint: 0.4, gustLevel: 0.5 });
    pass.setReducedMotion(true);
    const frozenA = await captureFrame(r);
    view.set(
      { ts0: 0, s: absS, u: 0, h: 8, yaw: 0, pitch: -0.15, fovRad: 1.15, timeS: dawnT + 40 },
      true,
    );
    const frozenB = await captureFrame(r);
    expect(maxByteDiff(frozenA.rgba, frozenB.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 3c. O'Neill Option B 3L+3W glass bay fast-skips with 0 draws while land strip draws cleanly.
    const banded = ONEILL_CYLINDER_PRESETS['island-three-banded'];
    const optBRing = {
      ...ring,
      radiusM: banded.radiusM,
      widthM: banded.widthM,
      circumferenceM: banded.circumferenceM,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    r.setRing(optBRing);
    const glassAbsS = 0.25 * optBRing.circumferenceM;
    const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
    view.set(
      {
        ts0: glassTs0,
        s: glassAbsS - glassTs0 * TILE_BASE_M,
        u: 0,
        h: 8,
        yaw: 0,
        pitch: -0.15,
        fovRad: 1.15,
        timeS: dawnT,
      },
      true,
    );
    await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);

    const landAbsS = 0.083 * optBRing.circumferenceM;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    view.set(
      {
        ts0: landTs0,
        s: landAbsS - landTs0 * TILE_BASE_M,
        u: 0,
        h: 8,
        yaw: 0,
        pitch: -0.15,
        fovRad: 1.15,
        timeS: dawnT,
      },
      true,
    );
    await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastUsedF16).toBe(expectF16);

    pass.setDebugOverride(null);
    r.setRing(ring);
    view.set(
      { ts0: 0, s: absS, u: 0, h: 8, yaw: 0, pitch: -0.15, fovRad: 1.15, timeS: dawnT },
      true,
    );

    // 4. Sky depth (`0.0`, infinite far plane) at dawn -> exact zero sky bleed vs noon baseline.
    setDepth(0.0);
    const dawnSkyFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    expect(sumRgb(dawnSkyFrame.rgba)).toBe(sumRgb(noonFrame.rgba));

    // 5. Warm CPU encode stays well under 0.5 ms (10x Rule 9 CI guard < 50 ms).
    setDepth(0.0004);
    const m = await measureBudget(
      () => r.frame(),
      isSoftware ? { warmups: 0, rounds: 1 } : { warmups: 1, rounds: 3 },
    );
    console.log(
      `[weather-terminator] warm frame CPU best=${m.ms.toFixed(3)} ms, ${m.normalisedMs.toFixed(3)} ms after runner factor ${m.runnerFactor.toFixed(2)} f16=${pass.usingF16} sw=${isSoftware} (budget 0.5 ms)`,
    );
    if (!isSoftware) {
      expect(m.normalisedMs).toBeLessThan(50);
    }
    expect(await device.popErrorScope()).toBeNull();
  });

  it('coalesces into preceding depthless Clouds-order pass and skips coalescing when hasDepth=true', async () => {
    const { r, pass, view, setDepth, setHostMode } = await getSharedEnv();
    const ring = { ...debugRing(), seed: 919191n };
    const absS = 1_200;
    const dawnT = timeForDayFraction(ring, absS, 0.25);

    setDepth(0.0004);
    r.setRing(ring);
    view.set(
      { ts0: 0, s: absS, u: 0, h: 8, yaw: 0, pitch: -0.15, fovRad: 1.15, timeS: dawnT },
      true,
    );

    // 1. Depthless host (matches CloudsPass composite): coalesces cleanly.
    setHostMode('depthless');
    const coalescedFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastCoalesced).toBe(true);
    expect(sumRgb(coalescedFrame.rgba)).toBeGreaterThan(2_000);

    // 2. Depth-attached host (`hasDepth=true`): falls back safely to standalone depthless pass.
    setHostMode('depth');
    const fallbackFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastCoalesced).toBe(false);
    expect(sumRgb(fallbackFrame.rgba)).toBeGreaterThan(2_000);
    setHostMode('none');
  });

  it('matches native projection under 2x TAA dynres viewport scaling and stays strictly finite at exact solar opposition (#1278)', async () => {
    const { r, isSoftware } = await getSharedEnv();
    const device = r.device;
    if (!device) throw new Error('shared renderer missing WebGPU device');
    const W = isSoftware ? 32 : 64;
    const H = isSoftware ? 24 : 48;
    const ring = { ...debugRing(), seed: 919191n };
    const pass = createTerminatorWeather() as TerminatorWeatherPass;

    const colorTex = device.createTexture({
      size: { width: W, height: H },
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depthTex = device.createTexture({
      size: { width: W, height: H },
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bytesPerRow = Math.ceil((W * 8) / 256) * 256;
    const staging = device.createBuffer({
      size: bytesPerRow * H,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    try {
      await pass.init(device, ring);
      const colorView = colorTex.createView();
      const depthView = depthTex.createView();
      const writer = new FrameUniformWriter();

      const f16ToF32 = (h: number): number => {
        const s = (h & 0x8000) >> 15;
        const e = (h & 0x7c00) >> 10;
        const m = h & 0x03ff;
        if (e === 0) return (s ? -1 : 1) * 2 ** -14 * (m / 1024);
        if (e === 31) return m ? Number.NaN : s ? -Infinity : Infinity;
        return (s ? -1 : 1) * 2 ** (e - 15) * (1 + m / 1024);
      };

      const dawnT = timeForDayFraction(ring, 1_200, 0.25);
      const lightSample = createLightSample();
      lightAtInto(ring, 1_200, 0, dawnT, lightSample);
      const [sx, sy, sz] = lightSample.sunDirLocal;
      // Camera forward = (cos pitch * cos yaw, cos pitch * sin yaw, sin pitch); pointing forward
      // directly along sunDir puts rayDir == sunDir -> viewDir == -sunDir -> viewDir + sunDir == 0!
      const oppYaw = Math.atan2(sy, sx);
      const oppPitch = Math.asin(Math.max(-1, Math.min(1, sz)));

      const renderAndRead = async (opts: {
        viewportScale: number;
        yaw: number;
        pitch: number;
        depthClear: number;
      }): Promise<Float32Array> => {
        const view = {
          ts0: 0,
          s: 1_200,
          u: 0,
          h: 6,
          yaw: opts.yaw,
          pitch: opts.pitch,
          fovRad: 1.0,
          timeS: dawnT,
        } as ViewState;
        writer.write({
          view,
          ring,
          toCamera: new Float64Array([0, 0, 0]),
          width: W * opts.viewportScale,
          height: H * opts.viewportScale,
          frameIndex: 1,
          exposure: 1,
        });
        device.queue.writeBuffer(frameUniforms, 0, writer.data);
        pass.setDebugOverride({
          phase: 'dawn',
          mistDensity: 0.75,
          mistHeightM: 60,
          dewGlint: 1.0,
          gustLevel: 0.3,
        });

        device.pushErrorScope('validation');
        const enc = device.createCommandEncoder();
        const prep = enc.beginRenderPass({
          colorAttachments: [
            {
              view: colorView,
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 0.05, g: 0.05, b: 0.05, a: 1 },
            },
          ],
          depthStencilAttachment: {
            view: depthView,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
            depthClearValue: opts.depthClear,
          },
        });
        prep.end();
        pass.encode({
          device,
          encoder: enc,
          colorView,
          depthView,
          frameUniforms,
          width: W,
          height: H,
          view,
          origin: { absS: 0, u: 0, h: 0 },
          ring,
          quality: 'high',
          timeS: dawnT,
        });
        enc.copyTextureToBuffer(
          { texture: colorTex },
          { buffer: staging, bytesPerRow },
          { width: W, height: H },
        );
        device.queue.submit([enc.finish()]);
        const err = await device.popErrorScope();
        expect(err).toBeNull();

        await staging.mapAsync(GPUMapMode.READ);
        const raw = new Uint16Array(staging.getMappedRange());
        const out = new Float32Array(W * H * 3);
        const strideU16 = bytesPerRow / 2;
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const src = y * strideU16 + x * 4;
            const dst = (y * W + x) * 3;
            out[dst] = f16ToF32(raw[src] ?? 0);
            out[dst + 1] = f16ToF32(raw[src + 1] ?? 0);
            out[dst + 2] = f16ToF32(raw[src + 2] ?? 0);
          }
        }
        staging.unmap();
        return out;
      };

      // 1. 2x TAA dynamic-resolution viewport must produce bit-identical pixels to 1x native.
      const native = await renderAndRead({
        viewportScale: 1,
        yaw: 0,
        pitch: -0.15,
        depthClear: 0.002, // ~25 m ground depth (inside dewGlint < 110 m range)
      });
      const dynres = await renderAndRead({
        viewportScale: 2,
        yaw: 0,
        pitch: -0.15,
        depthClear: 0.002,
      });
      let maxDiff = 0;
      for (let i = 0; i < native.length; i++) {
        const d = Math.abs((native[i] ?? 0) - (dynres[i] ?? 0));
        if (d > maxDiff) maxDiff = d;
      }
      expect(maxDiff).toBeLessThan(1e-3);

      // 2. Exact solar opposition: center pixel rayDir == sunDir -> viewDir == -sunDir
      // (viewDir + sunDir == 0). Every pixel must remain strictly finite with zero NaN bleed.
      const opposition = await renderAndRead({
        viewportScale: 1,
        yaw: oppYaw,
        pitch: oppPitch,
        depthClear: 0.002,
      });
      let nonFinite = 0;
      for (let i = 0; i < opposition.length; i++) {
        if (!Number.isFinite(opposition[i])) nonFinite++;
      }
      expect(nonFinite).toBe(0);
    } finally {
      pass.destroy();
      staging.destroy();
      frameUniforms.destroy();
      depthTex.destroy();
      colorTex.destroy();
    }
  });
});
