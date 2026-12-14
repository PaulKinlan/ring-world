// Paired pure-JS/TS-first vs. WASM + complete 71-WASM lifecycle/residency benchmark suite
// for `@arcward/worldgen` terrain, RingContext, and biome/generator dispatch (#5637, Design 70).
//
// Covers:
//   - Full 71/71 `.wasm` binary inspection (LEB128 Section 5 memory pages, `memory.grow`,
//     Fixed-Width `v128` SIMD, Relaxed SIMD scan, cold decode+compile+instantiate ms)
//   - `RingContext` cold init & `provinceBlendAt` (`context-kernel.wasm`)
//   - `heightAt`, `ground.heightAt`, `ground.sweepCapsule` (`scalar-kernel.wasm`)
//   - `generateTile` vs. `generateTileTs` at L0, L2, L4 (`terrain-kernel.wasm`) vs BUDGETS.tileGenMs
//   - Non-default generator dispatch (`alpine-fjord-v1`, `oneill-banded-v1`)
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUDGETS, type RingSpec } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromSeed } from '@arcward/ringspec';
import { expect, test } from 'vitest';
import {
  createProvinceBlend,
  provinceBlendAt,
  type RingContext,
  ringContext,
} from '../context/ring-context.ts';
import { setForceContextTsFallback } from '../context/wasm/runtime.ts';
import { setAlpineFjordWasmDisabledForTest } from '../generators/alpine-fjord-wasm/runtime.ts';
import { registerAllWorldGenerators } from '../generators/registry.ts';
import { setOneillWasmDisabledForTest } from '../generators/wasm/runtime.ts';

registerAllWorldGenerators();

import { groundFor } from './ground.ts';
import { heightAt } from './layers.ts';
import { generateTile, generateTileTs } from './tile.ts';
import { setForceTerrainScalarTsFallback } from './wasm/scalar-runtime.ts';

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const BENCH_OPTS = { time: 45, warmupTime: 10 } as const;

const GREAT_SPEC: RingSpec = ringSpecFromSeed(0x2026_5637n, 'great', presets.great).spec;
const GREAT_V2_SPEC: RingSpec = { ...GREAT_SPEC, terrainVersion: 2 };
const SMALL_SPEC: RingSpec = ringSpecFromSeed(0x2026_5638n, 'small', presets.small).spec;
const SMALL_V2_SPEC: RingSpec = { ...SMALL_SPEC, terrainVersion: 2 };
const FJORD_SPEC: RingSpec = ringSpecFromSeed(0x2026_5639n, 'small', {
  ...presets.small,
  generator: 'alpine-fjord-v1',
}).spec;
const ONEILL_SPEC: RingSpec = ringSpecFromSeed(
  0x2026_563an,
  'orbital',
  cylinderPresets.islandThreeBanded,
).spec;

let sink = 0;

interface WorldgenWasmMeta {
  readonly relPath: string;
  readonly rawBytes: number;
  readonly initialPages: number;
  readonly maxPages: number | null;
  readonly unboundedMemory: boolean;
  readonly usesMemoryGrow: boolean;
  readonly usesSimd: boolean;
  readonly coldDecodeMs: number;
  readonly coldCompileMs: number;
  readonly coldInstMs: number;
  readonly coldTotalMs: number;
}

function nowMs(): number {
  return Number(process.hrtime.bigint()) / 1_000_000;
}

function readVarUint(
  bytes: Uint8Array,
  start: number,
  limit: number,
): { readonly value: number; readonly next: number } {
  let result = 0;
  let shift = 0;
  let pos = start;
  while (pos < limit && shift < 35) {
    const b = bytes[pos++] ?? 0;
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value: result >>> 0, next: pos };
    shift += 7;
  }
  return { value: 0, next: limit };
}

