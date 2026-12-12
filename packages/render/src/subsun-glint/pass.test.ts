import { type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  computeSubsunGlintStrength,
  createSubsunGlintPackScratch,
  packSubsunGlintUniformsInto,
  SUBSUN_GLINT_FLAG,
  SUBSUN_GLINT_HDR_CAP,
  SUBSUN_GLINT_MIN_ALT_M,
  SUBSUN_GLINT_PASS_ORDER,
  SUBSUN_GLINT_UNIFORM_FLOATS,
  type SubsunGlintPackResult,
  type SubsunGlintViewInput,
  wrapSubsunGlintAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import createSubsunGlintPass, {
  buildSubsunGlintShaderWgsl,
  flag,
  SUBSUN_GLINT_SHADER_F16_WGSL,
  SUBSUN_GLINT_SHADER_WGSL,
  SUBSUN_GLINT_VERTEX_COUNT,
  SubsunGlintPass,
} from './pass.ts';

function makeOpenRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x50b50123n,
    ends: 'rim',
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.25 },
    condition: 'pristine',
    ...overrides,
  };
}

function makeHighView(overrides: Partial<SubsunGlintViewInput> = {}): SubsunGlintViewInput {
  return {
    ts0: 0,
    s: 200,
    u: 0,
    h: 950, // High-altitude aviator aloft (>= 350 m)
    yaw: 0,
    pitch: -0.36, // Looking downward toward mirrored subsun at -sunElevRad
    fovRad: Math.PI / 3,
    ...overrides,
  };
}

function makePackOut(): SubsunGlintPackResult {
  return {
    skip: true,
    reason: 'uninitialized',
    strength: 0,
    sunElevRad: 0,
    dotSubSun: -1,
  };
}

function makeFakeDevice(opts: { f16?: boolean; delayMs?: number } = {}) {
  const writes: { buffer: unknown; byteLength: number }[] = [];
  const destroyedBuffers: unknown[] = [];
  let pipeIdx = 0;

  const device = {
    features: {
      has: (name: string) => (name === 'shader-f16' ? Boolean(opts.f16) : false),
    },
    createShaderModule: vi.fn((desc: { label?: string; code: string }) => ({
      label: desc.label,
      code: desc.code,
    })),
    createBindGroupLayout: vi.fn(() => ({ id: 'bgl' })),
    createPipelineLayout: vi.fn(() => ({ id: 'pl' })),
    createRenderPipelineAsync: vi.fn(async (desc: unknown) => {
      if (opts.delayMs) {
        await new Promise((r) => setTimeout(r, opts.delayMs));
      }
      return { id: `pipe-${++pipeIdx}`, desc };
    }),
    createBuffer: vi.fn((desc: { label?: string; size: number }) => {
      const buf = {
        label: desc.label,
        size: desc.size,
        destroy: vi.fn(() => {
          destroyedBuffers.push(buf);
        }),
      };
      return buf;
    }),
    createBindGroup: vi.fn(() => ({ id: 'bg' })),
    queue: {
      writeBuffer: vi.fn(
        (
          buffer: unknown,
          _offset: number,
          data: ArrayBufferLike | ArrayBufferView,
          _dataOffset?: number,
          size?: number,
        ) => {
          writes.push({
            buffer,
            byteLength:
              size ??
              (ArrayBuffer.isView(data) ? data.byteLength : (data as ArrayBuffer).byteLength),
          });
        },
      ),
    },
  } as unknown as GPUDevice;

  return { device, writes, destroyedBuffers };
}

