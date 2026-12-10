// CPU unit tests for 8-direction terrain horizon occlusion matching demos/proof-of-look MAP_DERIVE.
import { describe, expect, it, vi } from 'vitest';
import {
  bakeHorizonOcclusionCpu,
  HORIZON_ANGLE_OFFSET_RAD,
  HORIZON_ANGLE_STEP_RAD,
  HORIZON_DEFAULT_GAIN,
  HORIZON_DIRECTIONS,
  HORIZON_OCCLUSION_WGSL,
  HORIZON_STEPS,
  HorizonOcclusionBaker,
  sampleHorizonOcclusionAt,
} from './horizon.ts';

function fillGrid(size: number, fn: (x: number, y: number) => number): Float32Array {
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      out[y * size + x] = fn(x, y);
    }
  }
  return out;
}

describe('terrain horizon occlusion (MAP_DERIVE 8-direction march)', () => {
  it('returns exactly 1.0 everywhere on a flat plane and at a ridge peak', () => {
    expect(HORIZON_DIRECTIONS).toBe(8);
    expect(HORIZON_STEPS).toBe(7);
    const n = 33;
    const flat = fillGrid(n, () => 42);
    const flatAo = bakeHorizonOcclusionCpu(flat, n, n, 4);
    for (let i = 0; i < flatAo.length; i++) {
      expect(flatAo[i]).toBe(1);
    }

    const cx = 16;
    const cy = 16;
    const peak = fillGrid(n, (x, y) => 200 - Math.hypot(x - cx, y - cy) * 3);
    expect(sampleHorizonOcclusionAt(peak, n, n, cx, cy, 4)).toBe(1);
  });

  it('matches the analytic horizon formula inside a constant-slope conical bowl', () => {
    const n = 129;
    const c = 64;
    const texelM = 2;
    for (const slope of [0.25, 0.5, 1.0, 2.0]) {
      const cone = fillGrid(n, (x, y) => slope * Math.hypot(x - c, y - c) * texelM);
      const measured = sampleHorizonOcclusionAt(cone, n, n, c, c, texelM);
      const analyticSin = slope / Math.sqrt(1 + slope * slope);
      const expected = Math.max(0, Math.min(1, 1 - analyticSin * HORIZON_DEFAULT_GAIN));
      // Rounded integer sample offsets shift radius slightly at small steps (r = 1, 2).
      expect(Math.abs(measured - expected)).toBeLessThan(0.06);
    }
  });

  it('decreases monotonically from rim to mid-slope to floor inside a parabolic bowl', () => {
    const n = 65;
    const c = 32;
    const texelM = 2;
    const shallow = fillGrid(n, (x, y) => {
      const r = Math.hypot(x - c, y - c) * texelM;
      return 0.008 * r * r;
    });
    const deep = fillGrid(n, (x, y) => {
      const r = Math.hypot(x - c, y - c) * texelM;
      return 0.03 * r * r;
    });
    const centerShallow = sampleHorizonOcclusionAt(shallow, n, n, c, c, texelM);
    const midShallow = sampleHorizonOcclusionAt(shallow, n, n, c + 14, c, texelM);
    const rimShallow = sampleHorizonOcclusionAt(shallow, n, n, c + 30, c, texelM);
    const centerDeep = sampleHorizonOcclusionAt(deep, n, n, c, c, texelM);

    expect(centerShallow).toBeLessThan(midShallow);
    expect(midShallow).toBeLessThan(rimShallow);
    expect(centerDeep).toBeLessThan(centerShallow);
    expect(centerDeep).toBeGreaterThanOrEqual(0);
    expect(rimShallow).toBeLessThanOrEqual(1);
  });

  it('supports baking the interior 65x65 texels of a border-padded 67x67 tile into r8unorm bytes', () => {
    const srcN = 67;
    const dstN = 65;
    const bowl = fillGrid(srcN, (x, y) => 0.02 * ((x - 33) ** 2 + (y - 33) ** 2));
    const bytes = new Uint8Array(dstN * dstN);
    bakeHorizonOcclusionCpu(bowl, srcN, srcN, 4, bytes, { border: 1 });
    const centerF = sampleHorizonOcclusionAt(bowl, srcN, srcN, 33, 33, 4);
    expect(bytes[32 * dstN + 32]).toBe(Math.round(centerF * 255));
    expect(bytes[32 * dstN + 32] ?? 255).toBeLessThan(bytes[0] ?? 0);
  });

  it('clamps extreme and overflowing vertical slopes to full occlusion without dropping to 0 or NaN (#969)', () => {
    const n = 5;
    const c = 2;
    // Extreme finite slope (>= 1.34e154) where maxSlope * maxSlope overflows to Infinity.
    const steep = new Array<number>(n * n).fill(1e160);
    steep[c * n + c] = 0;
    const steepAo = sampleHorizonOcclusionAt(steep, n, n, c, c, 1);
    expect(Number.isFinite(steepAo)).toBe(true);
    expect(steepAo).toBe(0);

    // Opposing extremes (hs = 1e308, h0 = -1e308) where (hs - h0) overflows to +Infinity.
    const opposing = new Array<number>(n * n).fill(1e308);
    opposing[c * n + c] = -1e308;
    const opposingAo = sampleHorizonOcclusionAt(opposing, n, n, c, c, 1);
    expect(Number.isFinite(opposingAo)).toBe(true);
    expect(opposingAo).toBe(0);

    const baked = bakeHorizonOcclusionCpu(opposing, n, n, 1);
    for (let i = 0; i < baked.length; i++) {
      expect(Number.isFinite(baked[i])).toBe(true);
    }
    expect(baked[c * n + c]).toBe(0);
  });

  it('closes HorizonOcclusionBaker compute pass via try/finally when dispatchWorkgroups throws (#1525)', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    try {
      const device = {
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createComputePipelineAsync: () => Promise.resolve({}),
        createBuffer: () => ({ destroy() {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      const baker = await HorizonOcclusionBaker.create(device);
      let ends = 0;
      const encoder = {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {
            throw new Error('simulated horizon dispatch failure');
          },
          end() {
            ends++;
          },
        }),
      } as unknown as GPUCommandEncoder;

      expect(() =>
        baker.encode(encoder, {} as GPUTextureView, {} as GPUTextureView, 65, 65, 2),
      ).toThrow(/simulated horizon dispatch failure/);
      expect(ends).toBe(1);
      baker.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('matches HORIZON_OFFSETS LUT entries exactly to rounded direction vectors (#736)', () => {
    const lutMatch = HORIZON_OCCLUSION_WGSL.match(
      /const HORIZON_OFFSETS = array<vec2<i32>, 56>\(([\s\S]*?)\);/,
    );
    expect(lutMatch?.[1]).toBeDefined();
    const pairs = Array.from(
      (lutMatch?.[1] ?? '').matchAll(/vec2<i32>\((-?\d+),\s*(-?\d+)\)/g),
    ).map((m) => [Number(m[1]), Number(m[2])] as const);
    expect(pairs.length).toBe(HORIZON_DIRECTIONS * HORIZON_STEPS);
    for (let k = 0; k < HORIZON_DIRECTIONS; k++) {
      const a = k * HORIZON_ANGLE_STEP_RAD + HORIZON_ANGLE_OFFSET_RAD;
      const cs = Math.cos(a);
      const sn = Math.sin(a);
      for (let s = 0; s < HORIZON_STEPS; s++) {
        const r = 1 << s;
        expect(pairs[k * HORIZON_STEPS + s]).toEqual([
          Math.round(cs * r) || 0,
          Math.round(sn * r) || 0,
        ]);
      }
    }
  });

  it('branches cleanly on useLut instead of eagerly evaluating fallback offset math (#736)', () => {
    expect(HORIZON_OCCLUSION_WGSL).toContain('if (useLut) {');
    expect(HORIZON_OCCLUSION_WGSL).not.toContain('select(\n      vec2<i32>(round(dir * r))');
    expect(HORIZON_OCCLUSION_WGSL).toContain(
      'let ao = select(1.0, clamp(rawAo, 0.0, 1.0), rawAo >= 0.0);',
    );
  });

  it('creates and encodes HorizonOcclusionBaker with zero global WebGPU enums and deduplicates identical uniform uploads', async () => {
    vi.unstubAllGlobals();
    let writes = 0;
    const device = {
      createBindGroupLayout: () => ({}),
      createShaderModule: () => ({}),
      createPipelineLayout: () => ({}),
      createComputePipelineAsync: async () => ({}),
      createBuffer: () => ({ destroy() {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer() {
          writes++;
        },
      },
    } as unknown as GPUDevice;
    const encoder = {
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      }),
    } as unknown as GPUCommandEncoder;

    const baker = await HorizonOcclusionBaker.create(device);
    expect(baker.lastUploadedBytes).toBe(0);
    baker.encode(encoder, {} as GPUTextureView, {} as GPUTextureView, 64, 64, 2);
    expect(writes).toBe(1);
    expect(baker.lastUploadedBytes).toBe(16);

    // Identical parameters skip writeBuffer cleanly.
    baker.encode(encoder, {} as GPUTextureView, {} as GPUTextureView, 64, 64, 2);
    expect(writes).toBe(1);
    expect(baker.lastUploadedBytes).toBe(0);

    // Changed texelSizeM triggers an upload.
    baker.encode(encoder, {} as GPUTextureView, {} as GPUTextureView, 64, 64, 4);
    expect(writes).toBe(2);
    expect(baker.lastUploadedBytes).toBe(16);

    baker.destroy();
    expect(baker.lastUploadedBytes).toBe(0);
  });
});
