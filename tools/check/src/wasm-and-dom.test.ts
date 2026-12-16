import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkNoInnerHtml } from './no-innerhtml.ts';
import {
  checkWasmBudget,
  DETERMINISTIC_WASM_PACKAGES,
  isDeterministicWasmPath,
  MAX_SYNC_WASM_BYTES,
  parseWasmHeaderAndImports,
  RELAXED_SIMD_MAX_OPCODE,
  RELAXED_SIMD_MIN_OPCODE,
  RELAXED_SIMD_OPCODE_NAMES,
  scanWasmSimdOpcodes,
  scanWatRelaxedSimd,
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

function encodeName(s: string): number[] {
  const bytes = new TextEncoder().encode(s);
  return [...encodeVarUint(bytes.length), ...bytes];
}

function makeMinimalWasm(
  opts: {
    readonly imports?: readonly { readonly mod: string; readonly field: string }[];
    readonly customBytes?: number;
    readonly simd?: boolean;
    readonly memory?: { readonly initial: number; readonly max?: number };
  } = {},
): Uint8Array {
  const sections: number[] = [];
  const imports = opts.imports ?? [];
  const needFunc = imports.length > 0 || opts.simd === true;
  if (needFunc) {
    const typePayload =
      opts.simd === true
        ? [...encodeVarUint(2), 0x60, 0x00, 0x00, 0x60, 0x02, 0x7b, 0x7b, 0x7b]
        : [...encodeVarUint(1), 0x60, 0x00, 0x00];
    sections.push(0x01, ...encodeVarUint(typePayload.length), ...typePayload);
  }
  if (imports.length > 0) {
    const impPayload: number[] = [...encodeVarUint(imports.length)];
    for (const { mod, field } of imports) {
      impPayload.push(...encodeName(mod), ...encodeName(field), 0x00, 0x00);
    }
    sections.push(0x02, ...encodeVarUint(impPayload.length), ...impPayload);
  }
  if (opts.simd === true) {
    const funcPayload = [...encodeVarUint(1), ...encodeVarUint(1)];
    sections.push(0x03, ...encodeVarUint(funcPayload.length), ...funcPayload);
  }
  if (opts.memory) {
    const memPayload =
      opts.memory.max === undefined
        ? [0x01, 0x00, ...encodeVarUint(opts.memory.initial)]
        : [0x01, 0x01, ...encodeVarUint(opts.memory.initial), ...encodeVarUint(opts.memory.max)];
    sections.push(0x05, ...encodeVarUint(memPayload.length), ...memPayload);
  }
  if (opts.simd === true) {
    const body = [0x00, 0x20, 0x00, 0x20, 0x01, 0xfd, ...encodeVarUint(0xe4), 0x0b];
    const codePayload = [...encodeVarUint(1), ...encodeVarUint(body.length), ...body];
    sections.push(0x0a, ...encodeVarUint(codePayload.length), ...codePayload);
  }
  if ((opts.customBytes ?? 0) > 0) {
    const payload = [0x01, 0x70, ...new Array(opts.customBytes).fill(0)];
    sections.push(0x00, ...encodeVarUint(payload.length), ...payload);
  }
  return Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections]);
}

function makeFuncWasm(
  params: readonly number[],
  results: readonly number[],
  bodyInstrs: readonly number[],
): Uint8Array {
  const typePayload = [
    ...encodeVarUint(1),
    0x60,
    ...encodeVarUint(params.length),
    ...params,
    ...encodeVarUint(results.length),
    ...results,
  ];
  const funcPayload = [...encodeVarUint(1), ...encodeVarUint(0)];
  const body = [0x00, ...bodyInstrs, 0x0b]; // 0 local decls, instructions, end
  const codePayload = [...encodeVarUint(1), ...encodeVarUint(body.length), ...body];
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
    0x0a,
    ...encodeVarUint(codePayload.length),
    ...codePayload,
  ]);
}

