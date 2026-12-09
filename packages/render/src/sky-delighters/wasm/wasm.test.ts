import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCameraFrustumBasis,
  fillCameraFrustumBasis,
  fillCameraFrustumBasisTs,
  projectConeNdcBounds,
  projectConeNdcBoundsBatch,
  projectConeNdcBoundsBatchTs,
  projectConeNdcBoundsTs,
} from '../bounds.ts';
import {
  computeNightGain,
  computeNightGainTs,
  computeSisterRings,
  computeSisterRingsTs,
  createArchStormPool,
  createCoronaParams,
  createMeteorPool,
  eclipseEdgeSignFromDayFraction,
  eclipseEdgeSignFromDayFractionTs,
  evaluateArchStormsBatch,
  evaluateArchStormsBatchTs,
  evaluateArchStormsInto,
  evaluateArchStormsIntoTs,
  evaluateCoronaInto,
  evaluateCoronaIntoTs,
  evaluateMeteorsBatch,
  evaluateMeteorsBatchTs,
  evaluateMeteorsInto,
  evaluateMeteorsIntoTs,
  type LightQuerySample,
  MAX_ARCH_STORMS,
  MAX_METEOR_SLOTS,
  mix32,
  mix32Ts,
} from '../schedule.ts';
import { DELIGHTERS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  DELIGHTERS_MAX_SYNC_WASM_BYTES,
  DELIGHTERS_WASM_PAGE_BYTES,
  decodeBase64,
  decodeDelightersWasmBytes,
  getDelightersWasmKernel,
  isDelightersWasmAvailable,
  METEOR_SLOT_STRIDE_F64,
  resetDelightersWasmForTest,
  STORM_SLOT_STRIDE_F64,
  setDelightersWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'delighters-kernel.wasm');

// Construct RingSpec presets ahead of any WebAssembly-undefined stub tests because
// @arcward/ringspec invokes @arcward/detmath's WASM module during generation.
const TEST_RING_SPECS: readonly RingSpec[] = [
  ...Object.entries(presets).map(([id, ov]) => ringSpecFromName(`ring-${id}`, ov).spec),
  ...Object.entries(cylinderPresets).map(([id, ov]) => ringSpecFromName(`cyl-${id}`, ov).spec),
];
const SQUARES_RING: RingSpec =
  TEST_RING_SPECS.find((r) => r.light.kind === 'squares') ??
  ringSpecFromName('squares-fallback', { ...presets.great, light: 'squares' }).spec;
const ORBITAL_RING: RingSpec =
  TEST_RING_SPECS.find((r) => r.light.kind !== 'squares') ??
  ringSpecFromName('orbital-fallback', { ...presets.culture, light: 'orbital' }).spec;

afterEach(() => {
  vi.unstubAllGlobals();
  resetDelightersWasmForTest();
});

