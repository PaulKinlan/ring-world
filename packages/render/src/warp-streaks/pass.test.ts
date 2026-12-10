// Unit tests for WarpStreaksPass (`?flags=warp-streaks`, order 358, Refs #736):
// auto-discovery, WGSL f32/f16 hygiene, speed/boost/underground/walk/reduced-motion/NaN
// fast-skip gates, #initToken/OOM/coalescing/try-finally/destroy lifecycle, and Rule-9 measureBudget.
import { PASS_ORDER } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  packWarpStreaksUniformsInto,
  WARP_STREAKS_CENTER_EXCLUSION_RADIUS,
  WARP_STREAKS_FLAG,
  WARP_STREAKS_INNER_RADIUS,
  WARP_STREAKS_MAX_HDR,
  WARP_STREAKS_PASS_ORDER,
  WARP_STREAKS_UNIFORM_BYTES,
  WARP_STREAKS_UNIFORM_FLOATS,
  type WarpStreaksMotionState,
} from './model.ts';
import * as localPassModule from './pass.ts';
import createWarpStreaksPass, {
  buildWarpStreaksShaderWgsl,
  flag,
  WARP_STREAKS_SHADER_F16_WGSL,
  WARP_STREAKS_SHADER_WGSL,
  type WarpStreaksPass,
} from './pass.ts';

function makeFakeDevice(opts: { hasF16?: boolean; failBuffer?: boolean } = {}) {
  const createdBuffers: Array<{ destroy: ReturnType<typeof vi.fn>; label?: string; size: number }> =
    [];
  const shaderCodes: string[] = [];
  let pipeIdx = 0;

  const device = {
    features: {
      has: vi.fn((feat: string) => Boolean(opts.hasF16 && feat === 'shader-f16')),
    },
    queue: {
      writeBuffer: vi.fn(),
    },
    createShaderModule: vi.fn((desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return { label: 'shader' };
    }),
    createBindGroupLayout: vi.fn(() => ({ label: 'bgl' })),
    createPipelineLayout: vi.fn(() => ({ label: 'layout' })),
    createBuffer: vi.fn((desc: { label?: string; size: number }) => {
      if (opts.failBuffer) throw new Error('simulated OOM');
      const b = { destroy: vi.fn(), label: desc.label, size: desc.size };
      createdBuffers.push(b);
      return b;
    }),
    createRenderPipelineAsync: vi.fn(async (desc: { label?: string }) => ({
      label: desc.label ?? `pipe-${++pipeIdx}`,
    })),
    createBindGroup: vi.fn(() => ({ label: 'bg' })),
  } as unknown as GPUDevice;

  return { device, createdBuffers, shaderCodes };
}

