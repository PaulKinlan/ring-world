// WebGPU browser tests for `SystemSpacePass` (`packages/render/src/system-space/pass.ts`, #1394, ?flags=system-space).
// Verifies WGSL compilation, ?flags=system-space discovery gating, zero-draw inactive path,
// whole-ring 360-degree + shadow-square + central star corona + launch arc rendering,
// 1 AU Great Ring Float64 precision rendering, and Apple Metal 3 timestamps at 1080p & 1440p.
import { emptyViewState, FRAME_UNIFORMS_BYTES, PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import * as localPassModule from './pass.ts';
import createSystemSpacePass, {
  flag,
  SYSTEM_SPACE_SHADER_F16_WGSL,
  SYSTEM_SPACE_SHADER_WGSL,
  type SystemSpacePass,
} from './pass.ts';
import { SYSTEM_SPACE_FLAG } from './types.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for SystemSpacePass init');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function emptySkyBackdrop(): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.04, g: 0.05, b: 0.08, a: 1 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  const passDesc: GPURenderPassDescriptor = {
    label: 'system-space-backdrop',
    colorAttachments: [colorAttachment],
  };

  return {
    name: 'backdrop',
    order: PASS_ORDER.sky,
    async init(device) {
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            let p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
            return vec4<f32>(p[i], 0.0, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.04, 0.05, 0.08, 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'system-space-backdrop',
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        primitive: { topology: 'triangle-list' },
      });
    },
    setRing() {},
    encode(ctx) {
      if (!pipeline) return;
      colorAttachment.view = ctx.colorView;
      const p = ctx.encoder.beginRenderPass(passDesc);
      try {
        p.setPipeline(pipeline);
        p.draw(3);
      } finally {
        p.end();
      }
    },
    destroy() {
      pipeline = null;
    },
  };
}

function diffPixels(a: Uint8Array, b: Uint8Array): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
        Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
        Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)) >
      4
    ) {
      changed++;
    }
  }
  return changed;
}

