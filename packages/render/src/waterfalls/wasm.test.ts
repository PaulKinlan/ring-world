import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { skyPresetById } from '../sky/presets.ts';
import type { VisibleWaterfall } from './cull.ts';
import { buildWaterfallPreset, type WaterfallFeature } from './features.ts';
import {
  fillMistBillboardsInto,
  fillMistBillboardsIntoTs,
  fillMistVolumesInto,
  MAX_MIST_BILLBOARDS,
  MIST_BILLBOARD_INSTANCE_FLOATS,
  MIST_VOLUME_INSTANCE_FLOATS,
} from './mist.ts';
import {
  getWaterfallsMistWasmBytes,
  resetWaterfallsMistWasmCacheForTests,
  tryFillMistBillboardsWasm,
} from './wasm.ts';

function makeVisible(
  overrides: Partial<VisibleWaterfall> & { featureOverrides?: Partial<WaterfallFeature> } = {},
): VisibleWaterfall {
  const fo = overrides.featureOverrides;
  const feature: WaterfallFeature = {
    id: fo?.id ?? 'wf-test',
    kind: fo?.kind ?? 'waterfall',
    ts0: fo?.ts0 ?? 4,
    s: fo?.s ?? 120,
    u: fo?.u ?? -80,
    lipH: fo?.lipH ?? 140,
    dropM: fo?.dropM ?? 120,
    widthM: fo?.widthM ?? 18,
    chuteRunM: fo?.chuteRunM ?? 22,
    flowDirS: fo?.flowDirS ?? Math.SQRT1_2,
    flowDirU: fo?.flowDirU ?? Math.SQRT1_2,
    dischargeM3s: fo?.dischargeM3s ?? 42,
    rapidsRadiusM: fo?.rapidsRadiusM ?? 0,
  };
  return {
    feature,
    lipMinusCamS: overrides.lipMinusCamS ?? 340,
    lipMinusCamU: overrides.lipMinusCamU ?? -110,
    distanceM: overrides.distanceM ?? 360,
    projectedHeightPx: overrides.projectedHeightPx ?? 140,
    projectedWidthPx: overrides.projectedWidthPx ?? 45,
    opacityScale: overrides.opacityScale ?? 0.92,
    mistMode: overrides.mistMode ?? 'billboards',
    volumeWeight: overrides.volumeWeight ?? 0,
  };
}

function assertCloseArrays(
  actual: Float32Array,
  expected: Float32Array,
  countFloats: number,
): void {
  for (let i = 0; i < countFloats; i++) {
    const a = actual[i] ?? 0;
    const e = expected[i] ?? 0;
    const tol = Math.max(1e-5, Math.abs(e) * 1e-5);
    expect(Math.abs(a - e), `float[${i}] actual=${a} expected=${e}`).toBeLessThanOrEqual(tol);
  }
}

