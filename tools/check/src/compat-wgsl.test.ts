import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkCompatWgsl, lintCompatWgsl } from './compat-wgsl.ts';

const repo = resolve(import.meta.dirname, '../../..');

describe('compat-wgsl check (#7356)', () => {
  it('flags @interpolate(flat) and @interpolate(flat, first) in any spacing', () => {
    const src = [
      'struct V {',
      '  @location(0) @interpolate(flat) a: u32,',
      '  @location(1) @interpolate(flat, first) b: f32,',
      '  @location(2) @interpolate( flat ) c: f32,',
      '  @location(3) @interpolate(flat,first) d: f32,',
      '  @location(4) @interpolate(flat,) e: f32,',
      '}',
    ].join('\n');
    const errors = lintCompatWgsl(src, 'x.wgsl');
    expect(errors).toHaveLength(5);
    expect(errors[0]).toContain('x.wgsl:2:');
    expect(errors[1]).toContain('x.wgsl:3:');
    expect(errors[4]).toContain('x.wgsl:6:');
  });

  it('passes flat, either and the other interpolation modes', () => {
    const src = [
      '@location(0) @interpolate(flat, either) a: u32,',
      '@location(1) @interpolate(flat,either) b: u32,',
      '@location(2) @interpolate(perspective, centroid) c: f32,',
      '@location(3) @interpolate(linear) d: f32,',
    ].join('\n');
    expect(lintCompatWgsl(src, 'x.wgsl')).toEqual([]);
  });

  it('ignores comments but sees inline WGSL in plain TS strings', () => {
    const ts = [
      '// varyings were @interpolate(flat) before #7356',
      '/* @interpolate(flat, first) */',
      "const ANCHOR = '  @location(4) @interpolate(flat) fadeCode: f32,';",
    ].join('\n');
    const errors = lintCompatWgsl(ts, 'a.ts');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('a.ts:3:');
  });

  it('walks .wgsl and non-test .ts files, skipping tests and node_modules', () => {
    const dir = mkdtempSync(join(tmpdir(), 'compat-wgsl-'));
    try {
      mkdirSync(join(dir, 'packages/p/src'), { recursive: true });
      mkdirSync(join(dir, 'packages/p/node_modules/q'), { recursive: true });
      const bad = '@location(0) @interpolate(flat) a: u32,';
      writeFileSync(join(dir, 'packages/p/src/s.wgsl'), bad);
      writeFileSync(join(dir, 'packages/p/src/s.ts'), `const S = \`${bad}\`;`);
      writeFileSync(join(dir, 'packages/p/src/s.test.ts'), `expect(x).not.toContain('${bad}');`);
      writeFileSync(join(dir, 'packages/p/node_modules/q/s.wgsl'), bad);
      const errors = checkCompatWgsl(dir);
      expect(errors).toHaveLength(2);
      expect(errors.some((e) => e.startsWith('packages/p/src/s.wgsl:1:'))).toBe(true);
      expect(errors.some((e) => e.startsWith('packages/p/src/s.ts:1:'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the repository has no forbidden flat interpolation', () => {
    expect(checkCompatWgsl(repo)).toEqual([]);
  });
});
