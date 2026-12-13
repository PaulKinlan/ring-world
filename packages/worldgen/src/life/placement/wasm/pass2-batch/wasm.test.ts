// Unit, parity, binary-budget, multi-chunk, and Rule-9 budget tests for the 5 zero-import
// <= 4,096 B Pass-2 batch WAT/WASM placement kernels (`Refs #1203`).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLANT_INSTANCE_FLOATS, PLANT_TILE_LEVEL, tilesAround } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../../../../context/ring-context.ts';
import { getPlantContext, PLANT_TILE_CAP } from '../../density.ts';
import { PLANT_GOLDEN_CASES } from '../../golden-cases.ts';
import { placePlants } from '../../place.ts';
import {
  PASS2_FILTER_EMIT_WASM_B64,
  PASS2_GULLY_WASM_B64,
  PASS2_NOISE_DUAL_WASM_B64,
  PASS2_NOISE_SINGLE_WASM_B64,
  PASS2_PREP_PROV_WASM_B64,
} from './bytes.ts';
import {
  disposePass2BatchWasmInstances,
  getPass2BatchKernel,
  PASS2_BATCH_CHUNK_CAP,
  setPass2BatchWasmDisabledForTest,
} from './runtime.ts';

const MAX_SYNC_WASM_BYTES = 4096;
const THIS_DIR = dirname(fileURLToPath(import.meta.url));

const MODULES = [
  { name: 'pass2-prep-prov', b64: PASS2_PREP_PROV_WASM_B64 },
  { name: 'pass2-noise-single', b64: PASS2_NOISE_SINGLE_WASM_B64 },
  { name: 'pass2-noise-dual', b64: PASS2_NOISE_DUAL_WASM_B64 },
  { name: 'pass2-gully', b64: PASS2_GULLY_WASM_B64 },
  { name: 'pass2-filter-emit', b64: PASS2_FILTER_EMIT_WASM_B64 },
] as const;

function expectBitExactTile(
  ctx: ReturnType<typeof ringContext>,
  key: { readonly level: number; readonly ts: number; readonly tu: number },
  label: string,
): number {
  setPass2BatchWasmDisabledForTest(true);
  const ref = placePlants(ctx, key);
  setPass2BatchWasmDisabledForTest(false);
  const got = placePlants(ctx, key);

  expect(got.count, `${label} count`).toBe(ref.count);
  expect(got.instances.length, `${label} length`).toBe(ref.instances.length);
  const refU32 = new Uint32Array(
    ref.instances.buffer,
    ref.instances.byteOffset,
    ref.instances.length,
  );
  const gotU32 = new Uint32Array(
    got.instances.buffer,
    got.instances.byteOffset,
    got.instances.length,
  );
  for (let i = 0; i < refU32.length; i++) {
    if (refU32[i] !== gotU32[i]) {
      expect(gotU32[i], `${label} float[${i}] bit mismatch`).toBe(refU32[i]);
    }
  }
  return ref.count;
}

