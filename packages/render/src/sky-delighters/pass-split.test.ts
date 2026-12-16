import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as passBarrel from './pass.ts';

const DIR = import.meta.dirname;

const SPLIT_FILES = ['pass.ts', 'pass-shared.ts', 'pass-pack.ts'] as const;

const WGSL_SHA256 = {
  SKY_DELIGHTERS_SHADER_WGSL: '57eb255edb538ca4fa2a4d7e1d0be03560f1870fa5733cf56784c2a51da69b00',
  SKY_DELIGHTERS_SHADER_F16_WGSL:
    '671ab229aacfa0134987ed3b5ff5b575613d73ba38bdca24d022e53f239ac9db',
} as const;

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function collectPassImports(fileName: string): string[] {
  const src = fs.readFileSync(path.join(DIR, fileName), 'utf8');
  const deps: string[] = [];
  for (const m of src.matchAll(/from '\.\/(pass[^']*\.ts)'/g)) {
    const dep = m[1];
    if (dep) deps.push(dep);
  }
  return deps;
}

describe('sky-delighters/pass.ts modular split invariants (#7016)', () => {
  it('keeps pass.ts and every pass-* helper strictly <= 600 LOC with 0 performance.now()', () => {
    for (const fileName of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(DIR, fileName), 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${fileName} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      expect(src.includes('performance.now('), `${fileName} introduced performance.now()`).toBe(
        false,
      );
      if (fileName !== 'pass.ts') {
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

  it('preserves all public exports and SkyDelightersPass prototype methods', () => {
    const expectedValues = [
      'flag',
      'SKY_DELIGHTERS_PASS_ORDER',
      'SKY_DELIGHTERS_HDR_CAP',
      'buildSkyDelightersShaderWgsl',
      'SKY_DELIGHTERS_SHADER_WGSL',
      'SKY_DELIGHTERS_SHADER_F16_WGSL',
      'SkyDelightersPass',
      'createSkyDelightersPass',
      'default',
    ];
    for (const key of expectedValues) {
      expect(Object.hasOwn(passBarrel, key), `missing export ${key}`).toBe(true);
    }
    const expectedMethods = [
      'setRenderFlags',
      'setReducedMotion',
      'waitForPendingPipelines',
      'setDebugOverride',
      'init',
      'setRing',
      'encode',
      'destroy',
    ];
    for (const method of expectedMethods) {
      expect(
        typeof passBarrel.SkyDelightersPass.prototype[
          method as keyof typeof passBarrel.SkyDelightersPass.prototype
        ],
        `missing SkyDelightersPass.${method}`,
      ).toBe('function');
    }
  });

  it('locks bit-for-bit WGSL SHA-256 parity across f32 and f16 shaders', () => {
    expect(sha256(passBarrel.SKY_DELIGHTERS_SHADER_WGSL)).toBe(
      WGSL_SHA256.SKY_DELIGHTERS_SHADER_WGSL,
    );
    expect(sha256(passBarrel.SKY_DELIGHTERS_SHADER_F16_WGSL)).toBe(
      WGSL_SHA256.SKY_DELIGHTERS_SHADER_F16_WGSL,
    );
  });
});
