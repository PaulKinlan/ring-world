import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { attributesPaulAsDecider, checkDecisions } from './decisions.ts';
import { checkDeterminism, stripNonCode } from './determinism.ts';
import { checkImports, stripNonImportCode } from './imports.ts';
import { checkLayers } from './layers.ts';
import { checkLockfile } from './lockfile.ts';
import { checkTestPerfNow } from './perf-now.ts';
import {
  checkForcedColorsButtons,
  checkPassOrderUniqueness,
  checkPrQualityGuards,
  checkRenderPassHygiene,
  checkRingGenProperty,
  checkWorldgenNonPotWrap,
} from './pr-quality-guards.ts';
import { changedPackageDirs, parseFileTimes } from './run-check.ts';
import { formatBoard, readTasks } from './tasks.ts';
import { readWorkspace } from './workspace.ts';

const fx = (name: string) => resolve(import.meta.dirname, '../fixtures', name);
const repo = resolve(import.meta.dirname, '../../..');

describe('layers', () => {
  it('passes a well-formed workspace', () => {
    expect(checkLayers(readWorkspace(fx('good')))).toEqual([]);
  });
  it('rejects upward and same-layer dependencies and a missing layer', () => {
    const errors = checkLayers(readWorkspace(fx('bad-layer')));
    expect(
      errors.some((e) => e.includes('@arcward/core (layer 0) may not depend on @arcward/rng')),
    ).toBe(true);
    expect(
      errors.some((e) =>
        e.includes('@arcward/same (layer 1) may not depend on @arcward/rng (layer 1)'),
      ),
    ).toBe(true);
    expect(errors.some((e) => e.includes('@arcward/noise: missing "arcward"'))).toBe(true);
    expect(errors.some((e) => e.includes('@arcward/wide: "exports" must map'))).toBe(true);
  });

  it('allows conditional workerd + default exports on "." and rejects other conditions (#878)', () => {
    const valid = checkLayers([
      {
        name: '@arcward/detmath',
        dir: 'packages/detmath',
        layer: 1,
        deps: [],
        exportsEntry: './src/index.ts',
        exportConditions: { workerd: './src/workerd.ts', default: './src/index.ts' },
        exportKeys: ['.'],
      },
    ]);
    expect(valid).toEqual([]);

    const badCond = checkLayers([
      {
        name: '@arcward/bad-cond',
        dir: 'packages/bad-cond',
        layer: 1,
        deps: [],
        exportsEntry: './src/index.ts',
        exportConditions: { node: './src/node.ts', default: './src/index.ts' },
        exportKeys: ['.'],
      },
      {
        name: '@arcward/bad-target',
        dir: 'packages/bad-target',
        layer: 1,
        deps: [],
        exportsEntry: './src/index.ts',
        exportConditions: { workerd: './src/other.ts', default: './src/index.ts' },
        exportKeys: ['.'],
      },
    ]);
    expect(badCond).toHaveLength(2);
    expect(badCond.every((e) => e.includes('"exports" must map'))).toBe(true);
  });
});