describe('sky-delighters WASM binary & runtime invariants', () => {
  it('matches committed .wasm, <= 4,096 B, 0 imports, and static 1-page memory', () => {
    const diskBytes = new Uint8Array(readFileSync(wasmPath));
    const embeddedBytes = decodeDelightersWasmBytes();

    expect(embeddedBytes.byteLength).toBe(diskBytes.byteLength);
    expect(Buffer.compare(embeddedBytes, diskBytes)).toBe(0);
    expect(embeddedBytes.byteLength).toBeGreaterThan(0);
    expect(embeddedBytes.byteLength).toBeLessThanOrEqual(DELIGHTERS_MAX_SYNC_WASM_BYTES);
    expect(WebAssembly.validate(embeddedBytes)).toBe(true);

    const mod = new WebAssembly.Module(embeddedBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);

    const kernel = getDelightersWasmKernel();
    expect(kernel).not.toBeNull();
    expect(isDelightersWasmAvailable()).toBe(true);
    const initialBuffer = kernel?.exports.mem.buffer;
    expect(initialBuffer?.byteLength).toBe(DELIGHTERS_WASM_PAGE_BYTES);

    // Pure-JS base64 decoder handles empty + 0/1/2 padding bytes identically to Buffer.
    for (const raw of [
      new Uint8Array([]),
      new Uint8Array([0x01]),
      new Uint8Array([0x01, 0x02]),
      new Uint8Array([0x01, 0x02, 0x03]),
      new Uint8Array([0xff, 0x00, 0xab, 0xcd, 0xef]),
    ]) {
      const b64 = Buffer.from(raw).toString('base64');
      expect(Array.from(decodeBase64(b64))).toEqual(Array.from(raw));
    }
    expect(DELIGHTERS_KERNEL_WASM_B64.length).toBeGreaterThan(0);
  });

  it('falls back seamlessly to pure TS when WebAssembly is undefined', () => {
    resetDelightersWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);

    expect(isDelightersWasmAvailable()).toBe(false);
    expect(getDelightersWasmKernel()).toBeNull();

    const basisA = createCameraFrustumBasis();
    const basisB = createCameraFrustumBasis();
    expect(fillCameraFrustumBasis(0.4, 0.25, 1.1, 1280, 720, basisA)).toBe(
      fillCameraFrustumBasisTs(0.4, 0.25, 1.1, 1280, 720, basisB),
    );
    expect(basisA).toEqual(basisB);

    const ndcA = new Float32Array(4);
    const ndcB = new Float32Array(4);
    expect(projectConeNdcBounds(basisA, basisA.fx, basisA.fy, basisA.fz, 0.12, ndcA, 0)).toBe(
      projectConeNdcBoundsTs(basisB, basisB.fx, basisB.fy, basisB.fz, 0.12, ndcB, 0),
    );
    expect(Array.from(ndcA)).toEqual(Array.from(ndcB));

    const cones = new Float64Array([basisA.fx, basisA.fy, basisA.fz, 0.12, -basisA.fx, 0, 0, 0.05]);
    const bOutA = new Float32Array(8);
    const bOutB = new Float32Array(8);
    const bVisA = new Uint8Array(2);
    const bVisB = new Uint8Array(2);
    expect(projectConeNdcBoundsBatch(basisA, cones, 2, bOutA, bVisA)).toBe(
      projectConeNdcBoundsBatchTs(basisB, cones, 2, bOutB, bVisB),
    );
    expect(Array.from(bVisA)).toEqual(Array.from(bVisB));

    expect(mix32(0x12345678)).toBe(mix32Ts(0x12345678));
    expect(computeNightGain(0.18)).toBe(computeNightGainTs(0.18));
    expect(eclipseEdgeSignFromDayFraction(0.25)).toBe(eclipseEdgeSignFromDayFractionTs(0.25));
    expect(computeSisterRings(SQUARES_RING.seed)).toEqual(computeSisterRingsTs(SQUARES_RING.seed));

    const mA = createMeteorPool();
    const mB = createMeteorPool();
    expect(evaluateMeteorsInto(42, 12.3, 0.9, mA)).toBe(evaluateMeteorsIntoTs(42, 12.3, 0.9, mB));
    expect(mA).toEqual(mB);

    const cA = createCoronaParams();
    const cB = createCoronaParams();
    const light: LightQuerySample = {
      sunDirLocal: [0.2, 0.05, 0.978],
      sunVisible: 0.18,
      skyLight: 0.12,
    };
    expect(evaluateCoronaInto(SQUARES_RING, light, cA, -1)).toBe(
      evaluateCoronaIntoTs(SQUARES_RING, light, cB, -1),
    );
    expect(cA).toEqual(cB);

    const sA = createArchStormPool();
    const sB = createArchStormPool();
    expect(evaluateArchStormsInto(SQUARES_RING, 10, 12.5, 4.2, 0.95, sA)).toBe(
      evaluateArchStormsIntoTs(SQUARES_RING, 10, 12.5, 4.2, 0.95, sB),
    );
    expect(sA).toEqual(sB);

    const times = new Float64Array([1.0, 4.5, 9.2, 14.8]);
    const mfA = new Float64Array(4 * MAX_METEOR_SLOTS * METEOR_SLOT_STRIDE_F64);
    const mfB = new Float64Array(4 * MAX_METEOR_SLOTS * METEOR_SLOT_STRIDE_F64);
    const mcA = new Uint8Array(4);
    const mcB = new Uint8Array(4);
    expect(evaluateMeteorsBatch(42, times, 4, 0.9, mfA, mcA)).toBe(
      evaluateMeteorsBatchTs(42, times, 4, 0.9, mfB, mcB),
    );
    expect(Array.from(mcA)).toEqual(Array.from(mcB));

    const sfA = new Float64Array(4 * MAX_ARCH_STORMS * STORM_SLOT_STRIDE_F64);
    const sfB = new Float64Array(4 * MAX_ARCH_STORMS * STORM_SLOT_STRIDE_F64);
    const scA = new Uint8Array(4);
    const scB = new Uint8Array(4);
    expect(evaluateArchStormsBatch(SQUARES_RING, 0, 0, times, 4, 0.9, sfA, scA)).toBe(
      evaluateArchStormsBatchTs(SQUARES_RING, 0, 0, times, 4, 0.9, sfB, scB),
    );
    expect(Array.from(scA)).toEqual(Array.from(scB));

    vi.unstubAllGlobals();
    resetDelightersWasmForTest();
    expect(isDelightersWasmAvailable()).toBe(true);
  });
});