describe('checkWasmBudget', () => {
  it('passes cleanly on the repository packages/ tree', () => {
    expect(checkWasmBudget(REPO_ROOT)).toEqual([]);
  });

  it('rejects oversized binaries, missing sibling .wat files, corrupt headers, and non-zero imports', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'wasm-budget-'));
    try {
      const wasmDir = join(tmp, 'packages', 'audio', 'src', 'wasm');
      mkdirSync(wasmDir, { recursive: true });

      // 1. Valid minimal Fixed-Width SIMD kernel with bounded memory and sibling .wat -> PASS
      writeFileSync(join(wasmDir, 'good.wat'), '(module (memory 1 16))');
      writeFileSync(
        join(wasmDir, 'good.wasm'),
        makeMinimalWasm({ simd: true, memory: { initial: 1, max: 16 } }),
      );

      // 2. Missing sibling .wat
      writeFileSync(join(wasmDir, 'no-wat.wasm'), makeMinimalWasm());

      // 3. Oversized > 4096 B
      writeFileSync(join(wasmDir, 'huge.wat'), '(module)');
      writeFileSync(
        join(wasmDir, 'huge.wasm'),
        makeMinimalWasm({ customBytes: MAX_SYNC_WASM_BYTES + 10 }),
      );

      // 4. Disallowed host WASM import
      writeFileSync(join(wasmDir, 'imported.wat'), '(module (import "env" "rand" (func)))');
      writeFileSync(
        join(wasmDir, 'imported.wasm'),
        makeMinimalWasm({ imports: [{ mod: 'env', field: 'rand' }] }),
      );

      // 5. Corrupt magic header
      writeFileSync(join(wasmDir, 'corrupt.wat'), '(module)');
      writeFileSync(join(wasmDir, 'corrupt.wasm'), Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]));

      const errors = checkWasmBudget(tmp);
      expect(errors.some((e) => e.includes('good.wasm'))).toBe(false);
      expect(errors.some((e) => e.includes('no-wat.wasm') && e.includes('.wat'))).toBe(true);
      expect(errors.some((e) => e.includes('huge.wasm') && e.includes('4096'))).toBe(true);
      expect(errors.some((e) => e.includes('imported.wasm') && e.includes('env.rand'))).toBe(true);
      expect(errors.some((e) => e.includes('corrupt.wasm') && e.includes('magic header'))).toBe(
        true,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('parses LEB128 import sections accurately without host WebAssembly runtime calls', () => {
    const bin = makeMinimalWasm({
      imports: [
        { mod: 'env', field: 'dsin' },
        { mod: 'env', field: 'dcos' },
      ],
    });
    const parsed = parseWasmHeaderAndImports(bin);
    expect(parsed).toEqual({
      byteLength: bin.byteLength,
      imports: ['env.dsin', 'env.dcos'],
    });

    // Overflowing 5th-byte varuint32 (top 4 bits non-zero) must be rejected cleanly.
    const badLeb = Uint8Array.from([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x00, 0x80, 0x80, 0x80, 0x80, 0x10,
    ]);
    expect(parseWasmHeaderAndImports(badLeb)).toContain('truncated size');
  });

  it('bans Relaxed SIMD (0xfd 0x100..0x114) on deterministic packages while allowing Fixed-Width v128 SIMD', () => {
    // Valid Relaxed SIMD binary containing f32x4.relaxed_madd (0xfd 0x105).
    const relaxedMaddBin = makeFuncWasm(
      [0x7b, 0x7b, 0x7b],
      [0x7b],
      [0x20, 0x00, 0x20, 0x01, 0x20, 0x02, 0xfd, ...encodeVarUint(0x105)],
    );
    expect(Wasm.validate(relaxedMaddBin)).toBe(true);
    expect(scanWasmSimdOpcodes(relaxedMaddBin)).toEqual({
      hasFixedWidthSimd: false,
      relaxedSimdOpcodes: [0x105],
      relaxedSimdMnemonics: ['f32x4.relaxed_madd'],
    });
    expect(RELAXED_SIMD_MIN_OPCODE).toBe(0x100);
    expect(RELAXED_SIMD_MAX_OPCODE).toBe(0x114);
    expect(RELAXED_SIMD_OPCODE_NAMES[0x105]).toBe('f32x4.relaxed_madd');

    // Valid Fixed-Width v128 SIMD binary with f32x4.add (0xfd 0xe4), i32x4.mul (0xfd 0xb5),
    // and a v128.const payload whose raw bytes mimic `0xfd 0x85 0x02` (must NOT false-positive).
    const fixedWidthSimdBin = makeFuncWasm(
      [0x7b, 0x7b],
      [0x7b],
      [
        0x20,
        0x00,
        0x20,
        0x01,
        0xfd,
        ...encodeVarUint(0xe4), // f32x4.add
        0xfd,
        0x0c, // v128.const + 16 immediate bytes containing decoy 0xfd 0x105 / 0x100 / 0x114
        0xfd,
        0x85,
        0x02,
        0xfd,
        0x80,
        0x02,
        0xfd,
        0x94,
        0x02,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0xfd,
        ...encodeVarUint(0xb5), // i32x4.mul
      ],
    );
    expect(Wasm.validate(fixedWidthSimdBin)).toBe(true);
    expect(scanWasmSimdOpcodes(fixedWidthSimdBin)).toEqual({
      hasFixedWidthSimd: true,
      relaxedSimdOpcodes: [],
      relaxedSimdMnemonics: [],
    });

    const tmp = mkdtempSync(join(tmpdir(), 'wasm-relaxed-simd-'));
    try {
      // Every deterministic package must reject Relaxed SIMD and accept Fixed-Width v128 SIMD.
      for (const pkg of DETERMINISTIC_WASM_PACKAGES) {
        expect(isDeterministicWasmPath(`${pkg}/wasm/k.wasm`)).toBe(true);
      }
      const detNoiseDir = join(tmp, 'packages', 'noise', 'wasm');
      const detSimDir = join(tmp, 'packages', 'sim', 'src', 'wasm');
      const detWorldgenDir = join(tmp, 'packages', 'worldgen', 'src', 'wasm');
      const nonDetRenderDir = join(tmp, 'packages', 'render', 'src', 'wasm');
      mkdirSync(detNoiseDir, { recursive: true });
      mkdirSync(detSimDir, { recursive: true });
      mkdirSync(detWorldgenDir, { recursive: true });
      mkdirSync(nonDetRenderDir, { recursive: true });

      // 1. Positive: Relaxed SIMD binary + WAT in deterministic package -> REJECTED
      writeFileSync(
        join(detNoiseDir, 'bad-relaxed.wat'),
        '(module (func (param v128 v128 v128) (result v128) (f32x4.relaxed_madd (local.get 0) (local.get 1) (local.get 2))))',
      );
      writeFileSync(join(detNoiseDir, 'bad-relaxed.wasm'), relaxedMaddBin);

      // 2. Positive: Relaxed SIMD mnemonic in deterministic .wat alone -> REJECTED
      writeFileSync(
        join(detSimDir, 'bad-wat-only.wat'),
        '(module (func (param v128) (result v128) (i32x4.relaxed_trunc_f32x4_s (local.get 0))))',
      );
      writeFileSync(join(detSimDir, 'bad-wat-only.wasm'), makeMinimalWasm());

      // 3. Negative: Fixed-Width v128 SIMD (f32x4.add + i32x4.mul) in deterministic package -> ACCEPTED
      writeFileSync(
        join(detWorldgenDir, 'good-v128.wat'),
        ';; Fixed-Width SIMD; never use f32x4.relaxed_madd\n(; nested (; f64x2.relaxed_madd ;) ;)\n(module (func $relaxed_helper (param v128 v128) (result v128) (i32x4.mul (f32x4.add (local.get 0) (local.get 1)) (v128.const i32x4 1 2 3 4))))',
      );
      writeFileSync(join(detWorldgenDir, 'good-v128.wasm'), fixedWidthSimdBin);

      // 4. Non-deterministic package (render): Relaxed SIMD alongside Fixed-Width v128 SIMD is outside deterministic ban list
      expect(isDeterministicWasmPath('packages/render/src/wasm/opt.wasm')).toBe(false);
      const optFixedAndRelaxedBin = makeFuncWasm(
        [0x7b, 0x7b, 0x7b],
        [0x7b],
        [
          0x20,
          0x00,
          0x20,
          0x01,
          0xfd,
          ...encodeVarUint(0xe4), // f32x4.add (Fixed-Width SIMD)
          0x20,
          0x02,
          0x20,
          0x02,
          0xfd,
          ...encodeVarUint(0x105), // f32x4.relaxed_madd (a*b + c)
        ],
      );
      expect(Wasm.validate(optFixedAndRelaxedBin)).toBe(true);
      writeFileSync(
        join(nonDetRenderDir, 'opt.wat'),
        '(module (func (param v128 v128 v128) (result v128) (f32x4.relaxed_madd (f32x4.add (local.get 0) (local.get 1)) (local.get 2) (local.get 2))))',
      );
      writeFileSync(join(nonDetRenderDir, 'opt.wasm'), optFixedAndRelaxedBin);

      const errors = checkWasmBudget(tmp);
      expect(
        errors.some(
          (e) =>
            e.includes('packages/noise/wasm/bad-relaxed.wasm') &&
            e.includes('f32x4.relaxed_madd') &&
            e.includes('0xfd 0x105'),
        ),
      ).toBe(true);
      expect(
        errors.some(
          (e) =>
            e.includes('packages/noise/wasm/bad-relaxed.wat') && e.includes('f32x4.relaxed_madd'),
        ),
      ).toBe(true);
      expect(
        errors.some(
          (e) =>
            e.includes('packages/sim/src/wasm/bad-wat-only.wat') &&
            e.includes('i32x4.relaxed_trunc_f32x4_s'),
        ),
      ).toBe(true);
      expect(errors.some((e) => e.includes('good-v128'))).toBe(false);
      expect(errors.some((e) => e.includes('packages/render/src/wasm/opt'))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('scans WAT Relaxed SIMD mnemonics while ignoring comments, strings, and $identifiers', () => {
    const src = [
      ';; line comment: f32x4.relaxed_madd',
      '(; block (; nested f64x2.relaxed_nmadd ;) i8x16.relaxed_swizzle ;)',
      '(module',
      '  (func $relaxed_ok (export "f32x4.relaxed_min")',
      '    (drop (f32x4.add (v128.const f32x4 1 2 3 4) (v128.const f32x4 1 2 3 4)))',
      '  )',
      ')',
    ].join('\n');
    expect(scanWatRelaxedSimd(src)).toEqual([]);

    const badSrc =
      '(module (func (param v128 v128 v128) (result v128) (f64x2.relaxed_madd (local.get 0) (local.get 1) (local.get 2))))';
    expect(scanWatRelaxedSimd(badSrc)).toEqual(['f64x2.relaxed_madd']);
  });
});

describe('checkNoInnerHtml', () => {
  it('passes cleanly on packages/ui/src and apps/web/src', () => {
    expect(checkNoInnerHtml(REPO_ROOT)).toEqual([]);
  });

  it('flags .innerHTML =, .innerHTML +=, .outerHTML =, and .insertAdjacentHTML( while ignoring comments, strings, comparisons, and tests', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'no-innerhtml-'));
    try {
      const uiDir = join(tmp, 'packages', 'ui', 'src');
      const webDir = join(tmp, 'apps', 'web', 'src');
      mkdirSync(uiDir, { recursive: true });
      mkdirSync(webDir, { recursive: true });

      writeFileSync(
        join(uiDir, 'safe.ts'),
        [
          '// Zero innerHTML here; strings like "el.innerHTML = x" are ignored too.',
          'export function ok(el: HTMLElement): boolean {',
          '  el.textContent = "safe";',
          '  return el.outerHTML.length > 0 && el.innerHTML === "";',
          '}',
        ].join('\n'),
      );
      writeFileSync(join(uiDir, 'widget.browser.test.ts'), 'document.body.innerHTML = "";\n');
      writeFileSync(
        join(webDir, 'bad.ts'),
        [
          'export function inject(el: HTMLElement): void {',
          '  el.innerHTML = "<b>hi</b>";',
          '  el.innerHTML += "<i>more</i>";',
          '  el.outerHTML = "<div>x</div>";',
          '  el.insertAdjacentHTML("beforeend", "<span>y</span>");',
          '}',
        ].join('\n'),
      );

      const errors = checkNoInnerHtml(tmp);
      expect(errors).toHaveLength(4);
      expect(errors.every((e) => e.startsWith('apps/web/src/bad.ts:'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
