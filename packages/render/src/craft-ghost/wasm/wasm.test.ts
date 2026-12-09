import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createGhostPackScratch,
  GHOST_HEADER_VEC4S,
  GHOST_ITEM_VEC4S,
  GHOST_UNIFORM_FLOATS,
  type GhostRenderInput,
  type GhostTrailNodeInput,
  MAX_GHOST_INSTANCES,
  MAX_GHOST_TRAIL_POINTS,
  packGhostInto,
  packGhostIntoTs,
  packGhostSoAInto,
} from '../trail.ts';
import { GHOST_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeBase64,
  GHOST_TRAIL_IN_STRIDE,
  GHOST_WASM_MEMORY_PAGES,
  getGhostKernel,
  MAX_GHOST_CHUNK_NODES,
  MAX_SYNC_GHOST_WASM_BYTES,
  resetGhostWasmForTest,
  setGhostWasmDisabledForTest,
} from './runtime.ts';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function expectBitExactF32(
  actual: Float32Array,
  expected: Float32Array,
  len = actual.length,
): void {
  for (let i = 0; i < len; i++) {
    expect(Object.is(actual[i], expected[i])).toBe(true);
  }
}

function trailToSoA(trail: readonly GhostTrailNodeInput[]): Float64Array {
  const out = new Float64Array(trail.length * GHOST_TRAIL_IN_STRIDE);
  for (let i = 0; i < trail.length; i++) {
    const node = trail[i];
    const off = i * GHOST_TRAIL_IN_STRIDE;
    if (!node?.pos) {
      out[off] = Number.NaN;
      continue;
    }
    out[off] = node.pos.ts0;
    out[off + 1] = node.pos.s;
    out[off + 2] = node.pos.u;
    out[off + 3] = node.pos.h;
    out[off + 4] = typeof node.age01 === 'number' ? node.age01 : Number.NaN;
    out[off + 5] = node.boostActive ? 1 : 0;
    out[off + 6] = i;
  }
  return out;
}

