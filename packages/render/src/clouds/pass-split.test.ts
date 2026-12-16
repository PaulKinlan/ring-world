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
  CLOUD_MARCH_WGSL: '69a99868927e0ce96edad2ff89b2d4ebb17bd7f25a674f0a94c73d930138e6b8',
  CLOUD_MARCH_F16_WGSL: '25263728ab0c6c1153bc7be2c4451b4602547c9acfa12df983f530c7779351aa',
  CLOUD_REPROJECT_WGSL: '2f5ae90b504213ce7dcddd6892bf3d27b315f7158c19b7be7539f05e26d56d86',
  CLOUD_REPROJECT_SUBGROUP_WGSL: 'bcccc911804e1cbe03ef93ac406f05a0da6a409b705e46600de32a8b101650c8',
  CLOUD_REPROJECT_F16_WGSL: '667a7623a1f9bdf0a9094f255b58ad5346bff23195a7e24348372c70d42bdf41',
  CLOUD_REPROJECT_SUBGROUP_F16_WGSL:
    'de753a16ebb2a999f6d9073a7f9e325c437dc2ab47f6b361bae3dc5588327cd9',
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
