import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as expModule from './exposure.ts';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const MODULES = ['exposure.ts', 'exposure-math.ts', 'exposure-wgsl.ts'] as const;

const EXPECTED_HISTOGRAM_SHA256 =
  '3e74d7659626769ebf54cb5d1ee972c6ed9d8e3dc02b9e638c8477f11a676195';
const EXPECTED_REDUCE_SHA256 = '3182a6d358bb6a0b361f178f448d2dbfd211594f19c7484533c1363ff460ed7c';
const EXPECTED_SUBGROUP_SHA256 = '7c7c9af3434b71965d867a71f9cf4cefd1ec970ac60753b5196337b00fcc9ca9';

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

describe('post/exposure.ts modular split invariants (#7038)', () => {
  it('keeps exposure.ts and every exposure-* helper <= 600 LOC with 0 performance.now()', () => {
    for (const fileName of MODULES) {
      const fullPath = path.join(DIR, fileName);
      expect(fs.existsSync(fullPath), `${fileName} must exist`).toBe(true);
      const src = fs.readFileSync(fullPath, 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${fileName} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      expect(src.includes('performance.now('), `${fileName} introduced performance.now()`).toBe(
        false,
      );
      if (fileName !== 'exposure.ts') {
        expect(
          src.includes('beginComputePass(') || src.includes('beginRenderPass('),
          `${fileName} must keep pass dispatch in exposure.ts`,
        ).toBe(false);
      }
    }
  });

  it('maintains a strictly acyclic import DAG across exposure.ts and exposure-* submodules', () => {
    const graph = new Map<string, string[]>();
    for (const fileName of MODULES) {
      const src = fs.readFileSync(path.join(DIR, fileName), 'utf8');
      const deps: string[] = [];
      for (const m of src.matchAll(/from\s+['"]\.\/(exposure[^'"]*)['"]/g)) {
        if (m[1]) deps.push(m[1]);
      }
      graph.set(fileName, deps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const dfs = (node: string): void => {
      expect(visiting.has(node), `Cycle detected at ${node}`).toBe(false);
      if (visited.has(node)) return;
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        dfs(dep);
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const node of graph.keys()) dfs(node);
  });

  it('preserves all public exports and ExposureStage prototype methods', () => {
    for (const key of [
      'HISTOGRAM_BINS',
      'HISTOGRAM_WORKGROUP_X',
      'HISTOGRAM_WORKGROUP_Y',
      'HISTOGRAM_BUFFER_BYTES',
      'EXPOSURE_STATE_BYTES',
      'EXPOSURE_PARAMS_FLOATS',
      'EXPOSURE_PARAMS_BYTES',
      'DEFAULT_EXPOSURE_CONFIG',
      'DEFAULT_MIN_EXPOSURE_LOG2',
      'MIN_ARTIFICIAL_EXPOSURE_SHIFT_LOG2',
      'EXPOSURE_HISTOGRAM_WGSL',
      'EXPOSURE_REDUCE_WGSL',
      'EXPOSURE_REDUCE_SUBGROUP_WGSL',
      'buildExposureReduceWgsl',
      'luminanceRec709',
      'exposureRangeForRing',
      'histogramStrideForQuality',
      'luminanceToBin',
      'binCenterLog2',
      'isInsideStarDisc',
      'buildLuminanceHistogram',
      'computeHistogramTarget',
      'adaptExposure',
      'ExposureStage',
    ] as const) {
      expect(key in expModule, `Missing export ${key}`).toBe(true);
    }

    const proto = expModule.ExposureStage.prototype;
    for (const member of [
      'initPipelines',
      'reset',
      'prepare',
      'encodeHistogramIntoPass',
      'encodeReduceIntoPass',
      'encodeIntoPass',
      'encode',
      'destroy',
    ] as const) {
      expect(typeof proto[member], `Missing method ${member}`).toBe('function');
    }
  });

  it('locks bit-for-bit WGSL SHA-256 parity across histogram and reduce variants', () => {
    expect(sha256(expModule.EXPOSURE_HISTOGRAM_WGSL)).toBe(EXPECTED_HISTOGRAM_SHA256);
    expect(sha256(expModule.EXPOSURE_REDUCE_WGSL)).toBe(EXPECTED_REDUCE_SHA256);
    expect(sha256(expModule.EXPOSURE_REDUCE_SUBGROUP_WGSL)).toBe(EXPECTED_SUBGROUP_SHA256);
    expect(expModule.buildExposureReduceWgsl(false)).toBe(expModule.EXPOSURE_REDUCE_WGSL);
    expect(expModule.buildExposureReduceWgsl(true)).toBe(expModule.EXPOSURE_REDUCE_SUBGROUP_WGSL);
  });
});
