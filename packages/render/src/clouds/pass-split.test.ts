// Structural, export parity, SHA-256 WGSL lock, and acyclic DAG invariants for the `clouds/pass.ts` split.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import factory, * as passModule from './pass.ts';

const CLOUDS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MAX_SUBMODULE_LOC = 600;

const EXPECTED_WGSL_SHA256 = {
  CLOUD_MARCH_WGSL: '9f3a6322d328dafb3555528621dd7b00b208cf2222ce27037dfa1fe5d6e6d59d',
  CLOUD_MARCH_F16_WGSL: 'e5c82a2bce34f9cec0b649e5aba9ec45401bca1f7652f163fa55085fa18afbba',
  CLOUD_REPROJECT_WGSL: '8fa039a76270d787d9717cbc797191ff1a6c4f4ab7a090ae537131132c4f75f8',
  CLOUD_REPROJECT_SUBGROUP_WGSL: '1a3d076afbe4ea65abda46c1d5fa1771dd980080009fe869de33ef5e1d0efd45',
  CLOUD_REPROJECT_F16_WGSL: 'ea13f243a255b7ac174557b68eeed1cc9f9b63a354469879a6fff1666c44a5d4',
  CLOUD_REPROJECT_SUBGROUP_F16_WGSL:
    'c665e7131403cc8f18bc2ab6b33364029ed3b5e9739dda22bdbf8808f28b113a',
  CLOUD_COMPOSITE_WGSL: 'cca34c0322c7fb6b4a601dc445101d89bb327d23930117106c83c25618bd6b75',
  CLOUD_COMPOSITE_F16_WGSL: '4a3a217053ba9f64286c9e4b74c0ec4177e5f6ba516b44e507f3f8ae9825e693',
} as const;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function readCloudPassFiles(): string[] {
  return fs
    .readdirSync(CLOUDS_DIR)
    .filter((f) => /^pass(?:-[^.]+)*\.ts$/.test(f) && !f.endsWith('.test.ts'))
    .sort();
}

describe('clouds/pass split invariants', () => {
  it('keeps pass.ts and all pass-*.ts submodules <= 600 LOC with 0 performance.now() in helpers', () => {
    const files = readCloudPassFiles();
    expect(files).toContain('pass.ts');
    expect(files).toContain('pass-shared.ts');
    expect(files).toContain('pass-shader-march-sample.ts');
    expect(files).toContain('pass-shader-march.ts');
    expect(files).toContain('pass-shader-reproject.ts');
    expect(files).toContain('pass-shader-composite.ts');
    expect(files).toContain('pass-pipelines.ts');
    expect(files).toContain('pass-resources.ts');
    expect(files).toContain('pass-uniforms.ts');
    expect(files).toContain('pass-draws.ts');

    for (const file of files) {
      const src = fs.readFileSync(path.join(CLOUDS_DIR, file), 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${file} exceeds ${MAX_SUBMODULE_LOC} LOC (${lines})`).toBeLessThanOrEqual(
        MAX_SUBMODULE_LOC,
      );
      if (file !== 'pass.ts') {
        expect(src, `${file} must not call performance.now()`).not.toMatch(
          /\bperformance\.now\s*\(/,
        );
      }
    }
  });

  it('maintains a strictly acyclic import DAG across pass.ts and pass-*.ts', () => {
    const files = readCloudPassFiles();
    const edges = new Map<string, string[]>();
    for (const file of files) {
      const src = fs.readFileSync(path.join(CLOUDS_DIR, file), 'utf8');
      const deps: string[] = [];
      for (const m of src.matchAll(/from\s+['"]\.\/(pass[^'"]*\.ts)['"]/g)) {
        if (m[1]) deps.push(m[1]);
      }
      edges.set(file, deps);
    }

    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (node: string, trail: string[]) => {
      const cur = state.get(node);
      if (cur === 'done') return;
      if (cur === 'visiting') {
        throw new Error(`Circular dependency detected: ${[...trail, node].join(' -> ')}`);
      }
      state.set(node, 'visiting');
      for (const dep of edges.get(node) ?? []) visit(dep, [...trail, node]);
      state.set(node, 'done');
    };
    for (const file of files) visit(file, []);
  });

  it('preserves every public export, default factory, and CloudsPass API surface', () => {
    const expectedExports = [
      'CLOUD_COMPOSITE_F16_WGSL',
      'CLOUD_COMPOSITE_WGSL',
      'CLOUD_HDR_CAP',
      'CLOUD_MARCH_F16_WGSL',
      'CLOUD_MARCH_WGSL',
      'CLOUD_REPROJECT_F16_WGSL',
      'CLOUD_REPROJECT_SUBGROUP_F16_WGSL',
      'CLOUD_REPROJECT_SUBGROUP_WGSL',
      'CLOUD_REPROJECT_WGSL',
      'CloudsPass',
      'buildCloudReprojectWgsl',
      'createCloudsPass',
      'default',
      'flag',
    ];
    expect(Object.keys(passModule).sort()).toEqual([...expectedExports].sort());
    expect(passModule.flag).toBe('render-clouds');
    expect(passModule.CLOUD_HDR_CAP).toBe(6.0);
    expect(passModule.default).toBe(factory);

    const pass = passModule.createCloudsPass();
    expect(pass).toBeInstanceOf(passModule.CloudsPass);
    expect(pass.name).toBe('clouds');
    expect(pass.enabled).toBe(true);
    expect(pass.detailEnabled).toBe(true);
    expect(pass.reprojectEnabled).toBe(true);
    expect(pass.jitterEnabled).toBe(true);
    expect(pass.shadowOverlay).toBe(false);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.usingF16Reproj).toBe(false);
    expect(pass.usingSubgroupReproj).toBe(false);
    expect(pass.reducedMotion).toBe(false);
    expect(passModule.default()).toBeInstanceOf(passModule.CloudsPass);
  });

  it('locks exact SHA-256 hashes of all 8 WGSL exports bit-for-bit', () => {
    for (const [key, expectedHash] of Object.entries(EXPECTED_WGSL_SHA256)) {
      const code = passModule[key as keyof typeof EXPECTED_WGSL_SHA256];
      expect(sha256(code), `${key} SHA-256 mismatch`).toBe(expectedHash);
    }
  });
});
