// Zero-ULP Float32/Uint32 parity, zero-import WebAssembly budget, atob/Buffer-free decoding,
// multi-scratch interleaving, mid-stream TS fallback, and Rule-9 budget tests for
// `packages/render/src/cliff-spray/wasm/` (Refs #736, #3111).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  CLIFF_SPRAY_CAPS,
  CLIFF_SPRAY_INSTANCE_FLOATS,
  type CliffSprayHeightSampler,
  createCliffSprayScratch,
  isCliffSprayInOneillWindow,
  packCliffSprayInto,
} from './placement.ts';
import { RENDER_CLIFF_SPRAY_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  CLIFF_SPRAY_WASM_MAX_BYTES,
  CLIFF_SPRAY_WASM_MAX_PAGES,
  decodeCliffSprayWasmBase64,
  getCliffSprayWasmBytes,
  getCliffSprayWasmKernel,
  getCliffSprayWasmModule,
  isCliffSprayWasmActive,
  resetCliffSprayWasmForTests,
  setForceCliffSprayTsFallback,
} from './wasm/index.ts';

const cliffSprayDir = dirname(fileURLToPath(import.meta.url));

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

const STEEP_CLIFF: CliffSprayHeightSampler = (_ring, _absS, u) => 0.85 * (u - 32);
const MODERATE_MIXED_CLIFF: CliffSprayHeightSampler = (_ring, absS, u) => {
  if (Math.floor(absS / 64) % 4 === 0) return Number.NaN;
  return 0.55 * (u - 28) + Math.sin(absS * 0.03) * 4.0;
};

function assertPackedZeroUlp(a: Float32Array, b: Float32Array, count: number, label: string): void {
  const n = count * CLIFF_SPRAY_INSTANCE_FLOATS;
  const ua = new Uint32Array(a.buffer, a.byteOffset, n);
  const ub = new Uint32Array(b.buffer, b.byteOffset, n);
  for (let i = 0; i < n; i++) {
    expect(ua[i], `${label}[${i}] bit pattern`).toBe(ub[i]);
  }
}

