// Zero-dependency pnpm-lock.yaml v9 dependency graph parser and per-root owner analyzer (#6501).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readWorkspace } from './workspace.ts';

type DepSection = 'dependencies' | 'devDependencies' | 'optionalDependencies';

interface ImporterDep {
  readonly importer: string;
  readonly section: DepSection;
  readonly name: string;
  readonly specifier: string;
  readonly version: string;
  readonly isLink: boolean;
  readonly targetSnapshotKey: string | null;
}

interface SnapshotEdge {
  readonly name: string;
  readonly rawRef: string;
  readonly section: 'dependencies' | 'optionalDependencies';
  readonly targetSnapshotKey: string | null;
}

interface SnapshotNode {
  readonly key: string;
  readonly name: string;
  readonly version: string;
  readonly peerSuffix: string;
  readonly optional: boolean;
  readonly edges: readonly SnapshotEdge[];
}

interface UnresolvedEdge {
  readonly source: string;
  readonly dependency: string;
  readonly rawRef: string;
  readonly expectedKey: string;
  readonly section: DepSection;
}

interface RootOwnerSummary {
  readonly rootId: string;
  readonly importer: string;
  readonly section: DepSection;
  readonly name: string;
  readonly specifier: string;
  readonly pinnedVersion: string;
  readonly snapshotKey: string;
  readonly totalSnapshots: number;
  readonly exclusiveSnapshots: number;
  readonly sharedSnapshots: number;
  readonly optionalSnapshots: number;
  readonly exclusiveNonOptionalSnapshots: number;
  readonly reachableKeys: readonly string[];
  readonly exclusiveKeys: readonly string[];
}

export interface LockGraphAnalysis {
  readonly workspacePackageCount: number;
  readonly workspacePackages: readonly string[];
  readonly rootOwners: readonly RootOwnerSummary[];
  readonly snapshots: Readonly<Record<string, SnapshotNode>>;
  readonly snapshotOwners: Readonly<Record<string, readonly string[]>>;
  readonly unresolvedEdges: readonly UnresolvedEdge[];
  readonly packageKeysCount: number;
  readonly snapshotCount: number;
  readonly nonOptionalSnapshotCount: number;
  readonly optionalSnapshotCount: number;
}

interface RemovalSimulation {
  readonly dropRoots: readonly string[];
  readonly removedSnapshots: readonly string[];
  readonly removedNonOptionalSnapshots: readonly string[];
  readonly removedOptionalSnapshots: readonly string[];
  readonly retainedSharedSnapshots: readonly string[];
}

const nullMap = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

function unquoteYaml(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s[0] === "'" && s[s.length - 1] === "'") {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return s;
}

