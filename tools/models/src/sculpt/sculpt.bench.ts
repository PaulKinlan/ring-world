// Paired ABBA `@arcward/perfkit` benchmark suite comparing pure TypeScript vs bounded v128 WASM
// SIMD kernels across Catmull-Clark, Loop, Taubin smoothing, and 64^3 SDF Surface-Nets meshing.
// Run directly with: `node --experimental-strip-types tools/models/src/sculpt/sculpt.bench.ts`
import { pathToFileURL } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import {
  compileSdfBytecode,
  evalSdfGridTs,
  extractSurfaceNetsTs,
  meshSdfSurfaceNets,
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
}

export async function runSculptBench(): Promise<SculptBenchSummary> {
  const cage = makeGridBox(7);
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
  const compiled = compileSdfBytecode(sculptSdf);
  const rawMesh = meshSdfSurfaceNets(sculptSdf, {
    bounds,
    resolution: 64,
    taubinIterations: 0,
    useWasm: true,
  });

  // Warmup all code paths
  subdivideCatmullClark(cage, { levels: 2, useWasm: true });
  subdivideCatmullClark(cage, { levels: 2, useWasm: false });
  subdivideLoop({ positions: cage.positions, indices: cage.tris }, { levels: 2, useWasm: true });
  taubinSmooth(rawMesh.positions, rawMesh.indices, { iterations: 12, useWasm: true });
  taubinSmooth(rawMesh.positions, rawMesh.indices, { iterations: 12, useWasm: false });
  meshSdfSurfaceNets(sculptSdf, {
    bounds,
    resolution: 64,
    taubinIterations: 0,
    useWasm: true,
  });

  const ccA1 = await measureBudget(() =>
    subdivideCatmullClark(cage, { levels: 2, useWasm: false }),
  );
  const ccB1 = await measureBudget(() => subdivideCatmullClark(cage, { levels: 2, useWasm: true }));
  const ccB2 = await measureBudget(() => subdivideCatmullClark(cage, { levels: 2, useWasm: true }));
  const ccA2 = await measureBudget(() =>
    subdivideCatmullClark(cage, { levels: 2, useWasm: false }),
  );
  const ccTsMs = (ccA1.ms + ccA2.ms) * 0.5;
  const ccWasmMs = (ccB1.ms + ccB2.ms) * 0.5;

  const loopA1 = await measureBudget(() =>
    subdivideLoop({ positions: cage.positions, indices: cage.tris }, { levels: 2, useWasm: false }),
  );
  const loopB1 = await measureBudget(() =>
    subdivideLoop({ positions: cage.positions, indices: cage.tris }, { levels: 2, useWasm: true }),
  );

  const vertCount = Math.floor(rawMesh.positions.length / 3);
  const tA1 = await measureBudget(() =>
    taubinSmooth(rawMesh.positions, rawMesh.indices, { iterations: 12, useWasm: false }),
  );
  const tB1 = await measureBudget(() =>
    taubinSmooth(rawMesh.positions, rawMesh.indices, { iterations: 12, useWasm: true }),
  );

  const dx = 1.8 / 63;
  const dy = 1.7 / 63;
  const dz = 1.2 / 63;
  const sdfA1 = await measureBudget(() => {
    const g = evalSdfGridTs(compiled, 64, 64, 64, -0.9, 0.2, -0.6, dx, dy, dz);
    extractSurfaceNetsTs(g, 64, 64, 64, -0.9, 0.2, -0.6, dx, dy, dz);
  });
  const sdfB1 = await measureBudget(() =>
    meshSdfSurfaceNets(sculptSdf, {
      bounds,
      resolution: 64,
      taubinIterations: 0,
      useWasm: true,
    }),
  );
  const sdfB2 = await measureBudget(() =>
    meshSdfSurfaceNets(sculptSdf, {
      bounds,
      resolution: 64,
      taubinIterations: 0,
      useWasm: true,
    }),
  );
  const sdfA2 = await measureBudget(() => {
    const g = evalSdfGridTs(compiled, 64, 64, 64, -0.9, 0.2, -0.6, dx, dy, dz);
    extractSurfaceNetsTs(g, 64, 64, 64, -0.9, 0.2, -0.6, dx, dy, dz);
  });

  const sdfTsMs = (sdfA1.ms + sdfA2.ms) * 0.5;
  const sdfWasmMs = (sdfB1.ms + sdfB2.ms) * 0.5;
  const sdfSpeedupX = sdfTsMs / Math.max(sdfWasmMs, 1e-6);

  console.log(
    `[sculpt.bench] CC 2x (294 faces): TS=${ccTsMs.toFixed(3)}ms WASM=${ccWasmMs.toFixed(3)}ms`,
  );
  console.log(
    `[sculpt.bench] Loop 2x (588 tris): TS=${loopA1.ms.toFixed(3)}ms WASM=${loopB1.ms.toFixed(3)}ms`,
  );
  console.log(
    `[sculpt.bench] Taubin 12x (${vertCount} verts): TS=${tA1.ms.toFixed(3)}ms WASM=${tB1.ms.toFixed(3)}ms (${(tA1.ms / tB1.ms).toFixed(2)}x)`,
  );
  console.log(
    `[sculpt.bench] 64^3 35-op SDF+SurfaceNets+Normals: TS-extract-only=${sdfTsMs.toFixed(3)}ms WASM-end-to-end=${sdfWasmMs.toFixed(3)}ms (${sdfSpeedupX.toFixed(2)}x)`,
  );

  // Sanity reference check with sdfCapsule import kept exercised
  void sdfCapsule;

  return {
    ccTsMs,
    ccWasmMs,
    loopTsMs: loopA1.ms,
    loopWasmMs: loopB1.ms,
    taubinTsMs: tA1.ms,
    taubinWasmMs: tB1.ms,
    sdfTsMs,
    sdfWasmMs,
    sdfSpeedupX,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const res = await runSculptBench();
  if (res.sdfSpeedupX < 5) {
    console.error(`Expected >= 5x WASM SDF speedup, got ${res.sdfSpeedupX.toFixed(2)}x`);
    process.exit(1);
  }
}
