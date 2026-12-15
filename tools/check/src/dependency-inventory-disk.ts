// Host-specific disk, hardlink/symlink, and bundled-dependency measurement (#6501).
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { LockGraphAnalysis } from './dependency-inventory-lock.ts';
import { splitSnapshotKey } from './dependency-inventory-lock.ts';

export interface DiskTotals {
  readonly files: number;
  readonly symlinks: number;
  readonly logicalBytes: number;
  readonly allocatedBytes: number;
  readonly reclaimableHostBytes: number;
  readonly hardlinkedSharedBytes: number;
}

interface SnapshotDiskStats extends DiskTotals {
  readonly snapshotKey: string;
  readonly pnpmDir: string;
}

interface BundledRegistryHit {
  readonly snapshotKey: string;
  readonly packageName: string;
  readonly bundledPackage: 'ws';
  readonly relativeFile: string;
  readonly fileBytes: number;
  readonly patched: boolean;
  readonly advisory: string;
  readonly issueRef: string;
}

interface DiskMeasurement {
  readonly linkPolicy: {
    readonly symlinks: string;
    readonly hardlinks: string;
    readonly logicalVsReclaimable: string;
  };
  readonly snapshotToPnpmDir: Readonly<Record<string, string>>;
  readonly snapshotStats: Readonly<Record<string, SnapshotDiskStats>>;
  readonly mappedSnapshotCount: number;
  readonly presentSnapshotCount: number;
  readonly unmappedOptionalCount: number;
  readonly unmappedNonOptionalKeys: readonly string[];
  readonly totalActiveStore: DiskTotals;
  readonly staleStoreDirCount: number;
  readonly staleStoreBytes: number;
  readonly staleStoreDirs: readonly string[];
  readonly bundledWsHits: readonly BundledRegistryHit[];
  readonly standaloneWsPatched: boolean;
}

interface DirFileEntry {
  readonly inodeId: string;
  readonly size: number;
  readonly allocated: number;
  readonly nlink: number;
}

interface ScannedDir {
  readonly files: readonly DirFileEntry[];
  readonly symlinks: number;
}

const nullMap = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

function globalLinksRoot(modules: string): string | undefined {
  const manifest = join(modules, '.modules.yaml');
  if (!existsSync(manifest)) return;
  const yaml = readFileSync(manifest, 'utf8');
  const store = /^storeDir: (.+)$/m.exec(yaml)?.[1];
  const virtual = /^virtualStoreDir: (.+)$/m.exec(yaml)?.[1];
  if (!store || !virtual) return;
  const links = resolve(modules, virtual);
  return links === resolve(modules, store, 'links') ? links : undefined;
}

function resolvePnpmDirName(linkPath: string, pnpmRootReal: string): string | null {
  try {
    const resolved = realpathSync(linkPath);
    const prefix = pnpmRootReal + sep;
    if (!resolved.startsWith(prefix)) return null;
    // Local snapshots are flat; global snapshots include scope/name/version/hash.
    const rest = resolved.slice(prefix.length);
    const boundary = rest.lastIndexOf(`${sep}node_modules${sep}`);
    return boundary > 0 ? rest.slice(0, boundary) : null;
  } catch {
    return null;
  }
}

function escapePkgDirPrefix(name: string, version: string): string {
  return `${name.replaceAll('/', '+')}@${version}`;
}

function mapSnapshotsToPnpmDirs(
  root: string,
  graph: LockGraphAnalysis,
  pnpmRoot: string,
  availableDirs: ReadonlySet<string> | undefined,
): Readonly<Record<string, string>> {
  const pnpmRootReal = realpathSync(pnpmRoot);

  const mapped = nullMap<string>();
  const queue: string[] = [];

  for (const r of graph.rootOwners) {
    const baseDir = r.importer === '.' ? root : join(root, r.importer);
    const linkPath = join(baseDir, 'node_modules', r.name);
    const pdir = resolvePnpmDirName(linkPath, pnpmRootReal);
    if (
      pdir &&
      (!availableDirs || availableDirs.has(pdir)) &&
      !Object.hasOwn(mapped, r.snapshotKey)
    ) {
      mapped[r.snapshotKey] = pdir;
      queue.push(r.snapshotKey);
    }
  }

  const visited = new Set<string>();
  while (queue.length > 0) {
    const snapKey = queue.shift() as string;
    if (visited.has(snapKey)) continue;
    visited.add(snapKey);
    const parentDir = mapped[snapKey];
    const node = graph.snapshots[snapKey];
    if (!parentDir || !node) continue;

    for (const edge of node.edges) {
      const target = edge.targetSnapshotKey;
      if (!target) continue;
      if (Object.hasOwn(mapped, target)) {
        if (!visited.has(target)) queue.push(target);
        continue;
      }
      const depLink = join(pnpmRoot, parentDir, 'node_modules', edge.name);
      let childDir = resolvePnpmDirName(depLink, pnpmRootReal);
      if (!childDir) {
        const parsed = splitSnapshotKey(target);
        const exact = escapePkgDirPrefix(parsed.name, parsed.version);
        if (!parsed.peerSuffix && availableDirs?.has(exact)) {
          childDir = exact;
        }
      }
      if (childDir && (!availableDirs || availableDirs.has(childDir))) {
        mapped[target] = childDir;
        queue.push(target);
      }
    }
  }

  return mapped;
}