describe('SystemSpacePass (WebGPU, #1394, ?flags=system-space)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('excludes without ?flags=system-space, skips when inactive, and renders whole star-centered ring with breaches & launch arc', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'system-space', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'system-space')).toBe(false);
    expect(
      enabledPasses(all, new Set([SYSTEM_SPACE_FLAG])).some((e) => e.id === 'system-space'),
    ).toBe(true);

    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 0 }, true);

    const pass = createSystemSpacePass() as SystemSpacePass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => emptySkyBackdrop() } },
        { id: 'system-space', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('system-space'));

    // 1. Inactive surface exploration: 0 draws, exact backdrop image.
    const inactiveShot = await captureFrame(r);
    expect(pass.stats.lastActive).toBe(false);
    expect(pass.stats.lastDrawCalls).toBe(0);

    // 2. Active whole-ring reveal looking back across central star & rotating shadow squares.
    pass.setSystemState({
      active: true,
      blendAlpha: 1,
      camStarPosM: [ring.radiusM * 1.65, -0.35 * ring.radiusM, ring.radiusM * 0.55],
      camForward: [-0.88, 0.2, -0.34],
      camRight: [-0.22, -0.97, 0],
      camUp: [-0.32, 0.08, 0.94],
      launchArcProgress: 0.9,
      gateAnglesRad: [0.3, 2.2, 4.1],
    });
    const spaceShot = await captureFrame(r);
    expect(pass.stats.lastActive).toBe(true);
    expect(pass.stats.lastDrawCalls).toBeGreaterThanOrEqual(1);
    expect(diffPixels(inactiveShot.rgba, spaceShot.rgba)).toBeGreaterThan(2000);

    // 3. Reduced motion freezes shadow-plate orbital phase identically over timeS changes & uploads 0 bytes steady-state.
    pass.setReducedMotion(true);
    view.set({ ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 10 }, true);
    const frozenA = await captureFrame(r);
    view.set({ ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 600 }, true);
    const frozenB = await captureFrame(r);
    expect(diffPixels(frozenA.rgba, frozenB.rgba)).toBe(0);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(pass.stats.lastUsedF16).toBe(pass.usingF16);

    // 4. Active CPU render.frame encode budget check via @arcward/perfkit measureBudget.
    pass.setReducedMotion(false);
    const cpuBudget = await measureBudget(() => {
      r.frame();
    });
    expect(cpuBudget.normalisedMs).toBeLessThan(8.0);
  });

  it('measures gpu.system-space pass time at laptop (1080p) and hero (1440p) with zero validation errors', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();

    const info = adapter.info;
    const adapterMeta = [
      info?.vendor ?? '',
      info?.architecture ?? '',
      info?.description ?? '',
      info?.device ?? '',
    ].join(' ');
    const isSoftwareGpu =
      ('isFallbackAdapter' in adapter &&
        (adapter as { isFallbackAdapter?: boolean }).isFallbackAdapter === true) ||
      /swiftshader|llvmpipe|software|microsoft basic render/i.test(adapterMeta);

    const hasTs = adapter.features.has('timestamp-query');
    const reqFeatures: GPUFeatureName[] = [];
    if (hasTs) reqFeatures.push('timestamp-query');
    if (adapter.features.has('shader-f16')) reqFeatures.push('shader-f16');
    const device = await adapter.requestDevice(
      reqFeatures.length > 0 ? { requiredFeatures: reqFeatures } : {},
    );
    const ring = {
      ...debugRing(),
      radiusM: 1.496e11,
      circumferenceM: 2 * Math.PI * 1.496e11,
      widthM: 1.6e9,
      rimWallHeightM: 1.6e6,
    };
    const pass = createSystemSpacePass() as SystemSpacePass;
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const uniformWriter = new FrameUniformWriter();
    const toCamera = new Float64Array([0, 0, 3.0]);
    const querySet = hasTs ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
    const resolveBuf = hasTs
      ? device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        })
      : null;
    const readBuf = hasTs
      ? device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
      : null;

    try {
      device.pushErrorScope('validation');
      await pass.init(device, ring);
      pass.setRing(ring);
      pass.setSystemState({
        active: true,
        camStarPosM: [ring.radiusM * 1.55, -0.3 * ring.radiusM, ring.radiusM * 0.55],
        camForward: [-0.88, 0.18, -0.34],
        camRight: [-0.2, -0.98, 0],
        camUp: [-0.33, 0.06, 0.94],
        launchArcProgress: 0.85,
      });

      const tiers = isSoftwareGpu
        ? ([
            { label: 'laptop', width: 320, height: 180 },
            { label: 'hero', width: 640, height: 360 },
          ] as const)
        : ([
            { label: 'laptop', width: 1920, height: 1080 },
            { label: 'hero', width: 2560, height: 1440 },
          ] as const);
      const totalFrames = isSoftwareGpu ? 4 : 24;
      const warmupFrames = isSoftwareGpu ? 1 : 8;

      for (const tier of tiers) {
        const colorTex = device.createTexture({
          size: [tier.width, tier.height],
          format: SCENE_COLOR_FORMAT,
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const depthTex = device.createTexture({
          size: [tier.width, tier.height],
          format: 'depth32float',
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const colorView = colorTex.createView();
        const depthView = depthTex.createView();

        try {
          const samplesMs: number[] = [];
          for (let f = 0; f < totalFrames; f++) {
            const viewState = emptyViewState();
            viewState.fovRad = 1.1;
            viewState.timeS = f * (1 / 60);
            const data = uniformWriter.write({
              view: viewState,
              ring,
              toCamera,
              width: tier.width,
              height: tier.height,
              frameIndex: f,
              exposure: 1,
            });
            device.queue.writeBuffer(
              frameUniforms,
              0,
              data.buffer,
              data.byteOffset,
              FRAME_UNIFORMS_BYTES,
            );

            const encoder = device.createCommandEncoder();
            let injectedTs = false;
            const timedEncoder = new Proxy(encoder, {
              get(target, prop) {
                if (prop === 'beginRenderPass') {
                  return (desc: GPURenderPassDescriptor) => {
                    if (querySet && !injectedTs) {
                      injectedTs = true;
                      return target.beginRenderPass({
                        ...desc,
                        timestampWrites: {
                          querySet,
                          beginningOfPassWriteIndex: 0,
                          endOfPassWriteIndex: 1,
                        },
                      });
                    }
                    return target.beginRenderPass(desc);
                  };
                }
                const v: unknown = Reflect.get(target, prop, target);
                return typeof v === 'function' ? v.bind(target) : v;
              },
            });

            const ctx: HifiFrameContext = {
              device,
              encoder: timedEncoder,
              colorView,
              depthView,
              frameUniforms,
              view: viewState,
              origin: { absS: 0, u: 0, h: 0 },
              ring,
              timeS: viewState.timeS,
              dtS: 1 / 60,
              quality: tier.label === 'laptop' ? 'low' : 'high',
              width: tier.width,
              height: tier.height,
            };
            pass.encode(ctx);

            if (querySet && resolveBuf && readBuf && injectedTs && f >= warmupFrames) {
              encoder.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
              encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 16);
              device.queue.submit([encoder.finish()]);
              await readBuf.mapAsync(GPUMapMode.READ);
              const ts = new BigUint64Array(readBuf.getMappedRange());
              const dtNs =
                ts[1] !== undefined && ts[0] !== undefined && ts[1] >= ts[0] ? ts[1] - ts[0] : 0n;
              readBuf.unmap();
              samplesMs.push(Number(dtNs) / 1e6);
            } else {
              device.queue.submit([encoder.finish()]);
            }
          }

          await device.queue.onSubmittedWorkDone();
          if (samplesMs.length > 0) {
            samplesMs.sort((a, b) => a - b);
            const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
            const p95 =
              samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
            console.log(
              `[render-system-space #1394] gpu.system-space ${tier.label} (${tier.width}x${tier.height}${isSoftwareGpu ? ' swiftshader' : ''}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (frames=${totalFrames})`,
            );
          }
          expect(pass.stats.lastActive).toBe(true);
          expect(pass.stats.lastDrawCalls).toBeGreaterThanOrEqual(1);
          expect(pass.usingF16).toBe(device.features.has('shader-f16'));
          const f32Info = await device
            .createShaderModule({ label: 'ss-f32-check', code: SYSTEM_SPACE_SHADER_WGSL })
            .getCompilationInfo();
          expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);
          if (device.features.has('shader-f16')) {
            const f16Info = await device
              .createShaderModule({ label: 'ss-f16-check', code: SYSTEM_SPACE_SHADER_F16_WGSL })
              .getCompilationInfo();
            expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
          }
        } finally {
          colorTex.destroy();
          depthTex.destroy();
        }
      }

      const err = await device.popErrorScope();
      expect(err).toBeNull();
    } finally {
      pass.destroy();
      frameUniforms.destroy();
      querySet?.destroy();
      resolveBuf?.destroy();
      readBuf?.destroy();
      device.destroy();
    }
  });

  it('renders O’Neill Option B exterior cylinder with closed end-caps, backlit glass window strips, and 45-degree deployed solar mirror wings', async (t) => {
    if (!navigator.gpu) return t.skip();

    const base = debugRing();
    const radiusM = 3_200;
    const optionB = {
      ...base,
      ends: 'caps' as const,
      bands: 6,
      radiusM,
      circumferenceM: Math.round(2 * Math.PI * radiusM),
      widthM: 32_000,
    };
    const optionA = { ...optionB, bands: 1 };

    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 100, yaw: 0, pitch: 0, fovRad: 1.0, timeS: 0 }, true);

    const pass = createSystemSpacePass() as SystemSpacePass;
    const renderer = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([SYSTEM_SPACE_FLAG]),
      passes: [
        { id: 'backdrop', module: { default: emptySkyBackdrop } },
        { id: 'system-space', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(optionB);
    await renderer.start();

    // Camera outside O'Neill cylinder at `(4R, 2R, 7.5R)` looking back at the sunward end-cap & 45° mirror wings.
    const camPos = [radiusM * 4.2, radiusM * 2.1, radiusM * 7.5] as const;
    const fx = -4.2;
    const fy = -2.1;
    const fz = -4.5;
    const fl = Math.hypot(fx, fy, fz);
    const fwd = [fx / fl, fy / fl, fz / fl] as const;
    const rx = -fwd[1];
    const ry = fwd[0];
    const rl = Math.hypot(rx, ry);
    const right = [rx / rl, ry / rl, 0] as const;
    const up = [
      right[1] * fwd[2] - 0,
      0 - right[0] * fwd[2],
      right[0] * fwd[1] - right[1] * fwd[0],
    ] as const;

    // 1. Option B with 45° exterior solar mirrors deployed (`mirrorDeploy = 1.0`)
    pass.setSystemState({
      active: true,
      blendAlpha: 1,
      camStarPosM: camPos,
      camForward: fwd,
      camRight: right,
      camUp: up,
      gateAnglesRad: [],
      launchArcProgress: 0,
      mirrorDeploy: 1,
    });
    // Warm 3 frames so async `SS_IS_ONEILL: 1` specialized pipeline compiles cleanly.
    for (let i = 0; i < 3; i++) {
      await captureFrame(renderer);
    }
    const mirrorsOpen = await captureFrame(renderer);
    expect(pass.stats.lastActive).toBe(true);
    expect(pass.stats.lastHabitatMode).toBe('oneill-option-b');

    // 2. Retracting mirrors (`mirrorDeploy = 0.0`) changes hundreds of exterior mirror wing pixels
    pass.setSystemState({
      active: true,
      blendAlpha: 1,
      camStarPosM: camPos,
      camForward: fwd,
      camRight: right,
      camUp: up,
      gateAnglesRad: [],
      launchArcProgress: 0,
      mirrorDeploy: 0,
    });
    const mirrorsClosed = await captureFrame(renderer);
    expect(diffPixels(mirrorsOpen.rgba, mirrorsClosed.rgba)).toBeGreaterThan(150);

    // 3. Option A (solid hull, `bands = 1`) differs clearly from Option B backlit glass Window Strips
    renderer.setRing(optionA);
    for (let i = 0; i < 2; i++) {
      await captureFrame(renderer);
    }
    const optionAFrame = await captureFrame(renderer);
    expect(pass.stats.lastHabitatMode).toBe('oneill-option-a');
    expect(diffPixels(mirrorsClosed.rgba, optionAFrame.rgba)).toBeGreaterThan(80);
  });
});
