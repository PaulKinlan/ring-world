import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as atmosBarrel from './pass.ts';

const ATMOS_DIR = import.meta.dirname;

const SPLIT_FILES = ['pass.ts', 'pass-shared.ts', 'pass-init.ts', 'pass-uniforms.ts'] as const;

const WGSL_SHA256 = {
  ATMOS_LUT_SHADER_WGSL: 'b2f9e48a750e738d941d95d9591d5c37be1aca171162d0ac91f07dbe54327e2d',
  ATMOS_SHADER_WGSL: '260e2ed503d26dff7da589ffefa33d41aaaab9e0da0ca3ce1f3bbdc94606777c',
  ATMOS_SHADER_F16_WGSL: '1c421382b768ec2c5fb76207fd693764fd6688574bb9dc1c9c1c70ec7cf04c7e',
} as const;

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function collectPassImports(fileName: string): string[] {
  const src = fs.readFileSync(path.join(ATMOS_DIR, fileName), 'utf8');
  const deps: string[] = [];
  for (const m of src.matchAll(/from '\.\/(pass[^']*\.ts)'/g)) {
    const dep = m[1];
    if (dep) deps.push(dep);
  }
  return deps;
}

describe('atmosphere/pass.ts modular split invariants (#7008)', () => {
  it('keeps pass.ts and every pass-* helper strictly <= 600 LOC with perf_now & beginRenderPass isolated', () => {
    for (const fileName of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(ATMOS_DIR, fileName), 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${fileName} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      if (fileName !== 'pass.ts') {
        expect(src.includes('performance.now('), `${fileName} introduced performance.now()`).toBe(
          false,
        );
        expect(src.includes('beginRenderPass('), `${fileName} introduced beginRenderPass()`).toBe(
          false,
        );
      }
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

  it('preserves all public exports and AtmospherePass prototype methods', () => {
    const expectedValues = [
      'flag',
      'supersededBy',
      'ATMOS_LUT_SHADER_WGSL',
      'buildAtmosShaderWgsl',
      'ATMOS_HDR_CAP',
      'ATMOS_SHADER_WGSL',
      'ATMOS_SHADER_F16_WGSL',
      'atmosLightKindForRing',
      'shouldClampAtmosLut',
      'atmosPipelineKey',
      'PRECOMPILED_ATMOS_KEYS',
      'selectAtmosPipelineKey',
      'wrapAtmosAbsS',
      'AtmospherePass',
      'createAtmospherePass',
      'default',
    ];
    for (const key of expectedValues) {
      expect(Object.hasOwn(atmosBarrel, key), `missing export ${key}`).toBe(true);
    }
    const expectedMethods = [
      'setEnabled',
      'invalidateLuts',
      'setRenderFlags',
      'init',
      'setRing',
      'encode',
      'destroy',
    ];
    for (const method of expectedMethods) {
      expect(
        typeof atmosBarrel.AtmospherePass.prototype[
          method as keyof typeof atmosBarrel.AtmospherePass.prototype
        ],
        `missing AtmospherePass.${method}`,
      ).toBe('function');
    }
  });

  it('locks bit-for-bit WGSL SHA-256 parity across LUT, f32, and f16 shaders', () => {
    expect(sha256(atmosBarrel.ATMOS_LUT_SHADER_WGSL)).toBe(WGSL_SHA256.ATMOS_LUT_SHADER_WGSL);
    expect(sha256(atmosBarrel.ATMOS_SHADER_WGSL)).toBe(WGSL_SHA256.ATMOS_SHADER_WGSL);
    expect(sha256(atmosBarrel.ATMOS_SHADER_F16_WGSL)).toBe(WGSL_SHA256.ATMOS_SHADER_F16_WGSL);
  });
});
