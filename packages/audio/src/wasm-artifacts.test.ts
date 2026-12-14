// Package-wide guard for every audio WAT/WASM kernel (issue #5141). It needs no `wat2wasm`:
//   1. Every kernel folder (`src/<voice>/<dir>/` with build.ts + bytes.ts) commits exactly one
//      `.wasm` with its sibling `.wat`, and bytes.ts encodes exactly those bytes, so the shipped
//      kernel always matches the committed binary even in containers without wabt.
//   2. Each committed `.wasm` is valid, <= 4,096 B (synchronous compile) and import-free.
//   3. Every test that spawns `build.ts --check` either runs it only when `resolveWat2Wasm()`
//      finds wabt, or targets a build.ts whose `--check` handles a missing wat2wasm itself.
//      An unguarded call is what made `pnpm check` fail without wabt (salar-saltflats).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcDir = dirname(fileURLToPath(import.meta.url));
const MAX_SYNC_WASM_BYTES = 4096;
const CHECK_ARG_RE = /['"]--check['"]/g;
/** How far before a `--check` spawn a `resolveWat2Wasm()` guard may sit and still count. */
const GUARD_WINDOW_CHARS = 400;
/** A build.ts `--check` that copes with a missing wat2wasm instead of exiting 1. */
const ABSENT_SAFE_CHECK_RE = /checkOnly\s*&&\s*wat2wasm\s*===\s*null|wat2wasm absent|runWatBuild/;

interface KernelDir {
  readonly dir: string;
  readonly rel: string;
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function listKernelDirs(): KernelDir[] {
  const out: KernelDir[] = [];
  for (const voice of readdirSync(srcDir)) {
    const voiceDir = join(srcDir, voice);
    if (!isDir(voiceDir)) continue;
    for (const sub of readdirSync(voiceDir)) {
      const dir = join(voiceDir, sub);
      if (!isDir(dir)) continue;
      const files = readdirSync(dir);
      if (files.includes('build.ts') && files.includes('bytes.ts')) {
        out.push({ dir, rel: relative(srcDir, dir).replace(/\\/g, '/') });
      }
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

function listTestFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTestFiles(p));
    else if (entry.name.endsWith('.test.ts')) out.push(p);
  }
  return out.sort();
}

/** The build.ts a test spawns: `<test dir>/wasm/build.ts`, else a sibling `build.ts`. */
function buildScriptFor(testFile: string): string | null {
  const here = dirname(testFile);
  for (const candidate of [join(here, 'wasm', 'build.ts'), join(here, 'build.ts')]) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Not this one.
    }
  }
  return null;
}

/** `--check` spawns in `source` that have no `resolveWat2Wasm()` guard just before them. */
function unguardedCheckOffsets(source: string): number[] {
  const offsets: number[] = [];
  for (const m of source.matchAll(CHECK_ARG_RE)) {
    const at = m.index ?? 0;
    const before = source.slice(Math.max(0, at - GUARD_WINDOW_CHARS), at);
    if (!before.includes('resolveWat2Wasm(')) offsets.push(at);
  }
  return offsets;
}

const kernels = listKernelDirs();

