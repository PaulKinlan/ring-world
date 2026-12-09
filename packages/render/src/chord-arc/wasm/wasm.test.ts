import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHORD_ARC_INSTANCE_FLOATS,
  CHORD_ARC_STORAGE_FLOATS,
  CHORD_ARC_UNIFORM_FLOATS,
  type ChordArcCylinderFrameInput,
  type ChordArcCylinderFrameOutput,
  type ChordArcPhase,
  type ChordArcPointInput,
  type ChordArcSoAInput,
  type ChordArcStateInput,
  evalChordArcCylinderFramesBatch,
  evalChordArcCylinderFramesBatchTs,
  packChordArcInto,
  packChordArcIntoTs,
  packChordArcSoAInto,
  packChordArcSoAIntoTs,
} from '../arc.ts';
import { CHORD_ARC_KERNEL_WASM_B64 } from './bytes.ts';
import {
  CHORD_ARC_WASM_MAX_BATCH,
  decodeChordArcKernelBase64,
  getChordArcWasmRuntime,
  isChordArcWasmActive,
  setForceChordArcTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const ALL_RINGS: RingSpec[] = [
  ...Object.entries(presets).map(([name, ov]) => ringSpecFromSeed(1n, name, ov).spec),
  ...Object.entries(cylinderPresets).map(([name, ov]) => ringSpecFromSeed(1n, name, ov).spec),
  {
    ...ringSpecFromSeed(1n, 'small', presets.small).spec,
    circumferenceM: 1000,
    radiusM: 1000 / (2 * Math.PI),
  },
  {
    ...ringSpecFromSeed(1n, 'small', presets.small).spec,
    circumferenceM: 100.5,
    radiusM: 100.5 / (2 * Math.PI),
  },
];

function makeArcPoints(ring: RingSpec, count: number, seamOffset = -20): ChordArcPointInput[] {
  const C = ring.circumferenceM;
  const span = Math.min(C * 0.2, 80_000);
  const pts: ChordArcPointInput[] = [];
  for (let i = 0; i < count; i++) {
    const t = count <= 1 ? 0 : i / (count - 1);
    const rawS = C + seamOffset + t * span;
    const wrapped = ((rawS % C) + C) % C;
    const ts0 = Math.floor(wrapped / 64);
    const s = wrapped - ts0 * 64;
    pts.push({
      pos: {
        ts0,
        s,
        u: Math.sin(t * Math.PI * 1.5) * 600,
        h: 120 + Math.sin(t * Math.PI) * 185_000,
      },
      tNorm: t,
      effectiveG: 0.1 + 0.9 * Math.abs(2 * t - 1),
    });
  }
  return pts;
}

function toSoA(
  pts: readonly ChordArcPointInput[],
  extra: Omit<ChordArcSoAInput, 'ts0' | 's' | 'u' | 'h' | 'tNorm' | 'effectiveG'> = {},
): ChordArcSoAInput {
  const n = pts.length;
  const ts0 = new Float64Array(n);
  const s = new Float64Array(n);
  const u = new Float64Array(n);
  const h = new Float64Array(n);
  const tNorm = new Float64Array(n);
  const effectiveG = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = pts[i] as ChordArcPointInput;
    ts0[i] = p.pos.ts0;
    s[i] = p.pos.s;
    u[i] = p.pos.u;
    h[i] = p.pos.h;
    tNorm[i] = p.tNorm;
    effectiveG[i] = p.effectiveG ?? 0.5;
  }
  return { ts0, s, u, h, tNorm, effectiveG, ...extra };
}

function assertPackedExact(
  uW: Float32Array,
  sW: Float32Array,
  uT: Float32Array,
  sT: Float32Array,
  instances: number,
) {
  for (let i = 0; i < CHORD_ARC_UNIFORM_FLOATS; i++) {
    expect(Object.is(uW[i], uT[i])).toBe(true);
  }
  const activeFloats = instances * CHORD_ARC_INSTANCE_FLOATS;
  for (let i = 0; i < activeFloats; i++) {
    expect(Object.is(sW[i], sT[i])).toBe(true);
  }
}

afterEach(() => {
  setForceChordArcTsFallback(false);
});

