// WebGPU checks for the model material (#1103): the WGSL compiles, and a sphere drawn with
// modelSurface() under two conditions and two provinces gives images that differ and are not flat.
import { afterEach, describe, expect, it } from 'vitest';
import { createGpu } from '../../device/device.ts';
import { composeWgsl } from '../../wgsl/index.ts';
import { modelMaterialWgsl } from './material.wgsl.ts';
import { createModelMaterialPreview, type ModelMaterialPreview } from './preview.ts';
import {
  MODEL_MATERIAL_UNIFORM_BYTES,
  MODEL_MATERIAL_UNIFORM_FLOATS,
  writeModelMaterialUniforms,
} from './uniforms.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

const W = 96;
const H = 96;

function changedPixels(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d =
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
      Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
      Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    if (d > 6) n++;
  }
  return n;
}

/** Standard deviation of luma over the middle of the image, where the sphere is. */
function centreSpread(px: Uint8Array): number {
  const vals: number[] = [];
  for (let y = H * 0.3; y < H * 0.7; y++) {
    for (let x = W * 0.3; x < W * 0.7; x++) {
      const i = (Math.floor(y) * W + Math.floor(x)) * 4;
      vals.push(0.2126 * (px[i] ?? 0) + 0.7152 * (px[i + 1] ?? 0) + 0.0722 * (px[i + 2] ?? 0));
    }
  }
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  return Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
}

async function preview(): Promise<ModelMaterialPreview | undefined> {
  if (!(await navigator.gpu?.requestAdapter())) return undefined;
  const { device } = await createGpu();
  cleanups.push(() => device.destroy());
  const p = await createModelMaterialPreview(device);
  cleanups.push(() => p.destroy());
  return p;
}

describe('modelSurface on the GPU', () => {
  it('compiles and draws a sphere that differs by condition and by province', async (t) => {
    const p = await preview();
    if (!p) return t.skip();
    const draw = (condition: 'pristine' | 'wrecked', province: string) =>
      p.render({ cultureSeed: 7, condition, province }, { shape: 'sphere', width: W, height: H });

    const pristineMoss = await draw('pristine', 'redwold');
    const wreckedMoss = await draw('wrecked', 'redwold');
    const pristineSnow = await draw('pristine', 'blue-shelf');
    const wreckedSnow = await draw('wrecked', 'blue-shelf');
    const all = [pristineMoss, wreckedMoss, pristineSnow, wreckedSnow];

    for (const img of all) expect(centreSpread(img)).toBeGreaterThan(4);
    const minDiff = W * H * 0.03;
    expect(changedPixels(pristineMoss, wreckedMoss)).toBeGreaterThan(minDiff);
    expect(changedPixels(pristineSnow, wreckedSnow)).toBeGreaterThan(minDiff);
    expect(changedPixels(pristineMoss, pristineSnow)).toBeGreaterThan(minDiff);
    expect(changedPixels(wreckedMoss, wreckedSnow)).toBeGreaterThan(minDiff);
  });

  it('varies by culture and by instance seed', async (t) => {
    const p = await preview();
    if (!p) return t.skip();
    const base = { condition: 'weathered' as const, province: 'banded-reach' };
    const a = await p.render({ ...base, cultureSeed: 1 }, { shape: 'tower', width: W, height: H });
    const b = await p.render({ ...base, cultureSeed: 2 }, { shape: 'tower', width: W, height: H });
    const c = await p.render(
      { ...base, cultureSeed: 1 },
      { shape: 'tower', width: W, height: H, tintSeed: 0.9 },
    );
    expect(changedPixels(a, b)).toBeGreaterThan(W * H * 0.05);
    expect(changedPixels(a, c)).toBeGreaterThan(0);
  });
});