describe('bounds.ts WASM vs pure-TS differential parity', () => {
  it('matches fillCameraFrustumBasis across normal, -0, large-angle, and non-finite inputs', () => {
    expect(isDelightersWasmAvailable()).toBe(true);
    const cases: readonly [number, number, number, number, number][] = [
      [0, 0, 1.1, 1280, 720],
      [-0, -0, 1.1, 1280, 720],
      [Math.PI * 0.5, -Math.PI * 0.25, 0.5, 1920, 1080],
      [-Math.PI, Math.PI * 0.49, 2.8, 320, 240],
      [123456.789, -98765.432, 0.001, 4096, 128],
      [1e6, -1e6, Math.PI - 0.001, 100, 4000],
      [1e8, -1e8, 1.2, 1280, 720], // triggers clean TS fallback (> 1e6)
      [0.3, 0.2, 0, 1280, 720],
      [0.3, 0.2, -1, 1280, 720],
      [0.3, 0.2, Math.PI, 1280, 720],
      [0.3, 0.2, Number.NaN, 1280, 720],
      [0.3, 0.2, Number.POSITIVE_INFINITY, 1280, 720],
      [Number.NaN, 0, 1.1, 1280, 720],
      [0, Number.NEGATIVE_INFINITY, 1.1, 1280, 720],
      [0, 0, 1.1, 0, 720],
      [0, 0, 1.1, 1280, -10],
      [0, 0, 1.1, Number.POSITIVE_INFINITY, 720],
    ];

    const wOut = createCameraFrustumBasis();
    const tOut = createCameraFrustumBasis();
    for (const [yaw, pitch, fov, width, height] of cases) {
      const wOk = fillCameraFrustumBasis(yaw, pitch, fov, width, height, wOut);
      const tOk = fillCameraFrustumBasisTs(yaw, pitch, fov, width, height, tOut);
      expect(wOk).toBe(tOk);
      expect(wOut.valid).toBe(tOut.valid);
      if (!tOk) continue;

      // Signed-zero parity on rx = -sin(yaw) at yaw = 0 / -0.
      if (yaw === 0) {
        expect(Object.is(wOut.rx, tOut.rx)).toBe(true);
      }
      for (const k of [
        'fx',
        'fy',
        'fz',
        'rx',
        'ry',
        'ux',
        'uy',
        'uz',
        'f',
        'fa',
        'diagHalfRad',
        'padX',
        'padY',
      ] as const) {
        expect(Math.abs(wOut[k] - tOut[k])).toBeLessThan(1e-12);
      }
    }
  });

  it('matches projectConeNdcBounds and multi-chunk projectConeNdcBoundsBatch (1,500 cones)', () => {
    const kernel = getDelightersWasmKernel();
    expect(kernel).not.toBeNull();
    const memBufBefore = kernel?.exports.mem.buffer;

    const basis = createCameraFrustumBasis();
    fillCameraFrustumBasis(0.62, 0.28, 1.15, 1600, 900, basis);

    const count = 1500; // > 1024 to exercise multi-chunking
    const cones = new Float64Array(count * 4);
    for (let i = 0; i < count; i++) {
      const az = ((i * 2.399963229728653) % (Math.PI * 2)) - Math.PI;
      const el = ((i % 97) / 96 - 0.5) * Math.PI;
      const scale = i % 13 === 0 ? 1e150 : i % 17 === 0 ? 1e-150 : 1;
      cones[i * 4] = Math.cos(el) * Math.cos(az) * scale;
      cones[i * 4 + 1] = Math.cos(el) * Math.sin(az) * scale;
      cones[i * 4 + 2] = Math.sin(el) * scale;
      cones[i * 4 + 3] = 0.005 + (i % 41) * 0.045;
    }
    // Inject explicit edge cases: zero vector, tiny vector, NaN, +-Inf, wide alpha >= PI/2, negative angle.
    cones.set([0, 0, 0, 0.1], 0);
    cones.set([1e-8, 0, 0, 0.1], 4);
    cones.set([Number.NaN, 0, 1, 0.1], 8);
    cones.set([Number.POSITIVE_INFINITY, 0, 1, 0.1], 12);
    cones.set([basis.fx, basis.fy, basis.fz, 1.7], 16);
    cones.set([basis.fx, basis.fy, basis.fz, -0.05], 20);
    cones.set([basis.fx, basis.fy, basis.fz, 0], 24);
    cones.set([basis.fx, basis.fy, basis.fz, Number.NaN], 28);

    const wBounds = new Float32Array(count * 4);
    const tBounds = new Float32Array(count * 4);
    const wVis = new Uint8Array(count);
    const tVis = new Uint8Array(count);

    const wCount = projectConeNdcBoundsBatch(basis, cones, count, wBounds, wVis);
    const tCount = projectConeNdcBoundsBatchTs(basis, cones, count, tBounds, tVis);
    expect(wCount).toBe(tCount);

    for (let i = 0; i < count; i++) {
      expect(wVis[i]).toBe(tVis[i]);
      if (tVis[i] === 1) {
        for (let k = 0; k < 4; k++) {
          expect(Math.abs((wBounds[i * 4 + k] ?? 0) - (tBounds[i * 4 + k] ?? 0))).toBeLessThan(
            1e-6,
          );
        }
      }
    }

    // Spot-check single-call projectConeNdcBounds + invalid basis fallback.
    const invalidBasis = createCameraFrustumBasis();
    const sW = new Float32Array(8);
    const sT = new Float32Array(8);
    expect(projectConeNdcBounds(invalidBasis, 1, 0, 0, 0.05, sW, 4)).toBe(true);
    expect(projectConeNdcBoundsTs(invalidBasis, 1, 0, 0, 0.05, sT, 4)).toBe(true);
    expect(Array.from(sW.subarray(4, 8))).toEqual([-1, -1, 1, 1]);
    expect(Array.from(sW)).toEqual(Array.from(sT));

    for (let i = 0; i < 64; i++) {
      const b = i * 4;
      const wOk = projectConeNdcBounds(
        basis,
        cones[b] ?? 0,
        cones[b + 1] ?? 0,
        cones[b + 2] ?? 0,
        cones[b + 3] ?? 0,
        sW,
        0,
      );
      const tOk = projectConeNdcBoundsTs(
        basis,
        cones[b] ?? 0,
        cones[b + 1] ?? 0,
        cones[b + 2] ?? 0,
        cones[b + 3] ?? 0,
        sT,
        0,
      );
      expect(wOk).toBe(tOk);
      if (tOk) {
        for (let k = 0; k < 4; k++) {
          expect(Math.abs((sW[k] ?? 0) - (sT[k] ?? 0))).toBeLessThan(1e-6);
        }
      }
    }

    // Zero memory.grow across multi-chunk batch.
    expect(kernel?.exports.mem.buffer).toBe(memBufBefore);
    expect(kernel?.exports.mem.buffer.byteLength).toBe(DELIGHTERS_WASM_PAGE_BYTES);
  });
});

