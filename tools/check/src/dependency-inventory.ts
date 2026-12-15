// Zero-dependency read-only dependency savings & host-storage inventory (#6501).
// Usage: node tools/check/src/dependency-inventory.ts [--json] [--root=<path>]
import { basename, resolve } from 'node:path';
import type { DiskTotals } from './dependency-inventory-disk.ts';
import { measureInstallDisk, measureSnapshotSubset } from './dependency-inventory-disk.ts';
import type { LockGraphAnalysis } from './dependency-inventory-lock.ts';
import { analyzeLockGraph, simulateGroupRemoval } from './dependency-inventory-lock.ts';

type CandidateClassification = 'keep' | 'remove' | 'investigate';

interface RootInventoryReport {
  readonly rootId: string;
  readonly importer: string;
  readonly section: string;
  readonly name: string;
  readonly specifier: string;
  readonly pinnedVersion: string;
  readonly totalSnapshots: number;
  readonly exclusiveSnapshots: number;
  readonly sharedSnapshots: number;
  readonly optionalSnapshots: number;
  readonly exclusiveNonOptionalSnapshots: number;
  readonly totalDisk: DiskTotals;
  readonly exclusiveDisk: DiskTotals;
}

interface RemovalCandidateReport {
  readonly id: string;
  readonly dropRoots: readonly string[];
  readonly kind: 'single-root' | 'chain-group';
  readonly classification: CandidateClassification;
  readonly estimatedRemovableSnapshots: number;
  readonly estimatedRemovableNonOptionalSnapshots: number;
  readonly retainedSharedSnapshots: number;
  readonly removableDisk: DiskTotals;
  readonly blockedBy: readonly string[];
  readonly rollbackPath: string;
  readonly rationale: string;
}

interface DependencyInventoryReport {
  readonly rootLabel: string;
  readonly workspacePackageCount: number;
  readonly lockGraph: {
    readonly rootOwnerCount: number;
    readonly packageKeysCount: number;
    readonly snapshotCount: number;
    readonly nonOptionalSnapshotCount: number;
    readonly optionalSnapshotCount: number;
    readonly unresolvedEdgeCount: number;
    readonly unresolvedEdges: LockGraphAnalysis['unresolvedEdges'];
  };
  readonly hostDisk: {
    readonly linkPolicy: {
      readonly symlinks: string;
      readonly hardlinks: string;
      readonly logicalVsReclaimable: string;
    };
    readonly mappedSnapshotCount: number;
    readonly presentSnapshotCount: number;
    readonly unmappedOptionalCount: number;
    readonly unmappedNonOptionalKeys: readonly string[];
    readonly totalActiveStore: DiskTotals;
    readonly staleStoreDirCount: number;
    readonly staleStoreBytes: number;
    readonly staleStoreDirs: readonly string[];
  };
  readonly rootOwners: readonly RootInventoryReport[];
  readonly candidates: readonly RemovalCandidateReport[];
  readonly bundledInBinary: {
    readonly standaloneWsPatched: boolean;
    readonly unpatchedCount: number;
    readonly hits: ReturnType<typeof measureInstallDisk>['disk']['bundledWsHits'];
  };
}

const DEFAULT_KEEP_RATIONALES: Readonly<
  Record<string, { classification: CandidateClassification; rationale: string }>
