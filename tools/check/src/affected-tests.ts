// Leaf-module affected browser test planning and shared DAG cache directory resolution (#5444).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { browserReporters } from './browser-progress.ts';
import { stripNonImportCode } from './imports.ts';
import { isSharedAsset } from './shared-inputs.ts';
import { readWorkspace } from './workspace.ts';

const IMPORT_SPECIFIER_RE =
  /^[ \t]*(?:import|export)\b[^;'"=():]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|^[ \t]*import[ \t]*['"]([^'"]+)['"]/gm;

const SOURCE_FILE_RE = /\.(?:ts|tsx|mts|cts)$/;
const BROWSER_TEST_RE = /\.browser\.test\.(?:ts|tsx|mts)$/;
const ANY_TEST_FILE_RE = /\.(?:test|spec)\.(?:ts|tsx|mts)$/;
const DOC_ONLY_FILE_RE = /(?:^docs\/|\.md$|^AGENTS\.md$)/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

const MAX_TARGETED_BROWSER_TESTS = 20;
const MAX_TARGETED_BROWSER_RATIO = 0.35;

/** Curated mandatory fast smoke browser tests that always run alongside targeted leaf tests. */
export const CORE_BROWSER_SMOKE_FILES: Readonly<Record<string, readonly string[]>> = {
  '@arcward/web': [
    'src/boot-message.browser.test.ts',
    'src/app.browser.test.ts',
    'src/skeleton/minimal-hud.browser.test.ts',
  ],
  '@arcward/render': ['src/frame/renderer.browser.test.ts'],
};

const COMMON_SHARED_PATTERNS: readonly RegExp[] = [
  /^package\.json$/,
  /^tsconfig(?:\.[^.]+)?\.json$/,
  /^vitest(?:\.[^.]+)?\.config\.[^/]+$/,
  /^vite(?:\.[^.]+)?\.config\.[^/]+$/,
  /^src\/index\.ts$/,
  /^src\/core\//,
  /^src\/pass-registry/,
  /^src\/testing\//,
  /^src\/test-setup/,
  /\.worker\.[^/]+$/,
];

/**
 * Shared entrypoints, test harnesses, workers, and configs whose modification forces a
 * conservative full-package browser test run instead of targeted leaf execution.
 */
export const SHARED_FULL_SUITE_PATTERNS: Readonly<Record<string, readonly RegExp[]>> = {
  '*': COMMON_SHARED_PATTERNS,
  '@arcward/web': [
    ...COMMON_SHARED_PATTERNS,
    /^wrangler\./,
    /^index\.html$/,
    /^dev\//,
    /^public\//,
    /^scripts\//,
    /^src\/app\.ts$/,
    /^src\/main\.ts$/,
    /^src\/boot\.ts$/,
    /^src\/quality\.ts$/,
    /^src\/url-sync\.ts$/,
    /^src\/world\.ts$/,
    /^src\/skeleton\//,
    /^src\/integration\//,
    /^src\/flags\/(?:flags|registry|index)\./,
  ],
  '@arcward/render': [
    ...COMMON_SHARED_PATTERNS,
    /^src\/frame\//,
    /^src\/device\//,
    /^src\/wgsl\//,
    /^src\/resolve\//,
    /^src\/targets/,
    /^src\/hdr\//,
  ],
};

export interface SharedTurboCacheResult {
  readonly args: string[];
  readonly cacheDir?: string;
  readonly warning?: string;
}

/**
 * Passes `ARCWARD_DAG_CACHE_DIR` (legacy fallback: `ARCWARD_TURBO_CACHE_DIR`) to the native
 * DAG runner as `--cache-dir=<dir>` only for absolute paths without control characters or `..`.
 */
export function resolveSharedTurboCacheArgs(env: NodeJS.ProcessEnv): SharedTurboCacheResult {
  const key =
    env.ARCWARD_DAG_CACHE_DIR === undefined ? 'ARCWARD_TURBO_CACHE_DIR' : 'ARCWARD_DAG_CACHE_DIR';
  const raw = env[key];
  if (typeof raw !== 'string') return { args: [] };
  const trimmed = raw.trim();
  if (!trimmed) return { args: [] };
  if (hasControlChar(trimmed)) {
    return {
      args: [],
      warning: `${key} contains control characters; ignoring shared DAG cache.`,
    };
  }
  if (trimmed.split(/[/\\]/).includes('..')) {
    return {
      args: [],
      warning: `${key} contains relative traversal (..); ignoring shared DAG cache.`,
    };
  }
  if (!isAbsolute(trimmed)) {
    return {
      args: [],
      warning: `${key} must be an absolute path; ignoring shared DAG cache.`,
    };
  }
  const normalized = normalize(trimmed);
  const cacheDir =
    normalized.length > 1 && (normalized.endsWith('/') || normalized.endsWith('\\'))
      ? normalized.slice(0, -1)
      : normalized;
  return {
    args: [`--cache-dir=${cacheDir}`],
    cacheDir,
  };
}

export interface PlanAffectedBrowserTestsOptions {
  readonly pkgName: string;
  readonly pkgDir: string;
  readonly changedFiles: readonly string[];
  readonly base: string;
  readonly all: boolean;
  readonly rootChanged: boolean;
  readonly repoRoot?: string;
  readonly fullTests?: boolean;
}

export interface AffectedBrowserPlan {
  readonly mode: 'full' | 'targeted';
  readonly reason: string;
  readonly vitestArgs: string[];
  readonly copyVitestArgs: string[];
  readonly smokeFiles: string[];
  readonly affectedFiles: string[];
}

export interface PackageImportGraph {
  readonly files: ReadonlySet<string>;
  readonly browserTests: readonly string[];
  readonly reverseImports: ReadonlyMap<string, ReadonlySet<string>>;
}

function toPosix(p: string): string {
  return sep === '/' ? p : p.split(sep).join('/');
}

function walkPackageFiles(pkgRoot: string, subDir: string, out: Set<string>): void {
  const absDir = join(pkgRoot, subDir);
  if (!existsSync(absDir)) return;
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.turbo') continue;
    const rel = subDir ? `${subDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      walkPackageFiles(pkgRoot, rel, out);
    } else if (entry.isFile()) {
      out.add(toPosix(rel));
    }
  }
}

function resolveRelativeTarget(
  pkgRoot: string,
  fromRel: string,
  specifier: string,
  knownFiles: ReadonlySet<string>,
): string | null {
  const cleanSpec = specifier.split('?')[0]?.split('#')[0] ?? '';
  if (!cleanSpec || (!cleanSpec.startsWith('./') && !cleanSpec.startsWith('../'))) return null;

  const resolvedAbs = resolve(pkgRoot, dirname(fromRel), cleanSpec);
  const pkgRootResolved = resolve(pkgRoot);
  const relRaw = toPosix(relative(pkgRootResolved, resolvedAbs));
  if (relRaw.startsWith('..') || isAbsolute(relRaw)) return null;

  const candidates = [relRaw];
  if (relRaw.endsWith('.js')) {
    const stem = relRaw.slice(0, -3);
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`);
  }
  candidates.push(
    `${relRaw}.ts`,
    `${relRaw}.tsx`,
    `${relRaw}.mts`,
    `${relRaw}/index.ts`,
    `${relRaw}/index.tsx`,
  );

  for (const candidate of candidates) {
    if (knownFiles.has(candidate) || existsSync(join(pkgRootResolved, candidate))) {
      return candidate;
    }
  }
  return null;
}

