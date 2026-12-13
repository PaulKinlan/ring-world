import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkWgsl, extractInlineWgsl, lintWgslSource, stripWgslComments } from './wgsl.ts';

const repo = resolve(import.meta.dirname, '../../..');

describe('wgsl portability and binding checks', () => {
  it('strips line and nested block comments while preserving line count', () => {
    const src = 'a // line comment\n/* outer /* nested */ still */b\nc';
    const stripped = stripWgslComments(src);
    expect(stripped.split('\n')).toHaveLength(src.split('\n').length);
    expect(stripped).not.toContain('line comment');
    expect(stripped).not.toContain('nested');
    expect(stripped.trimEnd().endsWith('b\nc')).toBe(true);
  });

  it('extracts inline /* wgsl */ templates with accurate line offsets and blanked interpolations', () => {
    const ts = [
      'const a = 1;',
      'export const S = /* wgsl */ `',
      `  $${'{HEADER}'}`,
      '  @group(0) @binding(1) var<uniform> frame: FrameUniforms;',
      '`;',
    ].join('\n');
    const snippets = extractInlineWgsl(ts);
    expect(snippets).toHaveLength(1);
    expect(snippets[0]?.startLine).toBe(2);
    const errors = lintWgslSource(
      snippets[0]?.code ?? '',
      'inline.ts',
      (snippets[0]?.startLine ?? 1) - 1,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('inline.ts:4:');
  });

  it('ignores /* wgsl */ inside comments/strings/regexes and handles braces in string interpolations (#520)', () => {
    const ts = [
      '// docs: /* wgsl */ `@group(0) @binding(9) var<uniform> f: FrameUniforms;`',
      "const doc = '/* wgsl */ `@group(0) @binding(9) var<uniform> f: FrameUniforms;`';",
      'const re = /\\/\\*\\s*wgsl\\s*\\*\\/\\s*`/g;',
      'export const REAL = /* wgsl */ `',
      `  $${"{cond ? '}' : '{'}"}`,
      '  @group(0) @binding(2) var<uniform> frame: FrameUniforms;',
      '`;',
    ].join('\n');
    const snippets = extractInlineWgsl(ts);
    expect(snippets).toHaveLength(1);
    expect(snippets[0]?.startLine).toBe(4);
    const errors = lintWgslSource(
      snippets[0]?.code ?? '',
      'real.ts',
      (snippets[0]?.startLine ?? 1) - 1,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('real.ts:6:');

    // Regexes with `{` inside template interpolations, postfix `! /` divisions on the same line,
    // and marked `/* wgsl */` literals nested inside unmarked template `${...}` expressions.
    const tricky = [
      `const a = \`$${'{/[{]/.test(v)}'}\`;`,
      'const half = count! / 2; const s1 = /* wgsl */ `',
      `  $${'{/[{]/.test(v)}'}`,
      '  @group(0) @binding(3) var<uniform> frame: FrameUniforms;',
      '`;',
      `const wrapped = \`/* wgsl */ \` + \`prefix $${'{wrap(/* wgsl */ `'}`,
      '  @group(0) @binding(4) var<uniform> frame: FrameUniforms;',
      '`)}`;',
    ].join('\n');
    const trickySnippets = extractInlineWgsl(tricky);
    expect(trickySnippets).toHaveLength(2);
    expect(trickySnippets[0]?.startLine).toBe(2);
    expect(trickySnippets[1]?.startLine).toBe(6);
    const e0 = lintWgslSource(
      trickySnippets[0]?.code ?? '',
      'tricky.ts',
      (trickySnippets[0]?.startLine ?? 1) - 1,
    );
    const e1 = lintWgslSource(
      trickySnippets[1]?.code ?? '',
      'tricky.ts',
      (trickySnippets[1]?.startLine ?? 1) - 1,
    );
    expect(e0[0]).toContain('tricky.ts:4:');
    expect(e1[0]).toContain('tricky.ts:7:');
  });

  it('rejects FrameUniforms bound outside @group(0) @binding(0) var<uniform>', () => {
    const ok = '@group(0) @binding(0) var<uniform> frame: FrameUniforms;';
    expect(lintWgslSource(ok, 'ok.wgsl')).toEqual([]);

    const okSuffixed = '@group(0u) @binding(0i) var <uniform> frame: FrameUniforms;';
    expect(lintWgslSource(okSuffixed, 'ok.wgsl')).toEqual([]);

    const badBinding = '@group(0) @binding(2) var<uniform> frame: FrameUniforms;';
    expect(lintWgslSource(badBinding, 'bad.wgsl')[0]).toContain('@group(0) @binding(0)');

    const badSpacedVar = '@group(0) @binding(2) var <uniform> frame: FrameUniforms;';
    expect(lintWgslSource(badSpacedVar, 'bad.wgsl')[0]).toContain('@group(0) @binding(0)');

    const badSuffixedGroup = '@group(1u) @binding(0u) var<uniform> frame: FrameUniforms;';
    expect(lintWgslSource(badSuffixedGroup, 'bad.wgsl')[0]).toContain('@group(0) @binding(0)');

    const badGroup = '@binding(0) @group(1) var<uniform> frame: FrameUniforms;';
    expect(lintWgslSource(badGroup, 'bad.wgsl')[0]).toContain('@group(0) @binding(0)');

    const badSpace = '@group(0) @binding(0) var<storage, read> frame: FrameUniforms;';
    expect(lintWgslSource(badSpace, 'bad.wgsl')[0]).toContain('var<uniform>');
  });

  it('catches Apple Metal 3 array-by-value parameters and legacy lightSampleAt calls (#165)', () => {
    const badFn = `
fn evalLight(light: array<vec4<f32>, 4>, s: f32) -> f32 {
  let x = light[0].x;
  return x + s;
}
`;
    const fnErrs = lintWgslSource(badFn, 'bad.wgsl');
    expect(fnErrs).toHaveLength(1);
    expect(fnErrs[0]).toContain("fn 'evalLight' takes fixed-size array<...> by value");

    // Parameters after attributed parameters (`@builtin(...)`, `@location(...)`) must still be checked (#520).
    const attributedBadFn = `
@fragment
fn shade(@builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32>, weights: array<vec4<f32>, 4>) -> @location(0) vec4<f32> {
  let w = weights[0];
  return vec4<f32>(uv, pos.z, w.x);
}
`;
    const attrErrs = lintWgslSource(attributedBadFn, 'attr.wgsl');
    expect(attrErrs).toHaveLength(1);
    expect(attrErrs[0]).toContain("fn 'shade' takes fixed-size array<...> by value");

    // Pointer parameters to arrays (`ptr<function, array<...>>`) are NOT passed by value.
    const ptrFn = `
fn sumPtr(xs: ptr<function, array<f32, 4>>, bias: f32) -> f32 {
  let a = (*xs)[0];
  return a + bias;
}
`;
    expect(lintWgslSource(ptrFn, 'ok.wgsl')).toEqual([]);

    // Trivial single-return forwarding wrapper (like legacy lightSampleAt) is permitted.
    const wrapper = `
fn lightSampleAt(light: array<vec4<f32>, 4>, s: f32, u: f32) -> LightSampleWgsl {
  return lightSampleAtVec4(light[0], light[1], light[2], s, u);
}
`;
    expect(lintWgslSource(wrapper, 'light-wgsl.ts')).toEqual([]);

    // Calling lightSampleAt(...) directly in a shader is rejected in favor of lightSampleAtVec4(...).
    const badCall = `
@fragment fn fs() -> @location(0) vec4<f32> {
  let l = lightSampleAt(frame.light, 0.5, 0.0);
  return vec4<f32>(l.sunVisible);
}
`;
    const callErrs = lintWgslSource(badCall, 'sky.wgsl');
    expect(callErrs).toHaveLength(1);
    expect(callErrs[0]).toContain('lightSampleAtVec4');

    // Explicit opt-out comment is respected when intentional.
    const allowed = `
// wgsl-allow: array-by-value
fn helper(xs: array<f32, 4>) -> f32 {
  let a = xs[0];
  return a + xs[1];
}
`;
    expect(lintWgslSource(allowed, 'ok.wgsl')).toEqual([]);
  });

  it('rejects WGSL reserved keywords as struct member names (e.g. meta)', () => {
    const badStruct = `
struct TileInstance {
  origin: vec4<f32>,
  meta: vec4<u32>,
  // super: f32,  <-- comment must be ignored
};
`;
    const errs = lintWgslSource(badStruct, 'terrain.wgsl');
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain("'meta' is a reserved WGSL keyword");
  });

  it('catches invalid WGSL select() on matrices while allowing vectors, scalars, and comments', () => {
    const badMembers = `
struct Cfg {
  cloudMatrix: mat4x4<f32>,
  tint: vec4<f32>,
};
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> vcfg: Cfg;
fn sampleCloud(useCloud: bool, alt: mat3x3<f16>, b: mat3x3f) -> mat4x4<f32> {
  let m = select(frame.cloudShadow, vcfg.cloudMatrix, useCloud);
  let inferred = vcfg.cloudMatrix;
  let m2 = select(inferred, frame.prevViewProj, 1u < 2u);
  let m3 = select(alt, b, useCloud);
  let m4 = select(mat2x2<f32>(1.0, 0.0, 0.0, 1.0), mat2x2f(2.0, 0.0, 0.0, 2.0), useCloud);
  return m + m2;
}
`;
    const memberErrs = lintWgslSource(badMembers, 'froxel.wgsl');
    expect(memberErrs).toHaveLength(4);
    expect(memberErrs[0]).toContain('froxel.wgsl:9: select() on matrix type is invalid');
    expect(memberErrs[0]).toContain(
      'var m = frame.cloudShadow; if (useCloud) { m = vcfg.cloudMatrix; }',
    );
    expect(memberErrs[1]).toContain('froxel.wgsl:11:');
    expect(memberErrs[2]).toContain('froxel.wgsl:12:');
    expect(memberErrs[3]).toContain('froxel.wgsl:13:');

    const okCases = `
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
fn helper1() -> f32 {
  let m: mat4x4<f32> = frame.viewProj;
  return m[0].x;
}
fn helper2(flag: bool, a: vec4<f32>, b: vec4<f32>) -> vec4<f32> {
  // select(frame.viewProj, frame.prevViewProj, flag)  <-- comment must be ignored
  let m: f32 = 1.0;
  let s = select(m, 2.0, flag);
  let col = select(frame.cloudShadow[0], frame.viewProj[1], flag);
  let v = select(a, b, flag);
  return col + v + vec4<f32>(s);
}
`;
    expect(lintWgslSource(okCases, 'ok.wgsl')).toEqual([]);

    const tmpRoot = mkdtempSync(join(tmpdir(), 'wgsl-select-mat-'));
    try {
      const pkgDir = join(tmpRoot, 'packages/render/src');
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(
        join(pkgDir, 'header.ts'),
        'export const H = /* wgsl */ `struct CustomCfg { cullMat: mat4x4<f32>, };`;\n',
      );
      writeFileSync(
        join(pkgDir, 'cull.wgsl'),
        [
          '@group(0) @binding(1) var<uniform> cfg: CustomCfg;',
          'fn pick(usePrev: bool) -> mat4x4<f32> {',
          '  return select(cfg.cullMat, cfg.cullMat, usePrev);',
          '}',
        ].join('\n'),
      );
      const crossErrs = checkWgsl(tmpRoot, ['packages']);
      expect(crossErrs).toHaveLength(1);
      expect(crossErrs[0]).toContain('cull.wgsl:3: select() on matrix type is invalid');
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('accepts every WGSL shader currently in this repository', () => {
    expect(checkWgsl(repo)).toEqual([]);
  });
});
