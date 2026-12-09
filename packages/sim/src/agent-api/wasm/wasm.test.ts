// Zero-import WAT/WASM parity, binary size, B64_LUT `atob`-free decode, TS fallback,
// and measureBudget tests for `packages/sim/src/agent-api/wasm/` (Refs #736).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingPos, TILE_BASE_M, type Water } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { TICK_S } from '../../core/sim.ts';
import { discoverSystems } from '../../core/systems.ts';
import { createWorld, setRing } from '../../core/world.ts';
import { createFlatGround, createHeightFieldGround, EYE_HEIGHT_M } from '../../player/capsule.ts';
import { setPlayerGround } from '../../player/system.ts';
import { SWIM_DEPTH_M } from '../../water/controller.ts';
import { createAutopilotState, runAutopilotSimulation, stepAutopilot } from '../autopilot.ts';
import { sampleLocalGrid } from '../grid.ts';
import { AGENT_GRID_KERNEL_WASM_B64 } from './bytes.ts';
import {
  AGENT_GRID_WASM_MAX_CELLS,
  computeBearingTargetKernel,
  decodeAgentGridWasmB64,
  evalAutopilotPoseKernel,
  evalAutopilotSteerKernel,
  evaluateGridCellsKernel,
  getAgentGridWasmByteLength,
  getAgentGridWasmRuntime,
  hasAgentGridWasmRuntime,
  prepareGridCoordsKernel,
  projectOverlaysKernel,
  scoreFrontierBatchKernel,
  setForceAgentGridTsFallback,
} from './runtime.ts';

const wasmPath = join(dirname(fileURLToPath(import.meta.url)), 'agent-grid-kernel.wasm');