/**
 * Builds the intra-package reverse-import graph (`importedFile -> importerFiles`) and enumerates
 * all `.browser.test.{ts,tsx,mts}` files under `pkgRoot`.
 */
export function buildPackageImportGraph(pkgRoot: string): PackageImportGraph {
  const files = new Set<string>();
  walkPackageFiles(pkgRoot, 'src', files);
  walkPackageFiles(pkgRoot, 'dev', files);

  const browserTests: string[] = [];
  const reverseImports = new Map<string, Set<string>>();

  const addReverseEdge = (target: string, importer: string) => {
    let set = reverseImports.get(target);
    if (!set) {
      set = new Set();
      reverseImports.set(target, set);
    }
    set.add(importer);
  };

  for (const rel of files) {
    if (BROWSER_TEST_RE.test(rel)) browserTests.push(rel);
    if (!SOURCE_FILE_RE.test(rel)) continue;

    let rawText = '';
    try {
      rawText = readFileSync(join(pkgRoot, rel), 'utf8');
    } catch {
      continue;
    }
    const stripped = stripNonImportCode(rawText);
    IMPORT_SPECIFIER_RE.lastIndex = 0;
    for (let m = IMPORT_SPECIFIER_RE.exec(stripped); m; m = IMPORT_SPECIFIER_RE.exec(stripped)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (!spec) continue;
      const target = resolveRelativeTarget(pkgRoot, rel, spec, files);
      if (target) addReverseEdge(target, rel);
    }
  }

  browserTests.sort();
  return { files, browserTests, reverseImports };
}

