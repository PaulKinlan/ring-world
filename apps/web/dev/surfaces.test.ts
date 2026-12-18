import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  copyFrondAssets,
  copySurfaceAssets,
  resolveFrondAsset,
  resolveSurfaceAsset,
  SURFACES_MANIFEST_CACHE,
  SURFACES_TEXTURE_CACHE,
} from './surfaces.ts';

const repo = resolve(import.meta.dirname, '../../..');
const tmp = mkdtempSync(join(tmpdir(), 'arcward-surfaces-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('frond card assets (#7178)', () => {
  const root = join(repo, 'assets/flora/fronds');
  const prefix = '/assets/flora/fronds/';

  it('publishes the manifest and only its runtime textures at the same paths as dev', () => {
    const dist = join(tmp, 'frond-dist');
    copyFrondAssets(root, dist);
    const output = join(dist, prefix);
    const manifest = readFileSync(join(output, 'manifest.json'), 'utf8');
    expect(manifest).toBe(readFileSync(join(root, 'manifest.json'), 'utf8'));
    expect(resolveFrondAsset(root, `${prefix}manifest.json?v=1`)?.filePath).toBe(
      join(root, 'manifest.json'),
    );
    const expected = ['manifest.json'];
    for (const card of JSON.parse(manifest).cards) {
      for (const format of [card.bc, card.fallback]) {
        for (const { path, bytes } of [format.normal, format.at]) {
          expected.push(path);
          expect(readFileSync(join(output, path))).toHaveLength(bytes);
          expect(resolveFrondAsset(root, prefix + path)?.filePath).toBe(join(root, path));
        }
      }
    }
    const files = readdirSync(output, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
    expect(files.sort()).toEqual(expected.map((path) => join(output, path)).sort());
  });

  it('rejects provenance, malformed paths and traversal', () => {
    for (const path of [
      'README.md',
      'card/prompt.json',
      'card/SOURCE.md',
      '%ZZ',
      '%2e%2e/a.at.png',
    ]) {
      expect(resolveFrondAsset(root, prefix + path)).toBeNull();
    }
  });
});

describe('surface library asset plugin (#569)', () => {
  const fakeRoot = join(tmp, 'src-surfaces');
  mkdirSync(join(fakeRoot, '1k/bc'), { recursive: true });
  mkdirSync(join(fakeRoot, '1k/fallback'), { recursive: true });
  mkdirSync(join(fakeRoot, '2k/bc'), { recursive: true });
  writeFileSync(join(fakeRoot, 'manifest.json'), '{"version":1}');
  writeFileSync(join(fakeRoot, 'README.md'), '# docs');
  writeFileSync(join(fakeRoot, '1k/bc/rock-layered.normal.ktx2'), 'ktx2');
  writeFileSync(join(fakeRoot, '1k/fallback/rock-layered.normal.png'), 'png');
  writeFileSync(join(fakeRoot, '2k/bc/moss.hr.ktx2'), 'ktx2-2k');

  it('resolves allowlisted manifest and KTX2/PNG texture paths with exact MIME & cache headers', () => {
    const manifest = resolveSurfaceAsset(fakeRoot, '/assets/surfaces/manifest.json?v=1');
    expect(manifest).toEqual({
      filePath: join(fakeRoot, 'manifest.json'),
      relPath: 'manifest.json',
      contentType: 'application/json; charset=utf-8',
      cacheControl: SURFACES_MANIFEST_CACHE,
    });

    const ktx = resolveSurfaceAsset(fakeRoot, '/assets/surfaces/1k/bc/rock-layered.normal.ktx2');
    expect(ktx).toEqual({
      filePath: join(fakeRoot, '1k/bc/rock-layered.normal.ktx2'),
      relPath: '1k/bc/rock-layered.normal.ktx2',
      contentType: 'image/ktx2',
      cacheControl: SURFACES_TEXTURE_CACHE,
    });

    const png = resolveSurfaceAsset(
      fakeRoot,
      '/assets/surfaces/1k/fallback/rock-layered.normal.png',
    );
    expect(png).toEqual({
      filePath: join(fakeRoot, '1k/fallback/rock-layered.normal.png'),
      relPath: '1k/fallback/rock-layered.normal.png',
      contentType: 'image/png',
      cacheControl: SURFACES_TEXTURE_CACHE,
    });
  });

  it('rejects non-surface paths, docs, traversal, and malformed percent encoding', () => {
    for (const bad of [
      '/',
      '/assets/other.js',
      '/assets/surfaces/',
      '/assets/surfaces/README.md',
      '/assets/surfaces/../package.json',
      '/assets/surfaces/1k/bc/../../manifest.json',
      '/assets/surfaces/%2e%2e/package.json',
      '/assets/surfaces/%ZZ',
      '/assets/surfaces/3k/bc/rock.normal.ktx2',
      '/assets/surfaces/1k/bc/rock.normal.js',
      '/assets/surfaces/2k/fallback/moss.normal.png',
    ]) {
      expect(resolveSurfaceAsset(fakeRoot, bad), bad).toBeNull();
    }
  });

  it('copies only runtime surface assets (manifest, 1k/, 2k/bc/) and excludes README.md and stale 2k/fallback/', () => {
    const stale2kFbDir = join(fakeRoot, '2k/fallback');
    mkdirSync(stale2kFbDir, { recursive: true });
    writeFileSync(join(stale2kFbDir, 'moss.normal.png'), 'stale');
    const dist = join(tmp, 'dist');
    const copied = copySurfaceAssets(fakeRoot, dist);
    expect(copied).toBe(4);
    expect(existsSync(join(dist, 'assets/surfaces/manifest.json'))).toBe(true);
    expect(existsSync(join(dist, 'assets/surfaces/1k/bc/rock-layered.normal.ktx2'))).toBe(true);
    expect(existsSync(join(dist, 'assets/surfaces/1k/fallback/rock-layered.normal.png'))).toBe(
      true,
    );
    expect(existsSync(join(dist, 'assets/surfaces/2k/bc/moss.hr.ktx2'))).toBe(true);
    expect(existsSync(join(dist, 'assets/surfaces/2k/fallback/moss.normal.png'))).toBe(false);
    expect(existsSync(join(dist, 'assets/surfaces/README.md'))).toBe(false);
  });

  it('resolves real committed repository surface assets', () => {
    const realRoot = join(repo, 'assets/surfaces');
    const m = resolveSurfaceAsset(realRoot, '/assets/surfaces/manifest.json');
    expect(m).not.toBeNull();
    expect(existsSync(m?.filePath ?? '')).toBe(true);
    const k = resolveSurfaceAsset(realRoot, '/assets/surfaces/1k/bc/rock-layered.normal.ktx2');
    expect(k).not.toBeNull();
    expect(existsSync(k?.filePath ?? '')).toBe(true);
  });
});
