import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  copyModelAssets,
  MODELS_GLB_CACHE,
  MODELS_MANIFEST_CACHE,
  resolveModelAsset,
} from './models.ts';

const tmp = mkdtempSync(join(tmpdir(), 'arcward-models-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('model library asset plugin (#1416)', () => {
  const fakeRoot = join(tmp, 'src-models');
  mkdirSync(join(fakeRoot, 'ruins'), { recursive: true });
  mkdirSync(join(fakeRoot, 'craft'), { recursive: true });
  writeFileSync(join(fakeRoot, 'manifest.json'), '{"version":1,"models":[]}');
  writeFileSync(join(fakeRoot, 'README.md'), '# models');
  writeFileSync(join(fakeRoot, 'ruins/SOURCE.md'), '# source');
  writeFileSync(join(fakeRoot, 'ruins/plinth-1.a1b2c3d4.glb'), 'glTF');
  writeFileSync(join(fakeRoot, 'craft/flycycle.deadbeef.glb'), 'glTF');

  it('resolves allowlisted manifest and hashed/unhashed GLB paths with exact MIME & cache headers', () => {
    const manifest = resolveModelAsset(fakeRoot, '/assets/models/manifest.json?v=1');
    expect(manifest).toEqual({
      filePath: join(fakeRoot, 'manifest.json'),
      relPath: 'manifest.json',
      contentType: 'application/json; charset=utf-8',
      cacheControl: MODELS_MANIFEST_CACHE,
    });

    const hashedGlb = resolveModelAsset(fakeRoot, '/assets/models/ruins/plinth-1.a1b2c3d4.glb');
    expect(hashedGlb).toEqual({
      filePath: join(fakeRoot, 'ruins/plinth-1.a1b2c3d4.glb'),
      relPath: 'ruins/plinth-1.a1b2c3d4.glb',
      contentType: 'model/gltf-binary',
      cacheControl: MODELS_GLB_CACHE,
    });

    const unhashedGlb = resolveModelAsset(fakeRoot, '/assets/models/craft/flycycle.glb');
    expect(unhashedGlb).toEqual({
      filePath: join(fakeRoot, 'craft/flycycle.glb'),
      relPath: 'craft/flycycle.glb',
      contentType: 'model/gltf-binary',
      cacheControl: MODELS_MANIFEST_CACHE,
    });
  });

  it('rejects non-model paths, docs, SOURCE.md, traversal, and malformed percent encoding', () => {
    for (const bad of [
      '/',
      '/assets/surfaces/manifest.json',
      '/assets/models/',
      '/assets/models/README.md',
      '/assets/models/ruins/SOURCE.md',
      '/assets/models/../package.json',
      '/assets/models/ruins/../../manifest.json',
      '/assets/models/%2e%2e/package.json',
      '/assets/models/%ZZ',
      '/assets/models/ruins/plinth.js',
      '/assets/models/ruins\\plinth.a1b2c3d4.glb',
      '/assets/models/ruins/plinth.a1b2c3d4.glb%00',
    ]) {
      expect(resolveModelAsset(fakeRoot, bad), bad).toBeNull();
    }
  });

  it('copies only runtime model assets (manifest.json and *.glb) and excludes README.md and SOURCE.md', () => {
    const dist = join(tmp, 'dist');
    const copied = copyModelAssets(fakeRoot, dist);
    expect(copied).toBe(3);
    expect(existsSync(join(dist, 'assets/models/manifest.json'))).toBe(true);
    expect(existsSync(join(dist, 'assets/models/ruins/plinth-1.a1b2c3d4.glb'))).toBe(true);
    expect(existsSync(join(dist, 'assets/models/craft/flycycle.deadbeef.glb'))).toBe(true);
    expect(existsSync(join(dist, 'assets/models/README.md'))).toBe(false);
    expect(existsSync(join(dist, 'assets/models/ruins/SOURCE.md'))).toBe(false);
  });

  it('returns 0 cleanly when modelsRoot does not exist yet', () => {
    const dist = join(tmp, 'dist-empty');
    expect(copyModelAssets(join(tmp, 'does-not-exist'), dist)).toBe(0);
    expect(existsSync(join(dist, 'assets/models'))).toBe(false);
  });
});
