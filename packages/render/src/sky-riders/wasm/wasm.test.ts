// Zero-import WAT/WASM binary cap, bit-exact Float32 parity, groundSampler parity, fallback,
// and Rule-9 measureBudget tests for `packages/render/src/sky-riders/placement.ts` (#736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import { syntheticHeightAt } from '../../terrain/synthetic.ts';
import {
  createSkyRidersPackScratch,
  packSkyRidersInto,
  packSkyRidersTsInto,
  riderRingSeedToU32,
  SKY_RIDER_INSTANCE_FLOATS,
  SKY_RIDERS_MAX_CRAFT,
  type SkyRiderGroundSampler,
  type SkyRidersPackResult,
} from '../placement.ts';
import { MAX_SYNC_WASM_BYTES, resolveWat2Wasm } from './build.ts';
import { SKY_RIDERS_KERNEL_WASM_B64, SKY_RIDERS_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  decodeSkyRidersWasmB64,
  isSkyRidersWasmAvailable,
  resetSkyRidersWasmRuntimeForTest,
  tryPackSkyRidersWasm,
} from './runtime.ts';

const here = dirname(fileURLToPath(import.meta.url));

function makeOpenRing(seed = 0x524944455253n): RingSpec {
  return { ...debugRing(), seed };
}

function makeGreatRing(): RingSpec {
  const C = 942_477_796_076;
  return {
    ...debugRing(),
    name: 'great-riders',
    seed: 0x475245415452n,
    circumferenceM: C,
    radiusM: C / (Math.PI * 2),
    widthM: 1_600_000,
    ends: 'rim',
  };
}

function makeCylinderRing(bands: number): RingSpec {
  const C = 20_480;
  return {
    ...debugRing(),
    name: `cyl-riders-${bands}`,
    seed: 0x4b5a494e524944n,
    circumferenceM: C,
    radiusM: C / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands,
  };
}

function assertZeroUlpBitwiseParity(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  patrolTimeS: number,
  groundSampler: SkyRiderGroundSampler = syntheticHeightAt,
  maxCraft = SKY_RIDERS_MAX_CRAFT,
): { wasmCount: number; tsCount: number } {
  const seedU32 = riderRingSeedToU32(ring.seed);
  const floatLen = maxCraft * SKY_RIDER_INSTANCE_FLOATS;
  const wasmOut = new Float32Array(floatLen);
  const tsOut = new Float32Array(floatLen);
  const wasmCalls: Array<[number, number, number]> = [];
  const tsCalls: Array<[number, number, number]> = [];
  const wasmRes: SkyRidersPackResult = { craftCount: -1, patrolCount: -1 };
  const tsRes: SkyRidersPackResult = { craftCount: -1, patrolCount: -1 };

  const wasmCount = tryPackSkyRidersWasm(
    ring,
    seedU32,
    cam,
    camYaw,
    fovRad,
    drawDistanceM,
    patrolTimeS,
    wasmOut,
    (r, ts0, s, u) => {
      wasmCalls.push([ts0, s, u]);
      return groundSampler(r, ts0, s, u);
    },
    wasmRes,
  );
  const tsCount = packSkyRidersTsInto(
    ring,
    seedU32,
    cam,
    camYaw,
    fovRad,
    drawDistanceM,
    patrolTimeS,
    { instances: tsOut },
    (r, ts0, s, u) => {
      tsCalls.push([ts0, s, u]);
      return groundSampler(r, ts0, s, u);
    },
    tsRes,
  );

  expect(wasmCount).not.toBeNull();
  expect(wasmCount).toBe(tsCount);
  expect(wasmRes).toEqual(tsRes);

  // Exact groundSampler call-sequence & coordinate parity.
  expect(wasmCalls.length).toBe(tsCalls.length);
  for (let i = 0; i < tsCalls.length; i++) {
    const wc = wasmCalls[i] as [number, number, number];
    const tc = tsCalls[i] as [number, number, number];
    expect(wc[0]).toBe(tc[0]);
    expect(wc[1]).toBeCloseTo(tc[1], 10);
    expect(wc[2]).toBeCloseTo(tc[2], 10);
  }

  // Exact 0-ULP Float32 bitwise equality across every packed float slot.
  const nFloats = tsCount * SKY_RIDER_INSTANCE_FLOATS;
  const wasmBits = new Uint32Array(wasmOut.buffer, 0, nFloats);
  const tsBits = new Uint32Array(tsOut.buffer, 0, nFloats);
  for (let i = 0; i < nFloats; i++) {
    if (wasmBits[i] !== tsBits[i]) {
      throw new Error(
        `Bit diff at craft=${Math.floor(i / SKY_RIDER_INSTANCE_FLOATS)} field=${i % SKY_RIDER_INSTANCE_FLOATS}: wasm=${wasmOut[i]} (0x${wasmBits[i]?.toString(16)}) vs ts=${tsOut[i]} (0x${tsBits[i]?.toString(16)})`,
      );
    }
  }
  return { wasmCount: wasmCount as number, tsCount };
}