function makeFakeContext(opts: {
  width?: number;
  height?: number;
  internalWidth?: number;
  internalHeight?: number;
  sharedMode?: 'none' | 'depthless' | 'readonly-depth' | 'writable-depth';
  timeS?: number;
  view?: Partial<SubsunGlintViewInput>;
}) {
  const sharedDraws: number[] = [];
  const sharedViewports: [number, number, number, number][] = [];
  const standaloneDraws: number[] = [];
  const standaloneViewports: [number, number, number, number][] = [];

  const sharedEncoder = {
    setViewport: vi.fn((x: number, y: number, w: number, h: number) => {
      sharedViewports.push([x, y, w, h]);
    }),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn((verts: number) => {
      sharedDraws.push(verts);
    }),
  };

  const standalonePass = {
    setViewport: vi.fn((x: number, y: number, w: number, h: number) => {
      standaloneViewports.push([x, y, w, h]);
    }),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn((verts: number) => {
      standaloneDraws.push(verts);
    }),
    end: vi.fn(),
  };

  const v = makeHighView(opts.view);
  const mode = opts.sharedMode ?? 'depthless';
  const ctx: HifiFrameContext = {
    width: opts.width ?? 1280,
    height: opts.height ?? 720,
    timeS: opts.timeS ?? 6.0,
    dtS: 1 / 60,
    quality: 'high',
    frameUniforms: { id: 'frame-u' } as unknown as GPUBuffer,
    colorView: { id: 'color' } as unknown as GPUTextureView,
    depthView: { id: 'depth' } as unknown as GPUTextureView,
    view: {
      tick: 1,
      tickTimeMs: 0,
      timeS: opts.timeS ?? 6.0,
      ts0: v.ts0,
      s: v.s,
      u: v.u,
      h: v.h,
      prevTs0: v.ts0,
      prevS: v.s,
      prevU: v.u,
      prevH: v.h,
      yaw: v.yaw,
      pitch: v.pitch,
      fovRad: v.fovRad,
      lookConsumedX: 0,
      lookConsumedY: 0,
      mode: 1,
    },
    encoder: {
      beginRenderPass: vi.fn(() => standalonePass),
    } as unknown as GPUCommandEncoder,
    sharedColorPass:
      mode === 'none'
        ? undefined
        : {
            encoder: sharedEncoder as unknown as GPURenderPassEncoder,
            hasDepth: mode === 'writable-depth',
            hasReadOnlyDepth: mode === 'readonly-depth',
          },
    targets:
      opts.internalWidth !== undefined && opts.internalHeight !== undefined
        ? ({
            internalWidth: opts.internalWidth,
            internalHeight: opts.internalHeight,
          } as HifiFrameContext['targets'])
        : undefined,
  } as HifiFrameContext;

  return {
    ctx: ctx as FrameContext,
    sharedDraws,
    sharedViewports,
    standaloneDraws,
    standaloneViewports,
  };
}

