import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as tmModule from './tonemap.ts';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const MODULES = ['tonemap.ts', 'tonemap-presets.ts', 'tonemap-cpu.ts'] as const;

const EXPECTED_F32_SHA256 = 'de0cc750101f239c331045da471df311c7e5e6ef2ebf9793321f12b9661f70b1';
const EXPECTED_F16_SHA256 = '76f4622069dcde20b0e4ac1491d775312adf6ab1dbd3e038768492a74188ebe1';

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

describe('post/tonemap.ts modular split invariants (#7045)', () => {
  it('keeps tonemap.ts and every tonemap-* helper <= 600 LOC with 0 performance.now()', () => {
    for (const fileName of MODULES) {
      const fullPath = path.join(DIR, fileName);
      expect(fs.existsSync(fullPath), `${fileName} must exist`).toBe(true);
      const src = fs.readFileSync(fullPath, 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${fileName} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      expect(src.includes('performance.now('), `${fileName} introduced performance.now()`).toBe(
        false,
      );
      if (fileName !== 'tonemap.ts') {
        expect(
          src.includes('beginRenderPass('),
          `${fileName} must keep beginRenderPass in tonemap.ts`,
        ).toBe(false);
      }
    }
  });

  it('maintains a strictly acyclic import DAG across tonemap.ts and tonemap-* submodules', () => {
    const graph = new Map<string, string[]>();
    for (const fileName of MODULES) {
      const src = fs.readFileSync(path.join(DIR, fileName), 'utf8');
      const deps: string[] = [];
      for (const m of src.matchAll(/from\s+['"]\.\/(tonemap[^'"]*)['"]/g)) {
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

  it('preserves all public exports and PostToneMapStage prototype methods', () => {
    for (const key of [
      'DEMO_BLOOM_MIX',
      'DEMO_GRAIN_STRENGTH',
      'DEMO_PRE_EXPOSURE_SCALE',
      'DEMO_SATURATION',
      'DEMO_VIGNETTE',
      'DEMO_SHADOW_TINT',
      'DEMO_HIGHLIGHT_TINT',
      'REFERENCE_STAR_RGB',
      'TONEMAP_PARAMS_FLOATS',
      'TONEMAP_PARAMS_BYTES',
      'GRADE_PRESETS',
      'DEFAULT_POST_DIALS',
      'POST_TONEMAP_WGSL',
      'POST_TONEMAP_F16_WGSL',
      'buildTonemapWgsl',
      'applyGradePreset',
      'computeStarWhiteBalance',
      'acesFitted',
      'demoPostReference',
      'evaluateTonemapCpu',
      'packTonemapParams',
      'PostToneMapStage',
    ] as const) {
      expect(key in tmModule, `Missing export ${key}`).toBe(true);
    }

    const proto = tmModule.PostToneMapStage.prototype;
    for (const member of ['waitForPendingPipelines', 'encode', 'destroy'] as const) {
      expect(typeof proto[member], `Missing method ${member}`).toBe('function');
    }
  });

  it('locks bit-for-bit WGSL SHA-256 parity across f32 and f16 tonemap shaders', () => {
    expect(sha256(tmModule.POST_TONEMAP_WGSL)).toBe(EXPECTED_F32_SHA256);
    expect(sha256(tmModule.POST_TONEMAP_F16_WGSL)).toBe(EXPECTED_F16_SHA256);
    expect(tmModule.buildTonemapWgsl(false)).toBe(tmModule.POST_TONEMAP_WGSL);
    expect(tmModule.buildTonemapWgsl(true)).toBe(tmModule.POST_TONEMAP_F16_WGSL);
  });
});
