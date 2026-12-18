import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as passBarrel from './pass.ts';

const SKIRT_DIR = import.meta.dirname;

const SPLIT_FILES = [
  'pass.ts',
  'pass-shared.ts',
  'pass-overview.ts',
  'pass-spec.ts',
  'pass-resources.ts',
] as const;

const WGSL_SHA256 = {
  OVERVIEW_SKIRT_SHADER_WGSL: 'efb52dba67e8f5bc8f6ec414266e03c4ca23bcc59f51c8f0da192a5d75323841',
  OVERVIEW_SKIRT_SHADER_F16_WGSL:
    '813dd4ab5f66701add46c26d2a499a12dbba9eafd979a1e61aa299fe6d1749ee',
} as const;

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function collectPassImports(fileName: string): string[] {
  const src = fs.readFileSync(path.join(SKIRT_DIR, fileName), 'utf8');
  const deps: string[] = [];
  for (const m of src.matchAll(/from '\.\/(pass[^']*\.ts)'/g)) {
    const dep = m[1];
    if (dep) deps.push(dep);
  }
  return deps;
}

describe('horizon-skirt/pass.ts modular split invariants (#7000)', () => {
  it('keeps pass.ts and every pass-* helper strictly <= 600 LOC with 0 performance.now()', () => {
    for (const fileName of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(SKIRT_DIR, fileName), 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${fileName} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      expect(src.includes('performance.now('), `${fileName} introduced performance.now()`).toBe(
        false,
      );
    }
  });

  it('maintains a strictly acyclic import DAG across pass.ts and pass-* submodules', () => {
    const graph = new Map<string, string[]>();
    for (const fileName of SPLIT_FILES) {
      graph.set(fileName, collectPassImports(fileName));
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

  it('preserves all public exports and OverviewSkirtPass prototype methods', () => {
    const expectedValues = [
      'horizonSkirtOneillBandPairCount',
      'isHorizonSkirtPosInOneillWindow',
      'SKIRT_HDR_CAP',
      'flag',
      'buildOverviewSkirtShaderWgsl',
      'OVERVIEW_SKIRT_SHADER_WGSL',
      'OVERVIEW_SKIRT_SHADER_F16_WGSL',
      'OverviewSkirtPass',
      'createOverviewSkirtPass',
      'default',
    ];
    for (const key of expectedValues) {
      expect(Object.hasOwn(passBarrel, key), `missing export ${key}`).toBe(true);
    }
    const expectedMethods = [
      'setReducedMotion',
      'waitForPendingPipelines',
      'init',
      'setRing',
      'patchOverview',
      'uploadOverview',
      'preparePrepass',
      'prepass',
      'encode',
      'destroy',
    ];
    for (const method of expectedMethods) {
      expect(
        typeof passBarrel.OverviewSkirtPass.prototype[
          method as keyof typeof passBarrel.OverviewSkirtPass.prototype
        ],
        `missing OverviewSkirtPass.${method}`,
      ).toBe('function');
    }
  });

  it('locks bit-for-bit WGSL SHA-256 parity across f32 and f16 variants', () => {
    expect(sha256(passBarrel.OVERVIEW_SKIRT_SHADER_WGSL)).toBe(
      WGSL_SHA256.OVERVIEW_SKIRT_SHADER_WGSL,
    );
    expect(sha256(passBarrel.OVERVIEW_SKIRT_SHADER_F16_WGSL)).toBe(
      WGSL_SHA256.OVERVIEW_SKIRT_SHADER_F16_WGSL,
    );
  });
});