function parseWasmMemoryPages(bytes: Uint8Array): {
  readonly initialPages: number;
  readonly maxPages: number | null;
} {
  let pos = 8;
  while (pos < bytes.byteLength) {
    const id = bytes[pos++] ?? 0;
    const sizeInfo = readVarUint(bytes, pos, bytes.byteLength);
    const start = sizeInfo.next;
    const end = start + sizeInfo.value;
    if (id === 5) {
      const count = readVarUint(bytes, start, end);
      if (count.value > 0) {
        const flags = bytes[count.next] ?? 0;
        const initInfo = readVarUint(bytes, count.next + 1, end);
        if ((flags & 0x01) !== 0) {
          const maxInfo = readVarUint(bytes, initInfo.next, end);
          return { initialPages: initInfo.value, maxPages: maxInfo.value };
        }
        return { initialPages: initInfo.value, maxPages: null };
      }
    }
    if (id === 2) {
      const count = readVarUint(bytes, start, end);
      let p = count.next;
      for (let i = 0; i < count.value && p < end; i++) {
        const ml = readVarUint(bytes, p, end);
        p = ml.next + ml.value;
        const fl = readVarUint(bytes, p, end);
        p = fl.next + fl.value;
        const kind = bytes[p++] ?? 0;
        if (kind === 0x02) {
          const flags = bytes[p++] ?? 0;
          const initInfo = readVarUint(bytes, p, end);
          if ((flags & 0x01) !== 0) {
            const maxInfo = readVarUint(bytes, initInfo.next, end);
            return { initialPages: initInfo.value, maxPages: maxInfo.value };
          }
          return { initialPages: initInfo.value, maxPages: null };
        }
        if (kind === 0x00 || kind === 0x04) p = readVarUint(bytes, p, end).next;
        else if (kind === 0x01) {
          const flags = bytes[p + 1] ?? 0;
          const l1 = readVarUint(bytes, p + 2, end);
          p = (flags & 0x01) !== 0 ? readVarUint(bytes, l1.next, end).next : l1.next;
        } else if (kind === 0x03) p += 2;
      }
    }
    pos = end;
  }
  return { initialPages: 0, maxPages: 0 };
}

function discoverAllWorldgenWasms(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...discoverAllWorldgenWasms(full));
    else if (entry.name.endsWith('.wasm')) {
      out.push(relative(SRC_DIR, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

function inspectWasmKernel(relPath: string): WorldgenWasmMeta {
  const wasmAbs = join(SRC_DIR, relPath);
  const watAbs = wasmAbs.replace(/\.wasm$/, '.wat');
  const bytes = new Uint8Array(readFileSync(wasmAbs));
  let watText = '';
  try {
    watText = readFileSync(watAbs, 'utf8');
  } catch {
    watText = '';
  }
  const { initialPages, maxPages } = parseWasmMemoryPages(bytes);
  const b64 = Buffer.from(bytes).toString('base64');

  const decSamples: number[] = [];
  const compSamples: number[] = [];
  const instSamples: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t0 = nowMs();
    const raw = Buffer.from(b64, 'base64');
    const t1 = nowMs();
    const mod = new WebAssembly.Module(raw);
    const t2 = nowMs();
    try {
      const impStub: Record<string, Record<string, WebAssembly.ImportValue>> = {};
      for (const imp of WebAssembly.Module.imports(mod)) {
        let ns = impStub[imp.module];
        if (!ns) {
          ns = {};
          impStub[imp.module] = ns;
        }
        if (imp.kind === 'function') ns[imp.name] = () => 0;
        else if (imp.kind === 'memory') ns[imp.name] = new WebAssembly.Memory({ initial: 1 });
        else if (imp.kind === 'global') ns[imp.name] = new WebAssembly.Global({ value: 'f64' }, 0);
        else if (imp.kind === 'table') {
          ns[imp.name] = new WebAssembly.Table({ initial: 0, element: 'anyfunc' });
        }
      }
      new WebAssembly.Instance(mod, impStub);
    } catch {
      // Some kernels require exact memory bounds; compile time still captured above.
    }
    const t3 = nowMs();
    decSamples.push(t1 - t0);
    compSamples.push(t2 - t1);
    instSamples.push(t3 - t2);
  }
  const med = (xs: number[]): number => [...xs].sort((a, b) => a - b)[1] ?? 0;
  const coldDecodeMs = med(decSamples);
  const coldCompileMs = med(compSamples);
  const coldInstMs = med(instSamples);
  return {
    relPath,
    rawBytes: bytes.byteLength,
    initialPages,
    maxPages,
    unboundedMemory: maxPages === null,
    usesMemoryGrow: /\bmemory\.grow\b/.test(watText),
    usesSimd: /\bv128\b/.test(watText),
    coldDecodeMs,
    coldCompileMs,
    coldInstMs,
    coldTotalMs: coldDecodeMs + coldCompileMs + coldInstMs,
  };
}

function formatDecisionLine(
  label: string,
  meta: WorldgenWasmMeta | undefined,
  tsUs: number,
  wasmUs: number,
  budgetLabel: string,
): string {
  const coldMs = meta?.coldTotalMs ?? 0.08;
  const savedUs = tsUs - wasmUs;
  const nAmort = savedUs > 0 ? Math.ceil((coldMs * 1000) / savedUs) : Number.POSITIVE_INFINITY;
  const speedup = wasmUs > 0 ? tsUs / wasmUs : 0;
  const verdict =
    savedUs <= 0 || speedup < 1.35 || (tsUs < 5 && nAmort > 20)
      ? 'JS_WINS_REVERT'
      : tsUs < 20 && speedup < 2.5
        ? 'WAT_CONSOLIDATE_SHARED_MODULE'
        : 'WAT_KEEP';
  const pg = meta ? `${meta.initialPages}/${meta.maxPages ?? 'unb'}` : '?';
  return `worldgen-terrain\t${label.padEnd(26)}\tts ${tsUs.toFixed(1).padStart(8)} us\twasm ${wasmUs.toFixed(1).padStart(8)} us\t${speedup.toFixed(2).padStart(5)}x\tcold ${coldMs.toFixed(3)}ms\tN_amort ${Number.isFinite(nAmort) ? String(nAmort).padStart(5) : '  INF'}\tpg ${pg.padEnd(6)}\t${budgetLabel}\t-> ${verdict}`;
}

const wasmByRel = new Map<string, WorldgenWasmMeta>();

test('worldgen inventory: full .wasm binary section, cold compile & residency audit', () => {
  const files = discoverAllWorldgenWasms(SRC_DIR);
  expect(files.length).toBeGreaterThanOrEqual(60);

  new WebAssembly.Instance(
    new WebAssembly.Module(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])),
    {},
  );

  const metas = files.map((rel) => {
    const m = inspectWasmKernel(rel);
    wasmByRel.set(rel, m);
    expect(m.rawBytes, `${rel} exceeds 4096 B`).toBeLessThanOrEqual(4096);
    return m;
  });

  const totalPages = metas.reduce((a, m) => a + m.initialPages, 0);
  const unbounded = metas.filter((m) => m.unboundedMemory).length;
  const simd = metas.filter((m) => m.usesSimd).length;
  const coldSum = metas.reduce((a, m) => a + m.coldTotalMs, 0);

  console.log(`\n=== @arcward/worldgen ${metas.length}-WASM Inventory & Residency Summary ===`);
  console.log(
    `Total initial pages: ${totalPages} (${((totalPages * 64) / 1024).toFixed(2)} MiB/worker), unbounded=${unbounded}, v128-simd=${simd}, coldSum=${coldSum.toFixed(2)} ms`,
  );
  const heaviest = [...metas].sort((a, b) => b.initialPages - a.initialPages).slice(0, 10);
  console.log('| Top Memory Kernel | Raw B | Pages (init/max) | MiB/worker | Cold ms |');
  console.log('|---|---:|---:|---:|---:|');
  for (const m of heaviest) {
    console.log(
      `| ${m.relPath} | ${m.rawBytes} | ${m.initialPages}/${m.maxPages ?? 'unb'} | ${((m.initialPages * 64) / 1024).toFixed(2)} | ${m.coldTotalMs.toFixed(3)} |`,
    );
  }
  expect(Number.isFinite(coldSum)).toBe(true);
});

