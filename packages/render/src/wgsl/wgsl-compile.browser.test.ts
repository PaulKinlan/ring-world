// WebGPU shader compilation smoke test (#187, #165):
// Verifies that every shared WGSL snippet in packages/render/src/wgsl/ AND every live M1
// pass shader (tonemap, debug-grid, sky, terrain) compiles with zero errors and builds a
// real GPURenderPipeline on the active adapter (catches Apple Metal 3 MTLCompiler crashes).
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DEBUG_GRID_WGSL } from '../debug/pass.ts';
import { createGpu } from '../device/device.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { TONEMAP_WGSL } from '../frame/tonemap.ts';
import { SKY_SHADER_WGSL } from '../sky/pass.ts';
import { GRID_VERTEX_STRIDE_BYTES } from '../terrain/mesh.ts';
import terrainBodyWgsl from '../terrain/terrain.wgsl?raw';
import { OCEAN_SURFACE_WGSL } from '../water/ocean-surface.ts';
import {
  CYLINDER_MATH_WGSL,
  composeWgsl,
  DEPTH_RECONSTRUCT_WGSL,
  OCTAHEDRAL_WGSL,
} from './index.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function assertModuleCompiles(device: GPUDevice, label: string, code: string) {
  const module = device.createShaderModule({ label, code });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === 'error');
  expect(errors, `${label} WGSL errors: ${errors.map((e) => e.message).join('; ')}`).toEqual([]);
  return module;
}

describe('WGSL compile smoke (WebGPU)', () => {
  it('compiles shared WGSL snippets and builds all live M1 render pipelines without errors', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    const { device } = gpu;

    // 1. Composed shared WGSL snippets exercised in a real render pipeline.
    const snippetShader = composeWgsl(
      FRAME_UNIFORMS_WGSL,
      OCTAHEDRAL_WGSL,
      CYLINDER_MATH_WGSL,
      DEPTH_RECONSTRUCT_WGSL,
      /* wgsl */ `
@group(0) @binding(0) var<uniform> frame: FrameUniforms;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  let pos = cylinderCamRelPos(p.x * 100.0, p.y * 100.0, 0.0, frame.cameraRing.z, frame.ring.x);
  return frame.viewProj * vec4<f32>(pos, 1.0);
}

@fragment
fn fs(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  let ray = viewRayFromFragPos(fragPos.xy, frame.viewport.zw, frame.invViewProj);
  let rotN = cylinderRotateNormal(ray, 50.0, frame.ring.x);
  let enc = octEncode(normalize(rotN));
  let dec = octDecode(enc);
  let lin = linearDepthFromReversedZ(0.01);
  return vec4<f32>(dec * clamp(lin * 0.001, 0.0, 1.0), 1.0);
}
`,
    );
    const snippetMod = await assertModuleCompiles(device, 'wgsl-snippets', snippetShader);
    await device.createRenderPipelineAsync({
      label: 'wgsl-snippets-smoke',
      layout: 'auto',
      vertex: { module: snippetMod, entryPoint: 'vs' },
      fragment: { module: snippetMod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
      primitive: { topology: 'triangle-list' },
    });

    // 2. ToneMap shader.
    const toneMod = await assertModuleCompiles(device, 'tonemap', TONEMAP_WGSL);
    await device.createRenderPipelineAsync({
      label: 'tonemap-smoke',
      layout: 'auto',
      vertex: { module: toneMod, entryPoint: 'vs' },
      fragment: { module: toneMod, entryPoint: 'fs', targets: [{ format: 'bgra8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });

    // 3. DebugGrid shader.
    const debugMod = await assertModuleCompiles(device, 'debug-grid', DEBUG_GRID_WGSL);
    await device.createRenderPipelineAsync({
      label: 'debug-grid-smoke',
      layout: 'auto',
      vertex: { module: debugMod, entryPoint: 'vs' },
      fragment: { module: debugMod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
      primitive: { topology: 'triangle-list' },
    });

    // 4. SkyPass shader (multi-call lightSampleAtVec4 — specifically exercises Apple Metal 3 #165).
    const skyMod = await assertModuleCompiles(device, 'sky', SKY_SHADER_WGSL);
    await device.createRenderPipelineAsync({
      label: 'sky-smoke',
      layout: 'auto',
      vertex: { module: skyMod, entryPoint: 'vs' },
      fragment: { module: skyMod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
      primitive: { topology: 'triangle-list' },
    });

    // 5. TerrainPass shader.
    const terrainMod = await assertModuleCompiles(
      device,
      'terrain',
      composeWgsl(FRAME_UNIFORMS_WGSL, OCTAHEDRAL_WGSL, OCEAN_SURFACE_WGSL, terrainBodyWgsl),
    );
    await device.createRenderPipelineAsync({
      label: 'terrain-smoke',
      layout: 'auto',
      vertex: {
        module: terrainMod,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: GRID_VERTEX_STRIDE_BYTES,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
          },
        ],
      },
      fragment: {
        module: terrainMod,
        entryPoint: 'fs',
        targets: [{ format: SCENE_COLOR_FORMAT }],
      },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
      primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'cw' },
    });
  }, 30_000);
});
