// WAT/WASM parity, binary size, TS fallback, and measureBudget tests for sim/building.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M, deltaPosS, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILDING_PART_SPECS } from '../catalog.ts';
import { createBuildingInstanceBuffer, evaluateEnclosedShelterInto } from '../log.ts';
import type { BuildingPartKind, BuildingPartRecord, BuildingShelterEvaluation } from '../types.ts';
import { BUILDING_KERNEL_WASM_B64 } from './bytes.ts';
import {
  getBuildingWasmRuntime,
  isBuildingWasmActive,
  setForceBuildingTsFallback,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'building-kernel.wasm');

const SMALL_C = 16 * CIRC_QUANTUM_M;
const GREAT_C = 3_662_109 * CIRC_QUANTUM_M;

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Check next binary location.
    }
  }
  return null;
}

function decodeB64Fallback(b64: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/=+$/, '');
  const out = new Uint8Array((clean.length * 3) >> 2);
  let idx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const v = chars.indexOf(clean[i] ?? '');
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[idx++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, idx);
}

function makePart(
  id: number,
  kind: BuildingPartKind,
  ts0: number,
  s: number,
  u: number,
  h: number,
): BuildingPartRecord {
  return {
    id,
    kind,
    kindId: BUILDING_PART_SPECS[kind].kindId,
    pos: { ts0, s, u, h },
    yawRad: 0,
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    enclosed: false,
    patina: 0,
    seed: id,
    createdTick: 0,
  };
}

function emptyEval(): BuildingShelterEvaluation {
  return {
    sheltered: false,
    shelterCenter: null,
    radiusM: 8,
    wallCount: 0,
    roofCount: 0,
  };
}