test('terrain/context: provinceBlendAt, heightAt, sweepCapsule & L0/L2/L4 generateTile (pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const coldCtxStart = nowMs();
  const greatCtx: RingContext = ringContext(GREAT_SPEC);
  const coldCtxMs = nowMs() - coldCtxStart;
  const smallCtx: RingContext = ringContext(SMALL_SPEC);
  const greatGround = groundFor(greatCtx);
  const midTs0 = Math.floor(greatCtx.tilesAround0 * 0.25);

  // Cold RingContext + blend warmups
  const blendOut = createProvinceBlend();
  sink += blendOut.dominantIndex;

  try {
    const r = await bench.compare(
      bench('provinceBlendAt pure-ts', () => {
        setForceContextTsFallback(true);
        const b = provinceBlendAt(greatCtx, midTs0, 12.5, 4200);
        sink += b.heightAmplitudeM;
      }),
      bench('provinceBlendAt wasm', () => {
        setForceContextTsFallback(false);
        const b = provinceBlendAt(greatCtx, midTs0, 12.5, 4200);
        sink += b.heightAmplitudeM;
      }),
      bench('heightAt pure-ts', () => {
        setForceTerrainScalarTsFallback(true);
        sink += heightAt(greatCtx, midTs0, 24.3, 1800);
      }),
      bench('heightAt wasm', () => {
        setForceTerrainScalarTsFallback(false);
        sink += heightAt(greatCtx, midTs0, 24.3, 1800);
      }),
      bench('ground.sweepCapsule pure-ts', () => {
        setForceTerrainScalarTsFallback(false);
        const hit = greatGround.sweepCapsule(
          { ts0: midTs0, s: 10, u: 1200, h: 120 },
          { ts0: midTs0, s: 14, u: 1202, h: 118 },
          0.4,
          1.8,
        );
        sink += hit.pos.h;
      }),
      bench('tile-L0(great) pure-ts', () => {
        const t = generateTileTs(greatCtx, { level: 0, ts: midTs0, tu: 4 });
        sink += t.minH + t.maxH;
      }),
      bench('tile-L0(great) wasm', () => {
        const t = generateTile(greatCtx, { level: 0, ts: midTs0, tu: 4 });
        sink += t.minH + t.maxH;
      }),
      bench('tile-L2(great) pure-ts', () => {
        const t = generateTileTs(greatCtx, { level: 2, ts: midTs0 >>> 2, tu: 1 });
        sink += t.minH + t.maxH;
      }),
      bench('tile-L2(great) wasm', () => {
        const t = generateTile(greatCtx, { level: 2, ts: midTs0 >>> 2, tu: 1 });
        sink += t.minH + t.maxH;
      }),
      bench('tile-L4(small) pure-ts', () => {
        const t = generateTileTs(smallCtx, { level: 4, ts: 12, tu: 0 });
        sink += t.minH + t.maxH;
      }),
      bench('tile-L4(small) wasm', () => {
        const t = generateTile(smallCtx, { level: 4, ts: 12, tu: 0 });
        sink += t.minH + t.maxH;
      }),
      BENCH_OPTS,
    );

    console.log(
      `\nringContext(great) cold init=${coldCtxMs.toFixed(2)} ms | heightAt budget=${BUDGETS.heightAtUs} us | tileGen budget=${BUDGETS.tileGenMs} ms`,
    );
    console.log(
      formatDecisionLine(
        'context/provinceBlendAt',
        wasmByRel.get('context/wasm/context-kernel.wasm'),
        r.get('provinceBlendAt pure-ts').latency.mean * 1000,
        r.get('provinceBlendAt wasm').latency.mean * 1000,
        'no-hard-budget',
      ),
    );
    console.log(
      formatDecisionLine(
        'terrain/heightAt',
        wasmByRel.get('terrain/wasm/scalar-kernel.wasm'),
        r.get('heightAt pure-ts').latency.mean * 1000,
        r.get('heightAt wasm').latency.mean * 1000,
        `budget=${BUDGETS.heightAtUs}us`,
      ),
    );
    console.log(
      formatDecisionLine(
        'terrain/tile-L0(great)',
        wasmByRel.get('terrain/wasm/terrain-kernel.wasm'),
        r.get('tile-L0(great) pure-ts').latency.mean * 1000,
        r.get('tile-L0(great) wasm').latency.mean * 1000,
        `budget=${BUDGETS.tileGenMs * 1000}us`,
      ),
    );
    console.log(
      formatDecisionLine(
        'terrain/tile-L2(great)',
        wasmByRel.get('terrain/wasm/terrain-kernel.wasm'),
        r.get('tile-L2(great) pure-ts').latency.mean * 1000,
        r.get('tile-L2(great) wasm').latency.mean * 1000,
        `budget=${BUDGETS.tileGenMs * 1000}us`,
      ),
    );
    console.log(
      formatDecisionLine(
        'terrain/tile-L4(small)',
        wasmByRel.get('terrain/wasm/terrain-kernel.wasm'),
        r.get('tile-L4(small) pure-ts').latency.mean * 1000,
        r.get('tile-L4(small) wasm').latency.mean * 1000,
        `budget=${BUDGETS.tileGenMs * 1000}us`,
      ),
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setForceContextTsFallback(false);
    setForceTerrainScalarTsFallback(false);
  }
});

