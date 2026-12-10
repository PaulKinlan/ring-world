import { PASS_ORDER, type RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  isStarwellBeamInOneillWindow,
  MAX_STARWELL_BEAMS,
  packStarwellBeamsInto,
  STARWELL_BEAMS_STORAGE_FLOATS,
  STARWELL_BEAMS_UNIFORM_FLOATS,
  STARWELL_BEAMS_WCAG_MAX_PULSE_HZ,
  type StarwellBeamRenderInput,
  safeStarwellDeltaS,
  starwellKindToId,
  starwellOneillBandPairCount,
  wrapStarwellAbsS,
} from './beams.ts';
import * as localPassModule from './pass.ts';
import createStarwellBeamsPass, {
  buildStarwellBeamsShaderWgsl,
  flag,
  STARWELL_BEAMS_HDR_CAP,
  STARWELL_BEAMS_PASS_ORDER,
  STARWELL_BEAMS_SHADER_F16_WGSL,
  STARWELL_BEAMS_SHADER_WGSL,
  type StarwellBeamsPass,
} from './pass.ts';

function sampleBeams(): StarwellBeamRenderInput[] {
  return [
    {
      pos: { ts0: 0, s: 1200, u: -40, h: -60 },
      radiusM: 28,
      heightM: 760,
      intensity: 1.0,
      kind: 'skylight',
      phaseOffset: 0.15,
    },
    {
      pos: { ts0: 0, s: 1950, u: 90, h: -110 },
      radiusM: 34,
      heightM: 920,
      intensity: 0.9,
      kind: 'biovent',
      phaseOffset: 0.42,
    },
  ];
}

function makeFakeDevice(options: { hasF16?: boolean } = {}) {
  const createdBuffers: Array<{ destroy: ReturnType<typeof vi.fn>; label?: string }> = [];
  const queueWrites: number[] = [];
  const shaderCodes: string[] = [];
  const pipelineDescs: Array<{
    label?: string;
    constants?: Record<string, number>;
    depthStencil?: GPUDepthStencilState;
  }> = [];
  const bglEntries: GPUBindGroupLayoutEntry[][] = [];
  const device = {
    features: new Set<string>(options.hasF16 ? ['shader-f16'] : []),
    queue: {
      writeBuffer: vi.fn(
        (_buf: unknown, _off: number, _data: unknown, _doff: number, len: number) => {
          queueWrites.push(len);
        },
      ),
    },
    createShaderModule: vi.fn((desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return { label: 'shader' };
    }),
    createBindGroupLayout: vi.fn((desc: GPUBindGroupLayoutDescriptor) => {
      bglEntries.push([...desc.entries]);
      return { label: 'bgl' };
    }),
    createPipelineLayout: vi.fn(() => ({ label: 'layout' })),
    createBuffer: vi.fn((desc: { label?: string }) => {
      const b = { destroy: vi.fn(), label: desc.label };
      createdBuffers.push(b);
      return b;
    }),
    createRenderPipelineAsync: vi.fn(async (desc: GPURenderPipelineDescriptor) => {
      pipelineDescs.push({
        label: desc.label,
        constants: desc.fragment?.constants,
        depthStencil: desc.depthStencil,
      });
      return { label: desc.label };
    }),
    createBindGroup: vi.fn(() => ({ label: 'bg' })),
  } as unknown as GPUDevice;
  return { device, createdBuffers, queueWrites, shaderCodes, pipelineDescs, bglEntries };
}

