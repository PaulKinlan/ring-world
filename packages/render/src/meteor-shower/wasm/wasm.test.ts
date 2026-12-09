// WAT/WASM parity, binary size, fallback, and Rule-9 measureBudget tests for meteor-shower (`Refs #736`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyViewState, fromAbsS, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  METEOR_MAX_STREAKS,
  METEOR_NODE_FLOATS,
  METEOR_STORAGE_FLOATS,
  METEOR_UNIFORM_FLOATS,
  type MeteorStreakInput,
  packMeteorShowerInto,
} from '../meteors.ts';
import { METEORS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeMeteorsWasmB64,
  getMeteorsWasmRuntime,
  isMeteorsWasmActive,
  type MeteorSoaInput,
  packMeteorShowerSoa,
  packMeteorShowerSoaTs,
  setForceMeteorsTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'meteors-kernel.wasm');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next binary location.
    }
  }
  return null;
}

function expectFloat32BitExact(actual: Float32Array, expected: Float32Array, len: number): void {
  for (let i = 0; i < len; i++) {
    expect(Object.is(actual[i], expected[i])).toBe(true);
  }
}

describe('render/meteor-shower zero-import WAT/WASM kernel (Refs #736)', () => {
  afterEach(() => {
    setForceMeteorsTsFallback(false);
  });

  it('ships a <= 4,096 B zero-import module with static memory, atob-free decode, and WebAssembly fallback', async () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const rt = getMeteorsWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);
    expect(isMeteorsWasmActive()).toBe(true);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    const fallbackRing = ringSpecFromName('fallback-meteor', presets.small).spec;
    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      expect(Buffer.compare(decodeMeteorsWasmB64(METEORS_KERNEL_WASM_B64), bytes)).toBe(0);

      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const coldRt = await import('./runtime.ts');
      const coldMeteors = await import('../meteors.ts');
      expect(coldRt.isMeteorsWasmActive()).toBe(false);
      expect(coldRt.getMeteorsWasmRuntime()).toBeNull();

      const view = emptyViewState();
      const uniforms = new Float32Array(METEOR_UNIFORM_FLOATS);
      const storage = new Float32Array(METEOR_STORAGE_FLOATS);
      const res = coldMeteors.packMeteorShowerInto(
        uniforms,
        storage,
        [
          {
            pos: { ts0: 0, s: 12_000, u: 500, h: 9_000 },
            dirS: 0.9,
            dirU: 0.2,
            dirH: -0.3,
            lengthM: 7_500,
            widthM: 32,
            dropM: 350,
            intensity: 1.1,
            palette: 'emerald',
          },
        ],
        fallbackRing,
        view,
        0.1,
        4.5,
        false,
      );
      expect(res).toEqual({ instances: 1, reason: 'ok' });
      expect(uniforms[0]).toBe(1);
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
      vi.resetModules();
    }
  });

  it('matches pure-TS 0-ULP bit-exact across ring & O-Neill presets, s=0 seams, >512 chunks, SOA, and edge cases', () => {
    const specs: RingSpec[] = [
      ringSpecFromName('small-meteor', presets.small).spec,
      ringSpecFromName('great-meteor', presets.great).spec,
      ringSpecFromName('island-three', cylinderPresets.islandThree).spec,
      ringSpecFromName('island-banded', cylinderPresets.islandThreeBanded).spec,
    ];

    for (const ring of specs) {
      const C = ring.circumferenceM;
      const view = emptyViewState();
      const camStart = fromAbsS(C - 5_000, C, -200, 120);
      view.ts0 = camStart.ts0;
      view.s = camStart.s;
      view.u = camStart.u;
      view.h = camStart.h;

      // >512 mixed candidates (520 out-of-range + edge/malformed + 20 seam-straddling valid streaks)
      const nodes: MeteorStreakInput[] = [];
      for (let i = 0; i < 520; i++) {
        nodes.push({
          pos: fromAbsS((C * 0.5 + i * 50) % C, C, 0, 10_000),
          dirS: 1,
          dirU: 0,
          dirH: -0.3,
          lengthM: 6_000,
          widthM: 30,
          dropM: 300,
          intensity: 1,
          palette: 'bolide',
        });
      }
      nodes.push(
        null as unknown as MeteorStreakInput,
        {
          pos: { ts0: 0, s: Number.NaN, u: 0, h: 9_000 },
          dirS: 1,
          dirU: 0,
          dirH: -0.3,
          lengthM: 5_000,
          widthM: 30,
          dropM: 300,
          intensity: 1,
          palette: 'bolide',
        },
        {
          pos: fromAbsS(10_000, C, 0, 9_000),
          dirS: 1e-6,
          dirU: 0,
          dirH: 0,
          lengthM: 5_000,
          widthM: 30,
          dropM: 300,
          intensity: 1,
          palette: 'emerald',
        },
        {
          pos: fromAbsS(10_000, C, 0, 9_000),
          dirS: 1,
          dirU: 0,
          dirH: -0.2,
          lengthM: 0.5,
          widthM: 30,
          dropM: 300,
          intensity: 1,
          palette: 'amber',
        },
        {
          pos: fromAbsS(10_000, C, 0, 9_000),
          dirS: 1,
          dirU: 0,
          dirH: -0.2,
          lengthM: 6_000,
          widthM: 30,
          dropM: 300,
          intensity: 0.01,
          palette: 'bolide',
        },
      );
      const palettes = ['bolide', 'emerald', 'amber'] as const;
      for (let i = 0; i < 20; i++) {
        const sAbs = (i % 2 === 0 ? i * 3_500 : C - 12_000 - i * 1_200 + C) % C;
        nodes.push({
          pos: fromAbsS(sAbs, C, (i - 10) * 800, 7_000 + i * 250),
          dirS: i === 2 ? Number.NaN : 0.7 + (i % 3) * 0.1,
          dirU: i === 3 ? -0 : (i - 10) * 0.05,
          dirH: -0.35,
          lengthM: i === 4 ? 99_000 : 4_500 + i * 400,
          widthM: i === 5 ? Number.NaN : i === 6 ? 0.5 : 22 + i * 3,
          dropM: i === 7 ? Number.POSITIVE_INFINITY : i === 8 ? -0 : 250 + i * 25,
          intensity: i === 9 ? 5.0 : 0.8 + (i % 4) * 0.25,
          palette: palettes[i % 3] ?? 'bolide',
          phaseSeed: i === 10 ? -0 : i === 11 ? Number.NaN : (i - 10) * 12,
        });
      }

      for (const [daylight, timeS, reduced] of [
        [0, 12.5, false],
        [0.45, Number.NaN, true],
        [0.9, 5.0, false],
        [Number.NaN, -0, false],
      ] as const) {
        const wU = new Float32Array(METEOR_UNIFORM_FLOATS);
        const wS = new Float32Array(METEOR_STORAGE_FLOATS);
        const tU = new Float32Array(METEOR_UNIFORM_FLOATS);
        const tS = new Float32Array(METEOR_STORAGE_FLOATS);

        setForceMeteorsTsFallback(false);
        const wRes = packMeteorShowerInto(wU, wS, nodes, ring, view, daylight, timeS, reduced);
        setForceMeteorsTsFallback(true);
        const tRes = packMeteorShowerInto(tU, tS, nodes, ring, view, daylight, timeS, reduced);
        setForceMeteorsTsFallback(false);

        expect(wRes).toEqual(tRes);
        expectFloat32BitExact(wU, tU, METEOR_UNIFORM_FLOATS);
        expectFloat32BitExact(wS, tS, wRes.instances * METEOR_NODE_FLOATS);
      }
    }

    // Direct SOA batch 0-ULP parity on 512 candidates
    const great = specs[1];
    expect(great).toBeDefined();
    if (!great) return;
    const C = great.circumferenceM;
    const n = 512;
    const soa: MeteorSoaInput = {
      count: n,
      ts0: new Float64Array(n),
      s: new Float64Array(n),
      u: new Float64Array(n),
      h: new Float64Array(n),
      dirS: new Float64Array(n),
      dirU: new Float64Array(n),
      dirH: new Float64Array(n),
      lengthM: new Float64Array(n),
      widthM: new Float64Array(n),
      dropM: new Float64Array(n),
      intensity: new Float64Array(n),
      phaseSeed: new Float64Array(n),
      paletteId: new Uint8Array(n),
    };
    for (let i = 0; i < n; i++) {
      const p = fromAbsS(i < 490 ? C * 0.5 + i * 30 : (i - 490) * 5_000, C, (i % 15) * 400, 9_500);
      soa.ts0[i] = p.ts0;
      soa.s[i] = p.s;
      soa.u[i] = p.u;
      soa.h[i] = p.h;
      soa.dirS[i] = 0.85;
      soa.dirU[i] = 0.15;
      soa.dirH[i] = -0.4;
      soa.lengthM[i] = 8_000;
      soa.widthM[i] = 35;
      soa.dropM[i] = 320;
      soa.intensity[i] = 1.1;
      soa.phaseSeed[i] = (i % 7) - 3;
      soa.paletteId[i] = i % 3;
    }
    const wU = new Float32Array(METEOR_UNIFORM_FLOATS);
    const wS = new Float32Array(METEOR_STORAGE_FLOATS);
    const tU = new Float32Array(METEOR_UNIFORM_FLOATS);
    const tS = new Float32Array(METEOR_STORAGE_FLOATS);
    const wCount = packMeteorShowerSoa(wU, wS, soa, 0, 100, 0, C, 0.85, 19.2, false);
    const tCount = packMeteorShowerSoaTs(tU, tS, soa, 0, 100, 0, C, 0.85, 19.2, false);
    expect(wCount).toBe(METEOR_MAX_STREAKS);
    expect(wCount).toBe(tCount);
    expectFloat32BitExact(wU, tU, METEOR_UNIFORM_FLOATS);
    expectFloat32BitExact(wS, tS, METEOR_STORAGE_FLOATS);
  });

  it('meets Rule-9 <= 10x CPU budgets via measureBudget without relative ratio assertions', async () => {
    const ring = ringSpecFromName('great-meteor-bench', presets.great).spec;
    const C = ring.circumferenceM;
    const view = emptyViewState();
    const cam = fromAbsS(C - 3_000, C, 0, 100);
    view.ts0 = cam.ts0;
    view.s = cam.s;
    view.u = cam.u;
    view.h = cam.h;

    const nodes16: MeteorStreakInput[] = Array.from({ length: 16 }, (_, i) => ({
      pos: fromAbsS((i * 4_200) % C, C, (i - 8) * 600, 8_500 + i * 200),
      dirS: 0.85,
      dirU: 0.25,
      dirH: -0.4,
      lengthM: 8_000,
      widthM: 32,
      dropM: 320,
      intensity: 1.1,
      palette: i % 3 === 1 ? 'emerald' : i % 3 === 2 ? 'amber' : 'bolide',
      phaseSeed: i * 0.3,
    }));

    const n = 512;
    const soa: MeteorSoaInput = {
      count: n,
      ts0: new Float64Array(n),
      s: new Float64Array(n),
      u: new Float64Array(n),
      h: new Float64Array(n),
      dirS: new Float64Array(n),
      dirU: new Float64Array(n),
      dirH: new Float64Array(n),
      lengthM: new Float64Array(n),
      widthM: new Float64Array(n),
      dropM: new Float64Array(n),
      intensity: new Float64Array(n),
      phaseSeed: new Float64Array(n),
      paletteId: new Uint8Array(n),
    };
    for (let i = 0; i < n; i++) {
      const p = fromAbsS(i < 496 ? C * 0.5 + i * 30 : (i - 496) * 4_000, C, 0, 9_000);
      soa.ts0[i] = p.ts0;
      soa.s[i] = p.s;
      soa.u[i] = p.u;
      soa.h[i] = p.h;
      soa.dirS[i] = 0.85;
      soa.dirU[i] = 0.25;
      soa.dirH[i] = -0.4;
      soa.lengthM[i] = 8_000;
      soa.widthM[i] = 32;
      soa.dropM[i] = 320;
      soa.intensity[i] = 1.1;
      soa.phaseSeed[i] = i * 0.1;
      soa.paletteId[i] = i % 3;
    }

    const uniforms = new Float32Array(METEOR_UNIFORM_FLOATS);
    const storage = new Float32Array(METEOR_STORAGE_FLOATS);

    setForceMeteorsTsFallback(false);
    const mPackWasm = await measureBudget(
      () => {
        for (let r = 0; r < 400; r++) {
          packMeteorShowerInto(uniforms, storage, nodes16, ring, view, 0.1, r * 0.016, false);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceMeteorsTsFallback(true);
    const mPackTs = await measureBudget(
      () => {
        for (let r = 0; r < 400; r++) {
          packMeteorShowerInto(uniforms, storage, nodes16, ring, view, 0.1, r * 0.016, false);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    setForceMeteorsTsFallback(false);
    const mSoaWasm = await measureBudget(
      () => {
        for (let r = 0; r < 200; r++) {
          packMeteorShowerSoa(
            uniforms,
            storage,
            soa,
            view.ts0,
            view.s,
            view.u,
            C,
            0.88,
            r * 0.016,
            false,
          );
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceMeteorsTsFallback(true);
    const mSoaTs = await measureBudget(
      () => {
        for (let r = 0; r < 200; r++) {
          packMeteorShowerSoa(
            uniforms,
            storage,
            soa,
            view.ts0,
            view.s,
            view.u,
            C,
            0.88,
            r * 0.016,
            false,
          );
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceMeteorsTsFallback(false);

    // Real budgets: 400x pack16 < 1.5 ms, 200x SOA cull512 < 2 ms; Rule-9 10x CI headroom.
    expect(mPackWasm.normalisedMs).toBeLessThan(15);
    expect(mSoaWasm.normalisedMs).toBeLessThan(20);

    const packSpeedup = mPackTs.normalisedMs / Math.max(mPackWasm.normalisedMs, 1e-6);
    const soaSpeedup = mSoaTs.normalisedMs / Math.max(mSoaWasm.normalisedMs, 1e-6);
    console.info(
      `[render-meteor-shower-wasm] pack400x16: WASM=${mPackWasm.normalisedMs.toFixed(3)} ms vs TS=${mPackTs.normalisedMs.toFixed(3)} ms (${packSpeedup.toFixed(2)}x); soa200x512: WASM=${mSoaWasm.normalisedMs.toFixed(3)} ms vs TS=${mSoaTs.normalisedMs.toFixed(3)} ms (${soaSpeedup.toFixed(2)}x, runner=${mPackWasm.runnerFactor.toFixed(2)})`,
    );
  });
});
