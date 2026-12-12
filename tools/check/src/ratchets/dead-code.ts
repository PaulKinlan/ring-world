// Render pass wiring & newly added unused-export detector (#5445).
// Ensures every `packages/render/src/<feature>/pass.ts` is wired into pass discovery/imports,
// and flags unused non-public internal exports inside newly added `.ts` modules without false
// positives on barrels (`src/index.ts`, `public.ts`, CLIs) or `import.meta.glob` targets.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { getActiveRepoSnapshot, readSnapshotText } from '../snapshot.ts';
import { GROUPS, listTs } from '../workspace.ts';

/** Frozen set of legacy unreferenced render passes (`0` on `f9b2d910d`). */
export const LEGACY_UNREFERENCED_PASSES: ReadonlySet<string> = new Set();

export interface DeadCodeOptions {
  /** Explicit repo-relative `.ts` files to inspect for unused exports (used by unit tests). */
  readonly newInternalFiles?: readonly string[];
  /** Disable `git` lookup for added files when running outside git or testing pass-only checks. */
  readonly checkGitNewFiles?: boolean;
  /** Override allowlisted unreferenced pass IDs. */
  readonly legacyUnreferencedPasses?: ReadonlySet<string>;
}

function readText(file: string): string {
  return getActiveRepoSnapshot() ? readSnapshotText(file) : readFileSync(file, 'utf8');
}

function isExemptInternalModule(rel: string): boolean {
  if (!/^(?:apps|packages|tools)\//.test(rel) || !rel.endsWith('.ts')) return true;
  if (
    rel.endsWith('.test.ts') ||
    rel.endsWith('.bench.ts') ||
    rel.endsWith('.d.ts') ||
    rel.includes('/dist/') ||
    rel.includes('/node_modules/') ||
    rel.includes('/fixtures/') ||
    rel.includes('/__tests__/') ||
    rel.includes('/scripts/')
  ) {
    return true;
  }
  if (
    /\/src\/index\.ts$/.test(rel) ||
    /\/public\.ts$/.test(rel) ||
    /(?:^|\/|-)cli\.ts$/.test(rel)
  ) {
    return true;
  }
  // Vite `import.meta.glob` / worker entry targets discovered by path convention.
  if (
    /^apps\/web\/src\/flags\/[^/]+\.ts$/.test(rel) ||
    /^packages\/render\/src\/[^/]+\/pass\.ts$/.test(rel) ||
    /\/panels\/[^/]+\/panel\.ts$/.test(rel) ||
    /worklet(?:[-_][^/]+)?\.ts$/.test(rel)
  ) {
    return true;
  }
  return false;
}

function collectGitAddedTsFiles(root: string): string[] {
  if (!existsSync(join(root, '.git'))) return [];
  const added = new Set<string>();

  const diff = spawnSync('git', ['diff', '--name-only', '--diff-filter=A', 'origin/main...HEAD'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (diff.status === 0) {
    for (const line of diff.stdout.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.endsWith('.ts')) added.add(trimmed);
    }
  }

  const st = spawnSync(
    'git',
    ['status', '--porcelain', '-uall', '--', 'apps', 'packages', 'tools'],
    {
      cwd: root,
      encoding: 'utf8',
    },
  );
  if (st.status === 0) {
    for (const line of st.stdout.split('\n')) {
      if (line.length < 4) continue;
      const code = line.slice(0, 2);
      if (code[0] !== 'A' && code[1] !== 'A' && code !== '??') continue;
      const rawPath = line.slice(3).trim();
      const target = rawPath.includes(' -> ') ? (rawPath.split(' -> ').pop() ?? '') : rawPath;
      if (target.endsWith('.ts')) added.add(target);
    }
  }

  return [...added].sort();
}

function extractNamedExports(text: string): string[] {
  const names = new Set<string>();
  const declRe =
    /^\s*export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class|type|interface|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;
  for (const m of text.matchAll(declRe)) {
    if (m[1]) names.add(m[1]);
  }
  const listRe = /^\s*export\s+(?:type\s+)?\{([^}]+)\}\s*(?:;|$)/gm;
  for (const m of text.matchAll(listRe)) {
    const body = m[1] ?? '';
    for (const part of body.split(',')) {
      const cleaned = part.replace(/^\s*type\s+/, '').trim();
      if (!cleaned) continue;
      const asParts = cleaned.split(/\s+as\s+/);
      const exported = (asParts[1] ?? asParts[0] ?? '').trim();
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(exported)) names.add(exported);
    }
  }
  return [...names];
}

