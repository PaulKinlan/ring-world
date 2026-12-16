// Structural, export parity, WGSL invariant, and acyclic DAG tests for the `groundcover/pass.ts` split.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import factory, * as passModule from './pass.ts';

const GROUNDCOVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const MAX_SUBMODULE_LOC = 600;

function readGroundCoverPassFiles(): string[] {
  return fs
    .readdirSync(GROUNDCOVER_DIR)
    .filter((f) => /^pass(?:-[^.]+)?\.ts$/.test(f))
    .sort();
}

describe('groundcover/pass split invariants', () => {
  it('keeps pass.ts and all pass-*.ts submodules <= 600 LOC with 0 performance.now() in helpers', () => {
    const files = readGroundCoverPassFiles();
    expect(files).toContain('pass.ts');
    expect(files).toContain('pass-shaders.ts');
    expect(files).toContain('pass-shared.ts');
    expect(files).toContain('pass-pipelines.ts');
    expect(files).toContain('pass-draws.ts');
    expect(files).toContain('pass-cull.ts');

    for (const file of files) {
      const src = fs.readFileSync(path.join(GROUNDCOVER_DIR, file), 'utf8');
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
    const files = readGroundCoverPassFiles();
    const edges = new Map<string, string[]>();
    for (const file of files) {
      const src = fs.readFileSync(path.join(GROUNDCOVER_DIR, file), 'utf8');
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
      for (const dep of edges.get(node) ?? []) {
        visit(dep, [...trail, node]);
      }
      state.set(node, 'done');
    };
    for (const file of files) visit(file, []);
  });

  it('preserves every public export, default factory, and shader constant from pass.ts', () => {
    const expectedExports = [
      'GROUNDCOVER_F16_ALIASES_WGSL',
      'GROUNDCOVER_F32_ALIASES_WGSL',
      'GROUNDCOVER_HDR_CAP',
      'GROUNDCOVER_PREPASS_SHADER_F16_WGSL',
      'GROUNDCOVER_PREPASS_SHADER_WGSL',
      'GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL',
      'GROUNDCOVER_ROCK_PREPASS_SHADER_WGSL',
      'GROUNDCOVER_ROCK_SHADER_F16_WGSL',
      'GROUNDCOVER_ROCK_SHADER_WGSL',
      'GROUNDCOVER_SCATTER_SHADER_F16_SUBGROUP_WGSL',
      'GROUNDCOVER_SCATTER_SHADER_F16_WGSL',
      'GROUNDCOVER_SCATTER_SHADER_SUBGROUP_WGSL',
      'GROUNDCOVER_SCATTER_SHADER_WGSL',
      'GROUNDCOVER_SHADER_F16_WGSL',
      'GROUNDCOVER_SHADER_WGSL',
      'GroundCoverPass',
      'buildGroundCoverPrepassShaderWgsl',
      'buildGroundCoverRockPrepassShaderWgsl',
      'buildGroundCoverRockShaderWgsl',
      'buildGroundCoverScatterShaderWgsl',
      'buildGroundCoverShaderWgsl',
      'default',
      'flag',
      'groundCoverOneillBandPairCount',
      'isGroundCoverPosInOneillWindow',
    ];
    expect(Object.keys(passModule).sort()).toEqual([...expectedExports].sort());
    expect(passModule.flag).toBe('render-ground-cover');
    expect(passModule.GROUNDCOVER_HDR_CAP).toBe(3.2);
    expect(passModule.default).toBe(factory);

    const pass = new passModule.GroundCoverPass();
    expect(pass.name).toBe('groundcover');
    expect(pass.prepassKind).toBe('opaque');
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.usingSubgroupScatter).toBe(false);
    expect(pass.hizCullEnabled).toBe(false);
    expect(pass.reducedMotion).toBe(false);
    expect(pass.hasPrepassWork).toBe(false);
    expect(passModule.default()).toBeInstanceOf(passModule.GroundCoverPass);
  });

  it('preserves composed lit & prepass WGSL shaders and f16/invariant hooks identically', () => {
    expect(passModule.GROUNDCOVER_SHADER_WGSL).toBe(passModule.buildGroundCoverShaderWgsl(false));
    expect(passModule.GROUNDCOVER_SHADER_F16_WGSL).toBe(
      passModule.buildGroundCoverShaderWgsl(true),
    );
    expect(passModule.GROUNDCOVER_PREPASS_SHADER_WGSL).toBe(
      passModule.buildGroundCoverPrepassShaderWgsl(false),
    );
    expect(passModule.GROUNDCOVER_PREPASS_SHADER_F16_WGSL).toBe(
      passModule.buildGroundCoverPrepassShaderWgsl(true),
    );

    expect(passModule.GROUNDCOVER_SHADER_WGSL).toContain(
      '@invariant @builtin(position) pos: vec4<f32>,',
    );
    expect(passModule.GROUNDCOVER_SHADER_WGSL).toContain('gcHdrClamp');
    expect(passModule.GROUNDCOVER_PREPASS_SHADER_WGSL).toContain('fn vsPrepass(');
    expect(passModule.GROUNDCOVER_PREPASS_SHADER_WGSL).toContain('fn fsPrepass(');
  });
});