describe('schedule.ts WASM vs pure-TS differential parity', () => {
  it('matches mix32, computeNightGain, and eclipseEdgeSignFromDayFraction across edge cases', () => {
    const ints = [
      0,
      -0,
      1,
      -1,
      42,
      0x7fffffff,
      0x80000000,
      0xffffffff,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (let i = 0; i < 256; i++) ints.push(i * 2654435761 - 0x70000000);
    for (const v of ints) {
      expect(mix32(v)).toBe(mix32Ts(v));
    }

    const skies = [
      -1,
      -0,
      0,
      0.0499,
      0.05,
      0.12,
      0.2,
      0.34,
      0.3401,
      1,
      2,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const s of skies) {
      expect(Math.abs(computeNightGain(s) - computeNightGainTs(s))).toBeLessThan(1e-14);
    }

    const fracs = [
      -1,
      -0,
      0,
      0.25,
      0.4999999,
      0.5,
      0.75,
      1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const f of fracs) {
      expect(eclipseEdgeSignFromDayFraction(f)).toBe(eclipseEdgeSignFromDayFractionTs(f));
    }
  });

  it('matches computeSisterRings across number, bigint, and all ring/cylinder preset seeds', () => {
    const seeds: Array<bigint | number> = [
      0,
      1,
      42,
      12345,
      0xffffffff,
      -12345,
      0n,
      1234567890123456789n,
      0xffffffffffffffffn,
      ...TEST_RING_SPECS.map((r) => r.seed),
    ];
    for (let i = 1; i <= 100; i++) seeds.push(i * 97);

    for (const seed of seeds) {
      const w = computeSisterRings(seed);
      const t = computeSisterRingsTs(seed);
      expect(w.length).toBe(t.length);
      for (let i = 0; i < t.length; i++) {
        const wr = w[i];
        const tr = t[i];
        expect(wr).toBeDefined();
        expect(tr).toBeDefined();
        if (!wr || !tr) continue;
        for (let k = 0; k < 3; k++) {
          expect(Math.abs((wr.centerDir[k] ?? 0) - (tr.centerDir[k] ?? 0))).toBeLessThan(1e-13);
          expect(Math.abs((wr.axis[k] ?? 0) - (tr.axis[k] ?? 0))).toBeLessThan(1e-13);
          expect(Math.abs((wr.tintRGB[k] ?? 0) - (tr.tintRGB[k] ?? 0))).toBeLessThan(1e-13);
        }
        expect(Math.abs(wr.angularRadiusRad - tr.angularRadiusRad)).toBeLessThan(1e-13);
        expect(Math.abs(wr.brightness - tr.brightness)).toBeLessThan(1e-13);
        expect(Math.abs(wr.sunPhase - tr.sunPhase)).toBeLessThan(1e-13);
      }
    }
  });

  it('matches evaluateMeteorsInto and multi-chunk evaluateMeteorsBatch (300 steps + extreme timeS)', () => {
    const steps = 300; // > 128 to exercise multi-chunking
    const times = new Float64Array(steps);
    for (let i = 0; i < steps; i++) times[i] = (i - 50) * 0.25;
    times[0] = -0;
    times[1] = Number.NaN;
    times[2] = Number.POSITIVE_INFINITY;
    times[3] = 1e12; // triggers clean i32-cycle overflow TS fallback inside WASM

    const wFlat = new Float64Array(steps * MAX_METEOR_SLOTS * METEOR_SLOT_STRIDE_F64);
    const tFlat = new Float64Array(steps * MAX_METEOR_SLOTS * METEOR_SLOT_STRIDE_F64);
    const wCounts = new Uint8Array(steps);
    const tCounts = new Uint8Array(steps);

    const wTotal = evaluateMeteorsBatch(SQUARES_RING.seed, times, steps, 0.92, wFlat, wCounts);
    const tTotal = evaluateMeteorsBatchTs(SQUARES_RING.seed, times, steps, 0.92, tFlat, tCounts);
    expect(wTotal).toBe(tTotal);
    expect(wTotal).toBeGreaterThan(0);

    for (let i = 0; i < steps; i++) {
      expect(wCounts[i]).toBe(tCounts[i]);
      const stepBase = i * MAX_METEOR_SLOTS * METEOR_SLOT_STRIDE_F64;
      for (let s = 0; s < MAX_METEOR_SLOTS; s++) {
        const b = stepBase + s * METEOR_SLOT_STRIDE_F64;
        expect(wFlat[b]).toBe(tFlat[b]);
        if (tFlat[b] === 1) {
          for (let k = 1; k < METEOR_SLOT_STRIDE_F64; k++) {
            expect(Math.abs((wFlat[b + k] ?? 0) - (tFlat[b + k] ?? 0))).toBeLessThan(1e-13);
          }
        }
      }
    }

    // Single-call parity including nightGain edge values and extra slots (> 4).
    const wPool = [...createMeteorPool(), ...createMeteorPool().slice(0, 1)];
    const tPool = [...createMeteorPool(), ...createMeteorPool().slice(0, 1)];
    const wExtra = wPool[4];
    const tExtra = tPool[4];
    if (wExtra && tExtra) {
      wExtra.active = true;
      tExtra.active = true;
    }
    expect(evaluateMeteorsInto(42, 10, 0.001, wPool)).toBe(0);
    expect(evaluateMeteorsIntoTs(42, 10, 0.001, tPool)).toBe(0);
    expect(wExtra?.active).toBe(false);
    expect(tExtra?.active).toBe(false);

    for (const timeS of [-12.5, -0, 0, 7.3, 18.9, 1e12, Number.NaN]) {
      const wc = evaluateMeteorsInto(42, timeS, 1, wPool);
      const tc = evaluateMeteorsIntoTs(42, timeS, 1, tPool);
      expect(wc).toBe(tc);
      for (let i = 0; i < MAX_METEOR_SLOTS; i++) {
        const ws = wPool[i];
        const ts = tPool[i];
        expect(ws?.active).toBe(ts?.active);
        if (ws?.active && ts?.active) {
          expect(Math.abs(ws.startX - ts.startX)).toBeLessThan(1e-13);
          expect(Math.abs(ws.startY - ts.startY)).toBeLessThan(1e-13);
          expect(Math.abs(ws.startZ - ts.startZ)).toBeLessThan(1e-13);
          expect(Math.abs(ws.arcLenRad - ts.arcLenRad)).toBeLessThan(1e-13);
          expect(Math.abs(ws.tanX - ts.tanX)).toBeLessThan(1e-13);
          expect(Math.abs(ws.tanY - ts.tanY)).toBeLessThan(1e-13);
          expect(Math.abs(ws.tanZ - ts.tanZ)).toBeLessThan(1e-13);
          expect(Math.abs(ws.uHead - ts.uHead)).toBeLessThan(1e-13);
          expect(Math.abs(ws.r - ts.r)).toBeLessThan(1e-13);
          expect(Math.abs(ws.g - ts.g)).toBeLessThan(1e-13);
          expect(Math.abs(ws.b - ts.b)).toBeLessThan(1e-13);
          expect(Math.abs(ws.tailFrac - ts.tailFrac)).toBeLessThan(1e-13);
        }
      }
    }
  });

  it('matches evaluateCoronaInto across squares/orbital/cylinder presets and degenerate inputs', () => {
    const rings: RingSpec[] = [
      SQUARES_RING,
      ORBITAL_RING,
      ...TEST_RING_SPECS,
      {
        ...SQUARES_RING,
        star: {
          ...SQUARES_RING.star,
          angularRadiusRad: Number.NaN,
          colorRGB: [-1, Number.NaN, Number.POSITIVE_INFINITY],
        },
      },
    ];
    const lights: LightQuerySample[] = [
      { sunDirLocal: [0.2, 0.05, 0.978], sunVisible: 0.0, skyLight: 0.0 },
      { sunDirLocal: [0.2, 0.05, 0.978], sunVisible: 0.005, skyLight: 0.01 },
      { sunDirLocal: [0.2, 0.05, 0.978], sunVisible: 0.12, skyLight: 0.1 },
      { sunDirLocal: [0.2, 0.05, 0.978], sunVisible: 0.22, skyLight: 0.2 },
      { sunDirLocal: [0.2, 0.05, 0.978], sunVisible: 0.65, skyLight: 0.55 },
      { sunDirLocal: [0.2, 0.05, 0.978], sunVisible: 1.0, skyLight: 1.0 },
      { sunDirLocal: [1, 0, 0], sunVisible: 0.18, skyLight: 0.12 }, // collinear with +s -> dLen <= 1e-4 fallback
      { sunDirLocal: [0, 0, 0], sunVisible: 0.18, skyLight: 0.12 }, // zero vector fallback
      { sunDirLocal: [Number.POSITIVE_INFINITY, 0, 1], sunVisible: 0.18, skyLight: 0.12 },
      { sunDirLocal: [0.2, 0.05, 0.978], sunVisible: Number.NaN, skyLight: 0.12 },
    ];

    const wOut = createCoronaParams();
    const tOut = createCoronaParams();
    for (const ring of rings) {
      for (const light of lights) {
        for (const edge of [1, -1, -0, 0, Number.NaN]) {
          // Prime sentinel values so untouched fields on 0-return are verified too.
          wOut.starX = tOut.starX = 0.33;
          wOut.diamondY = tOut.diamondY = 0.44;
          const ws = evaluateCoronaInto(ring, light, wOut, edge);
          const ts = evaluateCoronaIntoTs(ring, light, tOut, edge);
          expect(Math.abs(ws - ts)).toBeLessThan(1e-13);
          for (const k of [
            'strength',
            'diamondFlare',
            'edgeSign',
            'starX',
            'starY',
            'starZ',
            'starAlpha',
            'r',
            'g',
            'b',
            'diamondX',
            'diamondY',
            'diamondZ',
          ] as const) {
            expect(Math.abs(wOut[k] - tOut[k])).toBeLessThan(1e-13);
          }
        }
      }
    }
  });

  it('matches evaluateArchStormsInto and multi-chunk evaluateArchStormsBatch across presets & wrap seams', () => {
    const steps = 400; // > 256 to exercise multi-chunking
    const times = new Float64Array(steps);
    for (let i = 0; i < steps; i++) times[i] = (i - 40) * 0.2;
    times[0] = -0;
    times[1] = Number.NaN;
    times[2] = 1e12; // triggers clean i32-cycle overflow TS fallback

    const wFlat = new Float64Array(steps * MAX_ARCH_STORMS * STORM_SLOT_STRIDE_F64);
    const tFlat = new Float64Array(steps * MAX_ARCH_STORMS * STORM_SLOT_STRIDE_F64);
    const wCounts = new Uint8Array(steps);
    const tCounts = new Uint8Array(steps);

    for (const ring of TEST_RING_SPECS) {
      const wrapTiles = Math.floor(ring.circumferenceM / 64);
      const seamCoords: readonly [number, number][] = [
        [0, 0],
        [-1, 63.9999],
        [wrapTiles, 0],
      ];
      for (const [ts0, s] of seamCoords) {
        const wTot = evaluateArchStormsBatch(ring, ts0, s, times, steps, 0.9, wFlat, wCounts);
        const tTot = evaluateArchStormsBatchTs(ring, ts0, s, times, steps, 0.9, tFlat, tCounts);
        expect(wTot).toBe(tTot);
        for (let i = 0; i < steps; i++) {
          expect(wCounts[i]).toBe(tCounts[i]);
          const stepBase = i * MAX_ARCH_STORMS * STORM_SLOT_STRIDE_F64;
          for (let k = 0; k < MAX_ARCH_STORMS; k++) {
            const b = stepBase + k * STORM_SLOT_STRIDE_F64;
            expect(wFlat[b]).toBe(tFlat[b]);
            if (tFlat[b] === 1) {
              for (let j = 1; j < STORM_SLOT_STRIDE_F64; j++) {
                expect(Math.abs((wFlat[b + j] ?? 0) - (tFlat[b + j] ?? 0))).toBeLessThan(1e-13);
              }
            }
          }
        }
      }
    }

    // Single-call parity including rawAbsS overflow, vacuum atmosphere, and non-finite guards.
    const wPool = createArchStormPool();
    const tPool = createArchStormPool();
    const vacuumRing: RingSpec = {
      ...SQUARES_RING,
      atmosphere: { ...SQUARES_RING.atmosphere, density: 0 },
    };
    const singleCases: readonly [RingSpec, number, number, number, number][] = [
      [SQUARES_RING, 0, 0, 5.2, 0.95],
      [SQUARES_RING, 1e308, 0, 5.2, 0.95], // rawAbsS overflows to +Inf -> camSNorm = 0
      [SQUARES_RING, Number.NaN, 0, 5.2, 0.95],
      [SQUARES_RING, 0, Number.POSITIVE_INFINITY, 5.2, 0.95],
      [SQUARES_RING, 0, 0, 1e12, 0.95],
      [vacuumRing, 0, 0, 5.2, 0.95],
    ];
    for (const [ring, ts0, s, timeS, ng] of singleCases) {
      const wc = evaluateArchStormsInto(ring, ts0, s, timeS, ng, wPool);
      const tc = evaluateArchStormsIntoTs(ring, ts0, s, timeS, ng, tPool);
      expect(wc).toBe(tc);
      for (let i = 0; i < MAX_ARCH_STORMS; i++) {
        const ws = wPool[i];
        const ts = tPool[i];
        expect(ws?.active).toBe(ts?.active);
        if (ws?.active && ts?.active) {
          expect(Math.abs(ws.dirX - ts.dirX)).toBeLessThan(1e-13);
          expect(Math.abs(ws.dirY - ts.dirY)).toBeLessThan(1e-13);
          expect(Math.abs(ws.dirZ - ts.dirZ)).toBeLessThan(1e-13);
          expect(Math.abs(ws.angularRadiusRad - ts.angularRadiusRad)).toBeLessThan(1e-13);
          expect(Math.abs(ws.r - ts.r)).toBeLessThan(1e-13);
          expect(Math.abs(ws.g - ts.g)).toBeLessThan(1e-13);
          expect(Math.abs(ws.b - ts.b)).toBeLessThan(1e-13);
        }
      }
    }
  });
});

describe('sky-delighters WASM performance budgets (@arcward/perfkit)', () => {
  it('meets Rule-9 10x wall-clock budgets for batch cone projection and schedule sweeps', async () => {
    expect(isDelightersWasmAvailable()).toBe(true);
    const basis = createCameraFrustumBasis();
    fillCameraFrustumBasis(0.45, 0.22, 1.15, 1920, 1080, basis);

    const coneCount = 1024;
    const cones = new Float64Array(coneCount * 4);
    for (let i = 0; i < coneCount; i++) {
      const az = ((i * 2.399963229728653) % (Math.PI * 2)) - Math.PI;
      const el = ((i % 61) / 60 - 0.5) * 1.4;
      cones[i * 4] = Math.cos(el) * Math.cos(az);
      cones[i * 4 + 1] = Math.cos(el) * Math.sin(az);
      cones[i * 4 + 2] = Math.sin(el);
      cones[i * 4 + 3] = 0.015 + (i % 9) * 0.02;
    }
    const coneBounds = new Float32Array(coneCount * 4);
    const coneVis = new Uint8Array(coneCount);

    const meteorSteps = 128;
    const meteorTimes = new Float64Array(meteorSteps);
    for (let i = 0; i < meteorSteps; i++) meteorTimes[i] = i * 0.15;
    const meteorFlat = new Float64Array(meteorSteps * MAX_METEOR_SLOTS * METEOR_SLOT_STRIDE_F64);
    const meteorCounts = new Uint8Array(meteorSteps);

    const stormSteps = 256;
    const stormTimes = new Float64Array(stormSteps);
    for (let i = 0; i < stormSteps; i++) stormTimes[i] = i * 0.12;
    const stormFlat = new Float64Array(stormSteps * MAX_ARCH_STORMS * STORM_SLOT_STRIDE_F64);
    const stormCounts = new Uint8Array(stormSteps);

    const mPool = createMeteorPool();
    const sPool = createArchStormPool();
    const corona = createCoronaParams();
    const singleNdc = new Float32Array(4);
    const light: LightQuerySample = {
      sunDirLocal: [0.2, 0.05, 0.978],
      sunVisible: 0.18,
      skyLight: 0.12,
    };

    const runConesBatch = (fn: typeof projectConeNdcBoundsBatch) => {
      let acc = 0;
      for (let r = 0; r < 64; r++) {
        acc += fn(basis, cones, coneCount, coneBounds, coneVis);
      }
      return acc;
    };

    const runMeteorsBatch = (fn: typeof evaluateMeteorsBatch) => {
      let acc = 0;
      for (let r = 0; r < 256; r++) {
        acc += fn(SQUARES_RING.seed, meteorTimes, meteorSteps, 0.9, meteorFlat, meteorCounts);
      }
      return acc;
    };

    const runStormsBatch = (fn: typeof evaluateArchStormsBatch) => {
      let acc = 0;
      for (let r = 0; r < 128; r++) {
        acc += fn(SQUARES_RING, 12, 4.5, stormTimes, stormSteps, 0.9, stormFlat, stormCounts);
      }
      return acc;
    };

    const runFrameMix = () => {
      let acc = 0;
      for (let f = 0; f < 512; f++) {
        fillCameraFrustumBasis(0.4 + f * 0.01, 0.2, 1.15, 1920, 1080, basis);
        const ng = computeNightGain(0.12);
        acc += evaluateMeteorsInto(SQUARES_RING.seed, f * 0.1, ng, mPool);
        acc += evaluateCoronaInto(SQUARES_RING, light, corona, 1);
        acc += evaluateArchStormsInto(SQUARES_RING, 12, 4.5, f * 0.1, ng, sPool);
        for (let c = 0; c < 9; c++) {
          const b = c * 4;
          if (
            projectConeNdcBounds(
              basis,
              cones[b] ?? 0,
              cones[b + 1] ?? 0,
              cones[b + 2] ?? 1,
              cones[b + 3] ?? 0.05,
              singleNdc,
              0,
            )
          ) {
            acc++;
          }
        }
      }
      return acc;
    };

    const budgetOpts = { rounds: 5, warmups: 2, pauseMs: 10 };

    setDelightersWasmDisabledForTest(false);
    const conesWasm = await measureBudget(
      () => runConesBatch(projectConeNdcBoundsBatch),
      budgetOpts,
    );
    const meteorsWasm = await measureBudget(
      () => runMeteorsBatch(evaluateMeteorsBatch),
      budgetOpts,
    );
    const stormsWasm = await measureBudget(
      () => runStormsBatch(evaluateArchStormsBatch),
      budgetOpts,
    );
    const frameWasm = await measureBudget(runFrameMix, budgetOpts);

    setDelightersWasmDisabledForTest(true);
    const conesTs = await measureBudget(
      () => runConesBatch(projectConeNdcBoundsBatchTs),
      budgetOpts,
    );
    const meteorsTs = await measureBudget(
      () => runMeteorsBatch(evaluateMeteorsBatchTs),
      budgetOpts,
    );
    const stormsTs = await measureBudget(
      () => runStormsBatch(evaluateArchStormsBatchTs),
      budgetOpts,
    );
    const frameTs = await measureBudget(runFrameMix, budgetOpts);
    setDelightersWasmDisabledForTest(false);

    console.info(
      `[sky-delighters/wasm] cones64x1024: wasm=${conesWasm.normalisedMs.toFixed(3)}ms ts=${conesTs.normalisedMs.toFixed(3)}ms speedup=${(conesTs.normalisedMs / Math.max(conesWasm.normalisedMs, 1e-6)).toFixed(2)}x | ` +
        `meteors256x128: wasm=${meteorsWasm.normalisedMs.toFixed(3)}ms ts=${meteorsTs.normalisedMs.toFixed(3)}ms speedup=${(meteorsTs.normalisedMs / Math.max(meteorsWasm.normalisedMs, 1e-6)).toFixed(2)}x | ` +
        `storms128x256: wasm=${stormsWasm.normalisedMs.toFixed(3)}ms ts=${stormsTs.normalisedMs.toFixed(3)}ms speedup=${(stormsTs.normalisedMs / Math.max(stormsWasm.normalisedMs, 1e-6)).toFixed(2)}x | ` +
        `frame512: wasm=${frameWasm.normalisedMs.toFixed(3)}ms ts=${frameTs.normalisedMs.toFixed(3)}ms speedup=${(frameTs.normalisedMs / Math.max(frameWasm.normalisedMs, 1e-6)).toFixed(2)}x`,
    );

    // AGENTS.md Rule 9: assert constant 10x upper-bound caps only (real budgets in comments).
    // Real budget: 64x1024 cone projections <= 10 ms -> 10x CI cap = 100 ms.
    expect(conesWasm.normalisedMs).toBeLessThan(100);
    // Real budget: 256x128 meteor steps <= 10 ms -> 10x CI cap = 100 ms.
    expect(meteorsWasm.normalisedMs).toBeLessThan(100);
    // Real budget: 128x256 arch-storm steps <= 10 ms -> 10x CI cap = 100 ms.
    expect(stormsWasm.normalisedMs).toBeLessThan(100);
    // Real budget: 512 single-call delighter frames <= 15 ms -> 10x CI cap = 150 ms.
    expect(frameWasm.normalisedMs).toBeLessThan(150);
  });
});
