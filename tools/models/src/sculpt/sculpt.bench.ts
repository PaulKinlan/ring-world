// Paired ABBA `@arcward/perfkit` logic benchmark suite comparing pure TypeScript vs bounded v128
// WASM SIMD kernels across Catmull-Clark, Loop, Taubin smoothing, and 64^3 SDF Surface-Nets meshing.
// Emits standard `LOGIC_BENCH_JSON:` `LogicBenchReport` lines for `@arcward/tool-bench` (`bench:logic`).
// Run directly with: `node tools/models/src/sculpt/sculpt.bench.ts`
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { defineLogicBench, type LogicBenchReport, runLogicBench } from '@arcward/perfkit';
import {
  decodeSculptWasmBase64,
  meshSdfSurfaceNets,
  SCULPT_SDF_NETS_WASM_B64,
  SCULPT_SUBD_TAUBIN_WASM_B64,
  SDF_NETS_MIN_PAGES,
  SUBD_TAUBIN_MIN_PAGES,
  sdfCapsule,
  sdfCatmullRomChain,
  sdfRoundBox,
  sdfSmoothUnion,
  sdfSphere,
  subdivideCatmullClark,
  subdivideLoop,
  taubinSmooth,
} from './index.ts';

function makeGridBox(n: number): { positions: Float32Array; faces: number[][]; tris: Uint32Array } {
  const posList: number[] = [];
  const faces: number[][] = [];
  const tris: number[] = [];
  const vertMap = new Map<string, number>();

  const getV = (x: number, y: number, z: number): number => {
    const k = `${x},${y},${z}`;
    let id = vertMap.get(k);
    if (id === undefined) {
      id = posList.length / 3;
      vertMap.set(k, id);
      posList.push(x / n - 0.5, y / n, z / n - 0.5);
    }
    return id;
  };
  const pushQ = (a: number, b: number, c: number, d: number): void => {
    faces.push([a, b, c, d]);
    tris.push(a, b, c, a, c, d);
  };
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      pushQ(getV(a, n, b + 1), getV(a + 1, n, b + 1), getV(a + 1, n, b), getV(a, n, b));
      pushQ(getV(a, 0, b), getV(a + 1, 0, b), getV(a + 1, 0, b + 1), getV(a, 0, b + 1));
      pushQ(getV(a, b, n), getV(a + 1, b, n), getV(a + 1, b + 1, n), getV(a, b + 1, n));
      pushQ(getV(a + 1, b, 0), getV(a, b, 0), getV(a, b + 1, 0), getV(a + 1, b + 1, 0));
      pushQ(getV(n, b, a + 1), getV(n, b, a), getV(n, b + 1, a), getV(n, b + 1, a + 1));
      pushQ(getV(0, b, a), getV(0, b, a + 1), getV(0, b + 1, a + 1), getV(0, b + 1, a));
    }
  }
  return { positions: new Float32Array(posList), faces, tris: new Uint32Array(tris) };
}

export interface SculptBenchSummary {
  readonly ccTsMs: number;
  readonly ccWasmMs: number;
  readonly loopTsMs: number;
  readonly loopWasmMs: number;
  readonly taubinTsMs: number;
  readonly taubinWasmMs: number;
  readonly sdfTsMs: number;
  readonly sdfWasmMs: number;
  readonly sdfSpeedupX: number;
  readonly reports: readonly LogicBenchReport[];
}

function variantP50Ms(report: LogicBenchReport, variantId: string): number {
  const found = report.variants.find((v) => v.id === variantId);
  return found ? found.p50Us / 1000 : 0;
}

