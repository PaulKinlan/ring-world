// Whole-sim 60 Hz tick breakdown across all 23 auto-discovered `@arcward/sim` systems
// (#5638, Design 70) against `FRAME_BUDGET_MS.sim <= 2.0 ms/frame`.
//
// Benchmarks pure JS/TS FIRST across all 23 systems (both zero-WASM pure-TS systems and
// WASM-backed systems in TS fallback mode), then compares against default WASM-accelerated
// execution across 4 realistic scenarios: stationary, 60 m/s cruise, 150 m/s fast flight,
// and 64 m cell-boundary crossing.
import {
  emptyInputState,
  emptyViewState,
  FRAME_BUDGET_MS,
  INPUT_SNAPSHOT_BYTES,
  type InputState,
  readInput,
  VIEW_SNAPSHOT_BYTES,
  writeView,
} from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { SnapshotReader, SnapshotWriter } from '@arcward/transport';
import { expect, test } from 'vitest';
import { setArtifactsWasmEnabled } from './artifacts/wasm/runtime.ts';
import { setAtlasWasmEnabled } from './atlas/wasm/runtime.ts';
import { setForceAutopilotTsFallback } from './autopilot/wasm/runtime.ts';
import { setForceBuildingTsFallback } from './building/wasm/index.ts';
import { stepWorld, TICK_S } from './core/sim.ts';
import { discoverSystems } from './core/systems.ts';
import { LAZY_SYSTEM_METADATA } from './core/systems-lazy.ts';
import type { System, World } from './core/types.ts';
import { setForceCoreTsFallback } from './core/wasm/runtime.ts';
import { createWorld, setMode, setRing, teleport } from './core/world.ts';
import { setCoriolisHopsWasmEnabled } from './coriolis-hops/wasm/runtime.ts';
import { setChordWasmDisabledForTest } from './craft/chord/wasm/index.ts';
import { setCraftLiveWasmFallbackForTests } from './craft/wasm/live.ts';
import { setCraftWasmFallbackForTests } from './craft/wasm.ts';
import { setEchoStonesWasmEnabled } from './echo-stones/wasm/runtime.ts';
import { setEcologyWasmFallbackForTest } from './ecology/wasm/index.ts';
import { setFaunaHerdWasmDisabledForTest } from './fauna/herd-wasm/runtime.ts';
import { setFaunaWasmDisabledForTest } from './fauna/wasm/index.ts';
import { setFlySpeed } from './fly/fly.ts';
import { setHydroSkimmerWasmEnabled } from './hydro-skimmer/wasm/runtime.ts';
import { setForceManeuversTsFallback } from './maneuvers/wasm/runtime.ts';
import { defaultGroundForRing, placePlayer } from './player/system.ts';
import { setForceCapsuleTsFallback } from './player/wasm.ts';
import { setPresenceWasmFallbackForTest } from './presence/wasm/index.ts';
import { setRimAscenderWasmEnabled } from './rim-ascender/wasm/runtime.ts';
import { setSoaringWasmEnabled } from './soaring/wasm/runtime.ts';
import { setForceSurvivalTsFallback } from './survival/wasm/index.ts';
import { setSystemSpaceWasmDisabledForTest } from './system-space/wasm/index.ts';
import { setForceThermalsTsFallback } from './thermals/wasm/index.ts';
import { setForceTransitTsFallback } from './transit/wasm/index.ts';
import { setForceWaterTsFallback } from './water/wasm/index.ts';
import { setForceTerminatorTsFallback } from './weather-terminator/wasm/index.ts';

const SIM_BUDGET_MS = FRAME_BUDGET_MS.sim; // 2.0 ms/frame @ 60 Hz
const SIM_BUDGET_US = SIM_BUDGET_MS * 1000;
const BENCH_OPTS = { time: 80, warmupTime: 25 } as const;

let sink = 0;

