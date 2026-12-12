// WebGPU parity tests: the WGSL cylinder light-source functions in `@arcward/light` against their
// float64 CPU functions on a grid of theta and time, and the sky passes' packed-uniform path
// (`packCylinderSourceUniforms` feeding `cylSkySurfaceLight`, hero and laptop tiers) against the
// CPU mapping `cylinderSkyLightAt`. Each kernel runs one compute thread per sample row.
import {
  type AxialLine,
  axialLineIrradiance,
  createLightSample,
  cylinderSourcesLightInto,
  cylinderSourcesUniforms,
  cylinderSourcesWgsl,
  lightWgsl,
  type SunThroughWindows,
  sunThroughWindowsIrradiance,
  windowMirrorState,
} from '@arcward/light';
import { describe, expect, it } from 'vitest';
import {
  CYLINDER_SOURCE_UNIFORM_FLOATS,
  CYLINDER_SOURCES_SKY_WGSL,
  createCylinderSkyLight,
  cylinderSkyLightAt,
  packCylinderSourceUniforms,
} from './cylinder-sources.ts';

/** float32 against float64 on values in [-pi/4, 1], plus a few ulps of `fract` and `cos` error. */
const UNIT_TOLERANCE = 2e-3;
/** Relative tolerance for the lamp, whose output is `powerWPerM / (2 pi R)` times a unit factor. */
const LAMP_RELATIVE_TOLERANCE = 2e-3;

const DAY_S = 1000;
const RADIUS_M = 3200;
const THETA_STEPS = 48;
const TIME_STEPS = 40;

const windows: SunThroughWindows = {
  kind: 'sun-through-windows',
  bands: 6,
  dayLengthS: DAY_S,
  phase: 0.125,
  maxTiltRad: Math.PI / 4,
};
const lamp: AxialLine = {
  kind: 'axial-line',
  powerWPerM: 1000 * 2 * Math.PI * RADIUS_M,
  dayLengthS: DAY_S,
  phase: 0.125,
};

const KERNEL = /* wgsl */ `
${cylinderSourcesWgsl}

struct Params {
  // x: bands, y: dayLengthS, z: phase, w: maxTiltRad
  win: vec4<f32>,
  // x: powerWPerM, y: radiusM
  lamp: vec4<f32>,
};

@group(0) @binding(0) var<uniform> p: Params;
// Rows of (thetaRad, timeS, 0, 0).
@group(0) @binding(1) var<storage, read> samples: array<vec4<f32>>;
// Rows of (tiltRad, open, windowIrradiance, lampIrradiance).
@group(0) @binding(2) var<storage, read_write> results: array<vec4<f32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= arrayLength(&samples)) {
    return;
  }
  let s = samples[id.x];
  let state = windowMirrorStateWgsl(p.win.y, p.win.z, p.win.w, s.y);
  results[id.x] = vec4<f32>(
    state.x,
    state.y,
    sunThroughWindowsIrradianceWgsl(p.win.x, p.win.y, p.win.z, p.win.w, s.x, s.y),
    axialLineIrradianceWgsl(p.lamp.x, p.win.y, p.win.z, p.lamp.y, s.y),
  );
}
`;

async function requestTestDevice(): Promise<GPUDevice | null> {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return null;
  return adapter.requestDevice();
}

/** Grid points that avoid the exact day-fraction boundaries 0.25 and 0.75 where f32 and f64 disagree. */
function gridSamples(): { thetaRad: number; timeS: number }[] {
  const out: { thetaRad: number; timeS: number }[] = [];
  for (let ti = 0; ti < TIME_STEPS; ti++) {
    const timeS = ((ti + 0.37) / TIME_STEPS) * 2 * DAY_S;
    for (let hi = 0; hi < THETA_STEPS; hi++) {
      out.push({ thetaRad: ((hi + 0.5) / THETA_STEPS) * 2 * Math.PI, timeS });
    }
  }
  return out;
}

