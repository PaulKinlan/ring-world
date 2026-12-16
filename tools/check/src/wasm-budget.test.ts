import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkWasmBudget,
  LEGACY_ALLOWED_WASM_IMPORTS,
  listWasmFiles,
  MAX_WASM_MEMORY_PAGES,
  parseWasmHeaderAndImports,
  SCALAR_ONLY_WASM_ALLOWLIST,
  scanWasmDefinedMemories,
  scanWasmSimdOpcodes,
} from './wasm-budget.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const Wasm = (
  globalThis as unknown as { readonly WebAssembly: { validate(bytes: Uint8Array): boolean } }
).WebAssembly;

function encodeVarUint(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return out;
}

function buildSynthWasm(opts: {
  readonly simd: boolean;
  readonly memory?: { readonly initial: number; readonly max?: number };
}): Uint8Array {
  const typePayload = opts.simd
    ? [0x01, 0x60, 0x02, 0x7b, 0x7b, 0x01, 0x7b]
    : [0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f];
  const funcPayload = [0x01, 0x00];
  const memSection = opts.memory
    ? (() => {
        const payload =
          opts.memory.max === undefined
            ? [0x01, 0x00, ...encodeVarUint(opts.memory.initial)]
            : [
                0x01,
                0x01,
                ...encodeVarUint(opts.memory.initial),
                ...encodeVarUint(opts.memory.max),
              ];
        return [0x05, ...encodeVarUint(payload.length), ...payload];
      })()
    : [];
  const body = opts.simd
    ? [0x00, 0x20, 0x00, 0x20, 0x01, 0xfd, ...encodeVarUint(0xe4), 0x0b] // f32x4.add
    : [0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b]; // i32.add
  const codePayload = [0x01, ...encodeVarUint(body.length), ...body];
  return Uint8Array.from([
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    0x01,
    ...encodeVarUint(typePayload.length),
    ...typePayload,
    0x03,
    ...encodeVarUint(funcPayload.length),
    ...funcPayload,
    ...memSection,
    0x0a,
    ...encodeVarUint(codePayload.length),
    ...codePayload,
  ]);
}

