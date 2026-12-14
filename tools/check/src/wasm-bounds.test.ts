import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkWasmBounds, findUnboundedWatMemories, scanWasmMemoryBounds } from './wasm-bounds.ts';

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

function makeWasmWithMemories(opts: {
  readonly defined?: ReadonlyArray<{ readonly initial: number; readonly max?: number }>;
  readonly imported?: ReadonlyArray<{ readonly initial: number; readonly max?: number }>;
}): Uint8Array {
  const sections: number[] = [];
  const imported = opts.imported ?? [];
  if (imported.length > 0) {
    const impPayload: number[] = [...encodeVarUint(imported.length)];
    for (const mem of imported) {
      impPayload.push(...encodeName('rem'), ...encodeName('mem'), 0x02);
      if (mem.max === undefined) {
        impPayload.push(0x00, ...encodeVarUint(mem.initial));
      } else {
        impPayload.push(0x01, ...encodeVarUint(mem.initial), ...encodeVarUint(mem.max));
      }
    }
    sections.push(0x02, ...encodeVarUint(impPayload.length), ...impPayload);
  }
  const defined = opts.defined ?? [];
  if (defined.length > 0) {
    const memPayload: number[] = [...encodeVarUint(defined.length)];
    for (const mem of defined) {
      if (mem.max === undefined) {
        memPayload.push(0x00, ...encodeVarUint(mem.initial));
      } else {
        memPayload.push(0x01, ...encodeVarUint(mem.initial), ...encodeVarUint(mem.max));
      }
    }
    sections.push(0x05, ...encodeVarUint(memPayload.length), ...memPayload);
  }
  return Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections]);
}

describe('wasm-bounds repo guard (#5851)', () => {
  it('accepts bounded .wat and .wasm memories (defined and imported) and ignores comments / memory.* ops', () => {
    const wat = `
      ;; comment (memory (export "mem") 4) must be ignored
      (; block comment (memory 8) ;)
      (module
        (import "rem" "mem" (memory 2 2))
        (memory $m (export "mem") 1 4)
        (func
          (memory.fill (i32.const 0) (i32.const 0) (i32.const 16))
        )
      )
    `;
    expect(findUnboundedWatMemories(wat)).toEqual([]);

    const wasm = makeWasmWithMemories({
      imported: [{ initial: 2, max: 2 }],
      defined: [{ initial: 1, max: 4 }],
    });
    expect(scanWasmMemoryBounds(wasm)).toEqual([
      { kind: 'import', initial: 2, max: 2 },
      { kind: 'defined', initial: 1, max: 4 },
    ]);
  });

  it('rejects unbounded .wat and .wasm memories across packages, apps, and demos', () => {
    expect(findUnboundedWatMemories('(module (memory (export "mem") 4))')).toEqual([
      '(memory (export ) 4)',
    ]);
    expect(findUnboundedWatMemories('(module (import "rem" "mem" (memory $m 2)))')).toEqual([
      '(memory $m 2)',
    ]);

    const tmp = mkdtempSync(join(tmpdir(), 'wasm-bounds-'));
    try {
      mkdirSync(join(tmp, 'packages/ok/src/wasm'), { recursive: true });
      mkdirSync(join(tmp, 'apps/bad-app/wasm'), { recursive: true });
      mkdirSync(join(tmp, 'demos/bad-demo'), { recursive: true });

      writeFileSync(
        join(tmp, 'packages/ok/src/wasm/ok.wat'),
        '(module (memory (export "mem") 2 2))',
      );
      writeFileSync(
        join(tmp, 'packages/ok/src/wasm/ok.wasm'),
        makeWasmWithMemories({ defined: [{ initial: 2, max: 2 }] }),
      );
      writeFileSync(join(tmp, 'apps/bad-app/wasm/bad.wat'), '(module (memory (export "mem") 3))');
      writeFileSync(
        join(tmp, 'apps/bad-app/wasm/bad.wasm'),
        makeWasmWithMemories({ defined: [{ initial: 3 }] }),
      );
      writeFileSync(
        join(tmp, 'demos/bad-demo/imp.wat'),
        '(module (import "rem" "mem" (memory 2)))',
      );
      writeFileSync(
        join(tmp, 'demos/bad-demo/imp.wasm'),
        makeWasmWithMemories({ imported: [{ initial: 2 }] }),
      );

      const errs = checkWasmBounds(tmp);
      expect(errs).toHaveLength(4);
      expect(
        errs.some((e) => e.includes('apps/bad-app/wasm/bad.wasm') && e.includes('initial=3')),
      ).toBe(true);
      expect(errs.some((e) => e.includes('apps/bad-app/wasm/bad.wat'))).toBe(true);
      expect(
        errs.some((e) => e.includes('demos/bad-demo/imp.wasm') && e.includes('import memory[0]')),
      ).toBe(true);
      expect(errs.some((e) => e.includes('demos/bad-demo/imp.wat'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
