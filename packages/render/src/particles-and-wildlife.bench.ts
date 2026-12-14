// Ambient CPU placement/packing benchmarks & automated WASM residency scoreboard in @arcward/render (#5640, #6013).
// Discovers every `.wasm` binary under `packages/render/src/**`, parses LEB128 Memory sections,
// checks SIMD/memory.grow hygiene, times cold compile+instantiate across all discovered kernels,
// and compares pure-TS vs. WASM on ambient wildlife/weather placement loops (Design 70).
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { emptyViewState, type RingSpec } from '@arcward/core';
import { expect, test } from 'vitest';
import {
  type CanopySporesViewInput,
  createCanopySporesScratch,
  packCanopySporesInto,
  packCanopySporesIntoTs,
} from './canopy-spores/placement.ts';
import {
  createCanyonSwiftsScratch,
  packCanyonSwiftsInto,
  packCanyonSwiftsIntoTs,
} from './canyon-swifts/placement.ts';
import {
  CLOUD_VIRGA_INSTANCE_FLOATS,
  CLOUD_VIRGA_MAX_SHAFTS,
  packCloudVirgaInto,
  packCloudVirgaIntoTs,
} from './cloud-virga/placement.ts';
import { packMigrationFlocksInto } from './migration-flocks/model.ts';
import {
  createMigrationFlocksPackResult,
  createMigrationFlocksScratch,
  MIGRATION_FLOCKS_INSTANCE_FLOATS,
  MIGRATION_FLOCKS_MAX_INSTANCES,
} from './migration-flocks/types.ts';
import { setMigrationFlocksWasmEnabled } from './migration-flocks/wasm/runtime.ts';
import { packRimWallPlumesInto } from './rim-wall-plumes/model.ts';
import {
  createRimWallPlumesPackResult,
  createRimWallPlumesScratch,
  RIM_WALL_PLUMES_INSTANCE_FLOATS,
  RIM_WALL_PLUMES_MAX_INSTANCES,
} from './rim-wall-plumes/types.ts';
import { setForceRimWallPlumesTsFallback } from './rim-wall-plumes/wasm/runtime.ts';
import { skyPresetById } from './sky/presets.ts';

interface RenderWasmAuditRow {
  readonly relPath: string;
  readonly rawBytes: number;
  readonly initialPages: number;
  readonly maxPages: number | null;
  readonly unbounded: boolean;
  readonly simd: boolean;
  readonly memoryGrow: boolean;
  readonly coldCompileInstMs: number;
}

function findWasmFiles(dir: string, out: string[] = []): string[] {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) findWasmFiles(full, out);
    else if (ent.isFile() && ent.name.endsWith('.wasm')) out.push(full);
  }
  return out;
}