describe('imports', () => {
  it('passes a well-formed workspace', () => {
    expect(checkImports(fx('good'), readWorkspace(fx('good')))).toEqual([]);
  });
  it('rejects deep imports, escaping relative imports and undeclared packages', () => {
    const errors = checkImports(fx('bad-imports'), readWorkspace(fx('bad-imports')));
    expect(errors.some((e) => e.includes("deep import '@arcward/core/src/thing.ts'"))).toBe(true);
    expect(errors.some((e) => e.includes('leaves the package'))).toBe(true);
    // A sibling folder whose name starts with this package's name is still outside it.
    expect(
      errors.some((e) => e.includes("'../../noise-extra/src/index.ts' leaves the package")),
    ).toBe(true);
    expect(
      errors.some((e) => e.includes('imports @arcward/core but @arcward/noise does not list it')),
    ).toBe(true);
  });

  it('ignores example imports in comments/strings and catches imports with quotes inside comments (#520)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-imports-'));
    try {
      writeFileSync(
        join(tmp, 'sample.ts'),
        [
          "// import { x } from '@arcward/core/deep';",
          "/*\nimport { y } from '@arcward/core/deep';\n*/",
          'const doc = `\nimport { z } from "@arcward/core/deep";\n`;',
          'const str = "import(\'@arcward/core/deep\')";',
          'const re = /[\'"]/; // regex with quotes must not desync scanner',
          "const half = count! / 2; const badAfterNonNull = import('@arcward/core/nonnull');",
          'const ratio = +"8" / (await import("@arcward/noise/after-str")).value;',
          "import {\n  /* don't break on apostrophes or ; semicolons */\n  foo,\n} from '@arcward/core/internal';",
          "const dyn = () => import(/* note */ '@arcward/rng/secret');",
        ].join('\n'),
      );
      const pkgs = [
        {
          name: '@arcward/sample',
          dir: '.',
          layer: 2,
          deps: ['@arcward/core'],
          exportsEntry: './src/index.ts',
          exportKeys: ['.'],
        },
      ];
      const errors = checkImports(tmp, pkgs);
      expect(errors).toEqual([
        "sample.ts: deep import '@arcward/core/nonnull'; import '@arcward/core' instead",
        "sample.ts: deep import '@arcward/noise/after-str'; import '@arcward/noise' instead",
        'sample.ts: imports @arcward/noise but @arcward/sample does not list it in package.json',
        "sample.ts: deep import '@arcward/core/internal'; import '@arcward/core' instead",
        "sample.ts: deep import '@arcward/rng/secret'; import '@arcward/rng' instead",
        'sample.ts: imports @arcward/rng but @arcward/sample does not list it in package.json',
      ]);
      // Direct check on stripNonImportCode length/newline preservation.
      const stripped = stripNonImportCode("const a = 'https://x';\nimport '@arcward/core';");
      expect(stripped.split('\n')).toHaveLength(2);
      expect(stripped).toContain("import '@arcward/core'");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('determinism', () => {
  it('passes a package that uses only exact operations', () => {
    expect(checkDeterminism(fx('good'), ['packages/rng'])).toEqual([]);
  });
  it('rejects Math.sin, **, Math.random and Date.now, but not comments or tests', () => {
    const errors = checkDeterminism(fx('bad-determinism'), ['packages/noise']);
    expect(errors.map((e) => e.split("'")[1])).toEqual([
      'Math.sin',
      '**',
      'Math.random',
      'Date.now',
      'Math.cos',
      '**',
      'Math.log',
      // After a regular expression holding a quote; and /[**]/ itself is not reported.
      'Math.tan',
      // Divisions after a call, a string and a postfix ++ are not regex starts.
      'Math.asin',
      'Math.acos',
      'Math.atan',
    ]);
    // Operations split over two lines are reported on the line they start on.
    expect(errors[4]).toContain('index.ts:8:');
    expect(errors[5]).toContain('index.ts:10:');
  });
  it('blanks comments and strings but keeps code inside template expressions', () => {
    const src = "a /* x ** y */ + 'p ** q' + `r ** $".concat('{s ** t} **` // u ** v\nb');
    const code = stripNonCode(src);
    expect(code).toHaveLength(src.length);
    expect(code.match(/\*\*/g)).toHaveLength(1);
    expect(code).toContain('s ** t');
    expect(code.endsWith('\nb')).toBe(true);
  });

  it('preserves newlines and exact length on unterminated strings, regexes, and escapes (#520)', () => {
    const cases = [
      "'unterminated\nMath.sin(x)",
      'const r = /unterminated\nMath.cos(x)',
      "'eof-unterminated",
      'const r = /eof-unterminated',
      '`eof-backslash\\',
    ];
    for (const src of cases) {
      const code = stripNonCode(src);
      expect(code).toHaveLength(src.length);
      expect(code.split('\n')).toHaveLength(src.split('\n').length);
    }
    const afterUnterminated = stripNonCode("'unterminated\nMath.sin(x)");
    expect(afterUnterminated.split('\n')[1]).toBe('Math.sin(x)');

    // Postfix TS non-null assertion `!` before `/` is division, while prefix `!` before `/` is regex.
    const postfixDiv = stripNonCode('const x = count! / 2 + Math.sin(y);');
    expect(postfixDiv).toContain('Math.sin(y)');
    const prefixNeg = stripNonCode('return !/Math.sin/.test(s);');
    expect(prefixNeg).not.toContain('Math.sin');
  });
});

describe('task files', () => {
  it('passes well-formed task files and prints a board', () => {
    const { tasks, errors } = readTasks(fx('good-tasks'));
    expect(errors).toEqual([]);
    expect(tasks.map((t) => t.id)).toEqual(['a', 'b']);
    const board = formatBoard(tasks, new Set(['a']));
    expect(board).toContain('done  a [S] *');
    expect(board).toContain('ready b [M]');
  });
  it('rejects bad YAML, wrong ids, unknown deps, status fields and cycles', () => {
    const { errors } = readTasks(fx('bad-tasks'));
    const has = (s: string) => errors.some((e) => e.includes(s));
    expect(has('a.md: front matter is not valid YAML')).toBe(true);
    expect(has("id 'wrong' must match the file name 'b'")).toBe(true);
    expect(has("depends on unknown task 'nope'")).toBe(true);
    expect(has('size must be S, M or L')).toBe(true);
    expect(has('no status field')).toBe(true);
    expect(has("missing section '## Goal'")).toBe(true);
    expect(has('dependency cycle')).toBe(true);
    expect(has('e.md: front matter must be a list of key: value fields')).toBe(true);
    expect(has('f.md: depends_on must be a list of task ids')).toBe(true);
  });
  it('accepts the real task files in this repository', () => {
    expect(readTasks(repo).errors).toEqual([]);
  });
});

describe('perf-now in tests (#1114)', () => {
  it('rejects raw performance.now in *.test.ts outside packages/perfkit, while allowing comments, strings, prod files, and perfkit', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-perf-now-'));
    try {
      mkdirSync(join(tmp, 'packages/perfkit/src'), { recursive: true });
      mkdirSync(join(tmp, 'packages/sim/src'), { recursive: true });
      mkdirSync(join(tmp, 'apps/web/src'), { recursive: true });
      mkdirSync(join(tmp, 'tools/check/src'), { recursive: true });

      // Allowed: packages/perfkit tests may exercise performance.now directly.
      writeFileSync(
        join(tmp, 'packages/perfkit/src/budget.test.ts'),
        'const t0 = performance.now();\nexport const dt = performance.now() - t0;\n',
      );
      // Allowed: non-test production source files.
      writeFileSync(
        join(tmp, 'packages/sim/src/runtime.ts'),
        'export const now = () => performance.now();\n',
      );
      // Allowed: comments, string literals, regexes, and Date.now()/measureBudget in tests.
      writeFileSync(
        join(tmp, 'packages/sim/src/clean.test.ts'),
        [
          '// Do not use performance.now() here',
          "const msg = 'avoid performance.now() in tests';",
          'const re = /performance\\.now/;',
          'const deadline = Date.now() + 500;',
          'export { msg, re, deadline };',
        ].join('\n'),
      );
      // Rejected: direct, globalThis/window, and multi-line calls in *.test.ts and *.browser.test.ts.
      writeFileSync(
        join(tmp, 'packages/sim/src/bad.test.ts'),
        [
          'const a = performance.now();',
          'const b = globalThis.performance.now();',
          'const c = performance',
          '  .now();',
          'export { a, b, c };',
        ].join('\n'),
      );
      writeFileSync(
        join(tmp, 'apps/web/src/ui.browser.test.ts'),
        'const t = window.performance.now();\nexport { t };\n',
      );
      writeFileSync(
        join(tmp, 'tools/check/src/sample.test.ts'),
        'const fn = performance.now;\nexport { fn };\n',
      );

      const errors = checkTestPerfNow(tmp);
      expect(errors).toHaveLength(5);
      expect(errors[0]).toContain('apps/web/src/ui.browser.test.ts:1:');
      expect(errors[1]).toContain('packages/sim/src/bad.test.ts:1:');
      expect(errors[2]).toContain('packages/sim/src/bad.test.ts:2:');
      expect(errors[3]).toContain('packages/sim/src/bad.test.ts:3:');
      expect(errors[4]).toContain('tools/check/src/sample.test.ts:1:');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('lockfile Linux optionalDeps guard (#1118)', () => {
  it('accepts the real pnpm-lock.yaml in this repository', () => {
    expect(checkLockfile(repo)).toEqual([]);
  });

  it('rejects a pnpm-lock.yaml where macOS install dropped Linux workerd or esbuild binaries', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-lockfile-'));
    try {
      writeFileSync(
        join(tmp, 'pnpm-lock.yaml'),
        [
          "lockfileVersion: '9.0'",
          'packages:',
          "  '@cloudflare/workerd-darwin-arm64@1.20261113.1': {}",
          "  '@esbuild/darwin-arm64@0.28.2': {}",
          'snapshots:',
          '  workerd@1.20261113.1:',
          '    optionalDependencies:',
          "      '@cloudflare/workerd-darwin-arm64': 1.20261113.1",
          "  '@cloudflare/workerd-darwin-arm64@1.20261113.1': {}",
          "  '@esbuild/darwin-arm64@0.28.2': {}",
        ].join('\n'),
      );
      const errors = checkLockfile(tmp);
      expect(errors.some((e) => e.includes('@cloudflare/workerd-linux-64'))).toBe(true);
      expect(errors.some((e) => e.includes('@cloudflare/workerd-linux-arm64'))).toBe(true);
      expect(errors.some((e) => e.includes('@esbuild/linux-x64@0.28.2'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('passes when Darwin and Linux optional binaries are both retained', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-lockfile-ok-'));
    try {
      writeFileSync(
        join(tmp, 'pnpm-lock.yaml'),
        [
          "lockfileVersion: '9.0'",
          'packages:',
          "  '@cloudflare/workerd-darwin-arm64@1.20261113.1': {}",
          "  '@cloudflare/workerd-linux-64@1.20261113.1': {}",
          "  '@cloudflare/workerd-linux-arm64@1.20261113.1': {}",
          'snapshots:',
          '  workerd@1.20261113.1:',
          '    optionalDependencies:',
          "      '@cloudflare/workerd-darwin-arm64': 1.20261113.1",
          "      '@cloudflare/workerd-linux-64': 1.20261113.1",
          "      '@cloudflare/workerd-linux-arm64': 1.20261113.1",
          "  '@cloudflare/workerd-darwin-arm64@1.20261113.1': {}",
          "  '@cloudflare/workerd-linux-64@1.20261113.1': {}",
          "  '@cloudflare/workerd-linux-arm64@1.20261113.1': {}",
        ].join('\n'),
      );
      expect(checkLockfile(tmp)).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('decision records Rule 4 guard (#1118)', () => {
  it('accepts all real docs/decisions/*.md files in this repository', () => {
    expect(checkDecisions(repo)).toEqual([]);
  });

  it('rejects accepted decisions lacking Paul attribution while allowing proposed/superseded records', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-decisions-'));
    try {
      const dir = join(tmp, 'docs', 'decisions');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, '2026-12-09-good-accepted.md'),
        '# Good\n\n- Status: accepted\n- Decided by: Paul (decision card); proposed by Agent\n',
      );
      writeFileSync(
        join(dir, '2026-12-09-good-proposed.md'),
        '# Proposed\n\n- Status: proposed\n- Decided by: Agent; awaiting Paul\n',
      );
      writeFileSync(
        join(dir, '2026-12-09-bad-agent-accepted.md'),
        '# Bad\n\n- Status: accepted\n- Decided by: Claude Code (Opus 5.5)\n',
      );
      writeFileSync(
        join(dir, '2026-12-09-bad-awaiting-accepted.md'),
        '# Bad2\n\n- Status: accepted\n- Decided by: Agent, awaiting Paul\n',
      );
      writeFileSync(
        join(dir, '2026-12-09-bad-empty-accepted.md'),
        '# Bad3\n\n- Status: accepted\n- Decided by:\n',
      );
      const errors = checkDecisions(tmp);
      expect(errors).toHaveLength(3);
      expect(errors.some((e) => e.includes('2026-12-09-bad-agent-accepted.md'))).toBe(true);
      expect(errors.some((e) => e.includes('2026-12-09-bad-awaiting-accepted.md'))).toBe(true);
      expect(errors.some((e) => e.includes('2026-12-09-bad-empty-accepted.md'))).toBe(true);
      expect(attributesPaulAsDecider('Paul')).toBe(true);
      expect(attributesPaulAsDecider('Paul (04:47 UTC)')).toBe(true);
      expect(attributesPaulAsDecider('awaiting Paul')).toBe(false);
      expect(attributesPaulAsDecider('Agent; awaiting Paul')).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('PR quality guards (#3110)', () => {
  it('passes cleanly on the repository baseline with default legacy allowlists', () => {
    expect(checkPrQualityGuards(repo)).toEqual([]);
  });

  it('Rule 1: flags cross-feature PASS_ORDER.clouds + N collisions while ignoring comments and same-feature repeats', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-pr-order-'));
    try {
      const aDir = join(tmp, 'packages/render/src/alpha-pass');
      const bDir = join(tmp, 'packages/render/src/beta-pass');
      const cDir = join(tmp, 'packages/render/src/gamma-pass');
      mkdirSync(aDir, { recursive: true });
      mkdirSync(bDir, { recursive: true });
      mkdirSync(cDir, { recursive: true });

      writeFileSync(
        join(aDir, 'types.ts'),
        'export const ALPHA_ORDER = PASS_ORDER.clouds + 99;\n// PASS_ORDER.clouds + 77\n',
      );
      writeFileSync(
        join(aDir, 'pass.ts'),
        'export class AlphaPass { readonly order = PASS_ORDER.clouds + 99; }\n',
      );
      writeFileSync(join(bDir, 'pass.ts'), 'export const BETA_ORDER = PASS_ORDER.clouds + 99;\n');
      writeFileSync(join(cDir, 'pass.ts'), 'export const GAMMA_ORDER = PASS_ORDER.clouds + 77;\n');

      const errors = checkPassOrderUniqueness(tmp, { cloudOffsets: {} });
      expect(errors).toHaveLength(2);
      expect(
        errors.some((e) => e.includes('alpha-pass') && e.includes('PASS_ORDER.clouds + 99')),
      ).toBe(true);
      expect(
        errors.some((e) => e.includes('beta-pass') && e.includes('PASS_ORDER.clouds + 99')),
      ).toBe(true);
      expect(errors.some((e) => e.includes('gamma-pass'))).toBe(false);

      // Even on a legacy allowlisted offset, any unlisted colliding feature is rejected.
      const allowErrors = checkPassOrderUniqueness(tmp, {
        cloudOffsets: { 99: ['alpha-pass', 'other'] },
      });
      expect(allowErrors).toHaveLength(1);
      expect(allowErrors[0]).toContain('beta-pass');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Rule 2: flags beginRenderPass without applySharedColorViewport and raw performance.now() inside encode()', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-pr-pass-'));
    try {
      const goodDir = join(tmp, 'packages/render/src/good-pass');
      const badDir = join(tmp, 'packages/render/src/bad-pass');
      mkdirSync(goodDir, { recursive: true });
      mkdirSync(badDir, { recursive: true });

      writeFileSync(
        join(goodDir, 'pass.ts'),
        [
          'export class GoodPass {',
          '  init() { const t = performance.now(); return t; }',
          '  encode(ctx: any) {',
          '    const rp = ctx.encoder.beginRenderPass({});',
          '    applySharedColorViewport(rp, 1920, 1080, 1920, 1080);',
          '    rp.end();',
          '  }',
          '}',
        ].join('\n'),
      );
      writeFileSync(
        join(badDir, 'pass.ts'),
        [
          'export class BadPass {',
          '  encode(ctx: any) {',
          '    const t0 = performance.now();',
          '    const rp = ctx.encoder.beginRenderPass({});',
          '    rp.end();',
          '    return t0;',
          '  }',
          '}',
        ].join('\n'),
      );

      const errors = checkRenderPassHygiene(tmp, {
        missingViewport: new Set(),
        perfNowInEncode: {},
      });
      expect(errors).toHaveLength(2);
      expect(
        errors.some(
          (e) => e.includes('bad-pass/pass.ts') && e.includes('applySharedColorViewport'),
        ),
      ).toBe(true);
      expect(
        errors.some((e) => e.includes('bad-pass/pass.ts') && e.includes('performance.now')),
      ).toBe(true);
      expect(errors.some((e) => e.includes('good-pass/pass.ts'))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Rule 3: flags legacy ring.gen / ring?.gen while permitting ring.generator and comments', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-pr-ringgen-'));
    try {
      const dir = join(tmp, 'packages/render/src/sample');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'placement.ts'),
        [
          '// Do not use ring.gen here.',
          'export function ok(ring: any) { return ring?.generator ?? ring.generator; }',
          'export function bad1(ring: any) { return ring.gen; }',
          'export function bad2(ring: any) { return ring?.gen ?? "x"; }',
        ].join('\n'),
      );
      const errors = checkRingGenProperty(tmp, { ringGen: {} });
      expect(errors).toHaveLength(2);
      expect(
        errors.every((e) => e.includes('sample/placement.ts') && e.includes('ring.generator')),
      ).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Rule 4: flags unguarded Math.floor(ctx.tilesAround0 / step) coarse-LOD wrapping in generators', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-pr-wrap-'));
    try {
      const dir = join(tmp, 'packages/worldgen/src/generators');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'good-v1.ts'),
        'export const wrap = (ctx: any, ts: number, step: number) => ctx.tilesAround0 % step === 0 ? ts : ts;\n',
      );
      writeFileSync(
        join(dir, 'bad-v1.ts'),
        'export const bad = (ctx: any, step: number) => Math.max(1, Math.floor(ctx.tilesAround0 / step));\n',
      );
      writeFileSync(
        join(dir, 'bad-local-v1.ts'),
        'export const bad2 = (tilesAround0: number, step: number) => Math.floor(tilesAround0 / step);\n',
      );
      const errors = checkWorldgenNonPotWrap(tmp, { worldgenNonPotWrap: {} });
      expect(errors).toHaveLength(2);
      expect(errors.some((e) => e.includes('bad-v1.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('bad-local-v1.ts'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Rule 5: flags @media (forced-colors: active) button rules using Canvas/CanvasText while allowing panel containers and ButtonFace buttons', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-pr-fc-'));
    try {
      const webDir = join(tmp, 'apps/web/src/panel');
      const uiDir = join(tmp, 'packages/ui/src/panels/sample');
      mkdirSync(webDir, { recursive: true });
      mkdirSync(uiDir, { recursive: true });

      writeFileSync(
        join(webDir, 'boot.ts'),
        [
          'const CLS = "foo";',
          'const CSS = `',
          '  @media (forced-colors: active) {',
          `    .\${' + 'CLS}-panel, .aw-sample-card { background: Canvas; color: CanvasText; }`,
          '    .aw-sample-btn, .aw-sample-pill:hover { background: ButtonFace; color: ButtonText; }',
          '  }',
          '`;',
          'export { CSS };',
        ].join('\n'),
      );
      writeFileSync(
        join(uiDir, 'panel.ts'),
        [
          'const BAD_CSS = `',
          '  @media (forced-colors: active) {',
          '    .aw-bad-drawer { background: Canvas; color: CanvasText; }',
          '    .aw-bad-btn, .aw-bad-pill:hover { background: Canvas; color: CanvasText; }',
          '    button.aw-bad-marker { color: CanvasText; }',
          '  }',
          '`;',
          'export { BAD_CSS };',
        ].join('\n'),
      );

      const errors = checkForcedColorsButtons(tmp, { forcedColorsButtons: {} });
      expect(errors).toHaveLength(2);
      expect(errors.every((e) => e.includes('packages/ui/src/panels/sample/panel.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('apps/web/src/panel/boot.ts'))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('catches standalone beginRenderPass blocks omitting applySharedColorViewport even when sharedColorPass calls it (#8712)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-standalone-viewport-'));
    try {
      const badDir = join(tmp, 'packages/render/src/bad-pass');
      const goodDir = join(tmp, 'packages/render/src/good-pass');
      mkdirSync(badDir, { recursive: true });
      mkdirSync(goodDir, { recursive: true });

      writeFileSync(
        join(badDir, 'pass.ts'),
        [
          'export class BadPass {',
          '  encode(ctx: any) {',
          '    if (ctx.shared) {',
          '      applySharedColorViewport(ctx.shared.encoder, ctx.w, ctx.h, ctx.width, ctx.height);',
          '      return;',
          '    }',
          '    let rp: any = null;',
          '    try {',
          '      rp = ctx.encoder.beginRenderPass({});',
          '      rp.draw(6, 1);',
          '    } finally {',
          '      rp?.end();',
          '    }',
          '  }',
          '}',
        ].join('\n'),
      );

      writeFileSync(
        join(goodDir, 'pass.ts'),
        [
          'export class GoodPass {',
          '  encode(ctx: any) {',
          '    if (ctx.shared) {',
          '      applySharedColorViewport(ctx.shared.encoder, ctx.w, ctx.h, ctx.width, ctx.height);',
          '      return;',
          '    }',
          '    let rp: any = null;',
          '    try {',
          '      rp = ctx.encoder.beginRenderPass({});',
          '      applySharedColorViewport(rp, ctx.w, ctx.h, ctx.width, ctx.height);',
          '      rp.draw(6, 1);',
          '    } finally {',
          '      rp?.end();',
          '    }',
          '  }',
          '}',
        ].join('\n'),
      );

      const errors = checkRenderPassHygiene(tmp, { missingViewport: {} });
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('packages/render/src/bad-pass/pass.ts:9:');
      expect(errors.some((e) => e.includes('good-pass'))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('catches @media (forced-colors: active) specificity overrides and missing :focus-visible Highlight (#8712)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-fc-states-'));
    try {
      const badDir = join(tmp, 'apps/web/src/bad-panel');
      const goodDir = join(tmp, 'apps/web/src/good-panel');
      const hudDir = join(tmp, 'packages/ui/src/panels/reticle-hud');
      mkdirSync(badDir, { recursive: true });
      mkdirSync(goodDir, { recursive: true });
      mkdirSync(hudDir, { recursive: true });

      writeFileSync(
        join(badDir, 'boot.ts'),
        [
          'const CSS = `',
          '  .aw-bad-btn:hover { background: #1e293b; border-color: #93c5fd; }',
          '  .aw-bad-pill[aria-pressed="true"] { background: #1d4ed8; }',
          '  @media (forced-colors: active) {',
          '    .aw-bad-btn, .aw-bad-pill { background: ButtonFace; color: ButtonText; border: 1px solid ButtonText; }',
          '  }',
          '`;',
          'export { CSS };',
        ].join('\n'),
      );

      writeFileSync(
        join(goodDir, 'boot.ts'),
        [
          'const CSS = `',
          '  .aw-good-btn:hover { background: #1e293b; border-color: #93c5fd; }',
          '  .aw-good-pill[aria-pressed="true"] { background: #1d4ed8; }',
          '  @media (forced-colors: active) {',
          '    .aw-good-btn, .aw-good-btn:is(:hover, :focus-visible), .aw-good-pill { background: ButtonFace; color: ButtonText; border: 1px solid ButtonText; }',
          '    .aw-good-pill[aria-pressed="true"], .aw-good-pill[aria-pressed="true"]:hover { background: Highlight; color: HighlightText; }',
          '    .aw-good-btn:focus-visible, .aw-good-pill:focus-visible { outline: 2px solid Highlight; }',
          '  }',
          '`;',
          'export { CSS };',
        ].join('\n'),
      );

      // Display-only HUD panel with zero buttons/focus/hover controls should not require :focus-visible.
      writeFileSync(
        join(hudDir, 'panel.ts'),
        [
          'const HUD_CSS = `',
          '  .aw-hud-meter { color: #fff; }',
          '  @media (forced-colors: active) {',
          '    .aw-hud-meter { color: CanvasText; background: Canvas; border-color: Highlight; }',
          '  }',
          '`;',
          'export { HUD_CSS };',
        ].join('\n'),
      );

      const errors = checkPrQualityGuards(tmp, {
        forcedColorsButtons: {},
        forcedColorsSpecificity: {},
        forcedColorsFocus: {},
      });
      expect(errors).toHaveLength(3);
      expect(errors.every((e) => e.includes('apps/web/src/bad-panel/boot.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('.aw-bad-btn') && e.includes(':hover'))).toBe(true);
      expect(errors.some((e) => e.includes('.aw-bad-pill') && e.includes('[aria-pressed'))).toBe(
        true,
      );
      expect(errors.some((e) => e.includes(':focus-visible') && e.includes('Highlight'))).toBe(
        true,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('hardens workspace JSON errors, non-integer layers, CRLF tasks/decisions, and prototype-safe lockfile/allowlist lookups', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-hardening-'));
    try {
      // 1. Contextual error on malformed package.json in readWorkspace.
      const badPkgDir = join(tmp, 'packages', 'broken');
      mkdirSync(badPkgDir, { recursive: true });
      writeFileSync(join(badPkgDir, 'package.json'), '{ bad json');
      expect(() => readWorkspace(tmp)).toThrow(/packages\/broken\/package\.json: invalid JSON/);
      rmSync(badPkgDir, { recursive: true, force: true });

      // 2. Non-integer / negative layer values are rejected by checkLayers.
      expect(
        checkLayers([
          {
            name: '@arcward/nan-layer',
            dir: 'packages/nan-layer',
            layer: Number.NaN,
            deps: [],
            exportsEntry: './src/index.ts',
            exportKeys: ['.'],
          },
          {
            name: '@arcward/neg-layer',
            dir: 'packages/neg-layer',
            layer: -1,
            deps: [],
            exportsEntry: './src/index.ts',
            exportKeys: ['.'],
          },
          {
            name: '@arcward/float-layer',
            dir: 'packages/float-layer',
            layer: 1.5,
            deps: [],
            exportsEntry: './src/index.ts',
            exportKeys: ['.'],
          },
        ]),
      ).toHaveLength(3);

      // 3. CRLF task front matter parses cleanly while whitespace-only owns/title fail.
      const tasksDir = join(tmp, 'docs', 'tasks');
      mkdirSync(tasksDir, { recursive: true });
      writeFileSync(
        join(tasksDir, 'crlf-ok.md'),
        [
          '---',
          'id: crlf-ok',
          'title: CRLF Task',
          'milestone: M2',
          'wave: 1',
          'package: "@arcward/sim"',
          'owns:',
          '  - packages/sim/src/foo.ts',
          'depends_on: []',
          'critical_path: false',
          'size: S',
          'design: []',
          '---',
          '## Goal',
          'Handle CRLF cleanly.',
        ].join('\r\n'),
      );
      writeFileSync(
        join(tasksDir, 'blank-owns.md'),
        [
          '---',
          'id: blank-owns',
          'title: "   "',
          'milestone: M2',
          'wave: 1',
          'package: "@arcward/sim"',
          'owns:',
          '  - "   "',
          'depends_on: []',
          'critical_path: false',
          'size: S',
          'design: []',
          '---',
          '## Goal',
          'Reject blank title and owns.',
        ].join('\n'),
      );
      const taskRes = readTasks(tmp);
      expect(taskRes.errors.some((e) => e.includes('crlf-ok.md'))).toBe(false);
      expect(
        taskRes.errors.some((e) => e.includes('blank-owns.md') && e.includes('title is required')),
      ).toBe(true);
      expect(
        taskRes.errors.some((e) => e.includes('blank-owns.md') && e.includes('owns must list')),
      ).toBe(true);

      // 4. CRLF decision front matter with '---' inside body text does not truncate.
      const decDir = join(tmp, 'docs', 'decisions');
      mkdirSync(decDir, { recursive: true });
      writeFileSync(
        join(decDir, '2026-12-10-crlf-dec.md'),
        [
          '---',
          'status: accepted',
          'decided_by: Paul',
          '---',
          'Body text with ---inline dashes.',
        ].join('\r\n'),
      );
      expect(checkDecisions(tmp)).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('run-check', () => {
  it('maps changed files to workspace package folders', () => {
    expect(
      changedPackageDirs([
        'packages/render/src/a.ts',
        'apps/web/x.ts',
        'docs/a.md',
        'README.md',
        'packages/render/b.ts',
      ]),
    ).toEqual(['apps/web', 'packages/render']);
  });
  it('reads per-file times from turbo-prefixed vitest output', () => {
    const out = [
      '@arcward/worldgen:test:  \u001b[32m✓\u001b[39m  node  src/features/features.test.ts (12 tests) 30893ms',
      '@arcward/tool-models:test:  ✓ generate/ruins/ruins.test.ts (31 tests) 33768ms',
      '@arcward/tool-bench:test:  ❯ visual/visual.test.ts (14 tests | 1 failed) 1.5s',
      '@arcward/web:test:  Test Files  229 passed (229)',
    ].join('\n');
    expect(parseFileTimes(out)).toEqual([
      { pkg: '@arcward/worldgen', file: 'src/features/features.test.ts', seconds: 30.893 },
      { pkg: '@arcward/tool-models', file: 'generate/ruins/ruins.test.ts', seconds: 33.768 },
      { pkg: '@arcward/tool-bench', file: 'visual/visual.test.ts', seconds: 1.5 },
    ]);
  });
});
