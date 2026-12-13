// Unit & full-repo golden tests for zero-dependency `yaml-lite.ts` (`#5693`, Design 73 §4.1).
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkDecisions } from './decisions.ts';
import { checkLockfile, REQUIRED_LINUX_OPTIONAL_PAIRS } from './lockfile.ts';
import { readTasks } from './tasks.ts';
import { parseFrontmatter, parseLockfileSections } from './yaml-lite.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

describe('parseFrontmatter', () => {
  it('parses scalars, quotes, escapes, inline comments, CRLF, block sequences, and flow collections', () => {
    const src = [
      'id: demo-task # trailing comment',
      'title: "Quoted: title with \\"quotes\\", \\\\slash\\\\, \\nline, \\ttab, and # hash"',
      "single: 'it''s fine # not a comment'",
      'wave: 41',
      'negative: -3.5',
      'critical_path: true',
      'dormant: false',
      'empty_val: null',
      'tilde_val: ~',
      'owns:',
      '  # comment inside block list',
      '  - tools/check/src/yaml-lite.ts  # inline comment on list item',
      '  - "tools/check/src/yaml-lite.test.ts"',
      "  - 'quoted''item'",
      'depends_on: [alpha, "beta, gamma", \'delta\']',
      'empty_list: []',
      'meta: {a: true, b: 2, c: "ok"}',
    ].join('\r\n');

    const parsed = parseFrontmatter(src) as Record<string, unknown>;
    expect(Object.getPrototypeOf(parsed)).toBeNull();
    expect(parsed.id).toBe('demo-task');
    expect(parsed.title).toBe('Quoted: title with "quotes", \\slash\\, \nline, \ttab, and # hash');
    expect(parsed.single).toBe("it's fine # not a comment");
    expect(parsed.wave).toBe(41);
    expect(parsed.negative).toBe(-3.5);
    expect(parsed.critical_path).toBe(true);
    expect(parsed.dormant).toBe(false);
    expect(parsed.empty_val).toBeNull();
    expect(parsed.tilde_val).toBeNull();
    expect(parsed.owns).toEqual([
      'tools/check/src/yaml-lite.ts',
      'tools/check/src/yaml-lite.test.ts',
      "quoted'item",
    ]);
    expect(parsed.depends_on).toEqual(['alpha', 'beta, gamma', 'delta']);
    expect(parsed.empty_list).toEqual([]);
    expect(parsed.meta).toEqual({ a: true, b: 2, c: 'ok' });
    expect(Object.getPrototypeOf(parsed.meta)).toBeNull();
  });

  it('returns null or scalar for standalone non-mapping frontmatter and handles 0-indent sequences', () => {
    expect(parseFrontmatter('')).toBeNull();
    expect(parseFrontmatter('   # only comments\n')).toBeNull();
    expect(parseFrontmatter('null')).toBeNull();
    expect(parseFrontmatter('[a, b]')).toEqual(['a', 'b']);

    const zeroIndent = parseFrontmatter('items:\n- one\n- two\n') as Record<string, unknown>;
    expect(zeroIndent.items).toEqual(['one', 'two']);
  });

  it('rejects malformed YAML syntax cleanly', () => {
    expect(() => parseFrontmatter('title: A: unquoted colon')).toThrow(/unquoted ':'/i);
    expect(() => parseFrontmatter('title: "unclosed quote')).toThrow(/unclosed/i);
    expect(() => parseFrontmatter("title: 'unclosed single")).toThrow(/unclosed/i);
    expect(() => parseFrontmatter('owns: [a, b')).toThrow(/unclosed/i);
    expect(() => parseFrontmatter('owns: [a,, b]')).toThrow(/empty element/i);
    expect(() => parseFrontmatter('meta: {a: 1')).toThrow(/unclosed/i);
    expect(() => parseFrontmatter('a: 1\na: 2')).toThrow(/duplicate key/i);
    expect(() => parseFrontmatter('owns:\n\t- tab-indented')).toThrow(/tabs/i);
    expect(() => parseFrontmatter('  stray_indent: 1')).toThrow(/unexpected indentation/i);
    expect(() => parseFrontmatter('owns:\n  - a\n    - b')).toThrow(/inconsistent/i);
    expect(() => parseFrontmatter('a: 1\nnot-a-mapping')).toThrow(/key: value/i);
  });

  it('prevents prototype pollution via __proto__, constructor, and prototype keys', () => {
    const parsed = parseFrontmatter(
      '__proto__: {polluted: true}\nconstructor: evil\nprototype: bad\nok: 1\n',
    ) as Record<string, unknown>;
    expect(Object.getPrototypeOf(parsed)).toBeNull();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(parsed, '__proto__')).toBe(true);
    expect(Object.hasOwn(parsed, 'constructor')).toBe(true);
    expect(parsed.ok).toBe(1);
  });

  it('parses every real task file in docs/tasks/*.md and every decision in docs/decisions/*.md', () => {
    const taskDir = join(REPO_ROOT, 'docs', 'tasks');
    const taskFiles = readdirSync(taskDir)
      .filter((f) => f.endsWith('.md') && f !== 'README.md')
      .sort();
    expect(taskFiles.length).toBeGreaterThan(200);

    for (const file of taskFiles) {
      const raw = readFileSync(join(taskDir, file), 'utf8');
      const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(raw);
      expect(m, `${file} has frontmatter`).not.toBeNull();
      const fm = parseFrontmatter(m?.[1] ?? '') as Record<string, unknown>;
      expect(typeof fm).toBe('object');
      expect(fm).not.toBeNull();
      expect(fm.id).toBe(file.slice(0, -3));
    }

    expect(readTasks(REPO_ROOT).errors).toEqual([]);
    expect(checkDecisions(REPO_ROOT)).toEqual([]);
  });
});