function readLebU32(bytes: Uint8Array, pos: number): [number, number] {
  let result = 0;
  let shift = 0;
  let p = pos;
  while (p < bytes.length) {
    const byte = bytes[p++] as number;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return [result >>> 0, p];
}

function parseWasmMemory(bytes: Uint8Array): {
  initialPages: number;
  maxPages: number | null;
} {
  let p = 8;
  while (p < bytes.length) {
    const id = bytes[p++] as number;
    const [secLen, nextP] = readLebU32(bytes, p);
    p = nextP;
    const end = p + secLen;
    if (id === 5) {
      const [count, cP] = readLebU32(bytes, p);
      let mp = cP;
      if (count > 0) {
        const flags = bytes[mp++] as number;
        const [minP, p1] = readLebU32(bytes, mp);
        mp = p1;
        let maxP: number | null = null;
        if ((flags & 1) !== 0) {
          const [m] = readLebU32(bytes, mp);
          maxP = m;
        }
        return { initialPages: minP, maxPages: maxP };
      }
      return { initialPages: 0, maxPages: null };
    }
    p = end;
  }
  return { initialPages: 0, maxPages: null };
}

const SRC_ROOT = import.meta.dirname;
const EXPECTED_RENDER_WASM_COUNT = findWasmFiles(SRC_ROOT).length;
const RING: RingSpec = skyPresetById('tuned').spec;
const VIEW = emptyViewState();
VIEW.ts0 = 64;
VIEW.s = 12;
VIEW.u = 120;
VIEW.h = 35;
VIEW.yaw = 0.25;
VIEW.pitch = -0.05;
VIEW.fovRad = 1.15;
VIEW.timeS = 32_000;

let sink = 0;

test(`render-wasm-residency: complete ${EXPECTED_RENDER_WASM_COUNT}/${EXPECTED_RENDER_WASM_COUNT} .wasm LEB128 memory, SIMD & cold compile+instantiate audit`, async ({
  bench,
}) => {
  const files = findWasmFiles(SRC_ROOT).sort();
  expect(files).toHaveLength(EXPECTED_RENDER_WASM_COUNT);
  expect(files.length).toBeGreaterThanOrEqual(30);

  // Warm V8 WASM engine once with 8-byte empty module.
  new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));

  const rows: RenderWasmAuditRow[] = [];
  const binaries: { relPath: string; bytes: Uint8Array<ArrayBuffer> }[] = [];

  for (const file of files) {
    const relPath = relative(SRC_ROOT, file);
    const raw = readFileSync(file);
    const bytes = new Uint8Array(new ArrayBuffer(raw.byteLength));
    bytes.set(raw);
    binaries.push({ relPath, bytes });

    const { initialPages, maxPages } = parseWasmMemory(bytes);
    const watPath = file.replace(/\.wasm$/, '.wat');
    let watSrc = '';
    try {
      watSrc = readFileSync(watPath, 'utf8');
    } catch {
      watSrc = '';
    }
    const simd = /\bv128\b/.test(watSrc);
    const memoryGrow = /\bmemory\.grow\b/.test(watSrc);

    const t0 = performance.now();
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const coldCompileInstMs = performance.now() - t0;
    sink += Object.keys(inst.exports).length;

    rows.push({
      relPath,
      rawBytes: bytes.byteLength,
      initialPages,
      maxPages,
      unbounded: initialPages > 0 && maxPages === null,
      simd,
      memoryGrow,
      coldCompileInstMs,
    });
  }

  const totalBytes = rows.reduce((s, x) => s + x.rawBytes, 0);
  const totalPages = rows.reduce((s, x) => s + x.initialPages, 0);
  const unboundedCount = rows.filter((x) => x.unbounded).length;
  const simdCount = rows.filter((x) => x.simd).length;
  const growCount = rows.filter((x) => x.memoryGrow).length;
  expect(totalPages).toBeGreaterThan(0);
  expect(unboundedCount).toBe(0);
  expect(simdCount).toBeGreaterThanOrEqual(5);

  const precompiled = binaries.map((b) => new WebAssembly.Module(b.bytes));
  const compileLabel = `compile+instantiate all ${files.length} render .wasm kernels`;
  const instantiateLabel = `instantiate-only all ${files.length} precompiled kernels`;

  const r = await bench.compare(
    bench(compileLabel, () => {
      let acc = 0;
      for (let i = 0; i < binaries.length; i++) {
        const b = binaries[i];
        if (!b) continue;
        const m = new WebAssembly.Module(b.bytes);
        const inst = new WebAssembly.Instance(m);
        acc += Object.keys(inst.exports).length;
      }
      sink += acc;
    }),
    bench(instantiateLabel, () => {
      let acc = 0;
      for (let i = 0; i < precompiled.length; i++) {
        const m = precompiled[i];
        if (!m) continue;
        const inst = new WebAssembly.Instance(m);
        acc += Object.keys(inst.exports).length;
      }
      sink += acc;
    }),
    { time: 80, warmupTime: 25, iterations: 5 },
  );

  const allColdMs = r.get(compileLabel).latency.mean;
  const instOnlyMs = r.get(instantiateLabel).latency.mean;
  const topHeavy = [...rows]
    .sort((a, b) => b.initialPages - a.initialPages)
    .slice(0, 8)
    .map(
      (x) =>
        `${x.relPath.replace('/wasm/', '/')}=${x.rawBytes}B/${x.initialPages}pg(${x.maxPages ?? 'unb'})`,
    )
    .join(', ');
  console.log(
    `[render-${files.length}-wasm] count=${rows.length} raw=${(totalBytes / 1024).toFixed(1)}KiB pages=${totalPages} (${((totalPages * 64) / 1024).toFixed(2)}MiB total) unbounded=${unboundedCount} simd=${simdCount} memGrow=${growCount} allCold=${allColdMs.toFixed(3)}ms instOnly=${instOnlyMs.toFixed(3)}ms | top8: ${topHeavy}`,
  );
  expect(Number.isFinite(sink)).toBe(true);
});