describe('StarwellBeamsPass (CPU contracts, packing, guards & WGSL)', () => {
  it('auto-discovers via passes.ts, respects flag gating, and exposes clean WGSL', () => {
    const discovered = [{ id: 'starwell-beams', module: localPassModule }] satisfies PassEntry[];
    const entry = discovered.find((p) => p.id === 'starwell-beams');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe('starwell-beams');
    expect(flag).toBe('starwell-beams');
    expect(STARWELL_BEAMS_PASS_ORDER).toBe(PASS_ORDER.clouds + 46);

    const bareEntries = enabledPasses(discovered, new Set());
    expect(bareEntries.some((p) => p.id === 'starwell-beams')).toBe(false);

    const flaggedEntries = enabledPasses(discovered, new Set(['starwell-beams']));
    const flaggedEntry = flaggedEntries.find((p) => p.id === 'starwell-beams');
    expect(flaggedEntry).toBeDefined();
    const pass = flaggedEntry?.module.default();
    expect(pass?.order).toBe(STARWELL_BEAMS_PASS_ORDER);

    expect(STARWELL_BEAMS_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(STARWELL_BEAMS_SHADER_WGSL).toContain('1e-8');
    expect(STARWELL_BEAMS_SHADER_WGSL).toContain('textureLoad(depthTex');
    expect(STARWELL_BEAMS_SHADER_WGSL).not.toContain('enable f16;');
    expect(STARWELL_BEAMS_SHADER_WGSL).not.toMatch(/\bnormalize\s*\(/);
    expect(STARWELL_BEAMS_SHADER_WGSL).not.toMatch(/\bwhile\s*\(\s*true\s*\)/);
    expect(STARWELL_BEAMS_WCAG_MAX_PULSE_HZ).toBeLessThanOrEqual(0.25);
  });

  it('packs coordinates with deltaPosS wrap, vacuum gate, and reducedMotion pulse clamp', () => {
    const ring = debugRing();
    const uOut = new Float32Array(STARWELL_BEAMS_UNIFORM_FLOATS);
    const sOut = new Float32Array(STARWELL_BEAMS_STORAGE_FLOATS);
    const beams = sampleBeams();

    // Vacuum skips completely.
    expect(
      packStarwellBeamsInto(
        uOut,
        sOut,
        beams,
        { ts0: 0, s: 0, u: 0, h: 45 },
        ring.circumferenceM,
        12,
        false,
        [1, 0, 0],
        [0, 0, 1],
        0.9,
        0,
      ),
    ).toBe(0);

    // Sunlit atmosphere packs deterministically and wraps across ts0 seam.
    const count = packStarwellBeamsInto(
      uOut,
      sOut,
      [
        ...beams,
        ...Array.from({ length: MAX_STARWELL_BEAMS }, (_, idx) => ({
          pos: { ts0: 0, s: 2500 + idx * 100, u: 0, h: 0 },
          radiusM: 20,
          heightM: 500,
          intensity: 0.7,
          kind: 'uplink' as const,
        })),
      ],
      { ts0: 0, s: 0, u: 0, h: 45 },
      ring.circumferenceM,
      12,
      false,
      [0, 0, 0], // triggers fallback norm guard
      [0, 0, 1],
      0.85,
      1.0,
    );
    expect(count).toBe(MAX_STARWELL_BEAMS);
    expect(sOut[0]).toBe(1200);
    expect(uOut[0]).toBe(MAX_STARWELL_BEAMS);
    expect(uOut[3]).toBeLessThanOrEqual(STARWELL_BEAMS_WCAG_MAX_PULSE_HZ);
    expect(uOut[4]).toBe(1);
    expect(starwellKindToId('skylight')).toBe(0);
    expect(starwellKindToId('biovent')).toBe(1);
    expect(starwellKindToId('uplink')).toBe(2);

    // reducedMotion zeros pulseHz cleanly.
    packStarwellBeamsInto(
      uOut,
      sOut,
      beams,
      { ts0: 0, s: 0, u: 0, h: 45 },
      ring.circumferenceM,
      12,
      true,
      [1, 0, 0],
      [0, 0, 1],
      0.85,
      1.0,
    );
    expect(uOut[2]).toBe(1);
    expect(uOut[3]).toBe(0);
  });

  it('guards inactive/empty/vacuum/zero-viewport, #initToken overlap, sharedColorPass try/finally, and idempotent destroy', async () => {
    const ring = debugRing();
    const pass = createStarwellBeamsPass() as StarwellBeamsPass;

    // Overlap init calls: older init should destroy stale buffers cleanly on completion.
    const { device, createdBuffers } = makeFakeDevice();
    let resolveFirstPipeline!: (v: unknown) => void;
    const firstPending = new Promise((res) => {
      resolveFirstPipeline = res;
    });
    let callIdx = 0;
    (device.createRenderPipelineAsync as ReturnType<typeof vi.fn>).mockImplementation(() => {
      callIdx++;
      if (callIdx === 1) return firstPending;
      return Promise.resolve({ label: 'new-pipe' });
    });

    const p1 = pass.init(device, ring);
    const p2 = pass.init(device, ring);
    await p2;
    resolveFirstPipeline({ label: 'stale-pipe' });
    await p1;

    // Aborted p1 never allocates buffers; only active p2 owns the 2 live buffers.
    expect(createdBuffers.length).toBe(2);
    expect(pass.isInitialized).toBe(true);

    const depthTex = { width: 128, height: 72 } as unknown as GPUTexture;
    const sharedCmds: string[] = [];
    const sharedRp = {
      setViewport: vi.fn((_x: number, _y: number, w: number) => sharedCmds.push(`vp:${w}`)),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(() => sharedCmds.push('pipe')),
      setBindGroup: vi.fn(() => sharedCmds.push('bg')),
      draw: vi.fn(() => sharedCmds.push('draw')),
    } as unknown as GPURenderPassEncoder;

    const baseCtx = {
      encoder: {
        beginRenderPass: vi.fn(() => {
          throw new Error('must not beginRenderPass when coalesced or skipped');
        }),
      } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ts0: 0, s: 0, u: 0, h: 45, yaw: 0, pitch: 0 },
      width: 128,
      height: 72,
      timeS: 4,
      dtS: 1 / 60,
      frameIndex: 1,
      targets: { depth: depthTex, internalWidth: 96, internalHeight: 54 },
      sharedColorPass: { encoder: sharedRp, hasDepth: false },
    };

    // Empty beams -> skip
    pass.encode(baseCtx as unknown as Parameters<StarwellBeamsPass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('empty');

    // Inactive -> skip
    pass.setBeams(sampleBeams());
    pass.setActive(false);
    pass.encode(baseCtx as unknown as Parameters<StarwellBeamsPass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('inactive');

    // Vacuum -> skip
    pass.setActive(true);
    const vacRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    pass.setRing(vacRing);
    pass.encode(baseCtx as unknown as Parameters<StarwellBeamsPass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('vacuum');

    // Zero & NaN viewport -> skip
    pass.setRing(ring);
    pass.encode({ ...baseCtx, width: 0 } as unknown as Parameters<StarwellBeamsPass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('zero-viewport');
    pass.encode({
      ...baseCtx,
      width: Number.NaN,
    } as unknown as Parameters<StarwellBeamsPass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('zero-viewport');

    // Coalesced draw sets internal viewport and does NOT restore ctx.width/ctx.height over internalWidth.
    pass.encode(baseCtx as unknown as Parameters<StarwellBeamsPass['encode']>[0]);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastInstanceCount).toBe(2);
    expect(sharedCmds).toEqual(['vp:96', 'pipe', 'bg', 'draw']);

    // Read-only depth sharedColorPass also coalesces using the read-only depth pipeline.
    sharedCmds.length = 0;
    pass.encode({
      ...baseCtx,
      targets: { depth: depthTex, internalWidth: Number.NaN, internalHeight: 0 },
      sharedColorPass: { encoder: sharedRp, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as Parameters<StarwellBeamsPass['encode']>[0]);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sharedCmds).toEqual(['vp:128', 'pipe', 'bg', 'draw']);

    // Writable depth sharedColorPass cannot coalesce and falls back to standalone beginRenderPass
    // with 5-arg applySharedColorViewport & nested try/finally view cleanup.
    let standaloneBegins = 0;
    let standaloneEnds = 0;
    const standaloneSetViewport = vi.fn();
    const standaloneSetScissorRect = vi.fn();
    const standaloneColorAttachments: Array<Iterable<GPURenderPassColorAttachment | null>> = [];
    pass.encode({
      ...baseCtx,
      encoder: {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          standaloneBegins++;
          standaloneColorAttachments.push(desc.colorAttachments);
          return {
            setViewport: standaloneSetViewport,
            setScissorRect: standaloneSetScissorRect,
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: vi.fn(),
            end: vi.fn(() => {
              standaloneEnds++;
            }),
          };
        }),
      } as unknown as GPUCommandEncoder,
      sharedColorPass: { encoder: sharedRp, hasDepth: true, hasReadOnlyDepth: false },
    } as unknown as Parameters<StarwellBeamsPass['encode']>[0]);
    expect(pass.lastCoalesced).toBe(false);
    expect(standaloneBegins).toBe(1);
    expect(standaloneEnds).toBe(1);
    expect(standaloneSetViewport).toHaveBeenCalledWith(0, 0, 96, 54, 0, 1);
    expect(standaloneSetScissorRect).toHaveBeenCalledWith(0, 0, 96, 54);
    expect(Array.from(standaloneColorAttachments[0] ?? [])[0]?.view).toBeUndefined();

    // Nested try/finally clears #colorAttachment.view even if standalone rp.end() throws.
    expect(() =>
      pass.encode({
        ...baseCtx,
        encoder: {
          beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
            standaloneColorAttachments.push(desc.colorAttachments);
            return {
              setViewport: vi.fn(),
              setScissorRect: vi.fn(),
              setPipeline: vi.fn(),
              setBindGroup: vi.fn(),
              draw: vi.fn(),
              end: vi.fn(() => {
                throw new Error('simulated rp.end throw');
              }),
            };
          }),
        } as unknown as GPUCommandEncoder,
        sharedColorPass: undefined,
      } as unknown as Parameters<StarwellBeamsPass['encode']>[0]),
    ).toThrow('simulated rp.end throw');
    expect(Array.from(standaloneColorAttachments.at(-1) ?? [])[0]?.view).toBeUndefined();

    // Idempotent destroy cleans up live buffers without throwing.
    pass.destroy();
    pass.destroy();
    expect(pass.isInitialized).toBe(false);
    expect(createdBuffers[0]?.destroy).toHaveBeenCalledTimes(1);
    expect(createdBuffers[1]?.destroy).toHaveBeenCalledTimes(1);
  });

  it('creates depthless and read-only depth pipelines with shader-f16/f32 fallback, WGSL hygiene, and Option B glass exclusion', async () => {
    expect(STARWELL_BEAMS_HDR_CAP).toBeLessThanOrEqual(1.45);
    expect(STARWELL_BEAMS_SHADER_WGSL).not.toContain('enable f16;');
    expect(STARWELL_BEAMS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(buildStarwellBeamsShaderWgsl(true)).toBe(STARWELL_BEAMS_SHADER_F16_WGSL);
    for (const wgsl of [STARWELL_BEAMS_SHADER_WGSL, STARWELL_BEAMS_SHADER_F16_WGSL]) {
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).not.toMatch(/\b(fwidth|dpdx|dpdy)\s*\(/);
      for (const m of wgsl.matchAll(
        /\bsmoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    const ring = debugRing();
    const {
      device: f16Device,
      shaderCodes: f16Codes,
      pipelineDescs,
    } = makeFakeDevice({ hasF16: true });
    const passF16 = createStarwellBeamsPass() as StarwellBeamsPass;
    await passF16.init(f16Device, ring);
    expect(passF16.usingF16).toBe(true);
    expect(f16Codes[0]).toContain('enable f16;');
    expect(pipelineDescs.length).toBe(2);
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(pipelineDescs[1]?.depthStencil?.depthCompare).toBe('always');
    expect(pipelineDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);
    passF16.destroy();
    expect(passF16.usingF16).toBe(false);

    const { device: f32Device, shaderCodes: f32Codes } = makeFakeDevice({ hasF16: false });
    const passF32 = createStarwellBeamsPass() as StarwellBeamsPass;
    await passF32.init(f32Device, ring);
    expect(passF32.usingF16).toBe(false);
    expect(f32Codes[0]).not.toContain('enable f16;');
    passF32.destroy();

    // O'Neill Option B glass window exclusion for BOTH even (6) and odd (3) bands + reducedMotion time freeze.
    for (const bands of [6, 3]) {
      const cyl: RingSpec = {
        ...ring,
        radiusM: 3200,
        circumferenceM: 20_480,
        widthM: 24_000,
        ends: 'caps',
        bands,
      };
      const landPos = { ts0: 0, s: cyl.circumferenceM * (1 / 12), u: 0, h: -20 };
      const winPos = { ts0: 0, s: cyl.circumferenceM * (3 / 12), u: 0, h: -20 };
      expect(isStarwellBeamInOneillWindow(cyl, landPos, 24)).toBe(false);
      expect(isStarwellBeamInOneillWindow(cyl, winPos, 24)).toBe(true);

      const uOut = new Float32Array(STARWELL_BEAMS_UNIFORM_FLOATS);
      const sOut = new Float32Array(STARWELL_BEAMS_STORAGE_FLOATS);
      const packedCount = packStarwellBeamsInto(
        uOut,
        sOut,
        [
          { pos: landPos, radiusM: 24, heightM: 400, intensity: 1.0, kind: 'skylight' },
          { pos: winPos, radiusM: 24, heightM: 400, intensity: 1.0, kind: 'biovent' },
        ],
        landPos,
        cyl.circumferenceM,
        45,
        true,
        [1, 0, 0],
        [0, 0, 1],
        0.9,
        1.0,
        cyl,
      );
      expect(packedCount).toBe(1);
      expect(uOut[1]).toBe(0); // reducedMotion freezes timeS to exact 0
    }
  });

  it('hardens overflow-safe wrap, defaulted Option B bands, shader-f16 fallback, Metal-3 WGSL hygiene, coalescing without standalone views & 0-byte dedup', async () => {
    for (const src of [STARWELL_BEAMS_SHADER_WGSL, STARWELL_BEAMS_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\b([a-zA-Z_]\w*(?:\.\w+)?)\s*([=!]=)\s*\1\b/);
      expect(src).not.toMatch(/\bdiscard\s*;/);
      expect(src).toContain('clampStarwellHdr(');
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
    }

    const ring = debugRing();
    const circ = ring.circumferenceM;
    const hugeTs0 = 5 * 2 ** 1018;
    const wrapped = wrapStarwellAbsS({ ts0: hugeTs0, s: 14 }, circ);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(circ);
    expect(safeStarwellDeltaS({ ts0: hugeTs0, s: 10 }, { ts0: hugeTs0, s: 52 }, circ)).toBeCloseTo(
      42,
      6,
    );

    const cylDefault = {
      ...ring,
      ends: 'caps' as const,
      generator: '  ONEILL-BANDED-V1  ',
      bands: undefined,
    };
    expect(starwellOneillBandPairCount(cylDefault)).toBe(3);
    expect(
      isStarwellBeamInOneillWindow(cylDefault, { ts0: 0, s: circ * (3 / 12), u: 0, h: -20 }, 24),
    ).toBe(true);
    expect(starwellOneillBandPairCount({ ...cylDefault, bands: 0 })).toBe(0);
    expect(starwellOneillBandPairCount({ ...cylDefault, ends: 'rim' })).toBe(0);

    // f16 compile failure -> f32 fallback + coalesced draw without standalone colorView/encoder + 0-byte steady-state dedup.
    let moduleAttempts = 0;
    const writeBuffer = vi.fn();
    const device = {
      features: new Set(['shader-f16']),
      createShaderModule: vi.fn((desc: { code: string }) => {
        moduleAttempts++;
        return { isF16: desc.code.includes('enable f16;') };
      }),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipelineAsync: vi.fn(
        async (desc: { vertex?: { module?: { isF16?: boolean } } }) => {
          if (desc.vertex?.module?.isF16) {
            throw new Error('simulated f16 compile error');
          }
          return { label: 'f32-fallback' };
        },
      ),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      createBindGroup: vi.fn(() => ({})),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = createStarwellBeamsPass() as StarwellBeamsPass;
    await pass.init(device, ring);
    expect(moduleAttempts).toBe(2);
    expect(pass.usingF16).toBe(false);

    pass.setBeams(sampleBeams());
    pass.setReducedMotion(true);

    // Missing standalone encoder.beginRenderPass skips strictly before writeBuffer.
    pass.encode({
      device,
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      ring,
      view: { ts0: 0, s: 1200, u: 0, h: 10, yaw: 0, pitch: 0 },
      width: 1280,
      height: 720,
      timeS: 5,
    } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    // Coalesced sharedColorPass works without standalone colorView/encoder and deduplicates static uploads to 0 B.
    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    };
    const coalescedCtx = {
      device,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      ring,
      view: { ts0: 0, s: 1200, u: 0, h: 10, yaw: 0, pitch: 0 },
      width: 1280,
      height: 720,
      timeS: 5,
      sharedColorPass: {
        encoder: sharedEnc as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
    } as never;

    pass.encode(coalescedCtx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    const writesAfterFirst = writeBuffer.mock.calls.length;

    pass.encode(coalescedCtx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer.mock.calls.length).toBe(writesAfterFirst);
    pass.destroy();
  });
});
