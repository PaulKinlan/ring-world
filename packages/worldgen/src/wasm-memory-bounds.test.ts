import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateCultureGlyphs, generateCultureGlyphsTs } from './lore/glyphs.ts';
import { LORE_GLYPHS_KERNEL_WASM_B64 } from './lore/wasm/bytes.ts';

const srcDir = dirname(fileURLToPath(import.meta.url));

function walkFiles(dir: string, suffix: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, suffix, out);
    else if (entry.name.endsWith(suffix)) out.push(full);
  }
  return out;
}

function parseWatBounds(wat: string): {
  declared: boolean;
  initialPages: number;
  maxPages: number | null;
} {
  const stripped = wat.replace(/;;[^\n]*/g, '').replace(/\(;[\s\S]*?;\)/g, '');
  const m = stripped.match(
    /\(\s*memory(?:\s+\$[^\s()]+)?(?:\s+\(\s*export\s+"[^"]*"\s*\))?\s+(\d+)(?:\s+(\d+))?\s*\)/,
  );
  if (!m) return { declared: false, initialPages: 0, maxPages: null };
  return {
    declared: true,
    initialPages: Number(m[1] ?? 0),
    maxPages: m[2] !== undefined ? Number(m[2]) : null,
  };
}

function findExportedMemory(instance: WebAssembly.Instance): WebAssembly.Memory {
  for (const v of Object.values(instance.exports)) {
    if (v instanceof WebAssembly.Memory) return v;
  }
  throw new Error('Expected exported WebAssembly.Memory');
}

describe('worldgen WASM linear memory bounds (#5829)', () => {
  it('bounds every .wat linear memory with explicit maxPages and keeps every .wasm <= 4,096 B', () => {
    const watFiles = walkFiles(srcDir, '.wat').sort();
    expect(watFiles.length).toBeGreaterThanOrEqual(68);
    const unbounded: string[] = [];

    for (const watPath of watFiles) {
      const rel = relative(srcDir, watPath);
      const wat = readFileSync(watPath, 'utf8');
      const bounds = parseWatBounds(wat);
      expect(bounds.declared, `${rel} must declare memory`).toBe(true);
      if (bounds.maxPages === null) {
        unbounded.push(rel);
      } else {
        expect(bounds.maxPages, `${rel} maxPages >= initialPages`).toBeGreaterThanOrEqual(
          bounds.initialPages,
        );
      }

      const wasmPath = watPath.replace(/\.wat$/, '.wasm');
      const wasmBytes = new Uint8Array(readFileSync(wasmPath));
      expect(wasmBytes.byteLength, `${rel} <= 4,096 B`).toBeLessThanOrEqual(4096);
      expect(WebAssembly.validate(wasmBytes), `${rel} validates`).toBe(true);
    }

    expect(unbounded).toEqual([]);
  });

  it('rejects WebAssembly.Memory.grow beyond maxPages on static and dynamic newly bounded modules', () => {
    const cases: ReadonlyArray<{ relWasm: string; expectedMaxPages: number }> = [
      { relWasm: 'fauna/wasm/fauna-place-kernel.wasm', expectedMaxPages: 1 },
      { relWasm: 'life/tree-of-life/wasm/lineage-kernel.wasm', expectedMaxPages: 1 },
      { relWasm: 'lore/wasm/glyphs-kernel.wasm', expectedMaxPages: 1 },
      { relWasm: 'context/wasm/context-kernel.wasm', expectedMaxPages: 1 },
      { relWasm: 'ecology/wasm/ecology-step-kernel.wasm', expectedMaxPages: 512 },
      { relWasm: 'water/network/wasm/flood-kernel.wasm', expectedMaxPages: 256 },
      { relWasm: 'water/network/wasm/network-kernel.wasm', expectedMaxPages: 256 },
      { relWasm: 'weather/wasm/weather-band-kernel.wasm', expectedMaxPages: 256 },
      { relWasm: 'terrain/wasm/terrain-v2-kernel.wasm', expectedMaxPages: 14 },
    ];

    for (const tc of cases) {
      const bytes = new Uint8Array(readFileSync(join(srcDir, tc.relWasm)));
      const mod = new WebAssembly.Module(bytes);
      const imports = WebAssembly.Module.imports(mod);
      const inst = new WebAssembly.Instance(
        mod,
        imports.length > 0 ? { env: { dsin: () => 0 } } : {},
      );
      const mem = findExportedMemory(inst);
      const initialPages = mem.buffer.byteLength >>> 16;
      expect(initialPages, tc.relWasm).toBeLessThanOrEqual(tc.expectedMaxPages);
      expect(() => mem.grow(tc.expectedMaxPages - initialPages + 1), tc.relWasm).toThrow(
        RangeError,
      );
    }
  });

  it('decodes =/== base64-padded glyphs-kernel.wasm without corrupting trailing data bytes', () => {
    expect(LORE_GLYPHS_KERNEL_WASM_B64.endsWith('==')).toBe(true);
    expect(generateCultureGlyphs(1048, 'monolith')).toEqual(
      generateCultureGlyphsTs(1048, 'monolith'),
    );
    expect(generateCultureGlyphs(555_535_676, 'terraced')).toEqual(
      generateCultureGlyphsTs(555_535_676, 'terraced'),
    );
  });
});
