// Close-up fauna visual inspection turntable workbench (`workbench/fauna.html`, #5227).
// Renders all 5 body plans (`grazer`, `glider`, `shoaler`, `burrower`, `construct`) on a flat
// `h = 0` metric turntable stage with orbit, zoom, sun/twilight angle, gait speed, and LOD0/1/2
// selector, plus deterministic URL query presets for repeatable Metal 3 close-up captures.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { buildFaunaBatchFromItems, generateProceduralFaunaBatch } from '../src/fauna/batch.ts';
import createFaunaPass, { type FaunaPass, flag as faunaFlag } from '../src/fauna/pass.ts';
import { FAUNA_BODY_PLANS, type FaunaBodyPlan, type FaunaRenderItem } from '../src/fauna/types.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../src/frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../src/frame/targets.ts';
import { captureFrame } from '../src/frame/testing.ts';
import { skyPresetById } from '../src/sky/presets.ts';
import { startWorkbenchHost } from './_shared.ts';

export type FaunaWorkbenchPlan = FaunaBodyPlan | 'all' | 'herd';
export type FaunaWorkbenchLod = 'auto' | '0' | '1' | '2';

export interface FaunaWorkbenchControls {
  readonly planSel: HTMLSelectElement;
  readonly angleSel: HTMLSelectElement;
  readonly lightSel: HTMLSelectElement;
  readonly lodSel: HTMLSelectElement;
  readonly orbitEl: HTMLInputElement;
  readonly orbitOut: HTMLOutputElement;
  readonly distEl: HTMLInputElement;
  readonly distOut: HTMLOutputElement;
  readonly timeEl: HTMLInputElement;
  readonly timeOut: HTMLOutputElement;
  readonly gaitEl: HTMLInputElement;
  readonly gaitOut: HTMLOutputElement;
  readonly spinEl: HTMLInputElement;
}

export interface FaunaWorkbenchHandle {
  readonly ready: boolean;
  setPlan: (plan: FaunaWorkbenchPlan) => void;
  setOrbitDeg: (deg: number) => void;
  setElevDeg: (deg: number) => void;
  setDistM: (distM: number) => void;
  setTimeFrac: (t: number) => void;
  setGait: (speedScale: number) => void;
  setLod: (lod: FaunaWorkbenchLod) => void;
  setSpin: (enabled: boolean) => void;
  captureFrame: () => Promise<{ width: number; height: number; rgba: Uint8Array }>;
  stats: () => Record<string, unknown>;
  destroy: () => void;
}

interface PlanShowcaseSpec {
  readonly lengthM: number;
  readonly shoulderHeightM: number;
  readonly stageH: number;
  readonly targetH: number;
  readonly closeDistM: number;
  readonly baseSpeedMps: number;
  readonly lineupU: number;
}

const PLAN_SHOWCASE: Record<FaunaBodyPlan, PlanShowcaseSpec> = {
  grazer: {
    lengthM: 2.2,
    shoulderHeightM: 1.55,
    stageH: 0.0,
    targetH: 0.92,
    closeDistM: 3.4,
    baseSpeedMps: 2.4,
    lineupU: -5.6,
  },
  glider: {
    lengthM: 2.4,
    shoulderHeightM: 0.72,
    stageH: 1.35,
    targetH: 1.35,
    closeDistM: 3.8,
    baseSpeedMps: 9.0,
    lineupU: -2.8,
  },
  shoaler: {
    lengthM: 1.9,
    shoulderHeightM: 0.65,
    stageH: 0.95,
    targetH: 0.95,
    closeDistM: 3.1,
    baseSpeedMps: 4.5,
    lineupU: 0.0,
  },
  burrower: {
    lengthM: 1.75,
    shoulderHeightM: 0.78,
    stageH: 0.0,
    targetH: 0.44,
    closeDistM: 2.7,
    baseSpeedMps: 2.1,
    lineupU: 2.8,
  },
  construct: {
    lengthM: 2.0,
    shoulderHeightM: 1.45,
    stageH: 0.45,
    targetH: 1.15,
    closeDistM: 3.3,
    baseSpeedMps: 2.6,
    lineupU: 5.6,
  },
};