describe('render/cliff-spray WASM placement kernel (#736, #3111)', () => {
  afterEach(() => {
    resetCliffSprayWasmForTests();
  });

  it('stays <= 4,096 B, 0 imports, static 1-page memory, atob/Buffer-free decoding, and matches .wat/.wasm', () => {
    const g = globalThis as { atob?: unknown; Buffer?: unknown };
    const origAtob = g.atob;
    const origBuffer = g.Buffer;
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    Object.defineProperty(globalThis, 'Buffer', { value: undefined, configurable: true });
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = decodeCliffSprayWasmBase64(RENDER_CLIFF_SPRAY_KERNEL_WASM_B64);
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
      Object.defineProperty(globalThis, 'Buffer', { value: origBuffer, configurable: true });
    }

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(CLIFF_SPRAY_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeCliffSprayWasmBase64('!!!')).toHaveLength(0);
    expect(decodeCliffSprayWasmBase64('éééé')).toHaveLength(0);
    expect(decodeCliffSprayWasmBase64('A')).toHaveLength(0);

    const committed = new Uint8Array(
      readFileSync(join(cliffSprayDir, 'wasm', 'cliff-spray-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);
    expect(Buffer.compare(committed, getCliffSprayWasmBytes())).toBe(0);

    const mod = getCliffSprayWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
      expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual([
        'mem',
        'prepCliffSprayCells',
        'evalCliffSprayCell',
        'packCliffSprayAnchors',
      ]);
    }

    const watCodeOnly = readFileSync(
      join(cliffSprayDir, 'wasm', 'cliff-spray-kernel.wat'),
      'utf8',
    ).replace(/;;.*$/gm, '');
    expect(watCodeOnly).toContain('(memory (export "mem") 1 1)');
    expect(watCodeOnly).not.toContain('memory.grow');

    const kernel = getCliffSprayWasmKernel();
    expect(kernel).not.toBeNull();
    expect(isCliffSprayWasmActive()).toBe(true);
    expect(kernel?.wasmByteLength).toBe(bytes.byteLength);
    expect(kernel?.outPacked.buffer.byteLength).toBe(CLIFF_SPRAY_WASM_MAX_PAGES * 65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(cliffSprayDir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('clamps out-of-range counts cleanly without trapping', () => {
    const kernel = getCliffSprayWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    kernel.cfgF64.fill(0);
    kernel.cfgI32.fill(0);
    kernel.cfgF64[0] = 20_480;
    kernel.cfgF64[6] = 640;
    kernel.cfgI32[8] = 9_999; // anchorCount
    kernel.cfgI32[9] = 9_999; // cappedMax

    expect(() => kernel.prepCliffSprayCells()).not.toThrow();
    expect(() => kernel.evalCliffSprayCell(-5, 0, 128, 2, 10, -2, 10, -2)).not.toThrow();
    expect(() => kernel.evalCliffSprayCell(999, 0, 128, 2, 10, -2, 10, -2)).not.toThrow();
    expect(() => kernel.packCliffSprayAnchors()).not.toThrow();

    kernel.cfgI32[9] = -3;
    expect(kernel.packCliffSprayAnchors()).toBe(0);
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or Module() throws', () => {
    resetCliffSprayWasmForTests();
    const g = globalThis as { WebAssembly?: unknown };
    const origWasm = g.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
    try {
      expect(getCliffSprayWasmModule()).toBeNull();
      expect(getCliffSprayWasmKernel()).toBeNull();
      expect(isCliffSprayWasmActive()).toBe(false);

      const scratch = createCliffSprayScratch();
      const res = packCliffSprayInto(debugRing(), 1200, 20, 128, STEEP_CLIFF, scratch);
      expect(res.visibleCount).toBeGreaterThan(15);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
    }

    resetCliffSprayWasmForTests();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm disallowed');
      },
      configurable: true,
    });
    try {
      expect(getCliffSprayWasmKernel()).toBeNull();
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
    }
  });

  it('matches TS 0-ULP Uint32Array and Object.is anchors across seams, moderate/NaN cliffs, caps, and Option B strips', () => {
    const cyl6: RingSpec = {
      ...debugRing(),
      seed: 0x4f4e_4549_4c4cn,
      circumferenceM: 20_480,
      radiusM: 20_480 / (Math.PI * 2),
      widthM: 32_000,
      ends: 'caps',
      bands: 6,
    };
    const cyl3: RingSpec = { ...cyl6, bands: 3 };

    const cases: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      camS: number;
      camU: number;
      maxInst: number;
      sampler: CliffSprayHeightSampler;
    }> = [
      {
        name: 'open ring seam wrap steep cliff high',
        ring: debugRing(),
        camS: debugRing().circumferenceM - 16,
        camU: 20,
        maxInst: CLIFF_SPRAY_CAPS.high,
        sampler: STEEP_CLIFF,
      },
      {
        name: 'moderate mixed slope + NaN holes low cap',
        ring: { ...debugRing(), seed: 0x1234_5678_9abcn },
        camS: 2_000,
        camU: 32,
        maxInst: CLIFF_SPRAY_CAPS.low,
        sampler: MODERATE_MIXED_CLIFF,
      },
      {
        name: 'Option B even bands=6',
        ring: cyl6,
        camS: cyl6.circumferenceM / 12,
        camU: 20,
        maxInst: CLIFF_SPRAY_CAPS.high,
        sampler: STEEP_CLIFF,
      },
      {
        name: 'Option B odd bands=3',
        ring: cyl3,
        camS: cyl3.circumferenceM * (4 / 12),
        camU: 24,
        maxInst: CLIFF_SPRAY_CAPS.high,
        sampler: STEEP_CLIFF,
      },
    ];

    for (const c of cases) {
      const sW = createCliffSprayScratch();
      const sT = createCliffSprayScratch();

      setForceCliffSprayTsFallback(false);
      expect(isCliffSprayWasmActive()).toBe(true);
      const rW = packCliffSprayInto(c.ring, c.camS, c.camU, c.maxInst, c.sampler, sW);

      setForceCliffSprayTsFallback(true);
      expect(isCliffSprayWasmActive()).toBe(false);
      const rT = packCliffSprayInto(c.ring, c.camS, c.camU, c.maxInst, c.sampler, sT);

      expect(rW.visibleCount, c.name).toBe(rT.visibleCount);
      expect(sW.anchorCount, c.name).toBe(sT.anchorCount);
      assertPackedZeroUlp(sW.packed, sT.packed, rW.visibleCount, c.name);

      for (let i = 0; i < sW.anchorCount; i++) {
        const aW = sW.anchors[i];
        const aT = sT.anchors[i];
        expect(aW).toBeDefined();
        expect(aT).toBeDefined();
        if (aW && aT) {
          expect(Object.is(aW.absS, aT.absS)).toBe(true);
          expect(Object.is(aW.u, aT.u)).toBe(true);
          expect(Object.is(aW.heightM, aT.heightM)).toBe(true);
          expect(Object.is(aW.strength, aT.strength)).toBe(true);
          expect(isCliffSprayInOneillWindow(c.ring, aW.absS)).toBe(false);
        }
      }

      // Warm sub-cell frame parity
      setForceCliffSprayTsFallback(false);
      const wWarm = packCliffSprayInto(
        c.ring,
        c.camS + 0.5,
        c.camU + 0.25,
        c.maxInst,
        c.sampler,
        sW,
      );
      setForceCliffSprayTsFallback(true);
      const tWarm = packCliffSprayInto(
        c.ring,
        c.camS + 0.5,
        c.camU + 0.25,
        c.maxInst,
        c.sampler,
        sT,
      );
      expect(wWarm.cacheHit).toBe(true);
      expect(tWarm.cacheHit).toBe(true);
      expect(wWarm.visibleCount).toBe(tWarm.visibleCount);
      assertPackedZeroUlp(sW.packed, sT.packed, wWarm.visibleCount, `${c.name} warm`);
    }
  });

  it('isolates interleaved scratches and mid-stream TS <-> WASM toggles at 0 ULP', () => {
    const ringA: RingSpec = { ...debugRing(), seed: 7001n };
    const ringB: RingSpec = { ...debugRing(), seed: 8002n };
    const soloA = createCliffSprayScratch();
    const soloB = createCliffSprayScratch();
    const interA = createCliffSprayScratch();
    const interB = createCliffSprayScratch();

    packCliffSprayInto(ringA, 1200, 20, 128, STEEP_CLIFF, soloA);
    const rSoloA = packCliffSprayInto(ringA, 1201, 20, 128, STEEP_CLIFF, soloA);
    packCliffSprayInto(ringB, 2400, 24, 128, STEEP_CLIFF, soloB);
    const rSoloB = packCliffSprayInto(ringB, 2401, 24, 128, STEEP_CLIFF, soloB);

    packCliffSprayInto(ringA, 1200, 20, 128, STEEP_CLIFF, interA);
    packCliffSprayInto(ringB, 2400, 24, 128, STEEP_CLIFF, interB);
    const rInterA = packCliffSprayInto(ringA, 1201, 20, 128, STEEP_CLIFF, interA);
    const rInterB = packCliffSprayInto(ringB, 2401, 24, 128, STEEP_CLIFF, interB);
    expect(rInterA.visibleCount).toBe(rSoloA.visibleCount);
    expect(rInterB.visibleCount).toBe(rSoloB.visibleCount);
    assertPackedZeroUlp(interA.packed, soloA.packed, rInterA.visibleCount, 'interleaved A');
    assertPackedZeroUlp(interB.packed, soloB.packed, rInterB.visibleCount, 'interleaved B');

    const tsRef = createCliffSprayScratch();
    const togScratch = createCliffSprayScratch();
    for (let f = 0; f < 6; f++) {
      const s = 1200 + f * 32;
      setForceCliffSprayTsFallback(true);
      const rRef = packCliffSprayInto(ringA, s, 20, 128, STEEP_CLIFF, tsRef);
      setForceCliffSprayTsFallback(f % 2 === 0);
      const rTog = packCliffSprayInto(ringA, s, 20, 128, STEEP_CLIFF, togScratch);
      expect(rTog.visibleCount).toBe(rRef.visibleCount);
      assertPackedZeroUlp(togScratch.packed, tsRef.packed, rTog.visibleCount, `toggle f=${f}`);
    }
  });

  it('meets Rule-9 warm & cold CPU pack budgets via measureBudget', async () => {
    const ring = debugRing();
    const warmW = createCliffSprayScratch();
    const warmT = createCliffSprayScratch();
    const coldW = createCliffSprayScratch();
    const coldT = createCliffSprayScratch();

    setForceCliffSprayTsFallback(false);
    expect(isCliffSprayWasmActive()).toBe(true);
    packCliffSprayInto(ring, 1200, 20, 128, STEEP_CLIFF, warmW);
    const wWarm = await measureBudget(
      () => {
        for (let f = 0; f < 50; f++) {
          packCliffSprayInto(ring, 1200.25, 20, 128, STEEP_CLIFF, warmW);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    setForceCliffSprayTsFallback(true);
    packCliffSprayInto(ring, 1200, 20, 128, STEEP_CLIFF, warmT);
    const tWarm = await measureBudget(
      () => {
        for (let f = 0; f < 50; f++) {
          packCliffSprayInto(ring, 1200.25, 20, 128, STEEP_CLIFF, warmT);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    setForceCliffSprayTsFallback(false);
    const wCold = await measureBudget(
      () => {
        coldW.cacheValid = false;
        packCliffSprayInto(ring, 1200, 20, 128, STEEP_CLIFF, coldW);
      },
      { rounds: 8, warmups: 2, pauseMs: 5 },
    );

    setForceCliffSprayTsFallback(true);
    const tCold = await measureBudget(
      () => {
        coldT.cacheValid = false;
        packCliffSprayInto(ring, 1200, 20, 128, STEEP_CLIFF, coldT);
      },
      { rounds: 8, warmups: 2, pauseMs: 5 },
    );

    const warmWasmNorm = wWarm.normalisedMs / 50;
    const warmTsNorm = tWarm.normalisedMs / 50;
    const warmSpeedup = warmWasmNorm > 0 ? warmTsNorm / warmWasmNorm : 1;
    const coldSpeedup = wCold.normalisedMs > 0 ? tCold.normalisedMs / wCold.normalisedMs : 1;

    // Real warm budget: < 0.15 ms/frame (10x CI = 1.5 ms); cold rebuild < 1.5 ms (10x CI = 15.0 ms).
    console.log(
      `[render cliff-spray wasm] warm wasm=${(wWarm.ms / 50).toFixed(4)} ms (norm=${warmWasmNorm.toFixed(4)} ms) vs ts=${warmTsNorm.toFixed(4)} ms (${warmSpeedup.toFixed(2)}x); cold wasm=${wCold.ms.toFixed(4)} ms (norm=${wCold.normalisedMs.toFixed(4)} ms) vs ts=${tCold.normalisedMs.toFixed(4)} ms (${coldSpeedup.toFixed(2)}x)`,
    );
    expect(warmWasmNorm).toBeLessThan(1.5);
    expect(wCold.normalisedMs).toBeLessThan(15.0);
  });
});
