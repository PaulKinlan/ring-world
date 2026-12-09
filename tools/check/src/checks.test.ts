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
