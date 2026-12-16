// WebGPU browser verification for fauna slope grounding (#6522):
// 1. Production WGSL compute probe measuring world-space sole height error (< 1% body length)
//    across all 3 LODs and contact-shadow normal clearance on level, uphill, downhill, and
//    traverse planes at 5° and 10° as a grazer walks, turns, and stops.
// 2. Fixed side and front WebGPU camera renders across level, uphill, downhill, and traverse
//    at 5° and 10° (walk, turn, stop, reduced motion, unchanged airborne glider & aquatic shoaler).
import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  FRAME_UNIFORMS_WGSL,
  PASS_ORDER,
  type RenderPass,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { tierForAdapter } from '../testing/software-adapter.ts';
import { buildFaunaBatchFromItems, generateProceduralFaunaBatch } from './batch.ts';
import shader from './fauna.wgsl?raw';
import { buildAllFaunaMeshes } from './meshes.ts';
import { assembleModularFaunaMesh } from './modular/assemble.ts';
import { createSampleMorphologyGenome } from './modular/sample-genomes.ts';
import createFaunaPass, { type FaunaPass, flag } from './pass.ts';
import { decodeFaunaPlanRoll, encodeFaunaPlanRoll, projectFaunaOrientationInto } from './slope.ts';
import { FAUNA_LOD_COUNT, FAUNA_VERTEX_FLOATS } from './types.ts';

async function waitForPassInit(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for FaunaPass init');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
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

/**
 * Renders a flat or tilted reference ground plane `h(s, u) = baseH + gs * (s - baseS) + gu * (u - baseU)`
 * with reversed-Z depth so FaunaPass contact shadows blend onto the plane and any sole clipping shows.
 */
function slopedGroundPlanePass(
  origin: { readonly s: number; readonly u: number; readonly h: number },
  getSlope: () => readonly [number, number],
): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  let uniformBuf: GPUBuffer | null = null;
  let bindGroup: GPUBindGroup | null = null;
  let boundFrame: GPUBuffer | null = null;
  let layout: GPUBindGroupLayout | null = null;
  const planeData = new Float32Array(8);
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.14, g: 0.19, b: 0.26, a: 1 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  const depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthClearValue: 0,
    depthLoadOp: 'clear',
    depthStoreOp: 'store',
  };
  const passDesc: GPURenderPassDescriptor = {
    label: 'fauna-slope-plane',
    colorAttachments: [colorAttachment],
    depthStencilAttachment: depthAttachment,
  };

  return {
    name: 'slope-ground-plane',
    order: PASS_ORDER.terrain,
    async init(device) {
      layout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        ],
      });
      uniformBuf = device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          ${FRAME_UNIFORMS_WGSL}
          struct PlaneParams {
            // xy: origin offset relative to camera (ds0, du0), z: baseH - camH, w: halfExtentM
            center: vec4<f32>,
            // x: gs (dh/ds), y: gu (dh/du)
            slope: vec4<f32>,
          };
          @group(0) @binding(0) var<uniform> frame: FrameUniforms;
          @group(0) @binding(1) var<uniform> plane: PlaneParams;
          struct VOut {
            @builtin(position) pos: vec4<f32>,
            @location(0) uv: vec2<f32>,
          };
          @vertex fn vs(@builtin(vertex_index) idx: u32) -> VOut {
            let corners = array<vec2<f32>, 6>(
              vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(1.0, 1.0),
              vec2(-1.0, -1.0), vec2(1.0, 1.0), vec2(-1.0, 1.0),
            );
            let q = corners[idx];
            let ls = q.x * plane.center.w;
            let lu = q.y * plane.center.w;
            let dh = plane.slope.x * ls + plane.slope.y * lu;
            let camRel = vec3<f32>(
              plane.center.x + ls,
              plane.center.y + lu,
              plane.center.z + dh,
            );
            return VOut(frame.viewProj * vec4<f32>(camRel, 1.0), q);
          }
          @fragment fn fs(in: VOut) -> @location(0) vec4<f32> {
            let grid = fract(in.uv * 8.0);
            let line = step(0.95, grid.x) + step(0.95, grid.y);
            let base = vec3<f32>(0.24, 0.31, 0.21);
            return vec4<f32>(mix(base, base * 1.18, clamp(line, 0.0, 1.0)), 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
    },
    setRing() {},
    encode(ctx) {
      if (!pipeline || !uniformBuf || !layout) return;
      const [gs, gu] = getSlope();
      planeData[0] = origin.s - ctx.view.s;
      planeData[1] = origin.u - ctx.view.u;
      planeData[2] = origin.h - ctx.view.h;
      planeData[3] = 24;
      planeData[4] = gs;
      planeData[5] = gu;
      planeData[6] = 0;
      planeData[7] = 0;
      ctx.device.queue.writeBuffer(uniformBuf, 0, planeData);
      if (!bindGroup || boundFrame !== ctx.frameUniforms) {
        bindGroup = ctx.device.createBindGroup({
          layout,
          entries: [
            { binding: 0, resource: { buffer: ctx.frameUniforms } },
            { binding: 1, resource: { buffer: uniformBuf } },
          ],
        });
        boundFrame = ctx.frameUniforms;
      }
      colorAttachment.view = ctx.colorView;
      depthAttachment.view = ctx.depthView;
      const p = ctx.encoder.beginRenderPass(passDesc);
      p.setPipeline(pipeline);
      p.setBindGroup(0, bindGroup);
      p.draw(6);
      p.end();
    },
    destroy() {
      uniformBuf?.destroy();
      uniformBuf = null;
      pipeline = null;
      bindGroup = null;
      boundFrame = null;
      layout = null;
    },
  };
}

