// Shared per-run repository snapshot cache for `tools/check/src/cli.ts`.
// Eliminates redundant recursive directory walks, repeated `readFileSync` calls, and
// repeated `stripNonCode` passes across the 17 repository checks while keeping standalone
// calls in unit tests completely stateless.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

export interface RepoSnapshot {
  readonly root: string;
  listTs(dir: string): string[];
  readText(file: string): string;
  readStrippedCode(file: string, strip: (src: string) => string): string;
}

let activeSnapshot: RepoSnapshot | null = null;

function walkTsFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (
      e.name === 'node_modules' ||
      e.name === 'fixtures' ||
      e.name === '.git' ||
      e.name === '.wrangler'
    ) {
      continue;
    }
    const p = join(dir, e.name);
    if (e.isDirectory()) walkTsFiles(p, out);
    else if (e.name.endsWith('.ts')) out.push(p);
  }
}

export function createRepoSnapshot(root: string): RepoSnapshot {
  const absRoot = resolve(root);
  const tsByDir = new Map<string, string[]>();
  const textCache = new Map<string, string>();
  const strippedCache = new Map<string, string>();
  let allWorkspaceTs: string[] | null = null;

  const ensureWorkspaceTs = (): string[] => {
    if (allWorkspaceTs) return allWorkspaceTs;
    const files: string[] = [];
    for (const group of ['apps', 'packages', 'tools']) {
      walkTsFiles(join(absRoot, group), files);
    }
    files.sort();
    allWorkspaceTs = files;
    return files;
  };

  return {
    root: absRoot,
    listTs(dir: string): string[] {
      const absDir = resolve(dir);
      const cached = tsByDir.get(absDir);
      if (cached) return cached;
      // Fast path: if querying inside apps/, packages/, or tools/ under the snapshot root,
      // slice from the single pre-walked sorted workspace list.
      for (const group of ['apps', 'packages', 'tools']) {
        const groupAbs = join(absRoot, group);
        if (absDir === groupAbs || absDir.startsWith(`${groupAbs}${sep}`)) {
          const prefix = `${absDir}${sep}`;
          const matches = ensureWorkspaceTs().filter((f) => f.startsWith(prefix));
          tsByDir.set(absDir, matches);
          return matches;
        }
      }
      const out: string[] = [];
      walkTsFiles(absDir, out);
      out.sort();
      tsByDir.set(absDir, out);
      return out;
    },
    readText(file: string): string {
      // listTs already returns canonical absolute paths. Only resolve on a miss;
      // relative paths and aliases still share the same canonical cache entry.
      const direct = textCache.get(file);
      if (direct !== undefined) return direct;
      const absFile = resolve(file);
      const cached = textCache.get(absFile);
      if (cached !== undefined) return cached;
      const text = readFileSync(absFile, 'utf8');
      textCache.set(absFile, text);
      return text;
    },
    readStrippedCode(file: string, strip: (src: string) => string): string {
      const absFile = resolve(file);
      const cached = strippedCache.get(absFile);
      if (cached !== undefined) return cached;
      const stripped = strip(this.readText(absFile));
      strippedCache.set(absFile, stripped);
      return stripped;
    },
  };
}

/** Runs `fn` with an active shared `RepoSnapshot` for `root`, restoring prior state on exit. */
export function withRepoSnapshot<T>(root: string, fn: (snap: RepoSnapshot) => T): T {
  const prev = activeSnapshot;
  const snap = createRepoSnapshot(root);
  activeSnapshot = snap;
  try {
    return fn(snap);
  } finally {
    activeSnapshot = prev;
  }
}

export function getActiveRepoSnapshot(): RepoSnapshot | null {
  return activeSnapshot;
}

export function readSnapshotText(file: string): string {
  const snap = activeSnapshot;
  if (snap) {
    const absFile = resolve(file);
    if (absFile === snap.root || absFile.startsWith(`${snap.root}${sep}`)) {
      return snap.readText(absFile);
    }
  }
  return readFileSync(file, 'utf8');
}

export function readSnapshotStrippedCode(file: string, strip: (src: string) => string): string {
  const snap = activeSnapshot;
  if (snap) {
    const absFile = resolve(file);
    if (absFile === snap.root || absFile.startsWith(`${snap.root}${sep}`)) {
      return snap.readStrippedCode(absFile, strip);
    }
  }
  return strip(readFileSync(file, 'utf8'));
}
