// Float32/Uint32 parity, zero-import WebAssembly budget, atob/Buffer-free decoding,
// multi-scratch isolation, mid-stream TS fallback, and Rule-9 budget tests for
// `packages/render/src/fog-bow/wasm/` (Refs #736, #3111).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { createFogBowScratch, packFogBowInto } from './model.ts';
import { FOG_BOW_UNIFORM_FLOATS, type FogBowDebugOverride } from './types.ts';
import { RENDER_FOG_BOW_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeFogBowWasmBase64,
  FOG_BOW_WASM_MAX_BYTES,
  FOG_BOW_WASM_MAX_PAGES,
  getFogBowWasmBytes,
  getFogBowWasmKernel,
  getFogBowWasmModule,
  isFogBowWasmActive,
  resetFogBowWasmForTests,
  setForceFogBowTsFallback,
} from './wasm/index.ts';

const fogBowDir = dirname(fileURLToPath(import.meta.url));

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

function openDayRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 2_000_000,
    circumferenceM: 2_000_000 * 2 * Math.PI,
    ends: undefined,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
    ...overrides,
  };
}

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 500,
    yaw: Math.PI,
    pitch: -0.5,
    fovRad: 1.2,
    timeS: 0,
    ...overrides,
  } as ViewState;
}

function assertPackedZeroUlp(a: Float32Array, b: Float32Array, label: string): void {
  const ua = new Uint32Array(a.buffer, a.byteOffset, FOG_BOW_UNIFORM_FLOATS);
  const ub = new Uint32Array(b.buffer, b.byteOffset, FOG_BOW_UNIFORM_FLOATS);
  for (let i = 0; i < FOG_BOW_UNIFORM_FLOATS; i++) {
    expect(ua[i], `${label}[${i}] bit pattern`).toBe(ub[i]);
  }
}

