// WebGPU compilation and real-render verification for `render-model-weathering`:
// renders a colour-free procedural sphere (carrying ONLY position, normal, and 4-byte
// `maskWord` — zero vertex colour, zero colour textures) through `modelSurface()` across
// multiple ring conditions, provinces, and per-instance tint seeds, verifying non-flat
// shading and clear visual differentiation.
import type { Condition } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpu } from '../../device/device.ts';
import { composeWgsl } from '../../wgsl/index.ts';
import { packModelMaskWord } from './_contract-mirror.ts';
import { MODEL_MATERIAL_WGSL, modelMaterialWgsl } from './material.wgsl.ts';
import {
  createModelMaterialBindGroup,
  createModelMaterialBindGroupLayout,
  MODEL_MATERIAL_BIND_GROUP_ENTRIES,
  MODEL_MATERIAL_UNIFORMS_BYTES,
  MODEL_MATERIAL_UNIFORMS_WORDS,
  writeModelMaterialUniforms,
} from './uniforms.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function assertCompiles(device: GPUDevice, label: string, code: string) {
  const mod = device.createShaderModule({ label, code });
  const info = await mod.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === 'error');
  expect(
    errors,
    `${label}: ${errors.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('; ')}`,
  ).toEqual([]);
  return mod;
}

const SPHERE_HARNESS_WGSL = /* wgsl */ `
struct HarnessUniforms {
  // (tintSeed, camDist, aspect, pad)
  params: vec4<f32>,
  // (sunDir.xyz, sunIntensity)
  sun: vec4<f32>,
};

@group(0) @binding(0) var<uniform> harness: HarnessUniforms;

struct VIn {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) masks: vec4<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) @interpolate(flat) masks: vec4<f32>,
};

@vertex
fn vsMain(v: VIn) -> VOut {
  let dist = harness.params.y;
  let aspect = harness.params.z;
  // Slightly elevated camera looking down at the unit sphere so upward-facing deposits read clearly.
  let pitch = 0.32;
  let cp = cos(pitch);
  let sp = sin(pitch);
  let rotPos = vec3<f32>(v.pos.x, v.pos.y * cp - v.pos.z * sp, v.pos.y * sp + v.pos.z * cp);
  let viewPos = rotPos - vec3<f32>(0.0, 0.0, dist);
  let f = 1.9;
  let px = (viewPos.x * f / aspect) / max(0.25, -viewPos.z);
  let py = (viewPos.y * f) / max(0.25, -viewPos.z);
  let pz = clamp(((-viewPos.z) - 0.5) / 10.0, 0.0, 1.0);
  var out: VOut;
  out.clipPos = vec4<f32>(px, py, pz, 1.0);
  out.worldPos = v.pos;
  out.worldNormal = v.normal;
  out.masks = v.masks;
  return out;
}

@fragment
fn fsMain(in: VOut) -> @location(0) vec4<f32> {
  let n = normalize(in.worldNormal);
  let upDir = vec3<f32>(0.0, 1.0, 0.0);
  let surf = modelSurface(in.masks, in.worldPos, n, upDir, harness.params.x);

  let sunDir = normalize(harness.sun.xyz);
  let viewDir = normalize(vec3<f32>(0.0, 0.0, harness.params.y) - in.worldPos);
  let halfVec = normalize(sunDir + viewDir);

  let ndl = max(dot(n, sunDir), 0.0);
  let ndh = max(dot(n, halfVec), 0.0);
  let f0 = mix(vec3<f32>(0.04), surf.albedo, surf.metallic);
  let diffuseColor = surf.albedo * (1.0 - surf.metallic);

  let specPower = mix(96.0, 6.0, surf.roughness * surf.roughness);
  let spec = f0 * pow(ndh, specPower) * (0.25 + 0.75 * (1.0 - surf.roughness));
  let hemiSky = mix(vec3<f32>(0.10, 0.11, 0.13), vec3<f32>(0.24, 0.30, 0.42), n.y * 0.5 + 0.5);

  let lit = diffuseColor * (ndl * harness.sun.w + hemiSky * surf.ao) + spec * ndl * harness.sun.w;
  // Simple Reinhard + sRGB encode for deterministic RGBA8 inspection.
  let mapped = lit / (lit + vec3<f32>(1.0));
  let srgb = pow(clamp(mapped, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(1.0 / 2.2));
  return vec4<f32>(srgb, 1.0);
}
`;

interface SphereMesh {
  vertexData: ArrayBuffer;
  indexData: Uint16Array;
  vertexStrideBytes: number;
}