/** Toggles every WASM-backed `@arcward/sim` kernel simultaneously between pure-TS fallback and WASM. */
function setAllSimWasmFallback(forceTs: boolean): void {
  setArtifactsWasmEnabled(!forceTs);
  setAtlasWasmEnabled(!forceTs);
  setForceAutopilotTsFallback(forceTs);
  setForceBuildingTsFallback(forceTs);
  setForceCoreTsFallback(forceTs);
  setCoriolisHopsWasmEnabled(!forceTs);
  setChordWasmDisabledForTest(forceTs);
  setCraftWasmFallbackForTests(forceTs);
  setCraftLiveWasmFallbackForTests(forceTs);
  setEchoStonesWasmEnabled(!forceTs);
  setEcologyWasmFallbackForTest(forceTs);
  setFaunaHerdWasmDisabledForTest(forceTs);
  setFaunaWasmDisabledForTest(forceTs);
  setHydroSkimmerWasmEnabled(!forceTs);
  setForceManeuversTsFallback(forceTs);
  setForceCapsuleTsFallback(forceTs);
  setPresenceWasmFallbackForTest(forceTs);
  setRimAscenderWasmEnabled(!forceTs);
  setSoaringWasmEnabled(!forceTs);
  setForceSurvivalTsFallback(forceTs);
  setSystemSpaceWasmDisabledForTest(forceTs);
  setForceThermalsTsFallback(forceTs);
  setForceTransitTsFallback(forceTs);
  setForceWaterTsFallback(forceTs);
  setForceTerminatorTsFallback(forceTs);
}

function allEnabledFlags(): string[] {
  const flags = new Set<string>(['water', 'digging', 'craft', 'traversal-feel']);
  for (const meta of Object.values(LAZY_SYSTEM_METADATA)) {
    flags.add(meta.flag);
  }
  return [...flags];
}

function createPopulatedWorld(
  mode: 'walk' | 'fly',
  flySpeedMps = 60,
): {
  readonly world: World;
  readonly systems: readonly System[];
  readonly input: InputState;
} {
  const systems = discoverSystems();
  const world = createWorld(allEnabledFlags());
  const ring = ringSpecFromSeed(0x2026_5638n, 'great', presets.great).spec;
  const ground = defaultGroundForRing(ring);
  const groundH = ground.heightAt(100, 12, 45);
  const spawn = { ts0: 100, s: 12, u: 45, h: groundH + 2 };
  const look: readonly [number, number] = [0, 0];
  setRing(world, ring, spawn, look);
  teleport(world, spawn, look);
  placePlayer(world, ground, spawn, look);
  setMode(world, mode);
  if (mode === 'fly') {
    setFlySpeed(world.fly, Math.log10(Math.max(1, flySpeedMps)));
    world.view.pos.h = groundH + 35;
  }
  const input = emptyInputState();
  return { world, systems, input };
}

function quantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return a + (b - a) * (idx - lo);
}

// ---------------------------------------------------------------------------
// 1. Pure-TS Worker Snapshot & Dispatch Infrastructure Baseline (0-WASM)
// ---------------------------------------------------------------------------

test('pure-ts: worker snapshot readInput + writeView codec overhead (60 ticks = 1 sim sec)', async ({
  bench,
}) => {
  const inBuf = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
  const viewBuf = new ArrayBuffer(VIEW_SNAPSHOT_BYTES);
  const inWriter = new SnapshotWriter(inBuf, { name: 'input' });
  const inReader = new SnapshotReader(inBuf, { name: 'input', bytes: INPUT_SNAPSHOT_BYTES });
  const viewWriter = new SnapshotWriter(viewBuf, { name: 'view' });
  const viewReader = new SnapshotReader(viewBuf, { name: 'view', bytes: VIEW_SNAPSHOT_BYTES });

  const input = emptyInputState();
  input.moveY = 1;
  input.buttons = 1;
  const view = emptyViewState();
  view.ts0 = 100;
  view.s = 12.5;
  view.u = 45.2;
  view.h = 18.4;

  // Prime input buffer once.
  inWriter.write((v, state) => {
    v.f64[1] = state.moveY;
  }, input);

  const r = await bench.compare(
    bench('readInput + writeView (60 ticks)', () => {
      let acc = 0;
      for (let i = 0; i < 60; i++) {
        readInput(inReader.views, input);
        view.s = (view.s + 1.0) % 64;
        writeView(viewWriter.views, view);
        acc += viewReader.views.i32[0] ?? 0;
      }
      sink += acc;
    }),
    bench('stepWorld empty-systems dispatch (60 ticks)', () => {
      const w = createWorld();
      const consumed = { x: 0, y: 0 };
      for (let i = 0; i < 60; i++) {
        stepWorld(w, [], input, consumed, TICK_S);
      }
      sink += w.tick;
    }),
    BENCH_OPTS,
  );

  const snapUs = (r.get('readInput + writeView (60 ticks)').latency.mean * 1000) / 60;
  const dispatchUs =
    (r.get('stepWorld empty-systems dispatch (60 ticks)').latency.mean * 1000) / 60;
  console.log(
    `pure-ts\tsnapshot-io\t${snapUs.toFixed(3)} us/tick\tstepWorld-dispatch\t${dispatchUs.toFixed(3)} us/tick`,
  );
  expect(Number.isFinite(sink)).toBe(true);
});