function scanPnpmPackageDir(pnpmRoot: string, dirName: string): ScannedDir {
  const base = join(pnpmRoot, dirName, 'node_modules');
  const files: DirFileEntry[] = [];
  let symlinks = 0;

  if (!existsSync(base)) return { files, symlinks };

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        symlinks++;
        continue;
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        files.push({
          inodeId: `${st.dev}:${st.ino}`,
          size: st.size,
          allocated: (st.blocks ?? 0) * 512,
          nlink: st.nlink,
        });
      }
    }
  };

  walk(base);
  return { files, symlinks };
}

function summarizeScannedDirs(dirs: readonly ScannedDir[]): DiskTotals {
  const uniqueInodes = new Map<
    string,
    { size: number; allocated: number; nlink: number; refsInSet: number }
  >();
  let symlinks = 0;

  for (const d of dirs) {
    symlinks += d.symlinks;
    for (const f of d.files) {
      const existing = uniqueInodes.get(f.inodeId);
      if (existing) {
        existing.refsInSet++;
        if (f.nlink > existing.nlink) existing.nlink = f.nlink;
      } else {
        uniqueInodes.set(f.inodeId, {
          size: f.size,
          allocated: f.allocated,
          nlink: f.nlink,
          refsInSet: 1,
        });
      }
    }
  }

  let files = 0;
  let logicalBytes = 0;
  let allocatedBytes = 0;
  let reclaimableHostBytes = 0;
  let hardlinkedSharedBytes = 0;

  for (const info of uniqueInodes.values()) {
    files++;
    logicalBytes += info.size;
    allocatedBytes += info.allocated;
    const diskBytes = info.allocated > 0 ? info.allocated : info.size;
    // If every hardlink to this inode lives inside this measured set, deleting the set reclaims it.
    if (info.nlink <= info.refsInSet) reclaimableHostBytes += diskBytes;
    else hardlinkedSharedBytes += diskBytes;
  }

  return {
    files,
    symlinks,
    logicalBytes,
    allocatedBytes,
    reclaimableHostBytes,
    hardlinkedSharedBytes,
  };
}

export function measureSnapshotSubset(
  snapshotKeys: readonly string[],
  snapshotStats: Readonly<Record<string, SnapshotDiskStats>>,
  dirScansByPnpmDir: Readonly<Record<string, ScannedDir>>,
): DiskTotals {
  const seenDirs = new Set<string>();
  const dirs: ScannedDir[] = [];
  for (const key of snapshotKeys) {
    const st = snapshotStats[key];
    if (!st || seenDirs.has(st.pnpmDir)) continue;
    seenDirs.add(st.pnpmDir);
    const scanned = dirScansByPnpmDir[st.pnpmDir];
    if (scanned) dirs.push(scanned);
  }
  return summarizeScannedDirs(dirs);
}

function scanBundledWsInDir(
  pnpmRoot: string,
  dirName: string,
  snapshotKey: string,
): { readonly hits: readonly BundledRegistryHit[]; readonly wsPatched: boolean } {
  const pkgName = splitSnapshotKey(snapshotKey).name;
  const base = join(pnpmRoot, dirName, 'node_modules');
  const hits: BundledRegistryHit[] = [];
  const seenInodes = new Set<string>();
  let wsPatched = false;
  if (!existsSync(base)) return { hits, wsPatched };

  const walk = (dir: string, relBase: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full, rel);
      } else if (st.isFile() && /\.(?:js|mjs|cjs)$/.test(entry.name)) {
        const inodeId = `${st.dev}:${st.ino}`;
        if (seenInodes.has(inodeId)) continue;
        seenInodes.add(inodeId);
        const text = readFileSync(full, 'utf8');
        if (pkgName === 'ws') {
          if (text.includes('maxPendingAutoPongs')) wsPatched = true;
          continue;
        }
        if (
          text.includes('Invalid WebSocket frame') ||
          text.includes('before the connection was established')
        ) {
          hits.push({
            snapshotKey,
            packageName: pkgName,
            bundledPackage: 'ws',
            relativeFile: rel,
            fileBytes: st.size,
            patched: text.includes('maxPendingAutoPongs'),
            advisory: 'GHSA-37g9-w4hg-h9qr',
            issueRef: '#5347',
          });
        }
      }
    }
  };

  walk(base, '');
  return { hits, wsPatched };
}

