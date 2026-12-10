import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkNoInnerHtml } from './no-innerhtml.ts';
import { checkWasmBudget, MAX_SYNC_WASM_BYTES, parseWasmHeaderAndImports } from './wasm-budget.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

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
  } = {},
): Uint8Array {
  const sections: number[] = [];
  const imports = opts.imports ?? [];
  if (imports.length > 0) {
    const typePayload = [...encodeVarUint(1), 0x60, 0x00, 0x00]; // (func)
    sections.push(0x01, ...encodeVarUint(typePayload.length), ...typePayload);

    const impPayload: number[] = [...encodeVarUint(imports.length)];
    for (const { mod, field } of imports) {
      impPayload.push(...encodeName(mod), ...encodeName(field), 0x00, 0x00);
    }
    sections.push(0x02, ...encodeVarUint(impPayload.length), ...impPayload);
  }
  if ((opts.customBytes ?? 0) > 0) {
    const payload = [0x01, 0x70, ...new Array(opts.customBytes).fill(0)];
    sections.push(0x00, ...encodeVarUint(payload.length), ...payload);
  }
  return Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections]);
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

      // 1. Valid minimal kernel with sibling .wat -> PASS
      writeFileSync(join(wasmDir, 'good.wat'), '(module)');
      writeFileSync(join(wasmDir, 'good.wasm'), makeMinimalWasm());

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