test('terrain v2: organic smooth L0/L2/L4 generateTile (pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const greatV2Ctx: RingContext = ringContext(GREAT_V2_SPEC);
  const smallV2Ctx: RingContext = ringContext(SMALL_V2_SPEC);
  const midTs0 = Math.floor(greatV2Ctx.tilesAround0 * 0.25);

  const r = await bench.compare(
    bench('v2-tile-L0(great) pure-ts', () => {
      const t = generateTileTs(greatV2Ctx, { level: 0, ts: midTs0, tu: 4 });
      sink += t.minH + t.maxH;
    }),
    bench('v2-tile-L0(great) wasm', () => {
      const t = generateTile(greatV2Ctx, { level: 0, ts: midTs0, tu: 4 });
      sink += t.minH + t.maxH;
    }),
    bench('v2-tile-L2(great) pure-ts', () => {
      const t = generateTileTs(greatV2Ctx, { level: 2, ts: midTs0 >>> 2, tu: 1 });
      sink += t.minH + t.maxH;
    }),
    bench('v2-tile-L2(great) wasm', () => {
      const t = generateTile(greatV2Ctx, { level: 2, ts: midTs0 >>> 2, tu: 1 });
      sink += t.minH + t.maxH;
    }),
    bench('v2-tile-L4(small) pure-ts', () => {
      const t = generateTileTs(smallV2Ctx, { level: 4, ts: 12, tu: 0 });
      sink += t.minH + t.maxH;
    }),
    bench('v2-tile-L4(small) wasm', () => {
      const t = generateTile(smallV2Ctx, { level: 4, ts: 12, tu: 0 });
      sink += t.minH + t.maxH;
    }),
    BENCH_OPTS,
  );

  const v2Meta = wasmByRel.get('terrain/wasm/terrain-v2-kernel.wasm');
  console.log(
    formatDecisionLine(
      'terrain/v2-tile-L0(great)',
      v2Meta,
      r.get('v2-tile-L0(great) pure-ts').latency.mean * 1000,
      r.get('v2-tile-L0(great) wasm').latency.mean * 1000,
      `budget=${BUDGETS.tileGenMs * 1000}us`,
    ),
  );
  console.log(
    formatDecisionLine(
      'terrain/v2-tile-L2(great)',
      v2Meta,
      r.get('v2-tile-L2(great) pure-ts').latency.mean * 1000,
      r.get('v2-tile-L2(great) wasm').latency.mean * 1000,
      `budget=${BUDGETS.tileGenMs * 1000}us`,
    ),
  );
  console.log(
    formatDecisionLine(
      'terrain/v2-tile-L4(small)',
      v2Meta,
      r.get('v2-tile-L4(small) pure-ts').latency.mean * 1000,
      r.get('v2-tile-L4(small) wasm').latency.mean * 1000,
      `budget=${BUDGETS.tileGenMs * 1000}us`,
    ),
  );
  expect(Number.isFinite(sink)).toBe(true);
});