> = {
  wrangler: {
    classification: 'keep',
    rationale:
      'Largest exclusive footprint (workerd, miniflare, sharp), required by apps/collector dev/test/deploy and pnpm logs; investigate splitting root dev checks from collector local runtime.',
  },
  '@biomejs/biome': {
    classification: 'keep',
    rationale:
      'Mandatory pnpm lint formatter/linter binary across all 30 workspace packages with 0 JS transitives.',
  },
  typescript: {
    classification: 'keep',
    rationale: 'Mandatory typecheck compiler binary across all 30 workspace packages.',
  },
  '@webgpu/types': {
    classification: 'keep',
    rationale:
      'Tiny (0.12 MiB) type definition package required for WebGPU typecheck in packages/render and apps/web.',
  },
  '@vitest/browser': {
    classification: 'keep',
    rationale:
      'Negative single-removal example: dropping @vitest/browser alone removes 0 snapshots because @vitest/browser-playwright still pulls it.',
  },
  playwright: {
    classification: 'keep',
    rationale:
      'Negative single-removal example: dropping playwright alone removes 0 snapshots while @vitest/browser-playwright declares it; used by bench/trace/csp checks.',
  },
  '@vitest/browser-playwright': {
    classification: 'investigate',
    rationale:
      'Direct owner of browser test runner; dropping it alongside @vitest/browser lets vitest re-resolve without browser optional peers (Design 73 §6.2 CDP RFC).',
  },
  vitest: {
    classification: 'investigate',
    rationale:
      'Shares mutual peer cycle with @vitest/browser-playwright in static lock graph; full Design 73 §6 Tier 3 migration to node:test + CDP frees the entire vitest/playwright/vite chain.',
  },
  vite: {
    classification: 'keep',
    rationale: 'Required by apps/web build and dev server; shared with vitest in lock graph.',
  },
  '@types/node': {
    classification: 'keep',
    rationale:
      'Required by Node/collector/tooling TypeScript checks; shared by vite, vitest, and wrangler.',
  },
};

function classifySingleRoot(
  rootId: string,
  exclusiveSnapshots: number,
  sharedOwners: readonly string[],
): { classification: CandidateClassification; rationale: string } {
  const preset = DEFAULT_KEEP_RATIONALES[rootId];
  if (preset) return preset;
  if (exclusiveSnapshots === 0 && sharedOwners.length > 0) {
    return {
      classification: 'investigate',
      rationale: `Remains installed via shared owners (${sharedOwners.join(', ')}) if dropped alone.`,
    };
  }
  return {
    classification: 'investigate',
    rationale: 'Evaluate coverage and build impact in an isolated install before removing.',
  };
}

