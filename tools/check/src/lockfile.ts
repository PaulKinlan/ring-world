// Guards pnpm-lock.yaml against macOS installs dropping Linux CI optional binaries (#1118).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLockfileSections } from './yaml-lite.ts';

/**
 * Darwin -> Linux x64 optional binary pairs required by Linux GitHub Actions CI.
 * When a macOS developer runs `pnpm install` with restrictive `os`/`cpu` or partial cache,
 * pnpm can strip Linux optionalDependencies while keeping Darwin entries intact.
 */
export const REQUIRED_LINUX_OPTIONAL_PAIRS: readonly (readonly [
  darwinPkg: string,
  linuxPkg: string,
])[] = [
  ['@cloudflare/workerd-darwin-arm64', '@cloudflare/workerd-linux-64'],
  ['@esbuild/darwin-arm64', '@esbuild/linux-x64'],
  ['@biomejs/cli-darwin-arm64', '@biomejs/cli-linux-x64'],
  ['@rolldown/binding-darwin-arm64', '@rolldown/binding-linux-x64-gnu'],
  ['@turbo/darwin-arm64', '@turbo/linux-64'],
];

interface LockfileDoc {
  packages?: Record<string, unknown>;
  snapshots?: Record<string, { optionalDependencies?: Record<string, unknown> } | undefined>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Splits a pnpm lockfile key like `@scope/name@1.2.3(peer@1)` into `[pkgName, versionSpec]`. */
function splitLockKey(key: string): [string, string] | null {
  const start = key.startsWith('@') ? key.indexOf('/') + 1 : 0;
  if (start <= 0 && key.startsWith('@')) return null;
  const at = key.indexOf('@', start);
  if (at <= 0 || at === key.length - 1) return null;
  return [key.slice(0, at), key.slice(at + 1)];
}

/** Verifies pnpm-lock.yaml retains Linux optional binaries alongside macOS entries. */
export function checkLockfile(root: string): string[] {
  const lockPath = join(root, 'pnpm-lock.yaml');
  if (!existsSync(lockPath)) return [];

  let doc: unknown;
  try {
    doc = parseLockfileSections(readFileSync(lockPath, 'utf8'));
  } catch (err) {
    return [
      `pnpm-lock.yaml: failed to parse YAML: ${err instanceof Error ? err.message : String(err)}`,
    ];
  }
  if (!isRecord(doc)) {
    return ['pnpm-lock.yaml: top-level YAML document must be a mapping'];
  }

  const lock = doc as LockfileDoc;
  const packages = isRecord(lock.packages) ? lock.packages : {};
  const snapshots = isRecord(lock.snapshots) ? lock.snapshots : {};
  const errors: string[] = [];

  // 1. Every workerd@<ver> snapshot must retain its Linux optionalDependencies & entries.
  for (const [key, entry] of Object.entries(snapshots)) {
    const parsed = splitLockKey(key);
    if (parsed?.[0] !== 'workerd') continue;
    const version = parsed[1].split('(')[0] ?? parsed[1];
    const optDeps =
      isRecord(entry) && isRecord(entry.optionalDependencies) ? entry.optionalDependencies : {};
    for (const linuxBin of ['@cloudflare/workerd-linux-64', '@cloudflare/workerd-linux-arm64']) {
      if (!Object.hasOwn(optDeps, linuxBin)) {
        errors.push(
          `pnpm-lock.yaml: snapshot '${key}' is missing optionalDependency '${linuxBin}' required for Linux CI`,
        );
      }
    }
    const linux64Key = `@cloudflare/workerd-linux-64@${version}`;
    if (!Object.hasOwn(packages, linux64Key)) {
      errors.push(
        `pnpm-lock.yaml: missing package '${linux64Key}' (macOS pnpm install dropped Linux workerd binary)`,
      );
    }
    if (!Object.hasOwn(snapshots, linux64Key)) {
      errors.push(
        `pnpm-lock.yaml: missing snapshot '${linux64Key}' (macOS pnpm install dropped Linux workerd binary)`,
      );
    }
  }

  // 2. For every Darwin optional binary present in packages/snapshots, ensure its Linux x64 twin is too.
  for (const [darwinPkg, linuxPkg] of REQUIRED_LINUX_OPTIONAL_PAIRS) {
    for (const [sectionName, section] of [
      ['packages', packages],
      ['snapshots', snapshots],
    ] as const) {
      for (const key of Object.keys(section)) {
        const parsed = splitLockKey(key);
        if (parsed?.[0] !== darwinPkg) continue;
        const expectedLinuxKey = `${linuxPkg}@${parsed[1]}`;
        if (!Object.hasOwn(section, expectedLinuxKey)) {
          const msg = `pnpm-lock.yaml: ${sectionName} has '${key}' but is missing Linux CI twin '${expectedLinuxKey}'`;
          if (!errors.includes(msg)) errors.push(msg);
        }
      }
    }
  }

  return errors;
}
