import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as passModule from './pass.ts';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const MODULES = ['pass.ts', 'pass-shared.ts', 'pass-resources.ts'] as const;

const EXPECTED_F32_SHA256 = '4b687c134ac398d738a8ae63e29c438af4a027696984c68f95be9400a8c01f54';
const EXPECTED_F16_SHA256 = '50a98d8a2e56a5e380db6339874e100414605ab8453a162dcb77788e215996a3';

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

describe('fauna/pass.ts modular split invariants (#7031)', () => {
  it('keeps pass.ts and every pass-* helper <= 600 LOC with 0 performance.now()', () => {
    for (const fileName of MODULES) {
      const fullPath = path.join(DIR, fileName);
      expect(fs.existsSync(fullPath), `${fileName} must exist`).toBe(true);
      const src = fs.readFileSync(fullPath, 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${fileName} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      expect(src.includes('performance.now('), `${fileName} introduced performance.now()`).toBe(
        false,
      );
      if (fileName !== 'pass.ts') {
        expect(
          src.includes('beginRenderPass('),
          `${fileName} must keep beginRenderPass in pass.ts`,
        ).toBe(false);
      }
    }
  });

  it('maintains a strictly acyclic import DAG across pass.ts and pass-* submodules', () => {
    const graph = new Map<string, string[]>();
    for (const fileName of MODULES) {
      const src = fs.readFileSync(path.join(DIR, fileName), 'utf8');
      const deps: string[] = [];
      for (const m of src.matchAll(/from\s+['"]\.\/(pass[^'"]*)['"]/g)) {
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

  it('preserves all public exports and FaunaPass prototype methods', () => {
    expect(passModule.flag).toBe('fauna');
    expect(passModule.FAUNA_CONTACT_SHADOW_DIST_M).toBe(85);
    expect(passModule.FAUNA_CONTACT_SHADOW_PLANS).toEqual([0, 3, 4]);
    expect(typeof passModule.buildFaunaShaderWgsl).toBe('function');
    expect(typeof passModule.default).toBe('function');
    expect(typeof passModule.FaunaPass).toBe('function');

    const proto = passModule.FaunaPass.prototype;
    for (const member of [
      'setIsolatedTiming',
      'setModularFaunaEnabled',
      'setFaunaBatch',
      'getFaunaBatch',
      'setReducedMotion',
      'setDrawDistanceM',
      'setForcedLod',
      'setLodOverride',
      'setContactShadowsEnabled',
      'setPlanSkin',
      'setPlanOverride',
      'init',
      'setRing',
      'prepass',
      'encode',
      'destroy',
    ] as const) {
      expect(typeof proto[member], `Missing method ${member}`).toBe('function');
    }
  });

  it('locks bit-for-bit WGSL SHA-256 parity across f32 and f16 shaders', () => {
    expect(sha256(passModule.FAUNA_SHADER_WGSL)).toBe(EXPECTED_F32_SHA256);
    expect(sha256(passModule.FAUNA_SHADER_F16_WGSL)).toBe(EXPECTED_F16_SHA256);
    expect(passModule.buildFaunaShaderWgsl(false)).toBe(passModule.FAUNA_SHADER_WGSL);
    expect(passModule.buildFaunaShaderWgsl(true)).toBe(passModule.FAUNA_SHADER_F16_WGSL);
  });
});
