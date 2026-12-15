// Repository `.wasm` importer graph, thread-realm fan-out, and memory residency scanner (#5376).
// Layer 8: Node built-ins only (zero `@arcward/*` workspace imports).
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { REPO_ROOT } from '../discover.ts';
import { type DistBundleAuditReport, scanBuiltDistWasmDuplication } from './dist-scanner.ts';
import {
  buildWorkspaceEntryMap,
  collectRealmSeeds,
  emptyParsedFileLinks,
  isTransientFsError,
  type ParsedFileLinks,
  parseFileLinks,
  toPosix,
  WORLDGEN_WORKER_POOL_SIZE,
  walkRepoFiles,
} from './import-graph.ts';
import {
  inspectWasmBinary,
  type JsColdCostProfile,
  profileJsModuleLifecycle,
  profileWasmColdCost,
  type WasmBinaryInspection,
  type WasmColdCostProfile,
} from './lifecycle.ts';

export { WORLDGEN_WORKER_POOL_SIZE };

export type WasmResidencyClass =
  | 'eager-boot-resident'
  | 'lazy-resident'
  | 'ephemeral'
  | 'demo-only';

export type RuntimeThreadRealm =
  | 'main'
  | 'worldgen'
  | 'sim'
  | 'render'
  | 'audio-worklet'
  | 'collector';

export interface ScannedWasmLifecycleEntry {
  readonly wasmPath: string;
  readonly watPath: string | null;
  readonly bytesTsPath: string | null;
  readonly packageName: string;
  readonly binary: WasmBinaryInspection;
  readonly coldCost: WasmColdCostProfile;
  readonly jsPairedCost: JsColdCostProfile | null;
  readonly importerPaths: readonly string[];
  readonly residencyClass: WasmResidencyClass;
  readonly threadRealms: readonly RuntimeThreadRealm[];
  readonly threadFanOut: number;
  readonly mobileThreadFanOut: number;
  readonly estimatedResidentRamBytes: number;
  readonly estimatedMobileResidentRamBytes: number;
  readonly ramToCodeRatio: number;
  readonly distOccurrences: number;
}

export interface RepoWasmLifecycleReport {
  readonly generatedAt: string;
  readonly repoRoot: string;
  readonly totalWasmModules: number;
  readonly totalRawWasmBytes: number;
  readonly totalGzipWasmBytes: number;
  readonly totalEstimatedResidentRamBytes: number;
  readonly totalEstimatedMobileResidentRamBytes: number;
  readonly totalColdBootMs: number;
  readonly unboundedMemoryCount: number;
  readonly fixedWidthSimdCount: number;
  readonly relaxedSimdViolationCount: number;
  readonly distAudit: DistBundleAuditReport;
  readonly byResidency: Readonly<Record<WasmResidencyClass, number>>;
  readonly byRealm: Readonly<Record<RuntimeThreadRealm, number>>;
  readonly modules: readonly ScannedWasmLifecycleEntry[];
}

interface ReachInfo {
  eager: boolean;
  lazy: boolean;
  ephemeral: boolean;
  workers: number;
}

