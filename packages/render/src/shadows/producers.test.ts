import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BUILDING_SHADER_F16_WGSL, BUILDING_SHADER_WGSL } from '../building/pass.ts';
import {
  GROUNDCOVER_ROCK_SHADER_F16_WGSL,
  GROUNDCOVER_ROCK_SHADER_WGSL,
  GROUNDCOVER_SHADER_F16_WGSL,
  GROUNDCOVER_SHADER_WGSL,
} from '../groundcover/pass.ts';
import { TERRAIN_SHADER_F16_WGSL, TERRAIN_SHADER_WGSL } from '../terrain/pass.ts';
import {
  TREE_IMPOSTOR_SHADER_F16_WGSL,
  TREE_IMPOSTOR_SHADER_WGSL,
  TREE_MESH_SHADER_F16_WGSL,
  TREE_MESH_SHADER_WGSL,
} from '../trees/pass.ts';
import {
  buildContactShaderWgsl,
  CONTACT_SHADER_F16_WGSL,
  CONTACT_SHADER_WGSL,
  ContactShadowPass,
} from './contact.ts';
import contactBodyWgsl from './contact.wgsl?raw';
import { ContactShadowsRenderPass } from './contact-pass.ts';
import {
  buildHeightfieldMarchWgsl,
  HEIGHTFIELD_MARCH_F16_WGSL,
  HEIGHTFIELD_MARCH_WGSL,
  HeightfieldPart,
} from './heightfield.ts';
import heightfieldMarchWgsl from './heightfield-march.wgsl?raw';
import { HF_ROWS_PER_FRAME, HF_TEXELS, hfHalfM } from './heightfield-math.ts';
import { SHADOW_UNIFORM_OFFSETS } from './layout.ts';
import { ShadowsPass } from './pass.ts';
import { ShadowResources } from './resources.ts';
import { shadowAtWgsl } from './shadow-at.ts';
import shadowSampleWgsl from './shadow-sample.wgsl?raw';

beforeAll(() => {
  vi.stubGlobal('GPUBufferUsage', {
    COPY_SRC: 0x04,
    COPY_DST: 0x08,
    VERTEX: 0x20,
    UNIFORM: 0x40,
    STORAGE: 0x80,
  });
  vi.stubGlobal('GPUTextureUsage', {
    COPY_SRC: 0x01,
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    STORAGE_BINDING: 0x08,
    RENDER_ATTACHMENT: 0x10,
  });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 0x1, FRAGMENT: 0x2, COMPUTE: 0x4 });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

function createMockDevice() {
  return {
    limits: { maxTextureDimension2D: 8192 },
    queue: {
      writeBuffer() {},
      writeTexture() {},
    },
    createTexture(desc: { size: { width: number; height: number } }) {
      return {
        width: desc.size.width,
        height: desc.size.height,
        createView() {
          return {} as GPUTextureView;
        },
        destroy() {},
      } as unknown as GPUTexture;
    },
    createBuffer() {
      return { destroy() {} } as unknown as GPUBuffer;
    },
    createSampler() {
      return {} as GPUSampler;
    },
    createBindGroupLayout() {
      return {} as GPUBindGroupLayout;
    },
    createPipelineLayout() {
      return {} as GPUPipelineLayout;
    },
    createShaderModule() {
      return {} as GPUShaderModule;
    },
    createComputePipeline() {
      return {} as GPUComputePipeline;
    },
    createBindGroup() {
      return {} as GPUBindGroup;
    },
  } as unknown as GPUDevice;
}

