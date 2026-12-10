import { deltaPosS, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { ONEILL_CYLINDER_PRESETS } from '../sky/oneill.ts';
import * as localPassModule from './pass.ts';
import createThermalPlumesPass, {
  buildThermalPlumesShaderWgsl,
  flag,
  THERMAL_PLUMES_PASS_ORDER,
  THERMAL_PLUMES_SHADER_F16_WGSL,
  THERMAL_PLUMES_SHADER_WGSL,
  type ThermalPlumesPass,
} from './pass.ts';
import {
  createSeededThermalPool,
  generateSeededThermalPlumesInto,
  isThermalPlumeOnOneillWindow,
  isThermalPlumeSOnOneillWindow,
  MAX_THERMAL_PLUMES,
  packThermalPlumesInto,
  THERMAL_PLUMES_HDR_CAP,
  THERMAL_PLUMES_MIN_SUN_VIS,
  THERMAL_PLUMES_SEEDED_MAX_COUNT,
  THERMAL_PLUMES_SEEDED_MAX_DIST_M,
  THERMAL_PLUMES_SEEDED_MIN_DIST_M,
  THERMAL_PLUMES_STORAGE_FLOATS,
  THERMAL_PLUMES_UNIFORM_FLOATS,
  THERMAL_RIBBONS_PER_PLUME,
  thermalPlumesOneillBandPairCount,
} from './plumes.ts';

function makeMockGpuHarness() {
  let writeBufferCalls = 0;
  let drawCalls = 0;
  let beginPassCalls = 0;
  const fakeDevice = {
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: () => ({ destroy: () => {} }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: () => {
        writeBufferCalls++;
      },
    },
  } as unknown as GPUDevice;

  const makeCtx = (timeS: number, sharedHasReadOnlyDepth = false) =>
    ({
      view: { ts0: 0, s: 0, u: 0, h: 120, yaw: 0, pitch: -0.05, fovRad: 1.15 },
      timeS,
      width: 1920,
      height: 1080,
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: {} as GPUTextureView,
      encoder: {
        beginRenderPass: () => {
          beginPassCalls++;
          return {
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              drawCalls++;
            },
            end: () => {},
          };
        },
      },
      sharedColorPass: sharedHasReadOnlyDepth
        ? {
            hasDepth: true,
            hasReadOnlyDepth: true,
            encoder: {
              setViewport: () => {},
              setScissorRect: () => {},
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: () => {
                drawCalls++;
              },
            },
          }
        : undefined,
    }) as unknown as Parameters<ThermalPlumesPass['encode']>[0];

  return {
    fakeDevice,
    makeCtx,
    getCounts: () => ({ writeBufferCalls, drawCalls, beginPassCalls }),
    resetCounts: () => {
      writeBufferCalls = 0;
      drawCalls = 0;
      beginPassCalls = 0;
    },
  };
}