describe('render/chord-arc WASM kernel binary & runtime', () => {
  it('satisfies <= 4,096 B, 0 imports, static 1-page memory, and matches committed .wasm', () => {
    const committed = new Uint8Array(readFileSync(join(wasmDir, 'arc-kernel.wasm')));
    const decoded = decodeChordArcKernelBase64(CHORD_ARC_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(committed.byteLength);
    expect(decoded.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(committed, decoded)).toBe(0);
    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isChordArcWasmActive()).toBe(true);
    const rt = getChordArcWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);
  });

  it('decodes base64 cleanly without globalThis.atob', () => {
    const origAtob = globalThis.atob;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      const decoded = decodeChordArcKernelBase64(CHORD_ARC_KERNEL_WASM_B64);
      const committed = new Uint8Array(readFileSync(join(wasmDir, 'arc-kernel.wasm')));
      expect(Buffer.compare(decoded, committed)).toBe(0);
    } finally {
      globalThis.atob = origAtob;
    }
  });

  it('falls back transparently via setForceChordArcTsFallback and when WebAssembly is undefined', async () => {
    const ring = ALL_RINGS[0] as RingSpec;
    const pts = makeArcPoints(ring, 16);
    const view: RingPos = { ts0: 0, s: ring.circumferenceM - 50, u: 10, h: 100 };
    const uW = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
    const sW = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
    const uF = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
    const sF = new Float32Array(CHORD_ARC_STORAGE_FLOATS);

    const resW = packChordArcInto(uW, sW, { points: pts }, ring, view, 3.25, false);
    setForceChordArcTsFallback(true);
    expect(isChordArcWasmActive()).toBe(false);
    const resF = packChordArcInto(uF, sF, { points: pts }, ring, view, 3.25, false);
    expect(resF).toEqual(resW);
    assertPackedExact(uF, sF, uW, sW, resW.instances);
    setForceChordArcTsFallback(false);

    // Cold module import with WebAssembly undefined must fall back cleanly to pure TS.
    const origWasm = globalThis.WebAssembly;
    try {
      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const coldRuntime = await import('./runtime.ts');
      const coldArc = await import('../arc.ts');
      expect(coldRuntime.isChordArcWasmActive()).toBe(false);
      const uCold = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
      const sCold = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
      const resCold = coldArc.packChordArcInto(
        uCold,
        sCold,
        { points: pts },
        ring,
        view,
        3.25,
        false,
      );
      expect(resCold).toEqual(resW);
      assertPackedExact(uCold, sCold, uW, sW, resW.instances);
    } finally {
      (globalThis as { WebAssembly?: unknown }).WebAssembly = origWasm;
      vi.resetModules();
    }
  });
});