export function buildDependencyInventory(root: string): DependencyInventoryReport {
  const graph = analyzeLockGraph(root);
  const { disk, dirScansByPnpmDir } = measureInstallDisk(root, graph);

  const rootOwners: RootInventoryReport[] = graph.rootOwners.map((r) => ({
    rootId: r.rootId,
    importer: r.importer,
    section: r.section,
    name: r.name,
    specifier: r.specifier,
    pinnedVersion: r.pinnedVersion,
    totalSnapshots: r.totalSnapshots,
    exclusiveSnapshots: r.exclusiveSnapshots,
    sharedSnapshots: r.sharedSnapshots,
    optionalSnapshots: r.optionalSnapshots,
    exclusiveNonOptionalSnapshots: r.exclusiveNonOptionalSnapshots,
    totalDisk: measureSnapshotSubset(r.reachableKeys, disk.snapshotStats, dirScansByPnpmDir),
    exclusiveDisk: measureSnapshotSubset(r.exclusiveKeys, disk.snapshotStats, dirScansByPnpmDir),
  }));

  const candidates: RemovalCandidateReport[] = [];

  for (const r of rootOwners) {
    const blockingOwners = new Set<string>();
    const rawRoot = graph.rootOwners.find((x) => x.rootId === r.rootId);
    for (const k of rawRoot?.reachableKeys ?? []) {
      for (const owner of graph.snapshotOwners[k] ?? []) {
        if (owner !== r.rootId) blockingOwners.add(owner);
      }
    }
    const blockedBy = [...blockingOwners].sort();
    const meta = classifySingleRoot(r.rootId, r.exclusiveSnapshots, blockedBy);
    candidates.push({
      id: `single:${r.rootId}`,
      dropRoots: [r.rootId],
      kind: 'single-root',
      classification: meta.classification,
      estimatedRemovableSnapshots: r.exclusiveSnapshots,
      estimatedRemovableNonOptionalSnapshots: r.exclusiveNonOptionalSnapshots,
      retainedSharedSnapshots: r.sharedSnapshots,
      removableDisk: r.exclusiveDisk,
      blockedBy,
      rollbackPath: `Restore "${r.name}": "${r.pinnedVersion}" in ${r.importer === '.' ? 'package.json' : `${r.importer}/package.json`} and run pnpm install --frozen-lockfile.`,
      rationale: meta.rationale,
    });
  }

  const rootIds = new Set(rootOwners.map((r) => r.rootId));
  const groupScenarios: readonly {
    id: string;
    roots: readonly string[];
    classification: CandidateClassification;
    rationale: string;
  }[] = [
    {
      id: 'group:vitest-browser-chain',
      roots: ['@vitest/browser', '@vitest/browser-playwright', 'playwright'],
      classification: 'investigate',
      rationale:
        'Browser runner sub-chain (Design 73 §6.2 CDP RFC). Static graph retains transitive edges through vitest optional peer until vitest re-resolves in a fresh install.',
    },
    {
      id: 'group:vitest-and-browser-stack',
      roots: ['vitest', '@vitest/browser', '@vitest/browser-playwright', 'playwright'],
      classification: 'investigate',
      rationale:
        'Full Vitest + Playwright test stack (Design 73 §6 Tier 3 RFC). Frees playwright-core/vitest/magic-string/chai and removes bundled ws in vitest + playwright-core (#5347).',
    },
    {
      id: 'group:vitest-playwright-and-vite',
      roots: ['vitest', '@vitest/browser', '@vitest/browser-playwright', 'playwright', 'vite'],
      classification: 'investigate',
      rationale:
        'Test stack plus Vite bundler; unblocks removing vite, rolldown, esbuild, and postcss once web build/dev has an alternative (not recommended today).',
    },
  ];

  for (const g of groupScenarios) {
    if (!g.roots.every((r) => rootIds.has(r))) continue;
    const sim = simulateGroupRemoval(graph, g.roots);
    const dropSet = new Set(g.roots);
    const blockingOwners = new Set<string>();
    for (const k of sim.retainedSharedSnapshots) {
      for (const owner of graph.snapshotOwners[k] ?? []) {
        if (!dropSet.has(owner)) blockingOwners.add(owner);
      }
    }
    candidates.push({
      id: g.id,
      dropRoots: sim.dropRoots,
      kind: 'chain-group',
      classification: g.classification,
      estimatedRemovableSnapshots: sim.removedSnapshots.length,
      estimatedRemovableNonOptionalSnapshots: sim.removedNonOptionalSnapshots.length,
      retainedSharedSnapshots: sim.retainedSharedSnapshots.length,
      removableDisk: measureSnapshotSubset(
        sim.removedSnapshots,
        disk.snapshotStats,
        dirScansByPnpmDir,
      ),
      blockedBy: [...blockingOwners].sort(),
      rollbackPath: `Restore ${g.roots.join(', ')} in package.json and run pnpm install --frozen-lockfile.`,
      rationale: g.rationale,
    });
  }

  candidates.sort((a, b) => {
    const byteDiff = b.removableDisk.logicalBytes - a.removableDisk.logicalBytes;
    if (byteDiff !== 0) return byteDiff;
    const snapDiff = b.estimatedRemovableSnapshots - a.estimatedRemovableSnapshots;
    if (snapDiff !== 0) return snapDiff;
    return a.id.localeCompare(b.id);
  });

  const unpatchedCount = disk.bundledWsHits.filter((h) => !h.patched).length;

  return {
    rootLabel: basename(root) || '.',
    workspacePackageCount: graph.workspacePackageCount,
    lockGraph: {
      rootOwnerCount: rootOwners.length,
      packageKeysCount: graph.packageKeysCount,
      snapshotCount: graph.snapshotCount,
      nonOptionalSnapshotCount: graph.nonOptionalSnapshotCount,
      optionalSnapshotCount: graph.optionalSnapshotCount,
      unresolvedEdgeCount: graph.unresolvedEdges.length,
      unresolvedEdges: graph.unresolvedEdges,
    },
    hostDisk: {
      linkPolicy: disk.linkPolicy,
      mappedSnapshotCount: disk.mappedSnapshotCount,
      presentSnapshotCount: disk.presentSnapshotCount,
      unmappedOptionalCount: disk.unmappedOptionalCount,
      unmappedNonOptionalKeys: disk.unmappedNonOptionalKeys,
      totalActiveStore: disk.totalActiveStore,
      staleStoreDirCount: disk.staleStoreDirCount,
      staleStoreBytes: disk.staleStoreBytes,
      staleStoreDirs: disk.staleStoreDirs,
    },
    rootOwners,
    candidates,
    bundledInBinary: {
      standaloneWsPatched: disk.standaloneWsPatched,
      unpatchedCount,
      hits: disk.bundledWsHits,
    },
  };
}

function fmtMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatInventoryText(report: DependencyInventoryReport): string {
  const lines: string[] = [];
  lines.push(
    `Arcward Dependency Savings Inventory (${report.rootLabel}, ${report.workspacePackageCount} workspace packages)`,
  );
  lines.push(
    `Lock graph: ${report.lockGraph.rootOwnerCount} root owners, ${report.lockGraph.snapshotCount} snapshots (${report.lockGraph.nonOptionalSnapshotCount} non-optional, ${report.lockGraph.optionalSnapshotCount} optional), ${report.lockGraph.unresolvedEdgeCount} unresolved edges`,
  );
  lines.push(
    `Host disk (.pnpm active): ${report.hostDisk.presentSnapshotCount} dirs, ${report.hostDisk.totalActiveStore.files} files, ${report.hostDisk.totalActiveStore.symlinks} symlinks, logical=${fmtMiB(report.hostDisk.totalActiveStore.logicalBytes)}, allocated=${fmtMiB(report.hostDisk.totalActiveStore.allocatedBytes)}, reclaimable=${fmtMiB(report.hostDisk.totalActiveStore.reclaimableHostBytes)}, hardlinked(ext)=${fmtMiB(report.hostDisk.totalActiveStore.hardlinkedSharedBytes)}`,
  );
  if (report.hostDisk.staleStoreDirCount > 0) {
    lines.push(
      `Stale unreferenced .pnpm dirs (excluded from root totals): ${report.hostDisk.staleStoreDirCount} dirs (${fmtMiB(report.hostDisk.staleStoreBytes)})`,
    );
  }
  lines.push('');
  lines.push('Root Owners:');
  for (const r of report.rootOwners) {
    lines.push(
      `  ${r.rootId.padEnd(28)} v=${r.pinnedVersion.padEnd(16)} total=${String(r.totalSnapshots).padStart(3)} excl=${String(r.exclusiveSnapshots).padStart(3)} shared=${String(r.sharedSnapshots).padStart(3)} totSize=${fmtMiB(r.totalDisk.logicalBytes).padStart(10)} exclSize=${fmtMiB(r.exclusiveDisk.logicalBytes).padStart(10)}`,
    );
  }
  lines.push('');
  lines.push('Ranked Removal Candidates:');
  for (const c of report.candidates) {
    lines.push(
      `  [${c.classification.toUpperCase()}] ${c.id.padEnd(32)} remSnaps=${String(c.estimatedRemovableSnapshots).padStart(3)} logical=${fmtMiB(c.removableDisk.logicalBytes).padStart(10)} reclaimable=${fmtMiB(c.removableDisk.reclaimableHostBytes).padStart(10)}`,
    );
  }
  lines.push('');
  lines.push(
    `Bundled ws (#5347 / GHSA-37g9-w4hg-h9qr): standalone ws patched=${report.bundledInBinary.standaloneWsPatched}, unpatched bundled copies=${report.bundledInBinary.unpatchedCount}`,
  );
  for (const hit of report.bundledInBinary.hits) {
    lines.push(
      `  - ${hit.snapshotKey}: ${hit.relativeFile} (${fmtMiB(hit.fileBytes)}, patched=${hit.patched}, ${hit.issueRef})`,
    );
  }
  return lines.join('\n');
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const rootArg = args.find((a) => a.startsWith('--root='));
  const targetRoot = rootArg
    ? resolve(rootArg.slice('--root='.length))
    : resolve(import.meta.dirname, '../../..');

  try {
    const report = buildDependencyInventory(targetRoot);
    console.log(asJson ? JSON.stringify(report, null, 2) : formatInventoryText(report));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
