import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as noise from './noise.ts';

const CLOUDS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SPLIT_FILES = ['noise-wgsl.ts', 'noise-volumes.ts', 'noise.ts'] as const;

const EXPECTED_BAKE_RGBA_SHA256 =
  'fa242cf65cf5dc00cbdc77603226d524f52a999de7f3e447c94dd21f9c83913b';
const EXPECTED_BAKE_R8_SHA256 = '60a35f0119c886d10825d6cbe44f8ca3e036222ca0d4e01205105ffc64bb21bd';
const EXPECTED_WEATHER_SHA256 = 'eccf63512e237678a66c65ac21bab4df37807a04d2e858e3ebe7daa960108c4c';

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function parseNoiseLocalDeps(src: string): string[] {
  const deps: string[] = [];
  for (const m of src.matchAll(/\bfrom\s+['"]\.\/(noise[^'"]+)['"]/g)) {
    if (m[1]) deps.push(m[1]);
  }
  return deps;
}

describe('clouds/noise modular split parity & structural invariants (#7054)', () => {
  it('keeps every split module <= 600 LOC with zero performance.now() calls', () => {
    for (const file of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(CLOUDS_DIR, file), 'utf8');
      const loc = src.trimEnd().split('\n').length;
      expect(loc, `${file} LOC (${loc}) must be <= 600`).toBeLessThanOrEqual(600);
      expect(src).not.toContain('performance.now');
    }
  });

  it('forms a strictly acyclic dependency DAG across noise submodules', () => {
    const graph = new Map<string, string[]>();
    for (const file of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(CLOUDS_DIR, file), 'utf8');
      graph.set(file, parseNoiseLocalDeps(src));
    }

    expect(graph.get('noise-wgsl.ts')).toEqual([]);
    expect(graph.get('noise-volumes.ts')).toEqual(['noise-wgsl.ts']);

    const state = new Map<string, 0 | 1 | 2>();
    function visit(node: string): void {
      const s = state.get(node) ?? 0;
      if (s === 1) throw new Error(`Cycle detected involving ${node}`);
      if (s === 2) return;
      state.set(node, 1);
      for (const dep of graph.get(node) ?? []) {
        visit(dep);
      }
      state.set(node, 2);
    }
    for (const file of SPLIT_FILES) visit(file);
  });

  it('preserves all public exports and CloudNoise prototype methods', () => {
    expect(Object.keys(noise).sort()).toEqual([
      'CLOUD_DETAIL_SIZE',
      'CLOUD_NOISE_BAKE_WGSL',
      'CLOUD_SHAPE_SIZE',
      'CLOUD_WEATHER_SIZE',
      'CLOUD_WEATHER_WGSL',
      'CloudNoise',
      'buildCloudNoiseBakeWgsl',
    ]);
    expect(noise.CLOUD_SHAPE_SIZE).toBe(128);
    expect(noise.CLOUD_DETAIL_SIZE).toBe(32);
    expect(noise.CLOUD_WEATHER_SIZE).toBe(128);
    expect(typeof noise.CloudNoise.prototype.invalidateWeather).toBe('function');
    expect(typeof noise.CloudNoise.prototype.updateWeather).toBe('function');
    expect(typeof noise.CloudNoise.prototype.destroy).toBe('function');
  });

  it('preserves exact byte-for-byte WGSL SHA-256 outputs', () => {
    expect(sha256(noise.CLOUD_NOISE_BAKE_WGSL)).toBe(EXPECTED_BAKE_RGBA_SHA256);
    expect(sha256(noise.buildCloudNoiseBakeWgsl('rgba8unorm'))).toBe(EXPECTED_BAKE_RGBA_SHA256);
    expect(sha256(noise.buildCloudNoiseBakeWgsl('r8unorm'))).toBe(EXPECTED_BAKE_R8_SHA256);
    expect(sha256(noise.CLOUD_WEATHER_WGSL)).toBe(EXPECTED_WEATHER_SHA256);
  });
});
