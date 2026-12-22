// render-compat-depth-copy (#7358) against real (or software) WebGPU: the r32float copy
// holds exactly the depth it came from, and a shader built with `sceneDepthWgsl` reads the
// same values on a full device (depth texture) and on a compatibility device (the copy).
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { registerDeviceFeatureLevel } from '../device/device.ts';
import { deviceFeatureLevel, type FeatureLevel } from '../device/feature-level.ts';
import { DepthCopyPass } from './depth-copy.ts';
import { sceneDepthLayoutEntry, sceneDepthView } from './scene-depth.ts';
import { registerSceneDepthCompat, sceneDepthWgsl } from './scene-depth-compat.ts';

// What `createGpu` does on a compatibility device.
registerSceneDepthCompat();

const W = 67; // not a multiple of 64: rows need padding
const H = 9;

async function device(level: FeatureLevel): Promise<GPUDevice | null> {
  const adapter = await navigator.gpu?.requestAdapter({
    featureLevel: level,
  } as GPURequestAdapterOptions);
  if (!adapter) return null;
  const d = await adapter.requestDevice();
  const actual = deviceFeatureLevel(level, d.features, d.limits);
  if (actual !== level) {
    d.destroy();
    return null;
  }
  registerDeviceFeatureLevel(d, level);
  return d;
}

/** A depth32float target with a slanted triangle drawn into it (depth varies per pixel). */
function drawDepth(d: GPUDevice) {
  const depth = d.createTexture({
    size: { width: W, height: H },
    format: 'depth32float',
    usage:
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.COPY_SRC |
      GPUTextureUsage.TEXTURE_BINDING,
  });
  const module = d.createShaderModule({
    code: `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  var p = array<vec3<f32>, 3>(vec3(-1.0, -1.0, 0.1), vec3(3.0, -1.0, 0.9), vec3(-1.0, 3.0, 0.5));
  return vec4<f32>(p[i], 1.0);
}`,
  });
  const pipeline = d.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    primitive: { topology: 'triangle-list' },
  });
  const enc = d.createCommandEncoder();
  const pass = enc.beginRenderPass({
    colorAttachments: [],
    depthStencilAttachment: {
      view: depth.createView(),
      depthClearValue: 0,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
    },
  });
  pass.setPipeline(pipeline);
  pass.draw(3);
  pass.end();
  d.queue.submit([enc.finish()]);
  return depth;
}

/** Reads every pixel of `tex` (depth32float depth aspect or r32float) as floats. */
async function readFloats(d: GPUDevice, tex: GPUTexture, depthAspect: boolean): Promise<number[]> {
  const bpr = 512;
  const buf = d.createBuffer({
    size: bpr * H,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = d.createCommandEncoder();
  enc.copyTextureToBuffer(
    { texture: tex, ...(depthAspect ? { aspect: 'depth-only' as const } : {}) },
    { buffer: buf, bytesPerRow: bpr },
    { width: W, height: H },
  );
  d.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const all = new Float32Array(buf.getMappedRange().slice(0));
  buf.destroy();
  const out: number[] = [];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) out.push(all[y * (bpr / 4) + x] ?? Number.NaN);
  return out;
}

/** Reads scene depth through `sceneDepthWgsl` in a compute shader, into floats. */
async function readThroughHelper(d: GPUDevice, level: FeatureLevel, view: GPUTextureView) {
  const code = `${sceneDepthWgsl(level)}
@group(0) @binding(0) var sceneDepthTex: SceneDepthTexture;
@group(0) @binding(1) var<storage, read_write> outv: array<f32>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  outv[id.y * ${W}u + id.x] = sceneDepthLoad(sceneDepthTex, vec2<i32>(id.xy));
}`;
  const layout = d.createBindGroupLayout({
    entries: [
      sceneDepthLayoutEntry(d, 0, GPUShaderStage.COMPUTE),
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const pipeline = d.createComputePipeline({
    layout: d.createPipelineLayout({ bindGroupLayouts: [layout] }),
    compute: { module: d.createShaderModule({ code }), entryPoint: 'main' },
  });
  const out = d.createBuffer({
    size: W * H * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const read = d.createBuffer({
    size: W * H * 4,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const bg = d.createBindGroup({
    layout,
    entries: [
      { binding: 0, resource: view },
      { binding: 1, resource: { buffer: out } },
    ],
  });
  const enc = d.createCommandEncoder();
  const cp = enc.beginComputePass();
  cp.setPipeline(pipeline);
  cp.setBindGroup(0, bg);
  cp.dispatchWorkgroups(W, H);
  cp.end();
  enc.copyBufferToBuffer(out, 0, read, 0, W * H * 4);
  d.queue.submit([enc.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  const v = [...new Float32Array(read.getMappedRange().slice(0))];
  out.destroy();
  read.destroy();
  return v;
}

async function runCopy(
  d: GPUDevice,
  pass: DepthCopyPass,
  depth: GPUTexture,
  depthView: GPUTextureView,
) {
  const enc = d.createCommandEncoder();
  pass.encode({
    device: d,
    encoder: enc,
    depthView,
    width: W,
    height: H,
    targets: { sceneDepthTexture: depth },
  } as never);
  d.queue.submit([enc.finish()]);
  await d.queue.onSubmittedWorkDone();
}

describe('DepthCopyPass on a GPU', () => {
  it('the copy matches the depth texture to float precision (full device, forced)', async (t) => {
    const d = await device('core');
    if (!d) return t.skip();
    const errors: string[] = [];
    d.addEventListener('uncapturederror', (e) =>
      errors.push((e as GPUUncapturedErrorEvent).error.message),
    );
    const depth = drawDepth(d);
    const depthView = depth.createView();
    const pass = new DepthCopyPass({ force: true });
    await pass.init(d, debugRing());
    await runCopy(d, pass, depth, depthView);
    const want = await readFloats(d, depth, true);
    const got = await readFloats(d, pass.texture as GPUTexture, false);
    expect(new Set(want.map((v) => v.toFixed(3))).size).toBeGreaterThan(10);
    expect(got).toEqual(want);
    // Unforced, a full device binds the depth texture itself, and the helper reads it.
    expect(sceneDepthView(d, depthView)).toBe(depthView);
    expect(await readThroughHelper(d, 'core', depthView)).toEqual(want);
    expect(errors).toEqual([]);
    pass.destroy();
    d.destroy();
  });

  it('on a compatibility device the pass copies and the helper reads the copy with no errors', async (t) => {
    const d = await device('compatibility');
    if (!d) return t.skip();
    const errors: string[] = [];
    d.addEventListener('uncapturederror', (e) =>
      errors.push((e as GPUUncapturedErrorEvent).error.message),
    );
    const depth = drawDepth(d);
    const depthView = depth.createView();
    const pass = new DepthCopyPass();
    await pass.init(d, debugRing());
    expect(pass.active).toBe(true);
    await runCopy(d, pass, depth, depthView);
    const want = await readFloats(d, depth, true);
    const view = sceneDepthView(d, depthView);
    expect(view).not.toBe(depthView);
    expect(await readThroughHelper(d, 'compatibility', view)).toEqual(want);
    expect(errors).toEqual([]);
    pass.destroy();
    d.destroy();
  });
});