function collectReachableBrowserTests(startFile: string, graph: PackageImportGraph): Set<string> {
  const visited = new Set<string>([startFile]);
  const queue = [startFile];
  const tests = new Set<string>();

  if (BROWSER_TEST_RE.test(startFile) && graph.files.has(startFile)) {
    tests.add(startFile);
  }

  while (queue.length > 0) {
    const cur = queue.shift() as string;
    const importers = graph.reverseImports.get(cur);
    if (!importers) continue;
    for (const importer of importers) {
      if (visited.has(importer)) continue;
      visited.add(importer);
      if (BROWSER_TEST_RE.test(importer)) tests.add(importer);
      queue.push(importer);
    }
  }
  return tests;
}

function resolveTransitiveDependencyDirs(pkgName: string, repoRoot: string): Set<string> | null {
  try {
    const pkgs = readWorkspace(repoRoot);
    const byName = new Map(pkgs.map((p) => [p.name, p]));
    const rootPkg = byName.get(pkgName);
    if (!rootPkg) return null;

    const depDirs = new Set<string>();
    const queue = [...rootPkg.deps];
    const seen = new Set<string>([pkgName]);
    while (queue.length > 0) {
      const depName = queue.shift() as string;
      if (seen.has(depName)) continue;
      seen.add(depName);
      const depPkg = byName.get(depName);
      if (!depPkg) continue;
      depDirs.add(depPkg.dir);
      for (const next of depPkg.deps) queue.push(next);
    }
    return depDirs;
  } catch {
    return null;
  }
}