describe('sky-riders WAT/WASM kernel', () => {
  it('satisfies <= 4,096 B cap, 0 WASM imports, static 64 KiB memory, and deterministic B64 decode', () => {
    expect(SKY_RIDERS_KERNEL_WASM_BYTES).toBeGreaterThan(0);
    expect(SKY_RIDERS_KERNEL_WASM_BYTES).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);

    const fileBytes = readFileSync(join(here, 'sky-riders-kernel.wasm'));
    const decoded = decodeSkyRidersWasmB64(SKY_RIDERS_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(SKY_RIDERS_KERNEL_WASM_BYTES);
    expect(Buffer.compare(decoded, fileBytes)).toBe(0);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync('node', [join(here, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
    expect(isSkyRidersWasmAvailable()).toBe(true);
  });

  it('matches pure-TS bit-for-bit across Open, Seam, Great Ringworld, Option A, Option B (bands 6 & 3), and truncation', () => {
    const open = makeOpenRing();
    // 1. Open Ringworld active & reducedMotion (timeS = 0 & negative & high Cody-Waite range).
    const r1 = assertZeroUlpBitwiseParity(
      open,
      { ts0: 24, s: 17.5, u: -420, h: 145 },
      0.42,
      1.1,
      2400,
      31.25,
    );
    expect(r1.wasmCount).toBeGreaterThan(20);
    assertZeroUlpBitwiseParity(open, { ts0: 24, s: 17.5, u: -420, h: 145 }, 0.42, 1.1, 2400, 0);
    assertZeroUlpBitwiseParity(
      open,
      { ts0: 24, s: 17.5, u: -420, h: 145 },
      -1.2,
      1.35,
      3200,
      -42.5,
    );
    assertZeroUlpBitwiseParity(open, { ts0: 24, s: 17.5, u: -420, h: 145 }, 0.9, 1.0, 2400, 95_000);

    // 2. Wrap seam s = 0 / C.
    const lastTs = Math.floor((open.circumferenceM - 50) / TILE_BASE_M);
    const seamPos: RingPos = {
      ts0: lastTs,
      s: open.circumferenceM - 50 - lastTs * TILE_BASE_M,
      u: 120,
      h: 200,
    };
    const rSeam = assertZeroUlpBitwiseParity(open, seamPos, 0.1, 1.2, 2400, 14.0);
    expect(rSeam.wasmCount).toBeGreaterThan(15);

    // 3. Smaller capacity truncation (maxCraft = 17) — tests batch groundSampler call parity!
    const rTrunc = assertZeroUlpBitwiseParity(
      open,
      seamPos,
      0.1,
      1.2,
      2400,
      14.0,
      syntheticHeightAt,
      17,
    );
    expect(rTrunc.wasmCount).toBe(17);

    // 4. Great Ringworld (942,477,796,076 m) near far seam.
    const great = makeGreatRing();
    const greatStartTs = Math.floor((great.circumferenceM - 80) / TILE_BASE_M);
    const greatPos: RingPos = {
      ts0: greatStartTs,
      s: great.circumferenceM - 80 - greatStartTs * TILE_BASE_M,
      u: -15_000,
      h: 220,
    };
    const rGreat = assertZeroUlpBitwiseParity(great, greatPos, -0.5, 1.2, 2400, 77.7);
    expect(rGreat.wasmCount).toBeGreaterThanOrEqual(12);

    // 5. O'Neill Option A (`bands: 1`) & Option B (`bands: 6` & odd `bands: 3`) across land & window strips.
    const cyl1 = makeCylinderRing(1);
    assertZeroUlpBitwiseParity(cyl1, { ts0: 10, s: 5, u: 0, h: 180 }, 0.3, 1.15, 2200, 19.4);

    for (const bands of [6, 3]) {
      const cylB = makeCylinderRing(bands);
      const C = cylB.circumferenceM;
      for (const frac of [0.5 / 6, 1.5 / 6, 2.5 / 6, 5.5 / 6]) {
        const sAbs = C * frac;
        const ts0 = Math.floor(sAbs / TILE_BASE_M);
        assertZeroUlpBitwiseParity(
          cylB,
          { ts0, s: sAbs - ts0 * TILE_BASE_M, u: 0, h: 180 },
          0,
          1.2,
          2400,
          25.0,
        );
      }
    }

    // 6. NaN groundSampler values match pure-TS clamping bit-exact.
    assertZeroUlpBitwiseParity(open, seamPos, 0, 1.2, 2400, 10, () => Number.NaN);
  });

  it('handles hostile inputs and automatically falls back to pure TS when WebAssembly is unavailable or |timeS| > 1e7', () => {
    const ring = makeOpenRing();
    const scratch = createSkyRidersPackScratch();
    const cam: RingPos = { ts0: 12, s: 8, u: 0, h: 160 };

    // Hostile NaN / Infinity / -0 inputs never throw.
    expect(
      packSkyRidersInto(
        ring,
        { ts0: Number.NaN, s: -0, u: Number.POSITIVE_INFINITY, h: 100 },
        Number.NaN,
        Number.NaN,
        Number.NaN,
        -0,
        scratch,
      ),
    ).toBe(0);

    // |patrolTimeS| > 1e7 triggers clean TS fallback.
    expect(
      tryPackSkyRidersWasm(
        ring,
        riderRingSeedToU32(ring.seed),
        cam,
        0,
        1.1,
        2400,
        2e7,
        scratch.instances,
        syntheticHeightAt,
      ),
    ).toBeNull();
    const highTimeCount = packSkyRidersInto(
      ring,
      cam,
      0,
      1.1,
      2400,
      2e7,
      scratch,
      syntheticHeightAt,
    );
    expect(highTimeCount).toBeGreaterThan(10);

    // Simulate missing WebAssembly global.
    const originalWasm = globalThis.WebAssembly;
    try {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      resetSkyRidersWasmRuntimeForTest();
      expect(isSkyRidersWasmAvailable()).toBe(false);

      const fallbackScratch = createSkyRidersPackScratch();
      const fbCount = packSkyRidersInto(
        ring,
        cam,
        0,
        1.1,
        2400,
        18.5,
        fallbackScratch,
        syntheticHeightAt,
      );
      const tsScratch = createSkyRidersPackScratch();
      const tsCount = packSkyRidersTsInto(
        ring,
        riderRingSeedToU32(ring.seed),
        cam,
        0,
        1.1,
        2400,
        18.5,
        tsScratch,
        syntheticHeightAt,
      );
      expect(fbCount).toBe(tsCount);
      expect(fallbackScratch.instances.slice(0, fbCount * SKY_RIDER_INSTANCE_FLOATS)).toEqual(
        tsScratch.instances.slice(0, tsCount * SKY_RIDER_INSTANCE_FLOATS),
      );
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: originalWasm,
        configurable: true,
        writable: true,
      });
      resetSkyRidersWasmRuntimeForTest();
      expect(isSkyRidersWasmAvailable()).toBe(true);
    }
  });

  it('meets Rule-9 packSkyRidersInto CPU budget via measureBudget', async () => {
    const ring = makeOpenRing();
    const cam: RingPos = { ts0: 24, s: 17.5, u: -420, h: 145 };
    const scratchWasm = createSkyRidersPackScratch();
    const scratchTs = createSkyRidersPackScratch();
    const seedU32 = riderRingSeedToU32(ring.seed);
    const flatDry = () => 60;

    // Warm runtime before budget sample.
    const n = packSkyRidersInto(ring, cam, 0.3, 1.15, 3600, 15.0, scratchWasm, flatDry);
    expect(n).toBeGreaterThan(20);

    const N = 40;
    const mWasm = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          packSkyRidersInto(ring, cam, 0.3, 1.15, 3600, 15.0 + i * 0.016, scratchWasm, flatDry);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );
    const mTs = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          packSkyRidersTsInto(
            ring,
            seedU32,
            cam,
            0.3,
            1.15,
            3600,
            15.0 + i * 0.016,
            scratchTs,
            flatDry,
          );
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    const wasmPerCallMs = mWasm.normalisedMs / N;
    const tsPerCallMs = mTs.normalisedMs / N;
    console.info(
      `[sky-riders-wasm] packSkyRidersInto (${n} craft): wasm=${wasmPerCallMs.toFixed(4)} ms (raw=${(mWasm.ms / N).toFixed(4)} ms) vs ts=${tsPerCallMs.toFixed(4)} ms (runnerFactor=${mWasm.runnerFactor.toFixed(2)})`,
    );

    // Real budget: < 0.15 ms/call; Rule-9 10x CI cap: < 1.5 ms/call.
    expect(wasmPerCallMs).toBeLessThan(1.5);
  });
});