function checkRenderPasses(root: string, legacy: ReadonlySet<string>): string[] {
  const renderSrc = join(root, 'packages/render/src');
  if (!existsSync(renderSrc)) return [];

  const passIds: string[] = [];
  for (const entry of readdirSync(renderSrc, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(join(renderSrc, entry.name, 'pass.ts'))) {
      passIds.push(entry.name);
    }
  }
  if (passIds.length === 0) return [];

  const lazyFile = join(renderSrc, 'frame/passes-lazy.ts');
  const lazyText = existsSync(lazyFile) ? readText(lazyFile) : '';

  const unresolved = passIds.filter((id) => {
    if (legacy.has(id)) return false;
    return (
      !lazyText.includes(`${id}: {`) &&
      !lazyText.includes(`'${id}': {`) &&
      !lazyText.includes(`"${id}": {`)
    );
  });

  if (unresolved.length === 0) return [];

  const allNonTestText: string[] = [];
  for (const dir of [join(root, 'packages'), join(root, 'apps')]) {
    for (const f of listTs(dir)) {
      if (f.endsWith('.test.ts') || f.endsWith('.bench.ts')) continue;
      if (f.endsWith('/pass.ts') && f.startsWith(renderSrc)) continue;
      allNonTestText.push(readText(f));
    }
  }

  const errors: string[] = [];
  for (const id of unresolved.sort()) {
    const needle = `/${id}/pass`;
    const referenced = allNonTestText.some((t) => t.includes(needle));
    if (!referenced) {
      errors.push(
        `dead-code: render pass packages/render/src/${id}/pass.ts is unreferenced in passes-lazy.ts or workspace imports`,
      );
    }
  }
  return errors;
}

/** Verifies every render pass is wired and newly added internal modules export no dead symbols. */
export function checkDeadPassesAndExports(root: string, options: DeadCodeOptions = {}): string[] {
  const legacy = options.legacyUnreferencedPasses ?? LEGACY_UNREFERENCED_PASSES;
  const errors = checkRenderPasses(root, legacy);

  const candidatesRaw =
    options.newInternalFiles !== undefined
      ? options.newInternalFiles.map((p) => p.split(sep).join('/'))
      : options.checkGitNewFiles === false
        ? []
        : collectGitAddedTsFiles(root);

  const perFileSymbols = new Map<string, string[]>();
  const allUnmatched = new Set<string>();

  for (const rel of candidatesRaw) {
    if (isExemptInternalModule(rel)) continue;
    const abs = join(root, rel);
    if (!existsSync(abs)) continue;
    const syms = extractNamedExports(readText(abs));
    if (syms.length === 0) continue;
    perFileSymbols.set(rel, syms);
    for (const sym of syms) allUnmatched.add(sym);
  }

  if (allUnmatched.size === 0) return errors;

  // Scan the packages that own newly added files first so internal callers short-circuit immediately.
  const priorityPkgs = new Set<string>();
  for (const rel of perFileSymbols.keys()) {
    const parts = rel.split('/');
    if (parts.length >= 2) priorityPkgs.add(`${parts[0]}/${parts[1]}`);
  }
  const searchDirs: string[] = [
    ...[...priorityPkgs].sort().map((pkg) => join(root, pkg)),
    ...GROUPS.map((g) => join(root, g)),
  ];

  const remaining = new Map<string, RegExp>(
    [...allUnmatched].map((sym) => [sym, new RegExp(`\\b${sym}\\b`)]),
  );
  const visitedFiles = new Set<string>();

  outer: for (const dir of searchDirs) {
    for (const file of listTs(dir)) {
      if (visitedFiles.has(file)) continue;
      visitedFiles.add(file);
      const rel = relative(root, file).split(sep).join('/');
      if (rel.endsWith('.d.ts') || rel.includes('/dist/')) continue;
      const text = readText(file);
      const owned = perFileSymbols.get(rel);
      for (const [sym, wordRe] of remaining) {
        if (owned?.includes(sym)) continue;
        if (text.includes(sym) && wordRe.test(text)) {
          remaining.delete(sym);
        }
      }
      if (remaining.size === 0) break outer;
    }
  }

  for (const [rel, syms] of [...perFileSymbols.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    for (const sym of syms) {
      if (remaining.has(sym)) {
        errors.push(`dead-code: ${rel} exports unused internal symbol '${sym}'`);
      }
    }
  }

  return errors;
}
