import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M, type RingPos, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createRimSpiresPackScratch,
  packRimSpiresInto,
  RIM_SPIRE_INSTANCE_FLOATS,
  type RimSpiresPackResult,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  decodeRimSpiresWasmBase64,
  getRimSpiresWasmBytes,
  getRimSpiresWasmModule,
  resetRimSpiresWasmForTest,
  setRimSpiresWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const MAX_SYNC_WASM_BYTES = 4096;

function u32Bits(buf: Float32Array, count: number): number[] {
  const view = new Uint32Array(buf.buffer, buf.byteOffset, count * RIM_SPIRE_INSTANCE_FLOATS);
  return Array.from(view);
}

function greatNivenRing(): RingSpec {
  const base = debugRing();
  const targetC = 2 * Math.PI * 1.53e11;
  const C = Math.round(targetC / CIRC_QUANTUM_M) * CIRC_QUANTUM_M;
  return {
    ...base,
    name: 'wasm-great-niven',
    seed: 0x4e4956454e52494dn,
    circumferenceM: C,
    radiusM: C / (Math.PI * 2),
    widthM: 1.6e9,
    rimWallHeightM: 1.6e6,
  };
}

describe('rim-spires wasm kernel', () => {
  afterEach(() => {
    resetRimSpiresWasmForTest();
    vi.restoreAllMocks();
  });

  it('embeds a <= 4,096 B zero-import static 1-page module matching build.ts --check', () => {
    const wasmBytes = getRimSpiresWasmBytes();
    const committed = new Uint8Array(readFileSync(join(wasmDir, 'spires-kernel.wasm')));
    expect(wasmBytes.byteLength).toBe(committed.byteLength);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
    expect(Array.from(wasmBytes.subarray(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d]);
    expect(
      Array.from(decodeRimSpiresWasmBase64(Buffer.from(committed).toString('base64'))),
    ).toEqual(Array.from(committed));

    const mod = getRimSpiresWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      const inst = new WebAssembly.Instance(mod, {});
      const mem = inst.exports.mem;
      expect(mem).toBeInstanceOf(WebAssembly.Memory);
      expect((mem as WebAssembly.Memory).buffer.byteLength).toBe(65_536);
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('maintains 0-ULP bitwise output and exact split counts against pure TS across Niven/debug/seam/cap cases', () => {
    const dbg = debugRing();
    const niven = greatNivenRing();
    const airless: RingSpec = {
      ...niven,
      atmosphere: { ...niven.atmosphere, density: 0, haze: 0 },
    };
    const hazy: RingSpec = {
      ...dbg,
      atmosphere: { ...dbg.atmosphere, density: 1.6, haze: 0.9 },
    };
    const evenSmall: RingSpec = {
      ...dbg,
      circumferenceM: 19_200,
      rimWallHeightM: 1_000,
    };

    const cases: Array<{
      readonly name: string;
      readonly ring: RingSpec;
      readonly cam: RingPos;
      readonly yaw: number;
      readonly fov: number;
      readonly cap?: number;
    }> = [
      {
        name: 'debug-ring-spinward',
        ring: dbg,
        cam: { ts0: 10, s: 12.5, u: 1200, h: 80 },
        yaw: 0.4,
        fov: 1.15,
      },
      {
        name: 'even-small-ring-antispinward',
        ring: evenSmall,
        cam: { ts0: 25, s: 32, u: -800, h: 60 },
        yaw: -0.9,
        fov: 1.2,
      },
      {
        name: 'great-niven-mid',
        ring: niven,
        cam: { ts0: 42_000_000, s: 17.25, u: 7.99e8, h: 500 },
        yaw: 1.2,
        fov: 1.2,
      },
      {
        name: 'great-niven-wrap-before-seam',
        ring: niven,
        cam: { ts0: Math.floor(niven.circumferenceM / 64) - 1, s: 52.5, u: -7.99e8, h: 450 },
        yaw: -0.7,
        fov: 1.1,
      },
      {
        name: 'great-niven-wrap-after-seam',
        ring: niven,
        cam: { ts0: 0, s: 5.5, u: -7.99e8, h: 450 },
        yaw: -0.7,
        fov: 1.1,
      },
      {
        name: 'great-niven-airless-capped',
        ring: airless,
        cam: { ts0: 120_000, s: 4, u: 0, h: 200 },
        yaw: 0,
        fov: 1.25,
        cap: 18,
      },
      {
        name: 'hazy-nan-yaw-fallback',
        ring: hazy,
        cam: { ts0: 5, s: 0, u: -0, h: 90 },
        yaw: Number.NaN,
        fov: 1.2,
      },
    ];

    for (const c of cases) {
      const sWasm = createRimSpiresPackScratch(c.cap);
      const rWasm: RimSpiresPackResult = {
        totalCount: -1,
        spinwardCount: -1,
        antispinwardCount: -1,
      };
      setRimSpiresWasmDisabledForTest(false);
      const nWasm = packRimSpiresInto(c.ring, c.cam, c.yaw, c.fov, sWasm, rWasm);

      const sTs = createRimSpiresPackScratch(c.cap);
      const rTs: RimSpiresPackResult = { totalCount: -1, spinwardCount: -1, antispinwardCount: -1 };
      setRimSpiresWasmDisabledForTest(true);
      const nTs = packRimSpiresInto(c.ring, c.cam, c.yaw, c.fov, sTs, rTs);

      expect(nWasm, `${c.name} count`).toBe(nTs);
      expect(rWasm, `${c.name} outResult`).toEqual(rTs);
      expect(u32Bits(sWasm.instances, nWasm), `${c.name} 0-ULP instance bits`).toEqual(
        u32Bits(sTs.instances, nTs),
      );
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is missing, compilation throws, or inputs are non-finite', () => {
    const niven = greatNivenRing();
    const cam: RingPos = { ts0: 2000, s: 14, u: 7.98e8, h: 120 };

    setRimSpiresWasmDisabledForTest(true);
    const refScratch = createRimSpiresPackScratch();
    const refRes: RimSpiresPackResult = { totalCount: 0, spinwardCount: 0, antispinwardCount: 0 };
    const refCount = packRimSpiresInto(niven, cam, 0.8, 1.2, refScratch, refRes);
    const refBits = u32Bits(refScratch.instances, refCount);
    resetRimSpiresWasmForTest();

    // Missing WebAssembly global
    const origWa = globalThis.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      const sMissing = createRimSpiresPackScratch();
      const rMissing: RimSpiresPackResult = {
        totalCount: 0,
        spinwardCount: 0,
        antispinwardCount: 0,
      };
      const cMissing = packRimSpiresInto(niven, cam, 0.8, 1.2, sMissing, rMissing);
      expect(cMissing).toBe(refCount);
      expect(rMissing).toEqual(refRes);
      expect(u32Bits(sMissing.instances, cMissing)).toEqual(refBits);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWa,
        configurable: true,
        writable: true,
      });
    }

    // CSP compile error throw
    resetRimSpiresWasmForTest();
    vi.spyOn(WebAssembly, 'Module').mockImplementation(() => {
      throw new WebAssembly.CompileError('blocked by CSP');
    });
    const sCsp = createRimSpiresPackScratch();
    const rCsp: RimSpiresPackResult = { totalCount: 0, spinwardCount: 0, antispinwardCount: 0 };
    const cCsp = packRimSpiresInto(niven, cam, 0.8, 1.2, sCsp, rCsp);
    expect(cCsp).toBe(refCount);
    expect(rCsp).toEqual(refRes);
    expect(u32Bits(sCsp.instances, cCsp)).toEqual(refBits);

    // Non-finite & -0 inputs must never crash or produce NaN/Infinity
    resetRimSpiresWasmForTest();
    const sEdge = createRimSpiresPackScratch();
    expect(packRimSpiresInto(niven, { ts0: Number.NaN, s: 0, u: 0, h: 80 }, 0, 1.2, sEdge)).toBe(0);
    expect(
      packRimSpiresInto(niven, { ts0: 0, s: Number.POSITIVE_INFINITY, u: 0, h: 80 }, 0, 1.2, sEdge),
    ).toBe(0);
    const nEdge = packRimSpiresInto(niven, { ts0: -0, s: -0, u: -0, h: 80 }, -0, 1.2, sEdge);
    expect(nEdge).toBeGreaterThan(0);
    for (let i = 0; i < nEdge * RIM_SPIRE_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(sEdge.instances[i])).toBe(true);
    }
  });

  it('meets Rule-9 perfkit CPU budget for 200x packRimSpiresInto batches', async () => {
    const niven = greatNivenRing();
    const scratch = createRimSpiresPackScratch();
    const outRes: RimSpiresPackResult = { totalCount: 0, spinwardCount: 0, antispinwardCount: 0 };
    const cam: RingPos = { ts0: 42_000_000, s: 17.25, u: 7.99e8, h: 400 };

    const m = await measureBudget(
      () => {
        let total = 0;
        for (let i = 0; i < 200; i++) {
          total += packRimSpiresInto(niven, cam, 1.1, 1.2, scratch, outRes);
        }
        return total;
      },
      { rounds: 7, warmups: 3, pauseMs: 10 },
    );

    console.info(
      `[rim-spires wasm perf] 200x pack: ms=${m.ms.toFixed(4)}ms (norm=${m.normalisedMs.toFixed(4)}ms, perFrame=${(m.ms / 200).toFixed(4)}ms, count=${outRes.totalCount}, factor=${m.runnerFactor.toFixed(2)})`,
    );

    // Rule-9: real budget is 5.0 ms per 200x pack batch (0.025 ms/frame); CI asserts at 10x (50.0 ms).
    expect(m.normalisedMs).toBeLessThan(50.0);
  });
});