export async function runSculptBench(): Promise<SculptBenchSummary> {
  const cage = makeGridBox(7);
  const triCage = { positions: cage.positions, indices: cage.tris };
  // 35-op articulated character SDF (torso, helmet dome, dual tapered Catmull-Rom limbs)
  const sculptSdf = sdfSmoothUnion(
    sdfSmoothUnion(
      sdfRoundBox([0.24, 0.34, 0.16], 0.08, [0, 1.0, 0]),
      sdfSphere(0.2, [0, 1.55, 0]),
      0.05,
    ),
    sdfSmoothUnion(
      sdfCatmullRomChain(
        [
          [-0.25, 1.25, 0],
          [-0.45, 0.95, 0.06],
          [-0.52, 0.65, 0.1],
        ],
        0.09,
        0.06,
        8,
        0.03,
      ),
      sdfCatmullRomChain(
        [
          [0.25, 1.25, 0],
          [0.45, 0.95, 0.06],
          [0.52, 0.65, 0.1],
        ],
        0.09,
        0.06,
        8,
        0.03,
      ),
      0.04,
    ),
    0.04,
  );
  const bounds = { min: [-0.9, 0.2, -0.6] as const, max: [0.9, 1.9, 0.6] as const };
  const rawMesh = meshSdfSurfaceNets(sculptSdf, {
    bounds,
    resolution: 64,
    taubinIterations: 0,
    useWasm: true,
  });
  const vertCount = Math.floor(rawMesh.positions.length / 3);

  const subdLifecycle = {
    wireBytesGz: gzipSync(decodeSculptWasmBase64(SCULPT_SUBD_TAUBIN_WASM_B64)).byteLength,
    linearMemPages: SUBD_TAUBIN_MIN_PAGES,
  };
  const sdfLifecycle = {
    wireBytesGz: gzipSync(decodeSculptWasmBase64(SCULPT_SDF_NETS_WASM_B64)).byteLength,
    linearMemPages: SDF_NETS_MIN_PAGES,
  };

  const ccReport = await runLogicBench(
    defineLogicBench({
      id: 'sculpt-cc-2x',
      domain: 'models',
      label: 'sculpt/catmull-clark 2x (294 faces)',
      referenceVariantId: 'pure-ts',
      parity: { mode: 'max-abs-diff', maxAbsDiff: 1e-4 },
      input: cage,
      cycles: 5,
      warmupCycles: 1,
      variants: [
        {
          id: 'pure-ts',
          kind: 'pure-ts',
          run: (input) => subdivideCatmullClark(input, { levels: 2, useWasm: false }),
          parityRun: (input) => {
            const m = subdivideCatmullClark(input, { levels: 2, useWasm: false });
            return { positions: m.positions, indices: m.indices };
          },
        },
        {
          id: 'wasm-v128-simd',
          kind: 'wasm-v128-simd',
          lifecycle: subdLifecycle,
          run: (input) => subdivideCatmullClark(input, { levels: 2, useWasm: true }),
          parityRun: (input) => {
            const m = subdivideCatmullClark(input, { levels: 2, useWasm: true });
            return { positions: m.positions, indices: m.indices };
          },
        },
      ],
    }),
  );

  const loopReport = await runLogicBench(
    defineLogicBench({
      id: 'sculpt-loop-2x',
      domain: 'models',
      label: 'sculpt/loop 2x (588 tris)',
      referenceVariantId: 'pure-ts',
      parity: { mode: 'max-abs-diff', maxAbsDiff: 1e-4 },
      input: triCage,
      cycles: 5,
      warmupCycles: 1,
      variants: [
        {
          id: 'pure-ts',
          kind: 'pure-ts',
          run: (input) => subdivideLoop(input, { levels: 2, useWasm: false }),
          parityRun: (input) => {
            const m = subdivideLoop(input, { levels: 2, useWasm: false });
            return { positions: m.positions, indices: m.indices };
          },
        },
        {
          id: 'wasm-v128-simd',
          kind: 'wasm-v128-simd',
          lifecycle: subdLifecycle,
          run: (input) => subdivideLoop(input, { levels: 2, useWasm: true }),
          parityRun: (input) => {
            const m = subdivideLoop(input, { levels: 2, useWasm: true });
            return { positions: m.positions, indices: m.indices };
          },
        },
      ],
    }),
  );

  const taubinReport = await runLogicBench(
    defineLogicBench({
      id: 'sculpt-taubin-12x',
      domain: 'models',
      label: `sculpt/taubin 12x (${vertCount} verts)`,
      referenceVariantId: 'pure-ts',
      parity: { mode: 'max-abs-diff', maxAbsDiff: 1e-4 },
      input: rawMesh,
      cycles: 5,
      warmupCycles: 1,
      variants: [
        {
          id: 'pure-ts',
          kind: 'pure-ts',
          run: (input) =>
            taubinSmooth(input.positions, input.indices, { iterations: 12, useWasm: false }),
        },
        {
          id: 'wasm-v128-simd',
          kind: 'wasm-v128-simd',
          lifecycle: subdLifecycle,
          run: (input) =>
            taubinSmooth(input.positions, input.indices, { iterations: 12, useWasm: true }),
        },
      ],
    }),
  );

  const sdfReport = await runLogicBench(
    defineLogicBench({
      id: 'sculpt-sdf-64',
      domain: 'models',
      label: 'sculpt/sdf-surface-nets 64^3 (35-op)',
      referenceVariantId: 'pure-ts',
      parity: { mode: 'max-abs-diff', maxAbsDiff: 1e-4 },
      input: sculptSdf,
      cycles: 3,
      warmupCycles: 1,
      variants: [
        {
          id: 'pure-ts',
          kind: 'pure-ts',
          run: (input) =>
            meshSdfSurfaceNets(input, {
              bounds,
              resolution: 64,
              taubinIterations: 0,
              useWasm: false,
            }),
          parityRun: (input) => {
            const m = meshSdfSurfaceNets(input, {
              bounds,
              resolution: 64,
              taubinIterations: 0,
              useWasm: false,
            });
            return { positions: m.positions, indices: m.indices };
          },
        },
        {
          id: 'wasm-v128-simd',
          kind: 'wasm-v128-simd',
          lifecycle: sdfLifecycle,
          run: (input) =>
            meshSdfSurfaceNets(input, {
              bounds,
              resolution: 64,
              taubinIterations: 0,
              useWasm: true,
            }),
          parityRun: (input) => {
            const m = meshSdfSurfaceNets(input, {
              bounds,
              resolution: 64,
              taubinIterations: 0,
              useWasm: true,
            });
            return { positions: m.positions, indices: m.indices };
          },
        },
      ],
    }),
  );

  const reports: readonly LogicBenchReport[] = [ccReport, loopReport, taubinReport, sdfReport];
  for (const report of reports) {
    console.log(`LOGIC_BENCH_JSON:${JSON.stringify(report)}`);
  }

  const ccTsMs = variantP50Ms(ccReport, 'pure-ts');
  const ccWasmMs = variantP50Ms(ccReport, 'wasm-v128-simd');
  const loopTsMs = variantP50Ms(loopReport, 'pure-ts');
  const loopWasmMs = variantP50Ms(loopReport, 'wasm-v128-simd');
  const taubinTsMs = variantP50Ms(taubinReport, 'pure-ts');
  const taubinWasmMs = variantP50Ms(taubinReport, 'wasm-v128-simd');
  const sdfTsMs = variantP50Ms(sdfReport, 'pure-ts');
  const sdfWasmMs = variantP50Ms(sdfReport, 'wasm-v128-simd');
  const sdfSpeedupX = sdfTsMs / Math.max(sdfWasmMs, 1e-6);

  console.log(
    `[sculpt.bench] CC 2x (294 faces): TS=${ccTsMs.toFixed(3)}ms WASM=${ccWasmMs.toFixed(3)}ms`,
  );
  console.log(
    `[sculpt.bench] Loop 2x (588 tris): TS=${loopTsMs.toFixed(3)}ms WASM=${loopWasmMs.toFixed(3)}ms`,
  );
  console.log(
    `[sculpt.bench] Taubin 12x (${vertCount} verts): TS=${taubinTsMs.toFixed(3)}ms WASM=${taubinWasmMs.toFixed(3)}ms (${(taubinTsMs / Math.max(taubinWasmMs, 1e-6)).toFixed(2)}x)`,
  );
  console.log(
    `[sculpt.bench] 64^3 35-op SDF+SurfaceNets+Normals: TS=${sdfTsMs.toFixed(3)}ms WASM=${sdfWasmMs.toFixed(3)}ms (${sdfSpeedupX.toFixed(2)}x)`,
  );

  // Sanity reference check with sdfCapsule import kept exercised
  void sdfCapsule;

  return {
    ccTsMs,
    ccWasmMs,
    loopTsMs,
    loopWasmMs,
    taubinTsMs,
    taubinWasmMs,
    sdfTsMs,
    sdfWasmMs,
    sdfSpeedupX,
    reports,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const res = await runSculptBench();
  if (res.sdfSpeedupX < 5) {
    console.error(`Expected >= 5x WASM SDF speedup, got ${res.sdfSpeedupX.toFixed(2)}x`);
    process.exit(1);
  }
}