function buildFileReachability(
  repoRoot: string,
  tsFiles: readonly string[],
  getParsed: (abs: string) => ParsedFileLinks,
): Map<string, Map<RuntimeThreadRealm, ReachInfo>> {
  const fileReach = new Map<string, Map<RuntimeThreadRealm, ReachInfo>>();
  const exportsSymbolCache = new Map<string, boolean>();
  const exportsSymbol = (abs: string, sym: string, visiting = new Set<string>()): boolean => {
    const key = `${abs}::${sym}`;
    const cached = exportsSymbolCache.get(key);
    if (cached !== undefined) return cached;
    if (visiting.has(key)) return false;
    visiting.add(key);
    const l = getParsed(abs);
    let found = l.definedExports.has(sym) || l.reexports.has(sym);
    if (!found) {
      for (const r of l.reexports.get('*') ?? []) {
        if (exportsSymbol(r.target, sym, visiting)) {
          found = true;
          break;
        }
      }
    }
    exportsSymbolCache.set(key, found);
    return found;
  };

  for (const seed of collectRealmSeeds(repoRoot, tsFiles)) {
    const startAbs = join(repoRoot, seed.entryRel);
    if (!existsSync(startAbs)) continue;
    const queue: { abs: string; mode: 'eager' | 'lazy' | 'ephemeral'; sym: string | '*' }[] = [
      { abs: startAbs, mode: seed.mode, sym: '*' },
    ];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item) continue;
      const visitKey = `${item.abs}::${item.mode}::${item.sym}`;
      if (seen.has(visitKey)) continue;
      seen.add(visitKey);

      const links = getParsed(item.abs);
      if (item.sym !== '*' && !exportsSymbol(item.abs, item.sym)) continue;

      let realmMap = fileReach.get(item.abs);
      if (!realmMap) {
        realmMap = new Map();
        fileReach.set(item.abs, realmMap);
      }
      const prev = realmMap.get(seed.realm) ?? {
        eager: false,
        lazy: false,
        ephemeral: false,
        workers: 0,
      };
      realmMap.set(seed.realm, {
        eager: prev.eager || item.mode === 'eager',
        lazy: prev.lazy || item.mode === 'lazy',
        ephemeral: prev.ephemeral || item.mode === 'ephemeral',
        workers: Math.max(prev.workers, seed.workers),
      });

      const isBarrel = item.abs.endsWith('/index.ts') || item.abs.endsWith('/public.ts');
      const pushStatic = (): void => {
        for (const [t, syms] of links.staticEdges) {
          for (const s of syms === '*' ? ['*'] : syms) {
            queue.push({ abs: t, mode: item.mode, sym: s });
          }
        }
      };
      if (isBarrel && item.sym !== '*') {
        if (links.definedExports.has(item.sym)) pushStatic();
        for (const r of links.reexports.get(item.sym) ?? []) {
          for (const s of r.names === '*' ? ['*'] : r.names) {
            queue.push({ abs: r.target, mode: item.mode, sym: s });
          }
        }
        for (const r of links.reexports.get('*') ?? []) {
          queue.push({ abs: r.target, mode: item.mode, sym: item.sym });
        }
      } else {
        pushStatic();
        for (const list of links.reexports.values()) {
          for (const r of list) {
            for (const s of r.names === '*' ? ['*'] : r.names) {
              queue.push({ abs: r.target, mode: item.mode, sym: s });
            }
          }
        }
      }
      for (const dyn of links.dynamicTargets) {
        queue.push({ abs: dyn, mode: item.mode === 'ephemeral' ? 'ephemeral' : 'lazy', sym: '*' });
      }
    }
  }
  return fileReach;
}

/**
 * Scans all repo `.wasm` binaries, inspects WASM sections, times cold V8 startup + paired
 * `bytes*.ts` JS parse costs, and traces multi-thread residency across `apps/` & `packages/`.
 */