// ---------------------------------------------------------------------------
// 2. Whole-Sim 23-System 60 Hz Tick Breakdown (Pure-TS FIRST vs. WASM)
//    Scenarios: stationary, 60 m/s cruise, 150 m/s fast flight, cell-crossing
// ---------------------------------------------------------------------------

interface ScenarioDef {
  readonly id: string;
  readonly mode: 'walk' | 'fly';
  readonly speedMps: number;
  readonly setupTick: (world: World, input: InputState, tick: number) => void;
}

const SCENARIOS: readonly ScenarioDef[] = [
  {
    id: 'stationary',
    mode: 'walk',
    speedMps: 0,
    setupTick: (_w, input) => {
      input.moveX = 0;
      input.moveY = 0;
      input.buttons = 0;
    },
  },
  {
    id: 'cruise-60mps',
    mode: 'fly',
    speedMps: 60,
    setupTick: (_w, input) => {
      input.moveX = 0;
      input.moveY = 1;
      input.buttons = 0;
    },
  },
  {
    id: 'fast-flight-150mps',
    mode: 'fly',
    speedMps: 150,
    setupTick: (_w, input) => {
      input.moveX = 0;
      input.moveY = 1;
      input.buttons = 0;
    },
  },
  {
    id: 'cell-boundary-crossing',
    mode: 'fly',
    speedMps: 150,
    setupTick: (world, input, tick) => {
      input.moveX = 0;
      input.moveY = 1;
      // Force crossing a 64 m tile/cell boundary on every tick to stress terrain/fauna/ecology caches.
      world.view.pos.ts0 = 100 + tick;
      world.view.pos.s = 0.5;
      world.view.pos.u = 45 + (tick & 7) * 8;
    },
  },
];

