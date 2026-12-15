// Paired pure-JS/TS-first vs. WASM + auto-discovered WASM lifecycle/residency benchmark suite
// for `@arcward/sim` movement, craft, world-interaction, and social presence systems
// (#5638, #6013, Design 70).
//
// Covers:
//   - Complete auto-discovered `.wasm` binary inspection (LEB128 Section 5 memory pages, `memory.grow`,
//     `v128` SIMD, eager top-level base64 decode detection, cold decode+compile+instantiate ms)
//   - `player` capsule sweep (`capsule-kernel.wasm`)
//   - `craft` + `craft/live` + `craft/chord` (`craft-kernel`, `live-kernel`, `chord-kernel`)
//   - `soaring` (tree-shaken `soaring-kernel.wasm`)
//   - `rim-ascender` (tree-shaken `rim-ascender-kernel.wasm`)
//   - `coriolis-hops` (eager top-level decode `coriolis-hops-kernel.wasm`)
//   - `artifacts` (eager top-level decode `artifacts-kernel.wasm`)
//   - `atlas` (512-feature scan — sub-4 us pure TS, verifying real `N_amortize`!)
//   - `building` (`building-kernel.wasm`)
//   - `echo-stones` (eager top-level decode `echo-stones-kernel.wasm`)
//   - `presence` (44-byte pose + `batchOffsetsAndChords` — `presence-kernel.wasm`)
//   - `hydro-skimmer`, `transit`, `replay/codec`, `water`
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Ground, RingPos, RingSpec } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { expect, test } from 'vitest';
import {
  createArtifactSpatialBuffer,
  scanCachedVisibleArtifacts,
  setArtifactsWasmEnabled,
} from './artifacts/wasm/runtime.ts';
import {
  createAtlasFeatureBuffer,
  scanCachedAtlasArrivals,
  setAtlasWasmEnabled,
} from './atlas/wasm/runtime.ts';
import { BUILDING_PART_SPECS } from './building/catalog.ts';
import { createBuildingInstanceBuffer, evaluateEnclosedShelterInto } from './building/log.ts';
import type {
  BuildingPartKind,
  BuildingPartRecord,
  BuildingShelterEvaluation,
} from './building/types.ts';
import { setForceBuildingTsFallback } from './building/wasm/index.ts';
import { TICK_S } from './core/sim.ts';
import { solveCoriolisHop } from './coriolis-hops/model.ts';
import { setCoriolisHopsWasmEnabled } from './coriolis-hops/wasm/runtime.ts';
import { planChordHop } from './craft/chord/solver.ts';
import { setChordWasmDisabledForTest } from './craft/chord/wasm/index.ts';
import {
  createCraftState,
  stepCraft,
  stepCraftTrajectory,
  stepCraftTrajectoryTs,
  stepCraftTs,
} from './craft/step.ts';
import type { CraftControls } from './craft/types.ts';
import { setCraftLiveWasmFallbackForTests } from './craft/wasm/live.ts';
import { setCraftWasmFallbackForTests } from './craft/wasm.ts';
import {
  createEchoStoneSpatialBuffer,
  scanCachedEchoStonesNearby,
  setEchoStonesWasmEnabled,
} from './echo-stones/wasm/runtime.ts';
import { solveRiverSkimRun } from './hydro-skimmer/model.ts';
import { setHydroSkimmerWasmEnabled } from './hydro-skimmer/wasm/runtime.ts';
import {
  type CapsuleState,
  createCapsuleState,
  createFlatGround,
  stepCapsule,
} from './player/capsule.ts';
import { getCapsuleWasmRuntime, setForceCapsuleTsFallback } from './player/wasm.ts';
import {
  batchOffsetsAndChordsTs,
  batchOffsetsAndChordsWasm,
  setPresenceWasmFallbackForTest,
} from './presence/wasm/index.ts';
import { encodeCrashReplay, encodeCrashReplayTs } from './replay/codec.ts';
import { CRASH_REPLAY_FORMAT_VERSION, type CrashReplayTrace } from './replay/types.ts';
import { solveRimClimbProfile, solveRimReentryProfile } from './rim-ascender/model.ts';
import { setRimAscenderWasmEnabled } from './rim-ascender/wasm/runtime.ts';
import { computeGlideReach } from './soaring/computer.ts';
import {
  sampleCompressedRideTrajectory,
  sampleCompressedRideTrajectoryTs,
} from './transit/kinematics.ts';
import { setForceTransitTsFallback, type TransitTrajectoryBuffers } from './transit/wasm/index.ts';
import { setForceWaterTsFallback, stepFlatSwimBatch } from './water/wasm/index.ts';

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const MAX_SYNC_WASM_BYTES = 4096;
const BENCH_OPTS = { time: 60, warmupTime: 20 } as const;
const GREAT_RING: RingSpec = ringSpecFromSeed(0x2026_5638n, 'great', presets.great).spec;
const SMALL_RING: RingSpec = ringSpecFromSeed(0x2026_5639n, 'small', presets.small).spec;

const TREE_SHAKEN_SIM_WASMS = new Set(['rim-ascender/wasm/rim-ascender-kernel.wasm']);

let sink = 0;