const ANGLE_PRESETS: Record<string, { readonly orbitDeg: number; readonly elevDeg: number }> = {
  front34: { orbitDeg: 35, elevDeg: 16 },
  side: { orbitDeg: 90, elevDeg: 10 },
  rear34: { orbitDeg: 145, elevDeg: 18 },
  top: { orbitDeg: 35, elevDeg: 55 },
};

const LIGHT_PRESETS: Record<string, number> = {
  noon: 0.48,
  morning: 0.36,
  golden: 0.29,
  twilight: 0.24,
};

const LOD_PROBE_DIST_M: Record<'0' | '1' | '2', number> = {
  '0': 12,
  '1': 55,
  '2': 110,
};

const TURNTABLE_STAGE_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct StageUniforms {
  originDelta: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> stage: StageUniforms;

struct VIn {
  @location(0) pos: vec3<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) worldSU: vec2<f32>,
};

@vertex
fn vs(in: VIn) -> VOut {
  var out: VOut;
  let relPos = in.pos + stage.originDelta.xyz - frame.originToCamera.xyz;
  out.pos = frame.viewProj * vec4<f32>(relPos, 1.0);
  out.worldSU = in.pos.xy;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let p = in.worldSU;
  let r = length(p);
  // Subtle metric 1 m grid + 0.5 m subgrid + turntable plinth ring so grounded z = 0 feet read clearly.
  let g1 = abs(fract(p + 0.5) - 0.5);
  let line1 = 1.0 - smoothstep(0.014, 0.032, min(g1.x, g1.y));
  let g5 = abs(fract(p * 0.2 + 0.5) - 0.5);
  let line5 = 1.0 - smoothstep(0.008, 0.02, min(g5.x, g5.y));
  let discMask = 1.0 - smoothstep(10.2, 10.6, r);
  let ringRim = (1.0 - smoothstep(0.06, 0.14, abs(r - 2.4))) * discMask;
  let plinth = mix(vec3<f32>(0.11, 0.135, 0.11), vec3<f32>(0.19, 0.205, 0.22), discMask);
  var albedo = mix(plinth, vec3<f32>(0.34, 0.37, 0.41), line1 * 0.45 * discMask);
  albedo = mix(albedo, vec3<f32>(0.48, 0.52, 0.56), max(line5 * 0.5, ringRim * 0.7));

  let sunDir = normalize(frame.sunDir.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let ndl = max(sunDir.z, 0.0);
  let sunLit = frame.sunColor.rgb * ndl * sunVis * 0.85;
  let skyLit = mix(vec3<f32>(0.04, 0.055, 0.09), vec3<f32>(0.24, 0.30, 0.38), sunVis) + vec3<f32>(0.025, 0.03, 0.04);
  let fade = 1.0 - smoothstep(26.0, 44.0, r);
  let horizonCol = mix(vec3<f32>(0.02, 0.03, 0.055), vec3<f32>(0.28, 0.36, 0.46), sunVis);
  let col = mix(horizonCol, albedo * (sunLit + skyLit), fade);
  return vec4<f32>(col, 1.0);
}
`;

function createTurntableStagePass(): RenderPass {
  let device: GPUDevice | null = null;
  let pipeline: GPURenderPipeline | null = null;
  let layout: GPUBindGroupLayout | null = null;
  let vertexBuf: GPUBuffer | null = null;
  let indexBuf: GPUBuffer | null = null;
  let uniformBuf: GPUBuffer | null = null;
  let bindGroup: GPUBindGroup | null = null;
  let boundFrameUniforms: GPUBuffer | null = null;
  const deltaData = new Float32Array(4);
  const colorAtt: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  const depthAtt: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  const passDesc: GPURenderPassDescriptor = {
    label: 'fauna-turntable-stage',
    colorAttachments: [colorAtt],
    depthStencilAttachment: depthAtt,
  };

  return {
    name: 'fauna-turntable-stage',
    order: PASS_ORDER.terrain,
    async init(dev: GPUDevice) {
      const extent = 48;
      const verts = new Float32Array([
        -extent,
        -extent,
        0,
        extent,
        -extent,
        0,
        extent,
        extent,
        0,
        -extent,
        extent,
        0,
      ]);
      const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);
      vertexBuf = dev.createBuffer({
        label: 'fauna-stage-vb',
        size: verts.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      dev.queue.writeBuffer(vertexBuf, 0, verts);
      indexBuf = dev.createBuffer({
        label: 'fauna-stage-ib',
        size: idx.byteLength,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      dev.queue.writeBuffer(indexBuf, 0, idx);
      uniformBuf = dev.createBuffer({
        label: 'fauna-stage-ub',
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      layout = dev.createBindGroupLayout({
        label: 'fauna-stage',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        ],
      });
      const mod = dev.createShaderModule({ label: 'fauna-stage', code: TURNTABLE_STAGE_WGSL });
      pipeline = await dev.createRenderPipelineAsync({
        label: 'fauna-stage',
        layout: dev.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: {
          module: mod,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: 12,
              attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
            },
          ],
        },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater-equal',
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      device = dev;
    },
    setRing() {},
    encode(ctx: FrameContext) {
      if (!device || !pipeline || !vertexBuf || !indexBuf || !uniformBuf || !layout) return;
      deltaData[0] = -ctx.origin.absS;
      deltaData[1] = -ctx.origin.u;
      deltaData[2] = -ctx.origin.h;
      deltaData[3] = 0;
      device.queue.writeBuffer(uniformBuf, 0, deltaData);

      if (!bindGroup || boundFrameUniforms !== ctx.frameUniforms) {
        bindGroup = device.createBindGroup({
          label: 'fauna-stage',
          layout,
          entries: [
            { binding: 0, resource: { buffer: ctx.frameUniforms } },
            { binding: 1, resource: { buffer: uniformBuf } },
          ],
        });
        boundFrameUniforms = ctx.frameUniforms;
      }

      const hifi = ctx as HifiFrameContext;
      const width = Math.floor(hifi.targets?.internalWidth ?? ctx.width);
      const height = Math.floor(hifi.targets?.internalHeight ?? ctx.height);
      const shared = hifi.sharedColorPass;
      if (shared) {
        const rp = shared.encoder;
        applySharedColorViewport(rp, width, height, ctx.width, ctx.height);
        rp.setPipeline(pipeline);
        rp.setBindGroup(0, bindGroup);
        rp.setVertexBuffer(0, vertexBuf);
        rp.setIndexBuffer(indexBuf, 'uint16');
        rp.drawIndexed(6);
      } else {
        colorAtt.view = ctx.colorView;
        depthAtt.view = ctx.depthView;
        const rp = ctx.encoder.beginRenderPass(passDesc);
        try {
          applySharedColorViewport(rp, width, height, ctx.width, ctx.height);
          rp.setPipeline(pipeline);
          rp.setBindGroup(0, bindGroup);
          rp.setVertexBuffer(0, vertexBuf);
          rp.setIndexBuffer(indexBuf, 'uint16');
          rp.drawIndexed(6);
        } finally {
          rp.end();
          colorAtt.view = undefined as unknown as GPUTextureView;
          depthAtt.view = undefined as unknown as GPUTextureView;
        }
      }
    },
    destroy() {
      vertexBuf?.destroy();
      indexBuf?.destroy();
      uniformBuf?.destroy();
      vertexBuf = null;
      indexBuf = null;
      uniformBuf = null;
      bindGroup = null;
      boundFrameUniforms = null;
      pipeline = null;
      layout = null;
      device = null;
    },
  };
}

function parsePlan(raw: string | null): FaunaWorkbenchPlan {
  if (raw === 'all' || raw === 'herd') return raw;
  if (raw && (FAUNA_BODY_PLANS as readonly string[]).includes(raw)) {
    return raw as FaunaBodyPlan;
  }
  return 'all';
}

function parseLod(raw: string | null): FaunaWorkbenchLod {
  return raw === '0' || raw === '1' || raw === '2' ? raw : 'auto';
}

function buildShowcaseItems(plan: FaunaBodyPlan | 'all', gaitScale: number): FaunaRenderItem[] {
  const plans: readonly FaunaBodyPlan[] = plan === 'all' ? FAUNA_BODY_PLANS : [plan];
  const items: FaunaRenderItem[] = [];
  for (let i = 0; i < plans.length; i++) {
    const bodyPlan = plans[i] as FaunaBodyPlan;
    const spec = PLAN_SHOWCASE[bodyPlan];
    items.push({
      ts0: 0,
      s: 0,
      u: plan === 'all' ? spec.lineupU : 0,
      h: spec.stageH,
      yawRad: plan === 'all' ? 0.42 : 0,
      pitchRad: 0,
      speedMps: spec.baseSpeedMps * gaitScale,
      phaseOffset: i * 1.15,
      bodyPlan,
      bodyLengthM: spec.lengthM,
      shoulderHeightM: spec.shoulderHeightM,
    });
  }
  return items;
}

export async function mountFaunaWorkbench(
  controls: FaunaWorkbenchControls,
  querySearch = location.search,
): Promise<FaunaWorkbenchHandle> {
  const params = new URLSearchParams(querySearch);
  const ring: RingSpec = skyPresetById('tuned').spec;
  const rk = computeRingKey(ring);
  const faunaPass = createFaunaPass() as FaunaPass & {
    setLodOverride?: (lod: 0 | 1 | 2 | null) => void;
  };
  const stagePass = createTurntableStagePass();

  let activePlan: FaunaWorkbenchPlan = parsePlan(params.get('plan'));
  const anglePreset = ANGLE_PRESETS[params.get('angle') ?? ''] ?? ANGLE_PRESETS.front34;
  let orbitDeg =
    params.has('orbit') && Number.isFinite(Number(params.get('orbit')))
      ? Number(params.get('orbit'))
      : (anglePreset?.orbitDeg ?? 35);
  let elevDeg =
    params.has('elev') && Number.isFinite(Number(params.get('elev')))
      ? Number(params.get('elev'))
      : (anglePreset?.elevDeg ?? 16);
  const defaultDistFor = (p: FaunaWorkbenchPlan): number =>
    p === 'all' ? 12.6 : p === 'herd' ? 18.0 : PLAN_SHOWCASE[p].closeDistM;
  let distM =
    params.has('dist') && Number.isFinite(Number(params.get('dist')))
      ? Math.max(1.2, Math.min(25, Number(params.get('dist'))))
      : defaultDistFor(activePlan);
  const lightParam = params.get('light');
  const initialTimeFrac =
    params.has('t') && Number.isFinite(Number(params.get('t')))
      ? Number(params.get('t'))
      : ((lightParam && lightParam in LIGHT_PRESETS ? LIGHT_PRESETS[lightParam] : 0.42) ?? 0.42);
  let gaitScale =
    params.has('gait') && Number.isFinite(Number(params.get('gait')))
      ? Math.max(0, Math.min(2.5, Number(params.get('gait'))))
      : 1.0;
  let activeLod: FaunaWorkbenchLod = parseLod(params.get('lod'));
  let spinEnabled =
    params.get('spin') === '1' || (!params.has('spin') && params.get('hud') !== '0');

  const BASE_FOV_RAD = 0.88;

  const syncBatch = (): void => {
    faunaPass.setReducedMotion(gaitScale <= 0.001);
    if (activePlan === 'herd') {
      const batch = generateProceduralFaunaBatch(ring, rk, { ts0: 0, s: 0, u: 0, h: 0 }, 128, 28);
      for (let i = 0; i < batch.count; i++) {
        const sp = batch.species[batch.speciesId[i] ?? 0];
        batch.h[i] =
          sp?.bodyPlan === 'glider'
            ? 3.0 + (i % 5) * 1.2
            : sp?.bodyPlan === 'shoaler'
              ? 1.0 + (i % 3) * 0.4
              : sp?.bodyPlan === 'construct'
                ? 0.6
                : 0.0;
        if (batch.speedMps) batch.speedMps[i] = (batch.speedMps[i] ?? 0) * gaitScale;
      }
      faunaPass.setFaunaBatch(batch);
    } else {
      faunaPass.setFaunaBatch(
        buildFaunaBatchFromItems(rk, buildShowcaseItems(activePlan, gaitScale)),
      );
    }
    if (typeof faunaPass.setLodOverride === 'function') {
      faunaPass.setLodOverride(activeLod === 'auto' ? null : (Number(activeLod) as 0 | 1 | 2));
    }
  };

  const applyCamera = (cam: {
    s: number;
    u: number;
    h: number;
    yaw: number;
    pitch: number;
    fovRad: number;
  }): void => {
    const targetH =
      activePlan === 'all' || activePlan === 'herd' ? 0.95 : PLAN_SHOWCASE[activePlan].targetH;
    const hasNativeLod = typeof faunaPass.setLodOverride === 'function';
    // When inspecting LOD0/1/2 on a distance-driven FaunaPass, pull the camera to the target LOD
    // band while tightening FOV proportionally so the creature stays the same size on screen.
    const effectiveDist =
      !hasNativeLod && activeLod !== 'auto' ? Math.max(distM, LOD_PROBE_DIST_M[activeLod]) : distM;
    const fovRad =
      effectiveDist > distM
        ? 2 * Math.atan((Math.tan(BASE_FOV_RAD / 2) * distM) / effectiveDist)
        : BASE_FOV_RAD;
    const az = (orbitDeg * Math.PI) / 180;
    const el = (Math.max(2, Math.min(75, elevDeg)) * Math.PI) / 180;
    const horiz = effectiveDist * Math.cos(el);
    cam.s = horiz * Math.cos(az);
    cam.u = horiz * Math.sin(az);
    cam.h = targetH + effectiveDist * Math.sin(el);
    cam.yaw = Math.atan2(-cam.u, -cam.s);
    cam.pitch = Math.atan2(targetH - cam.h, Math.max(1e-4, horiz));
    cam.fovRad = fovRad;
  };

  const initialCamera = { s: 4, u: 2, h: 1.8, yaw: Math.PI, pitch: -0.2, fovRad: BASE_FOV_RAD };
  applyCamera(initialCamera);
  syncBatch();

  const host = await startWorkbenchHost({
    id: 'fauna',
    ring,
    initialCamera,
    initialTimeFrac,
    enableTerrain: false,
    enableAtmosphere: true,
    flags: [faunaFlag],
    extraPasses: [
      { id: 'fauna-turntable-stage', module: { default: () => stagePass } },
      { id: 'fauna', module: { default: () => faunaPass, flag: faunaFlag } },
    ],
    onTick({ dtS, camera }) {
      if (spinEnabled) {
        orbitDeg = (orbitDeg + dtS * 22) % 360;
        controls.orbitEl.value = String(Math.round(orbitDeg));
        controls.orbitOut.textContent = `${Math.round(orbitDeg)}°`;
      }
      applyCamera(camera);
    },
    formatExtraStats() {
      const s = faunaPass.stats;
      return [
        `plan: ${activePlan}  lod: ${activeLod}  gait: ${gaitScale.toFixed(2)}x`,
        `orbit: ${Math.round(orbitDeg)}°  elev: ${Math.round(elevDeg)}°  dist: ${distM.toFixed(1)} m`,
        `fauna: visible=${s.lastVisibleCount} draws=${s.lastDrawCalls} coalesced=${s.lastCoalesced}`,
      ].join('\n');
    },
  });

  const syncControlReadouts = (): void => {
    controls.planSel.value = activePlan;
    controls.lodSel.value = activeLod;
    controls.orbitEl.value = String(Math.round(((orbitDeg % 360) + 360) % 360));
    controls.orbitOut.textContent = `${Math.round(orbitDeg)}°`;
    controls.distEl.value = distM.toFixed(1);
    controls.distOut.textContent = `${distM.toFixed(1)} m`;
    controls.timeEl.value = initialTimeFrac.toFixed(2);
    controls.timeOut.textContent = initialTimeFrac.toFixed(2);
    controls.gaitEl.value = gaitScale.toFixed(2);
    controls.gaitOut.textContent = `${gaitScale.toFixed(2)}x`;
    controls.spinEl.checked = spinEnabled;
  };
  syncControlReadouts();

  const setPlan = (plan: FaunaWorkbenchPlan): void => {
    activePlan = plan;
    distM = defaultDistFor(plan);
    controls.planSel.value = plan;
    controls.distEl.value = distM.toFixed(1);
    controls.distOut.textContent = `${distM.toFixed(1)} m`;
    syncBatch();
    applyCamera(host.camera);
  };
  const setOrbitDeg = (deg: number): void => {
    if (!Number.isFinite(deg)) return;
    orbitDeg = ((deg % 360) + 360) % 360;
    controls.orbitEl.value = String(Math.round(orbitDeg));
    controls.orbitOut.textContent = `${Math.round(orbitDeg)}°`;
    applyCamera(host.camera);
  };
  const setElevDeg = (deg: number): void => {
    if (!Number.isFinite(deg)) return;
    elevDeg = Math.max(2, Math.min(75, deg));
    applyCamera(host.camera);
  };
  const setDistM = (d: number): void => {
    if (!Number.isFinite(d)) return;
    distM = Math.max(1.2, Math.min(25, d));
    controls.distEl.value = distM.toFixed(1);
    controls.distOut.textContent = `${distM.toFixed(1)} m`;
    applyCamera(host.camera);
  };
  const setTimeFrac = (t: number): void => {
    if (!Number.isFinite(t)) return;
    const clamped = Math.max(0, Math.min(1, t));
    host.handle.setTimeFrac(clamped);
    controls.timeEl.value = clamped.toFixed(2);
    controls.timeOut.textContent = clamped.toFixed(2);
  };
  const setGait = (speedScale: number): void => {
    if (!Number.isFinite(speedScale)) return;
    gaitScale = Math.max(0, Math.min(2.5, speedScale));
    controls.gaitEl.value = gaitScale.toFixed(2);
    controls.gaitOut.textContent = `${gaitScale.toFixed(2)}x`;
    syncBatch();
  };
  const setLod = (lod: FaunaWorkbenchLod): void => {
    activeLod = lod;
    controls.lodSel.value = lod;
    syncBatch();
    applyCamera(host.camera);
  };
  const setSpin = (enabled: boolean): void => {
    spinEnabled = Boolean(enabled);
    controls.spinEl.checked = spinEnabled;
  };

  controls.planSel.addEventListener('change', () => setPlan(parsePlan(controls.planSel.value)));
  controls.angleSel.addEventListener('change', () => {
    const preset = ANGLE_PRESETS[controls.angleSel.value];
    if (preset) {
      setSpin(false);
      setOrbitDeg(preset.orbitDeg);
      setElevDeg(preset.elevDeg);
    }
  });
  controls.lightSel.addEventListener('change', () => {
    const t = LIGHT_PRESETS[controls.lightSel.value];
    if (t !== undefined) setTimeFrac(t);
  });
  controls.lodSel.addEventListener('change', () => setLod(parseLod(controls.lodSel.value)));
  controls.orbitEl.addEventListener('input', () => {
    setSpin(false);
    setOrbitDeg(Number(controls.orbitEl.value));
  });
  controls.distEl.addEventListener('input', () => setDistM(Number(controls.distEl.value)));
  controls.timeEl.addEventListener('input', () => setTimeFrac(Number(controls.timeEl.value)));
  controls.gaitEl.addEventListener('input', () => setGait(Number(controls.gaitEl.value)));
  controls.spinEl.addEventListener('change', () => setSpin(controls.spinEl.checked));

  return {
    get ready() {
      return host.handle.ready;
    },
    setPlan,
    setOrbitDeg,
    setElevDeg,
    setDistM,
    setTimeFrac,
    setGait,
    setLod,
    setSpin,
    captureFrame: () => captureFrame(host.renderer),
    stats: () => ({
      ...host.handle.stats(),
      plan: activePlan,
      lod: activeLod,
      gait: gaitScale,
      orbitDeg,
      elevDeg,
      distM,
      fauna: { ...faunaPass.stats },
    }),
    destroy: () => host.handle.destroy(),
  };
}