for (const scenario of SCENARIOS) {
  test(`sim-tick [23 systems]: ${scenario.id} (pure-ts FIRST vs wasm)`, () => {
    const WARMUP_TICKS = 30;
    const MEASURE_TICKS = 120;

    const measureMode = (
      forceTs: boolean,
    ): {
      readonly p50Us: number;
      readonly p95Us: number;
      readonly maxUs: number;
      readonly perSystemUs: Map<string, number>;
    } => {
      setAllSimWasmFallback(forceTs);
      const { world, systems, input } = createPopulatedWorld(scenario.mode, scenario.speedMps);
      expect(systems).toHaveLength(23);
      const consumed = { x: 0, y: 0 };

      // Warmup ticks so caches, grids, and V8 JIT settle.
      for (let t = 0; t < WARMUP_TICKS; t++) {
        scenario.setupTick(world, input, t);
        stepWorld(world, systems, input, consumed, TICK_S);
        world.outbox.length = 0;
      }

      // Whole-tick distribution (p50 / p95 / max).
      const tickUs: number[] = [];
      for (let t = 0; t < MEASURE_TICKS; t++) {
        scenario.setupTick(world, input, WARMUP_TICKS + t);
        const t0 = performance.now();
        stepWorld(world, systems, input, consumed, TICK_S);
        tickUs.push((performance.now() - t0) * 1000);
        world.outbox.length = 0;
      }
      tickUs.sort((a, b) => a - b);

      // Per-system breakdown across all 23 systems (60 ticks = 1 simulated second).
      const perSystemTotals = new Map<string, number>();
      for (const s of systems) perSystemTotals.set(s.name, 0);
      const BREAKDOWN_TICKS = 60;
      for (let t = 0; t < BREAKDOWN_TICKS; t++) {
        scenario.setupTick(world, input, WARMUP_TICKS + MEASURE_TICKS + t);
        for (let i = 0; i < systems.length; i++) {
          const sys = systems[i];
          if (!sys) continue;
          const s0 = performance.now();
          sys.tick(world, TICK_S);
          perSystemTotals.set(
            sys.name,
            (perSystemTotals.get(sys.name) ?? 0) + (performance.now() - s0) * 1000,
          );
        }
        world.tick += 1;
        world.outbox.length = 0;
      }

      const perSystemUs = new Map<string, number>();
      for (const [name, total] of perSystemTotals) {
        perSystemUs.set(name, total / BREAKDOWN_TICKS);
      }

      expect(Number.isFinite(world.view.pos.s)).toBe(true);
      expect(Number.isFinite(world.view.pos.h)).toBe(true);
      sink += world.view.pos.s + world.view.pos.h;

      return {
        p50Us: quantile(tickUs, 0.5),
        p95Us: quantile(tickUs, 0.95),
        maxUs: tickUs[tickUs.length - 1] ?? 0,
        perSystemUs,
      };
    };

    try {
      // 1. Measure Pure JS/TS FIRST.
      const tsRes = measureMode(true);
      // 2. Measure WASM-enabled.
      const wasmRes = measureMode(false);

      const speedup = wasmRes.p50Us > 0 ? tsRes.p50Us / wasmRes.p50Us : 0;
      console.log(
        `\n=== sim-tick [23 systems] scenario=${scenario.id} (budget=${SIM_BUDGET_MS.toFixed(1)} ms = ${SIM_BUDGET_US.toFixed(0)} us) ===`,
      );
      console.log(
        `  Pure TS : p50=${tsRes.p50Us.toFixed(2)} us (${((tsRes.p50Us / SIM_BUDGET_US) * 100).toFixed(2)}%), p95=${tsRes.p95Us.toFixed(2)} us, max=${tsRes.maxUs.toFixed(2)} us`,
      );
      console.log(
        `  WASM    : p50=${wasmRes.p50Us.toFixed(2)} us (${((wasmRes.p50Us / SIM_BUDGET_US) * 100).toFixed(2)}%), p95=${wasmRes.p95Us.toFixed(2)} us, max=${wasmRes.maxUs.toFixed(2)} us (speedup=${speedup.toFixed(2)}x)`,
      );

      // Print full 23-system breakdown sorted by pure-TS share descending.
      const totalSysTs = [...tsRes.perSystemUs.values()].reduce((a, b) => a + b, 0) || 1;
      const sorted = [...tsRes.perSystemUs.entries()].sort((a, b) => b[1] - a[1]);
      console.log('  | System | Pure TS (us/tick) | TS Share | WASM (us/tick) | Speedup |');
      console.log('  |---|---:|---:|---:|---:|');
      for (const [name, tsVal] of sorted) {
        const wVal = wasmRes.perSystemUs.get(name) ?? 0;
        const share = (tsVal / totalSysTs) * 100;
        const ratio = wVal > 0.001 ? `${(tsVal / wVal).toFixed(2)}x` : '1.00x';
        console.log(
          `  | ${name} | ${tsVal.toFixed(2)} | ${share.toFixed(1)}% | ${wVal.toFixed(2)} | ${ratio} |`,
        );
      }
      expect(Number.isFinite(sink)).toBe(true);
    } finally {
      setAllSimWasmFallback(false);
    }
  });
}
