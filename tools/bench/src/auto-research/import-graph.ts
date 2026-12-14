// Minimal static ESM + `import.meta.glob` parser and realm-entrypoint collector (#5376).
// Layer 8: Node built-ins only (zero `@arcward/*` workspace imports).
import { type Dirent, existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { RuntimeThreadRealm } from './repo-wasm-scan.ts';

export const WORLDGEN_WORKER_POOL_SIZE = 4;

export interface ParsedFileLinks {
  readonly staticEdges: ReadonlyMap<string, readonly string[] | '*'>;
  readonly dynamicTargets: readonly string[];
  readonly reexports: ReadonlyMap<
    string,
    readonly { target: string; names: readonly string[] | '*' }[]
  >;
  readonly definedExports: ReadonlySet<string>;
}

interface RealmSeed {
  readonly realm: RuntimeThreadRealm;
  readonly entryRel: string;
  readonly mode: 'eager' | 'lazy' | 'ephemeral';
  readonly workers: number;
}

export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

export function isTransientFsError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export function emptyParsedFileLinks(): ParsedFileLinks {
  return {
    staticEdges: new Map(),
    dynamicTargets: [],
    reexports: new Map(),
    definedExports: new Set(),
  };
}

/**
 * Recursively collects files matching `predicate`, skipping dot-directories (`.wrangler`,
 * `.turbo`, `.git`, `.logs`, etc.), `node_modules`, `dist`, and optionally `fixtures`,
 * while tolerating ephemeral directories/files removed concurrently during parallel test runs.
 */
export function walkRepoFiles(
  dir: string,
  predicate: (name: string) => boolean,
  out: string[],
  opts?: { readonly skipFixtures?: boolean },
): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (isTransientFsError(err)) return;
    throw err;
  }
  const skipFixtures = opts?.skipFixtures ?? false;
  for (const entry of entries) {
    if (
      entry.name.startsWith('.') ||
      entry.name === 'node_modules' ||
      entry.name === 'dist' ||
      (skipFixtures && entry.name === 'fixtures')
    ) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkRepoFiles(full, predicate, out, opts);
    else if (predicate(entry.name)) out.push(full);
  }
}

export function buildWorkspaceEntryMap(repoRoot: string): Map<string, string> {
  const map = new Map<string, string>();
  const pkgRoot = join(repoRoot, 'packages');
  if (!existsSync(pkgRoot)) return map;
  for (const dir of readdirSync(pkgRoot, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const pkgPath = join(pkgRoot, dir.name, 'package.json');
    if (!existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        name?: string;
        exports?: Record<string, string | { import?: string; default?: string }>;
      };
      const dot = pkg.exports?.['.'];
      const rel = typeof dot === 'string' ? dot : (dot?.import ?? dot?.default ?? './src/index.ts');
      if (pkg.name) map.set(pkg.name, resolve(join(pkgRoot, dir.name), rel));
    } catch {
      // Ignore malformed package manifests.
    }
  }
  return map;
}

function resolveImportTarget(
  fromAbs: string,
  spec: string,
  pkgMap: ReadonlyMap<string, string>,
): string | null {
  // Asset URL suffixes pass strings to `AudioWorklet.addModule` / `fetch`, not caller-thread execution.
  if (spec.includes('?worker') || spec.includes('?url') || spec.includes('?raw')) return null;
  if (spec.startsWith('@arcward/')) return pkgMap.get(spec) ?? null;
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(fromAbs), spec);
  for (const cand of [base, `${base}.ts`, `${base}.mts`, join(base, 'index.ts')]) {
    if (existsSync(cand)) return cand;
  }
  return null;
}

function resolveGlobPattern(fromAbs: string, pattern: string): string[] {
  const starIdx = pattern.indexOf('*');
  if (starIdx < 0) return [];
  const prefix = pattern.slice(0, starIdx);
  const suffix = pattern.slice(starIdx + 1);
  if (suffix.includes('*')) return [];
  const parentDir = resolve(dirname(fromAbs), prefix.endsWith('/') ? prefix.slice(0, -1) : prefix);
  if (!existsSync(parentDir)) return [];
  const matches: string[] = [];
  let entries: Dirent[];
  try {
    entries = readdirSync(parentDir, { withFileTypes: true });
  } catch (err) {
    if (isTransientFsError(err)) return matches;
    throw err;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const cand = resolve(parentDir, `${entry.name}${suffix}`);
    if (existsSync(cand)) matches.push(cand);
  }
  return matches;
}

function parseNamedList(raw: string): string[] {
  const names: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || trimmed.startsWith('type ')) continue;
    const [left] = trimmed.split(/\s+as\s+/);
    if (left && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(left.trim())) names.push(left.trim());
  }
  return names;
}

function stripCommentsOutsideStrings(source: string): string {
  return source.replace(
    /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/.*$/gm,
    (tok) => (tok.startsWith('/') ? '' : tok),
  );
}