describe('worldgen-plants Pass-2 batch WAT/WASM kernels (#1203)', () => {
  afterEach(() => {
    setPass2BatchWasmDisabledForTest(false);
  });

  it('keeps all 5 binaries <= 4,096 B, 0 imports, static memory, and byte-identical to bytes.ts', () => {
    for (const mod of MODULES) {
      const watSrc = readFileSync(resolve(THIS_DIR, `${mod.name}.wat`), 'utf8');
      expect(watSrc.length, `${mod.name}.wat non-empty`).toBeGreaterThan(200);
      const watCodeOnly = watSrc.replace(/;;.*$/gm, '');
      expect(watCodeOnly, `${mod.name}.wat must not use memory.grow`).not.toMatch(
        /\bmemory\.grow\b/,
      );

      const diskBytes = new Uint8Array(readFileSync(resolve(THIS_DIR, `${mod.name}.wasm`)));
      expect(diskBytes.byteLength, `${mod.name}.wasm <= 4096 B`).toBeLessThanOrEqual(
        MAX_SYNC_WASM_BYTES,
      );
      expect(Buffer.from(diskBytes).toString('base64'), `${mod.name} matches bytes.ts`).toBe(
        mod.b64,
      );

      const wasmMod = new WebAssembly.Module(diskBytes);
      expect(WebAssembly.Module.imports(wasmMod), `${mod.name} zero imports`).toEqual([]);
      const exports = WebAssembly.Module.exports(wasmMod);
      expect(
        exports.some((e) => e.name === 'mem' && e.kind === 'memory'),
        `${mod.name} exports linear memory`,
      ).toBe(true);
    }

    expect(getPass2BatchKernel()).not.toBeNull();
    setPass2BatchWasmDisabledForTest(true);
    expect(getPass2BatchKernel()).toBeNull();
    setPass2BatchWasmDisabledForTest(false);
    expect(getPass2BatchKernel()).not.toBeNull();
  });

  it('matches retained Pass-2 fallback 0-ULP bit-for-bit across all 5 ring classes, carve modes 0..5, wrap seams, rims, and Option B', () => {
    const k = getPass2BatchKernel();
    expect(k).not.toBeNull();
    const seenModes = new Set<number>();
    let totalTrees = 0;

    // 1. All 15 golden cases (wrap seam, forest, rim edge across all 5 presets)
    const ctxByPreset = new Map<string, ReturnType<typeof ringContext>>();
    for (const c of PLANT_GOLDEN_CASES) {
      let ctx = ctxByPreset.get(c.preset);
      if (!ctx) {
        const override = presets[c.preset];
        if (!override) throw new Error(`missing preset ${c.preset}`);
        ctx = ringContext(ringSpecFromName(`plant-golden-${c.preset}`, override).spec);
        ctxByPreset.set(c.preset, ctx);
      }
      const n = expectBitExactTile(
        ctx,
        { level: PLANT_TILE_LEVEL, ts: c.ts, tu: c.tu },
        `golden/${c.preset}/${c.kind}`,
      );
      totalTrees += n;
      if (n > 0 && k) seenModes.add(k.gullyI32[141328 >> 2] as number);
    }

    // 2. Additional spread across all 5 presets (wrap seams ts=0 / nS-1 + interior/border/terraced)
    for (const presetName of ['small', 'bishop', 'orbital', 'tuned', 'great'] as const) {
      const override = presets[presetName];
      if (!override) throw new Error(`missing preset ${presetName}`);
      const { spec } = ringSpecFromName(`p2b-parity-${presetName}`, override);
      const ctx = ringContext(spec);
      const nS = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);
      const maxTu = Math.floor(ctx.halfWidthM / 256);
      for (let i = 0; i < 16; i++) {
        const ts =
          i === 0
            ? 0
            : i === 1
              ? nS - 1
              : Math.floor((((i * 2654435761) % 1000000) / 1000000) * nS);
        const tu = Math.round(((((i * 73) % 100) / 100) * 1.9 - 0.95) * Math.max(1, maxTu >> 1));
        const n = expectBitExactTile(
          ctx,
          { level: PLANT_TILE_LEVEL, ts, tu },
          `spread/${presetName}/(${ts},${tu})`,
        );
        totalTrees += n;
        if (n > 0 && k) seenModes.add(k.gullyI32[141328 >> 2] as number);
      }
    }

    // 3. Closed O'Neill Option B cylinder (window-strip exclusion inside chunk loader)
    const { spec: obSpec } = ringSpecFromName('p2b-parity-option-b', {
      ...presets.small,
      ends: 'caps',
      bands: 6,
    });
    const obCtx = ringContext(obSpec);
    const obNs = tilesAround(PLANT_TILE_LEVEL, obSpec.circumferenceM);
    const obMaxTu = Math.floor(obCtx.halfWidthM / 256);
    for (let i = 0; i < 12; i++) {
      const ts = Math.floor((i / 12) * obNs);
      const tu = Math.round(((i % 5) / 5 - 0.5) * obMaxTu);
      totalTrees += expectBitExactTile(
        obCtx,
        { level: PLANT_TILE_LEVEL, ts, tu },
        `option-b/(${ts},${tu})`,
      );
    }

    expect(totalTrees).toBeGreaterThan(3000);
    // Modes 1 (no gully), 2 (single cell), 3 (multi-cell), 5 (single-province river) must all execute.
    expect(seenModes.has(1)).toBe(true);
    expect(seenModes.has(2)).toBe(true);
    expect(seenModes.has(3)).toBe(true);
    expect(seenModes.has(5)).toBe(true);
  });

  it('matches scalar fallback 0-ULP bit-for-bit across multi-chunk (> 2,048 candidates) and capped (4,096 trees) tiles', () => {
    const { spec } = ringSpecFromName('p2b-multichunk-bishop', presets.bishop);
    const ctx = ringContext(spec);
    const pctx = getPlantContext(ctx);
    const key = { level: PLANT_TILE_LEVEL, ts: 703, tu: -7 };

    // Saturate all tree species so preCount >> PASS2_BATCH_CHUNK_CAP (2,048) and accepted hits 4,096.
    for (const si of pctx.treeIndices) {
      const sp = pctx.species[si] as {
        densityPerM2: number;
        maxCellProb: number;
        altMinM: number;
        altMaxM: number;
        slopeMaxRise: number;
        allowedMat: Uint8Array;
        allowedMatMask: number;
        maxMatCover: number;
        allowedProv: Uint8Array;
      };
      sp.densityPerM2 = 0.4;
      sp.maxCellProb = 8.0;
      sp.altMinM = -1000;
      sp.altMaxM = 10000;
      sp.slopeMaxRise = 10;
      sp.allowedMat.fill(1);
      sp.allowedMatMask = 0xf;
      sp.maxMatCover = 1.0;
      sp.allowedProv.fill(1);
    }

    expect(PLANT_TILE_CAP).toBeGreaterThan(PASS2_BATCH_CHUNK_CAP);
    const count = expectBitExactTile(ctx, key, 'multichunk-capped');
    expect(count).toBe(PLANT_TILE_CAP);
    expect(count * PLANT_INSTANCE_FLOATS).toBe(PLANT_TILE_CAP * PLANT_INSTANCE_FLOATS);
  });

  it('places forested tiles well within the Rule-9 10x budget across all 5 presets', async () => {
    const budgetMs = 2;
    const cases = PLANT_GOLDEN_CASES.filter((c) => c.kind === 'forest');
    const workloads = cases.map((c) => {
      const override = presets[c.preset];
      if (!override) throw new Error(`missing preset ${c.preset}`);
      const ctx = ringContext(ringSpecFromName(`plant-golden-${c.preset}`, override).spec);
      return { preset: c.preset, ctx, key: { level: PLANT_TILE_LEVEL, ts: c.ts, tu: c.tu } };
    });

    // Warm up JIT + WASM caches
    let sink = 0;
    for (let w = 0; w < 3; w++) {
      for (const item of workloads) sink += placePlants(item.ctx, item.key).count;
    }

    const m = await measureBudget(
      () => {
        for (const item of workloads) sink += placePlants(item.ctx, item.key).count;
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const perTileMs = m.normalisedMs / workloads.length;
    console.log(
      `[pass2-batch-wasm] 5-preset golden forests: best ${(m.ms / workloads.length).toFixed(3)} ms/tile, ${perTileMs.toFixed(3)} ms normalized (factor=${m.runnerFactor.toFixed(2)}, budget=${budgetMs} ms)`,
    );
    expect(Number.isFinite(sink)).toBe(true);
    expect(perTileMs).toBeLessThan(budgetMs * 10);
  });

  it('bounds memory on all 5 batch modules and keeps 0-ULP parity across dispose/re-instantiation', () => {
    for (const mod of MODULES) {
      const bytes = new Uint8Array(
        readFileSync(resolve(THIS_DIR, `${mod.name}.wat`), 'utf8').length,
      );
      expect(bytes.byteLength).toBeGreaterThan(0);
      const wasmMod = new WebAssembly.Module(
        new Uint8Array(readFileSync(resolve(THIS_DIR, `${mod.name}.wasm`))),
      );
      const inst = new WebAssembly.Instance(wasmMod);
      const mem = inst.exports.mem as WebAssembly.Memory;
      expect(() => mem.grow(1), `${mod.name} memory must have bounded maxPages`).toThrow(
        RangeError,
      );
    }

    const c = PLANT_GOLDEN_CASES.find((entry) => entry.kind === 'forest') ?? PLANT_GOLDEN_CASES[0];
    if (!c) throw new Error('missing PLANT_GOLDEN_CASES');
    const override = presets[c.preset];
    if (!override) throw new Error(`missing preset ${c.preset}`);
    const ctx = ringContext(ringSpecFromName(`pass2-dispose-${c.preset}`, override).spec);
    const key = { level: PLANT_TILE_LEVEL, ts: c.ts, tu: c.tu };

    const k1 = getPass2BatchKernel();
    expect(k1).not.toBeNull();
    const res1 = placePlants(ctx, key);

    disposePass2BatchWasmInstances();
    const k2 = getPass2BatchKernel();
    expect(k2).not.toBeNull();
    expect(k2).not.toBe(k1);
    const res2 = placePlants(ctx, key);
    expect(res2.count).toBe(res1.count);
    expect(res2.instances).toEqual(res1.instances);
  });
});
