import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { skyPresetById } from '../../sky/presets.ts';
import { buildAtmosLutsCpu, buildAtmosLutsCpuTs } from '../lut.ts';
import { ATMOS_LUT_KERNEL_WASM_B64 } from './bytes.ts';
import {
  getAtmosLutWasmBytes,
  resetAtmosLutWasmCacheForTests,
  tryBuildAtmosLutsWasm,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function resolveWasmObjdump(): string | null {
  for (const bin of ['wasm-objdump', '/opt/homebrew/bin/wasm-objdump']) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Check next candidate binary.
    }
  }
  return null;
}

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function assertCloseF32(actual: Float32Array, expected: Float32Array, label: string): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i] ?? 0;
    const e = expected[i] ?? 0;
    const tol = Math.max(1e-6, Math.abs(e) * 1e-6);
    expect(Math.abs(a - e), `${label}[${i}]: ${a} vs ${e}`).toBeLessThanOrEqual(tol);
  }
}

describe('atmosphere LUT zero-import WASM kernel', () => {
  const tuned = skyPresetById('tuned').spec;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetAtmosLutWasmCacheForTests();
  });

  it('stays <= 4,096 B, has zero imports, matches .wasm on disk, and decodes without atob', () => {
    const bytes = getAtmosLutWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(bytes[0]).toBe(0x00);
    expect(bytes[1]).toBe(0x61);
    expect(bytes[2]).toBe(0x73);
    expect(bytes[3]).toBe(0x6d);
    expect(WebAssembly.validate(bytes as BufferSource)).toBe(true);

    const mod = new WebAssembly.Module(bytes as BufferSource);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('buildAtmosLuts');

    const onDisk = readFileSync(join(wasmDir, 'lut-kernel.wasm'));
    const b64Bytes = Buffer.from(ATMOS_LUT_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(b64Bytes, onDisk)).toBe(0);
    expect(Buffer.compare(Buffer.from(bytes), onDisk)).toBe(0);

    vi.stubGlobal('atob', undefined);
    expect(Buffer.compare(Buffer.from(getAtmosLutWasmBytes()), onDisk)).toBe(0);

    const hasWat = (() => {
      for (const bin of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
        try {
          execFileSync(bin, ['--version'], { stdio: 'ignore' });
          return true;
        } catch {
          // Check next candidate binary.
        }
      }
      return false;
    })();
    if (hasWat) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    const watSrc = stripWatComments(readFileSync(join(wasmDir, 'lut-kernel.wat'), 'utf8'));
    const watSimdMatches = watSrc.match(/\b(?:v128|f32x4|f64x2|i32x4|i64x2|i16x8|i8x16)\./g) ?? [];
    expect(watSimdMatches.length).toBeGreaterThan(0);
    expect(watSrc).not.toMatch(/\b(?:relaxed_|laneselect|qfma|qfms|dot_bf16)/);
    expect(watSrc).not.toMatch(/\bmemory\.grow\b/);

    const objdump = resolveWasmObjdump();
    if (objdump) {
      const disasm = execFileSync(objdump, ['-d', join(wasmDir, 'lut-kernel.wasm')], {
        encoding: 'utf8',
      });
      const binSimdMatches =
        disasm.match(/\b(?:v128|f32x4|f64x2|i32x4|i64x2|i16x8|i8x16)\./g) ?? [];
      expect(binSimdMatches.length).toBeGreaterThan(0);
      expect(disasm).not.toMatch(/\b(?:relaxed|laneselect|qfma|qfms|dot_bf16)/);
      expect(disasm).not.toMatch(/\bmemory\.grow\b/);
    }
  });

  it('matches TS buildAtmosLutsCpu across presets, vacuum, extreme optical depths, and NaN/neg edges', () => {
    const cases: Array<{
      label: string;
      ring: RingSpec;
      star?: readonly [number, number, number];
    }> = [
      { label: 'great', ring: skyPresetById('great').spec },
      { label: 'orbital', ring: skyPresetById('orbital').spec },
      { label: 'tuned', ring: tuned },
      { label: 'small', ring: skyPresetById('small').spec },
      { label: 'star-override', ring: tuned, star: [1.2, 0.85, 0.6] },
      {
        label: 'vacuum',
        ring: {
          ...tuned,
          atmosphere: { ...tuned.atmosphere, density: 0, haze: 0 },
        },
      },
      {
        label: 'thick-clamped',
        ring: {
          ...tuned,
          atmosphere: { ...tuned.atmosphere, density: 100, haze: 100 },
        },
      },
      {
        label: 'non-finite-channels',
        ring: {
          ...tuned,
          atmosphere: {
            ...tuned.atmosphere,
            tintRGB: [Number.NaN, -0.5, Number.POSITIVE_INFINITY],
          },
          star: {
            ...tuned.star,
            colorRGB: [Number.NEGATIVE_INFINITY, 0.8, Number.NaN],
          },
        },
      },
    ];

    for (const c of cases) {
      const wasm = buildAtmosLutsCpu(c.ring, c.star);
      const ts = buildAtmosLutsCpuTs(c.ring, c.star);
      expect(wasm.width).toBe(ts.width);
      expect(wasm.height).toBe(ts.height);
      expect(wasm.verticalTau).toBe(ts.verticalTau);
      assertCloseF32(wasm.transmittance, ts.transmittance, `${c.label}.transmittance`);
      assertCloseF32(wasm.dayScatter, ts.dayScatter, `${c.label}.dayScatter`);
      assertCloseF32(wasm.warmDelta, ts.warmDelta, `${c.label}.warmDelta`);
    }

    // Out-of-bounds grid dimensions reject cleanly with null without writing memory.
    expect(tryBuildAtmosLutsWasm(0, 64, 0.25, [0.4, 0.7, 1], [1, 1, 1])).toBeNull();
    expect(tryBuildAtmosLutsWasm(512, 64, 0.25, [0.4, 0.7, 1], [1, 1, 1])).toBeNull();
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or Module throws', () => {
    const ref = buildAtmosLutsCpuTs(tuned);

    vi.stubGlobal('WebAssembly', undefined);
    resetAtmosLutWasmCacheForTests();
    expect(tryBuildAtmosLutsWasm(256, 64, 0.25, [0.4, 0.7, 1], [1, 1, 1])).toBeNull();
    const viaUndefined = buildAtmosLutsCpu(tuned);
    expect(viaUndefined.transmittance).toEqual(ref.transmittance);
    expect(viaUndefined.dayScatter).toEqual(ref.dayScatter);
    expect(viaUndefined.warmDelta).toEqual(ref.warmDelta);

    vi.unstubAllGlobals();
    const spy = vi.spyOn(WebAssembly, 'Module').mockImplementation(
      class {
        constructor() {
          throw new Error('CompileError: sync compilation disallowed');
        }
      } as unknown as typeof WebAssembly.Module,
    );
    resetAtmosLutWasmCacheForTests();
    expect(tryBuildAtmosLutsWasm(256, 64, 0.25, [0.4, 0.7, 1], [1, 1, 1])).toBeNull();
    const viaThrow = buildAtmosLutsCpu(tuned);
    expect(viaThrow.dayScatter).toEqual(ref.dayScatter);
    spy.mockRestore();
  });

  it('bounds linear memory statically at 12 pages and rejects growth (#5830)', () => {
    const mod = new WebAssembly.Module(getAtmosLutWasmBytes() as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(12 * 65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);
  });

  it('builds 256x64 atmosphere LUTs well within Rule-9 normalised CPU budget', async () => {
    // Real budget <= 1.0 ms; 10x shared-CI ceiling = 10.0 ms (AGENTS.md rule 9).
    const m = await measureBudget(() => buildAtmosLutsCpu(tuned));
    expect(m.normalisedMs).toBeLessThan(10.0);
  });
});