describe('craft-ghost WASM kernel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetGhostWasmForTest();
  });

  it('binary matches disk, stays <= 4,096 B, has 0 imports and fixed 1-page static memory', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const diskBytes = new Uint8Array(readFileSync(join(dir, 'ghost-kernel.wasm')));
    const decoded = decodeBase64(GHOST_KERNEL_WASM_B64);

    expect(decoded.byteLength).toBe(diskBytes.byteLength);
    expect(Buffer.compare(decoded, diskBytes)).toBe(0);
    expect(decoded.byteLength).toBeLessThanOrEqual(MAX_SYNC_GHOST_WASM_BYTES);
    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const kernel = getGhostKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.wasmByteLength).toBe(decoded.byteLength);
    expect(kernel?.exports.mem.buffer.byteLength).toBe(GHOST_WASM_MEMORY_PAGES * 65536);
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    resetGhostWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getGhostKernel()).toBeNull();

    const C = spec.circumferenceM;
    const camPos = fromAbsS(C - 40, C, 5, 60);
    const ghost: GhostRenderInput = {
      pos: fromAbsS(30, C, 12, 75),
      yaw: 0.35,
      roll: -0.2,
      speedMps: 145,
      boostActive: true,
      mode: 'champion',
      trail: Array.from({ length: 12 }, (_, i) => ({
        pos: fromAbsS((24 - i * 8 + C) % C, C, 12 - i, 74 - i * 0.5),
        age01: i / 12,
        boostActive: i < 4,
      })),
    };
    const scratch = createGhostPackScratch();
    const outFallback = new Float32Array(GHOST_UNIFORM_FLOATS);
    const outRef = new Float32Array(GHOST_UNIFORM_FLOATS);
    const resFallback = { instanceCount: 0 };
    const resRef = { instanceCount: 0 };

    packGhostInto(outFallback, scratch, spec, camPos, 0.2, -0.1, 12.5, false, ghost, resFallback);
    packGhostIntoTs(outRef, scratch, spec, camPos, 0.2, -0.1, 12.5, false, ghost, resRef);
    expect(resFallback.instanceCount).toBe(resRef.instanceCount);
    expectBitExactF32(
      outFallback,
      outRef,
      (GHOST_HEADER_VEC4S + resRef.instanceCount * GHOST_ITEM_VEC4S) * 4,
    );
  });

  it('matches packGhostIntoTs bit-for-bit across all ring/cylinder presets, seam wraps, sorting, and edge guards', () => {
    expect(getGhostKernel()).not.toBeNull();
    const rng = mulberry32(0x24681357);
    const allSpecs: RingSpec[] = [
      ...Object.values(presets).map((p) => ringSpecFromName('amber-hollow', p).spec),
      ...Object.values(cylinderPresets).map((p) => ringSpecFromName('amber-hollow', p).spec),
    ];

    const scratch = createGhostPackScratch();
    const outWasm = new Float32Array(GHOST_UNIFORM_FLOATS);
    const outSoa = new Float32Array(GHOST_UNIFORM_FLOATS);
    const outTs = new Float32Array(GHOST_UNIFORM_FLOATS);
    const resWasm = { instanceCount: 0 };
    const resSoa = { instanceCount: 0 };
    const resTs = { instanceCount: 0 };

    for (const spec of allSpecs) {
      const C = spec.circumferenceM;
      const camPos: RingPos = fromAbsS(C - 50, C, -20, 80);
      const trail: GhostTrailNodeInput[] = [
        // Seam-crossing node right near camera
        { pos: fromAbsS(15, C, -15, 85), boostActive: true },
        // Skipped null/non-finite/out-of-range nodes preserving prevPos and origIdx
        null as never,
        { pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 }, age01: 0.2 },
        { pos: fromAbsS(100_000 % C, C, 80_000, 80), age01: 0.3 },
        // NaN u/h fallback + -0 age01
        { pos: { ts0: 0, s: 5, u: Number.NaN, h: Number.POSITIVE_INFINITY }, age01: -0 },
      ];
      for (let i = 0; i < 36; i++) {
        trail.push({
          pos: fromAbsS(
            (((200 - i * 18 + (rng() - 0.5) * 90) % C) + C) % C,
            C,
            (rng() - 0.5) * 400,
            60 + rng() * 60,
          ),
          ...(i % 3 === 0 ? {} : { age01: rng() * 1.3 - 0.1 }),
          boostActive: i % 4 === 0,
        });
      }

      const ghost: GhostRenderInput = {
        pos: fromAbsS(35, C, -10, 90),
        yaw: (rng() - 0.5) * 6,
        roll: (rng() - 0.5) * 4,
        speedMps: rng() * 2500 - 100,
        boostActive: true,
        mode: rng() > 0.5 ? 'champion' : 'pb',
        trail,
      };
      const soa = trailToSoA(trail);
      const camYaw = (rng() - 0.5) * 6;
      const camPitch = (rng() - 0.5) * 2.5;
      const timeS = rng() * 1000;

      outWasm.fill(-99);
      outSoa.fill(-99);
      outTs.fill(-99);

      packGhostInto(outWasm, scratch, spec, camPos, camYaw, camPitch, timeS, false, ghost, resWasm);
      packGhostSoAInto(
        outSoa,
        scratch,
        spec,
        camPos,
        camYaw,
        camPitch,
        timeS,
        false,
        ghost,
        soa,
        trail.length,
        resSoa,
      );
      packGhostIntoTs(outTs, scratch, spec, camPos, camYaw, camPitch, timeS, false, ghost, resTs);

      expect(resWasm.instanceCount).toBe(resTs.instanceCount);
      expect(resSoa.instanceCount).toBe(resTs.instanceCount);
      expect(resWasm.instanceCount).toBeGreaterThan(0);

      const floats = (GHOST_HEADER_VEC4S + resTs.instanceCount * GHOST_ITEM_VEC4S) * 4;
      expectBitExactF32(outWasm, outTs, floats);
      expectBitExactF32(outSoa, outTs, floats);
    }

    // Extreme finite angles (> 1e6), NaN/Infinity inputs, and out-of-range empty return.
    const spec = allSpecs[0] as RingSpec;
    const hugeAngleGhost: GhostRenderInput = {
      pos: { ts0: 0, s: 50, u: -0, h: -0 },
      yaw: 2e6 + 0.125,
      roll: Number.NaN,
      speedMps: Number.POSITIVE_INFINITY,
      mode: 'pb',
      trail: [{ pos: { ts0: 0, s: 25, u: 0, h: 0 }, age01: Number.NaN }],
    };
    packGhostInto(
      outWasm,
      scratch,
      spec,
      { ts0: 0, s: 0, u: 0, h: 0 },
      -3e6,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      true,
      hugeAngleGhost,
      resWasm,
    );
    packGhostIntoTs(
      outTs,
      scratch,
      spec,
      { ts0: 0, s: 0, u: 0, h: 0 },
      -3e6,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      true,
      hugeAngleGhost,
      resTs,
    );
    expect(resWasm.instanceCount).toBe(resTs.instanceCount);
    expectBitExactF32(
      outWasm,
      outTs,
      (GHOST_HEADER_VEC4S + resTs.instanceCount * GHOST_ITEM_VEC4S) * 4,
    );
  });

  it('streams multi-chunk trail arrays (> 1,024 nodes) identically to TS', () => {
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    const total = MAX_GHOST_CHUNK_NODES + 64;
    const trail: GhostTrailNodeInput[] = [];
    for (let i = 0; i < total; i++) {
      const visibleTail = i >= total - MAX_GHOST_TRAIL_POINTS;
      trail.push({
        pos: {
          ts0: visibleTail ? 0 : 20_000 + i,
          s: visibleTail ? (i - (total - MAX_GHOST_TRAIL_POINTS)) * 10 : 0,
          u: visibleTail ? 12 : 90_000,
          h: 50,
        },
        boostActive: i % 2 === 0,
      });
    }
    const ghost: GhostRenderInput = {
      pos: { ts0: 0, s: 400, u: 12, h: 55 },
      yaw: 0.1,
      roll: 0.05,
      speedMps: 120,
      mode: 'champion',
      trail,
    };
    const soa = trailToSoA(trail);
    const camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 50 };
    const scratch = createGhostPackScratch();
    const outWasm = new Float32Array(GHOST_UNIFORM_FLOATS);
    const outSoa = new Float32Array(GHOST_UNIFORM_FLOATS);
    const outTs = new Float32Array(GHOST_UNIFORM_FLOATS);
    const rWasm = { instanceCount: 0 };
    const rSoa = { instanceCount: 0 };
    const rTs = { instanceCount: 0 };

    packGhostInto(outWasm, scratch, spec, camPos, 0.2, -0.05, 5, false, ghost, rWasm);
    packGhostSoAInto(outSoa, scratch, spec, camPos, 0.2, -0.05, 5, false, ghost, soa, total, rSoa);
    packGhostIntoTs(outTs, scratch, spec, camPos, 0.2, -0.05, 5, false, ghost, rTs);

    expect(rWasm.instanceCount).toBe(MAX_GHOST_INSTANCES);
    expect(rSoa.instanceCount).toBe(rTs.instanceCount);
    const floats = (GHOST_HEADER_VEC4S + MAX_GHOST_INSTANCES * GHOST_ITEM_VEC4S) * 4;
    expectBitExactF32(outWasm, outTs, floats);
    expectBitExactF32(outSoa, outTs, floats);
  });

  it('meets @arcward/perfkit wall-clock budgets for object-array and flat-SoA ghost packing', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    const C = spec.circumferenceM;
    const camPos = fromAbsS(C - 25, C, 0, 50);
    const trail: GhostTrailNodeInput[] = Array.from({ length: MAX_GHOST_TRAIL_POINTS }, (_, i) => ({
      pos: fromAbsS((200 - i * 6 + C) % C, C, (i - 16) * 2, 55 + i * 0.2),
      age01: i / MAX_GHOST_TRAIL_POINTS,
      boostActive: i < 8,
    }));
    const ghost: GhostRenderInput = {
      pos: fromAbsS(210, C, 0, 58),
      yaw: 0.15,
      roll: -0.08,
      speedMps: 185,
      boostActive: true,
      mode: 'champion',
      trail,
    };
    const soa = trailToSoA(trail);
    const scratch = createGhostPackScratch();
    const out = new Float32Array(GHOST_UNIFORM_FLOATS);
    const res = { instanceCount: 0 };

    // Real budget (500x 33-instance object-array packGhostInto): 3 ms
    setGhostWasmDisabledForTest(false);
    const objWasm = await measureBudget(
      () => {
        for (let r = 0; r < 500; r++) {
          packGhostInto(out, scratch, spec, camPos, 0.2, -0.05, r * 0.016, false, ghost, res);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    setGhostWasmDisabledForTest(true);
    const objTs = await measureBudget(
      () => {
        for (let r = 0; r < 500; r++) {
          packGhostInto(out, scratch, spec, camPos, 0.2, -0.05, r * 0.016, false, ghost, res);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    // Real budget (500x 33-instance flat-SoA packGhostSoAInto): 3 ms
    setGhostWasmDisabledForTest(false);
    const soaWasm = await measureBudget(
      () => {
        for (let r = 0; r < 500; r++) {
          packGhostSoAInto(
            out,
            scratch,
            spec,
            camPos,
            0.2,
            -0.05,
            r * 0.016,
            false,
            ghost,
            soa,
            trail.length,
            res,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    setGhostWasmDisabledForTest(true);
    const soaTs = await measureBudget(
      () => {
        for (let r = 0; r < 500; r++) {
          packGhostSoAInto(
            out,
            scratch,
            spec,
            camPos,
            0.2,
            -0.05,
            r * 0.016,
            false,
            ghost,
            soa,
            trail.length,
            res,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );
    setGhostWasmDisabledForTest(false);

    const objSpeedup = objTs.normalisedMs / Math.max(objWasm.normalisedMs, 1e-6);
    const soaSpeedup = soaTs.normalisedMs / Math.max(soaWasm.normalisedMs, 1e-6);
    console.info(
      `craft-ghost WASM obj(500x33): ${objWasm.ms.toFixed(3)}ms (norm=${objWasm.normalisedMs.toFixed(3)}ms vs TS ${objTs.normalisedMs.toFixed(3)}ms, ${objSpeedup.toFixed(2)}x) | ` +
        `soa(500x33): ${soaWasm.ms.toFixed(3)}ms (norm=${soaWasm.normalisedMs.toFixed(3)}ms vs TS ${soaTs.normalisedMs.toFixed(3)}ms, ${soaSpeedup.toFixed(2)}x)`,
    );

    // AGENTS.md Rule 9: assert constant 10x upper bound against real 3 ms budgets (no relative ratio assertions).
    expect(objWasm.normalisedMs).toBeLessThan(3 * 10);
    expect(soaWasm.normalisedMs).toBeLessThan(3 * 10);
  });
});
