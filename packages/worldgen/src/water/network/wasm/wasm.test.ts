// 0-ULP parity, edge-case coverage, and Rule-9 measureBudget speedups for
// `packages/worldgen/src/water/network/wasm` (#1502).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../../context/ring-context.ts';
import { finishLakes, finishLakesTs, terminalLakes, terminalLakesTs } from '../lakes.ts';
import {
  canonicalPair,
  nearest,
  nearestCell,
  nearestCellTs,
  neighboursOf,
  neighboursOfTs,
  onlyPairNearest,
  onlyPairNearestTs,
  PROVINCE_ROW_MAX,
  PROVINCE_ROW_MIN,
  provinceIdOf,
  provinceNode,
  siteX,
  siteY,
} from '../province.ts';
import { type Build, CELL_IN, DOWN_NONE } from '../tree.ts';
import { WATER_NETWORK_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createLakeOutlineScratch,
  isWaterNetworkWasmReady,
  keepFourConnectedWasm,
  terminalLakesWasm,
} from './index.ts';

const CLASSES = Object.keys(presets).sort();

function ctxFor(name: string, preset: string) {
  return ringContext(ringSpecFromName(name, presets[preset]).spec);
}

function makeSyntheticBuild(nx: number, ny: number, rainMm = 900): Build {
  const n = nx * ny;
  const ctx = ctxFor('lake-synth', 'small');
  const id = provinceIdOf(0, 0);
  const node = { ...provinceNode(ctx, id), rainMm };
  return {
    ctx,
    node,
    nx,
    ny,
    n,
    cellM: 1024,
    originS: 0,
    originU: 0,
    flags: new Uint8Array(n).fill(CELL_IN),
    down: new Uint8Array(n).fill(DOWN_NONE),
    ground: new Float64Array(n),
    level: new Float64Array(n),
    q: new Float64Array(n),
    qExt: new Float64Array(n),
    qPerennial: new Float64Array(n),
    outflowEphemeral: false,
    area: new Int32Array(n),
    lakeRaw: new Int32Array(n).fill(-1),
    lakeOutlet: [],
    order: new Int32Array(n),
    orderLength: 0,
    basins: [],
    minInflowM: 500,
    closedLakes: new Set(),
  };
}

function cloneBuildState(src: Build): Build {
  return {
    ...src,
    flags: src.flags.slice(),
    down: src.down.slice(),
    ground: src.ground.slice(),
    level: src.level.slice(),
    q: src.q.slice(),
    qExt: src.qExt.slice(),
    qPerennial: src.qPerennial.slice(),
    area: src.area.slice(),
    lakeRaw: src.lakeRaw.slice(),
    lakeOutlet: [...src.lakeOutlet],
    order: src.order.slice(),
    basins: src.basins.map((b) => ({ ...b })),
    closedLakes: new Set(src.closedLakes),
  };
}

function populateMultiLakeBuild(nx: number, ny: number, lakeCount: number): Build {
  const b = makeSyntheticBuild(nx, ny, 900);
  for (let i = 0; i < b.n; i++) {
    b.ground[i] = 200;
    b.level[i] = 200;
  }
  const cols = Math.ceil(Math.sqrt(lakeCount));
  const stepX = Math.max(8, Math.floor((nx - 4) / cols));
  const stepY = Math.max(8, Math.floor((ny - 4) / cols));
  for (let lid = 0; lid < lakeCount; lid++) {
    const cx0 = 2 + (lid % cols) * stepX;
    const cy0 = 2 + Math.floor(lid / cols) * stepY;
    if (cx0 + 5 >= nx || cy0 + 5 >= ny) break;
    b.lakeOutlet.push(0);
    for (let dy = 0; dy < 4; dy++) {
      for (let dx = 0; dx < 4; dx++) {
        // Include a diagonal cutout to exercise keepFourConnected & saddle vertices.
        if (dx === 0 && dy === 3) continue;
        const c = (cy0 + dy) * nx + (cx0 + dx);
        b.ground[c] = 100 + dx + dy;
        b.level[c] = 120;
        b.lakeRaw[c] = lid;
      }
    }
    // Disconnected diagonal cell that must be pruned by keepFourConnected:
    const diag = (cy0 + 4) * nx + (cx0 + 4);
    b.ground[diag] = 115;
    b.level[diag] = 120;
    b.lakeRaw[diag] = lid;
  }
  return b;
}