describe('render/chord-arc WASM vs pure-TS parity', () => {
  it('matches packChordArcIntoTs and packChordArcSoAIntoTs bit-exactly across all ring/cylinder presets and seam wraps', () => {
    expect(isChordArcWasmActive()).toBe(true);
    const phases: ChordArcPhase[] = ['preview', 'pulse-climb', 'ballistic-coast', 'reentry-flare'];
    const uW = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
    const sW = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
    const uT = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
    const sT = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
    const uSoaW = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
    const sSoaW = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
    const uSoaT = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
    const sSoaT = new Float32Array(CHORD_ARC_STORAGE_FLOATS);

    for (let rIdx = 0; rIdx < ALL_RINGS.length; rIdx++) {
      const ring = ALL_RINGS[rIdx] as RingSpec;
      const C = ring.circumferenceM;
      const lastTile = Math.max(0, Math.floor(C / 64) - 1);
      const views: RingPos[] = [
        { ts0: lastTile, s: Math.min(63.5, Math.max(0, C - lastTile * 64 - 1)), u: -15, h: 80 },
        { ts0: 0, s: 12.25, u: 40, h: 250 },
      ];
      for (const count of [3, 64, 100, 700]) {
        const pts = makeArcPoints(ring, count, -35);
        const phase = phases[(rIdx + count) % phases.length] as ChordArcPhase;
        const explicitApex = count === 64 ? { ts0: 0, s: 5, u: 12, h: 210_000 } : undefined;
        const explicitTarget = count === 100 ? { ts0: lastTile, s: 60, u: -40, h: 45 } : undefined;
        const arcObj: ChordArcStateInput = {
          points: pts,
          apexPos: explicitApex,
          targetPos: explicitTarget,
          airTopM: count === 3 ? 250_000 : 120_000,
          apexAltM: count === 100 ? 190_000 : undefined,
          progressNorm: 0.37,
          phase,
          intensity: 1.4,
        };
        const arcSoa = toSoA(pts, {
          apexPos: explicitApex,
          targetPos: explicitTarget,
          airTopM: arcObj.airTopM,
          apexAltM: arcObj.apexAltM,
          progressNorm: arcObj.progressNorm,
          phase,
          intensity: arcObj.intensity,
        });

        for (const view of views) {
          const reduced = count === 100;
          const resW = packChordArcInto(uW, sW, arcObj, ring, view, 7.25, reduced);
          const resT = packChordArcIntoTs(uT, sT, arcObj, ring, view, 7.25, reduced);
          expect(resW).toEqual(resT);
          if (resW.reason === 'ok') {
            assertPackedExact(uW, sW, uT, sT, resW.instances);
          }

          const resSoaW = packChordArcSoAInto(uSoaW, sSoaW, arcSoa, ring, view, 7.25, reduced);
          const resSoaT = packChordArcSoAIntoTs(uSoaT, sSoaT, arcSoa, ring, view, 7.25, reduced);
          expect(resSoaW).toEqual(resSoaT);
          expect(resSoaW).toEqual(resW);
          if (resSoaW.reason === 'ok') {
            assertPackedExact(uSoaW, sSoaW, uSoaT, sSoaT, resSoaW.instances);
            assertPackedExact(uSoaW, sSoaW, uW, sW, resSoaW.instances);
          }
        }
      }
    }
  });

  it('matches pure TS on -0, NaN/Infinity, sparse invalid points, overflow markers, degenerate segments, and subnormal C', () => {
    expect(isChordArcWasmActive()).toBe(true);
    const ring = ALL_RINGS[0] as RingSpec;
    const C = ring.circumferenceM;

    const scenarios: Array<{
      arc: ChordArcStateInput | null;
      ring: RingSpec | null;
      view: RingPos | null;
      timeS: number;
      reduced: boolean;
    }> = [
      // -0 coordinates and inputs
      {
        arc: {
          points: [
            { pos: { ts0: -0, s: -0, u: -0, h: -0 }, tNorm: -0, effectiveG: -0 },
            { pos: { ts0: 0, s: 50, u: -0, h: 25 }, tNorm: 1, effectiveG: 1 },
          ],
          progressNorm: -0,
          intensity: 1,
        },
        ring,
        view: { ts0: -0, s: -0, u: -0, h: -0 },
        timeS: -0,
        reduced: false,
      },
      // Sparse invalid points + NaN tNorm index preservation + explicit NaN effectiveG vs undefined
      {
        arc: {
          points: [
            { pos: { ts0: 0, s: 0, u: 0, h: 10 }, tNorm: 0, effectiveG: undefined },
            { pos: { ts0: Number.NaN, s: 10, u: 0, h: 20 }, tNorm: 0.25, effectiveG: 0.5 },
            { pos: { ts0: 0, s: 500, u: 25, h: 400 }, tNorm: Number.NaN, effectiveG: Number.NaN },
            {
              pos: { ts0: 0, s: 1200, u: -10, h: 50 },
              tNorm: Number.POSITIVE_INFINITY,
              effectiveG: 9,
            },
          ],
          airTopM: -100,
          progressNorm: Number.NaN,
          phase: 'unknown-phase' as ChordArcPhase,
          intensity: Number.POSITIVE_INFINITY,
        },
        ring,
        view: { ts0: 0, s: 0, u: 0, h: 0 },
        timeS: Number.NaN,
        reduced: true,
      },
      // Explicit apexPos / targetPos whose u - view.u overflows to Infinity (must NOT fall back to sample apex/target)
      {
        arc: {
          points: [
            { pos: { ts0: 0, s: 0, u: -1e307, h: 100 }, tNorm: 0 },
            { pos: { ts0: 0, s: 2000, u: -1e307, h: 5000 }, tNorm: 1 },
          ],
          apexPos: { ts0: 0, s: 1000, u: 1e308, h: 9000 },
          targetPos: { ts0: 0, s: 2000, u: 1e308, h: 10 },
        },
        ring,
        view: { ts0: 0, s: 0, u: -1e308, h: 0 },
        timeS: 2,
        reduced: false,
      },
      // Extreme 1e308 span (approxSpanM -> Infinity => baseRibbonWidthM = 3.5, dashCount = 12)
      {
        arc: {
          points: [
            { pos: { ts0: 0, s: 0, u: -1e308, h: 0 }, tNorm: 0 },
            { pos: { ts0: 0, s: 500, u: 0, h: 1e308 }, tNorm: 0.5 },
            { pos: { ts0: 0, s: 1000, u: 1e308, h: 0 }, tNorm: 1 },
          ],
        },
        ring,
        view: { ts0: 0, s: 0, u: 0, h: 0 },
        timeS: 1,
        reduced: false,
      },
      // Exact antipode seam (-C/2 and +C/2)
      {
        arc: {
          points: [
            { pos: { ts0: 0, s: C * 0.5, u: 0, h: 100 }, tNorm: 0 },
            { pos: { ts0: 0, s: C * 0.5 + 100, u: 0, h: 200 }, tNorm: 1 },
          ],
        },
        ring,
        view: { ts0: 0, s: 0, u: 0, h: 0 },
        timeS: 0,
        reduced: false,
      },
      // All degenerate segments (< 1e-3 m) -> empty without mutating buffers
      {
        arc: {
          points: [
            { pos: { ts0: 0, s: 10, u: 0, h: 5 }, tNorm: 0 },
            { pos: { ts0: 0, s: 10.0001, u: 0, h: 5 }, tNorm: 1 },
          ],
        },
        ring,
        view: { ts0: 0, s: 0, u: 0, h: 0 },
        timeS: 1,
        reduced: false,
      },
      // Intensity below threshold / NaN / invalid ring / subnormal circumference
      {
        arc: {
          points: [
            { pos: { ts0: 0, s: 0, u: 0, h: 0 }, tNorm: 0 },
            { pos: { ts0: 0, s: 100, u: 0, h: 50 }, tNorm: 1 },
          ],
          intensity: 0.005,
        },
        ring,
        view: { ts0: 0, s: 0, u: 0, h: 0 },
        timeS: 1,
        reduced: false,
      },
      {
        arc: {
          points: [
            { pos: { ts0: 0, s: 0, u: 0, h: 0 }, tNorm: 0 },
            { pos: { ts0: 0, s: 100, u: 0, h: 50 }, tNorm: 1 },
          ],
        },
        ring: { ...ring, circumferenceM: 1e-310 },
        view: { ts0: 0, s: 0, u: 0, h: 0 },
        timeS: 1,
        reduced: false,
      },
      {
        arc: null,
        ring,
        view: { ts0: 0, s: 0, u: 0, h: 0 },
        timeS: 1,
        reduced: false,
      },
      {
        arc: {
          points: [
            { pos: { ts0: 0, s: 0, u: 0, h: 0 }, tNorm: 0 },
            { pos: { ts0: 0, s: 100, u: 0, h: 50 }, tNorm: 1 },
          ],
        },
        ring: null,
        view: { ts0: 0, s: 0, u: 0, h: 0 },
        timeS: 1,
        reduced: false,
      },
    ];

    for (const sc of scenarios) {
      const uW = new Float32Array(CHORD_ARC_UNIFORM_FLOATS).fill(42);
      const sW = new Float32Array(CHORD_ARC_STORAGE_FLOATS).fill(42);
      const uT = new Float32Array(CHORD_ARC_UNIFORM_FLOATS).fill(42);
      const sT = new Float32Array(CHORD_ARC_STORAGE_FLOATS).fill(42);

      const resW = packChordArcInto(uW, sW, sc.arc, sc.ring, sc.view, sc.timeS, sc.reduced);
      const resT = packChordArcIntoTs(uT, sT, sc.arc, sc.ring, sc.view, sc.timeS, sc.reduced);
      expect(resW).toEqual(resT);
      assertPackedExact(uW, sW, uT, sT, resW.reason === 'ok' ? resW.instances : 0);
      if (resW.reason !== 'ok') {
        expect(uW[0]).toBe(42);
        expect(sW[0]).toBe(42);
      }
    }
  });

  it('matches evalChordArcCylinderFramesBatchTs across cylinder & great-ring scales, cancellation zones, and multi-chunk fallback', () => {
    expect(isChordArcWasmActive()).toBe(true);
    const n = 640; // spans > 512 CHORD_ARC_WASM_MAX_BATCH chunk boundary
    const input: ChordArcCylinderFrameInput = {
      ds: new Float64Array(n),
      du: new Float64Array(n),
      h: new Float64Array(n),
      nx: new Float64Array(n),
      ny: new Float64Array(n),
      nz: new Float64Array(n),
    };
    const outW: ChordArcCylinderFrameOutput = {
      camRelX: new Float64Array(n),
      camRelY: new Float64Array(n),
      camRelZ: new Float64Array(n),
      rotNx: new Float64Array(n),
      rotNy: new Float64Array(n),
      rotNz: new Float64Array(n),
    };
    const outT: ChordArcCylinderFrameOutput = {
      camRelX: new Float64Array(n),
      camRelY: new Float64Array(n),
      camRelZ: new Float64Array(n),
      rotNx: new Float64Array(n),
      rotNy: new Float64Array(n),
      rotNz: new Float64Array(n),
    };

    for (const radiusM of [500, 3_260, 160_000, 1.53e11]) {
      const safeR = Math.max(1000, radiusM);
      for (let i = 0; i < n; i++) {
        // Mix tiny cancellation-regime angles (< 1e-2) with full-ring angles up to +/-pi.
        const theta = i < 64 ? (i - 32) * 3e-4 : ((i / n) * 2 - 1) * Math.PI;
        input.ds[i] = theta * safeR;
        input.du[i] = Math.sin(i * 0.17) * 5000;
        input.h[i] = 100 + Math.cos(i * 0.11) * 40_000;
        input.nx[i] = Math.cos(i * 0.23);
        input.ny[i] = Math.sin(i * 0.31) * 0.5;
        input.nz[i] = Math.sin(i * 0.23);
      }
      // Exercise -0, NaN, and huge |ds/R| >= 1e9 per-chunk TS fallback.
      input.ds[0] = -0;
      input.ds[1] = Number.NaN;
      input.ds[550] = 2e9 * safeR;

      const cW = evalChordArcCylinderFramesBatch(input, outW, n, 125.5, radiusM);
      const cT = evalChordArcCylinderFramesBatchTs(input, outT, n, 125.5, radiusM);
      expect(cW).toBe(n);
      expect(cT).toBe(n);

      for (const key of ['camRelX', 'camRelY', 'camRelZ', 'rotNx', 'rotNy', 'rotNz'] as const) {
        for (let i = 0; i < n; i++) {
          const w = outW[key][i] as number;
          const t = outT[key][i] as number;
          expect(Number.isNaN(w)).toBe(Number.isNaN(t));
          if (Number.isFinite(t)) {
            expect(Math.abs(w - t)).toBeLessThanOrEqual(1e-12 * Math.max(1, Math.abs(t)));
          }
        }
      }
    }

    // Static linear memory must remain strictly 1 page (0 memory.grow).
    expect(getChordArcWasmRuntime()?.exports.mem.buffer.byteLength).toBe(65_536);
    expect(evalChordArcCylinderFramesBatch(input, outW, 0, 0, 10_000)).toBe(0);
  });
});