export function parseFileLinks(
  absPath: string,
  pkgMap: ReadonlyMap<string, string>,
): ParsedFileLinks {
  const text = stripCommentsOutsideStrings(readFileSync(absPath, 'utf8'));
  const staticEdges = new Map<string, string[] | '*'>();
  const dynamicTargets = new Set<string>();
  const reexports = new Map<string, { target: string; names: readonly string[] | '*' }[]>();
  const definedExports = new Set<string>();

  const addStatic = (target: string, names: readonly string[] | '*'): void => {
    const prev = staticEdges.get(target);
    if (prev === '*' || names === '*') staticEdges.set(target, '*');
    else staticEdges.set(target, [...(prev ?? []), ...names]);
  };

  for (const m of text.matchAll(
    /(?:^|\n)\s*import\s+(?!type\b)([^;]*?)\s+from\s+['"]([^'"]+)['"]/g,
  )) {
    const target = resolveImportTarget(absPath, m[2] ?? '', pkgMap);
    if (!target) continue;
    const clause = (m[1] ?? '').trim();
    const brace = clause.match(/\{([\s\S]*)\}/);
    if (brace && !clause.includes('*')) {
      const names = parseNamedList(brace[1] ?? '');
      if (names.length > 0) addStatic(target, names);
    } else {
      addStatic(target, '*');
    }
  }
  for (const m of text.matchAll(/(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g)) {
    const target = resolveImportTarget(absPath, m[1] ?? '', pkgMap);
    if (target) addStatic(target, '*');
  }
  for (const m of text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const target = resolveImportTarget(absPath, m[1] ?? '', pkgMap);
    if (target) dynamicTargets.add(target);
  }
  for (const m of text.matchAll(
    /import\.meta\.glob(?:<[^>]+>)?\s*\(\s*['"]([^'"]+)['"]\s*(?:,\s*\{([^}]*)\})?\s*\)/g,
  )) {
    const isEagerGlob = /\beager\s*:\s*true\b/.test(m[2] ?? '');
    for (const target of resolveGlobPattern(absPath, m[1] ?? '')) {
      if (isEagerGlob) addStatic(target, '*');
      else dynamicTargets.add(target);
    }
  }
  for (const m of text.matchAll(/(?:^|\n)\s*export\s+\*\s+from\s+['"]([^'"]+)['"]/g)) {
    const target = resolveImportTarget(absPath, m[1] ?? '', pkgMap);
    if (target) {
      const list = reexports.get('*') ?? [];
      list.push({ target, names: '*' });
      reexports.set('*', list);
    }
  }
  for (const m of text.matchAll(
    /(?:^|\n)\s*export\s+(?!type\b)\{([^;{}]*?)\}\s*from\s+['"]([^'"]+)['"]/g,
  )) {
    const target = resolveImportTarget(absPath, m[2] ?? '', pkgMap);
    if (!target) continue;
    const names = parseNamedList(m[1] ?? '');
    for (const part of (m[1] ?? '').split(',')) {
      const cleaned = part.trim();
      if (!cleaned || cleaned.startsWith('type ')) continue;
      const [left, right] = cleaned.split(/\s+as\s+/).map((s) => s.trim());
      if (left) {
        const list = reexports.get(right ?? left) ?? [];
        list.push({ target, names: [left] });
        reexports.set(right ?? left, list);
      }
    }
    if (names.length > 0 && !absPath.endsWith('/index.ts') && !absPath.endsWith('/public.ts')) {
      addStatic(target, names);
    }
  }
  for (const m of text.matchAll(
    /^\s*export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm,
  )) {
    if (m[1]) definedExports.add(m[1]);
  }
  return { staticEdges, dynamicTargets: [...dynamicTargets], reexports, definedExports };
}

export function collectRealmSeeds(repoRoot: string, tsFiles: readonly string[]): RealmSeed[] {
  const seeds: RealmSeed[] = [
    { realm: 'main', entryRel: 'apps/web/src/main.ts', mode: 'eager', workers: 1 },
    { realm: 'main', entryRel: 'apps/web/src/app.ts', mode: 'eager', workers: 1 },
    {
      realm: 'main',
      entryRel: 'apps/web/src/arch-telescope/boot.ts',
      mode: 'ephemeral',
      workers: 1,
    },
    { realm: 'main', entryRel: 'apps/web/src/models/boot.ts', mode: 'lazy', workers: 1 },
    {
      realm: 'worldgen',
      entryRel: 'apps/web/src/workers/worldgen-boot.ts',
      mode: 'eager',
      workers: WORLDGEN_WORKER_POOL_SIZE,
    },
    {
      realm: 'worldgen',
      entryRel: 'apps/web/src/integration/start-view-worker.ts',
      mode: 'ephemeral',
      workers: 1,
    },
    {
      realm: 'worldgen',
      entryRel: 'apps/web/src/arch-telescope/patch-worker.ts',
      mode: 'ephemeral',
      workers: 1,
    },
    { realm: 'worldgen', entryRel: 'apps/web/src/models/site-worker.ts', mode: 'lazy', workers: 1 },
    {
      realm: 'worldgen',
      entryRel: 'apps/web/src/audio/world-probe.worker.ts',
      mode: 'lazy',
      workers: 1,
    },
    { realm: 'sim', entryRel: 'apps/web/src/workers/sim-boot.ts', mode: 'eager', workers: 1 },
    { realm: 'render', entryRel: 'apps/web/src/workers/render-boot.ts', mode: 'eager', workers: 1 },
    {
      realm: 'render',
      entryRel: 'apps/web/src/workers/render-bridges-lazy.ts',
      mode: 'lazy',
      workers: 1,
    },
    { realm: 'collector', entryRel: 'apps/collector/src/index.ts', mode: 'eager', workers: 1 },
  ];
  for (const abs of tsFiles) {
    const rel = toPosix(relative(repoRoot, abs));
    if (rel.startsWith('apps/web/src/flags/')) {
      seeds.push({ realm: 'main', entryRel: rel, mode: 'lazy', workers: 1 });
    } else if (rel.startsWith('apps/web/src/skeleton/')) {
      seeds.push({ realm: 'main', entryRel: rel, mode: 'eager', workers: 1 });
    } else if (rel.startsWith('packages/audio/src/') && /worklet/i.test(rel)) {
      seeds.push({ realm: 'audio-worklet', entryRel: rel, mode: 'lazy', workers: 1 });
    }
  }
  return seeds;
}
