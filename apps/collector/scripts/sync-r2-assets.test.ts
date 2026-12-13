import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSyncArgs, planR2Sync, r2HeadersForAsset, runR2Sync } from './sync-r2-assets.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const tempDirs: string[] = [];

afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-r2-sync-'));
  tempDirs.push(dir);
  return dir;
}

function writeAsset(root: string, rel: string, bytes: string | Uint8Array): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, bytes);
}

describe('r2HeadersForAsset', () => {
  it('assigns exact Content-Type, CORS/CORP, and immutable headers for media types', () => {
    expect(r2HeadersForAsset('1k/bc/rock.ktx2', 'media')).toEqual({
      'Content-Type': 'image/ktx2',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    });
    expect(r2HeadersForAsset('1k/fallback/rock.png', 'media')['Content-Type']).toBe('image/png');
    expect(r2HeadersForAsset('pine-abc12345.glb', 'media')['Content-Type']).toBe(
      'model/gltf-binary',
    );
    expect(r2HeadersForAsset('manifest.json', 'media')['Content-Type']).toBe(
      'application/json; charset=utf-8',
    );
    expect(r2HeadersForAsset('assets/main.js.map', 'sourcemaps')).toEqual({
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
  });
});

describe('planR2Sync and runR2Sync', () => {
  it('computes deterministic SHA-256 keys, incremental manifest skips, and zero-upload dry-runs', async () => {
    const dir = makeTempDir();
    const surfacesDir = join(dir, 'surfaces');
    const modelsDir = join(dir, 'models');
    const manifestPath = join(dir, 'r2-manifest.json');

    const ktxBytes = new Uint8Array([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30]);
    const glbBytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46]);
    writeAsset(surfacesDir, 'manifest.json', '{"version":1}\n');
    writeAsset(surfacesDir, '1k/bc/rock.ktx2', ktxBytes);
    writeAsset(modelsDir, 'pine.glb', glbBytes);

    const ktxHash = createHash('sha256').update(ktxBytes).digest('hex');
    const glbHash = createHash('sha256').update(glbBytes).digest('hex');

    const uploadFn = vi.fn(async () => {});
    const dryPlan = await runR2Sync({
      mode: 'media',
      bucket: 'arcward-media',
      surfacesDir,
      modelsDir,
      manifestPath,
      dryRun: true,
      uploadFn,
    });
    expect(uploadFn).not.toHaveBeenCalled();
    expect(existsSync(manifestPath)).toBe(false);
    expect(dryPlan.totalFiles).toBe(3);
    expect(dryPlan.uploadCount).toBe(3);
    expect(dryPlan.skipCount).toBe(0);
    expect(dryPlan.items.map((i) => i.key)).toEqual([
      `models/${glbHash}/pine.glb`,
      `surfaces/${ktxHash}/1k/bc/rock.ktx2`,
      `surfaces/${createHash('sha256').update('{"version":1}\n').digest('hex')}/manifest.json`,
    ]);

    const realRun = await runR2Sync({
      mode: 'media',
      bucket: 'arcward-media',
      surfacesDir,
      modelsDir,
      manifestPath,
      dryRun: false,
      uploadFn,
    });
    expect(realRun.uploadCount).toBe(3);
    expect(uploadFn).toHaveBeenCalledTimes(3);
    expect(existsSync(manifestPath)).toBe(true);

    // Second run with unchanged files skips all 3 uploads incrementally.
    uploadFn.mockClear();
    const secondRun = await runR2Sync({
      mode: 'media',
      bucket: 'arcward-media',
      surfacesDir,
      modelsDir,
      manifestPath,
      dryRun: false,
      uploadFn,
    });
    expect(secondRun.uploadCount).toBe(0);
    expect(secondRun.skipCount).toBe(3);
    expect(uploadFn).not.toHaveBeenCalled();

    // Updating one file triggers upload only for that modified object.
    writeAsset(modelsDir, 'pine.glb', new Uint8Array([0x67, 0x6c, 0x54, 0x47]));
    const thirdRun = await runR2Sync({
      mode: 'media',
      bucket: 'arcward-media',
      surfacesDir,
      modelsDir,
      manifestPath,
      dryRun: false,
      uploadFn,
    });
    expect(thirdRun.uploadCount).toBe(1);
    expect(thirdRun.skipCount).toBe(2);
    expect(readFileSync(manifestPath, 'utf8')).toContain('pine.glb');
  });

  it('plans private sourcemaps keyed by buildId and rejects traversal/invalid buildIds', () => {
    const dir = makeTempDir();
    const smDir = join(dir, '__sourcemaps__');
    writeAsset(smDir, 'assets/main-abc123.js.map', '{"version":3}');
    writeAsset(smDir, 'assets/ignore.txt', 'not a map');

    const plan = planR2Sync({
      mode: 'sourcemaps',
      bucket: 'arcward-sourcemaps',
      buildId: 'sha-deadbeef12',
      sourcemapsDir: smDir,
    });
    expect(plan.totalFiles).toBe(1);
    expect(plan.items[0]?.key).toBe('sourcemaps/sha-deadbeef12/assets/main-abc123.js.map');
    expect(plan.items[0]?.headers['Content-Type']).toBe('application/octet-stream');

    expect(() =>
      planR2Sync({
        mode: 'sourcemaps',
        bucket: 'arcward-sourcemaps',
        buildId: '../escape',
        sourcemapsDir: smDir,
      }),
    ).toThrow(/buildId/i);
  });

  it('parses CLI defaults cleanly (--dry-run default) and plans live repo media', () => {
    expect(parseSyncArgs([])).toMatchObject({
      mode: 'media',
      dryRun: true,
    });
    expect(parseSyncArgs(['--upload', '--mode', 'sourcemaps', '--build-id', 'b123'])).toMatchObject(
      {
        mode: 'sourcemaps',
        dryRun: false,
        buildId: 'b123',
      },
    );

    const livePlan = planR2Sync({
      mode: 'media',
      bucket: 'arcward-media',
      surfacesDir: join(REPO_ROOT, 'assets/surfaces'),
      modelsDir: join(REPO_ROOT, 'assets/models'),
    });
    expect(livePlan.totalFiles).toBeGreaterThan(100);
    expect(livePlan.totalBytes).toBeGreaterThan(1_000_000);
  });
});