describe('checkWasmBudget SIMD & bounded memory enforcement (#6818)', () => {
  it('enforces 100% Fixed-Width v128 SIMD (outside frozen detmath allowlist) and bounded memories across packages/ & tools/', () => {
    expect(Object.isFrozen(SCALAR_ONLY_WASM_ALLOWLIST)).toBe(true);
    expect(SCALAR_ONLY_WASM_ALLOWLIST).toEqual([
      'packages/detmath/wasm/detmath-elem.wasm',
      'packages/detmath/wasm/detmath-pow.wasm',
      'packages/detmath/wasm/detmath-rempio2.wasm',
      'packages/detmath/wasm/detmath-trig.wasm',
    ]);
    expect(checkWasmBudget(REPO_ROOT)).toEqual([]);

    const allFiles = [
      ...listWasmFiles(join(REPO_ROOT, 'packages')),
      ...listWasmFiles(join(REPO_ROOT, 'tools')),
    ];
    expect(allFiles.length).toBeGreaterThanOrEqual(150);
    for (const file of allFiles) {
      const mems = scanWasmDefinedMemories(readFileSync(file));
      expect(Array.isArray(mems), file).toBe(true);
      if (Array.isArray(mems)) {
        for (const mem of mems) {
          expect(mem.max, file).not.toBeNull();
          expect(mem.max ?? -1, file).toBeGreaterThanOrEqual(mem.initial);
          expect(mem.max ?? Infinity, file).toBeLessThanOrEqual(MAX_WASM_MEMORY_PAGES);
        }
      }
    }
  });

  it('rejects non-allowlisted scalar-only .wasm and accepts SCALAR_ONLY_WASM_ALLOWLIST detmath-elem.wasm', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'wasm-simd-guard-'));
    try {
      const scalarPkgDir = join(tmp, 'packages', 'sim', 'src', 'wasm');
      const scalarToolDir = join(tmp, 'tools', 'models', 'src', 'wasm');
      const detmathDir = join(tmp, 'packages', 'detmath', 'wasm');
      mkdirSync(scalarPkgDir, { recursive: true });
      mkdirSync(scalarToolDir, { recursive: true });
      mkdirSync(detmathDir, { recursive: true });

      const scalarBytes = buildSynthWasm({ simd: false, memory: { initial: 1, max: 1 } });
      expect(Wasm.validate(scalarBytes)).toBe(true);
      expect(scanWasmSimdOpcodes(scalarBytes)).toEqual({
        hasFixedWidthSimd: false,
        relaxedSimdOpcodes: [],
        relaxedSimdMnemonics: [],
      });

      writeFileSync(join(scalarPkgDir, 'scalar-bad.wat'), '(module (memory 1 1))');
      writeFileSync(join(scalarPkgDir, 'scalar-bad.wasm'), scalarBytes);

      writeFileSync(join(scalarToolDir, 'tool-scalar-bad.wat'), '(module (memory 1 1))');
      writeFileSync(join(scalarToolDir, 'tool-scalar-bad.wasm'), scalarBytes);

      copyFileSync(
        join(REPO_ROOT, 'packages/detmath/wasm/detmath-elem.wat'),
        join(detmathDir, 'detmath-elem.wat'),
      );
      copyFileSync(
        join(REPO_ROOT, 'packages/detmath/wasm/detmath-elem.wasm'),
        join(detmathDir, 'detmath-elem.wasm'),
      );

      const errors = checkWasmBudget(tmp);
      expect(
        errors.some(
          (e) =>
            e.includes('packages/sim/src/wasm/scalar-bad.wasm') &&
            e.includes('Fixed-Width v128 SIMD'),
        ),
      ).toBe(true);
      expect(
        errors.some(
          (e) =>
            e.includes('tools/models/src/wasm/tool-scalar-bad.wasm') &&
            e.includes('Fixed-Width v128 SIMD'),
        ),
      ).toBe(true);
      expect(errors.some((e) => e.includes('detmath-elem'))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects unbounded (memory 1), max < initial, and oversized max pages while accepting bounded SIMD (memory 1 16)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'wasm-mem-guard-'));
    try {
      const wasmDir = join(tmp, 'packages', 'render', 'src', 'wasm');
      mkdirSync(wasmDir, { recursive: true });

      const unboundedBin = buildSynthWasm({ simd: true, memory: { initial: 1 } });
      expect(Wasm.validate(unboundedBin)).toBe(true);
      writeFileSync(join(wasmDir, 'unbounded.wat'), '(module (memory 1))');
      writeFileSync(join(wasmDir, 'unbounded.wasm'), unboundedBin);

      const invertedBin = buildSynthWasm({ simd: true, memory: { initial: 4, max: 2 } });
      writeFileSync(join(wasmDir, 'inverted.wat'), '(module (memory 4 2))');
      writeFileSync(join(wasmDir, 'inverted.wasm'), invertedBin);

      const oversizedPagesBin = buildSynthWasm({
        simd: true,
        memory: { initial: 1, max: MAX_WASM_MEMORY_PAGES + 1 },
      });
      expect(Wasm.validate(oversizedPagesBin)).toBe(true);
      writeFileSync(join(wasmDir, 'too-many-pages.wat'), '(module (memory 1 8192))');
      writeFileSync(join(wasmDir, 'too-many-pages.wasm'), oversizedPagesBin);

      const validSimdBin = buildSynthWasm({ simd: true, memory: { initial: 1, max: 16 } });
      expect(Wasm.validate(validSimdBin)).toBe(true);
      writeFileSync(join(wasmDir, 'bounded-simd.wat'), '(module (memory 1 16))');
      writeFileSync(join(wasmDir, 'bounded-simd.wasm'), validSimdBin);

      const errors = checkWasmBudget(tmp);
      expect(
        errors.some(
          (e) =>
            e.includes('packages/render/src/wasm/unbounded.wasm') &&
            e.includes('no maximum page bound'),
        ),
      ).toBe(true);
      expect(
        errors.some(
          (e) =>
            e.includes('packages/render/src/wasm/inverted.wasm') && e.includes('less than initial'),
        ),
      ).toBe(true);
      expect(
        errors.some(
          (e) =>
            e.includes('packages/render/src/wasm/too-many-pages.wasm') &&
            e.includes(`${MAX_WASM_MEMORY_PAGES}-page limit`),
        ),
      ).toBe(true);
      expect(errors.some((e) => e.includes('bounded-simd'))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('keeps LEGACY_ALLOWED_WASM_IMPORTS free of stale files and eliminated imports (#6851)', () => {
    const entries = Object.entries(LEGACY_ALLOWED_WASM_IMPORTS);
    expect(entries).toHaveLength(8);
    expect(LEGACY_ALLOWED_WASM_IMPORTS).not.toHaveProperty(
      'packages/worldgen/src/climate/wasm/climate-kernel.wasm',
    );
    for (const [rel, allowedImports] of entries) {
      const fullPath = join(REPO_ROOT, rel);
      expect(existsSync(fullPath), `${rel} must exist on disk`).toBe(true);
      expect(
        allowedImports.length,
        `${rel} should declare at least one legacy import`,
      ).toBeGreaterThan(0);
      const parsed = parseWasmHeaderAndImports(readFileSync(fullPath));
      expect(typeof parsed, `${rel} failed WASM parse: ${String(parsed)}`).not.toBe('string');
      if (typeof parsed !== 'string') {
        for (const imp of allowedImports) {
          expect(parsed.imports, `${rel} has stale allowlisted import ${imp}`).toContain(imp);
        }
      }
    }
  });
});
