import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import { FROXEL_VOLUMETRIC_UNIFORMS_WGSL } from './froxel-temporal.ts';
import { HIFI_MULTI_SCATTER_SCALE_WGSL } from './lut-shaders.ts';
import * as hifiPass from './pass.ts';
import { HIFI_SKYLIGHT_WGSL } from './skylight.ts';
import { hifiPrecisionHeaderWgsl } from './wgsl-precision.ts';

const HIFI_DIR = path.dirname(fileURLToPath(import.meta.url));
const SPLIT_FILES = ['pass-shared.ts', 'pass-init.ts', 'pass-encode.ts', 'pass.ts'] as const;

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function parsePassLocalDeps(src: string): string[] {
  const deps: string[] = [];
  for (const m of src.matchAll(/\bfrom\s+['"]\.\/(pass[^'"]+)['"]/g)) {
    if (m[1]) deps.push(m[1]);
  }
  return deps.sort();
}

describe('atmosphere-hifi/pass modular split parity & structural invariants (#7064)', () => {
  it('keeps every split module <= 600 LOC without adding performance.now() calls', () => {
    for (const file of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(HIFI_DIR, file), 'utf8');
      const loc = src.trimEnd().split('\n').length;
      expect(loc, `${file} LOC (${loc}) must be <= 600`).toBeLessThanOrEqual(600);
      const perfNowCount = (src.match(/performance\.now\(/g) ?? []).length;
      if (file === 'pass.ts') {
        expect(perfNowCount).toBeLessThanOrEqual(4);
      } else {
        expect(perfNowCount, `${file} must have 0 performance.now() calls`).toBe(0);
      }
    }
  });

  it('forms a strictly acyclic dependency DAG across pass submodules', () => {
    const graph = new Map<string, string[]>();
    for (const file of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(HIFI_DIR, file), 'utf8');
      graph.set(file, parsePassLocalDeps(src));
    }

    expect(graph.get('pass-shared.ts')).toEqual([]);
    expect(graph.get('pass-encode.ts')).toEqual([]);
    expect(graph.get('pass-init.ts')).toEqual(['pass-shared.ts']);

    const state = new Map<string, 0 | 1 | 2>();
    function visit(node: string): void {
      const s = state.get(node) ?? 0;
      if (s === 1) throw new Error(`Cycle detected involving ${node}`);
      if (s === 2) return;
      state.set(node, 1);
      for (const dep of graph.get(node) ?? []) {
        visit(dep);
      }
      state.set(node, 2);
    }
    for (const file of SPLIT_FILES) visit(file);
  });

  it('preserves all public exports and AtmosphereHifiPass prototype methods', () => {
    expect(Object.keys(hifiPass).sort()).toEqual([
      'AtmosphereHifiPass',
      'HIFI_FROXEL_SHADER_WGSL',
      'HIFI_SKYLIGHT_SHADER_WGSL',
      'buildHifiFroxelShaderWgsl',
      'buildHifiSkyLightShaderWgsl',
      'createAtmosphereHifiPass',
      'default',
      'flag',
    ]);
    expect(hifiPass.flag).toBe('atmo-hifi');
    expect(typeof hifiPass.default).toBe('function');
    expect(typeof hifiPass.createAtmosphereHifiPass).toBe('function');
    const proto = hifiPass.AtmosphereHifiPass.prototype;
    for (const method of [
      'setVolumetricsEnabled',
      'setCloudShadow',
      'resetFroxelHistory',
      'setReducedMotion',
      'setEnabled',
      'setDials',
      'setTierOverride',
      'invalidate',
      'computeDiagnosticSkyLightCpu',
      'setRenderFlags',
      'init',
      'setRing',
      'encode',
      'destroy',
    ]) {
      expect(typeof (proto as unknown as Record<string, unknown>)[method]).toBe('function');
    }
  });

  it('preserves exact byte-for-byte froxel & skylight WGSL shader composition (f32 and f16)', () => {
    const commonWgsl = fs.readFileSync(path.join(HIFI_DIR, 'common.wgsl'), 'utf8');
    const froxelBodyWgsl = fs.readFileSync(path.join(HIFI_DIR, 'froxel.wgsl'), 'utf8');
    const skylightBodyWgsl = fs.readFileSync(path.join(HIFI_DIR, 'skylight.wgsl'), 'utf8');

    for (const useF16 of [false, true]) {
      const expectedFroxel = `${hifiPrecisionHeaderWgsl(useF16)}\n${FRAME_UNIFORMS_WGSL}\n${SKY_LIGHT_WGSL}\n${commonWgsl}\n${HIFI_MULTI_SCATTER_SCALE_WGSL}\n${FROXEL_VOLUMETRIC_UNIFORMS_WGSL}\n${froxelBodyWgsl}`;
      const expectedSkylight = `${hifiPrecisionHeaderWgsl(useF16)}\n${FRAME_UNIFORMS_WGSL}\n${SKY_LIGHT_WGSL}\n${commonWgsl}\n${HIFI_SKYLIGHT_WGSL}\n${skylightBodyWgsl}`;
      expect(sha256(hifiPass.buildHifiFroxelShaderWgsl(useF16))).toBe(sha256(expectedFroxel));
      expect(sha256(hifiPass.buildHifiSkyLightShaderWgsl(useF16))).toBe(sha256(expectedSkylight));
    }
    expect(hifiPass.HIFI_FROXEL_SHADER_WGSL).toBe(hifiPass.buildHifiFroxelShaderWgsl(false));
    expect(hifiPass.HIFI_SKYLIGHT_SHADER_WGSL).toBe(hifiPass.buildHifiSkyLightShaderWgsl(false));
  });
});