export function measureInstallDisk(
  root: string,
  graph: LockGraphAnalysis,
): {
  readonly disk: DiskMeasurement;
  readonly dirScansByPnpmDir: Readonly<Record<string, ScannedDir>>;
} {
  const nmRoot = join(root, 'node_modules');
  const globalRoot = globalLinksRoot(nmRoot);
  const pnpmRoot = globalRoot ?? join(nmRoot, '.pnpm');
  if (!existsSync(nmRoot) || !existsSync(pnpmRoot)) {
    throw new Error(
      `Missing pnpm virtual store at ${pnpmRoot}. Run pnpm install --frozen-lockfile before running dependency-inventory.`,
    );
  }

  // Never enumerate the shared store: unlinked entries may belong to other projects.
  const availableDirs = globalRoot
    ? undefined
    : new Set(
        readdirSync(pnpmRoot, { withFileTypes: true })
          .filter((e) => e.isDirectory() && e.name !== 'node_modules')
          .map((e) => e.name),
      );
  const snapshotToPnpmDir = mapSnapshotsToPnpmDirs(root, graph, pnpmRoot, availableDirs);
  const dirScansByPnpmDir = nullMap<ScannedDir>();
  const snapshotStats = nullMap<SnapshotDiskStats>();
  const activeDirs = new Set<string>();
  const bundledWsHits: BundledRegistryHit[] = [];
  let standaloneWsPatched = false;

  for (const [snapKey, pdir] of Object.entries(snapshotToPnpmDir).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    activeDirs.add(pdir);
    if (!Object.hasOwn(dirScansByPnpmDir, pdir)) {
      dirScansByPnpmDir[pdir] = scanPnpmPackageDir(pnpmRoot, pdir);
      const wsScan = scanBundledWsInDir(pnpmRoot, pdir, snapKey);
      bundledWsHits.push(...wsScan.hits);
      if (wsScan.wsPatched) standaloneWsPatched = true;
    }
    const scanned = dirScansByPnpmDir[pdir] as ScannedDir;
    const summary = summarizeScannedDirs([scanned]);
    snapshotStats[snapKey] = {
      snapshotKey: snapKey,
      pnpmDir: pdir,
      ...summary,
    };
  }

  const staleStoreDirs = [...(availableDirs ?? [])].filter((d) => !activeDirs.has(d)).sort();
  const staleScans = staleStoreDirs.map((d) => scanPnpmPackageDir(pnpmRoot, d));
  const staleTotals = summarizeScannedDirs(staleScans);

  const activeDirScans = [...activeDirs].sort().map((d) => dirScansByPnpmDir[d] as ScannedDir);
  const totalActiveStore = summarizeScannedDirs(activeDirScans);

  const allKeys = Object.keys(graph.snapshots).sort();
  let unmappedOptionalCount = 0;
  const unmappedNonOptionalKeys: string[] = [];
  for (const key of allKeys) {
    if (Object.hasOwn(snapshotToPnpmDir, key)) continue;
    if (graph.snapshots[key]?.optional) unmappedOptionalCount++;
    else unmappedNonOptionalKeys.push(key);
  }

  bundledWsHits.sort((a, b) =>
    `${a.snapshotKey}:${a.relativeFile}`.localeCompare(`${b.snapshotKey}:${b.relativeFile}`),
  );

  return {
    disk: {
      linkPolicy: {
        symlinks: 'lstatSync only; symlinks are not dereferenced and add 0 payload bytes',
        hardlinks: 'deduplicated once per (dev,ino) inode within every measured set',
        logicalVsReclaimable:
          'logicalBytes sums unique stat.size; reclaimableHostBytes counts unique stat.blocks*512 where all hardlinks (nlink<=refsInSet) live inside the measured set',
      },
      snapshotToPnpmDir,
      snapshotStats,
      mappedSnapshotCount: Object.keys(snapshotToPnpmDir).length,
      presentSnapshotCount: activeDirs.size,
      unmappedOptionalCount,
      unmappedNonOptionalKeys,
      totalActiveStore,
      staleStoreDirCount: staleStoreDirs.length,
      staleStoreBytes: staleTotals.logicalBytes,
      staleStoreDirs,
      bundledWsHits,
      standaloneWsPatched,
    },
    dirScansByPnpmDir,
  };
}
