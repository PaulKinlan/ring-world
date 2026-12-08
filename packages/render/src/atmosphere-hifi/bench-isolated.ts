// Non-overlapped active-clock GPU benchmark harness for `render/atmosphere-hifi` (#361).
//
// Isolates each pass (`prepare`, `hifi-sky`, `atmo-hifi-apply`) plus identical-attachment null
// fullscreen render passes across `laptop` (1248x702), `hero` 0.75x (1920x1080), and native `hero`
// 1.0x (2560x1440). Submitting back-to-back single-pass command buffers on the same color/froxel
// target eliminates both Metal 3 multi-pass TBDR timestamp overlap and 60 Hz idle-DVFS downclocking.
import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  type FrameContext,
  type Quality,
  type QualityLevel,
  type RingSpec,
  writeFrameUniforms,
} from '@arcward/core';
import { createLightSample, lightAtInto, timeForDayFraction } from '@arcward/light';
import { invert, mat4, NEAR_M, viewProjection } from '../frame/camera.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { packSkyLightBlock } from '../sky/light-compat.ts';
import { generateStandInOverview } from '../sky/overview.ts';
import { skyPresetById } from '../sky/presets.ts';
import { AtmosphereHifiApplyPass } from './apply-pass.ts';
import { HifiSkyPass } from './hifi-sky-pass.ts';
import { AtmosphereHifiPass } from './pass.ts';

export interface IsolatedPassStats {
  readonly count: number;
  readonly min: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
}

export interface IsolatedSceneCell {
  readonly tierId: 'laptop' | 'hero-1080p' | 'hero-1440p';
  readonly tier: QualityLevel;
  readonly width: number;
  readonly height: number;
  readonly scene: 'dusk' | 'noon' | 'night';
  readonly timeFrac: number;
  readonly nullSky: IsolatedPassStats;
  readonly nullApply: IsolatedPassStats;
  readonly prepareSteady: IsolatedPassStats;
  readonly prepareRebuild: IsolatedPassStats;
  readonly hifiSky: IsolatedPassStats;
  readonly apply: IsolatedPassStats;
}

export interface IsolatedBenchReport {
  readonly adapter: string;
  readonly samples: number;
  readonly warmupFrames: number;
  readonly cells: readonly IsolatedSceneCell[];
}

const DEPTH_FILL_WGSL = /* wgsl */ `
@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32(vid >> 1u) * 4 - 1);
  return vec4<f32>(x, y, 0.0, 1.0);
}

// Reversed-Z depth buffer (near = NEAR_M): top 50% is sky (depth = 0.0), bottom 50% is sloped
// terrain from 400 m near the bottom edge out to 35 km at the horizon, exercising both the
// inside-air near-field froxel fast path and the far-horizon Sky-View tail handoff.
@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @builtin(frag_depth) f32 {
  let yFrac = pos.y / 1440.0;
  return select(0.0, 0.05 / mix(35000.0, 400.0, clamp((yFrac - 0.5) * 2.0, 0.0, 1.0)), yFrac >= 0.5);
}
`;

function makeDepthFillWgsl(height: number): string {
  return DEPTH_FILL_WGSL.replace('1440.0', `${height}.0`).replace('0.05', `${NEAR_M}`);
}

const NULL_PASS_WGSL = /* wgsl */ `
@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32(vid >> 1u) * 4 - 1);
  return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fs() -> @location(0) vec4<f32> {
  return vec4<f32>(0.0, 0.0, 0.0, 1.0);
}
`;

function summarizeMs(values: readonly number[]): IsolatedPassStats {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const at = (q: number): number => {
    if (n === 0) return 0;
    const idx = Math.min(n - 1, Math.floor(n * q));
    return sorted[idx] ?? 0;
  };
  return {
    count: n,
    min: at(0),
    p50: at(0.5),
    p95: at(0.95),
    max: sorted[n - 1] ?? 0,
  };
}

