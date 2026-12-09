// WAT/WASM parity, binary size, TS fallback, and measureBudget tests for sim/atlas.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Feature, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withinArrivalHeight, withinArrivalHeightBatch, withinArrivalHeightTs } from '../atlas.ts';
import {
  projectAtlasFeaturesBatch,
  SURVEY_SNAP_RAD,
  snapFeatureOnRay,
  snapFeatureOnRayTs,
  snapFeatureSoABatch,
  surveySnapQueryRadiusM,
  surveySnapQueryRadiusMTs,
} from '../snap.ts';
import { ATLAS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeAtlasKernelBase64,
  getAtlasWasmRuntime,
  isAtlasWasmActive,
  setForceAtlasTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'atlas-kernel.wasm');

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

describe('sim/atlas WAT/WASM projection & ray-snap kernel', () => {
  afterEach(() => {
    setForceAtlasTsFallback(false);
  });

  it('ships a <= 4,096 B zero-import module matching atlas-kernel.wasm, bytes.ts, and build.ts --check', async () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isAtlasWasmActive()).toBe(true);
    const rt = getAtlasWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);
    expect(rt?.exports.mem.buffer.byteLength).toBe(65536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    const { spec: smallSpec } = ringSpecFromName('atlas-fallback-small', presets.small);
    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      const decoded = decodeAtlasKernelBase64(ATLAS_KERNEL_WASM_B64);
      expect(Buffer.compare(bytes, decoded)).toBe(0);
      expect(getAtlasWasmRuntime()).not.toBeNull();

      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const coldRuntime = await import('./runtime.ts');
      const coldAtlas = await import('../atlas.ts');
      const coldSnap = await import('../snap.ts');
      expect(coldRuntime.isAtlasWasmActive()).toBe(false);
      expect(coldRuntime.getAtlasWasmRuntime()).toBeNull();

      const cand: Feature = {
        id: 1,
        kind: 'peak',
        nameSeed: 1,
        pos: { ts0: 2, s: 0, u: 0, h: 10 },
        sizeM: 20,
        score: 1,
      };
      expect(coldAtlas.withinArrivalHeight(15, cand)).toBe(true);
      expect(
        coldSnap.snapFeatureOnRay(smallSpec, { ts0: 0, s: 0, u: 0, h: 10 }, [1, 0, 0], [cand])?.id,
      ).toBe(1);
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
      vi.resetModules();
    }

    setForceAtlasTsFallback(true);
    expect(isAtlasWasmActive()).toBe(false);
    setForceAtlasTsFallback(false);
    expect(isAtlasWasmActive()).toBe(true);
  });

  it('matches surveySnapQueryRadiusM, withinArrivalHeight, and projectAtlasFeaturesBatch vs pure TS', () => {
    for (const d of [-10, -0, 0, 100, 3000, 50000, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(Object.is(surveySnapQueryRadiusM(d), surveySnapQueryRadiusMTs(d))).toBe(true);
    }

    const sizes = [-1, 0, 5, 8, 15, 25, 100, Number.NaN, Number.POSITIVE_INFINITY];
    const footHs = [-50, -0, 0, 10, 18, 25, Number.NaN];
    for (const fh of footHs) {
      for (const sz of sizes) {
        const feat = { pos: { ts0: 0, s: 0, u: 0, h: 10 }, sizeM: sz };
        expect(withinArrivalHeight(fh, feat)).toBe(withinArrivalHeightTs(fh, feat));
      }
    }

    const n = 640;
    const featHs = new Float64Array(n);
    const sizeMs = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      featHs[i] = (i % 30) - 5;
      sizeMs[i] = i % 7 === 0 ? Number.NaN : (i % 40) - 2;
    }
    const maskW = new Uint8Array(n);
    const maskT = new Uint8Array(n);
    const cW = withinArrivalHeightBatch(10, featHs, sizeMs, n, maskW);
    setForceAtlasTsFallback(true);
    const cT = withinArrivalHeightBatch(10, featHs, sizeMs, n, maskT);
    setForceAtlasTsFallback(false);
    expect(cW).toBe(cT);
    expect(Buffer.compare(maskW, maskT)).toBe(0);

    // Projection batch parity across > 512 items and s = 0 wrap seam.
    const { spec } = ringSpecFromName('atlas-proj-great', presets.great);
    const C = spec.circumferenceM;
    const lastTs0 = C / TILE_BASE_M - 1;
    const origin: RingPos = { ts0: lastTs0, s: 48, u: 12, h: 50 };
    const ts0s = new Float64Array(n);
    const ss = new Float64Array(n);
    const us = new Float64Array(n);
    const hs = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      ts0s[i] = (lastTs0 + (i % 7) - 3) % (C / TILE_BASE_M);
      ss[i] = (i % 64) + 0.25;
      us[i] = (i - 320) * 5;
      hs[i] = (i % 200) - 20;
    }
    const projW = {
      ds: new Float64Array(n),
      du: new Float64Array(n),
      dh: new Float64Array(n),
      dist: new Float64Array(n),
    };
    const projT = {
      ds: new Float64Array(n),
      du: new Float64Array(n),
      dh: new Float64Array(n),
      dist: new Float64Array(n),
    };
    expect(projectAtlasFeaturesBatch(spec, origin, ts0s, ss, us, hs, n, projW)).toBe(n);
    setForceAtlasTsFallback(true);
    expect(projectAtlasFeaturesBatch(spec, origin, ts0s, ss, us, hs, n, projT)).toBe(n);
    setForceAtlasTsFallback(false);
    for (let i = 0; i < n; i++) {
      expect(Object.is(projW.ds[i], projT.ds[i])).toBe(true);
      expect(Object.is(projW.du[i], projT.du[i])).toBe(true);
      expect(Object.is(projW.dh[i], projT.dh[i])).toBe(true);
      expect(Math.abs((projW.dist[i] ?? 0) - (projT.dist[i] ?? 0))).toBeLessThan(1e-12);
    }
  });

  it('matches snapFeatureOnRayTs & snapFeatureSoABatch across all ring/cylinder presets, tie-breaks, occlusion, and >512 chunks', () => {
    const allPresets = [...Object.entries(presets), ...Object.entries(cylinderPresets)];
    for (const [classId, overrides] of allPresets) {
      const { spec } = ringSpecFromName(`atlas-snap-${classId}`, overrides);
      const C = spec.circumferenceM;
      const tiles = C / TILE_BASE_M;
      const origin: RingPos = { ts0: tiles - 1, s: 32, u: 0, h: 10 };

      const candidates: Feature[] = [
        // Wraps across s = 0 ahead of origin (+s), high score
        {
          id: 101,
          kind: 'peak',
          nameSeed: 1,
          pos: { ts0: 2, s: 10, u: 2, h: 12 },
          sizeM: 30,
          score: 0.9,
        },
        // Equal score tie-break: closer cone angle vs id
        {
          id: 99,
          kind: 'peak',
          nameSeed: 2,
          pos: { ts0: 2, s: 10, u: 0, h: 10 },
          sizeM: 20,
          score: 0.9,
        },
        // Lower id tie-break at identical position
        {
          id: 42,
          kind: 'peak',
          nameSeed: 3,
          pos: { ts0: 2, s: 10, u: 0, h: 10 },
          sizeM: 20,
          score: 0.9,
        },
        // Occluded beyond hitDistM
        {
          id: 500,
          kind: 'canyon',
          nameSeed: 4,
          pos: { ts0: 15, s: 0, u: 0, h: 10 },
          sizeM: 10,
          score: 10,
        },
        // Corrupt candidate
        {
          id: 999,
          kind: 'peak',
          nameSeed: 5,
          pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
          sizeM: 10,
          score: 100,
        },
      ];

      for (const hitLimit of [undefined, 400, 10]) {
        for (const snapRad of [0, SURVEY_SNAP_RAD, Math.PI, -0.1]) {
          for (const dir of [
            [1, 0, 0] as const,
            [1e200, 0, 0] as const,
            [1e-200, 0, 0] as const,
            [0, 0, 0] as const,
            [Number.NaN, 1, 0] as const,
          ]) {
            const w = snapFeatureOnRay(spec, origin, dir, candidates, hitLimit, snapRad);
            const t = snapFeatureOnRayTs(spec, origin, dir, candidates, hitLimit, snapRad);
            expect(w?.id ?? null, `${classId} hit=${hitLimit} snap=${snapRad}`).toBe(t?.id ?? null);
          }
        }
      }
    }

    // Multi-chunk 640-candidate SoA batch parity.
    const { spec: gSpec } = ringSpecFromName('atlas-soa-great', presets.great);
    const count = 640;
    const origin: RingPos = { ts0: 50, s: 10, u: 0, h: 20 };
    const ts0 = new Float64Array(count);
    const s = new Float64Array(count);
    const u = new Float64Array(count);
    const h = new Float64Array(count);
    const score = new Float64Array(count);
    const sizeM = new Float64Array(count);
    const id = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      ts0[i] = 52 + (i % 40);
      s[i] = (i * 11.5) % 64;
      u[i] = ((i % 17) - 8) * 1.8;
      h[i] = 20 + ((i % 13) - 6) * 1.2;
      score[i] = (i % 19) * 0.1;
      sizeM[i] = 20;
      id[i] = count - i;
    }
    const soa = { ts0, s, u, h, score, sizeM, id };
    const outW = {
      ds: new Float64Array(count),
      du: new Float64Array(count),
      dh: new Float64Array(count),
      dist: new Float64Array(count),
      cosAngle: new Float64Array(count),
      acceptMask: new Uint8Array(count),
    };
    const outT = {
      ds: new Float64Array(count),
      du: new Float64Array(count),
      dh: new Float64Array(count),
      dist: new Float64Array(count),
      cosAngle: new Float64Array(count),
      acceptMask: new Uint8Array(count),
    };
    const winW = snapFeatureSoABatch(
      gSpec,
      origin,
      [1, 0, 0],
      soa,
      count,
      2000,
      SURVEY_SNAP_RAD,
      outW,
    );
    setForceAtlasTsFallback(true);
    const winT = snapFeatureSoABatch(
      gSpec,
      origin,
      [1, 0, 0],
      soa,
      count,
      2000,
      SURVEY_SNAP_RAD,
      outT,
    );
    setForceAtlasTsFallback(false);
    expect(winW).toBe(winT);
    expect(winW).toBeGreaterThanOrEqual(0);
    expect(Buffer.compare(outW.acceptMask, outT.acceptMask)).toBe(0);
  });

  it('meets batch atlas projection and ray-snap budgets cleanly via measureBudget', async () => {
    const { spec } = ringSpecFromName('atlas-bench', presets.great);
    const origin: RingPos = { ts0: 100, s: 16, u: 0, h: 10 };
    const n = 512;
    const ts0 = new Float64Array(n);
    const s = new Float64Array(n);
    const u = new Float64Array(n);
    const h = new Float64Array(n);
    const score = new Float64Array(n);
    const sizeM = new Float64Array(n);
    const id = new Float64Array(n);
    const features: Feature[] = [];
    for (let i = 0; i < n; i++) {
      ts0[i] = 102 + (i % 50);
      s[i] = (i * 7.25) % 64;
      u[i] = ((i % 21) - 10) * 3;
      h[i] = 10 + ((i % 11) - 5) * 2;
      score[i] = (i % 23) * 0.2;
      sizeM[i] = 18;
      id[i] = i + 1;
      features.push({
        id: i + 1,
        kind: 'peak',
        nameSeed: i,
        pos: { ts0: ts0[i] ?? 0, s: s[i] ?? 0, u: u[i] ?? 0, h: h[i] ?? 0 },
        sizeM: 18,
        score: score[i] ?? 0,
      });
    }
    const soa = { ts0, s, u, h, score, sizeM, id };
    const projOut = {
      ds: new Float64Array(n),
      du: new Float64Array(n),
      dh: new Float64Array(n),
      dist: new Float64Array(n),
    };
    const arrMask = new Uint8Array(n);
    const repeats = 200;

    // Warm up runtime before timing.
    snapFeatureSoABatch(spec, origin, [1, 0, 0], soa, n, 3000, SURVEY_SNAP_RAD);
    snapFeatureOnRay(spec, origin, [1, 0, 0], features, 3000, SURVEY_SNAP_RAD);
    projectAtlasFeaturesBatch(spec, origin, ts0, s, u, h, n, projOut);
    withinArrivalHeightBatch(10, h, sizeM, n, arrMask);

    // Real budgets (per 200 x 512 items): SoA snap <= 20 ms, Feature[] snap <= 30 ms,
    // project <= 20 ms, arrival <= 5 ms; Rule-9 10x CI ceilings enforced below.
    const mWasmSoA = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) {
          snapFeatureSoABatch(spec, origin, [1, 0, 0], soa, n, 3000, SURVEY_SNAP_RAD);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mWasmObj = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) {
          snapFeatureOnRay(spec, origin, [1, 0, 0], features, 3000, SURVEY_SNAP_RAD);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mWasmProj = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) {
          projectAtlasFeaturesBatch(spec, origin, ts0, s, u, h, n, projOut);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mWasmArr = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) {
          withinArrivalHeightBatch(10, h, sizeM, n, arrMask);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setForceAtlasTsFallback(true);
    const mTsSoA = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) {
          snapFeatureSoABatch(spec, origin, [1, 0, 0], soa, n, 3000, SURVEY_SNAP_RAD);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mTsObj = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) {
          snapFeatureOnRay(spec, origin, [1, 0, 0], features, 3000, SURVEY_SNAP_RAD);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mTsProj = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) {
          projectAtlasFeaturesBatch(spec, origin, ts0, s, u, h, n, projOut);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mTsArr = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) {
          withinArrivalHeightBatch(10, h, sizeM, n, arrMask);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    setForceAtlasTsFallback(false);

    const fmt = (
      label: string,
      w: { ms: number; normalisedMs: number },
      t: { ms: number; normalisedMs: number },
    ) => {
      const wMs = w.normalisedMs / repeats;
      const tMs = t.normalisedMs / repeats;
      return `${label}: wasm=${wMs.toFixed(4)} ms (raw=${(w.ms / repeats).toFixed(4)} ms) vs ts=${tMs.toFixed(4)} ms (${(tMs / Math.max(1e-6, wMs)).toFixed(2)}x)`;
    };
    console.info(
      [
        fmt('snapFeatureSoABatch(512)', mWasmSoA, mTsSoA),
        fmt('snapFeatureOnRay(512)', mWasmObj, mTsObj),
        fmt('projectAtlasFeaturesBatch(512)', mWasmProj, mTsProj),
        fmt('withinArrivalHeightBatch(512)', mWasmArr, mTsArr),
      ].join(' | '),
    );

    expect(mWasmSoA.normalisedMs).toBeLessThan(200);
    expect(mWasmObj.normalisedMs).toBeLessThan(300);
    expect(mWasmProj.normalisedMs).toBeLessThan(200);
    expect(mWasmArr.normalisedMs).toBeLessThan(50);
  });
});
