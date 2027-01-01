// Structural, export parity, WGSL hash, and acyclic DAG invariants for the `trees/pass.ts` split.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import factory, * as passModule from './pass.ts';

const TREES_DIR = path.dirname(fileURLToPath(import.meta.url));
const MAX_SUBMODULE_LOC = 600;

function readTreeFiles(pattern: RegExp): string[] {
  return fs
    .readdirSync(TREES_DIR)
    .filter((f) => pattern.test(f))
    .sort();
}

describe('trees/pass split invariants', () => {
  it('keeps pass.ts and all pass-*.ts submodules <= 600 LOC with 0 performance.now() in helpers', () => {
    const files = [
      'pass.ts',
      ...readTreeFiles(/^pass-.*\.ts$/).filter((f) => !f.endsWith('.test.ts')),
    ];
    expect(files).toContain('pass-shaders.ts');
    expect(files).toContain('pass-shared.ts');
    expect(files).toContain('pass-pipelines.ts');
    expect(files).toContain('pass-draws.ts');
    expect(files).toContain('pass-cull.ts');
    expect(files).toContain('pass-frame.ts');

    for (const file of files) {
      const src = fs.readFileSync(path.join(TREES_DIR, file), 'utf8');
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
    const files = [
      'pass.ts',
      ...readTreeFiles(/^pass-.*\.ts$/).filter((f) => !f.endsWith('.test.ts')),
    ];
    const edges = new Map<string, string[]>();
    for (const file of files) {
      const src = fs.readFileSync(path.join(TREES_DIR, file), 'utf8');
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
      'advanceSmoothedAglM',
      'buildTreeCullShaderWgsl',
      'buildTreeImpostorShaderWgsl',
      'buildTreeMeshShaderWgsl',
      'default',
      'flag',
      'isTreePosInOneillWindow',
      'TREE_CULL_SHADER_F16_WGSL',
      'TREE_CULL_SHADER_WGSL',
      'TREE_HDR_CAP',
      'TREE_IMPOSTOR_SHADER_F16_WGSL',
      'TREE_IMPOSTOR_SHADER_WGSL',
      'TREE_MESH_SHADER_F16_WGSL',
      'TREE_MESH_SHADER_WGSL',
      'TreePass',
      'treeOneillBandPairCount',
    ];
    expect(Object.keys(passModule).sort()).toEqual([...expectedExports].sort());
    expect(passModule.flag).toBe('render-trees');
    expect(passModule.default).toBe(factory);

    const pass = new passModule.TreePass();
    expect(pass.name).toBe('trees');
    expect(pass.prepassKind).toBe('opaque');
    expect(pass.prepassHasDiscard).toBe(true);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.cullUsingF16).toBe(false);
    expect(pass.hizCullEnabled).toBe(true);
    expect(pass.reducedMotion).toBe(false);
    expect(pass.hasPrepassWork).toBe(false);
    expect(passModule.default()).toBeInstanceOf(passModule.TreePass);
  });

  it('keeps tree dither coefficients constant through Naga override specialization', () => {
    for (const shader of [
      passModule.TREE_IMPOSTOR_SHADER_WGSL,
      passModule.TREE_IMPOSTOR_SHADER_F16_WGSL,
    ]) {
      expect(shader).toMatch(/fn treeDitherNoise[^}]*const magic = vec3<f32>/);
    }
  });

  it('preserves composed WGSL shaders and f16/invariant/override hooks identically', () => {
    expect(passModule.TREE_CULL_SHADER_WGSL).toBe(passModule.buildTreeCullShaderWgsl(false));
    expect(passModule.TREE_CULL_SHADER_F16_WGSL).toBe(passModule.buildTreeCullShaderWgsl(true));
    expect(passModule.TREE_MESH_SHADER_WGSL).toBe(passModule.buildTreeMeshShaderWgsl(false));
    expect(passModule.TREE_MESH_SHADER_F16_WGSL).toBe(passModule.buildTreeMeshShaderWgsl(true));
    expect(passModule.TREE_IMPOSTOR_SHADER_WGSL).toBe(
      passModule.buildTreeImpostorShaderWgsl(false),
    );
    expect(passModule.TREE_IMPOSTOR_SHADER_F16_WGSL).toBe(
      passModule.buildTreeImpostorShaderWgsl(true),
    );

    expect(passModule.TREE_CULL_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(passModule.TREE_CULL_SHADER_F16_WGSL).toContain('alias cf16 = f16;');
    expect(passModule.TREE_MESH_SHADER_WGSL).toContain(
      '@invariant @builtin(position) clipPos: vec4<f32>,',
    );
    expect(passModule.TREE_MESH_SHADER_WGSL).toContain('fn vsPrepass(');
    expect(passModule.TREE_MESH_SHADER_WGSL).toContain('fn fsPrepassOpaque(');
    expect(passModule.TREE_MESH_SHADER_WGSL).toContain('fn fsPrepassFade(');
    expect(passModule.TREE_IMPOSTOR_SHADER_WGSL).toContain(
      'override IMP_ALLOW_CLOSE_NORMAL: bool = true;',
    );
    expect(passModule.TREE_IMPOSTOR_SHADER_WGSL).toContain('fn fsPrepass(');
  });
});