function wrapEncoderForTimestamps(
  encoder: GPUCommandEncoder,
  querySet: GPUQuerySet,
  beginIndex: number,
  endIndex: number,
): GPUCommandEncoder {
  let computeCount = 0;
  let renderCount = 0;
  return new Proxy(encoder, {
    get(target, prop, receiver) {
      if (prop === 'beginComputePass') {
        return (desc?: GPUComputePassDescriptor) => {
          const isFirst = computeCount === 0;
          computeCount++;
          return target.beginComputePass({
            ...desc,
            timestampWrites: {
              querySet,
              ...(isFirst ? { beginningOfPassWriteIndex: beginIndex } : {}),
              endOfPassWriteIndex: endIndex,
            },
          });
        };
      }
      if (prop === 'beginRenderPass') {
        return (desc: GPURenderPassDescriptor) => {
          const isFirst = renderCount === 0;
          renderCount++;
          return target.beginRenderPass({
            ...desc,
            timestampWrites: {
              querySet,
              ...(isFirst ? { beginningOfPassWriteIndex: beginIndex } : {}),
              endOfPassWriteIndex: endIndex,
            },
          });
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function fillFrameUniforms(
  device: GPUDevice,
  buffer: GPUBuffer,
  ring: RingSpec,
  width: number,
  height: number,
  yaw: number,
  pitch: number,
  fovRad: number,
  heightM: number,
  timeS: number,
  timeFrac: number,
): { view: FrameContext['view']; origin: FrameContext['origin'] } {
  const view: FrameContext['view'] = {
    ...emptyViewState(),
    ts0: 0,
    s: 0,
    u: 0,
    h: heightM,
    yaw,
    pitch,
    fovRad,
    timeS,
  };
  const origin: FrameContext['origin'] = { absS: 0, u: 0, h: heightM };
  const vp = mat4();
  const invVp = mat4();
  viewProjection(yaw, pitch, fovRad, width / height, vp);
  invert(vp, invVp);
  const sample = createLightSample();
  lightAtInto(ring, 0, 0, timeS, sample);
  const lightBlock = new Float32Array(16);
  packSkyLightBlock(ring, timeS, lightBlock);
  const data = new Float32Array(FRAME_UNIFORMS_BYTES / 4);
  const starRgb = ring.star.colorRGB;
  writeFrameUniforms(
    {
      viewProj: vp,
      invViewProj: invVp,
      originToCamera: [0, 0, 0, 0],
      ring: [ring.radiusM, ring.circumferenceM, ring.widthM, 0],
      cameraRing: [0, 0, heightM, 0],
      sunDir: [
        sample.sunDirLocal[0],
        sample.sunDirLocal[1],
        sample.sunDirLocal[2],
        sample.sunVisible,
      ],
      sunColor: [starRgb[0], starRgb[1], starRgb[2], ring.star.angularRadiusRad],
      light: lightBlock,
      viewport: [width, height, 1 / width, 1 / height],
      time: [timeS, timeFrac, 0, 0],
    },
    data,
  );
  device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, data.byteLength);
  return { view, origin };
}

export async function runIsolatedAtmoHifiBench(opts?: {
  samples?: number;
  warmupFrames?: number;
}): Promise<IsolatedBenchReport> {
  const samples = Math.max(8, opts?.samples ?? 48);
  const warmupFrames = Math.max(8, opts?.warmupFrames ?? 40);

  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) {
    throw new Error('WebGPU adapter unavailable for isolated atmosphere-hifi benchmark');
  }
  if (!adapter.features.has('timestamp-query')) {
    throw new Error('WebGPU adapter lacks timestamp-query feature');
  }
  const info = adapter.info;
  const adapterName = [info.vendor, info.architecture, info.description, info.device]
    .filter(Boolean)
    .join(' · ');

  const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] });
  const deviceErrors: string[] = [];
  device.addEventListener('uncapturederror', (event) => {
    deviceErrors.push(event.error.message);
  });
  device.pushErrorScope('validation');
  device.pushErrorScope('internal');
  const ring = skyPresetById('orbital').spec;
  const heightM = 600;
  const pitch = 0.04;
  const fovRad = (68 * Math.PI) / 180;

  const frameUniforms = device.createBuffer({
    label: 'isolated bench frame uniforms',
    size: FRAME_UNIFORMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const prepare = new AtmosphereHifiPass();
  const hifiSky = new HifiSkyPass(prepare);
  const apply = new AtmosphereHifiApplyPass(prepare);
  await Promise.all([
    prepare.init(device, ring),
    hifiSky.init(device, ring),
    apply.init(device, ring),
  ]);
  hifiSky.uploadOverview(generateStandInOverview(ring));

  const nullMod = device.createShaderModule({ label: 'isolated null pass', code: NULL_PASS_WGSL });
  const makeNullPipe = (depthCompare: GPUCompareFunction, blend?: GPUBlendState) =>
    device.createRenderPipeline({
      label: `isolated null ${depthCompare}`,
      layout: 'auto',
      vertex: { module: nullMod, entryPoint: 'vs' },
      fragment: {
        module: nullMod,
        entryPoint: 'fs',
        targets: [{ format: SCENE_COLOR_FORMAT, ...(blend ? { blend } : {}) }],
      },
      depthStencil: { format: SCENE_DEPTH_FORMAT, depthWriteEnabled: false, depthCompare },
      primitive: { topology: 'triangle-list' },
    });
  const nullSkyPipe = makeNullPipe('equal');
  const nullApplyPipe = makeNullPipe('less', {
    color: { srcFactor: 'one', dstFactor: 'src-alpha', operation: 'add' },
    alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
  });

  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
  const resolveBuf = device.createBuffer({
    label: 'isolated timestamp resolve',
    size: 16,
    usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
  });
  const readBuf = device.createBuffer({
    label: 'isolated timestamp readback',
    size: 16,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });

  // Strictly one pass per submitted command buffer + readback sync so Metal 3 TBDR cannot
  // overlap timestamps across queued render passes. Four untimed lead submits stabilize P-state.
  const leadWarm = 4;
  const timeSinglePass = async (
    label: string,
    encodeTimed: (
      encoder: GPUCommandEncoder,
      idx: number,
      qs: GPUQuerySet,
      b: number,
      e: number,
    ) => void,
  ): Promise<IsolatedPassStats> => {
    const ms: number[] = [];
    for (let i = -leadWarm; i < samples; i++) {
      const enc = device.createCommandEncoder();
      encodeTimed(enc, i + leadWarm, querySet, 0, 1);
      enc.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
      enc.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 16);
      device.queue.submit([enc.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);
      const raw = new BigUint64Array(readBuf.getMappedRange());
      const t0 = raw[0] ?? 0n;
      const t1 = raw[1] ?? 0n;
      readBuf.unmap();
      if (i >= 0) {
        if (t0 === 0n || t1 <= t0) {
          throw new Error(`invalid GPU timestamp pair for ${label} at sample ${i}: (${t0}, ${t1})`);
        }
        ms.push(Number(t1 - t0) / 1e6);
      }
    }
    if (ms.length !== samples) {
      throw new Error(`expected ${samples} valid GPU samples for ${label}, got ${ms.length}`);
    }
    return summarizeMs(ms);
  };

  const tiers: readonly {
    tierId: 'laptop' | 'hero-1080p' | 'hero-1440p';
    tier: QualityLevel;
    quality: Quality;
    width: number;
    height: number;
  }[] = [
    { tierId: 'laptop', tier: 'laptop', quality: 'low', width: 1248, height: 702 },
    { tierId: 'hero-1080p', tier: 'hero', quality: 'high', width: 1920, height: 1080 },
    { tierId: 'hero-1440p', tier: 'hero', quality: 'high', width: 2560, height: 1440 },
  ];

  const scenes: readonly { scene: 'dusk' | 'noon' | 'night'; timeFrac: number }[] = [
    { scene: 'dusk', timeFrac: 0.255 },
    { scene: 'noon', timeFrac: 0.5 },
    { scene: 'night', timeFrac: 0.0 },
  ];

  const cells: IsolatedSceneCell[] = [];

  try {
    for (const t of tiers) {
      prepare.setTierOverride(t.tier);
      const colorTex = device.createTexture({
        label: `isolated color ${t.width}x${t.height}`,
        size: { width: t.width, height: t.height },
        format: SCENE_COLOR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const depthTex = device.createTexture({
        label: `isolated depth ${t.width}x${t.height}`,
        size: { width: t.width, height: t.height },
        format: SCENE_DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      const colorView = colorTex.createView();
      const depthView = depthTex.createView();

      const depthFillMod = device.createShaderModule({
        label: `isolated depth fill ${t.height}`,
        code: makeDepthFillWgsl(t.height),
      });
      const depthFillPipe = device.createRenderPipeline({
        label: 'isolated depth fill',
        layout: 'auto',
        vertex: { module: depthFillMod, entryPoint: 'vs' },
        fragment: { module: depthFillMod, entryPoint: 'fs', targets: [] },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'always',
        },
        primitive: { topology: 'triangle-list' },
      });

      {
        const initEnc = device.createCommandEncoder();
        const dp = initEnc.beginRenderPass({
          colorAttachments: [],
          depthStencilAttachment: {
            view: depthView,
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        });
        dp.setPipeline(depthFillPipe);
        dp.draw(3);
        dp.end();
        const cp = initEnc.beginRenderPass({
          colorAttachments: [
            {
              view: colorView,
              clearValue: { r: 0.1, g: 0.12, b: 0.14, a: 1 },
              loadOp: 'clear',
              storeOp: 'store',
            },
          ],
        });
        cp.end();
        device.queue.submit([initEnc.finish()]);
      }

      try {
        for (const sc of scenes) {
          const timeS = timeForDayFraction(ring, 0, sc.timeFrac);
          const { view, origin } = fillFrameUniforms(
            device,
            frameUniforms,
            ring,
            t.width,
            t.height,
            0.1,
            pitch,
            fovRad,
            heightM,
            timeS,
            sc.timeFrac,
          );
          const makeCtx = (encoder: GPUCommandEncoder, frameTimeS = timeS): FrameContext => ({
            device,
            encoder,
            colorView,
            depthView,
            frameUniforms,
            view: { ...view, timeS: frameTimeS },
            origin,
            width: t.width,
            height: t.height,
            ring,
            timeS: frameTimeS,
            quality: t.quality,
          });

          // Continuous warmup burst boosts Apple Metal 3 to sustained active P-state before timing.
          const boostClock = async () => {
            const warmCmds: GPUCommandBuffer[] = [];
            for (let w = 0; w < warmupFrames; w++) {
              const enc = device.createCommandEncoder();
              const ctx = makeCtx(enc);
              prepare.encode(ctx);
              hifiSky.encode(ctx);
              apply.encode(ctx);
              warmCmds.push(enc.finish());
            }
            device.queue.submit(warmCmds);
            await device.queue.onSubmittedWorkDone();
          };

          prepare.invalidate();
          await boostClock();

          const encodeNull = (
            enc: GPUCommandEncoder,
            pipe: GPURenderPipeline,
            qs: GPUQuerySet,
            b: number,
            e: number,
          ) => {
            const rp = enc.beginRenderPass({
              colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
              depthStencilAttachment: { view: depthView, depthReadOnly: true },
              timestampWrites: {
                querySet: qs,
                beginningOfPassWriteIndex: b,
                endOfPassWriteIndex: e,
              },
            });
            rp.setPipeline(pipe);
            rp.draw(3);
            rp.end();
          };

          const cellTag = `${t.tierId}/${sc.scene}`;
          const nullSky = await timeSinglePass(`${cellTag}:nullSky`, (enc, _i, qs, b, e) =>
            encodeNull(enc, nullSkyPipe, qs, b, e),
          );

          const nullApply = await timeSinglePass(`${cellTag}:nullApply`, (enc, _i, qs, b, e) =>
            encodeNull(enc, nullApplyPipe, qs, b, e),
          );

          // Steady-state prepare (froxel volume only; LUTs amortized).
          const prepareSteady = await timeSinglePass(
            `${cellTag}:prepareSteady`,
            (enc, _i, qs, b, e) => {
              const wrapped = wrapEncoderForTimestamps(enc, qs, b, e);
              prepare.encode(makeCtx(wrapped));
            },
          );

          // Prepare on sun-movement frames (SkyView + SkyLight + froxel rebuild).
          const prepareRebuild = await timeSinglePass(
            `${cellTag}:prepareRebuild`,
            (enc, i, qs, b, e) => {
              const wrapped = wrapEncoderForTimestamps(enc, qs, b, e);
              // Advance timeS by 25 s per sample to cross the SkyView + SkyLight dirty thresholds.
              prepare.encode(makeCtx(wrapped, timeS + (i + 1) * 25));
            },
          );

          // Restore scene uniforms/LUTs for the exact requested timeFrac & re-boost clock before sky/apply.
          {
            const syncEnc = device.createCommandEncoder();
            prepare.encode(makeCtx(syncEnc, timeS));
            device.queue.submit([syncEnc.finish()]);
          }
          await boostClock();

          const hifiSkyStats = await timeSinglePass(`${cellTag}:hifiSky`, (enc, _i, qs, b, e) => {
            const wrapped = wrapEncoderForTimestamps(enc, qs, b, e);
            hifiSky.encode(makeCtx(wrapped));
          });

          const applyStats = await timeSinglePass(`${cellTag}:apply`, (enc, _i, qs, b, e) => {
            const wrapped = wrapEncoderForTimestamps(enc, qs, b, e);
            apply.encode(makeCtx(wrapped));
          });

          cells.push({
            tierId: t.tierId,
            tier: t.tier,
            width: t.width,
            height: t.height,
            scene: sc.scene,
            timeFrac: sc.timeFrac,
            nullSky,
            nullApply,
            prepareSteady,
            prepareRebuild,
            hifiSky: hifiSkyStats,
            apply: applyStats,
          });
        }
      } finally {
        colorTex.destroy();
        depthTex.destroy();
      }
    }
    await device.queue.onSubmittedWorkDone();
    const internalErr = await device.popErrorScope();
    const validationErr = await device.popErrorScope();
    if (internalErr) deviceErrors.push(`internal: ${internalErr.message}`);
    if (validationErr) deviceErrors.push(`validation: ${validationErr.message}`);
    if (deviceErrors.length > 0) {
      throw new Error(`WebGPU device errors during isolated benchmark: ${deviceErrors.join('; ')}`);
    }
  } finally {
    prepare.destroy();
    hifiSky.destroy();
    apply.destroy();
    frameUniforms.destroy();
    querySet.destroy();
    resolveBuf.destroy();
    readBuf.destroy();
    device.destroy();
  }

  return {
    adapter: adapterName,
    samples,
    warmupFrames,
    cells,
  };
}