function readU32Leb(bytes: Uint8Array, offset: number): { value: number; next: number } {
  let value = 0;
  let shift = 0;
  let pos = offset;
  while (pos < bytes.length) {
    const byte = bytes[pos++] ?? 0;
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return { value, next: pos };
}

/** Verifies every declared memory in a WASM binary sets `flags & 1` (finite `maximum` pages). */
function hasBoundedMemories(bytes: Uint8Array): boolean {
  let pos = 8; // skip magic + version (validated separately by WebAssembly.validate)
  while (pos < bytes.length) {
    const secId = bytes[pos++] ?? 0;
    const size = readU32Leb(bytes, pos);
    pos = size.next;
    const secEnd = pos + size.value;
    if (secId === 5) {
      const count = readU32Leb(bytes, pos);
      let cursor = count.next;
      for (let i = 0; i < count.value; i++) {
        const flags = bytes[cursor++] ?? 0;
        if ((flags & 1) === 0) return false;
        cursor = readU32Leb(bytes, cursor).next; // initial
        cursor = readU32Leb(bytes, cursor).next; // maximum
      }
      return count.value > 0;
    }
    pos = secEnd;
  }
  return false;
}

describe('audio WAT/WASM kernels: committed artifacts (no wat2wasm needed, #5141)', () => {
  it('finds every kernel folder and enforces 100% Fixed-Width v128 SIMD consolidation', () => {
    // Consolidated from 38 -> 16 kernels in Wave 45-B (#5877) via shared dsp-wasm/{modal,noise-svf,fdn}-simd.
    expect(kernels.length).toBeGreaterThanOrEqual(16);
  });

  it.each(kernels.map((k) => [k.rel, k] as const))(
    '%s: bytes.ts encodes exactly the committed .wasm, which is valid, <= 4,096 B, bounded, SIMD, and import-free',
    async (_rel, kernel) => {
      const files = readdirSync(kernel.dir);
      const wasmFiles = files.filter((f) => f.endsWith('.wasm'));
      expect(wasmFiles).toHaveLength(1);
      const wasmName = wasmFiles[0] as string;
      const watName = wasmName.replace(/\.wasm$/, '.wat');
      expect(files).toContain(watName);
      const watText = readFileSync(join(kernel.dir, watName), 'utf8');
      expect(watText).toMatch(/\b(v128|f32x4|i32x4|f64x2)\b/);

      const committed = new Uint8Array(readFileSync(join(kernel.dir, wasmName)));
      expect(committed.byteLength).toBeGreaterThan(0);
      expect(committed.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
      expect(WebAssembly.validate(committed)).toBe(true);
      expect(hasBoundedMemories(committed)).toBe(true);
      expect(committed).toContain(0xfd);
      expect(WebAssembly.Module.imports(new WebAssembly.Module(committed))).toEqual([]);

      const mod = (await import(pathToFileURL(join(kernel.dir, 'bytes.ts')).href)) as Record<
        string,
        unknown
      >;
      const b64Exports = Object.values(mod).filter((v): v is string => typeof v === 'string');
      expect(b64Exports).toHaveLength(1);
      const decoded = new Uint8Array(Buffer.from(b64Exports[0] as string, 'base64'));
      expect(Buffer.compare(decoded, committed)).toBe(0);
      for (const [name, value] of Object.entries(mod)) {
        if (typeof value === 'number' && name.endsWith('_BYTES')) {
          expect(value, name).toBe(committed.byteLength);
        }
      }
    },
  );
});

describe('audio wasm tests run without wat2wasm (#5141)', () => {
  it('guards every `build.ts --check` spawn, or the build.ts check copes with a missing wat2wasm', () => {
    const offenders: string[] = [];
    const self = fileURLToPath(import.meta.url);
    for (const file of listTestFiles(srcDir)) {
      // This file quotes an unguarded spawn as a sample below; it never spawns anything.
      if (file === self) continue;
      const source = readFileSync(file, 'utf8');
      if (unguardedCheckOffsets(source).length === 0) continue;
      const script = buildScriptFor(file);
      const scriptSource = script ? readFileSync(script, 'utf8') : '';
      if (!ABSENT_SAFE_CHECK_RE.test(scriptSource)) {
        offenders.push(relative(srcDir, file).replace(/\\/g, '/'));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('spots an unguarded spawn and accepts a guarded one', () => {
    const unguarded = "execFileSync(process.execPath, [join(dir, 'build.ts'), '--check']);";
    const guarded = `if (resolveWat2Wasm() !== null) {\n  ${unguarded}\n}`;
    expect(unguardedCheckOffsets(unguarded)).toHaveLength(1);
    expect(unguardedCheckOffsets(guarded)).toHaveLength(0);
    expect(ABSENT_SAFE_CHECK_RE.test('if (checkOnly && wat2wasm === null) {')).toBe(true);
    expect(ABSENT_SAFE_CHECK_RE.test("console.error('wat2wasm not found'); process.exit(1);")).toBe(
      false,
    );
  });
});