describe('sim/agent-api WAT/WASM kernel (Refs #736)', () => {
  afterEach(() => {
    setForceAgentGridTsFallback(false);
  });

  it('keeps binary <= 4,096 B, zero imports, static memory, and atob-free B64_LUT decode', () => {
    const fileBytes = new Uint8Array(readFileSync(wasmPath));
    expect(fileBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(fileBytes.byteLength).toBeGreaterThan(0);

    const mod = new WebAssembly.Module(fileBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(hasAgentGridWasmRuntime()).toBe(true);
    expect(getAgentGridWasmByteLength()).toBe(fileBytes.byteLength);

    const rt = getAgentGridWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(2 * 65_536);

    // Pure-JS B64_LUT decoder must work identically when global `atob` is absent.
    const originalAtob = globalThis.atob;
    (globalThis as { atob?: unknown }).atob = undefined;
    try {
      const decoded = decodeAgentGridWasmB64(AGENT_GRID_KERNEL_WASM_B64);
      expect(Buffer.compare(decoded, fileBytes)).toBe(0);
    } finally {
      (globalThis as { atob?: unknown }).atob = originalAtob;
    }
  });

  it('matches TS fallback across open rings & O-Neill cylinders, s=0 seams, steep/flooded rims, and NaN/-0', () => {
    const ringConfigs = [
      ['small', presets.small],
      ['orbital', presets.orbital],
      ['great', presets.great],
      ['bishop', presets.bishop],
      ['tuned', presets.tuned],
      ['islandThree', cylinderPresets.islandThree],
      ['islandThreeBanded', cylinderPresets.islandThreeBanded],
    ] as const;

    for (const [name, preset] of ringConfigs) {
      if (!preset) continue;
      const { spec } = ringSpecFromName(`agent-wasm-${name}`, preset);
      const C = spec.circumferenceM;
      const tilesAround = C / TILE_BASE_M;
      const rimNear = Math.max(0, spec.widthM * 0.5 - 35);

      const terrain = createHeightFieldGround(
        (ts0, s, u) => Math.sin((ts0 * 64 + s) * 0.05) * 6 + Math.cos(u * 0.08) * 4 + u * 0.15,
        C,
      );
      const floodWater: Water = {
        waterAt: (_ts0, _s, u) =>
          u <= -6
            ? { kind: 'sea', surfaceM: 4, depthM: 3.5, flowS: 0, flowU: 0 }
            : u >= 10 && u <= 14
              ? { kind: 'lake', surfaceM: 1, depthM: 0.25, flowS: 0, flowU: 0 }
              : { kind: 'none', surfaceM: 0, depthM: 0, flowS: 0, flowU: 0 },
      };

      const poses: Array<{ pos: RingPos; yaw: number; size: number; stepM: number }> = [
        // Exact s=0 wrap seam with fractional ts0 and rotated yaw.
        {
          pos: { ts0: tilesAround - 0.5, s: 60.25, u: 0, h: 12 + EYE_HEIGHT_M },
          yaw: 0.72,
          size: 17,
          stepM: 4,
        },
        // Near +u rim border to trigger out-of-bounds 'B' cells.
        {
          pos: { ts0: 2, s: 12, u: rimNear, h: 8 + EYE_HEIGHT_M },
          yaw: -1.15,
          size: 11,
          stepM: 6,
        },
      ];

      for (const p of poses) {
        const worldWasm = createWorld(['no-sim-water']);
        setRing(worldWasm, spec, p.pos, [p.yaw, 0]);
        const worldTs = createWorld(['no-sim-water']);
        setRing(worldTs, spec, p.pos, [p.yaw, 0]);

        const features = [
          {
            id: 1,
            kind: 'peak' as const,
            pos: { ts0: (p.pos.ts0 + 1) % tilesAround, s: 8, u: p.pos.u + 4, h: 25 },
            score: 0.9,
            sizeM: 50,
            nameSeed: 1,
          },
          {
            id: 2,
            kind: 'waterfall' as const,
            pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
            score: 0.5,
            sizeM: 20,
            nameSeed: 2,
          },
        ];

        setForceAgentGridTsFallback(false);
        const gridWasm = sampleLocalGrid(worldWasm, {
          size: p.size,
          stepM: p.stepM,
          ground: terrain,
          water: floodWater,
          ctx: null,
          featuresOverride: features,
        });

        setForceAgentGridTsFallback(true);
        const gridTs = sampleLocalGrid(worldTs, {
          size: p.size,
          stepM: p.stepM,
          ground: terrain,
          water: floodWater,
          ctx: null,
          featuresOverride: features,
        });

        expect(gridWasm.elevDeltaDm).toEqual(gridTs.elevDeltaDm);
        for (const dm of gridWasm.elevDeltaDm) {
          expect(Object.is(dm, -0)).toBe(false);
        }
        expect(gridWasm.surface).toBe(gridTs.surface);
        expect(gridWasm.walkable).toBe(gridTs.walkable);
        expect(gridWasm.overlays).toEqual(gridTs.overlays);
      }
    }
  });

  it('matches evaluateGridCells stats & projectOverlays edge cases (empty, NaN, flooded, cliff, -0)', () => {
    // Empty/zero size must never trap.
    setForceAgentGridTsFallback(false);
    const emptyPrep = prepareGridCoordsKernel(0, 4, 0, 0, 0, 1, 0, 100, 1024);
    expect(emptyPrep.inCount).toBe(0);
    const emptyEval = evaluateGridCellsKernel(0, 4, 0, 0.9, SWIM_DEPTH_M, [], [], []);
    expect(emptyEval.stats.walkableCount).toBe(0);
    expect(emptyEval.stats.outOfBoundsCount).toBe(0);

    // 7x7 mixed grid with steep cliff, deep flooded cells, NaN heights, and -0 coordinates.
    const size = 7;
    const total = size * size;
    const heights = new Float64Array(total);
    const waterDepths = new Float64Array(total);
    const inBounds = new Uint8Array(total).fill(1);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const idx = r * size + c;
        if (r === 0) inBounds[idx] = 0;
        heights[idx] = r >= 4 ? (r - 3) * 18 : -0.0;
        waterDepths[idx] = c === 1 ? 3.2 : c === 2 ? 0.2 : 0;
      }
    }
    heights[2 * size + 3] = Number.NaN;

    setForceAgentGridTsFallback(false);
    const evalWasm = evaluateGridCellsKernel(
      size,
      4,
      -0.0,
      0.9,
      SWIM_DEPTH_M,
      heights,
      waterDepths,
      inBounds,
    );
    const wasmElev = Array.from(evalWasm.elevDm.subarray(0, total));
    const wasmSlope = Array.from(evalWasm.slopeTan.subarray(0, total));
    const wasmWalk = Array.from(evalWasm.walkable.subarray(0, total));
    const wasmSurf = Array.from(evalWasm.surfCode.subarray(0, total));
    const wasmStats = { ...evalWasm.stats };

    setForceAgentGridTsFallback(true);
    const evalTs = evaluateGridCellsKernel(
      size,
      4,
      -0.0,
      0.9,
      SWIM_DEPTH_M,
      heights,
      waterDepths,
      inBounds,
    );

    expect(evalWasm.usedWasm).toBe(true);
    expect(evalTs.usedWasm).toBe(false);
    expect(wasmElev).toEqual(Array.from(evalTs.elevDm.subarray(0, total)));
    expect(wasmWalk).toEqual(Array.from(evalTs.walkable.subarray(0, total)));
    expect(wasmSurf).toEqual(Array.from(evalTs.surfCode.subarray(0, total)));
    for (let i = 0; i < total; i++) {
      if (Number.isFinite(wasmSlope[i])) {
        expect(Math.abs((wasmSlope[i] ?? 0) - (evalTs.slopeTan[i] ?? 0))).toBeLessThan(1e-14);
      } else {
        expect(evalTs.slopeTan[i]).toBe(wasmSlope[i]);
      }
    }
    expect(wasmStats).toEqual(evalTs.stats);

    // Overlay projection with -0 and NaN inputs across > single-cell grid.
    const ts0s = [0, -0, Number.NaN, 15];
    const ss = [16, 4, 8, 2];
    const us = [8, -4, 0, 500];
    const rWasm = new Int32Array(4);
    const cWasm = new Int32Array(4);
    const rTs = new Int32Array(4);
    const cTs = new Int32Array(4);

    setForceAgentGridTsFallback(false);
    expect(projectOverlaysKernel(ts0s, ss, us, 4, 0, 0, 0, 1, 0, 4, 3, 7, 1024, rWasm, cWasm)).toBe(
      true,
    );
    setForceAgentGridTsFallback(true);
    expect(projectOverlaysKernel(ts0s, ss, us, 4, 0, 0, 0, 1, 0, 4, 3, 7, 1024, rTs, cTs)).toBe(
      false,
    );
    expect(Array.from(rWasm)).toEqual(Array.from(rTs));
    expect(Array.from(cWasm)).toEqual(Array.from(cTs));
  });

  it('scores >1,280 frontier/waypoints across batches within <1e-12 vs TS fallback', () => {
    const count = AGENT_GRID_WASM_MAX_CELLS + 320; // 1,600 -> multi-batch chunking
    const ts0 = new Float64Array(count);
    const s = new Float64Array(count);
    const u = new Float64Array(count);
    const h = new Float64Array(count);
    const wd = new Float64Array(count);
    const sl = new Float64Array(count);
    const wk = new Uint8Array(count);

    const { spec } = ringSpecFromName('frontier-parity', cylinderPresets.islandThree);
    const C = spec.circumferenceM;
    const tiles = C / TILE_BASE_M;

    for (let i = 0; i < count; i++) {
      ts0[i] = (i * 3) % tiles;
      s[i] = (i * 17.5) % TILE_BASE_M;
      u[i] = ((i % 41) - 20) * 12;
      h[i] = Math.sin(i * 0.13) * 18;
      wd[i] = i % 11 === 0 ? 1.8 : 0;
      sl[i] = (i % 7) * 0.22;
      wk[i] = i % 9 === 0 ? 0 : 1;
    }
    // Inject degenerate rows to verify NaN isolation & tie-breaking.
    ts0[5] = Number.NaN;
    sl[12] = Number.NaN;

    const origin: RingPos = { ts0: tiles - 0.5, s: 58, u: -4, h: 2 };

    setForceAgentGridTsFallback(false);
    const resWasm = scoreFrontierBatchKernel(
      { count, ts0, s, u, h, waterDepth: wd, slopeTan: sl, walkable: wk },
      origin,
      0.85,
      C,
      { preferredDistM: 48, slopePenalty: 1.4, waterPenalty: 0.9, elevGainWeight: 0.03 },
    );

    setForceAgentGridTsFallback(true);
    const resTs = scoreFrontierBatchKernel(
      { count, ts0, s, u, h, waterDepth: wd, slopeTan: sl, walkable: wk },
      origin,
      0.85,
      C,
      { preferredDistM: 48, slopePenalty: 1.4, waterPenalty: 0.9, elevGainWeight: 0.03 },
    );

    expect(resWasm.usedWasm).toBe(true);
    expect(resTs.usedWasm).toBe(false);
    expect(resWasm.validCount).toBe(resTs.validCount);
    expect(resWasm.bestIdx).toBe(resTs.bestIdx);
    expect(Math.abs(resWasm.bestScore - resTs.bestScore)).toBeLessThan(1e-12);
    expect(Math.abs(resWasm.meanScore - resTs.meanScore)).toBeLessThan(
      1e-12 * Math.max(1, Math.abs(resTs.meanScore)),
    );

    for (let i = 0; i < count; i++) {
      const dw = resWasm.dists[i] ?? 0;
      const dt = resTs.dists[i] ?? 0;
      if (Number.isFinite(dt)) {
        expect(Math.abs(dw - dt)).toBeLessThan(1e-12);
      } else {
        expect(dw).toBe(dt);
      }
      expect(
        Math.abs((resWasm.relBearingsDeg[i] ?? 0) - (resTs.relBearingsDeg[i] ?? 0)),
      ).toBeLessThan(1e-11);
      const sw = resWasm.scores[i] ?? 0;
      const st = resTs.scores[i] ?? 0;
      if (Number.isFinite(st)) {
        expect(Math.abs(sw - st)).toBeLessThan(1e-12);
      } else {
        expect(sw).toBe(st);
      }
    }
  });

  it('matches autopilot bearing targets, pose kinematics, steering, and full walk simulation (<1e-12)', () => {
    const { spec } = ringSpecFromName('ap-wasm-parity', cylinderPresets.islandThreeBanded);
    const C = spec.circumferenceM;
    const tiles = C / TILE_BASE_M;

    for (let i = 0; i < 12; i++) {
      const yaw = -Math.PI + i * 0.57;
      const bearing = (i * 37) % 360;
      setForceAgentGridTsFallback(false);
      const bWasm = computeBearingTargetKernel(
        tiles - 1,
        52,
        -10,
        (bearing * Math.PI) / 180,
        45,
        500,
        C,
      );
      const pWasm = evalAutopilotPoseKernel(
        tiles - 1,
        60,
        -2,
        yaw,
        0,
        14,
        18,
        tiles - 1,
        52,
        -4,
        C,
      );
      const sWasm = evalAutopilotSteerKernel(
        pWasm.targetYaw,
        yaw,
        3.2,
        TICK_S,
        3.0,
        2.5,
        true,
        (i % 4) as 0 | 1 | 2 | 3,
        i % 2 === 0 ? 1 : -1,
        44,
        45,
        60,
        i % 3 === 0,
        (i % 4) as 0 | 1 | 2 | 3,
      );

      setForceAgentGridTsFallback(true);
      const bTs = computeBearingTargetKernel(
        tiles - 1,
        52,
        -10,
        (bearing * Math.PI) / 180,
        45,
        500,
        C,
      );
      const pTs = evalAutopilotPoseKernel(tiles - 1, 60, -2, yaw, 0, 14, 18, tiles - 1, 52, -4, C);
      const sTs = evalAutopilotSteerKernel(
        pTs.targetYaw,
        yaw,
        3.2,
        TICK_S,
        3.0,
        2.5,
        true,
        (i % 4) as 0 | 1 | 2 | 3,
        i % 2 === 0 ? 1 : -1,
        44,
        45,
        60,
        i % 3 === 0,
        (i % 4) as 0 | 1 | 2 | 3,
      );

      expect(Math.abs(bWasm.ts0 - bTs.ts0)).toBe(0);
      expect(Math.abs(bWasm.s - bTs.s)).toBeLessThan(1e-12);
      expect(Math.abs(bWasm.u - bTs.u)).toBeLessThan(1e-12);
      expect(Math.abs(bWasm.initDistM - bTs.initDistM)).toBeLessThan(1e-12);

      expect(Math.abs(pWasm.ds - pTs.ds)).toBeLessThan(1e-12);
      expect(Math.abs(pWasm.du - pTs.du)).toBeLessThan(1e-12);
      expect(Math.abs(pWasm.distM - pTs.distM)).toBeLessThan(1e-12);
      expect(Math.abs(pWasm.targetYaw - pTs.targetYaw)).toBeLessThan(1e-12);
      expect(Math.abs(pWasm.bearingDeg - pTs.bearingDeg)).toBeLessThan(1e-11);
      expect(Math.abs(pWasm.relBearingDeg - pTs.relBearingDeg)).toBeLessThan(1e-9);
      expect(Math.abs(pWasm.progMovedM - pTs.progMovedM)).toBeLessThan(1e-12);

      expect(sWasm.wantJump).toBe(sTs.wantJump);
      expect(Math.abs(sWasm.steerYaw - sTs.steerYaw)).toBeLessThan(1e-12);
      expect(Math.abs(sWasm.lookYawRad - sTs.lookYawRad)).toBeLessThan(1e-12);
      expect(Math.abs(sWasm.moveX - sTs.moveX)).toBeLessThan(1e-12);
      expect(Math.abs(sWasm.moveY - sTs.moveY)).toBeLessThan(1e-12);
    }

    // End-to-end physics simulation parity across s=0 wrap seam.
    const systems = discoverSystems();
    const flat = createFlatGround(C, 0);
    const startPos: RingPos = { ts0: tiles - 1, s: 54, u: 0, h: EYE_HEIGHT_M };

    setForceAgentGridTsFallback(false);
    const worldWasm = createWorld(['no-sim-water']);
    setPlayerGround(worldWasm, flat);
    setRing(worldWasm, spec, startPos, [Math.PI, 0]);
    const simWasm = runAutopilotSimulation(
      worldWasm,
      systems,
      {
        target: { kind: 'pos', pos: { ts0: 0, s: 10, u: 4, h: 0 } },
        mode: 'walk',
        run: true,
        maxDurationS: 12,
        ground: flat,
        water: null,
      },
      TICK_S,
    );

    setForceAgentGridTsFallback(true);
    const worldTs = createWorld(['no-sim-water']);
    setPlayerGround(worldTs, flat);
    setRing(worldTs, spec, startPos, [Math.PI, 0]);
    const simTs = runAutopilotSimulation(
      worldTs,
      systems,
      {
        target: { kind: 'pos', pos: { ts0: 0, s: 10, u: 4, h: 0 } },
        mode: 'walk',
        run: true,
        maxDurationS: 12,
        ground: flat,
        water: null,
      },
      TICK_S,
    );

    expect(simWasm.status).toBe('arrived');
    expect(simWasm.status).toBe(simTs.status);
    expect(simWasm.ticksRun).toBe(simTs.ticksRun);
    expect(simWasm.recoveryAttempts).toBe(simTs.recoveryAttempts);
    expect(simWasm.distanceRemainingM).toBe(simTs.distanceRemainingM);
    expect(Math.abs(simWasm.finalPos.s - simTs.finalPos.s)).toBeLessThan(1e-12);
    expect(Math.abs(simWasm.finalPos.u - simTs.finalPos.u)).toBeLessThan(1e-12);

    // Verify stepAutopilot & createAutopilotState directly stay clean.
    const st = createAutopilotState(worldWasm, {
      target: { kind: 'bearing', bearingDeg: 45, distM: 25 },
    });
    const step = stepAutopilot(worldWasm, st, TICK_S, flat, null);
    expect(step.status).toBe('moving');
  });

  it('meets WASM vs TS performance budgets via measureBudget (Rule 9 10x CI ceiling)', async () => {
    const size = 33;
    const total = size * size;
    const { spec } = ringSpecFromName('bench-grid', presets.great);
    const C = spec.circumferenceM;

    setForceAgentGridTsFallback(false);
    const prep = prepareGridCoordsKernel(size, 4, 12, 16, 0, 0.9, 0.43, 10_000, C);
    for (let i = 0; i < total; i++) {
      prep.cellH[i] = Math.sin(i * 0.1) * 5;
      prep.cellWd[i] = i % 7 === 0 ? 0.5 : 0;
    }

    const gridIters = 200;
    const gridWasmMeas = await measureBudget(() => {
      for (let i = 0; i < gridIters; i++) {
        prepareGridCoordsKernel(size, 4, 12, 16, 0, 0.9, 0.43, 10_000, C);
        evaluateGridCellsKernel(size, 4, 0, 0.9, SWIM_DEPTH_M);
      }
    });
    const gridWasmUs = (gridWasmMeas.normalisedMs / gridIters) * 1000;

    setForceAgentGridTsFallback(true);
    const tsH = new Float64Array(total);
    const tsWd = new Float64Array(total);
    for (let i = 0; i < total; i++) {
      tsH[i] = Math.sin(i * 0.1) * 5;
      tsWd[i] = i % 7 === 0 ? 0.5 : 0;
    }
    const gridTsMeas = await measureBudget(() => {
      for (let i = 0; i < gridIters; i++) {
        const p = prepareGridCoordsKernel(size, 4, 12, 16, 0, 0.9, 0.43, 10_000, C);
        evaluateGridCellsKernel(size, 4, 0, 0.9, SWIM_DEPTH_M, tsH, tsWd, p.cellInBounds);
      }
    });
    const gridTsUs = (gridTsMeas.normalisedMs / gridIters) * 1000;

    // Frontier batch (1,024 waypoints).
    const count = 1024;
    const fTs0 = new Float64Array(count);
    const fS = new Float64Array(count);
    const fU = new Float64Array(count);
    const fH = new Float64Array(count);
    const fWd = new Float64Array(count);
    const fSl = new Float64Array(count);
    const fWk = new Uint8Array(count).fill(1);
    for (let i = 0; i < count; i++) {
      fTs0[i] = i % 10;
      fS[i] = (i * 13) % 64;
      fU[i] = (i % 21) - 10;
    }
    const origin: RingPos = { ts0: 2, s: 12, u: 0, h: 0 };

    setForceAgentGridTsFallback(false);
    const frontierIters = 100;
    const frWasmMeas = await measureBudget(() => {
      for (let i = 0; i < frontierIters; i++) {
        scoreFrontierBatchKernel(
          { count, ts0: fTs0, s: fS, u: fU, h: fH, waterDepth: fWd, slopeTan: fSl, walkable: fWk },
          origin,
          0.5,
          C,
        );
      }
    });
    const frWasmUs = (frWasmMeas.normalisedMs / frontierIters) * 1000;

    setForceAgentGridTsFallback(true);
    const frTsMeas = await measureBudget(() => {
      for (let i = 0; i < frontierIters; i++) {
        scoreFrontierBatchKernel(
          { count, ts0: fTs0, s: fS, u: fU, h: fH, waterDepth: fWd, slopeTan: fSl, walkable: fWk },
          origin,
          0.5,
          C,
        );
      }
    });
    const frTsUs = (frTsMeas.normalisedMs / frontierIters) * 1000;

    console.log(
      `[sim-agent-api-wasm] 33x33 grid coords+stats: WASM ${gridWasmUs.toFixed(1)} us/call vs TS ${gridTsUs.toFixed(1)} us/call (real budget 150 us); ` +
        `1024-waypoint frontier score: WASM ${frWasmUs.toFixed(1)} us/call vs TS ${frTsUs.toFixed(1)} us/call (real budget 250 us)`,
    );

    // Real budgets: 150 us (33x33 grid) and 250 us (1024 waypoints); Rule 9 10x CI ceilings = 1500 us / 2500 us.
    expect(gridWasmUs).toBeLessThan(1500);
    expect(frWasmUs).toBeLessThan(2500);
  });
});