async function runKernel(
  device: GPUDevice,
  samples: readonly { thetaRad: number; timeS: number }[],
): Promise<Float32Array> {
  const params = new Float32Array([
    windows.bands,
    windows.dayLengthS,
    windows.phase,
    windows.maxTiltRad,
    lamp.powerWPerM,
    RADIUS_M,
    0,
    0,
  ]);
  const input = new Float32Array(samples.length * 4);
  samples.forEach((s, i) => {
    input[i * 4] = s.thetaRad;
    input[i * 4 + 1] = s.timeS;
  });
  const module = device.createShaderModule({ label: 'cylinder-sources-parity', code: KERNEL });
  const info = await module.getCompilationInfo();
  expect(info.messages.filter((m) => m.type === 'error')).toEqual([]);
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module, entryPoint: 'main' },
  });

  const paramBuf = device.createBuffer({
    size: params.byteLength,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(paramBuf, 0, params);
  const inBuf = device.createBuffer({
    size: input.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(inBuf, 0, input);
  const outBuf = device.createBuffer({
    size: input.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const readBuf = device.createBuffer({
    size: input.byteLength,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: paramBuf } },
      { binding: 1, resource: { buffer: inBuf } },
      { binding: 2, resource: { buffer: outBuf } },
    ],
  });
  const enc = device.createCommandEncoder();
  const pass = enc.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(Math.ceil(samples.length / 64));
  pass.end();
  enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, input.byteLength);
  device.queue.submit([enc.finish()]);
  await readBuf.mapAsync(GPUMapMode.READ);
  const out = new Float32Array(readBuf.getMappedRange().slice(0));
  readBuf.unmap();
  for (const b of [paramBuf, inBuf, outBuf, readBuf]) b.destroy();
  return out;
}

describe('cylinderSourcesWgsl (WebGPU)', () => {
  it('matches the CPU mirror state, window irradiance and lamp irradiance on a theta and time grid', async (t) => {
    const device = await requestTestDevice();
    if (!device) return t.skip();
    const samples = gridSamples();
    const gpu = await runKernel(device, samples);
    let litSamples = 0;
    samples.forEach((s, i) => {
      const state = windowMirrorState(windows, s.timeS);
      const irradiance = sunThroughWindowsIrradiance(windows, s.thetaRad, s.timeS);
      const lampWPerM2 = axialLineIrradiance(lamp, RADIUS_M, s.timeS);
      expect(Math.abs((gpu[i * 4] ?? 0) - state.tiltRad)).toBeLessThan(UNIT_TOLERANCE);
      expect(Math.abs((gpu[i * 4 + 1] ?? 0) - state.open)).toBeLessThan(UNIT_TOLERANCE);
      expect(Math.abs((gpu[i * 4 + 2] ?? 0) - irradiance)).toBeLessThan(UNIT_TOLERANCE);
      expect(Math.abs((gpu[i * 4 + 3] ?? 0) - lampWPerM2)).toBeLessThanOrEqual(
        LAMP_RELATIVE_TOLERANCE * (lamp.powerWPerM / (2 * Math.PI * RADIUS_M)),
      );
      if (irradiance > 0.5) litSamples++;
    });
    // The grid reaches both lit and dark states, so agreement is not trivially zero against zero.
    expect(litSamples).toBeGreaterThan(0);
    expect(litSamples).toBeLessThan(samples.length);
  });
});

// The sky shaders get cylinderSourcesWgsl through SKY_LIGHT_WGSL (lightWgsl); the kernel includes it directly.
const PACKED_KERNEL = /* wgsl */ `
${cylinderSourcesWgsl}
${CYLINDER_SOURCES_SKY_WGSL}

struct Packed {
  win: vec4<f32>,
  lamp: vec4<f32>,
  clock: vec4<f32>,
};

@group(0) @binding(0) var<uniform> p: Packed;
// Rows of (sNorm, 0, 0, 0).
@group(0) @binding(1) var<storage, read> samples: array<vec4<f32>>;
// Two rows per sample, hero then laptop: (sunDir.x, sunDir.z, sunVisible, skyLight).
@group(0) @binding(2) var<storage, read_write> results: array<vec4<f32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= arrayLength(&samples)) {
    return;
  }
  let sNorm = samples[id.x].x;
  let hero = cylSkySurfaceLight(p.win, p.lamp, p.clock, sNorm, false);
  let laptop = cylSkySurfaceLight(p.win, p.lamp, p.clock, sNorm, true);
  results[id.x * 2u] = vec4<f32>(hero.sunDirLocal.x, hero.sunDirLocal.z, hero.sunVisible, hero.skyLight);
  results[id.x * 2u + 1u] = vec4<f32>(laptop.sunDirLocal.x, laptop.sunDirLocal.z, laptop.sunVisible, laptop.skyLight);
}
`;

async function runPackedKernel(
  device: GPUDevice,
  packed: Float32Array,
  sNorms: readonly number[],
  code = PACKED_KERNEL,
  rowsPerSample = 2,
): Promise<Float32Array> {
  const input = new Float32Array(sNorms.length * 4);
  sNorms.forEach((s, i) => {
    input[i * 4] = s;
  });
  const outBytes = input.byteLength * rowsPerSample;
  const module = device.createShaderModule({
    label: 'cylinder-sources-packed',
    code,
  });
  const info = await module.getCompilationInfo();
  expect(info.messages.filter((m) => m.type === 'error')).toEqual([]);
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module, entryPoint: 'main' },
  });
  const paramBuf = device.createBuffer({
    size: packed.byteLength,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(paramBuf, 0, packed);
  const inBuf = device.createBuffer({
    size: input.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(inBuf, 0, input);
  const outBuf = device.createBuffer({
    size: outBytes,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const readBuf = device.createBuffer({
    size: outBytes,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: paramBuf } },
      { binding: 1, resource: { buffer: inBuf } },
      { binding: 2, resource: { buffer: outBuf } },
    ],
  });
  const enc = device.createCommandEncoder();
  const pass = enc.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(Math.ceil(sNorms.length / 64));
  pass.end();
  enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, outBytes);
  device.queue.submit([enc.finish()]);
  await readBuf.mapAsync(GPUMapMode.READ);
  const out = new Float32Array(readBuf.getMappedRange().slice(0));
  readBuf.unmap();
  for (const b of [paramBuf, inBuf, outBuf, readBuf]) b.destroy();
  return out;
}

describe('packed cylinder sources in the sky passes (WebGPU)', () => {
  it('matches cylinderSkyLightAt through the packed uniforms on both tiers, windows and lamp together', async (t) => {
    const device = await requestTestDevice();
    if (!device) return t.skip();
    // Several days in, so the packer's float64 time reduction is exercised.
    const sources = [windows, lamp];
    const sNorms: number[] = [];
    for (let i = 0; i < THETA_STEPS; i++) sNorms.push((i + 0.5) / THETA_STEPS);
    let litSamples = 0;
    let darkSamples = 0;
    for (let ti = 0; ti < TIME_STEPS; ti++) {
      const timeS = (37 + (ti + 0.37) / TIME_STEPS) * DAY_S;
      const packed = new Float32Array(CYLINDER_SOURCE_UNIFORM_FLOATS);
      expect(packCylinderSourceUniforms(sources, RADIUS_M, timeS, packed, 0)).toBe(0);
      const gpu = await runPackedKernel(device, packed, sNorms);
      sNorms.forEach((sNorm, i) => {
        const cpu = cylinderSkyLightAt(sources, RADIUS_M, sNorm, timeS, createCylinderSkyLight());
        for (const row of [i * 2, i * 2 + 1]) {
          expect(Math.abs((gpu[row * 4] ?? 0) - cpu.sunDirLocal[0])).toBeLessThan(UNIT_TOLERANCE);
          expect(Math.abs((gpu[row * 4 + 1] ?? 0) - cpu.sunDirLocal[2])).toBeLessThan(
            UNIT_TOLERANCE,
          );
          expect(Math.abs((gpu[row * 4 + 2] ?? 0) - cpu.sunVisible)).toBeLessThan(UNIT_TOLERANCE);
          expect(Math.abs((gpu[row * 4 + 3] ?? 0) - cpu.skyLight)).toBeLessThan(UNIT_TOLERANCE);
        }
        if (cpu.sunVisible > 0.5 && cpu.sunVisible < 0.99) litSamples++;
        if (cpu.sunVisible === 0) darkSamples++;
      });
    }
    // The grid reaches partly lit, fully dark and beam-edge states, not zero against zero.
    expect(litSamples).toBeGreaterThan(0);
    expect(darkSamples).toBeGreaterThan(0);
  });

  it('matches on a window-only list (the banded preset) where the laptop closed form replaces the loop', async (t) => {
    const device = await requestTestDevice();
    if (!device) return t.skip();
    const sources = [windows];
    const sNorms: number[] = [];
    for (let i = 0; i < 4 * THETA_STEPS; i++) sNorms.push((i + 0.5) / (4 * THETA_STEPS));
    let edgeSamples = 0;
    for (const f of [0.26, 0.31, 0.375, 0.5, 0.62, 0.71, 0.745]) {
      const timeS = (12 + f) * DAY_S;
      const packed = new Float32Array(CYLINDER_SOURCE_UNIFORM_FLOATS);
      packCylinderSourceUniforms(sources, RADIUS_M, timeS, packed, 0);
      const gpu = await runPackedKernel(device, packed, sNorms);
      sNorms.forEach((sNorm, i) => {
        const cpu = cylinderSkyLightAt(sources, RADIUS_M, sNorm, timeS, createCylinderSkyLight());
        const hero = gpu[i * 8 + 2] ?? 0;
        const laptop = gpu[i * 8 + 6] ?? 0;
        expect(Math.abs(hero - cpu.sunVisible)).toBeLessThan(UNIT_TOLERANCE);
        expect(Math.abs(laptop - cpu.sunVisible)).toBeLessThan(UNIT_TOLERANCE);
        if (cpu.sunVisible > 0.05 && cpu.sunVisible < 0.6) edgeSamples++;
      });
    }
    expect(edgeSamples).toBeGreaterThan(0);
  });
});

// The shared frame light block of kind LIGHT_KIND_CYLINDER_SOURCES, read the way every lit shader
// reads frame.light: lightSampleAtVec4x4 on the four rows of cylinderSourcesUniforms.
const FRAME_BLOCK_KERNEL = /* wgsl */ `
${lightWgsl}

struct Block {
  l0: vec4<f32>,
  l1: vec4<f32>,
  l2: vec4<f32>,
  l3: vec4<f32>,
};

@group(0) @binding(0) var<uniform> b: Block;
// Rows of (sNorm, 0, 0, 0).
@group(0) @binding(1) var<storage, read> samples: array<vec4<f32>>;
// One row per sample: (sunDir.x, sunDir.z, sunVisible, skyLight).
@group(0) @binding(2) var<storage, read_write> results: array<vec4<f32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= arrayLength(&samples)) {
    return;
  }
  let l = lightSampleAtVec4x4(b.l0, b.l1, b.l2, b.l3, samples[id.x].x, 0.0);
  results[id.x] = vec4<f32>(l.sunDirLocal.x, l.sunDirLocal.z, l.sunVisible, l.skyLight);
}
`;

describe('the frame light block of a closed cylinder (WebGPU)', () => {
  it('lightSampleAtVec4x4 on cylinderSourcesUniforms matches cylinderSourcesLightInto: windows, lamp, both', async (t) => {
    const device = await requestTestDevice();
    if (!device) return t.skip();
    const sNorms: number[] = [];
    for (let i = 0; i < 2 * THETA_STEPS; i++) sNorms.push((i + 0.5) / (2 * THETA_STEPS));
    const cpu = createLightSample();
    let lit = 0;
    let dark = 0;
    for (const sources of [[windows], [lamp], [windows, lamp]]) {
      for (const f of [0.05, 0.27, 0.33, 0.45, 0.5, 0.58, 0.69, 0.74, 0.9]) {
        const timeS = (23 + f) * DAY_S;
        const block = new Float32Array(16);
        expect(cylinderSourcesUniforms(sources, RADIUS_M, timeS, block)).toBe(0);
        const gpu = await runPackedKernel(device, block, sNorms, FRAME_BLOCK_KERNEL, 1);
        sNorms.forEach((sNorm, i) => {
          cylinderSourcesLightInto(sources, RADIUS_M, sNorm, timeS, cpu);
          expect(Math.abs((gpu[i * 4] ?? 0) - cpu.sunDirLocal[0])).toBeLessThan(UNIT_TOLERANCE);
          expect(Math.abs((gpu[i * 4 + 1] ?? 0) - cpu.sunDirLocal[2])).toBeLessThan(UNIT_TOLERANCE);
          expect(Math.abs((gpu[i * 4 + 2] ?? 0) - cpu.sunVisible)).toBeLessThan(UNIT_TOLERANCE);
          expect(Math.abs((gpu[i * 4 + 3] ?? 0) - cpu.skyLight)).toBeLessThan(UNIT_TOLERANCE);
          if (cpu.sunVisible > 0.5) lit++;
          if (cpu.sunVisible === 0) dark++;
        });
      }
    }
    expect(lit).toBeGreaterThan(0);
    expect(dark).toBeGreaterThan(0);
  });
});