describe('fauna slope grounding (WebGPU, #6522)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('keeps production WGSL sole height error < 1% body length across all 3 LODs and aligns shadow on 0/5/10 deg planes during walk, turn, stop, and reduced motion', async (t) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return t.skip();
    const device = await adapter.requestDevice();

    try {
      const groundMotionFn = shader.slice(
        shader.indexOf('fn groundMotion('),
        shader.indexOf('fn animateLocalPos('),
      );
      const orientFns = shader.slice(
        shader.indexOf('fn faunaOrientVec('),
        shader.indexOf('@vertex'),
      );

      // Extract representative planted sole vertices (lowest z per limb part 1..4) from ALL 3 LODs
      // of BOTH the procedural grazer and modular amber-hollow grazer.
      const procAtlas = buildAllFaunaMeshes();
      const modMesh = assembleModularFaunaMesh(createSampleMorphologyGenome('grazer', 1230359982));
      const soleSamples: Array<{
        readonly label: string;
        readonly lod: number;
        readonly x: number;
        readonly y: number;
        readonly z: number;
        readonly part: number;
      }> = [];
      for (let lod = 0; lod < FAUNA_LOD_COUNT; lod++) {
        for (const [label, verts, indices, range] of [
          ['procedural', procAtlas.vertices, procAtlas.indices, procAtlas.lodRanges[0]?.[lod]],
          ['modular', modMesh.vertices, modMesh.indices, modMesh.lodRanges[lod]],
        ] as const) {
          if (!range) throw new Error(`missing range ${label} LOD${lod}`);
          const bestByPart = new Map<number, { x: number; y: number; z: number }>();
          for (let t = 0; t < range.indexCount; t++) {
            const vi = (indices[range.firstIndex + t] ?? 0) + range.baseVertex;
            const b = vi * FAUNA_VERTEX_FLOATS;
            const part = Math.round(verts[b + 7] ?? 0);
            if (part < 1 || part > 4) continue;
            const x = verts[b] ?? 0;
            const y = verts[b + 1] ?? 0;
            const z = verts[b + 2] ?? 0;
            const prev = bestByPart.get(part);
            if (!prev || z < prev.z) bestByPart.set(part, { x, y, z });
          }
          for (const [part, pt] of bestByPart) {
            soleSamples.push({ label, lod, x: pt.x, y: pt.y, z: pt.z, part });
          }
        }
      }
      expect(soleSamples.length).toBeGreaterThanOrEqual(24);

      const tan5 = Math.tan((5 * Math.PI) / 180);
      const tan10 = Math.tan((10 * Math.PI) / 180);
      const bodyLengthM = 1.56784575;
      const heightRatio = 0.72;
      const orientOut = new Float32Array(2);

      // Build GPU probe cases across level, uphill, downhill, traverse (5° & 10°),
      // walk (stance phase 0.1 & 0.45), turn (yaw sweep), stop (speed = 0), and reduced motion (mode = 0).
      interface ProbeCase {
        readonly gs: number;
        readonly gu: number;
        readonly yaw: number;
        readonly pitch: number;
        readonly roll: number;
        readonly gait: number;
        readonly speed: number;
        readonly mode: number;
        readonly x: number;
        readonly y: number;
        readonly z: number;
        readonly part: number;
        readonly isShadow: number;
      }
      const cases: ProbeCase[] = [];
      const planes = [
        { gs: 0, gu: 0, yaw: 0 }, // level
        { gs: tan5, gu: 0, yaw: 0 }, // uphill 5°
        { gs: tan10, gu: 0, yaw: 0 }, // uphill 10°
        { gs: tan5, gu: 0, yaw: Math.PI }, // downhill 5°
        { gs: tan10, gu: 0, yaw: Math.PI }, // downhill 10°
        { gs: tan5, gu: 0, yaw: Math.PI * 0.5 }, // traverse 5°
        { gs: tan10, gu: 0, yaw: Math.PI * 0.5 }, // traverse 10°
        { gs: tan10, gu: 0, yaw: -1.27 }, // mid-turn on 10° slope
      ] as const;

      const motions = [
        // walking: parts 1 & 4 planted at gait = 0.04 (cycle ~0.15 in [0, 0.56])
        { gait: (0.15 * Math.PI * 2) / 24, speed: 0.4, mode: 1, plantedParts: [1, 4] },
        // walking half-stride later: parts 2 & 3 planted
        { gait: (0.65 * Math.PI * 2) / 24, speed: 0.4, mode: 1, plantedParts: [2, 3] },
        // stopped: all 4 feet planted
        { gait: 0.3, speed: 0.0, mode: 1, plantedParts: [1, 2, 3, 4] },
        // reduced motion: all 4 feet planted even at non-zero speed
        { gait: 0.7, speed: 0.8, mode: 0, plantedParts: [1, 2, 3, 4] },
      ] as const;

      for (const pl of planes) {
        projectFaunaOrientationInto(0, pl.yaw, 0, pl.gs, pl.gu, orientOut);
        const pitch = Math.fround(orientOut[0] as number);
        const roll = decodeFaunaPlanRoll(
          Math.fround(encodeFaunaPlanRoll(0, orientOut[1] as number)),
        ).rollRad;

        for (const m of motions) {
          for (const s of soleSamples) {
            if (!(m.plantedParts as readonly number[]).includes(s.part)) continue;
            cases.push({
              gs: pl.gs,
              gu: pl.gu,
              yaw: pl.yaw,
              pitch,
              roll,
              gait: m.gait,
              speed: m.speed,
              mode: m.mode,
              x: s.x,
              y: s.y,
              z: s.z,
              part: s.part,
              isShadow: 0,
            });
          }
        }
        // Contact shadow quad corners (rx = 0.62 * L, ry = 0.36 * L, z = 0.06).
        for (const [qx, qy] of [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ] as const) {
          cases.push({
            gs: pl.gs,
            gu: pl.gu,
            yaw: pl.yaw,
            pitch,
            roll,
            gait: 0,
            speed: 0,
            mode: 1,
            x: qx * 0.62 * bodyLengthM,
            y: qy * 0.36 * bodyLengthM,
            z: 0.06,
            part: 0,
            isShadow: 1,
          });
        }
      }

      const strideFloats = 16;
      const inData = new Float32Array(cases.length * strideFloats);
      for (let i = 0; i < cases.length; i++) {
        const c = cases[i] as ProbeCase;
        const b = i * strideFloats;
        inData[b + 0] = c.x;
        inData[b + 1] = c.y;
        inData[b + 2] = c.z;
        inData[b + 3] = c.part;
        inData[b + 4] = c.yaw;
        inData[b + 5] = c.pitch;
        inData[b + 6] = c.roll;
        inData[b + 7] = c.gait;
        inData[b + 8] = c.speed;
        inData[b + 9] = c.mode;
        inData[b + 10] = c.gs;
        inData[b + 11] = c.gu;
        inData[b + 12] = c.isShadow;
        inData[b + 13] = bodyLengthM;
        inData[b + 14] = heightRatio;
      }

      const inBuf = device.createBuffer({
        size: inData.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const outBytes = cases.length * 16;
      const outBuf = device.createBuffer({
        size: outBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      });
      const readBuf = device.createBuffer({
        size: outBytes,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(inBuf, 0, inData);

      const mod = device.createShaderModule({
        code: /* wgsl */ `
          ${groundMotionFn}
          ${orientFns}
          struct CaseIn {
            posPart: vec4<f32>,
            orientGait: vec4<f32>,
            motionSlope: vec4<f32>,
            flagsScale: vec4<f32>,
          };
          @group(0) @binding(0) var<storage, read> inputs: array<CaseIn>;
          @group(0) @binding(1) var<storage, read_write> outputs: array<vec4<f32>>;
          @compute @workgroup_size(64) fn probe(@builtin(global_invocation_id) id: vec3<u32>) {
            let idx = id.x;
            if (idx >= arrayLength(&inputs)) { return; }
            let c = inputs[idx];
            let yaw = c.orientGait.x;
            let pitch = c.orientGait.y;
            let roll = c.orientGait.z;
            let gait = c.orientGait.w;
            let speed = c.motionSlope.x;
            let mode = c.motionSlope.y;
            let gs = c.motionSlope.z;
            let gu = c.motionSlope.w;
            let isShadow = c.flagsScale.x > 0.5;
            let bodyLen = c.flagsScale.y;
            let hRatio = c.flagsScale.z;

            var scaled: vec3<f32>;
            if (isShadow) {
              scaled = c.posPart.xyz;
            } else {
              let anim = groundMotion(c.posPart.xyz, i32(c.posPart.w + 0.5), 0, gait, speed, bodyLen, mode, 0.0);
              scaled = vec3<f32>(anim.x * bodyLen, anim.y * bodyLen, anim.z * bodyLen * hRatio);
            }
            let world = faunaOrientLocal(scaled, yaw, pitch, roll);
            let planeH = gs * world.x + gu * world.y;
            let errM = world.z - planeH;
            outputs[idx] = vec4<f32>(world, errM);
          }
        `,
      });
      const pipeline = await device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module: mod, entryPoint: 'probe' },
      });
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: inBuf } },
            { binding: 1, resource: { buffer: outBuf } },
          ],
        }),
      );
      pass.dispatchWorkgroups(Math.ceil(cases.length / 64));
      pass.end();
      enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, outBytes);
      device.queue.submit([enc.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);

      const results = new Float32Array(readBuf.getMappedRange());
      let maxSoleErrFrac = 0;
      let maxShadowClearanceErrM = 0;
      for (let i = 0; i < cases.length; i++) {
        const c = cases[i] as ProbeCase;
        const errM = results[i * 4 + 3] as number;
        if (c.isShadow) {
          const invN = 1 / Math.sqrt(1 + c.gs * c.gs + c.gu * c.gu);
          const perpDist = errM * invN;
          maxShadowClearanceErrM = Math.max(maxShadowClearanceErrM, Math.abs(perpDist - 0.06));
        } else {
          const frac = Math.abs(errM) / bodyLengthM;
          if (frac > maxSoleErrFrac) maxSoleErrFrac = frac;
        }
      }
      readBuf.unmap();
      inBuf.destroy();
      outBuf.destroy();
      readBuf.destroy();

      console.log(
        `[fauna-slope #6522] WebGPU probe (${cases.length} cases across LOD0/1/2, 0/5/10 deg): maxSoleErr=${(maxSoleErrFrac * 100).toFixed(4)}% bodyLength (<1%), maxShadowClearanceErr=${maxShadowClearanceErrM.toFixed(6)} m`,
      );
      expect(maxSoleErrFrac).toBeLessThan(0.01);
      expect(maxShadowClearanceErrM).toBeLessThan(5e-4);
    } finally {
      device.destroy();
    }
  });

  it('captures fixed side and front WebGPU views across level, uphill, downhill, and traverse (5° & 10°) during walk, turn, stop, and reduced motion with unchanged glider/shoaler', async (t) => {
    if (!navigator.gpu) return t.skip();
    const ring = debugRing();
    const view = new FakeView();
    const origin = { s: 100, u: 0, h: 10 };
    let activeSlope: readonly [number, number] = [0, 0];
    const errors: string[] = [];

    const faunaPass = createFaunaPass() as FaunaPass;
    const r = new Renderer({
      size: { width: 256, height: 144 },
      flags: new Set([flag]),
      quality: 'high',
      passes: [
        {
          id: 'plane',
          module: { default: () => slopedGroundPlanePass(origin, () => activeSlope) },
        },
        { id: 'fauna', module: { default: () => faunaPass, flag } },
      ],
      view,
      input: null,
      onFatal: (m) => errors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('fauna'));

    const tan5 = Math.tan((5 * Math.PI) / 180);
    const tan10 = Math.tan((10 * Math.PI) / 180);
    const grazerGenome = createSampleMorphologyGenome('grazer', 1230359982);
    const bodyLengthM = 1.6;

    const makeGrazerBatch = (gs: number, gu: number, yaw: number, gait: number, speed: number) => {
      const base = buildFaunaBatchFromItems('slope-view', [
        {
          ts0: 0,
          s: origin.s,
          u: origin.u,
          h: origin.h,
          yawRad: yaw,
          groundSlopeS: gs,
          groundSlopeU: gu,
          speedMps: speed,
          bodyPlan: 'grazer',
          bodyLengthM,
          shoulderHeightM: bodyLengthM * 0.72,
        },
      ]);
      const { phaseOffset: _omit, ...live } = base;
      return {
        ...live,
        gaitPhase: new Float32Array([gait]),
        species: live.species.map((sp) => ({ ...sp, morphology: grazerGenome })),
      };
    };

    // Fixed side camera looks along -u (from u = +3.8 m toward origin) so +s runs right-to-left.
    const setSideCamera = (timeS: number) =>
      view.set(
        {
          ts0: 0,
          s: origin.s,
          u: origin.u + 3.8,
          h: origin.h + 1.0,
          yaw: -Math.PI * 0.5,
          pitch: -0.14,
          fovRad: 0.9,
          timeS,
        },
        true,
      );

    // Fixed front camera looks along -s (from s = +3.8 m toward origin) so +u cross-slope tilt is head-on.
    const setFrontCamera = (timeS: number) =>
      view.set(
        {
          ts0: 0,
          s: origin.s + 3.8,
          u: origin.u,
          h: origin.h + 1.0,
          yaw: Math.PI,
          pitch: -0.14,
          fovRad: 0.9,
          timeS,
        },
        true,
      );

    // 1. Level baseline (side & front).
    activeSlope = [0, 0];
    faunaPass.setFaunaBatch(makeGrazerBatch(0, 0, 0, 0.1, 1.1));
    setSideCamera(0);
    const levelSide = (await captureFrame(r)).rgba.slice();
    const baseDraws = faunaPass.stats.lastDrawCalls;
    expect(baseDraws).toBe(2); // 1 contact shadow + 1 modular grazer body (0 extra draws!)
    setFrontCamera(0);
    const levelFront = (await captureFrame(r)).rgba.slice();

    // 2. Uphill 5° & 10°, downhill 5° & 10°, traverse 5° & 10° (walk, turn, stop) across side & front views.
    for (const [deg, slope] of [
      [5, tan5],
      [10, tan10],
    ] as const) {
      // Uphill (+s slope, yaw = 0): walking -> turning -> stopped.
      activeSlope = [slope, 0];
      faunaPass.setFaunaBatch(makeGrazerBatch(slope, 0, 0, 0.2, 1.1));
      setSideCamera(0.2);
      const upWalkSide = (await captureFrame(r)).rgba.slice();
      expect(faunaPass.stats.lastDrawCalls).toBe(baseDraws);
      expect(diffPixels(levelSide, upWalkSide), `uphill ${deg}° side vs level`).toBeGreaterThan(20);

      // Turn mid-slope and stop.
      faunaPass.setFaunaBatch(makeGrazerBatch(slope, 0, -0.8, 0.4, 1.1));
      setSideCamera(0.4);
      const upTurnSide = (await captureFrame(r)).rgba.slice();
      expect(diffPixels(upWalkSide, upTurnSide), `uphill ${deg}° turn`).toBeGreaterThan(15);

      faunaPass.setFaunaBatch(makeGrazerBatch(slope, 0, -0.8, 0.4, 0));
      setSideCamera(0.6);
      const upStopSide = (await captureFrame(r)).rgba.slice();
      expect(diffPixels(upTurnSide, upStopSide), `uphill ${deg}° stop settle`).toBeGreaterThan(2);

      // Downhill (yaw = pi on +s slope).
      faunaPass.setFaunaBatch(makeGrazerBatch(slope, 0, Math.PI, 0.2, 1.1));
      setSideCamera(0.8);
      const downSide = (await captureFrame(r)).rgba.slice();
      expect(diffPixels(upWalkSide, downSide), `downhill ${deg}° vs uphill`).toBeGreaterThan(20);

      // Traverse (cross-slope along +u, animal facing +s -> pure roll visible in front camera!).
      activeSlope = [0, slope];
      faunaPass.setFaunaBatch(makeGrazerBatch(0, slope, 0, 0.2, 1.1));
      setFrontCamera(1.0);
      const travFront = (await captureFrame(r)).rgba.slice();
      expect(faunaPass.stats.lastDrawCalls).toBe(baseDraws);
      expect(diffPixels(levelFront, travFront), `traverse ${deg}° front vs level`).toBeGreaterThan(
        20,
      );
    }

    // 3. Reduced motion freezes motion on a 10° slope identically across timestamps.
    activeSlope = [tan10, 0];
    faunaPass.setReducedMotion(true);
    faunaPass.setFaunaBatch(makeGrazerBatch(tan10, 0, 0, 0.25, 1.4));
    setSideCamera(2.0);
    const rmA = (await captureFrame(r)).rgba.slice();
    setSideCamera(22.0);
    const rmB = (await captureFrame(r)).rgba.slice();
    expect(diffPixels(rmA, rmB)).toBe(0);
    faunaPass.setReducedMotion(false);

    // 4. Airborne glider & aquatic shoaler remain strictly unchanged when slope arrays are supplied.
    activeSlope = [0, 0];
    setSideCamera(3.0);
    const airWaterFlat = buildFaunaBatchFromItems('air-water-flat', [
      {
        ts0: 0,
        s: origin.s - 0.6,
        u: origin.u,
        h: origin.h + 1.2,
        yawRad: 0.2,
        pitchRad: 0.1,
        speedMps: 9,
        bodyPlan: 'glider',
        bodyLengthM: 1.8,
      },
      {
        ts0: 0,
        s: origin.s + 0.6,
        u: origin.u,
        h: origin.h + 0.6,
        yawRad: -0.2,
        speedMps: 4,
        bodyPlan: 'shoaler',
        bodyLengthM: 1.5,
      },
    ]);
    faunaPass.setFaunaBatch(airWaterFlat);
    const awBefore = (await captureFrame(r)).rgba.slice();
    faunaPass.setFaunaBatch({
      ...airWaterFlat,
      groundSlopeS: new Float32Array([tan10, -tan10]),
      groundSlopeU: new Float32Array([-tan10, tan10]),
    });
    const awAfter = (await captureFrame(r)).rgba.slice();
    expect(diffPixels(awBefore, awAfter)).toBe(0);
    expect(errors).toEqual([]);
  });

  it('compares flat vs sloped 192-creature dense herd time on Low and High tiers with zero extra draws or validation errors', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();

    const hasTimestamps = adapter.features.has('timestamp-query');
    const requiredFeatures: GPUFeatureName[] = [];
    if (hasTimestamps) requiredFeatures.push('timestamp-query');
    if (adapter.features.has('shader-f16')) requiredFeatures.push('shader-f16');
    const device = await adapter.requestDevice(
      requiredFeatures.length > 0 ? { requiredFeatures } : {},
    );
    const ring = debugRing();
    const pass = createFaunaPass() as FaunaPass;
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const uniformWriter = new FrameUniformWriter();
    const toCamera = new Float64Array([0, 0, 3.0]);
    const querySet = hasTimestamps ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
    const resolveBuf = hasTimestamps
      ? device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        })
      : null;
    const readBuf = hasTimestamps
      ? device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        })
      : null;

    try {
      device.pushErrorScope('validation');
      await pass.init(device, ring);
      pass.setRing(ring);
      const adapterTier = tierForAdapter(adapter);
      const tan10 = Math.tan((10 * Math.PI) / 180);
      const tan5 = Math.tan((5 * Math.PI) / 180);

      for (const tier of [
        {
          label: 'low-dense',
          quality: 'low' as const,
          width: adapterTier.laptop.width,
          height: adapterTier.laptop.height,
          frames: adapterTier.software ? 2 : 16,
        },
        {
          label: 'high-dense',
          quality: 'high' as const,
          width: adapterTier.hero.width,
          height: adapterTier.hero.height,
          frames: adapterTier.software ? 2 : 16,
        },
      ] as const) {
        const colorTex = device.createTexture({
          size: [tier.width, tier.height],
          format: SCENE_COLOR_FORMAT,
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const depthTex = device.createTexture({
          size: [tier.width, tier.height],
          format: SCENE_DEPTH_FORMAT,
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const colorView = colorTex.createView();
        const depthView = depthTex.createView();
        try {
          const base = generateProceduralFaunaBatch(
            ring,
            'dense-slope',
            { ts0: 0, s: 130, u: 0, h: 2.5 },
            192,
            14,
          );
          const { phaseOffset, ...live } = base;
          const flatBatch = { ...live, gaitPhase: phaseOffset ?? new Float32Array(192) };
          const slopeS = new Float32Array(192);
          const slopeU = new Float32Array(192);
          for (let i = 0; i < 192; i++) {
            slopeS[i] = i % 2 === 0 ? tan10 : -tan5;
            slopeU[i] = i % 3 === 0 ? tan5 : -tan10 * 0.5;
          }
          const slopedBatch = { ...flatBatch, groundSlopeS: slopeS, groundSlopeU: slopeU };

          const runVariant = async (variant: 'flat' | 'sloped', batch: typeof flatBatch) => {
            pass.setFaunaBatch(batch);
            const samplesMs: number[] = [];
            for (let f = 0; f < tier.frames; f++) {
              const viewState = emptyViewState();
              viewState.s = 100;
              viewState.h = 3.0;
              viewState.pitch = -0.06;
              viewState.fovRad = 1.1;
              viewState.timeS = f * (1 / 60);
              const uData = uniformWriter.write({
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
                uData.buffer,
                uData.byteOffset,
                FRAME_UNIFORMS_BYTES,
              );
              const encoder = device.createCommandEncoder();
              encoder
                .beginRenderPass({
                  colorAttachments: [
                    {
                      view: colorView,
                      clearValue: { r: 0.08, g: 0.11, b: 0.15, a: 1 },
                      loadOp: 'clear',
                      storeOp: 'store',
                    },
                  ],
                  depthStencilAttachment: {
                    view: depthView,
                    depthClearValue: 0,
                    depthLoadOp: 'clear',
                    depthStoreOp: 'store',
                  },
                })
                .end();
              let injected = false;
              const timedEncoder = new Proxy(encoder, {
                get(target, prop) {
                  if (prop === 'beginRenderPass') {
                    return (desc: GPURenderPassDescriptor) => {
                      if (querySet && !injected) {
                        injected = true;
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
                origin: { absS: 100, u: 0, h: 0 },
                ring,
                timeS: viewState.timeS,
                dtS: 1 / 60,
                quality: tier.quality,
                width: tier.width,
                height: tier.height,
              };
              pass.encode(ctx);
              if (querySet && resolveBuf && readBuf && injected && f >= 4) {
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
            samplesMs.sort((a, b) => a - b);
            const p50 =
              samplesMs.length > 0 ? (samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0) : -1;
            console.log(
              `[fauna-slope #6522] ${tier.label} ${variant} (${tier.width}x${tier.height}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): gpu_p50=${p50 >= 0 ? `${p50.toFixed(4)} ms` : 'unsupported'}`,
            );
            return { visible: pass.stats.lastVisibleCount, calls: pass.stats.lastDrawCalls };
          };

          const flatRes = await runVariant('flat', flatBatch);
          const slopedRes = await runVariant('sloped', slopedBatch);
          expect(flatRes.visible).toBe(192);
          expect(slopedRes.visible).toBe(192);
          expect(slopedRes.calls).toBe(flatRes.calls);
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
});