describe('Shadow producers contracts & ContactShadowPass dispatch (#736)', () => {
  it('dispatches workgroups matching @compute @workgroup_size(8, 32) in contact.wgsl', () => {
    const wgMatch = /@compute\s+@workgroup_size\((\d+),\s*(\d+)\)/.exec(contactBodyWgsl);
    expect(wgMatch).not.toBeNull();
    const wgX = Number(wgMatch?.[1] ?? 0);
    const wgY = Number(wgMatch?.[2] ?? 0);
    expect([wgX, wgY]).toEqual([8, 32]);
    expect(wgX * wgY).toBe(256);
    expect(CONTACT_SHADER_WGSL).toContain('@compute @workgroup_size(8, 32)');
    expect(CONTACT_SHADER_F16_WGSL).toContain('@compute @workgroup_size(8, 32)');

    const device = createMockDevice();
    const resources = ShadowResources.acquire(device);
    const contact = new ContactShadowPass(device);
    const dispatches: Array<[number, number]> = [];
    const enc = {
      beginComputePass() {
        return {
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups(x: number, y = 1) {
            dispatches.push([x, y]);
          },
          end() {},
        };
      },
    } as unknown as GPUCommandEncoder;
    const frameBuf = {} as GPUBuffer;
    const depthView = {} as GPUTextureView;

    try {
      const sizes: Array<[number, number]> = [
        [1, 1],
        [7, 9],
        [8, 8],
        [9, 9],
        [960, 540],
        [1366, 768],
        [1920, 1080],
        [2560, 1440],
      ];
      for (const [w, h] of sizes) {
        contact.encode(enc, resources, frameBuf, depthView, w, h, 'high');
      }
      expect(dispatches).toEqual(sizes.map(([w, h]) => [Math.ceil(w / wgX), Math.ceil(h / wgY)]));
    } finally {
      contact.destroy();
      resources.release();
    }
  });

  it('pins homogeneous UV scale/bias (s0/sd) and dist2 guard in contact.wgsl', () => {
    expect(contactBodyWgsl).toContain('let dist2 = dot(pos, pos);');
    expect(contactBodyWgsl).toContain('if (dist2 >= CONTACT_FADE_END_M * CONTACT_FADE_END_M)');
    expect(contactBodyWgsl).toContain('let s0 = vec4<f32>(');
    expect(contactBodyWgsl).toContain('let sd = vec4<f32>(');
    expect(contactBodyWgsl).toContain('let clip = s0 + sd * tFrac;');
    expect(contactBodyWgsl).toContain('let suv = clip.xy * invW;');

    // Algebraic check: screen-space homogeneous s0 + sd * t agrees with clip.xy / w * (0.5, -0.5) + 0.5.
    let seed = 91;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 4294967296) * 2 - 1;
    };
    let maxErr = 0;
    for (let k = 0; k < 2000; k++) {
      const c0x = rnd() * 5;
      const c0y = rnd() * 5;
      const c0z = rnd();
      const c0w = 0.5 + Math.abs(rnd()) * 10;
      const cdx = rnd() * 2;
      const cdy = rnd() * 2;
      const cdz = rnd() * 0.2;
      const cdw = rnd() * 0.4;
      const t = (k % 12) / 12 + 0.02;

      // Baseline clip -> suv
      const cx = Math.fround(c0x + cdx * t);
      const cy = Math.fround(c0y + cdy * t);
      const cw = Math.fround(c0w + cdw * t);
      const uRef = Math.fround(Math.fround(cx / cw) * 0.5 + 0.5);
      const vRef = Math.fround(Math.fround(cy / cw) * -0.5 + 0.5);

      // Folded s0/sd -> suv
      const s0x = Math.fround(Math.fround(c0x * 0.5) + Math.fround(0.5 * c0w));
      const s0y = Math.fround(Math.fround(c0y * -0.5) + Math.fround(0.5 * c0w));
      const sdx = Math.fround(Math.fround(cdx * 0.5) + Math.fround(0.5 * cdw));
      const sdy = Math.fround(Math.fround(cdy * -0.5) + Math.fround(0.5 * cdw));
      const sx = Math.fround(s0x + sdx * t);
      const sy = Math.fround(s0y + sdy * t);
      const invW = Math.fround(1 / cw);
      const uOpt = Math.fround(sx * invW);
      const vOpt = Math.fround(sy * invW);
      void c0z;
      void cdz;
      maxErr = Math.max(maxErr, Math.abs(uRef - uOpt), Math.abs(vRef - vOpt));
    }
    expect(maxErr).toBeLessThan(1e-5);
  });

  it('pins convex bothInBounds fast path and octUnnormContact back-facing early exit in contact.wgsl', () => {
    expect(contactBodyWgsl).toContain('let s1 = s0 + sd;');
    expect(contactBodyWgsl).toContain('let bothInBounds =');
    expect(contactBodyWgsl).toContain('fn octUnnormContact(e: vec2<f32>) -> vec3<f32>');
    expect(contactBodyWgsl).toContain('if (len2 > 1e-8 && !(dot(rawN, frame.sunDir.xyz) > 0.0))');

    // Convexity check: when s0 and s1 have positive w inside (0, w)^2, all t in [0.02, 1] stay in (0, 1)^2.
    let seed = 137;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let k = 0; k < 2000; k++) {
      const w0 = 0.2 + rnd() * 20;
      const w1 = 0.2 + rnd() * 20;
      const x0 = (0.01 + rnd() * 0.98) * w0;
      const y0 = (0.01 + rnd() * 0.98) * w0;
      const x1 = (0.01 + rnd() * 0.98) * w1;
      const y1 = (0.01 + rnd() * 0.98) * w1;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dw = w1 - w0;
      for (let i = 0; i < 12; i++) {
        const t = Math.min(Math.max((i + 0.5) / 12, 0.02), 1);
        const cw = w0 + dw * t;
        const u = (x0 + dx * t) / cw;
        const v = (y0 + dy * t) / cw;
        expect(cw).toBeGreaterThan(1e-5);
        expect(u).toBeGreaterThan(0);
        expect(u).toBeLessThan(1);
        expect(v).toBeGreaterThan(0);
        expect(v).toBeLessThan(1);
      }
    }
  });

  it('pins loop-free 4x textureGatherCompare 3x3 PCF and constant-cascade dispatch in shadow-sample.wgsl', () => {
    const fnBody = (name: string): string => {
      const start = shadowSampleWgsl.indexOf(`fn ${name}(`);
      expect(start).toBeGreaterThanOrEqual(0);
      const next = shadowSampleWgsl.indexOf('\nfn ', start + 1);
      return shadowSampleWgsl.slice(start, next < 0 ? undefined : next);
    };
    const sampleFn = fnBody('shadowCascadeSample');
    expect(sampleFn).not.toMatch(/\bfor\s*\(/);
    const gathers = [...sampleFn.matchAll(/textureGatherCompare\(/g)];
    expect(gathers).toHaveLength(4);

    const cascAt = fnBody('shadowCascadesAt');
    expect(cascAt).toContain('shadowCascadeOne(worldPos, normal, i)');
    expect(cascAt).toContain('shadowCascadeOneFast(worldPos, normal, i + 1)');
    expect(fnBody('shadowCascadeOne')).toContain('shadowCascadeSample(clip, 0)');
    expect(fnBody('shadowCascadeOne')).toContain('shadowCascadeSampleFast(clip, c)');
    expect(fnBody('shadowCascadeSampleFast')).toContain('textureSampleCompareLevel(');
    expect(fnBody('shadowCascadesFarAt')).not.toContain('shadowCascadeSample(');

    // Exact equivalence between 9 bilinear taps and 4 gather quads weighted [1-f, 1, 1, f].
    const N = 16;
    const grid = Array.from({ length: N }, (_, y) =>
      Array.from({ length: N }, (_, x) => ((x * 7 + y * 13) % 5 === 0 ? 0 : 1)),
    );
    const texAt = (ix: number, iy: number): number =>
      grid[Math.min(Math.max(iy, 0), N - 1)]?.[Math.min(Math.max(ix, 0), N - 1)] ?? 1;
    const sampleBilinear = (u: number, v: number): number => {
      const px = u * N - 0.5;
      const py = v * N - 0.5;
      const x0 = Math.floor(px);
      const y0 = Math.floor(py);
      const fx = px - x0;
      const fy = py - y0;
      const a = texAt(x0, y0) * (1 - fx) + texAt(x0 + 1, y0) * fx;
      const b = texAt(x0, y0 + 1) * (1 - fx) + texAt(x0 + 1, y0 + 1) * fx;
      return a * (1 - fy) + b * fy;
    };

    const texel = 1 / N;
    let maxErr = 0;
    for (let sy = 20; sy < 140; sy += 3) {
      for (let sx = 20; sx < 140; sx += 3) {
        const u = sx / 160;
        const v = sy / 160;
        let refSum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            refSum += sampleBilinear(u + dx * texel, v + dy * texel);
          }
        }
        const ref = refSum / 9;

        const stx = u * N - 0.5;
        const sty = v * N - 0.5;
        const bx = Math.floor(stx);
        const by = Math.floor(sty);
        const fx = stx - bx;
        const fy = sty - by;
        const wx0 = 1 - fx;
        const wy0 = 1 - fy;
        const r0 =
          texAt(bx - 1, by - 1) * wx0 +
          texAt(bx, by - 1) +
          texAt(bx + 1, by - 1) +
          texAt(bx + 2, by - 1) * fx;
        const r1 =
          texAt(bx - 1, by) * wx0 + texAt(bx, by) + texAt(bx + 1, by) + texAt(bx + 2, by) * fx;
        const r2 =
          texAt(bx - 1, by + 1) * wx0 +
          texAt(bx, by + 1) +
          texAt(bx + 1, by + 1) +
          texAt(bx + 2, by + 1) * fx;
        const r3 =
          texAt(bx - 1, by + 2) * wx0 +
          texAt(bx, by + 2) +
          texAt(bx + 1, by + 2) +
          texAt(bx + 2, by + 2) * fx;
        const gather = (r0 * wy0 + r1 + r2 + r3 * fy) / 9;
        maxErr = Math.max(maxErr, Math.abs(ref - gather));
      }
    }
    expect(maxErr).toBeLessThan(1e-12);
  });

  it('gates shader-f16 and specializes CS_HAS_NR / CS_SAME_DIMS cleanly (#736)', async () => {
    const f32Code = buildContactShaderWgsl(false);
    const f16Code = buildContactShaderWgsl(true);
    expect(f32Code.startsWith('enable f16;')).toBe(false);
    expect(f32Code).not.toContain('enable f16;');
    expect(f32Code).toContain('alias hf = f32;');
    expect(f16Code.startsWith('enable f16;\n')).toBe(true);
    expect(f16Code).toContain('alias hf = f16;');
    expect(f16Code).not.toContain('alias hf = f32;');
    expect(f16Code).toContain('override CS_HAS_NR: bool = true;');
    expect(f16Code).toContain('override CS_SAME_DIMS: bool = false;');
    // Normal decode, terminator cull, depth reconstruction, and ray clip math stay strictly f32.
    expect(f16Code).toContain('if (len2 > 1e-8 && !(dot(rawN, frame.sunDir.xyz) > 0.0))');
    expect(f16Code).toContain('let clipStart = frame.viewProj * vec4<f32>(start, 1.0);');

    const modules: string[] = [];
    const syncPipes: Array<{ id: string }> = [];
    const asyncRequests: Array<{
      constants?: Record<string, number>;
      resolve: (p: { id: string }) => void;
      reject: (e: Error) => void;
    }> = [];

    const makeDevice = (hasF16: boolean) =>
      ({
        features: { has: (f: string) => hasF16 && f === 'shader-f16' },
        limits: { maxTextureDimension2D: 8192 },
        queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
        createTexture: () => ({ createView: () => ({}), destroy() {} }),
        createBuffer: () => ({ destroy() {} }),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        createShaderModule: (desc: { code: string }) => {
          modules.push(desc.code);
          return {};
        },
        createComputePipeline: () => {
          const p = { id: 'sync-default' };
          syncPipes.push(p);
          return p;
        },
        createComputePipelineAsync: (desc: { compute?: { constants?: Record<string, number> } }) =>
          new Promise((resolve, reject) => {
            asyncRequests.push({ constants: desc.compute?.constants, resolve, reject });
          }),
      }) as unknown as GPUDevice;

    const usedPipes: Array<{ id: string }> = [];
    const enc = {
      beginComputePass() {
        return {
          setPipeline(p: { id: string }) {
            usedPipes.push(p);
          },
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        };
      },
    } as unknown as GPUCommandEncoder;

    // 1. Unsupported adapter stays pure f32.
    const devF32 = makeDevice(false);
    const resF32 = ShadowResources.acquire(devF32);
    const cF32 = new ContactShadowPass(devF32);
    expect(modules[0]).not.toContain('enable f16;');
    cF32.destroy();
    resF32.release();

    // 2. Supported adapter enables f16, uses sync slot 2 on frame 1, specializes slot 3 & slot 0, retries reject, ignores post-destroy resolve.
    modules.length = 0;
    const devF16 = makeDevice(true);
    const resF16 = ShadowResources.acquire(devF16);
    const cF16 = new ContactShadowPass(devF16);
    expect(modules[0]?.startsWith('enable f16;\n')).toBe(true);

    const frameBuf = {} as GPUBuffer;
    const depthView = {} as GPUTextureView;
    const nrView = {} as GPUTextureView;

    // Frame 1: nr + sameDims=true -> dispatches sync fallback while requesting slot 3 (CS_HAS_NR=1, CS_SAME_DIMS=1).
    cF16.encode(enc, resF16, frameBuf, depthView, 640, 360, 'high', nrView, true);
    expect(usedPipes[0]?.id).toBe('sync-default');
    expect(asyncRequests).toHaveLength(1);
    expect(asyncRequests[0]?.constants).toEqual({ CS_HAS_NR: 1, CS_SAME_DIMS: 1 });

    // Duplicate encode while pending does not queue another async compile.
    cF16.encode(enc, resF16, frameBuf, depthView, 640, 360, 'high', nrView, true);
    expect(asyncRequests).toHaveLength(1);

    // Rejection clears pending flag so subsequent encode retries cleanly.
    asyncRequests[0]?.reject(new Error('transient'));
    await Promise.resolve();
    await Promise.resolve();
    cF16.encode(enc, resF16, frameBuf, depthView, 640, 360, 'high', nrView, true);
    expect(asyncRequests).toHaveLength(2);
    asyncRequests[1]?.resolve({ id: 'slot-3-nr-same' });
    await Promise.resolve();
    await Promise.resolve();

    cF16.encode(enc, resF16, frameBuf, depthView, 640, 360, 'high', nrView, true);
    expect(usedPipes[usedPipes.length - 1]?.id).toBe('slot-3-nr-same');

    // No-NR encode triggers slot 0 (CS_HAS_NR=0, CS_SAME_DIMS=0), and post-destroy resolution is ignored.
    cF16.encode(enc, resF16, frameBuf, depthView, 640, 360, 'high', null, false);
    expect(asyncRequests).toHaveLength(3);
    expect(asyncRequests[2]?.constants).toEqual({ CS_HAS_NR: 0, CS_SAME_DIMS: 0 });
    cF16.destroy();
    asyncRequests[2]?.resolve({ id: 'late-ignored' });
    await Promise.resolve();
    cF16.encode(enc, resF16, frameBuf, depthView, 640, 360, 'high', null, false);
    resF16.release();
  });

  it('pins 6x2 parallel depth-tap pairs, reversed-Z algebraic hit test, and exact early-out parity in contact.wgsl (#736)', () => {
    const fnStart = contactBodyWgsl.indexOf('fn traceContactShadow(');
    expect(fnStart).toBeGreaterThanOrEqual(0);
    const fnBody = contactBodyWgsl.slice(fnStart);
    const fastStart = fnBody.indexOf('if (bothInBounds && stdRevZ)');
    const fallbackStart = fnBody.indexOf('} else {', fastStart);
    expect(fastStart).toBeGreaterThanOrEqual(0);
    expect(fallbackStart).toBeGreaterThan(fastStart);
    const fastBlock = fnBody.slice(fastStart, fallbackStart);

    expect(contactBodyWgsl).toContain('fn contactStepCandidate(');
    expect(contactBodyWgsl).toContain('fn contactResolveHit(');
    expect(contactBodyWgsl).toContain('fn contactEvalPairFirst(');
    expect(contactBodyWgsl).toContain('fn contactEvalPairEarly(');
    expect(contactBodyWgsl).toContain('fn contactEvalPairTail(');
    expect([...fastBlock.matchAll(/contactEvalPairFirst\(/g)]).toHaveLength(1);
    expect([...fastBlock.matchAll(/contactEvalPairEarly\(/g)]).toHaveLength(4);
    expect([...fastBlock.matchAll(/contactEvalPairTail\(/g)]).toHaveLength(1);
    expect(fastBlock).toContain('let t0 = max(jitter * invSteps, 0.02);');
    expect(fastBlock).toContain('let pStep = pd * invSteps;');
    expect(fastBlock).toContain('let pBase = p0 + pStep * jitter;');
    // Steps 0..9 stay strictly below the 0.85 rayFade threshold even at max jitter (0.98).
    for (let k = 0; k <= 9; k++) {
      expect((k + 0.98) / 12).toBeLessThan(0.85);
    }

    // Exact equivalence between general reversed-Z depth test (`near/rayRevZ - near/sceneDepth`)
    // and standard infinite reversed-Z (`clip.z == near`, `clip.w * sceneDepth - near`).
    let seed = 419;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const nearM = 0.05;
    for (let trial = 0; trial < 2000; trial++) {
      const clipW = 0.2 + rnd() * 44.8;
      const sceneDepth = trial < 40 ? 0 : nearM / (0.1 + rnd() * 55);
      const minDepthBias = 0.012 + rnd() * 0.08;
      const thickness = Math.max(0.25, minDepthBias + 0.1 + rnd() * 0.9);

      const rayRevZ = nearM / clipW;
      const refHit =
        sceneDepth > 0 &&
        rayRevZ > 0 &&
        rayRevZ < sceneDepth &&
        nearM * (sceneDepth - rayRevZ) > minDepthBias * rayRevZ * sceneDepth &&
        nearM * (sceneDepth - rayRevZ) < thickness * rayRevZ * sceneDepth;
      const d = clipW * sceneDepth - nearM;
      const optHit = d > minDepthBias * sceneDepth && d < thickness * sceneDepth;
      expect(optHit).toBe(refHit);
    }

    // Exact equivalence between serial early-out (step 0..11) and 2-step batched early-out.
    const cands = new Float64Array(12);
    for (let trial = 0; trial < 2000; trial++) {
      const distFade = trial < 20 ? 0.001 : 0.05 + rnd() * 0.95;
      const stopThresh = distFade - 0.0019;
      for (let i = 0; i < 12; i++) {
        cands[i] = rnd() < 0.45 ? 0 : rnd() * distFade;
      }

      let serialOcc = 0;
      for (let i = 0; i < 12; i++) {
        const c = cands[i] ?? 0;
        if (c > serialOcc) serialOcc = c;
        if (serialOcc >= stopThresh) break;
      }

      let batchOcc = 0;
      for (let i = 0; i < 12; i += 2) {
        const c0 = cands[i] ?? 0;
        if (c0 > batchOcc) batchOcc = c0;
        if (batchOcc < stopThresh) {
          const c1 = cands[i + 1] ?? 0;
          if (c1 > batchOcc) batchOcc = c1;
        }
        if (batchOcc >= stopThresh) break;
      }
      expect(batchOcc).toBe(serialOcc);
    }
  });

  it('tracks pendingSpecializedPipelineCount, waitForPendingPipelines, usingF16, and reducedMotion on ContactShadowPass & ContactShadowsRenderPass', async () => {
    expect(CONTACT_SHADER_WGSL).toBe(buildContactShaderWgsl(false));
    expect(CONTACT_SHADER_F16_WGSL).toBe(buildContactShaderWgsl(true));
    expect(CONTACT_SHADER_WGSL).toContain('override CS_REDUCED_MOTION: bool = false;');
    expect(CONTACT_SHADER_F16_WGSL).toContain('override CS_REDUCED_MOTION: bool = false;');
    expect(CONTACT_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(CONTACT_SHADER_F16_WGSL).not.toMatch(/\bpow\s*\(/);

    const syncDescs: Array<{ label?: string; constants?: Record<string, number> }> = [];
    const asyncRequests: Array<{
      constants?: Record<string, number>;
      resolve: (p: { id: string }) => void;
      reject: (e: Error) => void;
    }> = [];
    const makeDevice = (hasF16: boolean) =>
      ({
        features: { has: (f: string) => hasF16 && f === 'shader-f16' },
        limits: { maxTextureDimension2D: 8192 },
        queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
        createTexture: () => ({ createView: () => ({}), destroy() {} }),
        createBuffer: () => ({ destroy() {} }),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: (desc: {
          label?: string;
          compute?: { constants?: Record<string, number> };
        }) => {
          syncDescs.push({ label: desc.label, constants: desc.compute?.constants });
          return { id: desc.label ?? 'sync' };
        },
        createComputePipelineAsync: (desc: { compute?: { constants?: Record<string, number> } }) =>
          new Promise((resolve, reject) => {
            asyncRequests.push({ constants: desc.compute?.constants, resolve, reject });
          }),
      }) as unknown as GPUDevice;

    const usedPipes: Array<{ id: string }> = [];
    const enc = {
      beginComputePass() {
        return {
          setPipeline(p: { id: string }) {
            usedPipes.push(p);
          },
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        };
      },
    } as unknown as GPUCommandEncoder;

    const devF16 = makeDevice(true);
    const ring = ringSpecFromName('amber-reach', presets.small).spec;
    const renderPass = new ContactShadowsRenderPass({ reducedMotion: true });
    expect(renderPass.usingF16).toBe(false);
    expect(renderPass.reducedMotion).toBe(true);
    expect(renderPass.pendingSpecializedPipelineCount).toBe(0);
    await renderPass.init(devF16, ring);
    expect(renderPass.usingF16).toBe(true);
    expect(renderPass.contact?.usingF16).toBe(true);
    expect(renderPass.contact?.reducedMotion).toBe(true);

    const frameBuf = {} as GPUBuffer;
    const depthView = {} as GPUTextureView;
    const nrView = {} as GPUTextureView;
    const res = renderPass.resources as ShadowResources;

    // reducedMotion + NR + sameDims=false -> slot 6: lazy sync reduced-motion pipeline, zero async compile needed!
    renderPass.contact?.encode(enc, res, frameBuf, depthView, 128, 72, 'high', nrView, false);
    expect(syncDescs).toHaveLength(2);
    expect(syncDescs[1]?.constants).toEqual({ CS_REDUCED_MOTION: 1 });
    expect(asyncRequests).toHaveLength(0);
    expect(renderPass.pendingSpecializedPipelineCount).toBe(0);

    // reducedMotion + NR + sameDims=true -> slot 7: runs sync reduced pipeline immediately & specializes CS_REDUCED_MOTION=1.
    renderPass.contact?.encode(enc, res, frameBuf, depthView, 128, 72, 'high', nrView, true);
    expect(asyncRequests).toHaveLength(1);
    expect(asyncRequests[0]?.constants).toEqual({
      CS_HAS_NR: 1,
      CS_SAME_DIMS: 1,
      CS_REDUCED_MOTION: 1,
    });
    expect(renderPass.pendingSpecializedPipelineCount).toBe(1);

    let settled = false;
    const waitP = renderPass.waitForPendingPipelines().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    asyncRequests[0]?.resolve({ id: 'slot-7-rm-nr-same' });
    await waitP;
    expect(settled).toBe(true);
    expect(renderPass.pendingSpecializedPipelineCount).toBe(0);

    renderPass.contact?.encode(enc, res, frameBuf, depthView, 128, 72, 'high', nrView, true);
    expect(usedPipes[usedPipes.length - 1]?.id).toBe('slot-7-rm-nr-same');

    // Toggle reducedMotion off dynamically.
    renderPass.setReducedMotion(false);
    expect(renderPass.reducedMotion).toBe(false);
    expect(renderPass.contact?.reducedMotion).toBe(false);

    // destroy() resets usingF16 & pendingSpecializedPipelineCount cleanly.
    renderPass.destroy();
    expect(renderPass.usingF16).toBe(false);
    expect(renderPass.pendingSpecializedPipelineCount).toBe(0);
    await renderPass.waitForPendingPipelines();
  });

  it('gates shader-f16 visibility math and usingF16 telemetry on HeightfieldPart & ShadowsPass', async () => {
    expect(HEIGHTFIELD_MARCH_WGSL).toBe(buildHeightfieldMarchWgsl(false));
    expect(HEIGHTFIELD_MARCH_F16_WGSL).toBe(buildHeightfieldMarchWgsl(true));
    expect(HEIGHTFIELD_MARCH_WGSL.startsWith('enable f16;')).toBe(false);
    expect(HEIGHTFIELD_MARCH_WGSL).toContain('alias hf = f32;');
    expect(HEIGHTFIELD_MARCH_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(HEIGHTFIELD_MARCH_F16_WGSL).toContain('alias hf = f16;');
    expect(HEIGHTFIELD_MARCH_F16_WGSL).not.toContain('alias hf = f32;');
    expect(HEIGHTFIELD_MARCH_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(HEIGHTFIELD_MARCH_F16_WGSL).not.toMatch(/\bpow\s*\(/);
    // Heights, ray positions, and umbra/penumbra ceilings stay strictly f32.
    expect(HEIGHTFIELD_MARCH_F16_WGSL).toContain('darkFull: f32,');
    expect(HEIGHTFIELD_MARCH_F16_WGSL).toContain('clearFull: f32,');
    expect(HEIGHTFIELD_MARCH_F16_WGSL).toContain('let rayH = h0 + t * tanE;');

    const marchCodes: string[] = [];
    const makeDevice = (hasF16: boolean) =>
      ({
        features: { has: (f: string) => hasF16 && f === 'shader-f16' },
        limits: { minUniformBufferOffsetAlignment: 256, maxTextureDimension2D: 8192 },
        queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
        createTexture: () => ({ createView: () => ({}), destroy() {} }),
        createBuffer: () => ({ destroy() {} }),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        createRenderPipeline: () => ({}),
        createComputePipeline: () => ({}),
        createShaderModule: (desc: { label?: string; code: string }) => {
          if (desc.label === 'hf march') marchCodes.push(desc.code);
          return {};
        },
      }) as unknown as GPUDevice;

    const ring = ringSpecFromName('amber-reach', presets.small).spec;

    const devF32 = makeDevice(false);
    const passF32 = new ShadowsPass();
    await passF32.init(devF32, ring);
    expect(passF32.usingF16).toBe(false);
    expect(passF32.heightfield.usingF16).toBe(false);
    expect(marchCodes[0]).toBe(HEIGHTFIELD_MARCH_WGSL);
    passF32.destroy();
    expect(passF32.usingF16).toBe(false);

    const devF16 = makeDevice(true);
    const hf = new HeightfieldPart();
    const passF16 = new ShadowsPass(hf);
    await passF16.init(devF16, ring);
    expect(passF16.usingF16).toBe(true);
    expect(hf.usingF16).toBe(true);
    expect(marchCodes[1]).toBe(HEIGHTFIELD_MARCH_F16_WGSL);
    passF16.destroy();
    expect(passF16.usingF16).toBe(false);
    expect(hf.usingF16).toBe(false);
  });

  it('pins heightfield-march.wgsl outer staysInNew near/far 4-step batching and skip-div guard (#736)', () => {
    expect(heightfieldMarchWgsl).toContain('const HF_NEAR_STEPS: i32 = 48;');
    expect(heightfieldMarchWgsl).toContain('fn applyOccludedStep(');
    expect(heightfieldMarchWgsl).toContain('if (staysInNew) {');
    expect(heightfieldMarchWgsl).toContain('for (; k < HF_NEAR_STEPS; k += 4)');
    expect(heightfieldMarchWgsl).toContain('for (; k < HF_STEPS; k += 4)');
    expect(heightfieldMarchWgsl).toContain('if (ground > rayLo && ground > HF_NO_DATA * 0.5)');

    // Mathematical pin: skipping `/ w` when `ground <= rayH - w` is exact because
    // `clamp((rayH - ground) / w * 0.5 + 0.5, 0, 1)` equals `1` iff `ground <= rayH - w`.
    let seed = 736;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let trial = 0; trial < 2000; trial++) {
      const rayH = -200 + rnd() * 1200;
      const w = 1e-4 + rnd() * 120;
      const ground = rayH - 2 * w + rnd() * 4 * w;
      const vFull = Math.min(Math.max(((rayH - ground) / w) * 0.5 + 0.5, 0), 1);
      const isOccluded = ground > rayH - w;
      expect(vFull < 1).toBe(isOccluded);
    }
  });

  it('skips heightfield blits, mid-frame queue.submit, and shadowHf lookups at zenith sun (0, 0, 1) and resumes when tilted', async () => {
    let submitCalls = 0;
    let computePasses = 0;
    const dev = {
      features: new Set<string>(),
      limits: { maxTextureDimension2D: 8192, minUniformBufferOffsetAlignment: 256 },
      queue: {
        writeBuffer: () => {},
        writeTexture: () => {},
        submit: () => {
          submitCalls++;
        },
      },
      createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createSampler: () => ({}),
      createBindGroup: () => ({}),
      createRenderPipeline: () => ({}),
      createComputePipeline: () => ({}),
      createShaderModule: () => ({}),
      createCommandEncoder: () => ({
        beginRenderPass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          setVertexBuffer: () => {},
          draw: () => {},
          end: () => {},
        }),
        beginComputePass: () => {
          computePasses++;
          return {
            setPipeline: () => {},
            setBindGroup: () => {},
            dispatchWorkgroups: () => {},
            end: () => {},
          };
        },
        copyBufferToBuffer: () => {},
        copyTextureToTexture: () => {},
        finish: () => ({}),
      }),
    } as unknown as GPUDevice;

    const ring = ringSpecFromName('amber-reach', presets.small).spec;
    const resources = ShadowResources.acquire(dev);
    let starX = 0;
    let starZ = 1;
    const hf = new HeightfieldPart((_ctx, out) => {
      out.x = starX;
      out.y = 0;
      out.z = starZ;
      out.visible = 1;
      out.angularRadius = 0.0045;
      return out;
    });
    hf.init(dev, ring, resources);
    hf.setTerrainSource({
      heightView: {} as GPUTextureView,
      generation: 1,
      layerOf: () => 0,
    });
    const ctx = {
      device: dev,
      encoder: dev.createCommandEncoder(),
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1.2, timeS: 0 },
      ring,
      quality: 'high' as const,
      timeS: 0,
      width: 1920,
      height: 1080,
    } as unknown as Parameters<HeightfieldPart['encode']>[0];

    // Exact zenith sun: zero blit submits, zero march compute dispatches, hfInfo.x == 0.
    hf.encode(ctx, resources);
    expect(submitCalls).toBe(0);
    expect(computePasses).toBe(0);
    expect(hf.stats.activeLevel).toBe(-1);
    expect(resources.uniformData[SHADOW_UNIFORM_OFFSETS.hfInfo]).toBe(0);

    // Tilted sun immediately resumes normal heightfield job + publishes level count.
    starX = 0.4;
    starZ = Math.sqrt(1 - starX * starX);
    hf.encode(ctx, resources);
    expect(submitCalls).toBe(1);
    expect(computePasses).toBeGreaterThanOrEqual(2);
    expect(hf.stats.activeLevel).toBeGreaterThanOrEqual(0);
    expect(resources.uniformData[SHADOW_UNIFORM_OFFSETS.hfInfo]).toBe(8);

    hf.destroy();
    resources.release();
  });

  it('uses half-res contact shadows above 1080p (Retina/4K) and full-res at <= 1080p', async () => {
    const createdSizes: Array<[number, number]> = [];
    const dev = {
      features: new Set<string>(),
      limits: { maxTextureDimension2D: 8192 },
      queue: { writeBuffer: () => {}, writeTexture: () => {}, submit: () => {} },
      createTexture: (desc: { label?: string; size: { width: number; height: number } }) => {
        if (desc.label === 'contact shadows') {
          createdSizes.push([desc.size.width, desc.size.height]);
        }
        return {
          width: desc.size.width,
          height: desc.size.height,
          createView: () => ({}),
          destroy: () => {},
        };
      },
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createSampler: () => ({}),
      createBindGroup: () => ({}),
      createComputePipeline: () => ({}),
      createShaderModule: () => ({}),
    } as unknown as GPUDevice;

    const ring = ringSpecFromName('amber-reach', presets.small).spec;
    const pass = new ContactShadowsRenderPass();
    await pass.init(dev, ring);
    const enc = {
      beginComputePass: () => ({
        setPipeline: () => {},
        setBindGroup: () => {},
        dispatchWorkgroups: () => {},
        end: () => {},
      }),
    } as unknown as GPUCommandEncoder;
    const makeCtx = (w: number, h: number) =>
      ({
        device: dev,
        encoder: enc,
        frameUniforms: {} as GPUBuffer,
        depthView: {} as GPUTextureView,
        prepassRan: true,
        quality: 'high' as const,
        width: w,
        height: h,
        targets: {
          internalWidth: w,
          internalHeight: h,
          views: { normalRoughness: {} as GPUTextureView },
        },
      }) as unknown as Parameters<ContactShadowsRenderPass['encode']>[0];

    pass.encode(makeCtx(1920, 1080));
    pass.encode(makeCtx(2429, 1518));
    expect(createdSizes).toEqual([
      [1920, 1080],
      [1215, 759],
    ]);

    pass.destroy();
  });

  it('aliases hvec2 to vec2<f16>, early-outs before 1/clipW, and keeps binary16 flag/fade parity < 1/255', () => {
    expect(CONTACT_SHADER_WGSL).toContain('alias hvec2 = vec2<f32>;');
    expect(CONTACT_SHADER_F16_WGSL).toContain('alias hvec2 = vec2<f16>;');
    expect(CONTACT_SHADER_F16_WGSL).not.toContain('alias hvec2 = vec2<f32>;');

    // `contactResolveHit` must bail out on `candidate <= occ` before `1.0 / clipW` and `textureLoad`.
    const resolveIdx = contactBodyWgsl.indexOf('fn contactResolveHit(');
    const resolveEnd = contactBodyWgsl.indexOf('fn contactEvalPairFirst(');
    expect(resolveIdx).toBeGreaterThan(-1);
    expect(resolveEnd).toBeGreaterThan(resolveIdx);
    const resolveBody = contactBodyWgsl.slice(resolveIdx, resolveEnd);
    const earlyCheckIdx = resolveBody.indexOf('if (candidate <= occ)');
    const invWIdx = resolveBody.indexOf('1.0 / clipW');
    expect(earlyCheckIdx).toBeGreaterThan(-1);
    expect(invWIdx).toBeGreaterThan(earlyCheckIdx);
    expect(resolveBody).toContain('hvec2(abs(suv - 0.5))');
    expect(contactBodyWgsl).toContain('select(1.0 / fDims, invOutDims, CS_SAME_DIMS)');

    const f16 = (x: number): number => {
      const f = Math.fround(x);
      const buf = new ArrayBuffer(4);
      new Float32Array(buf)[0] = f;
      const bits = new Uint32Array(buf)[0] ?? 0;
      const sign = (bits >>> 31) & 1;
      const exp = ((bits >>> 23) & 0xff) - 127;
      const mant = bits & 0x7fffff;
      if (exp > 15) return sign ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
      // Flush subnormals to zero (conservative Metal 3 FTZ bound).
      if (exp < -14) return sign ? -0 : 0;
      const halfMant = Math.round(mant / 8192);
      const val = (1 + halfMant / 1024) * 2 ** exp;
      return sign ? -val : val;
    };
    const smoothstep = (e0: number, e1: number, x: number): number => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    const smoothstepH = (e0: number, e1: number, x: number): number => {
      const t = f16(Math.min(1, Math.max(0, f16(f16(x - e0) / f16(e1 - e0)))));
      return f16(f16(t * t) * f16(f16(3) - f16(f16(2) * t)));
    };

    // Exhaustive bit-exact check for rgba8unorm `.a` flag unpacking in binary16.
    for (let k = 0; k <= 255; k++) {
      const unpacked = Math.round(f16(f16(k / 255) * f16(255)));
      expect(unpacked).toBe(k);
    }

    // Distance fade + hvec2 screen-edge fade parity across 2000 deterministic samples.
    let maxErr = 0;
    let seed = 0x51a7f161;
    const next01 = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 2000; i++) {
      const dist = next01() * 45.0;
      const sx = next01();
      const sy = next01();
      const df32 = 1 - smoothstep(30, 45, dist);
      const df16 = f16(df32);
      const e32 = Math.max(Math.abs(sx - 0.5), Math.abs(sy - 0.5)) * 2;
      const ef32 = e32 > 0.85 ? 1 - smoothstep(0.85, 1.0, e32) : 1;
      const dx16 = f16(Math.abs(sx - 0.5));
      const dy16 = f16(Math.abs(sy - 0.5));
      const e16 = f16(Math.max(dx16, dy16) * f16(2));
      const ef16 = e16 > f16(0.85) ? f16(1 - smoothstepH(f16(0.85), f16(1.0), e16)) : f16(1);
      const c32 = df32 * ef32;
      const c16 = f16(df16 * ef16);
      expect(Number.isFinite(c16)).toBe(true);
      maxErr = Math.max(maxErr, Math.abs(c32 - c16));
    }
    expect(maxErr).toBeLessThan(1 / 255);
  });

  it('dispatches heightfield march matching @workgroup_size(16, 8) and preserves algebraic/umbra parity', () => {
    const wgMatch = /@compute\s+@workgroup_size\((\d+),\s*(\d+)\)/.exec(heightfieldMarchWgsl);
    expect(wgMatch).not.toBeNull();
    const wgX = Number(wgMatch?.[1]);
    const wgY = Number(wgMatch?.[2]);
    expect([wgX, wgY]).toEqual([16, 8]);
    expect(HF_TEXELS % wgX).toBe(0);
    expect(HF_ROWS_PER_FRAME % wgY).toBe(0);
    expect(HEIGHTFIELD_MARCH_WGSL).toContain('fn marchPairNew(');
    expect(HEIGHTFIELD_MARCH_F16_WGSL).toContain('fn marchPairNew(');
    expect(HEIGHTFIELD_MARCH_WGSL).toContain('let baseH = ground - (rayH - h);');
    expect(HEIGHTFIELD_MARCH_WGSL).toContain(
      'let needVis = (*full > hf(0.0)) || (isFar && (*far > hf(0.0)));',
    );
    expect(HEIGHTFIELD_MARCH_WGSL).toContain('if (diff > -w)');

    const dispatches: Array<[number, number]> = [];
    const dev = {
      features: new Set<string>(['shader-f16']),
      queue: { writeBuffer: () => {}, writeTexture: () => {}, submit: () => {} },
      createTexture: (desc: { size: { width: number; height: number } }) => ({
        width: desc.size.width,
        height: desc.size.height,
        createView: () => ({}),
        destroy: () => {},
      }),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createSampler: () => ({}),
      createBindGroup: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipeline: () => ({}),
      createComputePipeline: () => ({}),
      createCommandEncoder: () => ({
        beginRenderPass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          setVertexBuffer: () => {},
          draw: () => {},
          end: () => {},
        }),
        beginComputePass: (desc?: { label?: string }) => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          dispatchWorkgroups: (x: number, y = 1) => {
            if (desc?.label === 'hf march') dispatches.push([x, y]);
          },
          end: () => {},
        }),
        copyTextureToTexture: () => {},
        copyBufferToBuffer: () => {},
        finish: () => ({}),
      }),
    } as unknown as GPUDevice;

    const ring = ringSpecFromName('amber-reach', presets.small).spec;
    const resources = ShadowResources.for(dev);
    const hf = new HeightfieldPart((_ctx, out) => {
      out.x = 0.7;
      out.y = 0.2;
      out.z = Math.sqrt(1 - 0.7 * 0.7 - 0.2 * 0.2);
      out.visible = 1;
      out.angularRadius = 0.0047;
      return out;
    });
    hf.init(dev, ring, resources);
    hf.setTerrainSource({
      heightView: {} as GPUTextureView,
      generation: 1,
      layerOf: () => 0,
    });
    const ctx = {
      device: dev,
      encoder: dev.createCommandEncoder(),
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1.2, timeS: 0 },
      ring,
      quality: 'high' as const,
      timeS: 0,
      width: 1920,
      height: 1080,
    } as unknown as Parameters<HeightfieldPart['encode']>[0];
    hf.encode(ctx, resources);
    expect(dispatches).toEqual([[HF_TEXELS / wgX, HF_ROWS_PER_FRAME / wgY]]);
    hf.destroy();
    resources.release();

    // Algebraic parity: `ground - (rayH - h)` vs `ground - t * tanE - penBias`,
    // plus deep-umbra zero-division guard `diff <= -w` & umbra-saturation `needVis`.
    let seed = 0x7364f169;
    const next01 = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    let maxBaseHErr = 0;
    let maxRelBaseHErr = 0;
    let maxVisErr = 0;
    for (let i = 0; i < 2000; i++) {
      const level = i % 8;
      const texel = 2 * 2 ** level;
      const h = Math.fround(-500 + next01() * 5500);
      const tanE = Math.fround(0.05 + next01() * 3.0);
      const soft = Math.fround(0.01 + next01() * 0.02);
      const penBias = Math.fround(0.02 + 0.02 * texel);
      const h0 = Math.fround(h + penBias);
      const minSoft = Math.fround(0.5 * texel * tanE);
      const step = i % 96;
      const t = Math.fround((0.75 + step) * texel);
      const w = Math.fround(Math.max(Math.fround(t * soft + minSoft), 1e-5));
      const rayH = Math.fround(h0 + Math.fround(t * tanE));
      const ground = Math.fround(rayH - w + next01() * 3.0 * w);

      const refBaseH = Math.fround(Math.fround(ground - Math.fround(t * tanE)) - penBias);
      const fastBaseH = Math.fround(ground - Math.fround(rayH - h));
      const baseHErr = Math.abs(refBaseH - fastBaseH);
      maxBaseHErr = Math.max(maxBaseHErr, baseHErr);
      maxRelBaseHErr = Math.max(maxRelBaseHErr, baseHErr / Math.max(1, Math.abs(rayH)));

      const refV = Math.min(1, Math.max(0, ((rayH - ground) / w) * 0.5 + 0.5));
      const diff = Math.fround(rayH - ground);
      const fastV = diff > -w ? Math.min(1, Math.max(0, diff * (0.5 / w) + 0.5)) : 0;
      maxVisErr = Math.max(maxVisErr, Math.abs(refV - fastV));
      if (diff <= -w) expect(refV).toBe(0);
    }
    expect(maxBaseHErr).toBeLessThan(1e-2);
    expect(maxRelBaseHErr).toBeLessThan(1e-6);
    expect(maxVisErr).toBeLessThan(1e-6);
  });

  it('supports optional shader-f16 aliases in shadowAtWgsl and preserves exact small-angle shadowRingPos + binary16 PCF parity (#736)', () => {
    const f32Code = shadowAtWgsl(1, false);
    const f16Code = shadowAtWgsl(1, true);
    expect(f32Code).toContain('alias sh_f = f32;');
    expect(f32Code).toContain('alias sh_v2 = vec2<f32>;');
    expect(f32Code).toContain('alias sh_v4 = vec4<f32>;');
    expect(f32Code).not.toContain('alias sh_f = f16;');
    expect(f16Code).toContain('alias sh_f = f16;');
    expect(f16Code).toContain('alias sh_v2 = vec2<f16>;');
    expect(f16Code).toContain('alias sh_v4 = vec4<f16>;');
    expect(f16Code).not.toContain('alias sh_f = f32;');
    // Zero bare h-suffix float literals so f32 callers always compile cleanly.
    expect(f32Code).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
    expect(f16Code).not.toMatch(/\b\d+(?:\.\d+)?h\b/);

    // 1. Small-angle shadowRingPos polynomial fast path matches atan2 + tan within < 1e-6 m across [-0.01, 0.01] rad.
    let maxSErr = 0;
    let maxHErr = 0;
    for (const radius of [1_000_000, 150_000_000]) {
      const camH = 120;
      const toAxis = radius - camH;
      for (let i = -20; i <= 20; i++) {
        const u = (i / 20) * 0.0099;
        const z = (i % 5) * 400;
        const dAxis = toAxis - z;
        const x = u * dAxis;
        const refTheta = Math.atan2(x, dAxis);
        const refS = refTheta * radius;
        const refH = camH + z - x * Math.tan(0.5 * refTheta);

        const u2 = u * u;
        const fastTheta = u * (1 - u2 * (1 / 3 - u2 * 0.2));
        const fastS = fastTheta * radius;
        const fastH = camH + z - 0.5 * x * u * (1 - u2 * (0.25 - u2 * 0.125));
        maxSErr = Math.max(maxSErr, Math.abs(refS - fastS));
        maxHErr = Math.max(maxHErr, Math.abs(refH - fastH));
      }
    }
    expect(maxSErr).toBeLessThan(1e-6);
    expect(maxHErr).toBeLessThan(1e-6);

    // 2. IEEE binary16 + FTZ parity for vectorized 3x3 PCF and heightfield elevation smoothstep.
    const f16 = (val: number): number => {
      if (!Number.isFinite(val)) return Number.isNaN(val) ? Number.NaN : Math.sign(val) * 65504;
      if (val === 0) return 0;
      const sign = val < 0 ? -1 : 1;
      const abs = Math.abs(val);
      if (abs >= 65520) return sign * Number.POSITIVE_INFINITY;
      if (abs < 2 ** -14) return 0;
      const exp = Math.floor(Math.log2(abs));
      const scale = 2 ** (10 - exp);
      return sign * (Math.round(abs * scale) / scale);
    };
    let maxPcfErr = 0;
    for (let k = 0; k <= 16; k++) {
      const fx = k / 16;
      const fy = ((k * 7) % 17) / 16;
      const g = [k % 2, (k + 1) % 2, 1, 0, 1, k % 2, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0] as const;
      const wx0 = 1 - fx;
      const wy0 = 1 - fy;
      const r0 = g[0] * wx0 + g[1] + g[2] + g[3] * fx;
      const r1 = g[4] * wx0 + g[5] + g[6] + g[7] * fx;
      const r2 = g[8] * wx0 + g[9] + g[10] + g[11] * fx;
      const r3 = g[12] * wx0 + g[13] + g[14] + g[15] * fx;
      const ref = (r0 * wy0 + r1 + r2 + r3 * fy) / 9;

      const fxH = f16(fx);
      const fyH = f16(fy);
      const wx0H = f16(1 - fxH);
      const wy0H = f16(1 - fyH);
      const rowH = (a: number, b: number, c: number, d: number) =>
        f16(f16(f16(a * wx0H) + f16(b + c)) + f16(d * fxH));
      const rh0 = rowH(g[0], g[1], g[2], g[3]);
      const rh1 = rowH(g[4], g[5], g[6], g[7]);
      const rh2 = rowH(g[8], g[9], g[10], g[11]);
      const rh3 = rowH(g[12], g[13], g[14], g[15]);
      const fast = f16(f16(f16(f16(rh0 * wy0H) + rh1) + f16(rh2 + f16(rh3 * fyH))) * f16(1 / 9));
      expect(Number.isFinite(fast)).toBe(true);
      maxPcfErr = Math.max(maxPcfErr, Math.abs(ref - fast));
    }
    expect(maxPcfErr).toBeLessThanOrEqual(2e-3);
  });

  it('wires shadowAtWgsl(group, useF16) across major lit passes while preserving f32 fallback (#736)', () => {
    const litPasses = [
      ['terrain', TERRAIN_SHADER_WGSL, TERRAIN_SHADER_F16_WGSL, 1],
      ['trees-mesh', TREE_MESH_SHADER_WGSL, TREE_MESH_SHADER_F16_WGSL, 2],
      ['trees-impostor', TREE_IMPOSTOR_SHADER_WGSL, TREE_IMPOSTOR_SHADER_F16_WGSL, 2],
      ['groundcover', GROUNDCOVER_SHADER_WGSL, GROUNDCOVER_SHADER_F16_WGSL, 1],
      ['groundcover-rock', GROUNDCOVER_ROCK_SHADER_WGSL, GROUNDCOVER_ROCK_SHADER_F16_WGSL, 1],
      ['building', BUILDING_SHADER_WGSL, BUILDING_SHADER_F16_WGSL, 1],
    ] as const;

    for (const [label, f32Code, f16Code, group] of litPasses) {
      expect(f32Code, `${label} f32 must omit enable f16`).not.toContain('enable f16;');
      expect(f32Code, `${label} f32 must use f32 shadow aliases`).toContain('alias sh_f = f32;');
      expect(f32Code, `${label} f32 must use f32 sh_v4`).toContain('alias sh_v4 = vec4<f32>;');
      expect(f32Code, `${label} f32 must not leak f16 shadow alias`).not.toContain(
        'alias sh_f = f16;',
      );
      expect(f32Code, `${label} f32 must bind shadowU at group ${group}`).toContain(
        `@group(${group}) @binding(0) var<uniform> shadowU: ShadowUniforms;`,
      );

      expect(f16Code.startsWith('enable f16;\n'), `${label} f16 must start with enable f16`).toBe(
        true,
      );
      expect(f16Code, `${label} f16 must use f16 shadow aliases`).toContain('alias sh_f = f16;');
      expect(f16Code, `${label} f16 must use f16 sh_v2`).toContain('alias sh_v2 = vec2<f16>;');
      expect(f16Code, `${label} f16 must use f16 sh_v4`).toContain('alias sh_v4 = vec4<f16>;');
      expect(f16Code, `${label} f16 must not keep f32 sh_f`).not.toContain('alias sh_f = f32;');
      expect(f16Code, `${label} f16 must bind shadowU at group ${group}`).toContain(
        `@group(${group}) @binding(0) var<uniform> shadowU: ShadowUniforms;`,
      );
    }
  });

  it('publishes precomputed hfInvHalf, hfMeta, and empty-cascade bypass contracts (#5376)', async () => {
    expect(SHADOW_UNIFORM_OFFSETS.cascadeNormalBias).toBe(112);
    expect(SHADOW_UNIFORM_OFFSETS.hfInvHalf).toBe(116);
    expect(SHADOW_UNIFORM_OFFSETS.hfMeta).toBe(124);
    expect(shadowSampleWgsl).toContain('if (biasM < -0.5) {');
    expect(shadowSampleWgsl).toContain('shadowU.hfInvHalf[level >> 2][level & 3]');
    expect(shadowSampleWgsl).toContain('shadowU.hfMeta.x');

    const dev = { ...createMockDevice(), createRenderPipeline: () => ({}) } as unknown as GPUDevice;
    const resources = ShadowResources.acquire(dev);
    const ring = ringSpecFromName('amber-reach', presets.small).spec;
    const hf = new HeightfieldPart();
    hf.init(dev, ring, resources);
    const ctx = {
      device: dev,
      encoder: {
        beginRenderPass: () => ({
          setPipeline() {},
          setBindGroup() {},
          setVertexBuffer() {},
          draw() {},
          end() {},
        }),
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        copyBufferToBuffer() {},
        copyTextureToTexture() {},
        finish: () => ({}),
      } as unknown as GPUCommandEncoder,
      view: { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0, fovRad: 1.2, timeS: 0 },
      ring,
      quality: 'high' as const,
      timeS: 0,
      width: 1920,
      height: 1080,
    } as unknown as Parameters<HeightfieldPart['encode']>[0];
    hf.encode(ctx, resources);

    const u = resources.uniformData;
    const O = SHADOW_UNIFORM_OFFSETS;
    for (let i = 0; i < 8; i++) {
      expect(u[O.hfInvHalf + i]).toBeCloseTo(1 / hfHalfM(i), 10);
    }
    expect(u[O.hfMeta]).toBeCloseTo(0.5 + 0.5 / HF_TEXELS, 10);

    hf.destroy();
    resources.release();
  });
});