describe('sim/building WAT/WASM shelter & seam kernel', () => {
  afterEach(() => {
    vi.resetModules();
    setForceBuildingTsFallback(false);
  });

  it('ships a <= 4,096 B zero-import module matching building-kernel.wasm, bytes.ts, and build.ts --check', async () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const decoded = decodeB64Fallback(BUILDING_KERNEL_WASM_B64);
    expect(Buffer.compare(bytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isBuildingWasmActive()).toBe(true);
    const rt = getBuildingWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    setForceBuildingTsFallback(true);
    expect(isBuildingWasmActive()).toBe(false);
    expect(getBuildingWasmRuntime()).toBeNull();
    setForceBuildingTsFallback(false);

    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      expect(decodeB64Fallback(BUILDING_KERNEL_WASM_B64)).toEqual(bytes);
      expect(getBuildingWasmRuntime()).not.toBeNull();

      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const coldMod = await import('./index.ts');
      expect(coldMod.isBuildingWasmActive()).toBe(false);
      expect(coldMod.getBuildingWasmRuntime()).toBeNull();
      expect(coldMod.evaluateEnclosedShelterWasm([], SMALL_C, null, emptyEval())).toBe(false);
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
    }
  });

  it('matches @arcward/core deltaPosS bit-for-bit across seam wraps, half-circumference ties, and Great rings', () => {
    const rt = getBuildingWasmRuntime();
    expect(rt).not.toBeNull();
    if (!rt) return;

    const bishopC = ringSpecFromName('bishop', presets.bishop).spec.circumferenceM;
    for (const C of [SMALL_C, GREAT_C, bishopC]) {
      const tiles = C / TILE_BASE_M;
      const points: ReadonlyArray<[number, number]> = [
        [0, 0],
        [0, 31.5],
        [tiles - 1, 63.25],
        [tiles * 0.5, 0],
        [tiles - 0.5, 16],
        [1.25, 12],
      ];
      for (const [aTs, aS] of points) {
        for (const [bTs, bS] of points) {
          const w = rt.exports.deltaPosS(aTs, aS, bTs, bS, C);
          const ref = deltaPosS(
            { ts0: aTs, s: aS, u: 0, h: 0 },
            { ts0: bTs, s: bS, u: 0, h: 0 },
            C,
          );
          expect(Object.is(w, ref)).toBe(true);
        }
      }
    }
  });

  it('matches pure-TS evaluateEnclosedShelterInto bit-for-bit across seam wraps, beacons, corrupt #2216 parts, and > 1024 fallback', () => {
    const lastTile = SMALL_C / TILE_BASE_M - 1;
    const fixtures: ReadonlyArray<{ name: string; C: number; parts: BuildingPartRecord[] }> = [
      {
        name: 'open beacon elsewhere + enclosed seam shelter',
        C: SMALL_C,
        parts: [
          makePart(1, 'shelter-beacon', 4, 10, 0, 0),
          makePart(2, 'stone-wall', 4, 12, 0, 0),
          makePart(3, 'stone-wall', lastTile, 62, 0, 0),
          makePart(4, 'stone-wall', 0, 2, 0, 0),
          makePart(5, 'timber-beam', 0, 0, 2.5, 0),
          makePart(6, 'roof-slate', lastTile, 63, 0, 3),
          makePart(7, 'shelter-beacon', 0, 0.5, 0, 0),
        ],
      },
      {
        name: 'great-ring roof-slate fallback shelter with corrupt #2216 parts',
        C: GREAT_C,
        parts: [
          makePart(10, 'stone-wall', 5000, 12, 0, 0),
          makePart(11, 'alloy-strut', 5000, 8, 0, 0),
          makePart(12, 'timber-beam', 5000, 10, 2, 0),
          makePart(13, 'roof-slate', 5000, 10, 0, 2.5),
          {
            ...makePart(14, 'stone-wall', 5000, 10.5, 0, 1),
            kind: 'constructor' as never,
            kindId: 99,
          },
          makePart(15, 'stone-wall', 1e16, 0, 0, 0),
          makePart(16, 'stone-wall', 5000, Number.NaN, 0, 0),
        ],
      },
      {
        name: 'unsheltered bestWalls/bestRoofs tie-break',
        C: SMALL_C,
        parts: [
          makePart(20, 'roof-slate', 2, 0, 0, 2),
          makePart(21, 'stone-wall', 2, 2, 0, 0),
          makePart(22, 'roof-slate', 8, 0, 0, 2),
          makePart(23, 'stone-wall', 8, 2, 0, 0),
          makePart(24, 'stone-wall', 8, -2, 0, 0),
        ],
      },
    ];

    for (const fx of fixtures) {
      const wParts = fx.parts.map((p) => ({ ...p, pos: { ...p.pos } }));
      const tParts = fx.parts.map((p) => ({ ...p, pos: { ...p.pos } }));
      const wBuf = createBuildingInstanceBuffer(wParts.length + 4);
      const tBuf = createBuildingInstanceBuffer(tParts.length + 4);
      const wOut = emptyEval();
      const tOut = emptyEval();

      setForceBuildingTsFallback(false);
      evaluateEnclosedShelterInto(wParts, fx.C, wBuf, wOut);
      setForceBuildingTsFallback(true);
      evaluateEnclosedShelterInto(tParts, fx.C, tBuf, tOut);
      setForceBuildingTsFallback(false);

      expect(wOut, fx.name).toEqual(tOut);
      expect(
        wParts.map((p) => p.enclosed),
        `${fx.name} enclosed`,
      ).toEqual(tParts.map((p) => p.enclosed));
      expect(Buffer.compare(wBuf.enclosed, tBuf.enclosed)).toBe(0);
    }

    // Over 1024 parts cleanly falls back to TS without truncation.
    const bigC = ringSpecFromName('building-big', presets.great).spec.circumferenceM;
    const bigParts: BuildingPartRecord[] = [];
    for (let i = 0; i < 1100; i++) {
      bigParts.push(makePart(i + 1, 'stone-wall', i * 2, 0, 0, 0));
    }
    bigParts[1050] = makePart(1051, 'stone-wall', 20_000, 12, 0, 0);
    bigParts[1051] = makePart(1052, 'stone-wall', 20_000, 8, 0, 0);
    bigParts[1052] = makePart(1053, 'timber-beam', 20_000, 10, 2, 0);
    bigParts[1053] = makePart(1054, 'roof-slate', 20_000, 10, 0, 2.5);
    const bigOut = emptyEval();
    evaluateEnclosedShelterInto(bigParts, bigC, null, bigOut);
    expect(bigOut.sheltered).toBe(true);
  });

  it('meets Rule-9 10x constant CPU budgets and measures WASM vs TS speedup on evaluateEnclosedShelterInto', async () => {
    const N = 512;
    const parts: BuildingPartRecord[] = [];
    for (let i = 0; i < N; i++) {
      // Cluster anchor candidates (roof-slate / shelter-beacon every 16 parts) spread across ring tiles.
      const kind: BuildingPartKind =
        i % 32 === 0 ? 'shelter-beacon' : i % 8 === 0 ? 'roof-slate' : 'stone-wall';
      parts.push(makePart(i + 1, kind, i * 2, (i % 7) * 4, (i % 5) * 3, (i % 3) * 1.5));
    }
    const buf = createBuildingInstanceBuffer(N);
    const out = emptyEval();

    setForceBuildingTsFallback(false);
    const wasmBudget = await measureBudget(
      () => {
        evaluateEnclosedShelterInto(parts, GREAT_C, buf, out);
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    setForceBuildingTsFallback(true);
    const tsBudget = await measureBudget(
      () => {
        evaluateEnclosedShelterInto(parts, GREAT_C, buf, out);
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    setForceBuildingTsFallback(false);

    // eslint-disable-next-line no-console
    console.log(
      `[sim-building-wasm] evaluateShelter(512 parts): wasm=${wasmBudget.normalisedMs.toFixed(4)}ms ts=${tsBudget.normalisedMs.toFixed(4)}ms (${(tsBudget.ms / Math.max(1e-6, wasmBudget.ms)).toFixed(2)}x raw)`,
    );

    // Real budget: <= 0.25 ms for 512-part O(A*N) shelter evaluation (Rule-9 10x ceiling = 2.5 ms).
    expect(wasmBudget.normalisedMs).toBeLessThan(2.5);
  });
});