test('render-ambient: canopy-spores, canyon-swifts, cloud-virga, migration-flocks & rim-wall-plumes pure-TS vs WASM', async ({
  bench,
}) => {
  const sporesScratch = createCanopySporesScratch();
  const swiftsScratch = createCanyonSwiftsScratch();
  const virgaOut = new Float32Array(CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS);
  const flocksOut = new Float32Array(
    MIGRATION_FLOCKS_MAX_INSTANCES * MIGRATION_FLOCKS_INSTANCE_FLOATS,
  );
  const flocksScratch = createMigrationFlocksScratch();
  const flocksRes = createMigrationFlocksPackResult();
  const plumesOut = new Float32Array(
    RIM_WALL_PLUMES_MAX_INSTANCES * RIM_WALL_PLUMES_INSTANCE_FLOATS,
  );
  const plumesScratch = createRimWallPlumesScratch();
  const plumesRes = createRimWallPlumesPackResult();

  const sporeView: CanopySporesViewInput = {
    ts0: VIEW.ts0,
    s: VIEW.s,
    u: VIEW.u,
    h: VIEW.h,
    yaw: VIEW.yaw,
    pitch: VIEW.pitch,
    fovRad: VIEW.fovRad,
  };
  const sporeSampler = (_ring: RingSpec, ts0: number, sOff: number, uM: number): number =>
    45 + Math.sin((ts0 * 64 + sOff) * 0.01) * 18 + Math.cos(uM * 0.01) * 12;

  const camAbsS = VIEW.ts0 * 64 + VIEW.s;
  const runFlocks = (wasmEnabled: boolean): void => {
    try {
      setMigrationFlocksWasmEnabled(wasmEnabled);
      packMigrationFlocksInto(
        flocksOut,
        flocksScratch,
        flocksRes,
        RING,
        camAbsS,
        VIEW.u,
        VIEW.h,
        VIEW.yaw,
        VIEW.pitch,
        VIEW.fovRad,
        16 / 9,
        120,
        null,
        true,
      );
      sink += flocksRes.visibleCount;
    } finally {
      setMigrationFlocksWasmEnabled(true);
    }
  };

  const runPlumes = (forceTs: boolean): void => {
    try {
      setForceRimWallPlumesTsFallback(forceTs);
      packRimWallPlumesInto(
        plumesOut,
        plumesScratch,
        plumesRes,
        RING,
        camAbsS,
        RING.widthM * 0.495,
        350,
        0,
        0,
        VIEW.fovRad,
        16 / 9,
        true,
      );
      sink += plumesRes.visibleCount;
    } finally {
      setForceRimWallPlumesTsFallback(false);
    }
  };

  const r = await bench.compare(
    bench('canopySpores (TS)', () => {
      sink += packCanopySporesIntoTs(
        RING,
        sporeView,
        12.5,
        1280,
        720,
        true,
        false,
        true,
        sporeSampler,
        null,
        sporesScratch,
        false,
      ).sporeCount;
    }),
    bench('canopySpores (WASM)', () => {
      sink += packCanopySporesInto(
        RING,
        sporeView,
        12.5,
        1280,
        720,
        true,
        false,
        true,
        sporeSampler,
        null,
        sporesScratch,
        false,
      ).sporeCount;
    }),
    bench('canyonSwifts (TS)', () => {
      sink += packCanyonSwiftsIntoTs(
        RING,
        camAbsS,
        VIEW.u,
        VIEW.h,
        'high',
        true,
        swiftsScratch,
      ).visibleCount;
    }),
    bench('canyonSwifts (WASM)', () => {
      sink += packCanyonSwiftsInto(
        RING,
        camAbsS,
        VIEW.u,
        VIEW.h,
        'high',
        true,
        swiftsScratch,
      ).visibleCount;
    }),
    bench('cloudVirga (TS)', () => {
      sink += packCloudVirgaIntoTs(RING, VIEW, virgaOut);
    }),
    bench('cloudVirga (WASM)', () => {
      sink += packCloudVirgaInto(RING, VIEW, virgaOut);
    }),
    bench('migrationFlocks (TS)', () => runFlocks(false)),
    bench('migrationFlocks (WASM)', () => runFlocks(true)),
    bench('rimWallPlumes (TS)', () => runPlumes(true)),
    bench('rimWallPlumes (WASM)', () => runPlumes(false)),
    { time: 80, warmupTime: 25, iterations: 6 },
  );

  for (const label of [
    'canopySpores',
    'canyonSwifts',
    'cloudVirga',
    'migrationFlocks',
    'rimWallPlumes',
  ] as const) {
    const tsMs = r.get(`${label} (TS)`).latency.mean;
    const wMs = r.get(`${label} (WASM)`).latency.mean;
    console.log(
      `[render-ambient] ${label.padEnd(17)} ts=${(tsMs * 1e3).toFixed(2)}us wasm=${(wMs * 1e3).toFixed(2)}us speedup=${(tsMs / wMs).toFixed(2)}x`,
    );
  }
  expect(Number.isFinite(sink)).toBe(true);
});