describe('ThermalPlumesPass (Node unit)', () => {
  it('registers behind ?flags=thermal-plumes at order 338 between clouds and resolve', () => {
    const all = [{ id: 'thermal-plumes', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'thermal-plumes');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(THERMAL_PLUMES_PASS_ORDER).toBe(PASS_ORDER.clouds + 28);
    expect(THERMAL_PLUMES_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'thermal-plumes')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'thermal-plumes')).toBe(true);
  });

  it('packs seam-wrapped float64 coordinates cleanly, skips vacuum/empty/night, and freezes reducedMotion bytes', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const uniforms = new Float32Array(THERMAL_PLUMES_UNIFORM_FLOATS);
    const storage = new Float32Array(THERMAL_PLUMES_STORAGE_FLOATS);

    expect(
      packThermalPlumesInto(
        uniforms,
        storage,
        [],
        { ts0: 0, s: 0, u: 0, h: 50 },
        C,
        1,
        10,
        0,
        0,
        false,
      ),
    ).toBe(0);

    expect(
      packThermalPlumesInto(
        uniforms,
        storage,
        [
          {
            pos: { ts0: 0, s: 50, u: 0, h: 10 },
            radiusM: 40,
            heightM: 200,
            peakLiftMps: 5,
            kind: 'spire',
          },
        ],
        { ts0: 0, s: 0, u: 0, h: 50 },
        C,
        0,
        10,
        0,
        0,
        false,
      ),
    ).toBe(0);

    // Night sunVis <= THERMAL_PLUMES_MIN_SUN_VIS skips cleanly with 0 instances.
    expect(
      packThermalPlumesInto(
        uniforms,
        storage,
        [
          {
            pos: { ts0: 0, s: 80, u: 0, h: 10 },
            radiusM: 32,
            heightM: 180,
            peakLiftMps: 5,
            kind: 'spire',
          },
        ],
        { ts0: 0, s: 0, u: 0, h: 50 },
        C,
        1,
        10,
        0,
        0,
        false,
        { sunVisScale: THERMAL_PLUMES_MIN_SUN_VIS },
      ),
    ).toBe(0);

    // Seam-wrapping across s = C - 20 -> s = +15 yields +35 m deltaS.
    const countInstances = packThermalPlumesInto(
      uniforms,
      storage,
      [
        {
          pos: { ts0: 0, s: 15, u: 10, h: 20 },
          radiusM: 32,
          heightM: 180,
          peakLiftMps: 6,
          kind: 'waterfall',
        },
        {
          pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
          radiusM: 20,
          heightM: 100,
          peakLiftMps: 4,
          kind: 'cascade',
        },
      ],
      { ts0: 0, s: C - 20, u: 10, h: 20 },
      C,
      1.0,
      12.5,
      0,
      0,
      true,
    );
    expect(countInstances).toBe(THERMAL_RIBBONS_PER_PLUME);
    expect(storage[0]).toBeCloseTo(35, 3);
    expect(uniforms[1]).toBe(0);
    expect(uniforms[2]).toBe(1);
    expect(uniforms[3]).toBe(0);

    // Exact 0-byte uniform & storage freeze across advancing timeS in reducedMotion.
    const uSnap = new Uint8Array(uniforms.buffer.slice(0));
    const sSnap = new Uint8Array(storage.buffer.slice(0));
    packThermalPlumesInto(
      uniforms,
      storage,
      [
        {
          pos: { ts0: 0, s: 15, u: 10, h: 20 },
          radiusM: 32,
          heightM: 180,
          peakLiftMps: 6,
          kind: 'waterfall',
        },
      ],
      { ts0: 0, s: C - 20, u: 10, h: 20 },
      C,
      1.0,
      9876.5,
      0,
      0,
      true,
    );
    expect(new Uint8Array(uniforms.buffer)).toEqual(uSnap);
    expect(new Uint8Array(storage.buffer)).toEqual(sSnap);

    // Overflow plume count clamps cleanly at MAX_THERMAL_PLUMES * THERMAL_RIBBONS_PER_PLUME.
    const many = Array.from({ length: MAX_THERMAL_PLUMES + 6 }, (_, i) => ({
      pos: { ts0: 0, s: i * 100, u: 0, h: 10 },
      radiusM: 24,
      heightM: 160,
      peakLiftMps: 4,
      kind: 'spire' as const,
    }));
    const capped = packThermalPlumesInto(
      uniforms,
      storage,
      many,
      { ts0: 0, s: 0, u: 0, h: 10 },
      C,
      1.0,
      5.0,
      0,
      0,
      false,
    );
    expect(capped).toBe(MAX_THERMAL_PLUMES * THERMAL_RIBBONS_PER_PLUME);
    expect(uniforms[3]).toBeGreaterThan(0);
    expect(uniforms[3]).toBeLessThanOrEqual(0.4);
  });

  it('generates deterministic, wrap-safe seeded ambient columns in [50 m, 1,800 m] and honors O-Neill height caps', () => {
    const ringA: RingSpec = { ...debugRing(), seed: 4201337n };
    const ringB: RingSpec = { ...debugRing(), seed: 9999991n };
    const vacuumRing: RingSpec = { ...ringA, atmosphere: { ...ringA.atmosphere, density: 0 } };
    const oneillRing: RingSpec = {
      ...ringA,
      ends: 'caps',
      radiusM: 400,
      circumferenceM: 2 * Math.PI * 400,
      widthM: 2_000,
    };

    const pool1 = createSeededThermalPool();
    const pool2 = createSeededThermalPool();
    const viewNearSeam = { ts0: 0, s: ringA.circumferenceM - 25, u: 120, h: 110 };

    const n1 = generateSeededThermalPlumesInto(ringA, viewNearSeam, pool1);
    const n2 = generateSeededThermalPlumesInto(ringA, viewNearSeam, pool2);
    expect(n1).toBeGreaterThan(0);
    expect(n1).toBeLessThanOrEqual(THERMAL_PLUMES_SEEDED_MAX_COUNT);
    expect(n2).toBe(n1);
    for (let i = 0; i < n1; i++) {
      expect(pool1[i]).toEqual(pool2[i]);
      const p = pool1[i];
      if (!p) throw new Error('expected populated thermal slot');
      const ds = deltaPosS(viewNearSeam, p.pos, ringA.circumferenceM);
      const du = p.pos.u - viewNearSeam.u;
      const dist = Math.hypot(ds, du);
      expect(dist).toBeGreaterThanOrEqual(THERMAL_PLUMES_SEEDED_MIN_DIST_M - 1e-3);
      expect(dist).toBeLessThanOrEqual(THERMAL_PLUMES_SEEDED_MAX_DIST_M + 1e-3);
      expect(Math.abs(p.pos.u)).toBeLessThanOrEqual(ringA.widthM * 0.5);
    }

    // Crossing the s = 0 / C seam produces the same world-anchored columns smoothly.
    const poolAcross = createSeededThermalPool();
    const nAcross = generateSeededThermalPlumesInto(
      ringA,
      { ts0: 0, s: 25, u: 120, h: 110 },
      poolAcross,
    );
    expect(nAcross).toBeGreaterThan(0);
    const sharedWorldCoords = pool1
      .slice(0, n1)
      .filter((a) =>
        poolAcross
          .slice(0, nAcross)
          .some((b) => Math.abs(a.pos.s - b.pos.s) < 1e-3 && Math.abs(a.pos.u - b.pos.u) < 1e-3),
      );
    expect(sharedWorldCoords.length).toBeGreaterThan(0);

    // Distinct seed yields distinct column locations.
    const poolB = createSeededThermalPool();
    const nB = generateSeededThermalPlumesInto(ringB, viewNearSeam, poolB);
    expect(nB).toBeGreaterThan(0);
    expect(poolB[0]?.pos.s).not.toBeCloseTo(pool1[0]?.pos.s ?? -1, 1);

    // Vacuum emits zero seeded columns.
    expect(generateSeededThermalPlumesInto(vacuumRing, viewNearSeam, pool1)).toBe(0);

    // O'Neill cylinder caps plume height below 0.35 * R.
    const poolOneill = createSeededThermalPool();
    const nOneill = generateSeededThermalPlumesInto(
      oneillRing,
      { ts0: 0, s: 500, u: 0, h: 40 },
      poolOneill,
    );
    expect(nOneill).toBeGreaterThan(0);
    for (let i = 0; i < nOneill; i++) {
      expect(poolOneill[i]?.heightM).toBeLessThanOrEqual(oneillRing.radiusM * 0.35 + 1e-3);
    }
  });

  it('fast-skips with 0 GPU writes/draws at night, coalesces into readOnlyDepth shared pass, and guards lifecycle & WGSL', async () => {
    const pass = createThermalPlumesPass() as ThermalPlumesPass;
    expect(THERMAL_PLUMES_SHADER_WGSL).toBe(buildThermalPlumesShaderWgsl(false));
    expect(THERMAL_PLUMES_SHADER_F16_WGSL).toBe(buildThermalPlumesShaderWgsl(true));
    expect(THERMAL_PLUMES_SHADER_WGSL).not.toContain('enable f16;');
    expect(THERMAL_PLUMES_SHADER_WGSL).toContain('alias tpf16 = f32;');
    expect(THERMAL_PLUMES_SHADER_F16_WGSL).toContain('enable f16;');
    expect(THERMAL_PLUMES_SHADER_F16_WGSL).toContain('alias tpf16 = f16;');
    expect(THERMAL_PLUMES_SHADER_F16_WGSL).toContain('alias tpvec3 = vec3<f16>;');
    expect(THERMAL_PLUMES_HDR_CAP).toBeCloseTo(1.65, 5);
    for (const wgsl of [THERMAL_PLUMES_SHADER_WGSL, THERMAL_PLUMES_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn vs(');
      expect(wgsl).toContain('fn fs(');
      expect(wgsl).toContain('fn tpClampHdr(');
      expect(wgsl).toContain('textureLoad(depthTex');
      expect(wgsl).toContain('frame.sunDir.w');
      expect(wgsl).toContain('miePhase');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      expect(wgsl).not.toMatch(/\bmeta\s*:/);
      for (const m of wgsl.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const ring = { ...debugRing(), seed: 736331n };
    const harness = makeMockGpuHarness();
    await pass.init(harness.fakeDevice, ring);

    // Midnight on debugRing -> strict 0-draw night fast-skip.
    const midnightS = timeForDayFraction(ring, 0, 0.0);
    pass.encode(harness.makeCtx(midnightS));
    expect(pass.lastSkipReason).toBe('night');
    expect(pass.lastInstanceCount).toBe(0);
    expect(harness.getCounts()).toEqual({ writeBufferCalls: 0, drawCalls: 0, beginPassCalls: 0 });

    // Noon on debugRing -> seeded ambient columns draw & coalesce into readOnlyDepth shared pass.
    const noonS = timeForDayFraction(ring, 0, 0.5);
    pass.encode(harness.makeCtx(noonS, true));
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastSeededMode).toBe(true);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastInstanceCount).toBeGreaterThan(0);
    expect(harness.getCounts().drawCalls).toBe(1);
    expect(harness.getCounts().beginPassCalls).toBe(0);

    // Explicit dark override skips explicit plumes too with 0 GPU work.
    harness.resetCounts();
    pass.setPlumes([
      {
        pos: { ts0: 0, s: 120, u: 0, h: 10 },
        radiusM: 28,
        heightM: 180,
        peakLiftMps: 5,
        kind: 'spire',
      },
    ]);
    pass.setSunVisible(0.05);
    pass.encode(harness.makeCtx(noonS));
    expect(pass.lastSkipReason).toBe('night');
    expect(harness.getCounts()).toEqual({ writeBufferCalls: 0, drawCalls: 0, beginPassCalls: 0 });

    // Seeded fallback disabled + empty explicit plumes -> 'empty' 0-draw skip.
    pass.setDebugOverride({ sunVisible: null, seededFallback: false });
    pass.setPlumes([]);
    pass.encode(harness.makeCtx(noonS));
    expect(pass.lastSkipReason).toBe('empty');
    expect(harness.getCounts()).toEqual({ writeBufferCalls: 0, drawCalls: 0, beginPassCalls: 0 });

    // Lifecycle & mid-init destroy cancellation.
    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.setPlumes(null as never);
    pass.destroy();
    pass.destroy();

    let triggerResolve: () => void = () => {};
    const slowDevice = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          triggerResolve = () => resolve({});
        }),
      createBuffer: () => ({ destroy: () => {} }),
    } as unknown as GPUDevice;

    const initPromise = pass.init(slowDevice, ring);
    pass.destroy();
    triggerResolve();
    await initPromise;
    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
  });

  it('compiles TP_HW_DEPTH greater-equal readOnlyDepth pipeline, sets 5-arg dynres viewport on coalesced + standalone, and cleans views on throw', async () => {
    expect(THERMAL_PLUMES_SHADER_WGSL).toContain('override TP_HW_DEPTH: bool = false');
    expect(THERMAL_PLUMES_SHADER_WGSL).toContain('if (!TP_HW_DEPTH)');

    const ring = debugRing();
    const pipeDescs: GPURenderPipelineDescriptor[] = [];
    const pipes: GPURenderPipeline[] = [];
    const calls: string[] = [];
    let throwInEnd = false;
    let lastStandaloneDesc: GPURenderPassDescriptor | undefined;

    const device = {
      createShaderModule: () => ({}) as GPUShaderModule,
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createBuffer: () => ({ destroy: () => {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: { writeBuffer: () => {} },
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        pipeDescs.push(desc);
        const p = { tag: desc.label } as unknown as GPURenderPipeline;
        pipes.push(p);
        return p;
      },
    } as unknown as GPUDevice;

    const pass = createThermalPlumesPass() as ThermalPlumesPass;
    await pass.init(device, ring);
    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.fragment?.constants).toEqual({ TP_HW_DEPTH: 0 });
    expect(pipeDescs[0]?.depthStencil).toBeUndefined();
    expect(pipeDescs[1]?.fragment?.constants).toEqual({ TP_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.depthStencil).toMatchObject({
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });

    const noonS = timeForDayFraction(ring, 0, 0.5);
    // 1. Coalesced readOnlyDepth uses targets.internalWidth/Height and readOnlyDepth pipeline even without standalone colorView/encoder.
    const roEnc = {
      setViewport(x: number, y: number, w: number, h: number, minD: number, maxD: number) {
        calls.push(`ro:vp:${x},${y},${w},${h},${minD},${maxD}`);
      },
      setScissorRect(x: number, y: number, w: number, h: number) {
        calls.push(`ro:sc:${x},${y},${w},${h}`);
      },
      setPipeline(p: GPURenderPipeline) {
        calls.push(`ro:pipe:${(p as unknown as { tag: string }).tag}`);
      },
      setBindGroup() {},
      draw(vc: number, ic: number) {
        calls.push(`ro:draw:${vc},${ic}`);
      },
    } as unknown as GPURenderPassEncoder;

    pass.encode({
      device,
      ring,
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      view: { ts0: 0, s: 0, u: 0, h: 120, yaw: 0, pitch: -0.05, fovRad: 1.15 },
      timeS: noonS,
      width: 1920,
      height: 1080,
      targets: { internalWidth: 960, internalHeight: 540, outputWidth: 1920, outputHeight: 1080 },
      sharedColorPass: { encoder: roEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as Parameters<ThermalPlumesPass['encode']>[0]);

    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastCoalesced).toBe(true);
    expect(calls).toEqual([
      'ro:vp:0,0,960,540,0,1',
      'ro:sc:0,0,960,540',
      'ro:pipe:thermal-plumes (ro-depth)',
      `ro:draw:4,${pass.lastInstanceCount}`,
    ]);

    // 2. Standalone fallback applies 5-arg internal viewport/scissor and clears #colorAttachment.view even if rp.end() throws.
    calls.length = 0;
    const stdEncoder = {
      beginRenderPass(desc: GPURenderPassDescriptor) {
        lastStandaloneDesc = desc;
        return {
          setViewport(x: number, y: number, w: number, h: number, minD: number, maxD: number) {
            calls.push(`std:vp:${x},${y},${w},${h},${minD},${maxD}`);
          },
          setScissorRect(x: number, y: number, w: number, h: number) {
            calls.push(`std:sc:${x},${y},${w},${h}`);
          },
          setPipeline(p: GPURenderPipeline) {
            calls.push(`std:pipe:${(p as unknown as { tag: string }).tag}`);
          },
          setBindGroup() {},
          draw(vc: number, ic: number) {
            calls.push(`std:draw:${vc},${ic}`);
          },
          end() {
            calls.push('std:end');
            if (throwInEnd) throw new Error('end fail');
          },
        };
      },
    } as unknown as GPUCommandEncoder;

    throwInEnd = true;
    expect(() =>
      pass.encode({
        device,
        ring,
        frameUniforms: {} as GPUBuffer,
        depthView: {} as GPUTextureView,
        colorView: { tag: 'color' } as unknown as GPUTextureView,
        encoder: stdEncoder,
        view: { ts0: 0, s: 0, u: 0, h: 120, yaw: 0, pitch: -0.05, fovRad: 1.15 },
        timeS: noonS,
        width: 1280,
        height: 720,
        targets: { internalWidth: 640, internalHeight: 360, outputWidth: 1280, outputHeight: 720 },
      } as unknown as Parameters<ThermalPlumesPass['encode']>[0]),
    ).toThrow(/end fail/);

    expect(calls).toEqual([
      'std:vp:0,0,640,360,0,1',
      'std:sc:0,0,640,360',
      'std:pipe:thermal-plumes',
      `std:draw:4,${8 * THERMAL_RIBBONS_PER_PLUME}`,
      'std:end',
    ]);
    expect(pass.lastInstanceCount).toBe(0);
    const colorAtt = Array.from(lastStandaloneDesc?.colorAttachments ?? [])[0];
    expect(colorAtt?.view).toBeUndefined();
    pass.destroy();
  });

  it('compiles shader-f16 when supported, resets f16 state on destroy, and excludes O-Neill Option B 3L+3W glass bays', async () => {
    const base = { ...debugRing(), seed: 736331n };
    const banded = ONEILL_CYLINDER_PRESETS['island-three-banded'];
    const optB: RingSpec = {
      ...base,
      radiusM: banded.radiusM,
      widthM: banded.widthM,
      circumferenceM: banded.circumferenceM,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const optBOdd: RingSpec = { ...optB, bands: 3 };
    const optBDefaulted = { ...optB, bands: undefined } as unknown as RingSpec;
    const optA: RingSpec = { ...optB, bands: 1, generator: 'oneill-habitat-v1' };

    expect(thermalPlumesOneillBandPairCount(base)).toBe(0);
    expect(thermalPlumesOneillBandPairCount(optA)).toBe(0);
    expect(thermalPlumesOneillBandPairCount(optB)).toBe(3);
    expect(thermalPlumesOneillBandPairCount(optBOdd)).toBe(3);
    expect(thermalPlumesOneillBandPairCount(optBDefaulted)).toBe(3);

    const posAtNorm = (sNorm: number) => {
      const absSM = sNorm * optB.circumferenceM;
      const ts0 = Math.floor(absSM / TILE_BASE_M);
      return { ts0, s: absSM - ts0 * TILE_BASE_M, u: 0, h: 40 };
    };
    const landPos = posAtNorm(0.083);
    const glassPos = posAtNorm(0.25);
    expect(glassPos.ts0).toBeGreaterThan(10);
    expect(isThermalPlumeOnOneillWindow(base, glassPos)).toBe(false);
    expect(isThermalPlumeOnOneillWindow(optA, glassPos)).toBe(false);
    expect(isThermalPlumeOnOneillWindow(optB, landPos)).toBe(false);
    expect(isThermalPlumeOnOneillWindow(optB, glassPos)).toBe(true);
    expect(isThermalPlumeOnOneillWindow(optBOdd, glassPos)).toBe(true);
    expect(isThermalPlumeOnOneillWindow(optBDefaulted, glassPos)).toBe(true);

    // Seeded plumes never anchor on Option B structural glass bays.
    const pool = createSeededThermalPool();
    const seededCount = generateSeededThermalPlumesInto(optB, landPos, pool);
    expect(seededCount).toBeGreaterThan(0);
    for (let i = 0; i < seededCount; i++) {
      const slot = pool[i];
      expect(slot).toBeDefined();
      expect(isThermalPlumeSOnOneillWindow(optB, slot?.pos.s ?? 0)).toBe(false);
    }

    // Explicit packThermalPlumesInto with opts.ring filters out glass-bay plumes while preserving land-strip plumes.
    const uniforms = new Float32Array(THERMAL_PLUMES_UNIFORM_FLOATS);
    const storage = new Float32Array(THERMAL_PLUMES_STORAGE_FLOATS);
    const filteredInstances = packThermalPlumesInto(
      uniforms,
      storage,
      [
        { pos: glassPos, radiusM: 32, heightM: 180, peakLiftMps: 5, kind: 'spire' },
        { pos: landPos, radiusM: 32, heightM: 180, peakLiftMps: 5, kind: 'spire' },
      ],
      landPos,
      optB.circumferenceM,
      1.0,
      10,
      0,
      0,
      false,
      { ring: optB },
    );
    expect(filteredInstances).toBe(THERMAL_RIBBONS_PER_PLUME);

    // Hardware shader-f16 pipeline compilation, lastUsedF16 tracking, and destroy() reset.
    const codes: string[] = [];
    const makeDevice = (hasF16: boolean) =>
      ({
        features: { has: (f: string) => hasF16 && f === 'shader-f16' },
        createShaderModule: (d: { code: string }) => {
          codes.push(d.code);
          return {};
        },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {} },
      }) as unknown as GPUDevice;

    const pass = createThermalPlumesPass() as ThermalPlumesPass;
    const f16Device = makeDevice(true);
    await pass.init(f16Device, optB);
    expect(pass.usingF16).toBe(true);
    expect(codes.at(-1)).toBe(THERMAL_PLUMES_SHADER_F16_WGSL);

    const enc = {
      beginRenderPass: () => ({
        setViewport: () => {},
        setScissorRect: () => {},
        setPipeline: () => {},
        setBindGroup: () => {},
        draw: () => {},
        end: () => {},
      }),
    } as unknown as GPUCommandEncoder;
    pass.setSunVisible(0.9);
    pass.setPlumes([{ pos: glassPos, radiusM: 32, heightM: 180, peakLiftMps: 5, kind: 'spire' }]);
    pass.encode({
      device: f16Device,
      encoder: enc,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...glassPos, yaw: 0, pitch: 0, fovRad: 1 },
      timeS: 10,
      width: 1280,
      height: 720,
    } as never);
    expect(pass.lastSkipReason).toBe('empty');
    expect(pass.lastUsedF16).toBe(false);

    pass.setPlumes([{ pos: landPos, radiusM: 32, heightM: 180, peakLiftMps: 5, kind: 'spire' }]);
    pass.encode({
      device: f16Device,
      encoder: enc,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...landPos, yaw: 0, pitch: 0, fovRad: 1 },
      timeS: 10,
      width: 1280,
      height: 720,
    } as never);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastUsedF16).toBe(true);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    await pass.init(makeDevice(false), base);
    expect(pass.usingF16).toBe(false);
    expect(codes.at(-1)).toBe(THERMAL_PLUMES_SHADER_WGSL);
    pass.destroy();
  });
});