function stripYamlComment(raw: string): string {
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote === "'") {
      if (ch === "'" && raw[i + 1] === "'") i++;
      else if (ch === "'") quote = null;
    } else if (quote === '"') {
      if (ch === '\\') i++;
      else if (ch === '"') quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '#' && (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

function splitMappingLine(content: string): [string, string] | null {
  let quote: "'" | '"' | null = null;
  let depth = 0;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (quote === "'") {
      if (ch === "'" && content[i + 1] === "'") i++;
      else if (ch === "'") quote = null;
    } else if (quote === '"') {
      if (ch === '\\') i++;
      else if (ch === '"') quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '[' || ch === '{') {
      depth++;
    } else if (ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
    } else if (ch === ':' && depth === 0) {
      const next = content[i + 1];
      if (next === undefined || next === ' ' || next === '\t') {
        return [unquoteYaml(content.slice(0, i)), content.slice(i + 1).trim()];
      }
    }
  }
  return null;
}

export function splitSnapshotKey(key: string): {
  readonly name: string;
  readonly version: string;
  readonly peerSuffix: string;
} {
  const start = key.startsWith('@') ? key.indexOf('/') + 1 : 0;
  const at = key.indexOf('@', start);
  if (at <= 0) return { name: key, version: '', peerSuffix: '' };
  const name = key.slice(0, at);
  const rest = key.slice(at + 1);
  const paren = rest.indexOf('(');
  if (paren < 0) return { name, version: rest, peerSuffix: '' };
  return { name, version: rest.slice(0, paren), peerSuffix: rest.slice(paren) };
}

function hasPkgVersionFormat(raw: string): boolean {
  const start = raw.startsWith('@') ? raw.indexOf('/') + 1 : 0;
  if (raw.startsWith('@') && start <= 0) return false;
  const at = raw.indexOf('@', start);
  return at > start && at < raw.length - 1;
}

function resolveSnapshotTarget(
  depName: string,
  rawRef: string,
  snapshots: Readonly<Record<string, SnapshotNode>>,
): { readonly targetKey: string | null; readonly expectedKey: string } {
  const cleaned = rawRef.startsWith('npm:') ? rawRef.slice(4) : rawRef;
  if (rawRef.startsWith('npm:')) {
    return {
      targetKey: Object.hasOwn(snapshots, cleaned) ? cleaned : null,
      expectedKey: cleaned,
    };
  }
  const direct = `${depName}@${rawRef}`;
  if (Object.hasOwn(snapshots, direct)) {
    return { targetKey: direct, expectedKey: direct };
  }
  if (hasPkgVersionFormat(rawRef) && Object.hasOwn(snapshots, rawRef)) {
    return { targetKey: rawRef, expectedKey: rawRef };
  }
  return { targetKey: null, expectedKey: direct };
}

interface RawSnapshotBuilder {
  optional: boolean;
  rawEdges: { name: string; rawRef: string; section: 'dependencies' | 'optionalDependencies' }[];
}

function parsePnpmLockfile(lockText: string): {
  readonly importerDeps: readonly ImporterDep[];
  readonly packageKeys: ReadonlySet<string>;
  readonly snapshots: Readonly<Record<string, SnapshotNode>>;
  readonly unresolvedEdges: readonly UnresolvedEdge[];
} {
  const lines = lockText.split(/\r?\n/);
  const packageKeys = new Set<string>();
  const rawSnapshots = nullMap<RawSnapshotBuilder>();
  const rawImporters: {
    importer: string;
    section: DepSection;
    name: string;
    specifier: string;
    version: string;
  }[] = [];

  let topSection: 'importers' | 'packages' | 'snapshots' | 'other' | null = null;
  let curImporter: string | null = null;
  let curImpSection: DepSection | null = null;
  let curDepName: string | null = null;
  let curDepSpec = '';
  let curDepVer = '';

  let curSnapKey: string | null = null;
  let curSnapSub: 'dependencies' | 'optionalDependencies' | 'other' | null = null;

  const flushImporterDep = () => {
    if (curImporter !== null && curImpSection !== null && curDepName !== null) {
      rawImporters.push({
        importer: curImporter,
        section: curImpSection,
        name: curDepName,
        specifier: curDepSpec,
        version: curDepVer,
      });
    }
    curDepName = null;
    curDepSpec = '';
    curDepVer = '';
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? '';
    let indent = 0;
    while (indent < rawLine.length && rawLine[indent] === ' ') indent++;
    const content = stripYamlComment(rawLine.slice(indent));
    if (!content || (indent === 0 && (content === '---' || content === '...'))) continue;

    if (indent === 0) {
      flushImporterDep();
      const pair = splitMappingLine(content);
      const k = pair ? pair[0] : content;
      topSection = k === 'importers' || k === 'packages' || k === 'snapshots' ? k : 'other';
      curImporter = null;
      curImpSection = null;
      curSnapKey = null;
      curSnapSub = null;
      continue;
    }

    if (topSection === 'importers') {
      if (indent === 2) {
        flushImporterDep();
        const pair = splitMappingLine(content);
        curImporter = pair ? pair[0] : null;
        curImpSection = null;
      } else if (indent === 4 && curImporter !== null) {
        flushImporterDep();
        const pair = splitMappingLine(content);
        const sec = pair?.[0];
        curImpSection =
          sec === 'dependencies' || sec === 'devDependencies' || sec === 'optionalDependencies'
            ? sec
            : null;
      } else if (indent === 6 && curImporter !== null && curImpSection !== null) {
        flushImporterDep();
        const pair = splitMappingLine(content);
        if (pair) curDepName = pair[0];
      } else if (indent === 8 && curDepName !== null) {
        const pair = splitMappingLine(content);
        if (pair?.[0] === 'specifier') curDepSpec = unquoteYaml(pair[1]);
        else if (pair?.[0] === 'version') curDepVer = unquoteYaml(pair[1]);
      }
    } else if (topSection === 'packages' && indent === 2) {
      const pair = splitMappingLine(content);
      if (pair) packageKeys.add(pair[0]);
    } else if (topSection === 'snapshots') {
      if (indent === 2) {
        const pair = splitMappingLine(content);
        if (!pair) continue;
        curSnapKey = pair[0];
        if (!Object.hasOwn(rawSnapshots, curSnapKey)) {
          rawSnapshots[curSnapKey] = { optional: false, rawEdges: [] };
        }
        curSnapSub = null;
      } else if (indent === 4 && curSnapKey !== null) {
        const pair = splitMappingLine(content);
        if (!pair) continue;
        const [subKey, rest] = pair;
        const b = rawSnapshots[curSnapKey];
        if (!b) continue;
        if (subKey === 'optional' && rest === 'true') {
          b.optional = true;
          curSnapSub = 'other';
        } else if (subKey === 'dependencies' || subKey === 'optionalDependencies') {
          curSnapSub = subKey;
        } else {
          curSnapSub = 'other';
        }
      } else if (
        indent === 6 &&
        curSnapKey !== null &&
        (curSnapSub === 'dependencies' || curSnapSub === 'optionalDependencies')
      ) {
        const pair = splitMappingLine(content);
        const b = rawSnapshots[curSnapKey];
        if (pair && b) {
          b.rawEdges.push({
            name: pair[0],
            rawRef: unquoteYaml(pair[1]),
            section: curSnapSub,
          });
        }
      }
    }
  }
  flushImporterDep();

  const snapshots = nullMap<SnapshotNode>();
  for (const [key, b] of Object.entries(rawSnapshots)) {
    const parsed = splitSnapshotKey(key);
    snapshots[key] = {
      key,
      name: parsed.name,
      version: parsed.version,
      peerSuffix: parsed.peerSuffix,
      optional: b.optional,
      edges: [],
    };
  }

  const unresolvedEdges: UnresolvedEdge[] = [];
  for (const [key, b] of Object.entries(rawSnapshots)) {
    const edges: SnapshotEdge[] = [];
    for (const rawEdge of b.rawEdges) {
      const res = resolveSnapshotTarget(rawEdge.name, rawEdge.rawRef, snapshots);
      edges.push({
        name: rawEdge.name,
        rawRef: rawEdge.rawRef,
        section: rawEdge.section,
        targetSnapshotKey: res.targetKey,
      });
      if (res.targetKey === null) {
        unresolvedEdges.push({
          source: key,
          dependency: rawEdge.name,
          rawRef: rawEdge.rawRef,
          expectedKey: res.expectedKey,
          section: rawEdge.section,
        });
      }
    }
    const existing = snapshots[key];
    if (existing) {
      snapshots[key] = { ...existing, edges };
    }
  }

  const importerDeps: ImporterDep[] = [];
  for (const rawImp of rawImporters) {
    const isLink = rawImp.version.startsWith('link:');
    if (isLink) {
      importerDeps.push({
        ...rawImp,
        isLink: true,
        targetSnapshotKey: null,
      });
      continue;
    }
    const res = resolveSnapshotTarget(rawImp.name, rawImp.version, snapshots);
    importerDeps.push({
      ...rawImp,
      isLink: false,
      targetSnapshotKey: res.targetKey,
    });
    if (res.targetKey === null) {
      unresolvedEdges.push({
        source: `importer:${rawImp.importer}`,
        dependency: rawImp.name,
        rawRef: rawImp.version,
        expectedKey: res.expectedKey,
        section: rawImp.section,
      });
    }
  }

  return { importerDeps, packageKeys, snapshots, unresolvedEdges };
}

export function analyzeLockGraph(root: string): LockGraphAnalysis {
  const lockPath = join(root, 'pnpm-lock.yaml');
  if (!existsSync(lockPath)) {
    throw new Error(`Missing pnpm-lock.yaml at ${root}. Run pnpm install --frozen-lockfile first.`);
  }
  const lockText = readFileSync(lockPath, 'utf8');
  const workspacePkgs = readWorkspace(root);
  const { importerDeps, packageKeys, snapshots, unresolvedEdges } = parsePnpmLockfile(lockText);

  const nonLinkRoots = importerDeps
    .filter((d) => !d.isLink && d.targetSnapshotKey !== null)
    .sort((a, b) =>
      `${a.importer}:${a.section}:${a.name}`.localeCompare(`${b.importer}:${b.section}:${b.name}`),
    );

  const ownerSets = nullMap<Set<string>>();
  const reachableByRoot = nullMap<Set<string>>();

  for (const r of nonLinkRoots) {
    const rootId = r.importer === '.' ? r.name : `${r.importer}:${r.name}`;
    const seen = new Set<string>();
    const queue = [r.targetSnapshotKey as string];
    while (queue.length > 0) {
      const k = queue.shift() as string;
      if (seen.has(k)) continue;
      seen.add(k);
      if (!Object.hasOwn(ownerSets, k)) ownerSets[k] = new Set<string>();
      ownerSets[k]?.add(rootId);
      const node = snapshots[k];
      if (!node) continue;
      for (const edge of node.edges) {
        if (edge.targetSnapshotKey !== null && !seen.has(edge.targetSnapshotKey)) {
          queue.push(edge.targetSnapshotKey);
        }
      }
    }
    reachableByRoot[rootId] = seen;
  }

  const snapshotOwners = nullMap<readonly string[]>();
  for (const [k, s] of Object.entries(ownerSets)) {
    snapshotOwners[k] = [...s].sort();
  }

  const rootOwners: RootOwnerSummary[] = nonLinkRoots.map((r) => {
    const rootId = r.importer === '.' ? r.name : `${r.importer}:${r.name}`;
    const reachable = [...(reachableByRoot[rootId] ?? [])].sort();
    const exclusive = reachable.filter((k) => (snapshotOwners[k]?.length ?? 0) === 1);
    const optionalSnapshots = reachable.filter((k) => snapshots[k]?.optional === true).length;
    const exclusiveNonOptionalSnapshots = exclusive.filter(
      (k) => snapshots[k]?.optional !== true,
    ).length;
    const snapKey = r.targetSnapshotKey as string;
    const parsed = splitSnapshotKey(snapKey);
    return {
      rootId,
      importer: r.importer,
      section: r.section,
      name: r.name,
      specifier: r.specifier,
      pinnedVersion: parsed.version,
      snapshotKey: snapKey,
      totalSnapshots: reachable.length,
      exclusiveSnapshots: exclusive.length,
      sharedSnapshots: reachable.length - exclusive.length,
      optionalSnapshots,
      exclusiveNonOptionalSnapshots,
      reachableKeys: reachable,
      exclusiveKeys: exclusive,
    };
  });

  const allKeys = Object.keys(snapshots);
  const optionalSnapshotCount = allKeys.filter((k) => snapshots[k]?.optional === true).length;

  return {
    workspacePackageCount: workspacePkgs.length,
    workspacePackages: workspacePkgs.map((p) => p.name),
    rootOwners,
    snapshots,
    snapshotOwners,
    unresolvedEdges,
    packageKeysCount: packageKeys.size,
    snapshotCount: allKeys.length,
    nonOptionalSnapshotCount: allKeys.length - optionalSnapshotCount,
    optionalSnapshotCount,
  };
}

export function simulateGroupRemoval(
  graph: LockGraphAnalysis,
  dropRoots: readonly string[],
): RemovalSimulation {
  const dropSet = new Set(dropRoots);
  const removedSnapshots: string[] = [];
  const removedNonOptionalSnapshots: string[] = [];
  const removedOptionalSnapshots: string[] = [];
  const retainedSharedSnapshots: string[] = [];

  for (const key of Object.keys(graph.snapshots).sort()) {
    const owners = graph.snapshotOwners[key] ?? [];
    if (owners.length === 0) continue;
    const touchesDropped = owners.some((o) => dropSet.has(o));
    if (!touchesDropped) continue;
    const hasSurvivingOwner = owners.some((o) => !dropSet.has(o));
    if (hasSurvivingOwner) {
      retainedSharedSnapshots.push(key);
    } else {
      removedSnapshots.push(key);
      if (graph.snapshots[key]?.optional) removedOptionalSnapshots.push(key);
      else removedNonOptionalSnapshots.push(key);
    }
  }

  return {
    dropRoots: [...dropRoots].sort(),
    removedSnapshots,
    removedNonOptionalSnapshots,
    removedOptionalSnapshots,
    retainedSharedSnapshots,
  };
}