describe('render/chord-arc WASM performance budgets', () => {
  it('meets Rule-9 10x wall-clock budgets for chord-arc packing and cylinder-space frames', async () => {
    expect(isChordArcWasmActive()).toBe(true);
    const ring = ALL_RINGS[0] as RingSpec;
    const view: RingPos = { ts0: 0, s: ring.circumferenceM - 40, u: 0, h: 120 };
    const pts64 = makeArcPoints(ring, 64);
    const arcObj: ChordArcStateInput = {
      points: pts64,
      airTopM: 120_000,
      phase: 'ballistic-coast',
      progressNorm: 0.45,
    };
    const pts256 = makeArcPoints(ring, 256);
    const arcSoa = toSoA(pts256, {
      airTopM: 120_000,
      phase: 'ballistic-coast',
      progressNorm: 0.45,
    });
    const u = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
    const s = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
    const packIters = 2000;

    const packWasm = await measureBudget(
      () => {
        for (let k = 0; k < packIters; k++) {
          packChordArcInto(u, s, arcObj, ring, view, 4.5, false);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 0 },
    );
    const packTs = await measureBudget(
      () => {
        for (let k = 0; k < packIters; k++) {
          packChordArcIntoTs(u, s, arcObj, ring, view, 4.5, false);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 0 },
    );

    const soaWasm = await measureBudget(
      () => {
        for (let k = 0; k < packIters; k++) {
          packChordArcSoAInto(u, s, arcSoa, ring, view, 4.5, false);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 0 },
    );
    const soaTs = await measureBudget(
      () => {
        for (let k = 0; k < packIters; k++) {
          packChordArcSoAIntoTs(u, s, arcSoa, ring, view, 4.5, false);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 0 },
    );

    const frameN = CHORD_ARC_WASM_MAX_BATCH;
    const frameIters = 400;
    const fIn: ChordArcCylinderFrameInput = {
      ds: new Float64Array(frameN),
      du: new Float64Array(frameN),
      h: new Float64Array(frameN),
      nx: new Float64Array(frameN),
      ny: new Float64Array(frameN),
      nz: new Float64Array(frameN),
    };
    const fOut: ChordArcCylinderFrameOutput = {
      camRelX: new Float64Array(frameN),
      camRelY: new Float64Array(frameN),
      camRelZ: new Float64Array(frameN),
      rotNx: new Float64Array(frameN),
      rotNy: new Float64Array(frameN),
      rotNz: new Float64Array(frameN),
    };
    for (let i = 0; i < frameN; i++) {
      fIn.ds[i] = ((i / frameN) * 2 - 1) * ring.circumferenceM * 0.25;
      fIn.du[i] = Math.sin(i * 0.1) * 1000;
      fIn.h[i] = 100 + Math.sin((i / frameN) * Math.PI) * 160_000;
      fIn.nx[i] = 0;
      fIn.ny[i] = 0;
      fIn.nz[i] = 1;
    }

    const cylWasm = await measureBudget(
      () => {
        for (let k = 0; k < frameIters; k++) {
          evalChordArcCylinderFramesBatch(fIn, fOut, frameN, 120, ring.radiusM);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 0 },
    );
    const cylTs = await measureBudget(
      () => {
        for (let k = 0; k < frameIters; k++) {
          evalChordArcCylinderFramesBatchTs(fIn, fOut, frameN, 120, ring.radiusM);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 0 },
    );

    console.info(
      `[render/chord-arc wasm bench] pack64(${packIters}x): wasm=${packWasm.ms.toFixed(2)}ms (norm=${packWasm.normalisedMs.toFixed(2)}ms) vs ts=${packTs.ms.toFixed(2)}ms (${(packTs.ms / Math.max(1e-6, packWasm.ms)).toFixed(2)}x) | packSoA256(${packIters}x): wasm=${soaWasm.ms.toFixed(2)}ms (norm=${soaWasm.normalisedMs.toFixed(2)}ms) vs ts=${soaTs.ms.toFixed(2)}ms (${(soaTs.ms / Math.max(1e-6, soaWasm.ms)).toFixed(2)}x) | cylFrames(${frameIters}x${frameN}): wasm=${cylWasm.ms.toFixed(2)}ms (norm=${cylWasm.normalisedMs.toFixed(2)}ms) vs ts=${cylTs.ms.toFixed(2)}ms (${(cylTs.ms / Math.max(1e-6, cylWasm.ms)).toFixed(2)}x) [runnerFactor=${packWasm.runnerFactor.toFixed(2)}]`,
    );

    // Real budget: 2,000 x 64-pt packChordArcInto <= 20 ms; Rule-9 10x CI cap = 200 ms.
    expect(packWasm.normalisedMs).toBeLessThan(200);
    // Real budget: 2,000 x 256-pt packChordArcSoAInto <= 20 ms; Rule-9 10x CI cap = 200 ms.
    expect(soaWasm.normalisedMs).toBeLessThan(200);
    // Real budget: 400 x 512 = 204,800 cylinder frames <= 20 ms; Rule-9 10x CI cap = 200 ms.
    expect(cylWasm.normalisedMs).toBeLessThan(200);
  });
});