/** Builds a colour-free unit sphere carrying only `(pos, normal, maskWord)`. */
function buildMaskSphere(stacks = 20, slices = 32): SphereMesh {
  const vertexStrideBytes = 28; // 3 f32 pos + 3 f32 normal + 1 u32 maskWord
  const vertCount = (stacks + 1) * (slices + 1);
  const vertexData = new ArrayBuffer(vertCount * vertexStrideBytes);
  const f32 = new Float32Array(vertexData);
  const u32 = new Uint32Array(vertexData);

  let vi = 0;
  for (let i = 0; i <= stacks; i++) {
    const v = i / stacks;
    const phi = v * Math.PI;
    const y = Math.cos(phi);
    const sinPhi = Math.sin(phi);

    // Architectural material bands & seam crevices purely via mask word (zero baked colour).
    const band = Math.min(5, Math.floor(v * 6));
    const seamDist = Math.abs(((v * 6) % 1) - 0.5) * 2; // 1 near band seams, 0 at band center
    const ao = 0.45 + 0.55 * (1 - seamDist * seamDist * 0.65);
    const edgeWear = seamDist > 0.72 ? (seamDist - 0.72) / 0.28 : 0.12;
    const maskWord = packModelMaskWord(band, ao, edgeWear, 0);

    for (let j = 0; j <= slices; j++) {
      const u = j / slices;
      const theta = u * Math.PI * 2;
      const x = sinPhi * Math.cos(theta);
      const z = sinPhi * Math.sin(theta);

      const base = vi * 7;
      f32[base] = x;
      f32[base + 1] = y;
      f32[base + 2] = z;
      f32[base + 3] = x;
      f32[base + 4] = y;
      f32[base + 5] = z;
      u32[base + 6] = maskWord;
      vi++;
    }
  }

  const indices: number[] = [];
  for (let i = 0; i < stacks; i++) {
    for (let j = 0; j < slices; j++) {
      const a = i * (slices + 1) + j;
      const b = a + slices + 1;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return { vertexData, indexData: new Uint16Array(indices), vertexStrideBytes };
}

function measureSphereStats(rgba: Uint8Array, width: number, height: number) {
  let count = 0;
  let sumLum = 0;
  let sumLumSq = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const a = rgba[idx + 3] ?? 0;
      if (a < 200) continue; // skip background
      const r = (rgba[idx] ?? 0) / 255;
      const g = (rgba[idx + 1] ?? 0) / 255;
      const b = (rgba[idx + 2] ?? 0) / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sumLum += lum;
      sumLumSq += lum * lum;
      count++;
    }
  }
  const mean = count > 0 ? sumLum / count : 0;
  const variance = count > 0 ? Math.max(0, sumLumSq / count - mean * mean) : 0;
  return { count, mean, stdDev: Math.sqrt(variance) };
}