function resolveCopyFallbackTargets(pkgRoot: string, targetFiles: readonly string[]): string[] {
  const copyConfigPath = join(pkgRoot, 'vitest.copy.config.ts');
  if (!existsSync(copyConfigPath) || targetFiles.length === 0) return [];

  let text = '';
  try {
    text = readFileSync(copyConfigPath, 'utf8');
  } catch {
    return [...targetFiles];
  }

  const patterns: RegExp[] = [];
  for (const m of text.matchAll(/['"](src\/[^'"]+\.browser\.test\.[^'"]+)['"]/g)) {
    const glob = m[1];
    if (!glob) continue;
    const escaped = glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
    patterns.push(new RegExp(`^${escaped}$`));
  }
  if (patterns.length === 0) return [...targetFiles];
  return targetFiles.filter((file) => patterns.some((re) => re.test(file)));
}

function fullPlan(reason: string): AffectedBrowserPlan {
  return {
    mode: 'full',
    reason,
    vitestArgs: [],
    copyVitestArgs: [],
    smokeFiles: [],
    affectedFiles: [],
  };
}

/**
 * Plans whether a changed browser package can safely run targeted affected `.browser.test.ts`
 * files plus its curated core smoke tests (`mode: 'targeted'`), or must conservatively fall
 * back to the full package suite (`mode: 'full'`).
 */
export function planAffectedBrowserTests(
  opts: PlanAffectedBrowserTestsOptions,
): AffectedBrowserPlan {
  if (opts.all || opts.fullTests) {
    return fullPlan(opts.fullTests ? '--full-tests requested' : '--all requested');
  }
  if (!opts.base) {
    return fullPlan('no base commit available');
  }
  if (opts.rootChanged) {
    return fullPlan('root or shared repository inputs changed');
  }

  const normalizedChanges = opts.changedFiles.map(toPosix);
  if (normalizedChanges.some(isSharedAsset)) {
    return fullPlan('shared asset files changed');
  }

  const configuredSmoke = CORE_BROWSER_SMOKE_FILES[opts.pkgName];
  if (!configuredSmoke) {
    return fullPlan(`${opts.pkgName} runs full-package browser suite`);
  }

  const pkgPrefix = `${toPosix(opts.pkgDir)}/`;
  const repoRoot = opts.repoRoot ?? process.cwd();
  const depDirs = resolveTransitiveDependencyDirs(opts.pkgName, repoRoot);

  for (const file of normalizedChanges) {
    if (file.startsWith(pkgPrefix) || DOC_ONLY_FILE_RE.test(file)) continue;
    if (file.startsWith('packages/core/')) {
      return fullPlan(`shared dependency changed (${file})`);
    }
    if (depDirs) {
      for (const depDir of depDirs) {
        if (file.startsWith(`${toPosix(depDir)}/`)) {
          return fullPlan(`upstream dependency changed (${file})`);
        }
      }
    } else if (file.startsWith('packages/')) {
      return fullPlan(`external workspace package changed (${file})`);
    }
  }

  const pkgFiles = normalizedChanges
    .filter((f) => f.startsWith(pkgPrefix))
    .map((f) => f.slice(pkgPrefix.length));

  if (pkgFiles.length === 0) {
    return fullPlan(`no direct changes inside ${opts.pkgDir}; running full suite`);
  }

  const sharedPatterns = [
    ...(SHARED_FULL_SUITE_PATTERNS['*'] ?? []),
    ...(SHARED_FULL_SUITE_PATTERNS[opts.pkgName] ?? []),
  ];
  for (const rel of pkgFiles) {
    if (sharedPatterns.some((re) => re.test(rel))) {
      return fullPlan(`shared or config file changed (${rel})`);
    }
  }

  const pkgRoot = join(repoRoot, opts.pkgDir);
  const smokeFiles = configuredSmoke.filter((smoke) => existsSync(join(pkgRoot, smoke)));
  const graph = buildPackageImportGraph(pkgRoot);

  const affectedSet = new Set<string>();
  let touchedLeafSource = false;

  for (const rel of pkgFiles) {
    if (DOC_ONLY_FILE_RE.test(rel)) continue;
    if (!BROWSER_TEST_RE.test(rel) && ANY_TEST_FILE_RE.test(rel)) continue;
    if (rel.startsWith('workbench/')) continue;

    touchedLeafSource = true;
    const reachable = collectReachableBrowserTests(rel, graph);
    if (reachable.size === 0) {
      return fullPlan(`no statically reachable browser tests for ${rel}`);
    }
    for (const testFile of reachable) affectedSet.add(testFile);
  }

  const fanOutRatio =
    graph.browserTests.length > 0 ? affectedSet.size / graph.browserTests.length : 0;
  if (
    affectedSet.size > MAX_TARGETED_BROWSER_TESTS ||
    (graph.browserTests.length >= 10 && fanOutRatio > MAX_TARGETED_BROWSER_RATIO)
  ) {
    return fullPlan(
      `affected fan-out (${affectedSet.size}/${graph.browserTests.length} tests) exceeds threshold`,
    );
  }

  const affectedFiles = [...affectedSet].sort();
  const targetFiles = [...new Set([...affectedFiles, ...smokeFiles])].sort();
  if (targetFiles.length === 0) {
    return fullPlan('no runnable targeted or smoke browser tests found');
  }

  const copyTargets = resolveCopyFallbackTargets(pkgRoot, targetFiles);
  const vitestArgs = ['--project', 'chromium-isolated', '--passWithNoTests', ...targetFiles];
  const copyVitestArgs =
    copyTargets.length > 0
      ? [
          '--config',
          'vitest.copy.config.ts',
          '--project',
          'chromium',
          '--passWithNoTests',
          ...copyTargets,
        ]
      : [];

  const reason = touchedLeafSource
    ? `${affectedFiles.length} affected + ${smokeFiles.length} smoke test(s)`
    : `node/doc-only changes; ${smokeFiles.length} smoke test(s)`;

  return {
    mode: 'targeted',
    reason,
    vitestArgs,
    copyVitestArgs,
    smokeFiles,
    affectedFiles,
  };
}

export interface Phase2bBrowserCommand {
  readonly label: string;
  readonly renderOnly: boolean;
  readonly cmd?: 'node' | 'pnpm';
  readonly args: string[];
}

export interface Phase2bBrowserSchedule {
  readonly logs: string[];
  readonly commands: Phase2bBrowserCommand[];
}

/**
 * Builds the serialized Phase 2b `test:browser` execution schedule (`--concurrency=1`),
 * combining full DAG runner invocations for fallback packages with targeted Vitest runs for
 * leaf-only `@arcward/web` / `@arcward/render` changes.
 */
export function buildPhase2bBrowserSchedule(opts: {
  readonly browser: 'changed' | 'affected' | 'all' | 'none';
  readonly runAllBrowser: boolean;
  readonly fullTests: boolean;
  readonly base: string | undefined;
  readonly all: boolean;
  readonly rootChanged: boolean;
  readonly changedFiles: readonly string[];
  readonly changedBrowserNames: readonly string[];
  readonly coreScope: readonly string[];
  readonly turboPrefix: readonly string[];
  readonly cacheArgs: readonly string[];
  readonly quiet: readonly string[];
  readonly concurrencyFlag?: string;
  readonly repoRoot?: string;
}): Phase2bBrowserSchedule {
  const concurrencyFlag = opts.concurrencyFlag ?? '--concurrency=1';
  const render = '@arcward/render';
  const commands: Phase2bBrowserCommand[] = [];
  function addFullRuns(names: readonly string[]) {
    for (const renderOnly of [true, false]) {
      const group = names.filter((name) => (name === render) === renderOnly);
      if (!opts.runAllBrowser && !group.length) continue;
      // The DAG runner intersects --affected with filters. Keep both halves in scope.
      const filters = opts.runAllBrowser
        ? [...opts.coreScope, `--filter=${renderOnly ? '' : '!'}${render}`]
        : group.map((name) => `--filter=${name}`);
      const scope = opts.runAllBrowser
        ? renderOnly
          ? render
          : 'excluding render'
        : group.join(', ');
      commands.push({
        label: `browser tests (full: ${scope})`,
        renderOnly,
        ...(opts.turboPrefix[0]?.endsWith('.ts') ? { cmd: 'node' as const } : {}),
        args: [
          ...opts.turboPrefix,
          'test:browser',
          ...filters,
          ...opts.cacheArgs,
          ...opts.quiet,
          concurrencyFlag,
        ],
      });
    }
  }
  if (opts.runAllBrowser || opts.browser === 'changed' || opts.fullTests || !opts.base) {
    addFullRuns(opts.changedBrowserNames);
    return { logs: [], commands };
  }

  const repoRoot = opts.repoRoot ?? process.cwd();
  const pkgsByName = new Map(readWorkspace(repoRoot).map((p) => [p.name, p]));
  const fullNames: string[] = [];
  const targetedRuns: { pkgName: string; plan: AffectedBrowserPlan }[] = [];
  const logs: string[] = [];

  for (const pkgName of opts.changedBrowserNames) {
    const pkgDir = pkgsByName.get(pkgName)?.dir ?? '';
    const plan = planAffectedBrowserTests({
      pkgName,
      pkgDir,
      changedFiles: opts.changedFiles,
      base: opts.base,
      all: opts.all,
      rootChanged: opts.rootChanged,
      repoRoot,
      fullTests: opts.fullTests,
    });
    logs.push(`  [browser-plan] ${pkgName}: ${plan.mode} (${plan.reason})`);
    if (plan.mode === 'targeted') {
      targetedRuns.push({ pkgName, plan });
    } else {
      fullNames.push(pkgName);
    }
  }

  addFullRuns(fullNames);

  for (const { pkgName, plan } of targetedRuns) {
    const vitest = ['--filter', pkgName, 'exec', 'vitest', 'run', ...browserReporters];
    commands.push({
      renderOnly: pkgName === render,
      label: `browser tests (targeted: ${pkgName}, ${plan.reason})`,
      args: [...vitest, ...plan.vitestArgs],
    });
    if (plan.copyVitestArgs.length > 0) {
      commands.push({
        renderOnly: pkgName === render,
        label: `browser tests (targeted copy fallback: ${pkgName})`,
        args: [...vitest, ...plan.copyVitestArgs],
      });
    }
  }

  return { logs, commands };
}