describe('per-model material names on the GPU', () => {
  it('renders the base names in order exactly as no names, and a remap differently', async (t) => {
    const p = await preview();
    if (!p) return t.skip();
    const params = { cultureSeed: 7, condition: 'weathered' as const, province: 'redwold' };
    const opts = { shape: 'tower' as const, width: W, height: H };
    const none = await p.render(params, opts);
    const base = await p.render(params, {
      ...opts,
      materials: ['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'marking', 'glass'],
    });
    const remap = await p.render(params, { ...opts, materials: ['stone', 'stone', 'stone'] });
    expect(changedPixels(none, base)).toBe(0);
    expect(changedPixels(none, remap)).toBeGreaterThan(W * H * 0.03);
  });

  it('compiles modelMaterialWgsl in shader-f16 and matches f32 across all 8 roles, conditions, and provinces (#736)', async (t) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return t.skip();
    const hasF16 = adapter.features.has('shader-f16');
    const device = await adapter.requestDevice({
      requiredFeatures: hasF16 ? ['shader-f16'] : [],
    });
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
    cleanups.push(() => device.destroy());

    const N = 32;
    const harnessWgsl = /* wgsl */ `
      @group(0) @binding(1) var<storage, read_write> outBuf: array<vec4<f32>>;
      @compute @workgroup_size(32)
      fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
        let idx = gid.x;
        if (idx >= ${N}u) { return; }
        let role = idx % 8u;
        let f = f32(idx);
        var si: ModelSurfaceInput;
        si.objPos = vec3<f32>(f * 0.37 - 5.1, f * 0.23 + 0.4, f * 0.41 - 3.2);
        let nRaw = vec3<f32>(sin(f * 1.1) * 0.6, cos(f * 0.7) * 0.6, 0.2 + 0.75 * f32(idx / 8u) / 3.0);
        si.normal = normalize(nRaw);
        si.up = vec3<f32>(0.0, 0.0, 1.0);
        si.masks = vec4<f32>(f32(role) / 255.0, 0.25 + 0.7 * fract(f * 0.31), 0.15 + 0.8 * fract(f * 0.47), 0.0);
        si.tintSeed = fract(f * 0.173 + 0.11);
        si.roles = 0u;
        let s = modelSurface(si);
        let r = modelRoughness(si);
        outBuf[idx * 2u] = vec4<f32>(s.albedo, s.roughness);
        outBuf[idx * 2u + 1u] = vec4<f32>(s.metallic, s.occlusion, r, 1.0);
      }
    `;

    const buildPipe = async (useF16: boolean) => {
      const code = composeWgsl(modelMaterialWgsl(0, 0, { useF16 }), harnessWgsl);
      const module = device.createShaderModule({
        label: useF16 ? 'model-material-f16' : 'model-material-f32',
        code,
      });
      const info = await module.getCompilationInfo();
      const errs = info.messages.filter((m) => m.type === 'error');
      expect(errs).toEqual([]);
      const bgl = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const pipe = await device.createComputePipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
        compute: { module, entryPoint: 'main' },
      });
      return { pipe, bgl };
    };

    const p32 = await buildPipe(false);
    const p16 = hasF16 ? await buildPipe(true) : null;
    const uBuf = device.createBuffer({
      size: MODEL_MATERIAL_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const outBytes = N * 2 * 16;
    const outBuf = device.createBuffer({
      size: outBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const readBuf = device.createBuffer({
      size: outBytes,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    cleanups.push(() => {
      readBuf.destroy();
      outBuf.destroy();
      uBuf.destroy();
    });

    const evalPipe = async (p: { pipe: GPUComputePipeline; bgl: GPUBindGroupLayout }) => {
      const bg = device.createBindGroup({
        layout: p.bgl,
        entries: [
          { binding: 0, resource: { buffer: uBuf } },
          { binding: 1, resource: { buffer: outBuf } },
        ],
      });
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(p.pipe);
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(1);
      pass.end();
      enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, outBytes);
      device.queue.submit([enc.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);
      const res = new Float32Array(readBuf.getMappedRange().slice(0));
      readBuf.unmap();
      return res;
    };

    const floats = new Float32Array(MODEL_MATERIAL_UNIFORM_FLOATS);
    let maxDiff = 0;
    for (const condition of ['pristine', 'weathered', 'failing', 'wrecked'] as const) {
      for (const province of ['redwold', 'blue-shelf', 'banded-reach'] as const) {
        writeModelMaterialUniforms(floats, { cultureSeed: 7, condition, province });
        device.queue.writeBuffer(uBuf, 0, floats);
        const r32 = await evalPipe(p32);
        for (let i = 0; i < r32.length; i++) {
          expect(Number.isFinite(r32[i])).toBe(true);
        }
        if (p16) {
          const r16 = await evalPipe(p16);
          for (let i = 0; i < r16.length; i++) {
            expect(Number.isFinite(r16[i])).toBe(true);
            const d = Math.abs((r16[i] ?? 0) - (r32[i] ?? 0));
            if (d > maxDiff) maxDiff = d;
          }
        }
      }
    }
    if (p16) {
      expect(maxDiff).toBeLessThan(0.015);
    }
    await device.queue.onSubmittedWorkDone();
    expect(errors).toEqual([]);
  });
});
