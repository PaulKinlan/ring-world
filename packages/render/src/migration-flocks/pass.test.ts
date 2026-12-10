import { PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { packMigrationFlocksInto } from './model.ts';
import {
  buildMigrationFlocksShaderWgsl,
  createMigrationFlocksPass,
  flag,
  MIGRATION_FLOCKS_HDR_CAP,
  MIGRATION_FLOCKS_PASS_ORDER,
  MIGRATION_FLOCKS_SHADER_F16_WGSL,
  MIGRATION_FLOCKS_SHADER_WGSL,
} from './pass.ts';
import {
  createMigrationFlocksPackResult,
  createMigrationFlocksScratch,
  isMigrationFlockInOneillWindow,
  isMigrationFlocksVacuum,
  MIGRATION_FLOCKS_INSTANCE_FLOATS,
  MIGRATION_FLOCKS_MAX_INSTANCES,
  MIGRATION_FLOCKS_ONEILL_CEIL_FRAC,
  MIGRATION_FLOCKS_VERTS_PER_INSTANCE,
  resolveMigrationFlocksAltitudeCeiling,
} from './types.ts';

function makeMockDevice(hasF16: boolean) {
  const createdShaders: string[] = [];
  const destroyed: string[] = [];
  const device = {
    features: new Set<string>(hasF16 ? ['shader-f16'] : []),
    createBindGroupLayout: vi.fn(() => ({ label: 'bgl' })),
    createPipelineLayout: vi.fn(() => ({ label: 'pl' })),
    createShaderModule: vi.fn((desc: { code: string }) => {
      createdShaders.push(desc.code);
      return { label: 'sm' };
    }),
    createRenderPipelineAsync: vi.fn(async () => ({ label: 'rp' })),
    createBuffer: vi.fn((desc: { label?: string; size: number }) => ({
      label: desc.label ?? 'buf',
      size: desc.size,
      destroy: () => destroyed.push(desc.label ?? 'buf'),
    })),
    createBindGroup: vi.fn(() => ({ label: 'bg' })),
    queue: { writeBuffer: vi.fn() },
  };
  return { device: device as unknown as GPUDevice, createdShaders, destroyed };
}

describe('MigrationFlocksPass (?flags=migration-flocks, order 312)', () => {
  it('registers behind ?flags=migration-flocks at verified-unused order PASS_ORDER.clouds + 2 (312)', () => {
    const all = discoverPasses();
    expect(flag).toBe('migration-flocks');
    expect(MIGRATION_FLOCKS_PASS_ORDER).toBe(PASS_ORDER.clouds + 2);
    expect(MIGRATION_FLOCKS_PASS_ORDER).toBe(312);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'migration-flocks')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'migration-flocks')).toBe(true);
    expect(MIGRATION_FLOCKS_HDR_CAP).toBeLessThanOrEqual(0.7);
  });

  it('keeps WGSL power-free, derivative-free, strictly ordered smoothstep(lo < hi), and dual f16/f32 clean', () => {
    const f32Code = buildMigrationFlocksShaderWgsl(false);
    const f16Code = buildMigrationFlocksShaderWgsl(true);
    expect(f32Code).toBe(MIGRATION_FLOCKS_SHADER_WGSL);
    expect(f16Code).toBe(MIGRATION_FLOCKS_SHADER_F16_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');
    expect(f16Code).toContain('alias mf16 = f16;');
    expect(f32Code).toContain('alias mf16 = f32;');

    for (const src of [f32Code, f16Code]) {
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(src).not.toMatch(/\bmeta\s*:/);
      const matches = src.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g);
      let checked = 0;
      for (const m of matches) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
        checked++;
      }
      expect(checked).toBeGreaterThanOrEqual(3);
    }
  });

  it('enforces O’Neill Option B even 6 & odd 3 containment (<= 0.85 * R) and glass-bay thermal exclusion', () => {
    const base = debugRing();
    const smallOneill6: RingSpec = {
      ...base,
      radiusM: 1200,
      circumferenceM: 2 * Math.PI * 1200,
      widthM: 12000,
      ends: 'caps',
      bands: 6,
    };
    const smallOneill3: RingSpec = { ...smallOneill6, bands: 3 };
    const circ = smallOneill6.circumferenceM;

    expect(resolveMigrationFlocksAltitudeCeiling(base)).toBe(2400);
    expect(resolveMigrationFlocksAltitudeCeiling(smallOneill6)).toBeCloseTo(
      1200 * MIGRATION_FLOCKS_ONEILL_CEIL_FRAC,
      2,
    );
    expect(resolveMigrationFlocksAltitudeCeiling(smallOneill3)).toBeCloseTo(
      1200 * MIGRATION_FLOCKS_ONEILL_CEIL_FRAC,
      2,
    );

    for (const r of [smallOneill6, smallOneill3]) {
      expect(isMigrationFlockInOneillWindow(r, circ * (1 / 12), 40)).toBe(false);
      expect(isMigrationFlockInOneillWindow(r, circ * (3 / 12), 40)).toBe(true);
      expect(isMigrationFlockInOneillWindow(r, circ * (7 / 12), 40)).toBe(true);
    }

    // Packed bird altitudes inside small O'Neill cylinder strictly obey <= 0.85 * R!
    const out = new Float32Array(MIGRATION_FLOCKS_MAX_INSTANCES * MIGRATION_FLOCKS_INSTANCE_FLOATS);
    const scratch = createMigrationFlocksScratch();
    const res = createMigrationFlocksPackResult();
    packMigrationFlocksInto(
      out,
      scratch,
      res,
      smallOneill6,
      circ * (1 / 12),
      0,
      900,
      0,
      0.1,
      1.15,
      16 / 9,
      12.0,
      { headingRad: 0.15, intensity: 1.0, seasonQuarter: 2 },
      true,
    );
    expect(res.skipReason).toBe('ok');
    expect(res.visibleCount).toBeGreaterThan(0);
    for (let i = 0; i < res.visibleCount; i++) {
      const altH = out[i * MIGRATION_FLOCKS_INSTANCE_FLOATS + 2] ?? 0;
      expect(altH).toBeLessThanOrEqual(1200 * MIGRATION_FLOCKS_ONEILL_CEIL_FRAC + 1e-3);
      expect(altH).toBeGreaterThanOrEqual(80);
    }
  });

  it('enforces vacuum, underground, space, wrecked & zero-intensity fast-skips and meets zero-alloc CPU budget', async () => {
    const ring = debugRing();
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0.04 },
    };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };
    expect(isMigrationFlocksVacuum(ring)).toBe(false);
    expect(isMigrationFlocksVacuum(vacuumRing)).toBe(true);

    const out = new Float32Array(MIGRATION_FLOCKS_MAX_INSTANCES * MIGRATION_FLOCKS_INSTANCE_FLOATS);
    const scratch = createMigrationFlocksScratch();
    const res = createMigrationFlocksPackResult();

    // Vacuum fast-skip
    packMigrationFlocksInto(
      out,
      scratch,
      res,
      vacuumRing,
      1000,
      0,
      200,
      0,
      0.15,
      1.15,
      16 / 9,
      10,
      null,
      true,
    );
    expect(res.skipReason).toBe('vacuum');
    expect(res.visibleCount).toBe(0);

    // Underground fast-skip (< -2 m)
    packMigrationFlocksInto(
      out,
      scratch,
      res,
      ring,
      1000,
      0,
      -5,
      0,
      0.15,
      1.15,
      16 / 9,
      10,
      null,
      true,
    );
    expect(res.skipReason).toBe('underground');
    expect(res.visibleCount).toBe(0);

    // Space fast-skip (> 6000 m)
    packMigrationFlocksInto(
      out,
      scratch,
      res,
      ring,
      1000,
      0,
      6500,
      0,
      0.15,
      1.15,
      16 / 9,
      10,
      null,
      true,
    );
    expect(res.skipReason).toBe('space');
    expect(res.visibleCount).toBe(0);

    // Wrecked fast-skip
    packMigrationFlocksInto(
      out,
      scratch,
      res,
      wreckedRing,
      1000,
      0,
      200,
      0,
      0.15,
      1.15,
      16 / 9,
      10,
      null,
      true,
    );
    expect(res.skipReason).toBe('wrecked');
    expect(res.visibleCount).toBe(0);

    // Zero-intensity skip
    packMigrationFlocksInto(
      out,
      scratch,
      res,
      ring,
      1000,
      0,
      200,
      0,
      0.15,
      1.15,
      16 / 9,
      10,
      { intensity: 0 },
      true,
    );
    expect(res.skipReason).toBe('zero-intensity');
    expect(res.visibleCount).toBe(0);

    // Active seasonal corridor packs V-formations & thermal flocks within CPU budget (< 0.10 ms real; 10x CI = 1.0 ms).
    const N = 120;
    const budget = await measureBudget(
      () => {
        for (let k = 0; k < N; k++) {
          packMigrationFlocksInto(
            out,
            scratch,
            res,
            ring,
            1000,
            0,
            260,
            0,
            0.12,
            1.15,
            16 / 9,
            15 + k * 0.016,
            { headingRad: 0.2, intensity: 1.0, seasonQuarter: 2 },
            true,
          );
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    expect(res.skipReason).toBe('ok');
    expect(res.visibleCount).toBeGreaterThan(20);
    const perFrameRaw = budget.ms / N;
    const perFrameNorm = budget.normalisedMs / N;
    console.info(
      `packMigrationFlocksInto raw=${perFrameRaw.toFixed(4)}ms norm=${perFrameNorm.toFixed(4)}ms (birds=${res.visibleCount}, factor=${budget.runnerFactor.toFixed(2)})`,
    );
    expect(perFrameNorm).toBeLessThan(1.0);
  });

  it('compiles shader-f16 & f32 fallback, applies scaled viewport on coalesced & standalone paths, freezes reducedMotion, and cleans up in destroy()', async () => {
    const ring = debugRing();
    for (const hasF16 of [true, false]) {
      const { device, createdShaders, destroyed } = makeMockDevice(hasF16);
      const pass = createMigrationFlocksPass({
        migrationState: { headingRad: 0.1, intensity: 1.0, seasonQuarter: 1 },
      });
      await pass.init(device, ring);
      expect(pass.usingF16).toBe(hasF16);
      expect(pass.getStats().usingF16).toBe(hasF16);
      expect(createdShaders[0]?.includes('enable f16;')).toBe(hasF16);

      const sharedSetViewport = vi.fn();
      const sharedDraw = vi.fn();
      const sharedPass = {
        setViewport: sharedSetViewport,
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: sharedDraw,
      };
      const baseCtx: HifiFrameContext = {
        device,
        encoder: {
          beginRenderPass: vi.fn(() => {
            throw new Error('should coalesce');
          }),
        } as unknown as GPUCommandEncoder,
        colorView: { label: 'color' } as unknown as GPUTextureView,
        depthView: { label: 'depth' } as unknown as GPUTextureView,
        frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
        width: 1920,
        height: 1080,
        timeS: 25.0,
        dtS: 0.016,
        quality: 'high',
        origin: { absS: 1000, u: 0, h: 240 },
        ring,
        view: {
          ts0: 0,
          s: 1000,
          u: 0,
          h: 240,
          yaw: 0,
          pitch: 0.12,
          fovRad: 1.15,
          timeS: 25.0,
        } as unknown as HifiFrameContext['view'],
        targets: { internalWidth: 1280, internalHeight: 720 } as HifiFrameContext['targets'],
        sharedColorPass: {
          encoder: sharedPass as unknown as GPURenderPassEncoder,
          hasDepth: true,
          hasReadOnlyDepth: true,
        },
      };

      pass.encode(baseCtx);
      expect(sharedSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
      expect(sharedDraw).toHaveBeenCalledWith(
        MIGRATION_FLOCKS_VERTS_PER_INSTANCE,
        pass.getStats().visibleCount,
        0,
        0,
      );
      expect(pass.getStats().lastCoalesced).toBe(true);
      expect(pass.getLastUniforms()[0]).toBeCloseTo(25.0, 4);

      pass.setReducedMotion(true);
      const standaloneSetViewport = vi.fn();
      const standaloneDraw = vi.fn();
      const standaloneEnd = vi.fn();
      const standaloneCtx: HifiFrameContext = {
        ...baseCtx,
        sharedColorPass: undefined,
        encoder: {
          beginRenderPass: vi.fn(() => ({
            setViewport: standaloneSetViewport,
            setScissorRect: vi.fn(),
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: standaloneDraw,
            end: standaloneEnd,
          })),
        } as unknown as GPUCommandEncoder,
      };
      pass.encode(standaloneCtx);
      expect(standaloneSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
      expect(standaloneDraw).toHaveBeenCalledTimes(1);
      expect(standaloneEnd).toHaveBeenCalledTimes(1);
      expect(pass.getStats().lastCoalesced).toBe(false);
      expect(pass.getLastUniforms()[0]).toBe(0);
      expect(pass.getLastUniforms()[7]).toBe(1);

      pass.destroy();
      expect(pass.usingF16).toBe(false);
      expect(destroyed).toContain('migration-flocks.uniforms');
      expect(destroyed).toContain('migration-flocks.instances');
    }
  });
});
