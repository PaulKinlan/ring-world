// Production Vite build guard (#4780): verifies `vite build` bundles every AudioWorklet into
// self-contained ES `.js` assets without emitting raw `.ts` files or inlining `data:video/mp2t`.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build as viteBuild } from 'vite';
import { describe, expect, it } from 'vitest';

const WEB_ROOT = resolve(import.meta.dirname, '..');

function collectRelativeFiles(rootDir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectRelativeFiles(join(rootDir, entry.name), rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

describe('production dist AudioWorklet build output (#4780)', () => {
  it('emits zero raw .ts files, zero data:video/mp2t URIs, and self-contained reachable worklet JS bundles', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'arcward-worklet-dist-'));
    try {
      await viteBuild({
        root: WEB_ROOT,
        configFile: resolve(WEB_ROOT, 'vite.config.ts'),
        mode: 'production',
        logLevel: 'silent',
        build: {
          outDir,
          emptyOutDir: true,
          sourcemap: false,
          reportCompressedSize: false,
        },
      });

      const allFiles = collectRelativeFiles(outDir);
      const tsFiles = allFiles.filter((file) => file.endsWith('.ts'));
      expect(tsFiles).toEqual([]);

      const assetsDir = join(outDir, 'assets');
      const assetFiles = readdirSync(assetsDir);
      const jsAssets = assetFiles.filter((file) => file.endsWith('.js'));

      const videoMp2tBundles: string[] = [];
      const workletJsFiles: string[] = [];
      const workletsMissingRegister: string[] = [];
      const workletsWithExternalImports: string[] = [];

      for (const file of jsAssets) {
        const code = readFileSync(join(assetsDir, file), 'utf8');
        if (code.includes('video/mp2t')) {
          videoMp2tBundles.push(file);
        }
        // Identify AudioWorklets by `registerProcessor(` so non-worklet chunks such as
        // `wind-params-*.js` or split render `wind-*.js` passes are not misclassified.
        if (/\bregisterProcessor\s*\(/.test(code)) {
          workletJsFiles.push(file);
          if (/\bimport\s+[^;]+from\s+['"][^'"]+['"]/.test(code)) {
            workletsWithExternalImports.push(file);
          }
        } else if (/^worklet-.+\.js$/.test(file)) {
          workletsMissingRegister.push(file);
        }
      }

      // Tree-shaking `@arcward/audio` keeps all 34 AudioWorklets imported by `apps/web` self-contained
      // while omitting the 3 unreferenced package worklets (`salar-saltflats`, `unified-worklet`, `wind`).
      expect(workletJsFiles.length).toBeGreaterThanOrEqual(34);
      expect(workletJsFiles.length).toBeLessThanOrEqual(37);
      expect(workletsMissingRegister).toEqual([]);
      expect(videoMp2tBundles).toEqual([]);
      expect(workletsWithExternalImports).toEqual([]);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 60_000);
});