export function scanRepoWasmLifecycle(opts?: {
  readonly repoRoot?: string;
  readonly distDir?: string;
  readonly samples?: number;
  readonly timestamp?: string;
}): RepoWasmLifecycleReport {
  const repoRoot = opts?.repoRoot ?? REPO_ROOT;
  const samples = Math.max(1, opts?.samples ?? 3);
  const wasmAbs: string[] = [];
  const tsFiles: string[] = [];
  const walkWasm = (n: string): boolean => n.endsWith('.wasm');
  const walkTs = (n: string): boolean =>
    (n.endsWith('.ts') || n.endsWith('.mts')) &&
    !n.endsWith('.test.ts') &&
    !n.endsWith('.bench.ts') &&
    !n.endsWith('.d.ts');
  for (const dir of ['packages', 'apps']) {
    walkRepoFiles(join(repoRoot, dir), walkWasm, wasmAbs, { skipFixtures: true });
    walkRepoFiles(join(repoRoot, dir), walkTs, tsFiles, { skipFixtures: true });
  }
  wasmAbs.sort();

  const pkgMap = buildWorkspaceEntryMap(repoRoot);
  const parsedCache = new Map<string, ParsedFileLinks>();
  const getParsed = (abs: string): ParsedFileLinks => {
    let hit = parsedCache.get(abs);
    if (!hit) {
      try {
        hit = parseFileLinks(abs, pkgMap);
      } catch (err) {
        if (isTransientFsError(err)) hit = emptyParsedFileLinks();
        else throw err;
      }
      parsedCache.set(abs, hit);
    }
    return hit;
  };

  const bytesContents = new Map<string, { rel: string; text: string; joined: string }>();
  for (const bf of tsFiles.filter((f) => /bytes(?:-[^/]+)?\.ts$/.test(toPosix(f)))) {
    try {
      const text = readFileSync(bf, 'utf8');
      bytesContents.set(bf, {
        rel: toPosix(relative(repoRoot, bf)),
        text,
        // Collapse multi-line `'...' +\n  '...'` literal joins without touching base64 `+`.
        joined: text.replace(/['"`]\s*\+\s*['"`]/g, ''),
      });
    } catch (err) {
      if (!isTransientFsError(err)) throw err;
    }
  }

  const fileReach = buildFileReachability(repoRoot, tsFiles, getParsed);
  const reverseImporters = new Map<string, string[]>();
  for (const abs of tsFiles) {
    const links = getParsed(abs);
    for (const target of [...links.staticEdges.keys(), ...links.dynamicTargets]) {
      const list = reverseImporters.get(target) ?? [];
      list.push(abs);
      reverseImporters.set(target, list);
    }
  }

  const byResidency: Record<WasmResidencyClass, number> = {
    'eager-boot-resident': 0,
    'lazy-resident': 0,
    ephemeral: 0,
    'demo-only': 0,
  };
  const byRealm: Record<RuntimeThreadRealm, number> = {
    main: 0,
    worldgen: 0,
    sim: 0,
    render: 0,
    'audio-worklet': 0,
    collector: 0,
  };

  let totalRawWasmBytes = 0;
  let totalGzipWasmBytes = 0;
  let totalEstimatedResidentRamBytes = 0;
  let totalEstimatedMobileResidentRamBytes = 0;
  let totalColdBootMs = 0;
  let unboundedMemoryCount = 0;
  let fixedWidthSimdCount = 0;
  let relaxedSimdViolationCount = 0;
  const wasmPathBySha = new Map<string, string>();
  const modules: Omit<ScannedWasmLifecycleEntry, 'distOccurrences'>[] = [];

  for (const absWasm of wasmAbs) {
    const wasmPath = toPosix(relative(repoRoot, absWasm));
    const packageName = wasmPath.match(/^((?:packages|apps)\/[^/]+)/)?.[1] ?? 'root';
    const absWat = absWasm.replace(/\.wasm$/, '.wat');
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = new Uint8Array(readFileSync(absWasm));
    } catch (err) {
      if (isTransientFsError(err)) continue;
      throw err;
    }
    const binary = inspectWasmBinary(bytes);
    const coldCost = profileWasmColdCost(bytes, { samples });

    const fullB64 = Buffer.from(bytes).toString('base64');
    const sigHead = fullB64.slice(8, 64);
    const sigTail = fullB64.slice(-24);
    let bytesAbs: string | null = null;
    for (const [bf, info] of bytesContents) {
      if (
        info.rel.startsWith(`${packageName}/`) &&
        sigHead.length >= 12 &&
        info.joined.includes(sigHead) &&
        info.joined.includes(sigTail)
      ) {
        bytesAbs = bf;
        break;
      }
    }
    const bytesTsPath = bytesAbs ? toPosix(relative(repoRoot, bytesAbs)) : null;
    const jsPairedCost = bytesAbs
      ? profileJsModuleLifecycle({
          code: bytesContents.get(bytesAbs)?.text ?? '',
          filename: bytesAbs,
          samples,
        })
      : null;

    const importerAbs = bytesAbs ? (reverseImporters.get(bytesAbs) ?? []) : [];
    const importerPaths = importerAbs.map((p) => toPosix(relative(repoRoot, p))).sort();
    const reach = new Map<RuntimeThreadRealm, ReachInfo>();
    for (const target of [bytesAbs, ...importerAbs].filter((x): x is string => Boolean(x))) {
      const rMap = fileReach.get(target);
      if (!rMap) continue;
      for (const [realm, info] of rMap) {
        const prev = reach.get(realm) ?? {
          eager: false,
          lazy: false,
          ephemeral: false,
          workers: 0,
        };
        reach.set(realm, {
          eager: prev.eager || info.eager,
          lazy: prev.lazy || info.lazy,
          ephemeral: prev.ephemeral || info.ephemeral,
          workers: Math.max(prev.workers, info.workers),
        });
      }
    }

    const threadRealms = [...reach.keys()].sort();
    let threadFanOut = 0;
    let mobileThreadFanOut = 0;
    let hasEager = false;
    let hasLazy = false;
    let hasEphemeral = false;
    for (const [realm, info] of reach) {
      threadFanOut += info.workers;
      mobileThreadFanOut += realm === 'worldgen' ? 1 : info.workers;
      byRealm[realm]++;
      hasEager ||= info.eager;
      hasLazy ||= info.lazy;
      hasEphemeral ||= info.ephemeral;
    }

    const residencyClass: WasmResidencyClass =
      threadRealms.length === 0
        ? 'demo-only'
        : hasEager
          ? 'eager-boot-resident'
          : hasLazy
            ? 'lazy-resident'
            : hasEphemeral
              ? 'ephemeral'
              : 'demo-only';
    const estimatedResidentRamBytes = binary.memory.initialBytes * threadFanOut;
    const estimatedMobileResidentRamBytes = binary.memory.initialBytes * mobileThreadFanOut;
    const ramToCodeRatio =
      binary.byteLength > 0 ? Math.round(estimatedResidentRamBytes / binary.byteLength) : 0;

    byResidency[residencyClass]++;
    totalRawWasmBytes += binary.byteLength;
    totalGzipWasmBytes += binary.gzipBytes;
    totalEstimatedResidentRamBytes += estimatedResidentRamBytes;
    totalEstimatedMobileResidentRamBytes += estimatedMobileResidentRamBytes;
    totalColdBootMs += coldCost.totalMs * Math.max(1, threadFanOut);
    if (binary.unboundedMemory) unboundedMemoryCount++;
    if (binary.simdTier === 'fixed-width-v128') fixedWidthSimdCount++;
    if (binary.relaxedSimdOpcodes.length > 0) relaxedSimdViolationCount++;
    wasmPathBySha.set(binary.sha256, wasmPath);

    modules.push({
      wasmPath,
      watPath: existsSync(absWat) ? toPosix(relative(repoRoot, absWat)) : null,
      bytesTsPath,
      packageName,
      binary,
      coldCost,
      jsPairedCost,
      importerPaths,
      residencyClass,
      threadRealms,
      threadFanOut,
      mobileThreadFanOut,
      estimatedResidentRamBytes,
      estimatedMobileResidentRamBytes,
      ramToCodeRatio,
    });
  }

  const distAudit = scanBuiltDistWasmDuplication({
    repoRoot,
    ...(opts?.distDir ? { distDir: opts.distDir } : {}),
    wasmPathBySha256: wasmPathBySha,
    samples: 1,
  });
  const occBySha = new Map(distAudit.duplicates.map((d) => [d.sha256, d.occurrences]));

  return {
    generatedAt: opts?.timestamp ?? new Date().toISOString(),
    repoRoot: '.',
    totalWasmModules: modules.length,
    totalRawWasmBytes,
    totalGzipWasmBytes,
    totalEstimatedResidentRamBytes,
    totalEstimatedMobileResidentRamBytes,
    totalColdBootMs,
    unboundedMemoryCount,
    fixedWidthSimdCount,
    relaxedSimdViolationCount,
    distAudit,
    byResidency,
    byRealm,
    modules: modules.map((m) => ({
      ...m,
      distOccurrences: occBySha.get(m.binary.sha256) ?? 0,
    })),
  };
}