function meanSphereRgbDiff(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  height: number,
  yMaxFraction = 1,
): number {
  const yLimit = Math.floor(height * yMaxFraction);
  let sum = 0;
  let count = 0;
  for (let y = 0; y < yLimit; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if ((a[idx + 3] ?? 0) < 200 || (b[idx + 3] ?? 0) < 200) continue;
      sum +=
        (Math.abs((a[idx] ?? 0) - (b[idx] ?? 0)) +
          Math.abs((a[idx + 1] ?? 0) - (b[idx + 1] ?? 0)) +
          Math.abs((a[idx + 2] ?? 0) - (b[idx + 2] ?? 0))) /
        (3 * 255);
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

describe('render-model-weathering (WebGPU)', () => {
  it('compiles MODEL_MATERIAL_WGSL across bind groups 0..3 with zero colour textures', async () => {
    if (!(await hasWebGpu())) return;
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());

    expect(MODEL_MATERIAL_BIND_GROUP_ENTRIES).toHaveLength(1);
    expect(MODEL_MATERIAL_BIND_GROUP_ENTRIES[0]?.buffer?.type).toBe('uniform');

    for (const group of [0, 1, 2, 3]) {
      const code = composeWgsl(
        modelMaterialWgsl(group),
        /* wgsl */ `
        @compute @workgroup_size(1)
        fn main() {
          let s1 = modelSurface(vec4<f32>(2.0 / 255.0, 0.5, 1.0, 0.0), vec3<f32>(1.0, 2.0, 3.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), 0.5);
          let s2 = modelSurfaceWord(0x00ff8002u, vec3<f32>(1.0, 2.0, 3.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), 0.5);
          _ = s1.albedo.x + s1.roughness + s1.metallic + s1.ao + s2.albedo.y;
        }
        `,
      );
      await assertCompiles(gpu.device, `model-material-g${group}`, code);
    }
  });

  it('renders a colour-free sphere whose images differ and are non-flat across conditions, provinces, and tint seeds', async () => {
    if (!(await hasWebGpu())) return;
    const gpu = await createGpu();
    const { device } = gpu;
    cleanups.push(() => device.destroy());

    const width = 64;
    const height = 64;
    const bytesPerRow = 256; // WebGPU 256-byte alignment for copyTextureToBuffer

    const shaderCode = composeWgsl(MODEL_MATERIAL_WGSL, SPHERE_HARNESS_WGSL);
    const shaderModule = await assertCompiles(device, 'model-weathering-sphere', shaderCode);

    const harnessLayout = device.createBindGroupLayout({
      label: 'harness-layout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', minBindingSize: 32 },
        },
      ],
    });
    const matLayout = createModelMaterialBindGroupLayout(device);

    const pipeline = device.createRenderPipeline({
      label: 'model-weathering-sphere-pipe',
      layout: device.createPipelineLayout({ bindGroupLayouts: [harnessLayout, matLayout] }),
      vertex: {
        module: shaderModule,
        entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: 28,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'unorm8x4' },
            ],
          },
        ],
      },
      fragment: {
        module: shaderModule,
        entryPoint: 'fsMain',
        targets: [{ format: 'rgba8unorm' }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });

    const sphere = buildMaskSphere();
    const vb = device.createBuffer({
      size: sphere.vertexData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(vb, 0, sphere.vertexData);
    const ib = device.createBuffer({
      size: Math.ceil(sphere.indexData.byteLength / 4) * 4,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(ib, 0, sphere.indexData);

    const harnessBuf = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const matBuf = device.createBuffer({
      size: MODEL_MATERIAL_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const harnessBg = device.createBindGroup({
      layout: harnessLayout,
      entries: [{ binding: 0, resource: { buffer: harnessBuf } }],
    });
    const matBg = createModelMaterialBindGroup(device, matLayout, matBuf);

    const colorTex = device.createTexture({
      size: [width, height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depthTex = device.createTexture({
      size: [width, height],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const readback = device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    cleanups.push(() => {
      vb.destroy();
      ib.destroy();
      harnessBuf.destroy();
      matBuf.destroy();
      colorTex.destroy();
      depthTex.destroy();
      readback.destroy();
    });

    const matScratch = new Float32Array(MODEL_MATERIAL_UNIFORMS_WORDS);
    const harnessScratch = new Float32Array(8);

    const renderCase = async (
      condition: Condition,
      province: string,
      tintSeed = 0.25,
    ): Promise<Uint8Array> => {
      harnessScratch.set([tintSeed, 3.0, width / height, 0, 0.52, 0.75, 0.4, 1.45]);
      device.queue.writeBuffer(harnessBuf, 0, harnessScratch);
      writeModelMaterialUniforms({ cultureSeed: 0x51a7c0de91n, condition, province }, matScratch);
      device.queue.writeBuffer(matBuf, 0, matScratch);

      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: colorTex.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
          },
        ],
        depthStencilAttachment: {
          view: depthTex.createView(),
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
          depthClearValue: 1,
        },
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, harnessBg);
      pass.setBindGroup(1, matBg);
      pass.setVertexBuffer(0, vb);
      pass.setIndexBuffer(ib, 'uint16');
      pass.drawIndexed(sphere.indexData.length);
      pass.end();

      enc.copyTextureToBuffer(
        { texture: colorTex },
        { buffer: readback, bytesPerRow, rowsPerImage: height },
        [width, height, 1],
      );
      device.queue.submit([enc.finish()]);

      await readback.mapAsync(GPUMapMode.READ);
      const mapped = new Uint8Array(readback.getMappedRange());
      const out = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) {
        out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
      }
      readback.unmap();
      return out;
    };

    const pristineBanded = await renderCase('pristine', 'banded-reach', 0.15);
    const wreckedBanded = await renderCase('wrecked', 'banded-reach', 0.15);
    const wreckedSnow = await renderCase('wrecked', 'blue-shelf', 0.15);
    const wreckedMoss = await renderCase('wrecked', 'redwold', 0.15);
    const pristineAltTintA = await renderCase('pristine', 'banded-reach', 0.52);
    const pristineAltTintB = await renderCase('pristine', 'banded-reach', 0.87);

    // Every image covers the sphere cleanly and is non-flat (rich luminance variance).
    for (const [name, img] of [
      ['pristine/banded-reach', pristineBanded],
      ['wrecked/banded-reach', wreckedBanded],
      ['wrecked/blue-shelf', wreckedSnow],
      ['wrecked/redwold', wreckedMoss],
    ] as const) {
      const stats = measureSphereStats(img, width, height);
      expect(stats.count, `${name} sphere coverage`).toBeGreaterThan(800);
      expect(stats.stdDev, `${name} non-flat shading`).toBeGreaterThan(0.05);
    }

    // Condition progression (pristine vs wrecked) produces clear visual weathering change.
    expect(meanSphereRgbDiff(pristineBanded, wreckedBanded, width, height)).toBeGreaterThan(0.03);

    // Province accumulation on upward hemisphere differs clearly across dust, snow, and moss.
    expect(meanSphereRgbDiff(wreckedBanded, wreckedSnow, width, height, 0.5)).toBeGreaterThan(0.04);
    expect(meanSphereRgbDiff(wreckedSnow, wreckedMoss, width, height, 0.5)).toBeGreaterThan(0.05);
    expect(meanSphereRgbDiff(wreckedBanded, wreckedMoss, width, height, 0.5)).toBeGreaterThan(0.03);

    // Per-instance tint seed produces measurable variation on the same model.
    const tintDiff = Math.max(
      meanSphereRgbDiff(pristineBanded, pristineAltTintA, width, height),
      meanSphereRgbDiff(pristineBanded, pristineAltTintB, width, height),
      meanSphereRgbDiff(pristineAltTintA, pristineAltTintB, width, height),
    );
    expect(tintDiff).toBeGreaterThan(0.008);
  });
});