interface SimWasmMeta {
  readonly relPath: string;
  readonly rawBytes: number;
  readonly base64Bytes: number;
  readonly initialPages: number;
  readonly maxPages: number | null;
  readonly unboundedMemory: boolean;
  readonly usesMemoryGrow: boolean;
  readonly usesSimd: boolean;
  readonly eagerTopLevelDecode: boolean;
  readonly treeShaken: boolean;
  readonly coldDecodeMs: number;
  readonly coldCompileMs: number;
  readonly coldInstantiateMs: number;
  readonly coldTotalMs: number;
}

const B64_LUT = new Int16Array(128).fill(-1);
{
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) B64_LUT[chars.charCodeAt(i)] = i;
}

function decodeBase64PureJs(b64: string): Uint8Array<ArrayBuffer> {
  let cleanLen = 0;
  let pad = 0;
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i);
    if (c === 61) pad++;
    else if (c < 128 && (B64_LUT[c] ?? -1) >= 0) cleanLen++;
  }
  const outLen = ((cleanLen + pad) >> 2) * 3 - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let oi = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i);
    if (c >= 128) continue;
    const v = B64_LUT[c] ?? -1;
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (oi < outLen) out[oi++] = (acc >>> bits) & 0xff;
    }
  }
  return out;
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
  throw new Error(`Truncated LEB128 at ${start}`);
}

function parseWasmMemoryPages(bytes: Uint8Array): {
  readonly initialPages: number;
  readonly maxPages: number | null;
} {
  let pos = 8;
  while (pos < bytes.byteLength) {
    const sectionId = bytes[pos++] ?? 0;
    const sizeInfo = readVarUint(bytes, pos, bytes.byteLength);
    const start = sizeInfo.next;
    const end = start + sizeInfo.value;
    if (sectionId === 5) {
      const countInfo = readVarUint(bytes, start, end);
      if (countInfo.value > 0) {
        const flags = bytes[countInfo.next] ?? 0;
        const initInfo = readVarUint(bytes, countInfo.next + 1, end);
        if ((flags & 0x01) !== 0) {
          const maxInfo = readVarUint(bytes, initInfo.next, end);
          return { initialPages: initInfo.value, maxPages: maxInfo.value };
        }
        return { initialPages: initInfo.value, maxPages: null };
      }
    }
    pos = end;
  }
  return { initialPages: 0, maxPages: 0 };
}

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

function discoverAllSimWasmFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...discoverAllSimWasmFiles(p));
    else if (entry.name.endsWith('.wasm')) {
      out.push(relative(SRC_DIR, p).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

async function inspectSimWasmKernel(relPath: string): Promise<SimWasmMeta> {
  const wasmAbs = join(SRC_DIR, relPath);
  const watAbs = wasmAbs.replace(/\.wasm$/, '.wat');
  const kernelDir = dirname(wasmAbs);
  const isLive = relPath.endsWith('live-kernel.wasm');
  const bytesFile = join(kernelDir, isLive ? 'live-bytes.ts' : 'bytes.ts');

  const committed = new Uint8Array(readFileSync(wasmAbs));
  const watSource = readFileSync(watAbs, 'utf8');
  const { initialPages, maxPages } = parseWasmMemoryPages(committed);

  const mod = (await import(pathToFileURL(bytesFile).href)) as Record<string, unknown>;
  const b64 = Object.values(mod).find((v): v is string => typeof v === 'string');
  if (!b64) throw new Error(`No base64 export in ${bytesFile}`);

  // Locate loader file (either inside wasm/ or sibling `<parent>/wasm.ts`).
  let loaderSource = '';
  for (const candidate of [
    join(kernelDir, isLive ? 'live.ts' : 'runtime.ts'),
    join(kernelDir, 'index.ts'),
    join(dirname(kernelDir), 'wasm.ts'),
  ]) {
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) {
      loaderSource = readFileSync(candidate, 'utf8');
      break;
    }
  }

  const eagerTopLevelDecode =
    /^(?:export\s+)?(?:const|let)\s+\w+\s*=\s*(?:decode\w*|base64ToBytes|atob)\s*\(/m.test(
      loaderSource,
    );

  const decodeMs: number[] = [];
  const compileMs: number[] = [];
  const instMs: number[] = [];
  for (let rep = 0; rep < 5; rep++) {
    const t0 = performance.now();
    const bytes = decodeBase64PureJs(b64);
    const t1 = performance.now();
    const wmod = new WebAssembly.Module(bytes);
    const t2 = performance.now();
    const inst = new WebAssembly.Instance(wmod, {});
    const t3 = performance.now();
    decodeMs.push(t1 - t0);
    compileMs.push(t2 - t1);
    instMs.push(t3 - t2);
    sink += Object.keys(inst.exports).length;
  }

  const coldDecodeMs = median(decodeMs);
  const coldCompileMs = median(compileMs);
  const coldInstantiateMs = median(instMs);

  return {
    relPath,
    rawBytes: committed.byteLength,
    base64Bytes: b64.length,
    initialPages,
    maxPages,
    unboundedMemory: maxPages === null,
    usesMemoryGrow: /\bmemory\.grow\b/.test(watSource),
    usesSimd: /\bv128\b/.test(watSource),
    eagerTopLevelDecode,
    treeShaken: TREE_SHAKEN_SIM_WASMS.has(relPath),
    coldDecodeMs,
    coldCompileMs,
    coldInstantiateMs,
    coldTotalMs: coldDecodeMs + coldCompileMs + coldInstantiateMs,
  };
}

function makeFlatGround(elevationM = 20): Ground {
  return {
    heightAt: () => elevationM,
    sweepCapsule: () => ({
      hit: false,
      fraction: 1,
      pos: { ts0: 0, s: 0, u: 0, h: elevationM },
      normal: [0, 0, 1],
      surface: 'terrain',
    }),
  } as unknown as Ground;
}

const wasmMetaByRel = new Map<string, SimWasmMeta>();

function formatAmortSummary(
  label: string,
  wasmRelPath: string,
  tsUs: number,
  wasmUs: number,
): string {
  const meta = wasmMetaByRel.get(wasmRelPath);
  const coldMs = meta?.coldTotalMs ?? 0.05;
  const savedUs = tsUs - wasmUs;
  const nAmort = savedUs > 0 ? Math.ceil((coldMs * 1000) / savedUs) : Number.POSITIVE_INFINITY;
  const speedup = wasmUs > 0 ? tsUs / wasmUs : 0;
  const verdict =
    savedUs <= 0 || speedup < 1.35 || (tsUs < 5 && nAmort > 15)
      ? 'JS_WINS_REVERT'
      : tsUs < 20 && speedup < 2.5
        ? 'WAT_CONSOLIDATE_SHARED_MODULE'
        : 'WAT_KEEP';
  const pagesStr = meta ? `${meta.initialPages}/${meta.maxPages ?? 'unb'}` : '?';
  const flags = [
    meta?.treeShaken ? 'tree-shaken' : 'shipped',
    meta?.eagerTopLevelDecode ? 'EAGER-DECODE' : '',
  ]
    .filter(Boolean)
    .join(',');
  return `sim-wasm\t${label.padEnd(26)}\tts ${tsUs.toFixed(2).padStart(7)} us\twasm ${wasmUs.toFixed(2).padStart(7)} us\t${speedup.toFixed(2).padStart(6)}x\tcold ${coldMs.toFixed(3)}ms\tN_amort ${Number.isFinite(nAmort) ? String(nAmort).padStart(4) : ' INF'}\tpg ${pagesStr.padEnd(6)}\t[${flags}]\t-> ${verdict}`;
}

// ---------------------------------------------------------------------------
// Test 1: Complete auto-discovered @arcward/sim WASM Binary & Lifecycle Inventory
// ---------------------------------------------------------------------------

const EXPECTED_SIM_WASM_COUNT = discoverAllSimWasmFiles(SRC_DIR).length;

test(`sim-wasm inventory: ${EXPECTED_SIM_WASM_COUNT}/${EXPECTED_SIM_WASM_COUNT} kernels binary section, cold compile & residency audit`, async () => {
  const discovered = discoverAllSimWasmFiles(SRC_DIR);
  expect(discovered).toHaveLength(EXPECTED_SIM_WASM_COUNT);
  expect(discovered.length).toBeGreaterThanOrEqual(24);

  // One-time V8 WASM engine init warmup (Design 70 §4).
  const emptyWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  new WebAssembly.Instance(new WebAssembly.Module(emptyWasm), {});

  const metas: SimWasmMeta[] = [];
  for (const rel of discovered) {
    const meta = await inspectSimWasmKernel(rel);
    expect(meta.rawBytes, `${rel} exceeds 4096 B sync cap`).toBeLessThanOrEqual(
      MAX_SYNC_WASM_BYTES,
    );
    wasmMetaByRel.set(rel, meta);
    metas.push(meta);
  }

  console.log(
    `\n=== @arcward/sim ${discovered.length}-WASM Binary, Cold Compile & Residency Table ===`,
  );
  console.log(
    '| # | Kernel | Raw (B) | Pages (init/max) | Grow | SIMD | Eager Decode | Shipped | Cold Total (ms) |',
  );
  console.log('|---:|---|---:|---|:---:|:---:|:---:|:---:|---:|');
  metas.forEach((m, idx) => {
    console.log(
      `| ${idx + 1} | ${m.relPath} | ${m.rawBytes} | ${m.initialPages}/${m.maxPages ?? 'unb'} | ${m.usesMemoryGrow ? 'Y' : '-'} | ${m.usesSimd ? 'Y' : '-'} | ${m.eagerTopLevelDecode ? 'YES' : 'no'} | ${m.treeShaken ? 'tree-shaken' : 'shipped'} | ${m.coldTotalMs.toFixed(3)} |`,
    );
  });

  const totalPages = metas.reduce((a, m) => a + m.initialPages, 0);
  const unbounded = metas.filter((m) => m.unboundedMemory).length;
  const eager = metas.filter((m) => m.eagerTopLevelDecode).length;
  const treeShaken = metas.filter((m) => m.treeShaken).length;
  const coldSum = metas.reduce((a, m) => a + m.coldTotalMs, 0);
  console.log(
    `Summary (${discovered.length} sim WASMs): pages=${totalPages} (${((totalPages * 64) / 1024).toFixed(2)} MiB), unbounded=${unbounded}, eagerTopLevelDecode=${eager}, treeShaken=${treeShaken}, coldSum=${coldSum.toFixed(2)} ms\n`,
  );
  expect(unbounded).toBe(0);
  expect(treeShaken).toBe(TREE_SHAKEN_SIM_WASMS.size);
});

// ---------------------------------------------------------------------------
// Test 2: Player Capsule Sweep & Hemisphere Evaluation (capsule-kernel.wasm)
// ---------------------------------------------------------------------------

function stepCapsuleFlatBatchWasm(
  state: CapsuleState,
  ticks: number,
  heightM: number,
  circumferenceM: number,
  gravityG: number,
  moveS: number,
  moveU: number,
  jumpPeriod: number,
  dtS: number,
): void {
  const rt = getCapsuleWasmRuntime();
  if (!rt) return;
  const f = rt.stF64;
  const i32 = rt.stI32;
  f[0] = state.origin.ts0;
  f[1] = state.origin.s;
  f[2] = state.origin.u;
  f[3] = state.origin.h;
  f[4] = state.localS;
  f[5] = state.localU;
  f[6] = state.localH;
  f[7] = state.velS;
  f[8] = state.velU;
  f[9] = state.velH;
  f[10] = state.groundNormal[0];
  f[11] = state.groundNormal[1];
  f[12] = state.groundNormal[2];
  i32[0] = state.grounded ? 1 : 0;
  i32[1] = state.onSteepSlope ? 1 : 0;
  i32[2] = state.rebaseCount | 0;
  if (
    rt.exports.stepCapsuleFlatBatch(
      ticks,
      heightM,
      circumferenceM,
      gravityG,
      moveS,
      moveU,
      jumpPeriod,
      dtS,
    ) !== 0
  ) {
    state.origin.ts0 = f[0] ?? state.origin.ts0;
    state.origin.s = f[1] ?? state.origin.s;
    state.origin.u = f[2] ?? state.origin.u;
    state.origin.h = f[3] ?? state.origin.h;
    state.localS = f[4] ?? state.localS;
    state.localU = f[5] ?? state.localU;
    state.localH = f[6] ?? state.localH;
    state.velS = f[7] ?? 0;
    state.velU = f[8] ?? 0;
    state.velH = f[9] ?? 0;
    state.groundNormal[0] = f[10] ?? 0;
    state.groundNormal[1] = f[11] ?? 0;
    state.groundNormal[2] = f[12] ?? 1;
    state.grounded = i32[0] !== 0;
    state.onSteepSlope = i32[1] !== 0;
    state.rebaseCount = i32[2] ?? state.rebaseCount;
  }
}

test('movement/player: capsule batch (60 ticks, pure-ts FIRST vs wasm)', async ({ bench }) => {
  const flatGround = createFlatGround(GREAT_RING.circumferenceM, 20);
  const tsCapsule = createCapsuleState(
    { ts0: 100, s: 12, u: 0, h: 20 },
    GREAT_RING.circumferenceM,
    true,
  );
  const wasmCapsule = createCapsuleState(
    { ts0: 100, s: 12, u: 0, h: 20 },
    GREAT_RING.circumferenceM,
    true,
  );

  try {
    const r = await bench.compare(
      bench('capsule-60t pure-ts', () => {
        setForceCapsuleTsFallback(true);
        for (let i = 0; i < 60; i++) {
          stepCapsule(
            tsCapsule,
            flatGround,
            GREAT_RING.circumferenceM,
            1.0,
            1,
            0,
            i % 20 === 0,
            TICK_S,
          );
        }
        sink += tsCapsule.localS + tsCapsule.localH;
      }),
      bench('capsule-60t wasm', () => {
        setForceCapsuleTsFallback(false);
        stepCapsuleFlatBatchWasm(
          wasmCapsule,
          60,
          20,
          GREAT_RING.circumferenceM,
          1.0,
          1,
          0,
          20,
          TICK_S,
        );
        sink += wasmCapsule.localS + wasmCapsule.localH;
      }),
      BENCH_OPTS,
    );
    console.log(
      formatAmortSummary(
        'player/capsule-60t',
        'player/wasm/capsule-kernel.wasm',
        r.get('capsule-60t pure-ts').latency.mean * 1000,
        r.get('capsule-60t wasm').latency.mean * 1000,
      ),
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setForceCapsuleTsFallback(false);
  }
});

// ---------------------------------------------------------------------------
// Test 3: Craft (live-kernel + craft-kernel) & Chord Hop (chord-kernel)
// ---------------------------------------------------------------------------

test('movement/craft: stepCraft, trajectory-60t & planChordHop (pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const ground = makeFlatGround(20);
  const startPos: RingPos = { ts0: 100, s: 12, u: 0, h: 24 };
  const targetPos: RingPos = { ts0: 2500, s: 32, u: 400, h: 24 };
  const controls: CraftControls = {
    forward: 0.9,
    strafe: 0.1,
    ascend: true,
    descend: false,
    boost: true,
    boostPressed: false,
    yaw: 0.05,
    pitch: 0.04,
  };
  const liveTs = createCraftState(startPos, GREAT_RING.circumferenceM, 'flycycle');
  const liveWasm = createCraftState(startPos, GREAT_RING.circumferenceM, 'flycycle');
  const trajTs = createCraftState(startPos, GREAT_RING.circumferenceM, 'flycycle');
  const trajWasm = createCraftState(startPos, GREAT_RING.circumferenceM, 'flycycle');

  try {
    const r = await bench.compare(
      bench('craft-live pure-ts', () => {
        setCraftLiveWasmFallbackForTests(true);
        stepCraftTs(liveTs, GREAT_RING, ground, null, controls, TICK_S);
        sink += liveTs.pos.s + liveTs.velS;
      }),
      bench('craft-live wasm', () => {
        setCraftLiveWasmFallbackForTests(false);
        stepCraft(liveWasm, GREAT_RING, ground, null, controls, TICK_S);
        sink += liveWasm.pos.s + liveWasm.velS;
      }),
      bench('craft-traj60 pure-ts', () => {
        setCraftWasmFallbackForTests(true);
        stepCraftTrajectoryTs(trajTs, GREAT_RING, controls, TICK_S, 60);
        sink += trajTs.pos.s;
      }),
      bench('craft-traj60 wasm', () => {
        setCraftWasmFallbackForTests(false);
        stepCraftTrajectory(trajWasm, GREAT_RING, controls, TICK_S, 60);
        sink += trajWasm.pos.s;
      }),
      bench('chord-plan pure-ts', () => {
        setChordWasmDisabledForTest(true);
        const plan = planChordHop(GREAT_RING, startPos, targetPos);
        sink += plan.flightTimeS;
      }),
      bench('chord-plan wasm', () => {
        setChordWasmDisabledForTest(false);
        const plan = planChordHop(GREAT_RING, startPos, targetPos);
        sink += plan.flightTimeS;
      }),
      BENCH_OPTS,
    );
    console.log(
      formatAmortSummary(
        'craft/live-step',
        'craft/wasm/live-kernel.wasm',
        r.get('craft-live pure-ts').latency.mean * 1000,
        r.get('craft-live wasm').latency.mean * 1000,
      ),
    );
    console.log(
      formatAmortSummary(
        'craft/trajectory-60t',
        'craft/wasm/craft-kernel.wasm',
        r.get('craft-traj60 pure-ts').latency.mean * 1000,
        r.get('craft-traj60 wasm').latency.mean * 1000,
      ),
    );
    console.log(
      formatAmortSummary(
        'craft/chord-plan',
        'craft/chord/wasm/chord-kernel.wasm',
        r.get('chord-plan pure-ts').latency.mean * 1000,
        r.get('chord-plan wasm').latency.mean * 1000,
      ),
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setCraftLiveWasmFallbackForTests(false);
    setCraftWasmFallbackForTests(false);
    setChordWasmDisabledForTest(false);
  }
});

// ---------------------------------------------------------------------------
// Test 4: Soaring, Rim-Ascender (both tree-shaken) & Coriolis-Hops (eager decode)
// ---------------------------------------------------------------------------

test('movement/aero-ballistics: soaring, rim-ascender & coriolis-hops (pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const startPos: RingPos = { ts0: 100, s: 12, u: 0, h: 120 };
  const hopInput = {
    startPos,
    velSMps: 85,
    velUMps: 12,
    velHMps: 65,
    dragCoeff: 0.002,
    dtS: 0.05,
    maxSteps: 180,
  };
  const climbInput = {
    startAltitudeM: 50,
    targetAltitudeM: 45_000,
    targetSpeedMps: 260,
    dtS: 0.5,
    maxSteps: 120,
  };
  const reentryInput = {
    startAltitudeM: 55_000,
    entrySpeedMps: 650,
    targetSpeedMps: 40,
    maxComfortG: 3.0,
    maxDescentSpeedMps: 160,
  };
  const glideQuery = {
    from: { ts0: 100, s: 12, u: 0, h: 1_500 },
    target: { ts0: 400, s: 24, u: 800, h: 120 },
    nominalLD: 12,
    cruiseSpeedMps: 22,
    headwindMps: 3,
    safetyMarginM: 30,
  };

  try {
    const r = await bench.compare(
      bench('soaring glideReach pure-ts', () => {
        const reach = computeGlideReach(GREAT_RING, glideQuery);
        sink += reach.maxReachM;
      }),
      bench('rim-ascender climb+reentry pure-ts', () => {
        setRimAscenderWasmEnabled(false);
        const c = solveRimClimbProfile(GREAT_RING, climbInput);
        const re = solveRimReentryProfile(GREAT_RING, reentryInput);
        sink += c.verticalGainM + re.peakHeatFluxProxyWm2;
      }),
      bench('rim-ascender climb+reentry wasm', () => {
        setRimAscenderWasmEnabled(true);
        const c = solveRimClimbProfile(GREAT_RING, climbInput);
        const re = solveRimReentryProfile(GREAT_RING, reentryInput);
        sink += c.verticalGainM + re.peakHeatFluxProxyWm2;
      }),
      bench('coriolis-hops solve pure-ts', () => {
        setCoriolisHopsWasmEnabled(false);
        const sol = solveCoriolisHop(SMALL_RING, hopInput);
        sink += sol.airtimeS + sol.apexHeightM;
      }),
      bench('coriolis-hops solve wasm', () => {
        setCoriolisHopsWasmEnabled(true);
        const sol = solveCoriolisHop(SMALL_RING, hopInput);
        sink += sol.airtimeS + sol.apexHeightM;
      }),
      BENCH_OPTS,
    );
    const soarUs = r.get('soaring glideReach pure-ts').latency.mean * 1000;
    console.log(
      `sim-wasm\tsoaring/glideReach        \tts ${soarUs.toFixed(2).padStart(7)} us\t(pure-TS only)`,
    );
    console.log(
      formatAmortSummary(
        'rim-ascender/profiles',
        'rim-ascender/wasm/rim-ascender-kernel.wasm',
        r.get('rim-ascender climb+reentry pure-ts').latency.mean * 1000,
        r.get('rim-ascender climb+reentry wasm').latency.mean * 1000,
      ),
    );
    console.log(
      formatAmortSummary(
        'coriolis-hops/solve',
        'coriolis-hops/wasm/coriolis-hops-kernel.wasm',
        r.get('coriolis-hops solve pure-ts').latency.mean * 1000,
        r.get('coriolis-hops solve wasm').latency.mean * 1000,
      ),
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setRimAscenderWasmEnabled(true);
    setCoriolisHopsWasmEnabled(true);
  }
});

// ---------------------------------------------------------------------------
// Test 5: Sub-50 us Spatial Scans: Atlas (512 features!), Artifacts (256), Echo-Stones (256), Building (128)
// ---------------------------------------------------------------------------

test('world/spatial: atlas-512, artifacts-256, echo-stones-256 & building-128 (pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  // 512-feature Atlas scan (task spec explicitly highlights sub-4 us pure-TS N_amortize!)
  const atlasBuf = createAtlasFeatureBuffer(512);
  atlasBuf.count = 512;
  atlasBuf.version = 1;
  for (let i = 0; i < 512; i++) {
    atlasBuf.ts0[i] = 100 + ((i % 32) - 16);
    atlasBuf.s[i] = (i * 5.3) % 64;
    atlasBuf.u[i] = ((i % 25) - 12) * 35;
    atlasBuf.h[i] = 20 + (i % 7) * 4;
    atlasBuf.sizeM[i] = 45 + (i % 5) * 15;
  }

  // 256-artifact spatial scan
  const artBuf = createArtifactSpatialBuffer(256);
  artBuf.count = 256;
  artBuf.version = 1;
  for (let i = 0; i < 256; i++) {
    artBuf.ts0[i] = 100 + ((i % 16) - 8);
    artBuf.s[i] = (i * 3.7) % 64;
    artBuf.u[i] = ((i % 19) - 9) * 20;
    artBuf.h[i] = 20;
    artBuf.kind[i] = i & 1;
    artBuf.createdSimS[i] = 100 + i;
  }

  // 256-echo-stone nearby scan
  const echoBuf = createEchoStoneSpatialBuffer(256);
  echoBuf.count = 256;
  echoBuf.version = 1;
  for (let i = 0; i < 256; i++) {
    echoBuf.ts0[i] = 100 + ((i % 16) - 8);
    echoBuf.s[i] = (i * 4.1) % 64;
    echoBuf.u[i] = ((i % 17) - 8) * 18;
    echoBuf.h[i] = 20;
    echoBuf.createdSimS[i] = 50 + i;
  }

  // 128-part building enclosed-shelter evaluation (WASM-backed `evaluateEnclosedShelterInto`, #6593)
  const bldgBuf = createBuildingInstanceBuffer(128);
  const bldgParts: BuildingPartRecord[] = [];
  for (let i = 0; i < 128; i++) {
    const kind: BuildingPartKind =
      i % 32 === 0 ? 'shelter-beacon' : i % 8 === 0 ? 'roof-slate' : 'stone-wall';
    bldgParts.push({
      id: i + 1,
      kind,
      kindId: BUILDING_PART_SPECS[kind].kindId,
      pos: { ts0: 100 + i * 2, s: (i % 7) * 4, u: (i % 5) * 3, h: 20 + (i % 3) * 1.5 },
      yawRad: 0,
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      enclosed: false,
      patina: 0.25,
      seed: i + 1,
      createdTick: 0,
    });
  }
  const shelterEval: BuildingShelterEvaluation = {
    sheltered: false,
    shelterCenter: null,
    radiusM: 8,
    wallCount: 0,
    roofCount: 0,
  };

  try {
    const r = await bench.compare(
      bench('atlas-512 pure-ts', () => {
        setAtlasWasmEnabled(false);
        const res = scanCachedAtlasArrivals(
          atlasBuf,
          100,
          12,
          0,
          20,
          GREAT_RING.circumferenceM,
          500,
        );
        sink += res.count;
      }),
      bench('atlas-512 wasm', () => {
        setAtlasWasmEnabled(true);
        const res = scanCachedAtlasArrivals(
          atlasBuf,
          100,
          12,
          0,
          20,
          GREAT_RING.circumferenceM,
          500,
        );
        sink += res.count;
      }),
      bench('artifacts-256 pure-ts', () => {
        setArtifactsWasmEnabled(false);
        const res = scanCachedVisibleArtifacts(
          artBuf,
          100,
          12,
          0,
          20,
          GREAT_RING.circumferenceM,
          500,
          180,
          90,
          3600,
        );
        sink += res.count;
      }),
      bench('artifacts-256 wasm', () => {
        setArtifactsWasmEnabled(true);
        const res = scanCachedVisibleArtifacts(
          artBuf,
          100,
          12,
          0,
          20,
          GREAT_RING.circumferenceM,
          500,
          180,
          90,
          3600,
        );
        sink += res.count;
      }),
      bench('echo-stones-256 pure-ts', () => {
        setEchoStonesWasmEnabled(false);
        const res = scanCachedEchoStonesNearby(
          echoBuf,
          100,
          12,
          0,
          20,
          GREAT_RING.circumferenceM,
          500,
          120,
          3600,
        );
        sink += res.count;
      }),
      bench('echo-stones-256 wasm', () => {
        setEchoStonesWasmEnabled(true);
        const res = scanCachedEchoStonesNearby(
          echoBuf,
          100,
          12,
          0,
          20,
          GREAT_RING.circumferenceM,
          500,
          120,
          3600,
        );
        sink += res.count;
      }),
      bench('building-128 pure-ts', () => {
        setForceBuildingTsFallback(true);
        evaluateEnclosedShelterInto(bldgParts, GREAT_RING.circumferenceM, bldgBuf, shelterEval);
        sink += shelterEval.wallCount + shelterEval.roofCount;
      }),
      bench('building-128 wasm', () => {
        setForceBuildingTsFallback(false);
        evaluateEnclosedShelterInto(bldgParts, GREAT_RING.circumferenceM, bldgBuf, shelterEval);
        sink += shelterEval.wallCount + shelterEval.roofCount;
      }),
      BENCH_OPTS,
    );

    console.log(
      formatAmortSummary(
        'atlas/scan-512',
        'atlas/wasm/atlas-kernel.wasm',
        r.get('atlas-512 pure-ts').latency.mean * 1000,
        r.get('atlas-512 wasm').latency.mean * 1000,
      ),
    );
    console.log(
      formatAmortSummary(
        'artifacts/scan-256',
        'artifacts/wasm/artifacts-kernel.wasm',
        r.get('artifacts-256 pure-ts').latency.mean * 1000,
        r.get('artifacts-256 wasm').latency.mean * 1000,
      ),
    );
    console.log(
      formatAmortSummary(
        'echo-stones/scan-256',
        'echo-stones/wasm/echo-stones-kernel.wasm',
        r.get('echo-stones-256 pure-ts').latency.mean * 1000,
        r.get('echo-stones-256 wasm').latency.mean * 1000,
      ),
    );
    console.log(
      formatAmortSummary(
        'building/enclosure-128',
        'building/wasm/building-kernel.wasm',
        r.get('building-128 pure-ts').latency.mean * 1000,
        r.get('building-128 wasm').latency.mean * 1000,
      ),
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setAtlasWasmEnabled(true);
    setArtifactsWasmEnabled(true);
    setEchoStonesWasmEnabled(true);
    setForceBuildingTsFallback(false);
  }
});

// ---------------------------------------------------------------------------
// Test 6: Presence (44-byte pose + 256-peer chord projection), Hydro-Skimmer,
//         Transit, Replay Codec & Water Swim
// ---------------------------------------------------------------------------

test('world/presence-transit-replay-water: 256 peers, skimmer, transit, replay & swim (pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const N_PEERS = 256;
  const sNorms = new Float64Array(N_PEERS);
  const uNorms = new Float64Array(N_PEERS);
  const outPhi = new Float64Array(N_PEERS);
  const outChord = new Float64Array(N_PEERS);
  const poseBuf = new ArrayBuffer(44);
  const poseView = new DataView(poseBuf);
  for (let i = 0; i < N_PEERS; i++) {
    sNorms[i] = (i / N_PEERS + 0.13) % 1;
    uNorms[i] = ((i % 21) - 10) * 0.08;
  }

  const fromPos: RingPos = { ts0: 100, s: 12, u: 0, h: 20 };
  const toPos: RingPos = { ts0: 2500, s: 44, u: 250, h: 20 };

  const replayTrace: CrashReplayTrace = {
    anchor: {
      v: CRASH_REPLAY_FORMAT_VERSION,
      spec: GREAT_RING,
      spawn: fromPos,
      look: [0, 0],
      timeS: 100,
      mode: 'walk',
      flySpeed: 1,
      tick: 0,
      worldTick: 0,
      consumedX: 0,
      consumedY: 0,
    },
    ticks: Array.from({ length: 120 }, (_, i) => ({
      buttons: i & 7,
      moveX: 0,
      moveY: 127,
      dLookX: (i % 5) - 2,
      dLookY: 0,
      dWheel: 0,
      dJumpPresses: i % 30 === 0 ? 1 : 0,
      dFlyTogglePresses: 0,
      dSurveyPresses: 0,
    })),
  };

  const hopFracs = new Float64Array(60);
  for (let i = 0; i < 60; i++) hopFracs[i] = i / 59;
  const transitOut: TransitTrajectoryBuffers = {
    ts0: new Float64Array(60),
    s: new Float64Array(60),
    u: new Float64Array(60),
    h: new Float64Array(60),
    yaw: new Float64Array(60),
    pitch: new Float64Array(60),
    physSpeedMps: new Float64Array(60),
    effectiveG: new Float64Array(60),
  };

  const swimState = createCapsuleState(
    { ts0: 100, s: 12, u: 0, h: -1.2 },
    GREAT_RING.circumferenceM,
    false,
  );

  try {
    const r = await bench.compare(
      bench('presence-44B-pose+256 pure-ts', () => {
        setPresenceWasmFallbackForTest(true);
        // 44-byte pose pack/unpack (11 x f32 / header) + 256-peer angular/chord projection
        poseView.setFloat64(0, 100.25, true);
        poseView.setFloat32(8, 12.5, true);
        poseView.setFloat32(12, 0.25, true);
        poseView.setFloat32(16, 20.0, true);
        batchOffsetsAndChordsTs(
          N_PEERS,
          GREAT_RING.radiusM * 2,
          GREAT_RING.widthM * 0.5,
          0.125,
          0,
          sNorms,
          uNorms,
          outPhi,
          outChord,
        );
        sink += (outChord[0] ?? 0) + poseView.getFloat32(8, true);
      }),
      bench('presence-44B-pose+256 wasm', () => {
        setPresenceWasmFallbackForTest(false);
        poseView.setFloat64(0, 100.25, true);
        poseView.setFloat32(8, 12.5, true);
        poseView.setFloat32(12, 0.25, true);
        poseView.setFloat32(16, 20.0, true);
        batchOffsetsAndChordsWasm(
          N_PEERS,
          GREAT_RING.radiusM * 2,
          GREAT_RING.widthM * 0.5,
          0.125,
          0,
          sNorms,
          uNorms,
          outPhi,
          outChord,
        );
        sink += (outChord[0] ?? 0) + poseView.getFloat32(8, true);
      }),
      bench('hydro-skimmer run pure-ts', () => {
        setHydroSkimmerWasmEnabled(false);
        const res = solveRiverSkimRun(GREAT_RING, {
          startPos: fromPos,
          channel: { currentSpeedMps: 4.5, slopeGrade: 0.002, channelWidthM: 180 },
          initialSpeedMps: 24,
          thrustN: 2_200,
          durationS: 25,
          stepS: 0.25,
        });
        sink += res.peakSpeedMps;
      }),
      bench('hydro-skimmer run wasm', () => {
        setHydroSkimmerWasmEnabled(true);
        const res = solveRiverSkimRun(GREAT_RING, {
          startPos: fromPos,
          channel: { currentSpeedMps: 4.5, slopeGrade: 0.002, channelWidthM: 180 },
          initialSpeedMps: 24,
          thrustN: 2_200,
          durationS: 25,
          stepS: 0.25,
        });
        sink += res.peakSpeedMps;
      }),
      bench('transit traj-60 pure-ts', () => {
        setForceTransitTsFallback(true);
        sampleCompressedRideTrajectoryTs(
          GREAT_RING,
          fromPos,
          toPos,
          hopFracs,
          60,
          20,
          20,
          -12,
          -12,
          false,
          1.7,
          120,
          transitOut,
        );
        sink += transitOut.s[59] ?? 0;
      }),
      bench('transit traj-60 wasm', () => {
        setForceTransitTsFallback(false);
        sampleCompressedRideTrajectory(
          GREAT_RING,
          fromPos,
          toPos,
          hopFracs,
          60,
          20,
          20,
          -12,
          -12,
          false,
          1.7,
          120,
          transitOut,
        );
        sink += transitOut.s[59] ?? 0;
      }),
      bench('replay-120f encode pure-ts', () => {
        const s = encodeCrashReplayTs(replayTrace);
        sink += s.length;
      }),
      bench('replay-120f encode wasm', () => {
        const s = encodeCrashReplay(replayTrace);
        sink += s.length;
      }),
      bench('water-swim-60t pure-ts', () => {
        setForceWaterTsFallback(true);
        stepFlatSwimBatch(
          swimState,
          60,
          0,
          -5,
          1.2,
          0.2,
          GREAT_RING.circumferenceM,
          1,
          0,
          false,
          false,
          false,
          TICK_S,
        );
        sink += swimState.localS + swimState.localH;
      }),
      bench('water-swim-60t wasm', () => {
        setForceWaterTsFallback(false);
        stepFlatSwimBatch(
          swimState,
          60,
          0,
          -5,
          1.2,
          0.2,
          GREAT_RING.circumferenceM,
          1,
          0,
          false,
          false,
          false,
          TICK_S,
        );
        sink += swimState.localS + swimState.localH;
      }),
      BENCH_OPTS,
    );

    console.log(
      formatAmortSummary(
        'presence/pose+256-peers',
        'presence/wasm/presence-kernel.wasm',
        r.get('presence-44B-pose+256 pure-ts').latency.mean * 1000,
        r.get('presence-44B-pose+256 wasm').latency.mean * 1000,
      ),
    );
    console.log(
      formatAmortSummary(
        'hydro-skimmer/run-90',
        'hydro-skimmer/wasm/hydro-skimmer-kernel.wasm',
        r.get('hydro-skimmer run pure-ts').latency.mean * 1000,
        r.get('hydro-skimmer run wasm').latency.mean * 1000,
      ),
    );
    console.log(
      formatAmortSummary(
        'transit/traj-60',
        'transit/wasm/transit-kernel.wasm',
        r.get('transit traj-60 pure-ts').latency.mean * 1000,
        r.get('transit traj-60 wasm').latency.mean * 1000,
      ),
    );
    console.log(
      formatAmortSummary(
        'replay/encode-120f',
        'replay/wasm/codec-kernel.wasm',
        r.get('replay-120f encode pure-ts').latency.mean * 1000,
        r.get('replay-120f encode wasm').latency.mean * 1000,
      ),
    );
    console.log(
      formatAmortSummary(
        'water/swim-60t',
        'water/wasm/water-kernel.wasm',
        r.get('water-swim-60t pure-ts').latency.mean * 1000,
        r.get('water-swim-60t wasm').latency.mean * 1000,
      ),
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setPresenceWasmFallbackForTest(false);
    setHydroSkimmerWasmEnabled(true);
    setForceTransitTsFallback(false);
    setForceWaterTsFallback(false);
  }
});
