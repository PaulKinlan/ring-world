import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

  it('skips JS chunks that vanish with ENOENT during concurrent rebuilds (#5881)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-dist-enoent-'));
    try {
      const wasm = buildWasmWithCodeBody([0x41, 0x07, 0x1a]);
      const b64 = Buffer.from(wasm).toString('base64');
      const assetsDir = join(tmp, 'apps', 'web', 'dist', 'assets');
      mkdirSync(assetsDir, { recursive: true });
      writeFileSync(join(assetsDir, 'index-1.js'), `const W='${b64}';export const a=W.length;`);
      writeFileSync(join(assetsDir, 'worker-2.js'), `const W2="${b64}";export const b=W2.length;`);

      const enoent = (): Error =>
        Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });

      const report = scanBuiltDistWasmDuplication({
        repoRoot: tmp,
        samples: 1,
        fs: {
          readFileSync: (filePath) => {
            if (filePath.endsWith('index-1.js')) throw enoent();
            return readFileSync(filePath);
          },
        },
      });

      expect(report.available).toBe(true);
      expect(report.totalJsChunks).toBe(1);
      expect(report.totalEmbeddedWasmBlobs).toBe(1);
      expect(report.duplicatedExtraBlobs).toBe(0);
      expect(report.duplicates).toHaveLength(1);
      expect(report.duplicates[0]?.chunks).toEqual(['assets/worker-2.js']);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('handles vanished dist/assets, subdirs, and full chunk wipes cleanly on ENOENT (#5881)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-dist-wipe-'));
    try {
      const wasm = buildWasmWithCodeBody([0x41, 0x07, 0x1a]);
      const b64 = Buffer.from(wasm).toString('base64');
      const assetsDir = join(tmp, 'apps', 'web', 'dist', 'assets');
      const subDir = join(assetsDir, 'sub');
      mkdirSync(subDir, { recursive: true });
      writeFileSync(join(assetsDir, 'keep.js'), `const W='${b64}';export const k=W.length;`);
      writeFileSync(join(subDir, 'gone.js'), `const W2='${b64}';export const g=W2.length;`);

      const enoent = (): Error =>
        Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });

      const rootVanished = scanBuiltDistWasmDuplication({
        repoRoot: tmp,
        samples: 1,
        fs: {
          readdirSync: () => {
            throw enoent();
          },
        },
      });
      expect(rootVanished.available).toBe(false);
      expect(rootVanished.totalJsChunks).toBe(0);

      const allChunksVanished = scanBuiltDistWasmDuplication({
        repoRoot: tmp,
        samples: 1,
        fs: {
          readFileSync: () => {
            throw enoent();
          },
        },
      });
      expect(allChunksVanished.available).toBe(false);
      expect(allChunksVanished.totalJsChunks).toBe(0);

      const subdirVanished = scanBuiltDistWasmDuplication({
        repoRoot: tmp,
        samples: 1,
        fs: {
          readdirSync: (dir, options) => {
            if (dir === subDir) throw enoent();
            return readdirSync(dir, options);
          },
        },
      });
      expect(subdirVanished.available).toBe(true);
      expect(subdirVanished.totalJsChunks).toBe(1);
      expect(subdirVanished.duplicates[0]?.chunks).toEqual(['assets/keep.js']);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rethrows non-ENOENT errors rather than swallowing real I/O failures (#5881)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-dist-eacces-'));
    try {
      const assetsDir = join(tmp, 'apps', 'web', 'dist', 'assets');
      mkdirSync(assetsDir, { recursive: true });
      writeFileSync(join(assetsDir, 'index-1.js'), 'export const a = 1;');

      expect(() =>
        scanBuiltDistWasmDuplication({
          repoRoot: tmp,
          samples: 1,
          fs: {
            readFileSync: () => {
              throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
            },
          },
        }),
      ).toThrow(/EACCES/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