describe('parseLockfileSections', () => {
  it('extracts packages, snapshots, and optionalDependencies with quoted scoped keys and inline {}', () => {
    const sample = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    devDependencies:',
      '      vitest:',
      '        specifier: 5.1.1',
      'packages:',
      "  '@cloudflare/workerd-darwin-arm64@1.20261117.1': {}",
      "  '@cloudflare/workerd-linux-64@1.20261117.1':",
      '    resolution: {integrity: sha512-abc}',
      '    os: [linux]',
      '  workerd@1.20261117.1:',
      '    hasBin: true',
      'snapshots:',
      '  workerd@1.20261117.1:',
      '    optionalDependencies:',
      "      '@cloudflare/workerd-darwin-arm64': 1.20261117.1",
      "      '@cloudflare/workerd-linux-64': 1.20261117.1",
      "      '@cloudflare/workerd-linux-arm64': 1.20261117.1",
      '    dependencies:',
      '      should-not-leak: 1.0.0',
      "  '@cloudflare/workerd-darwin-arm64@1.20261117.1': {}",
      "  '__proto__@1.0.0': {}",
    ].join('\n');

    const lock = parseLockfileSections(sample);
    expect(Object.getPrototypeOf(lock.packages)).toBeNull();
    expect(Object.getPrototypeOf(lock.snapshots)).toBeNull();
    expect(Object.hasOwn(lock.packages, '@cloudflare/workerd-darwin-arm64@1.20261117.1')).toBe(
      true,
    );
    expect(Object.hasOwn(lock.packages, '@cloudflare/workerd-linux-64@1.20261117.1')).toBe(true);
    expect(Object.hasOwn(lock.packages, 'workerd@1.20261117.1')).toBe(true);
    const workerdSnap = lock.snapshots['workerd@1.20261117.1'];
    expect(workerdSnap?.optionalDependencies).toEqual({
      '@cloudflare/workerd-darwin-arm64': '1.20261117.1',
      '@cloudflare/workerd-linux-64': '1.20261117.1',
      '@cloudflare/workerd-linux-arm64': '1.20261117.1',
    });
    expect(Object.hasOwn(workerdSnap?.optionalDependencies ?? {}, 'should-not-leak')).toBe(false);
    expect(Object.hasOwn(lock.snapshots, '__proto__@1.0.0')).toBe(true);
  });

  it('rejects non-mapping or malformed lockfile inputs', () => {
    expect(() => parseLockfileSections('')).toThrow(/mapping/i);
    expect(() => parseLockfileSections('null')).toThrow(/mapping/i);
    expect(() => parseLockfileSections('- item')).toThrow(/mapping/i);
    expect(() => parseLockfileSections("packages:\n  '@unclosed: {}")).toThrow(/unclosed/i);
    expect(() => parseLockfileSections('packages:\n\tfoo: {}')).toThrow(/tabs/i);
  });

  it('parses the real repository pnpm-lock.yaml with full workerd and Linux-twin parity', () => {
    const raw = readFileSync(join(REPO_ROOT, 'pnpm-lock.yaml'), 'utf8');
    const lock = parseLockfileSections(raw);

    const pkgCount = Object.keys(lock.packages).length;
    const snapCount = Object.keys(lock.snapshots).length;
    expect(pkgCount).toBeGreaterThan(100);
    expect(snapCount).toBeGreaterThan(100);

    const workerdSnaps = Object.entries(lock.snapshots).filter(([k]) => k.startsWith('workerd@'));
    expect(workerdSnaps.length).toBeGreaterThanOrEqual(1);
    for (const [, entry] of workerdSnaps) {
      expect(Object.hasOwn(entry.optionalDependencies ?? {}, '@cloudflare/workerd-linux-64')).toBe(
        true,
      );
      expect(
        Object.hasOwn(entry.optionalDependencies ?? {}, '@cloudflare/workerd-linux-arm64'),
      ).toBe(true);
    }

    for (const [darwinPkg, linuxPkg] of REQUIRED_LINUX_OPTIONAL_PAIRS) {
      const hasDarwin = Object.keys(lock.packages).some((k) => k.startsWith(`${darwinPkg}@`));
      if (hasDarwin) {
        expect(Object.keys(lock.packages).some((k) => k.startsWith(`${linuxPkg}@`))).toBe(true);
      }
    }

    expect(checkLockfile(REPO_ROOT)).toEqual([]);
  });
});