describe('SubsunGlintPass', () => {
  it('auto-discovers behind ?flags=subsun-glint at unused order 377 (PASS_ORDER.clouds + 67)', () => {
    expect(flag).toBe(SUBSUN_GLINT_FLAG);
    expect(SUBSUN_GLINT_PASS_ORDER).toBe(PASS_ORDER.clouds + 67);
    expect(SUBSUN_GLINT_PASS_ORDER).toBe(377);
    expect(SUBSUN_GLINT_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds + 66);
    expect(SUBSUN_GLINT_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);

    const all = [{ id: 'subsun-glint', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'subsun-glint')).toBe(false);
    expect(
      enabledPasses(all, new Set([SUBSUN_GLINT_FLAG])).some((p) => p.id === 'subsun-glint'),
    ).toBe(true);

    const created = createSubsunGlintPass();
    expect(created.name).toBe('subsun-glint');
    expect(created.order).toBe(SUBSUN_GLINT_PASS_ORDER);
  });

  it('composes WGSL cleanly for f32 and f16 with downward & angular early-out before depthTex, zero power/atan2/derivatives, and strict smoothstep(lo < hi)', () => {
    const f32 = buildSubsunGlintShaderWgsl(false);
    const f16 = buildSubsunGlintShaderWgsl(true);

    expect(f32).toBe(SUBSUN_GLINT_SHADER_WGSL);
    expect(f16).toBe(SUBSUN_GLINT_SHADER_F16_WGSL);
    expect(f32).not.toContain('enable f16;');
    expect(f16).toContain('enable f16;');

    for (const src of [f32, f16]) {
      expect(src).toContain('clampSubsunGlintHdr(');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\batan2\s*\(|\basin\s*\(/);
      expect(src).not.toMatch(/\bdFdx|\bdFdy|\bdpdx|\bdpdy|\bfwidth/);
      expect(src).not.toMatch(/\bdiscard\s*;/);

      const fsBody = src.slice(src.indexOf('fn fs('));
      const hemiIdx = fsBody.indexOf('rd.z >= 0.02');
      const angIdx = fsBody.indexOf('cosAng < SG_OUTER_COS_MIN');
      const depthIdx = fsBody.indexOf('textureLoad(depthTex');
      expect(hemiIdx).toBeGreaterThan(-1);
      expect(angIdx).toBeGreaterThan(hemiIdx);
      expect(depthIdx).toBeGreaterThan(angIdx);

      const re = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
      let match: RegExpExecArray | null = re.exec(src);
      let checked = 0;
      while (match) {
        expect(Number(match[1])).toBeLessThan(Number(match[2]));
        checked++;
        match = re.exec(src);
      }
      expect(checked).toBeGreaterThanOrEqual(1);
      expect(fsBody).toContain('smoothstep(SG_OUTER_COS_MIN, 0.974,');
      expect(fsBody).toContain('smoothstep(minDist, minDist + 300.0,');
      expect(src).toContain('override SG_HW_DEPTH: bool = false;');
      expect(src).toContain('textureDimensions(depthTex, 0)');
    }
  });

  it('mirrors subsun to -sunElevRad, bounds quad tightly, enforces HDR cap (0.36), and freezes 0-byte under reducedMotion', async () => {
    expect(computeSubsunGlintStrength(200, 0.35, 1.0, 1.0)).toBe(0);
    expect(computeSubsunGlintStrength(SUBSUN_GLINT_MIN_ALT_M, 0.35, 1.0, 1.0)).toBeGreaterThan(0.2);
    expect(computeSubsunGlintStrength(1200, 0.35, 1.0, 1.0)).toBeGreaterThan(0.85);
    expect(computeSubsunGlintStrength(1200, 1.25, 1.0, 1.0)).toBe(0);

    const scratch = createSubsunGlintPackScratch();
    const out = makePackOut();
    const u = new Float32Array(SUBSUN_GLINT_UNIFORM_FLOATS);
    const sunElev = 0.36;
    const sunDir: readonly [number, number, number] = [Math.cos(sunElev), 0, Math.sin(sunElev)];
    const view = makeHighView({ yaw: 0, pitch: -sunElev, h: 1000 });

    packSubsunGlintUniformsInto(
      u,
      makeOpenRing(),
      view,
      1920,
      1080,
      8.0,
      true,
      false,
      scratch,
      { sunDir, sunVisible: 1.0 },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(out.strength).toBeGreaterThan(0.75);
    // Mirrored subsun vector must have exact negated z = -sin(sunElev).
    expect(u[12]).toBeCloseTo(sunDir[0], 5);
    expect(u[13]).toBeCloseTo(sunDir[1], 5);
    expect(u[14]).toBeCloseTo(-sunDir[2], 5);
    expect(u[27]).toBeCloseTo(SUBSUN_GLINT_HDR_CAP, 5);

    // Tight projected NDC quad covers far less than full screen.
    const qW = (u[30] ?? 1) - (u[28] ?? -1);
    const qH = (u[31] ?? 1) - (u[29] ?? -1);
    expect(qW * qH).toBeGreaterThan(0.05);
    expect(qW * qH).toBeLessThan(2.5);

    // Exact 0-byte reducedMotion freeze across +90 s.
    const uRmA = new Float32Array(SUBSUN_GLINT_UNIFORM_FLOATS);
    const uRmB = new Float32Array(SUBSUN_GLINT_UNIFORM_FLOATS);
    packSubsunGlintUniformsInto(
      uRmA,
      makeOpenRing(),
      view,
      1920,
      1080,
      2.0,
      true,
      true,
      scratch,
      { sunDir, sunVisible: 1.0 },
      out,
      false,
    );
    packSubsunGlintUniformsInto(
      uRmB,
      makeOpenRing(),
      view,
      1920,
      1080,
      92.0,
      true,
      true,
      scratch,
      { sunDir, sunVisible: 1.0 },
      out,
      false,
    );
    expect(uRmA[11]).toBe(0);
    expect(uRmB[11]).toBe(0);
    expect(Buffer.from(uRmA.buffer).equals(Buffer.from(uRmB.buffer))).toBe(true);

    // Warm CPU budget check (target 0.05 ms; CI 10x guard = 0.5 ms per AGENTS.md rule 9).
    const ring = makeOpenRing();
    let step = 0;
    const budget = await measureBudget(
      () => {
        packSubsunGlintUniformsInto(
          u,
          ring,
          view,
          1920,
          1080,
          8.0 + ++step * 0.016,
          true,
          false,
          scratch,
          { sunDir, sunVisible: 1.0 },
          out,
          false,
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.info(
      `[subsun-glint] CPU packSubsunGlintUniformsInto: normalised=${budget.normalisedMs.toFixed(5)} ms/frame`,
    );
    expect(budget.normalisedMs).toBeLessThan(0.5);
  });

  it('fast-skips low-altitude (<350m), night, high-sun, vacuum, wrecked, cylinder, away-from-subsun, zero-viewport, and disabled with 0 draws & 0 writeBuffers', async () => {
    const pass = new SubsunGlintPass();
    const { device, writes } = makeFakeDevice({ f16: true });
    const sunDir: readonly [number, number, number] = [Math.cos(0.36), 0, Math.sin(0.36)];

    await pass.init(device, makeOpenRing());
    expect(pass.usedF16).toBe(true);
    pass.setDebugOverride({ sunDir, sunVisible: 1.0 });

    // 1. Low-altitude (< 350 m)
    pass.encode(makeFakeContext({ view: { h: 120 } }).ctx);
    expect(pass.lastSkipReason).toBe('low-altitude');
    expect(pass.lastDrawCalls).toBe(0);

    // 2. Night (sunElev <= 0.05 or sunVisible <= 0.05)
    pass.setDebugOverride({ sunDir: [1, 0, 0.02], sunVisible: 1.0 });
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('night');
    expect(pass.lastDrawCalls).toBe(0);

    // 3. High-sun (> 1.15 rad)
    pass.setDebugOverride({ sunDir: [Math.cos(1.3), 0, Math.sin(1.3)], sunVisible: 1.0 });
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('high-sun');
    expect(pass.lastDrawCalls).toBe(0);

    // 4. Away-from-subsun (looking upward/opposite)
    pass.setDebugOverride({ sunDir, sunVisible: 1.0 });
    pass.encode(makeFakeContext({ view: { yaw: Math.PI, pitch: 0.3 } }).ctx);
    expect(pass.lastSkipReason).toBe('away-from-subsun');
    expect(pass.lastDrawCalls).toBe(0);

    // 5. Vacuum
    pass.setRing(makeOpenRing({ atmosphere: { density: 0.01, tintRGB: [0, 0, 0], haze: 0 } }));
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(pass.lastDrawCalls).toBe(0);

    // 6. Wrecked & closed O'Neill cylinder
    pass.setRing(makeOpenRing({ condition: 'wrecked' }));
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setRing(makeOpenRing({ ends: 'caps' }));
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(pass.lastDrawCalls).toBe(0);

    // 7. Disabled & zero-viewport
    pass.setRing(makeOpenRing());
    pass.setActive(false);
    pass.encode(makeFakeContext({}).ctx);
    expect(pass.lastSkipReason).toBe('disabled');
    expect(pass.lastDrawCalls).toBe(0);

    pass.setActive(true);
    pass.encode(makeFakeContext({ width: 0, height: 720 }).ctx);
    expect(pass.lastSkipReason).toBe('zero-viewport');
    expect(pass.lastDrawCalls).toBe(0);

    expect(writes.length).toBe(0);
    pass.destroy();
  });

  it('coalesces into depthless & read-only-depth sharedColorPass with HiFi-TAA dynres viewport, falls back on writable depth, and cancels stale async init', async () => {
    const pass = new SubsunGlintPass();
    const { device, writes, destroyedBuffers } = makeFakeDevice({ f16: false });
    await pass.init(device, makeOpenRing());
    const sunDir: readonly [number, number, number] = [Math.cos(0.36), 0, Math.sin(0.36)];
    pass.setDebugOverride({ sunDir, sunVisible: 1.0 });

    const depthless = makeFakeContext({
      width: 1280,
      height: 720,
      internalWidth: 640,
      internalHeight: 360,
      sharedMode: 'depthless',
    });
    pass.encode(depthless.ctx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(depthless.sharedViewports).toEqual([[0, 0, 640, 360]]);
    expect(depthless.sharedDraws).toEqual([SUBSUN_GLINT_VERTEX_COUNT]);
    expect(writes.length).toBe(1);

    const roDepth = makeFakeContext({
      width: 1280,
      height: 720,
      sharedMode: 'readonly-depth',
    });
    pass.encode(roDepth.ctx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    // Bit-exact unchanged uniforms deduplicate to 0 B uploaded!
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writes.length).toBe(1);

    const writable = makeFakeContext({
      width: 1280,
      height: 720,
      internalWidth: 640,
      internalHeight: 360,
      sharedMode: 'writable-depth',
    });
    pass.encode(writable.ctx);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastDrawCalls).toBe(1);
    expect(writable.standaloneViewports).toEqual([[0, 0, 640, 360]]);
    expect(writable.standaloneDraws).toEqual([SUBSUN_GLINT_VERTEX_COUNT]);

    const slow = makeFakeDevice({ delayMs: 25 });
    const pending = pass.init(slow.device, makeOpenRing());
    pass.destroy();
    await pending;
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(destroyedBuffers.length).toBeGreaterThanOrEqual(1);
  });

  it('handles extreme ts0 overflow, bounded animTimeS, trimmed mixed-case wrecked, f16->f32 fallback, and coalesced encode without standalone views', async () => {
    const ring = makeOpenRing();
    const wrapped = wrapSubsunGlintAbsS({ ts0: 1e305, s: 44.5 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);

    const scratch = createSubsunGlintPackScratch();
    const out = makePackOut();
    const u = new Float32Array(SUBSUN_GLINT_UNIFORM_FLOATS);
    const sunElev = 0.36;
    const sunDir: readonly [number, number, number] = [Math.cos(sunElev), 0, Math.sin(sunElev)];
    const noStarRing = { ...ring, star: undefined } as unknown as RingSpec;
    packSubsunGlintUniformsInto(
      u,
      noStarRing,
      makeHighView({ ts0: 1e305, s: 44.5, pitch: -sunElev }),
      1280,
      720,
      -55.25,
      true,
      false,
      scratch,
      { sunDir, sunVisible: 1.0 },
      out,
      false,
    );
    expect(out.skip).toBe(false);
    expect(u[11]).toBeGreaterThanOrEqual(0);
    expect(u[11]).toBeLessThan(3600);

    const wreckedMixed = { ...ring, condition: ' WRECKED ' } as unknown as RingSpec;
    packSubsunGlintUniformsInto(
      u,
      wreckedMixed,
      makeHighView({ pitch: -sunElev }),
      1280,
      720,
      10,
      true,
      false,
      scratch,
      { sunDir, sunVisible: 1.0 },
      out,
      false,
    );
    expect(out.reason).toBe('wrecked');

    let attempts = 0;
    let writeCount = 0;
    const f16FallbackDev = {
      features: { has: (feat: string) => feat === 'shader-f16' },
      createShaderModule: ({ code }: { code: string }) => ({ code }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: { vertex: { module: { code: string } } }) => {
        attempts++;
        if (desc.vertex.module.code.includes('enable f16;')) {
          throw new Error('simulated f16 compile rejection');
        }
        return { label: 'f32-fallback' };
      },
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer: () => {
          writeCount++;
        },
      },
    } as unknown as GPUDevice;

    const pass = new SubsunGlintPass({ reducedMotion: true });
    await pass.init(f16FallbackDev, ring);
    expect(attempts).toBe(3); // 1 rejected f16 + 2 f32 pipelines
    expect(pass.usedF16).toBe(false);

    // Coalesced sharedColorPass succeeds without standalone colorView/encoder.
    pass.setDebugOverride({ sunDir, sunVisible: 1.0 });
    let sharedDraws = 0;
    pass.encode({
      width: 1280,
      height: 720,
      timeS: 10,
      view: makeHighView({ pitch: -sunElev }),
      depthView: {} as GPUTextureView,
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {
            sharedDraws++;
          },
        },
      },
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(sharedDraws).toBe(1);
    expect(writeCount).toBe(1);

    // Missing beginRenderPass skips cleanly BEFORE writeBuffer.
    pass.encode({
      width: 1280,
      height: 720,
      timeS: 20,
      view: makeHighView({ pitch: -sunElev }),
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {},
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCount).toBe(1);

    pass.destroy();
  });
});