describe('WarpStreaksPass (CPU gates, WGSL hygiene, lifecycle & budget)', () => {
  it('auto-discovers behind ?flags=warp-streaks and emits clean conditional f32/f16 WGSL', () => {
    const all = [{ id: 'warp-streaks', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'warp-streaks');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(WARP_STREAKS_FLAG);
    expect(flag).toBe('warp-streaks');
    expect(WARP_STREAKS_PASS_ORDER).toBe(PASS_ORDER.clouds + 48);

    expect(enabledPasses(all, new Set()).some((p) => p.id === 'warp-streaks')).toBe(false);
    const enabled = enabledPasses(all, new Set([flag])).find((p) => p.id === 'warp-streaks');
    expect(enabled).toBeDefined();
    expect(enabled?.module.default().order).toBe(WARP_STREAKS_PASS_ORDER);

    const f32Wgsl = buildWarpStreaksShaderWgsl(false);
    const f16Wgsl = buildWarpStreaksShaderWgsl(true);
    expect(f32Wgsl).toBe(WARP_STREAKS_SHADER_WGSL);
    expect(f16Wgsl).toBe(WARP_STREAKS_SHADER_F16_WGSL);
    expect(WARP_STREAKS_MAX_HDR).toBe(2.6);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias wsf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias wsf16 = f16;');

    for (const wgsl of [f32Wgsl, f16Wgsl]) {
      expect(wgsl).toContain('WS_HARD_EXCLUSION_R');
      expect(wgsl).toContain('const WS_MAX_HDR: f32 = 2.6;');
      expect(wgsl).toContain('clampWarpStreaksHdr(');
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      expect(wgsl).not.toMatch(/\b(workgroupBarrier|storageBarrier)\b/);
      expect(wgsl).not.toMatch(/\bwhile\s*\(\s*true\s*\)/);
      expect(wgsl).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
    }
  });

  it('enforces speed/boost thresholds, center exclusion >= 0.42, underground/walk/reduced-motion/NaN skips', () => {
    expect(WARP_STREAKS_UNIFORM_BYTES).toBe(64);
    expect(WARP_STREAKS_UNIFORM_BYTES % 16).toBe(0);
    expect(WARP_STREAKS_INNER_RADIUS).toBeGreaterThanOrEqual(WARP_STREAKS_CENTER_EXCLUSION_RADIUS);

    const ring = debugRing();
    const out = new Float32Array(WARP_STREAKS_UNIFORM_FLOATS);

    // Threshold boundary: speed = 90 && boost = 0.25 skips cleanly.
    expect(
      packWarpStreaksUniformsInto(out, { speedMps: 90, boost: 0.25 }, ring, 50, 5, 16 / 9, false)
        .reason,
    ).toBe('slow');

    // Speed > 90 activates cleanly.
    const fast = packWarpStreaksUniformsInto(
      out,
      { speedMps: 260, boost: 0, mode: 'flycycle' },
      ring,
      50,
      5,
      16 / 9,
      false,
    );
    expect(fast.active).toBe(true);
    expect(fast.reason).toBe('ok');
    expect(fast.intensity).toBeGreaterThan(0);
    expect(out[4]).toBeGreaterThanOrEqual(WARP_STREAKS_CENTER_EXCLUSION_RADIUS);

    // Boost > 0.25 activates overdrive cleanly even below 90 m/s.
    const boostOnly = packWarpStreaksUniformsInto(
      out,
      { speedMps: 60, boost: 0.9, mode: 'ship' },
      ring,
      50,
      5,
      16 / 9,
      false,
    );
    expect(boostOnly.active).toBe(true);
    expect(boostOnly.overdriveMix).toBeGreaterThan(0.5);

    // Walking & swimming fast-skip.
    expect(
      packWarpStreaksUniformsInto(
        out,
        { speedMps: 300, boost: 1, mode: 'walk' },
        ring,
        50,
        5,
        16 / 9,
        false,
      ).reason,
    ).toBe('walking');
    expect(
      packWarpStreaksUniformsInto(
        out,
        { speedMps: 300, boost: 1, mode: 'swim' },
        ring,
        50,
        5,
        16 / 9,
        false,
      ).reason,
    ).toBe('walking');

    // Underground flag & altitude below datum fast-skip.
    expect(
      packWarpStreaksUniformsInto(
        out,
        { speedMps: 300, boost: 1, underground: true },
        ring,
        50,
        5,
        16 / 9,
        false,
      ).reason,
    ).toBe('underground');
    expect(
      packWarpStreaksUniformsInto(out, { speedMps: 300, boost: 1 }, ring, -5, 5, 16 / 9, false)
        .reason,
    ).toBe('underground');

    // prefers-reduced-motion: reduce -> strict 0-draw skip.
    expect(
      packWarpStreaksUniformsInto(out, { speedMps: 500, boost: 1.2 }, ring, 50, 5, 16 / 9, true)
        .reason,
    ).toBe('reduced-motion');

    // NaN / Infinity inputs -> strict 0-draw skip ('invalid-input'), zero NaNs written.
    const badStates: readonly [WarpStreaksMotionState, number, number, number][] = [
      [{ speedMps: Number.NaN, boost: 1 }, 50, 5, 16 / 9],
      [{ speedMps: Number.POSITIVE_INFINITY, boost: 1 }, 50, 5, 16 / 9],
      [{ speedMps: 300, boost: Number.NaN }, 50, 5, 16 / 9],
      [{ speedMps: 300, boost: 1 }, Number.NaN, 5, 16 / 9],
      [{ speedMps: 300, boost: 1 }, 50, Number.POSITIVE_INFINITY, 16 / 9],
      [{ speedMps: 300, boost: 1 }, 50, 5, Number.NaN],
    ];
    for (const [st, vh, t, asp] of badStates) {
      const r = packWarpStreaksUniformsInto(out, st, ring, vh, t, asp, false);
      expect(r.active).toBe(false);
      expect(r.reason).toBe('invalid-input');
    }
  });

  it('guards shader-f16 detection, #initToken overlap, OOM cleanup, coalescing, try/finally, and idempotent destroy', async () => {
    const ring = debugRing();

    // 1. shader-f16 enabled when supported.
    const f16Dev = makeFakeDevice({ hasF16: true });
    const pass = createWarpStreaksPass() as WarpStreaksPass;
    await pass.init(f16Dev.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(f16Dev.shaderCodes[0]).toContain('enable f16;');
    pass.destroy();
    expect(pass.lastUsedF16).toBe(false);

    // 1b. shader-f16 pipeline failure falls back cleanly to f32 without throwing.
    const f16FallbackDev = makeFakeDevice({ hasF16: true });
    let fbCalls = 0;
    (
      f16FallbackDev.device.createRenderPipelineAsync as ReturnType<typeof vi.fn>
    ).mockImplementation(async (desc: { label?: string }) => {
      fbCalls++;
      if (fbCalls === 1) throw new Error('simulated f16 compile error');
      return { label: desc.label ?? `pipe-fb-${fbCalls}` };
    });
    await pass.init(f16FallbackDev.device, ring);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(f16FallbackDev.shaderCodes.length).toBe(2);
    expect(f16FallbackDev.shaderCodes[0]).toContain('enable f16;');
    expect(f16FallbackDev.shaderCodes[1]).not.toContain('enable f16;');
    pass.destroy();

    // 2. OOM inside init throws cleanly without leaving initialized state.
    const oomDev = makeFakeDevice({ failBuffer: true });
    await expect(pass.init(oomDev.device, ring)).rejects.toThrow('simulated OOM');
    expect(pass.isInitialized).toBe(false);

    // 3. #initToken overlap preemption: stale init aborts before allocating buffers.
    const dev = makeFakeDevice({ hasF16: false });
    let resolveFirst!: (v: unknown) => void;
    const firstPending = new Promise((r) => {
      resolveFirst = r;
    });
    let callCount = 0;
    (dev.device.createRenderPipelineAsync as ReturnType<typeof vi.fn>).mockImplementation(
      (desc: { label?: string }) => {
        callCount++;
        if (callCount === 1) return firstPending;
        return Promise.resolve({ label: desc.label ?? `pipe-${callCount}` });
      },
    );
    const p1 = pass.init(dev.device, ring);
    const p2 = pass.init(dev.device, ring);
    await p2;
    resolveFirst({ label: 'stale-pipe' });
    await p1;
    expect(pass.usingF16).toBe(false);
    expect(dev.createdBuffers.length).toBe(1);

    // 4. Coalescing (both depthless & depth-attached sharedColorPass) + standalone try/finally.
    const cmds: string[] = [];
    const sharedRp = {
      setViewport: vi.fn((_x: number, _y: number, w: number) => cmds.push(`vp:${w}`)),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn((p: { label?: string }) => cmds.push(`pipe:${p.label}`)),
      setBindGroup: vi.fn(() => cmds.push('bg')),
      draw: vi.fn((v: number, inst?: number) => cmds.push(`draw:${v}x${inst ?? 1}`)),
    } as unknown as GPURenderPassEncoder;

    const baseCtx = {
      encoder: {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch: 0 },
      width: 128,
      height: 72,
      timeS: 4.5,
      targets: { internalWidth: 96, internalHeight: 54 },
      sharedColorPass: { encoder: sharedRp, hasDepth: false },
    };

    pass.setMotionState({ speedMps: 360, boost: 1.0, mode: 'ship' });
    pass.encode(baseCtx as unknown as Parameters<WarpStreaksPass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(WARP_STREAKS_UNIFORM_BYTES);
    expect(cmds).toEqual(['vp:96', 'pipe:warp-streaks', 'bg', 'draw:4x96']);

    // Depth-attached & hasReadOnlyDepth sharedColorPass select the readOnlyDepth companion
    // pipeline even without standalone colorView/encoder, and skip redundant uniform writes.
    cmds.length = 0;
    pass.encode({
      ...baseCtx,
      colorView: undefined,
      encoder: undefined,
      sharedColorPass: { encoder: sharedRp, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as Parameters<WarpStreaksPass['encode']>[0]);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(cmds).toEqual(['vp:96', 'pipe:warp-streaks (ro-depth)', 'bg', 'draw:4x96']);

    // Missing standalone beginRenderPass skips BEFORE writeBuffer.
    vi.mocked(dev.device.queue.writeBuffer).mockClear();
    pass.encode({
      ...baseCtx,
      timeS: 9.25,
      sharedColorPass: undefined,
      encoder: {} as unknown as GPUCommandEncoder,
    } as unknown as Parameters<WarpStreaksPass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastUploadedBytes).toBe(0);
    expect(dev.device.queue.writeBuffer).not.toHaveBeenCalled();

    // Disabled & reducedMotion fast-skip cleanly.
    pass.setEnabled(false);
    pass.encode(baseCtx as unknown as Parameters<WarpStreaksPass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('disabled');
    expect(pass.lastDrawCalls).toBe(0);
    pass.setEnabled(true);

    pass.setReducedMotion(true);
    pass.encode(baseCtx as unknown as Parameters<WarpStreaksPass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('reduced-motion');
    expect(pass.lastDrawCalls).toBe(0);
    pass.setReducedMotion(false);

    // Standalone fallback applies HiFi internal viewport/scissor and calls end() in finally even if draw() throws.
    let standaloneEnds = 0;
    const standaloneViewport = vi.fn();
    const standaloneScissor = vi.fn();
    const throwCtx = {
      ...baseCtx,
      sharedColorPass: undefined,
      encoder: {
        beginRenderPass: vi.fn(() => ({
          setViewport: standaloneViewport,
          setScissorRect: standaloneScissor,
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(() => {
            throw new Error('draw fail');
          }),
          end: vi.fn(() => {
            standaloneEnds++;
          }),
        })),
      } as unknown as GPUCommandEncoder,
    };
    expect(() =>
      pass.encode(throwCtx as unknown as Parameters<WarpStreaksPass['encode']>[0]),
    ).toThrow('draw fail');
    expect(standaloneViewport).toHaveBeenCalledWith(0, 0, 96, 54, 0, 1);
    expect(standaloneScissor).toHaveBeenCalledWith(0, 0, 96, 54);
    expect(standaloneEnds).toBe(1);

    // Idempotent destroy destroys uniform buffer once.
    pass.destroy();
    pass.destroy();
    expect(pass.isInitialized).toBe(false);
    expect(dev.createdBuffers[0]?.destroy).toHaveBeenCalledTimes(1);
  });

  it('meets Rule-9 measureBudget CPU ceiling for 64 frames of uniform packing', async () => {
    const ring = debugRing();
    const out = new Float32Array(WARP_STREAKS_UNIFORM_FLOATS);
    const scratch = {
      active: false,
      reason: 'ok' as const,
      intensity: 0,
      overdriveMix: 0,
    };
    const state: WarpStreaksMotionState = {
      speedMps: 420,
      boost: 1.0,
      mode: 'ship',
      focusOffsetX: 0.04,
      focusOffsetY: -0.02,
    };
    let sink = 0;

    const m = await measureBudget(
      () => {
        for (let f = 0; f < 64; f++) {
          const r = packWarpStreaksUniformsInto(
            out,
            state,
            ring,
            60,
            f * 0.016,
            16 / 9,
            false,
            scratch,
          );
          sink += r.intensity + (out[2] as number);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    console.info(
      `[warp-streaks] packUniforms(64f): norm=${m.normalisedMs.toFixed(4)} ms (raw=${m.ms.toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)}, real budget=0.10 ms)`,
    );
    expect(Number.isFinite(sink)).toBe(true);
    // Real budget: <= 0.10 ms for 64 frames (CI 10x cap = 1.0 ms per AGENTS.md rule 9).
    expect(m.normalisedMs).toBeLessThan(1.0);
  });
});
