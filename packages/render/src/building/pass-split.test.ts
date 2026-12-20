import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as passModule from './pass.ts';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const MODULES = ['pass.ts', 'pass-shared.ts', 'pass-resources.ts'] as const;

// #7188: the lamp shares the beacon's emissive core in both shader variants.
const EXPECTED_F32_SHA256 = 'b9690bf60a9c2c1501cf5c10b57f3c2d7c3cdc7efe3bb95f0d83f81a3559fdbe';
const EXPECTED_F16_SHA256 = '9e4fa924cf793eff47b08310932976ae47e0beeb927a52c11a5d91907d8f9097';

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

describe('building/pass.ts modular split invariants (#7023)', () => {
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

  it('preserves all public exports and BuildingPass prototype methods', () => {
    expect(passModule.flag).toBe('building');
    expect(passModule.BUILDING_HDR_CAP).toBe(3.2);
    expect(typeof passModule.buildBuildingShaderWgsl).toBe('function');
    expect(typeof passModule.createBuildingPass).toBe('function');
    expect(typeof passModule.default).toBe('function');
    expect(typeof passModule.BuildingPass).toBe('function');
    expect(passModule.BUILDING_PREVIEW_NONE).toBe(0);
    expect(passModule.BUILDING_PREVIEW_VALID).toBe(1);
    expect(passModule.BUILDING_PREVIEW_BLOCKED).toBe(2);
    expect(passModule.BUILDING_PREVIEW_PLACED).toBe(3);

    const proto = passModule.BuildingPass.prototype;
    for (const member of [
      'setBuildingBatch',
      'setReducedMotion',
      'setDrawDistance',
      'waitForPendingPipelines',
      'init',
      'setRing',
      'encode',
      'destroy',
    ] as const) {
      expect(typeof proto[member], `Missing method ${member}`).toBe('function');
    }
  });

  it('locks bit-for-bit WGSL SHA-256 parity across f32 and f16 shaders', () => {
    expect(sha256(passModule.BUILDING_SHADER_WGSL)).toBe(EXPECTED_F32_SHA256);
    expect(sha256(passModule.BUILDING_SHADER_F16_WGSL)).toBe(EXPECTED_F16_SHA256);
    expect(passModule.buildBuildingShaderWgsl(false)).toBe(passModule.BUILDING_SHADER_WGSL);
    expect(passModule.buildBuildingShaderWgsl(true)).toBe(passModule.BUILDING_SHADER_F16_WGSL);
  });
});
