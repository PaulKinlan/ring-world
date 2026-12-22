import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import {
  disposeFeaturesWasmInstances,
  evalBaseHeightAbsWasm,
  getFeaturesProbeKernelWasmBytes,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

describe('features-probe-kernel SIMD & idle disposal (#6803)', () => {
  it('uses fixed-width SIMD (v128 > 0, relaxed == 0, 0 memory.grow), stays <= 4,096 B, and passes build.ts --check', () => {
    const wat = readFileSync(join(wasmDir, 'features-probe-kernel.wat'), 'utf8');
    const v128Ops = wat.match(/\b(?:v128|i32x4|i64x2|f32x4|f64x2)\.[a-z0-9_]+/g) ?? [];
    const relaxedOps = wat.match(/\b[a-z0-9_]+\.relaxed_[a-z0-9_]+/g) ?? [];
    const growOps = wat.match(/memory\.grow/g) ?? [];
    expect(v128Ops.length).toBeGreaterThan(0);
    expect(relaxedOps.length).toBe(0);
    expect(growOps.length).toBe(0);

    const probeBytes = getFeaturesProbeKernelWasmBytes();
    expect(probeBytes.byteLength).toBeGreaterThan(0);
    expect(probeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(probeBytes)).toBe(true);

    execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
  });

  it('checks committed kernels without wat2wasm but still requires it to regenerate them', () => {
    const build = join(wasmDir, 'build.ts');
    const env = { ...process.env, ARCWARD_WAT2WASM: join(wasmDir, 'missing-wat2wasm') };
    const output = execFileSync(process.execPath, [build, '--check'], { env, encoding: 'utf8' });
    expect(output).toContain('wat2wasm absent');
    expect(() => execFileSync(process.execPath, [build], { env, stdio: 'pipe' })).toThrow(
      /wat2wasm not found/,
    );
  });

  it('releases and re-instantiates probe WASM instance after 1,000 ms idle while preserving bit-exact output', () => {
    const ctx = ringContext(ringSpecFromName('features-probe-idle', presets.small).spec);
    vi.useFakeTimers();
    try {
      disposeFeaturesWasmInstances();
      const OrigInstance = WebAssembly.Instance;
      let instCount = 0;
      const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInstance(
        m: WebAssembly.Module,
        imports?: WebAssembly.Imports,
      ) {
        const inst = new OrigInstance(m, imports);
        if ('evalBaseAt' in inst.exports) instCount++;
        return inst;
      } as unknown as typeof WebAssembly.Instance);
      try {
        const a = evalBaseHeightAbsWasm(ctx, 128, 0, 6);
        expect(a).not.toBeNull();
        expect(instCount).toBe(1);
        vi.advanceTimersByTime(500);
        const b = evalBaseHeightAbsWasm(ctx, 128, 0, 6);
        expect(instCount).toBe(1);
        expect(Object.is(b, a)).toBe(true);
        vi.advanceTimersByTime(1000);
        const c = evalBaseHeightAbsWasm(ctx, 128, 0, 6);
        expect(instCount).toBe(2);
        expect(Object.is(c, a)).toBe(true);
      } finally {
        spy.mockRestore();
      }
    } finally {
      vi.useRealTimers();
      disposeFeaturesWasmInstances();
    }
  });
});