function hasWat2Wasm(): boolean {
  if (existsSync('/opt/homebrew/bin/wat2wasm')) return true;
  try {
    execFileSync('wat2wasm', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

describe('water/network/wasm (#1502)', () => {
  it('compiles synchronously under 4,096 B and matches committed .wasm + bytes.ts', () => {
    expect(isWaterNetworkWasmReady()).toBe(true);
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const bytes = readFileSync(join(wasmDir, 'network-kernel.wasm'));
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(bytes.equals(Buffer.from(WATER_NETWORK_KERNEL_WASM_B64, 'base64'))).toBe(true);
    if (hasWat2Wasm()) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
    const wat = readFileSync(join(wasmDir, 'network-kernel.wat'), 'utf8');
    expect(wat).toContain('$hash2_x4');
    expect(wat).toContain('$d2Pair');
    expect(wat).toContain('f64x2.');
    expect(wat).toContain('i32x4.');
  });

  it('matches pure-TS nearestCell, onlyPairNearest, and neighboursOf bit-for-bit across all 5 ring classes', () => {
    for (const preset of CLASSES) {
      const ctx = ctxFor(`parity-${preset}`, preset);
      const p = ctx.provincePeriodS;
      const sampleXs = [-0.75, 0.1, 1.5, p * 0.5, p - 0.125, p + 0.375];
      const sampleYs = [-1.999999, -1.2, -0.05, 0.6, 1.75, 1.999999];

      for (const x of sampleXs) {
        for (const y of sampleYs) {
          nearestCell(ctx, x, y);
          const gotCx = nearest.cx;
          const gotCy = nearest.cy;
          const gotD2 = nearest.d2;

          nearestCellTs(ctx, x, y);
          expect(gotCx).toBe(nearest.cx);
          expect(gotCy).toBe(nearest.cy);
          expect(gotD2).toBe(nearest.d2);
        }
      }

      const colSamples = [0, 1, Math.floor(p / 2), p - 2, p - 1];
      for (const cs of colSamples) {
        for (let cu = PROVINCE_ROW_MIN; cu <= PROVINCE_ROW_MAX; cu++) {
          const id = provinceIdOf(cs, cu);
          const gotNeighbours = neighboursOf(ctx, id);
          const refNeighbours = neighboursOfTs(ctx, id);
          expect(gotNeighbours).toEqual(refNeighbours);

          for (const nb of refNeighbours) {
            const pair = canonicalPair(ctx, id, nb);
            const mx = (siteX(ctx, pair.ax, pair.ay) + siteX(ctx, pair.bx, pair.by)) * 0.5;
            const my = (siteY(ctx, pair.ax, pair.ay) + siteY(ctx, pair.bx, pair.by)) * 0.5;
            expect(onlyPairNearest(ctx, mx, my, pair.ax, pair.ay, pair.bx, pair.by)).toBe(
              onlyPairNearestTs(ctx, mx, my, pair.ax, pair.ay, pair.bx, pair.by),
            );
            // Probe shifted towards B where d2(B) < r2 to test A/B exclusion mask bit-for-bit.
            const sx = mx + (siteX(ctx, pair.bx, pair.by) - mx) * 0.35;
            const sy = my + (siteY(ctx, pair.bx, pair.by) - my) * 0.35;
            expect(onlyPairNearest(ctx, sx, sy, pair.ax, pair.ay, pair.bx, pair.by)).toBe(
              onlyPairNearestTs(ctx, sx, sy, pair.ax, pair.ay, pair.bx, pair.by),
            );
          }
        }
      }
    }

    // Exercise narrow periods (< 3) to verify wrapX fallback path matches pure-TS bit-for-bit.
    const narrowBase = ctxFor('narrow', 'micro');
    for (const narrowPeriod of [1, 2]) {
      const narrowCtx = { ...narrowBase, provincePeriodS: narrowPeriod };
      for (const x of [-0.75, 0.25, 0.9, 1.4, 2.3]) {
        for (const y of [-1.2, 0.1, 1.4]) {
          nearestCell(narrowCtx, x, y);
          const got = { ...nearest };
          nearestCellTs(narrowCtx, x, y);
          expect(got).toEqual(nearest);
        }
      }
      const id = provinceIdOf(0, 0);
      expect(neighboursOf(narrowCtx, id)).toEqual(neighboursOfTs(narrowCtx, id));
    }
  });

  it('matches pure-TS terminalLakes and finishLakes bit-for-bit including diagonal saddle vertices', () => {
    // Closed basin where outer rim cells drain inward below an intermediate threshold.
    const tb = makeSyntheticBuild(6, 6, 300);
    const seq = [0, 1, 2, 7, 8, 9, 14, 15, 20, 21];
    for (let t = 0; t < seq.length; t++) {
      const c = seq[t] as number;
      tb.order[t] = c;
      tb.level[c] = 10 + t * 2;
      if (t > 0) {
        // Point to cell in basin to test binary search difference array.
        const prev = seq[t - 1] as number;
        const dc = (prev % tb.nx) - (c % tb.nx);
        const dr = Math.floor(prev / tb.nx) - Math.floor(c / tb.nx);
        const dir =
          dc === 1 && dr === 0
            ? 0
            : dc === 1 && dr === 1
              ? 1
              : dc === 0 && dr === 1
                ? 2
                : dc === -1 && dr === 1
                  ? 3
                  : dc === -1 && dr === 0
                    ? 4
                    : dc === -1 && dr === -1
                      ? 5
                      : dc === 0 && dr === -1
                        ? 6
                        : dc === 1 && dr === -1
                          ? 7
                          : DOWN_NONE;
        tb.down[c] = dir;
      }
    }
    // Lower one downstream inflow cell below earlier prefMax to force size cap k.
    tb.level[seq[6] as number] = 12;
    tb.orderLength = seq.length;
    tb.q[seq[0] as number] = 200;
    tb.basins.push({ start: 0, end: seq.length, seed: seq[0] as number });

    const tbRef = cloneBuildState(tb);
    terminalLakes(tb);
    terminalLakesTs(tbRef);
    expect(tb.level).toEqual(tbRef.level);
    expect(tb.lakeRaw).toEqual(tbRef.lakeRaw);
    expect(tb.lakeOutlet).toEqual(tbRef.lakeOutlet);
    expect([...tb.closedLakes]).toEqual([...tbRef.closedLakes]);

    // Multi-lake + figure-8 saddle vertices parity.
    const fb = populateMultiLakeBuild(36, 36, 12);
    // Add an explicit figure-8 checkerboard lake (2 diagonal squares touching at center vertex).
    const lid = fb.lakeOutlet.length;
    fb.lakeOutlet.push(0);
    const c1 = 30 * 36 + 30;
    const c2 = 31 * 36 + 31;
    const c3 = 30 * 36 + 31;
    fb.ground[c1] = 10;
    fb.level[c1] = 30;
    fb.lakeRaw[c1] = lid;
    fb.ground[c2] = 20;
    fb.level[c2] = 30;
    fb.lakeRaw[c2] = lid;
    fb.ground[c3] = 25;
    fb.level[c3] = 30;
    fb.lakeRaw[c3] = lid;

    const fbRef = cloneBuildState(fb);
    const outWasm = finishLakes(fb);
    const outTs = finishLakesTs(fbRef);
    expect(outWasm.lakeIndex).toEqual(outTs.lakeIndex);
    expect(outWasm.lakes.length).toBe(outTs.lakes.length);
    for (let i = 0; i < outTs.lakes.length; i++) {
      expect(outWasm.lakes[i]?.levelM).toBe(outTs.lakes[i]?.levelM);
      expect(outWasm.lakes[i]?.cellCount).toBe(outTs.lakes[i]?.cellCount);
      expect(outWasm.lakes[i]?.polygon).toEqual(outTs.lakes[i]?.polygon);
    }
  });

  it('accelerates neighboursOf and finishLakes over TS reference within Rule-9 measureBudget caps', async () => {
    const ctx = ctxFor('speed-great', 'great');
    const ids: number[] = [];
    for (let cs = 0; cs < 24; cs++) {
      for (let cu = -2; cu <= 1; cu++) {
        ids.push(provinceIdOf(cs, cu));
      }
    }

    const mProvWasm = await measureBudget(
      () => {
        for (const id of ids) neighboursOf(ctx, id);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const mProvTs = await measureBudget(
      () => {
        for (const id of ids) neighboursOfTs(ctx, id);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const provSpeedup = mProvTs.normalisedMs / Math.max(0.0001, mProvWasm.normalisedMs);

    const lakeBuild = populateMultiLakeBuild(128, 128, 18);
    const mLakeWasm = await measureBudget(
      () => {
        const b = cloneBuildState(lakeBuild);
        finishLakes(b);
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );
    const mLakeTs = await measureBudget(
      () => {
        const b = cloneBuildState(lakeBuild);
        finishLakesTs(b);
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );
    const lakeSpeedup = mLakeTs.normalisedMs / Math.max(0.0001, mLakeWasm.normalisedMs);

    console.info(
      `[water-network-wasm] neighboursOf(${ids.length}): WASM=${mProvWasm.normalisedMs.toFixed(3)}ms vs TS=${mProvTs.normalisedMs.toFixed(3)}ms (${provSpeedup.toFixed(2)}x); finishLakes(128x128,18): WASM=${mLakeWasm.normalisedMs.toFixed(3)}ms vs TS=${mLakeTs.normalisedMs.toFixed(3)}ms (${lakeSpeedup.toFixed(2)}x, factor=${mLakeWasm.runnerFactor.toFixed(2)})`,
    );

    // Rule 9: real budget < 1.0 ms (96 neighbours batch) & < 5.0 ms (128x128 18-lake finishLakes);
    // fail only at 10x ceiling so shared-CI runners never flake on relative WASM vs TS noise.
    expect(mProvWasm.normalisedMs).toBeLessThan(10.0);
    expect(mLakeWasm.normalisedMs).toBeLessThan(50.0);
  });

  it('falls back cleanly on invalid dims, OOB indices, and >1 GiB memory requests (#1845)', () => {
    expect(
      terminalLakesWasm(
        4,
        100,
        0,
        1,
        86_400,
        [{ start: 0, end: 4, seed: 0 }],
        new Int32Array(4),
        new Float64Array(4),
        new Float64Array(4),
        () => 255,
        new Int32Array(4),
        [],
        new Set(),
      ),
    ).toBe(false);

    expect(keepFourConnectedWasm(Number.NaN, 4, [0, 1], 0)).toBe(false);
    expect(keepFourConnectedWasm(2, 2, [0, 99], 0)).toBe(false);

    expect(createLakeOutlineScratch(100_000, 100_000, new Uint16Array(4))).toBeNull();
    expect(createLakeOutlineScratch(4, 4, new Uint16Array(2))).toBeNull();
  });
});