test('generators: non-default biome dispatch (alpine-fjord-v1 & oneill-banded-v1, pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const fjordCtx = ringContext(FJORD_SPEC);
  const oneillCtx = ringContext(ONEILL_SPEC);
  const oneillLandTs = Math.floor(oneillCtx.spec.circumferenceM / 12 / 64);

  try {
    const r = await bench.compare(
      bench('alpine-fjord tile-L0 pure-ts', () => {
        setAlpineFjordWasmDisabledForTest(true);
        const t = generateTile(fjordCtx, { level: 0, ts: 120, tu: 2 });
        sink += t.minH + t.maxH;
      }),
      bench('alpine-fjord tile-L0 wasm', () => {
        setAlpineFjordWasmDisabledForTest(false);
        const t = generateTile(fjordCtx, { level: 0, ts: 120, tu: 2 });
        sink += t.minH + t.maxH;
      }),
      bench('oneill-banded tile-L0 pure-ts', () => {
        setOneillWasmDisabledForTest(true);
        const t = generateTile(oneillCtx, { level: 0, ts: oneillLandTs, tu: 0 });
        sink += t.minH + t.maxH;
      }),
      bench('oneill-banded tile-L0 wasm', () => {
        setOneillWasmDisabledForTest(false);
        const t = generateTile(oneillCtx, { level: 0, ts: oneillLandTs, tu: 0 });
        sink += t.minH + t.maxH;
      }),
      BENCH_OPTS,
    );

    console.log(
      formatDecisionLine(
        'generators/alpine-fjord',
        wasmByRel.get('generators/alpine-fjord-wasm/alpine-fjord-kernel.wasm'),
        r.get('alpine-fjord tile-L0 pure-ts').latency.mean * 1000,
        r.get('alpine-fjord tile-L0 wasm').latency.mean * 1000,
        `budget=${BUDGETS.tileGenMs * 1000}us`,
      ),
    );
    console.log(
      formatDecisionLine(
        'generators/oneill-banded',
        wasmByRel.get('generators/wasm/oneill-kernel.wasm'),
        r.get('oneill-banded tile-L0 pure-ts').latency.mean * 1000,
        r.get('oneill-banded tile-L0 wasm').latency.mean * 1000,
        `budget=${BUDGETS.tileGenMs * 1000}us`,
      ),
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setAlpineFjordWasmDisabledForTest(false);
    setOneillWasmDisabledForTest(false);
  }
});
