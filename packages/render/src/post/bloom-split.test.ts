import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as bloomBarrel from './bloom.ts';

const POST_DIR = import.meta.dirname;

const SPLIT_FILES = [
  'bloom.ts',
  'bloom-shaders.ts',
  'bloom-math.ts',
  'bloom-targets.ts',
  'bloom-encode.ts',
] as const;

const WGSL_SHA256 = {
  BLOOM_WGSL: 'fde86aacefde6dd88f1602cbcf56422e3b6b1368f50acd431e67599cea1d7fc3',
  BLOOM_F16_WGSL: 'ca28fbadc7ef92d1da1cdfa0ebd6501cdb4e030193d3f908f73b018b83685912',
  BLOOM_SUBGROUP_WGSL: 'c1724b9c5e03f4294a4e0c9bcedc0d2918ddd694e5d34932156c6ae430799370',
  BLOOM_F16_SUBGROUP_WGSL: 'f82bbb71b516b2d361ddb5b3ecdeb1c30c4a25cea69677942050efa2512bf15d',
  BLOOM_RG11B10_WGSL: 'f76baf6ce92700117af549166177df5cd6e671eb262551d3c1885252574eab88',
  BLOOM_F16_SUBGROUP_RG11B10_WGSL:
    '683e0febd9c098b826c1686eca770a7b8d144e0a88b908afe010044b2fb80107',
} as const;

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function collectBloomImports(fileName: string): string[] {
  const src = fs.readFileSync(path.join(POST_DIR, fileName), 'utf8');
  const deps: string[] = [];
  for (const m of src.matchAll(/from '\.\/(bloom[^']*\.ts)'/g)) {
    const dep = m[1];
    if (dep) deps.push(dep);
  }
  return deps;
}

describe('post/bloom.ts modular split invariants (#6996)', () => {
  it('keeps bloom.ts and every bloom-* helper strictly <= 600 LOC with 0 performance.now()', () => {
    for (const fileName of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(POST_DIR, fileName), 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${fileName} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      expect(src.includes('performance.now('), `${fileName} introduced performance.now()`).toBe(
        false,
      );
    }
  });

  it('maintains a strictly acyclic import DAG across bloom.ts and bloom-* submodules', () => {
    const graph = new Map<string, string[]>();
    for (const fileName of SPLIT_FILES) {
      graph.set(fileName, collectBloomImports(fileName));
    }
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (node: string): void => {
      if (visited.has(node)) return;
      expect(visiting.has(node), `cycle involving ${node}`).toBe(false);
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        visit(dep);
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const fileName of SPLIT_FILES) {
      visit(fileName);
    }
  });

  it('preserves all public exports and BloomPyramid prototype methods', () => {
    const expectedValues = [
      'BLOOM_LEVELS',
      'QUARTER_BLOOM_MIN_DIM',
      'DEFAULT_FIREFLY_STRENGTH',
      'DEFAULT_BLOOM_RADIUS',
      'BLOOM_WGSL',
      'buildBloomWgsl',
      'BLOOM_F16_WGSL',
      'BLOOM_SUBGROUP_WGSL',
      'BLOOM_F16_SUBGROUP_WGSL',
      'computeBloomMips',
      'computePyramidSizes',
      'bloomUpsampleWeight',
      'simulateUniformBloomEnergy',
      'karisDownsampleCpu',
      'BloomPyramid',
    ];
    for (const key of expectedValues) {
      expect(Object.hasOwn(bloomBarrel, key), `missing export ${key}`).toBe(true);
    }
    const expectedMethods = [
      'initPipelines',
      'ensure',
      'prepare',
      'prepareFromQuarterSeed',
      'waitForPendingPipelines',
      'encodeGateIntoPass',
      'encodeDispatchesIntoPass',
      'encodeIntoPass',
      'encode',
      'releaseTargets',
      'destroy',
    ];
    for (const method of expectedMethods) {
      expect(
        typeof bloomBarrel.BloomPyramid.prototype[
          method as keyof typeof bloomBarrel.BloomPyramid.prototype
        ],
        `missing BloomPyramid.${method}`,
      ).toBe('function');
    }
  });

  it('locks bit-for-bit WGSL SHA-256 parity across f16, subgroup, and rg11b10ufloat variants', () => {
    expect(sha256(bloomBarrel.BLOOM_WGSL)).toBe(WGSL_SHA256.BLOOM_WGSL);
    expect(sha256(bloomBarrel.BLOOM_F16_WGSL)).toBe(WGSL_SHA256.BLOOM_F16_WGSL);
    expect(sha256(bloomBarrel.BLOOM_SUBGROUP_WGSL)).toBe(WGSL_SHA256.BLOOM_SUBGROUP_WGSL);
    expect(sha256(bloomBarrel.BLOOM_F16_SUBGROUP_WGSL)).toBe(WGSL_SHA256.BLOOM_F16_SUBGROUP_WGSL);
    expect(sha256(bloomBarrel.buildBloomWgsl(false, false, 'rg11b10ufloat'))).toBe(
      WGSL_SHA256.BLOOM_RG11B10_WGSL,
    );
    expect(sha256(bloomBarrel.buildBloomWgsl(true, true, 'rg11b10ufloat'))).toBe(
      WGSL_SHA256.BLOOM_F16_SUBGROUP_RG11B10_WGSL,
    );
  });
});