describe('render/fog-bow WASM uniform kernel (#736, #3111)', () => {
  afterEach(() => {
    resetFogBowWasmForTests();
  });

  it('stays <= 4,096 B, 0 imports, static 1-page memory, atob/Buffer-free decoding, and matches .wat/.wasm', () => {
    const g = globalThis as { atob?: unknown; Buffer?: unknown };
    const origAtob = g.atob;
    const origBuffer = g.Buffer;
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    Object.defineProperty(globalThis, 'Buffer', { value: undefined, configurable: true });
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = decodeFogBowWasmBase64(RENDER_FOG_BOW_KERNEL_WASM_B64);
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
      Object.defineProperty(globalThis, 'Buffer', { value: origBuffer, configurable: true });
    }

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(FOG_BOW_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeFogBowWasmBase64('!!!')).toHaveLength(0);
    expect(decodeFogBowWasmBase64('éééé')).toHaveLength(0);
    expect(decodeFogBowWasmBase64('A')).toHaveLength(0);

    const committed = new Uint8Array(readFileSync(join(fogBowDir, 'wasm', 'fog-bow-kernel.wasm')));
    expect(Buffer.compare(committed, bytes)).toBe(0);
    expect(Buffer.compare(committed, getFogBowWasmBytes())).toBe(0);

    const mod = getFogBowWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
      expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual([
        'mem',
        'packFogBowUniforms',
      ]);
    }

    const watCodeOnly = readFileSync(join(fogBowDir, 'wasm', 'fog-bow-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(watCodeOnly).toContain('(memory (export "mem") 1 1)');
    expect(watCodeOnly).not.toContain('memory.grow');

    const kernel = getFogBowWasmKernel();
    expect(kernel).not.toBeNull();
    expect(isFogBowWasmActive()).toBe(true);
    expect(kernel?.wasmByteLength).toBe(bytes.byteLength);
    expect(kernel?.outPacked.buffer.byteLength).toBe(FOG_BOW_WASM_MAX_PAGES * 65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(fogBowDir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('guards degenerate inputs and clamps without trapping', () => {
    const kernel = getFogBowWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    kernel.cfgF64.fill(0);
    kernel.cfgI32.fill(0);
    kernel.cfgF64[8] = 1920;
    kernel.cfgF64[9] = 1080;
    kernel.cfgF64[10] = 1.0;
    expect(() => kernel.packFogBowUniforms()).not.toThrow();

    kernel.cfgF64[0] = 1e12;
    kernel.cfgF64[1] = -1e12;
    kernel.cfgF64[2] = 1e12;
    kernel.cfgF64[3] = 1.0;
    kernel.cfgF64[4] = 500;
    kernel.cfgF64[5] = 0.25;
    kernel.cfgF64[6] = -0.3;
    kernel.cfgF64[7] = 10.0;
    expect(() => kernel.packFogBowUniforms()).not.toThrow();
    for (let i = 0; i < FOG_BOW_UNIFORM_FLOATS; i++) {
      expect(Number.isFinite(kernel.outPacked[i])).toBe(true);
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or Module() throws', () => {
    const scratch = createFogBowScratch();
    const out = new Float32Array(FOG_BOW_UNIFORM_FLOATS);
    // Warm upstream @arcward/detmath (used by lightAtInto) before hiding WebAssembly for fog-bow fallback check.
    packFogBowInto(
      openDayRing(),
      baseView(),
      12,
      1920,
      1080,
      false,
      { sunElevRad: 0.5, sunAzRad: 0 },
      scratch,
      out,
    );

    resetFogBowWasmForTests();
    const g = globalThis as { WebAssembly?: unknown };
    const origWasm = g.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
    try {
      expect(getFogBowWasmModule()).toBeNull();
      expect(getFogBowWasmKernel()).toBeNull();
      expect(isFogBowWasmActive()).toBe(false);

      const res = packFogBowInto(
        openDayRing(),
        baseView(),
        12,
        1920,
        1080,
        false,
        { sunElevRad: 0.5, sunAzRad: 0 },
        scratch,
        out,
      );
      expect(res.active).toBe(true);
      expect(res.reason).toBe('active');
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
    }

    resetFogBowWasmForTests();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm disallowed');
      },
      configurable: true,
    });
    try {
      expect(getFogBowWasmKernel()).toBeNull();
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
    }
  });

  it('matches TS 0-ULP Uint32Array and scalar outputs across gates, orbital sun, overrides, and reducedMotion', () => {
    const base = openDayRing();
    const altSeed = openDayRing({ seed: 0xfeed_face_cafebaben });
    const thinAtmo = openDayRing({ atmosphere: { ...base.atmosphere, density: 0.15 } });
    const cases: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      view: ViewState;
      timeS: number;
      w: number;
      h: number;
      rm: boolean;
      ovr: FogBowDebugOverride | null;
    }> = [
      {
        name: 'override anti-solar active',
        ring: base,
        view: baseView({ h: 600, yaw: 0, pitch: 0 }),
        timeS: 42,
        w: 1920,
        h: 1080,
        rm: false,
        ovr: { sunElevRad: 0.25, sunAzRad: Math.PI },
      },
      {
        name: 'orbital sun sweep thin air reducedMotion',
        ring: altSeed,
        view: baseView({ s: 25_000, u: 120, h: 350, yaw: -2.4, pitch: -0.25, fovRad: 1.4 }),
        timeS: 21_600,
        w: 1280,
        h: 720,
        rm: true,
        ovr: null,
      },
      {
        name: 'away-from-antisolar gate',
        ring: base,
        view: baseView({ yaw: 0, pitch: 0.5, fovRad: 1.0 }),
        timeS: 0,
        w: 1920,
        h: 1080,
        rm: false,
        ovr: { sunElevRad: 0.5, sunAzRad: 0 },
      },
      {
        name: 'night gate',
        ring: base,
        view: baseView(),
        timeS: 0,
        w: 1920,
        h: 1080,
        rm: false,
        ovr: { sunElevRad: 0.01, sunAzRad: 0 },
      },
      {
        name: 'disabled gate',
        ring: thinAtmo,
        view: baseView(),
        timeS: 0,
        w: 1920,
        h: 1080,
        rm: false,
        ovr: { sunElevRad: 0.5, sunAzRad: 0, strength: 0 },
      },
      {
        name: 'time wrap negative & custom ovrTime',
        ring: altSeed,
        view: baseView({ h: 900, yaw: 1.9, pitch: -0.4 }),
        timeS: 42,
        w: 2560,
        h: 1440,
        rm: false,
        ovr: { sunElevRad: 0.48, sunAzRad: -1.1, strength: 0.75, timeS: -125.5 },
      },
    ];

    const outW = new Float32Array(FOG_BOW_UNIFORM_FLOATS);
    const outT = new Float32Array(FOG_BOW_UNIFORM_FLOATS);
    const sW = createFogBowScratch();
    const sT = createFogBowScratch();

    for (const c of cases) {
      outW.fill(0);
      outT.fill(0);
      setForceFogBowTsFallback(false);
      expect(isFogBowWasmActive()).toBe(true);
      const rW = packFogBowInto(c.ring, c.view, c.timeS, c.w, c.h, c.rm, c.ovr, sW, outW);

      setForceFogBowTsFallback(true);
      expect(isFogBowWasmActive()).toBe(false);
      const rT = packFogBowInto(c.ring, c.view, c.timeS, c.w, c.h, c.rm, c.ovr, sT, outT);

      expect(rW.active, c.name).toBe(rT.active);
      expect(rW.reason, c.name).toBe(rT.reason);
      expect(Object.is(rW.sunElevRad, rT.sunElevRad), `${c.name} sunElev`).toBe(true);
      expect(Object.is(rW.strength, rT.strength), `${c.name} strength`).toBe(true);
      if (rW.active) {
        assertPackedZeroUlp(outW, outT, c.name);
      }
    }
  });

  it('isolates multi-ring seeds across scratches and mid-stream TS <-> WASM toggles', () => {
    const ringA = openDayRing({ seed: 101n });
    const ringB = openDayRing({ seed: 202n });
    const view = baseView({ yaw: 0.1, pitch: -0.35 });
    const ovr = { sunElevRad: 0.4, sunAzRad: Math.PI };
    const outA = new Float32Array(FOG_BOW_UNIFORM_FLOATS);
    const outB = new Float32Array(FOG_BOW_UNIFORM_FLOATS);
    const s = createFogBowScratch();

    for (let f = 0; f < 6; f++) {
      const r = f % 2 === 0 ? ringA : ringB;
      setForceFogBowTsFallback(true);
      packFogBowInto(r, view, f, 1920, 1080, false, ovr, s, outB);
      setForceFogBowTsFallback(f % 3 === 0);
      packFogBowInto(r, view, f, 1920, 1080, false, ovr, s, outA);
      assertPackedZeroUlp(outA, outB, `toggle f=${f}`);
    }
  });

  it('meets Rule-9 CPU packing budget via measureBudget', async () => {
    const ring = openDayRing();
    const view = baseView();
    const scratchW = createFogBowScratch();
    const scratchT = createFogBowScratch();
    const outW = new Float32Array(FOG_BOW_UNIFORM_FLOATS);
    const outT = new Float32Array(FOG_BOW_UNIFORM_FLOATS);
    const override = { sunElevRad: 0.5, sunAzRad: 0 };
    const n = 200;

    setForceFogBowTsFallback(false);
    expect(isFogBowWasmActive()).toBe(true);
    const mW = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packFogBowInto(ring, view, 42 + i * 0.016, 1920, 1080, false, override, scratchW, outW);
      }
    });

    setForceFogBowTsFallback(true);
    const mT = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packFogBowInto(ring, view, 42 + i * 0.016, 1920, 1080, false, override, scratchT, outT);
      }
    });

    const wasmNormMs = mW.normalisedMs / n;
    const tsNormMs = mT.normalisedMs / n;
    const ratio = wasmNormMs > 0 ? tsNormMs / wasmNormMs : 1;
    // Real budget: < 0.05 ms/frame (50,000 ns); CI cap is 10x = 0.5 ms per Rule 9.
    console.info(
      `[render fog-bow wasm] wasm=${(wasmNormMs * 1e6).toFixed(1)} ns/frame (norm=${wasmNormMs.toFixed(5)} ms) vs ts=${(tsNormMs * 1e6).toFixed(1)} ns/frame (${ratio.toFixed(2)}x)`,
    );
    expect(wasmNormMs).toBeLessThan(0.5);
  });
});