describe('waterfalls WASM mist packer', () => {
  const tuned = skyPresetById('tuned').spec;

  it('stays strictly <= 4,096 bytes with zero imports for synchronous compilation', () => {
    const bytes = getWaterfallsMistWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('bakeMistBillboards');
  });

  it('matches TS output across interior falls, rim cascades, dry skips, volume crossfade, and great rings', () => {
    const p300 = buildWaterfallPreset('cataract-300m', tuned).features[0];
    const p5k = buildWaterfallPreset('rim-cascade-5km', tuned).features[0];
    if (!p300 || !p5k) throw new Error('missing presets');

    const visible: VisibleWaterfall[] = [
      makeVisible({
        featureOverrides: { ...p300, kind: 'waterfall', dropM: 300 },
        lipMinusCamS: 480,
        lipMinusCamU: 60,
        distanceM: 490,
        opacityScale: 0.95,
        mistMode: 'volume',
        volumeWeight: 0.4,
      }),
      makeVisible({
        featureOverrides: { ...p5k, kind: 'rimCascade' },
        lipMinusCamS: 1200,
        lipMinusCamU: -140_000,
        distanceM: 140_000,
        opacityScale: 0.85,
        mistMode: 'volume',
        volumeWeight: 0.75,
      }),
      makeVisible({
        featureOverrides: { kind: 'waterfall', dropM: 45, widthM: 10, chuteRunM: 8 },
        mistMode: 'billboards',
        opacityScale: 0.8,
      }),
      makeVisible({
        featureOverrides: { kind: 'dryCascade', dischargeM3s: 0 },
        mistMode: 'volume',
        volumeWeight: 1,
        opacityScale: 0.9,
      }),
      makeVisible({
        featureOverrides: { kind: 'waterfall', dischargeM3s: 0 },
        mistMode: 'billboards',
      }),
      makeVisible({
        featureOverrides: { kind: 'waterfall', dropM: 95 },
        opacityScale: 0.002,
      }),
    ];

    for (const radiusM of [tuned.radiusM, 1.53e11]) {
      const bbWasm = new Float32Array(128 * MIST_BILLBOARD_INSTANCE_FLOATS);
      const bbTs = new Float32Array(128 * MIST_BILLBOARD_INSTANCE_FLOATS);
      const wBbCount = tryFillMistBillboardsWasm(
        visible,
        60,
        radiusM,
        42.35,
        3.1,
        -1.7,
        128,
        bbWasm,
      );
      const tBbCount = fillMistBillboardsIntoTs(visible, 60, radiusM, 42.35, 3.1, -1.7, 128, bbTs);
      expect(wBbCount).toBe(tBbCount);
      assertCloseArrays(bbWasm, bbTs, tBbCount * MIST_BILLBOARD_INSTANCE_FLOATS);
    }
  });

  it('handles >128 visible waterfalls and arbitrary caps cleanly with zero hardcoded limit', () => {
    const many: VisibleWaterfall[] = [];
    for (let i = 0; i < 165; i++) {
      many.push(
        makeVisible({
          featureOverrides: {
            kind: i % 5 === 0 ? 'rimCascade' : 'waterfall',
            ts0: i * 3 + 1,
            s: i * 17.5,
            u: -i * 11.25,
            dropM: 50 + (i % 7) * 40,
            chuteRunM: 12 + (i % 4) * 8,
          },
          lipMinusCamS: (i - 80) * 140,
          lipMinusCamU: (i % 9) * 90,
          distanceM: 200 + i * 25,
          opacityScale: 0.7 + (i % 3) * 0.1,
          mistMode: i % 10 === 0 ? 'volume' : 'billboards',
          volumeWeight: i % 10 === 0 ? 0.5 : 0,
        }),
      );
    }

    for (const cap of [1, 19, MAX_MIST_BILLBOARDS, 1500]) {
      const bbWasm = new Float32Array(cap * MIST_BILLBOARD_INSTANCE_FLOATS);
      const bbTs = new Float32Array(cap * MIST_BILLBOARD_INSTANCE_FLOATS);
      const wCount = fillMistBillboardsInto(
        many,
        45,
        tuned.radiusM,
        9.75,
        Number.NaN,
        1.2,
        cap,
        bbWasm,
      );
      const tCount = fillMistBillboardsIntoTs(
        many,
        45,
        tuned.radiusM,
        9.75,
        Number.NaN,
        1.2,
        cap,
        bbTs,
      );
      expect(wCount).toBe(tCount);
      assertCloseArrays(bbWasm, bbTs, tCount * MIST_BILLBOARD_INSTANCE_FLOATS);
    }

    const bbOut = new Float32Array(24 * MIST_BILLBOARD_INSTANCE_FLOATS);
    const volOut = new Float32Array(4 * MIST_VOLUME_INSTANCE_FLOATS);
    expect(fillMistBillboardsInto(many, Number.NaN, tuned.radiusM, 1, 0, 0, 24, bbOut)).toBe(0);
    expect(fillMistBillboardsInto(many, 0, 0, 1, 0, 0, 24, bbOut)).toBe(0);
    expect(
      fillMistBillboardsInto(many, 0, tuned.radiusM, Number.POSITIVE_INFINITY, 0, 0, 24, bbOut),
    ).toBe(0);
    expect(fillMistBillboardsInto(many, 0, tuned.radiusM, 1, 0, 0, 0, bbOut)).toBe(0);
    expect(fillMistVolumesInto(many, 0, 0, 4, volOut)).toBe(0);
  });

  it('falls back cleanly to pure TS when synchronous WebAssembly.Module fails (workerd)', () => {
    const visible = [
      makeVisible({
        featureOverrides: { kind: 'rimCascade', dropM: 2500 },
        mistMode: 'volume',
        volumeWeight: 0.6,
      }),
    ];
    const spy = vi.spyOn(WebAssembly, 'Module').mockImplementation((() => {
      throw new Error('CompileError: WebAssembly.Module() disallowed on workerd');
    }) as unknown as typeof WebAssembly.Module);
    try {
      resetWaterfallsMistWasmCacheForTests();
      const bbOut = new Float32Array(16 * MIST_BILLBOARD_INSTANCE_FLOATS);
      expect(
        tryFillMistBillboardsWasm(visible, 50, tuned.radiusM, 2.5, 1, 0, 16, bbOut),
      ).toBeNull();

      const bbRef = new Float32Array(16 * MIST_BILLBOARD_INSTANCE_FLOATS);
      const bbN = fillMistBillboardsInto(visible, 50, tuned.radiusM, 2.5, 1, 0, 16, bbOut);
      const bbRefN = fillMistBillboardsIntoTs(visible, 50, tuned.radiusM, 2.5, 1, 0, 16, bbRef);
      expect(bbN).toBe(bbRefN);
      expect(bbOut).toEqual(bbRef);
    } finally {
      spy.mockRestore();
      resetWaterfallsMistWasmCacheForTests();
    }
  });

  it('bounds linear memory statically at 4 pages and rejects growth (#5830)', () => {
    const bytes = getWaterfallsMistWasmBytes();
    expect(bytes).not.toBeNull();
    const mod = new WebAssembly.Module(bytes as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(4 * 65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);
  });

  it('packs 768 billboards across 64 waterfalls within Rule-9 normalised CPU budget', async () => {
    const visible: VisibleWaterfall[] = [];
    for (let i = 0; i < 64; i++) {
      visible.push(
        makeVisible({
          featureOverrides: { kind: 'rimCascade', dropM: 1800, ts0: i + 1 },
          lipMinusCamS: (i - 32) * 200,
          distanceM: 500 + i * 40,
        }),
      );
    }
    const out = new Float32Array(MAX_MIST_BILLBOARDS * MIST_BILLBOARD_INSTANCE_FLOATS);
    // Real budget <= 1.0 ms; 10x shared-CI cap = 10 ms (AGENTS.md rule 9).
    const m = await measureBudget(() =>
      fillMistBillboardsInto(visible, 60, tuned.radiusM, 12.5, 2.4, 0.6, MAX_MIST_BILLBOARDS, out),
    );
    expect(m.normalisedMs).toBeLessThan(10);
  });

  it('uses fixed-width WASM SIMD without relaxed opcodes, imports, or memory.grow', () => {
    const wasmDir = join(dirname(fileURLToPath(import.meta.url)), 'wasm');
    const stripped = readFileSync(join(wasmDir, 'mist-kernel.wat'), 'utf8').replace(/;;.*$/gm, '');
    expect(stripped).toMatch(/\bv128\b/);
    expect(stripped).not.toMatch(/\brelaxed_/);
    expect(stripped).not.toMatch(/\bmemory\.grow\b/);
    expect(stripped).not.toMatch(/\(\s*import\b/);
    try {
      const dis = execFileSync('wasm-objdump', ['-d', join(wasmDir, 'mist-kernel.wasm')], {
        encoding: 'utf8',
      });
      expect(dis).toMatch(/\b(?:v128|i32x4|i64x2|f64x2|f32x4|i8x16)\b/);
      expect(dis).not.toMatch(/relaxed/);
      expect(dis).not.toMatch(/memory\.grow/);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  });
});
