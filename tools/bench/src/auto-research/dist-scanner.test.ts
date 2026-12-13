import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatDistAuditMarkdown, scanBuiltDistWasmDuplication } from './dist-scanner.ts';
import { inspectWasmCodeCapabilities } from './wasm-simd.ts';

function buildWasmWithCodeBody(bodyOps: readonly number[]): Uint8Array {
  const codeBody = [0x00, ...bodyOps, 0x0b];
  const codeSection = [0x01, codeBody.length, ...codeBody];
  return new Uint8Array([
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    // Type section: () -> ()
    0x01,
    0x04,
    0x01,
    0x60,
    0x00,
    0x00,
    // Function section: func 0 -> type 0
    0x03,
    0x02,
    0x01,
    0x00,
    // Memory section: 1..2 pages
    0x05,
    0x04,
    0x01,
    0x01,
    0x01,
    0x02,
    // Code section (id 10)
    0x0a,
    codeSection.length,
    ...codeSection,
  ]);
}

describe('WASM Code-section SIMD & memory.grow inspector (#5636)', () => {
  it('distinguishes scalar, fixed-width v128 SIMD, Relaxed SIMD, and memory.grow', () => {
    const scalar = buildWasmWithCodeBody([0x41, 0x00, 0x1a]);
    expect(inspectWasmCodeCapabilities(scalar)).toEqual({
      simdTier: 'scalar',
      relaxedSimdOpcodes: [],
      hasMemoryGrow: false,
    });

    const v128Zeros = new Array<number>(16).fill(0);
    const fixedSimd = buildWasmWithCodeBody([0xfd, 0x0c, ...v128Zeros, 0x1a]);
    expect(inspectWasmCodeCapabilities(fixedSimd)).toEqual({
      simdTier: 'fixed-width-v128',
      relaxedSimdOpcodes: [],
      hasMemoryGrow: false,
    });

    // 0xfd followed by LEB128(0x100) = [0x80, 0x02] is i8x16.relaxed_swizzle
    const relaxed = buildWasmWithCodeBody([0xfd, 0x80, 0x02]);
    expect(inspectWasmCodeCapabilities(relaxed)).toEqual({
      simdTier: 'scalar',
      relaxedSimdOpcodes: [0x100],
      hasMemoryGrow: false,
    });

    const memGrow = buildWasmWithCodeBody([0x41, 0x00, 0x40, 0x00, 0x1a]);
    expect(inspectWasmCodeCapabilities(memGrow)).toEqual({
      simdTier: 'scalar',
      relaxedSimdOpcodes: [],
      hasMemoryGrow: true,
    });

    expect(inspectWasmCodeCapabilities(new Uint8Array([1, 2, 3])).simdTier).toBe('none');
  });
});

describe('Built dist/ JS parse & SHA-256 WASM duplication scanner (#5636)', () => {
  it('returns available:false cleanly when dist/assets does not exist', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-nodist-'));
    try {
      const report = scanBuiltDistWasmDuplication({ repoRoot: tmp });
      expect(report.available).toBe(false);
      expect(report.totalJsChunks).toBe(0);
      expect(report.wasmDistDuplicationFactor).toBe(0);
      expect(formatDistAuditMarkdown(report)).toContain('not built');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detects SHA-256 duplicated base64 WASM blobs and measures JS chunk parse cost', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-dist-'));
    try {
      const wasm = buildWasmWithCodeBody([0x41, 0x07, 0x1a]);
      const sha = createHash('sha256').update(wasm).digest('hex');
      const b64 = Buffer.from(wasm).toString('base64');
      const assetsDir = join(tmp, 'apps', 'web', 'dist', 'assets');
      mkdirSync(assetsDir, { recursive: true });

      writeFileSync(join(assetsDir, 'index-1.js'), `const W='${b64}';export const a=W.length;`);
      writeFileSync(join(assetsDir, 'worker-2.js'), `const W2="${b64}";export const b=W2.length;`);

      const report = scanBuiltDistWasmDuplication({
        repoRoot: tmp,
        samples: 1,
        wasmPathBySha256: new Map([[sha, 'packages/worldgen/src/sample.wasm']]),
      });

      expect(report.available).toBe(true);
      expect(report.totalJsChunks).toBe(2);
      expect(report.totalJsRawBytes).toBeGreaterThan(0);
      expect(report.totalJsGzipBytes).toBeGreaterThan(0);
      expect(report.jsDistParseMs).toBeGreaterThanOrEqual(0);
      expect(report.totalEmbeddedWasmBlobs).toBe(2);
      expect(report.uniqueEmbeddedWasmHashes).toBe(1);
      expect(report.duplicatedExtraBlobs).toBe(1);
      expect(report.wasmDistDuplicationFactor).toBe(2);
      expect(report.duplicates).toHaveLength(1);
      expect(report.duplicates[0]?.wasmPath).toBe('packages/worldgen/src/sample.wasm');
      expect(report.duplicates[0]?.chunks).toEqual(['assets/index-1.js', 'assets/worker-2.js']);
      expect(formatDistAuditMarkdown(report)).toContain('2.00x');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
