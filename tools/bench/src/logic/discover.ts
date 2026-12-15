import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { DiscoveredLogicSuite, LogicRunnerKind } from './types.ts';

const WORKSPACE_GROUPS = ['packages', 'apps', 'tools'] as const;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.turbo', '.git', '.cache', 'coverage']);

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

function readPackageMetadata(
  pkgDir: string,
  fallbackId: string,
): {
  readonly packageName: string;
  readonly needsVmModules: boolean;
} {
  const pkgJsonPath = join(pkgDir, 'package.json');
  if (!existsSync(pkgJsonPath)) {
    return { packageName: fallbackId, needsVmModules: false };
  }
  try {
    const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
      name?: unknown;
      scripts?: Record<string, unknown>;
    };
    const packageName =
      typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : fallbackId;
    const benchScript =
      parsed.scripts && typeof parsed.scripts === 'object'
        ? `${String(parsed.scripts.bench ?? '')} ${String(parsed.scripts['bench:lifecycle'] ?? '')}`
        : '';
    return {
      packageName,
      needsVmModules: benchScript.includes('--experimental-vm-modules'),
    };
  } catch {
    return { packageName: fallbackId, needsVmModules: false };
  }
}

function walkBenchFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walkBenchFiles(full, out);
      continue;
    }
    if (
      entry.isFile() &&
      entry.name.endsWith('.bench.ts') &&
      !entry.name.endsWith('.bench.browser.ts')
    ) {
      out.push(full);
    }
  }
}

function detectSuiteRunner(source: string): {
  readonly runnerKind: LogicRunnerKind;
  readonly usesVm: boolean;
} {
  const importsVitest = /\bfrom\s+['"]vitest['"]/.test(source);
  const usesVm = source.includes('SourceTextModule') || source.includes('node:vm');
  return {
    runnerKind: importsVitest ? 'vitest-bench' : 'node-script',
    usesVm,
  };
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(escaped, 'i');
}

/** Splits a comma-separated `--filter` string into normalized non-empty tokens. */
function parseFilterTokens(raw?: string): readonly string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

/** Splits and lowercases a `--variants` list such as `pure-ts,wasm-batch`. */
export function parseVariantFilter(raw?: string): readonly string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const clean = part.trim().toLowerCase().replace(/\s+/g, '-');
    if (clean && !out.includes(clean)) out.push(clean);
  }
  return out;
}

/** Returns true when `suite` matches at least one token (or when `tokens` is empty). */
function matchesSuiteFilter(suite: DiscoveredLogicSuite, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const shortPkg = suite.packageId.split('/').pop()?.toLowerCase() ?? '';
  const candidates = [
    suite.suiteId.toLowerCase(),
    suite.packageId.toLowerCase(),
    suite.packageName.toLowerCase(),
    shortPkg,
  ];
  for (const token of tokens) {
    if (token.includes('*')) {
      const re = globToRegex(token);
      if (candidates.some((c) => re.test(c))) return true;
      continue;
    }
    if (candidates.some((c) => c.includes(token))) return true;
  }
  return false;
}

/**
 * Discovers all Node-runnable `*.bench.ts` suites across `packages/*`, `apps/*`, and `tools/*`.
 * Excludes browser-only `*.bench.browser.ts` suites.
 */
export function discoverLogicSuites(
  repoRoot: string,
  options: { readonly filter?: string } = {},
): readonly DiscoveredLogicSuite[] {
  const suites: DiscoveredLogicSuite[] = [];
  const filterTokens = parseFilterTokens(options.filter);

  for (const group of WORKSPACE_GROUPS) {
    const groupDir = join(repoRoot, group);
    if (!existsSync(groupDir)) continue;
    const pkgNames = readdirSync(groupDir, { withFileTypes: true })
      .filter((ent) => ent.isDirectory() && !ent.name.startsWith('.'))
      .map((ent) => ent.name)
      .sort();

    for (const dirName of pkgNames) {
      const packageId = `${group}/${dirName}`;
      const packageDir = join(groupDir, dirName);
      const benchFiles: string[] = [];
      walkBenchFiles(packageDir, benchFiles);
      if (benchFiles.length === 0) continue;

      const meta = readPackageMetadata(packageDir, packageId);
      benchFiles.sort();

      for (const absPath of benchFiles) {
        const src = readFileSync(absPath, 'utf8');
        const detected = detectSuiteRunner(src);
        const suite: DiscoveredLogicSuite = {
          suiteId: toPosix(relative(repoRoot, absPath)),
          absPath,
          packageId,
          packageDir,
          packageName: meta.packageName,
          runnerKind: detected.runnerKind,
          needsVmModules: meta.needsVmModules || detected.usesVm,
        };
        if (matchesSuiteFilter(suite, filterTokens)) {
          suites.push(suite);
        }
      }
    }
  }

  return suites.sort((a, b) =>
    a.packageId === b.packageId
      ? a.suiteId.localeCompare(b.suiteId)
      : a.packageId.localeCompare(b.packageId),
  );
}
