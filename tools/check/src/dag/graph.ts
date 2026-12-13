// Zero-dependency workspace DAG discovery, task config merging, topological sorting, and
// affected-package resolution replacing `turbo` (#5694, Wave 41 Tier 2B).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Pkg, readWorkspace } from '../workspace.ts';

const ROOT_INPUTS = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'turbo.json',
  'workspace-tasks.json',
  'tsconfig.base.json',
  'biome.json',
  '.nvmrc',
]);

const ROOT_INPUT_PREFIXES = ['assets/models/', 'assets/surfaces/', '.githooks/'] as const;

interface TaskRule {
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  readonly dependsOn: readonly string[];
  readonly env: readonly string[];
  readonly cache: boolean;
  readonly persistent: boolean;
}

interface RawTaskRule {
  readonly inputs?: readonly string[];
  readonly outputs?: readonly string[];
  readonly dependsOn?: readonly string[];
  readonly env?: readonly string[];
  readonly cache?: boolean;
  readonly persistent?: boolean;
}

interface RawTaskConfig {
  readonly tasks?: Readonly<Record<string, RawTaskRule>>;
  readonly packages?: Readonly<Record<string, Readonly<Record<string, RawTaskRule>>>>;
}

interface WorkspacePkgInfo extends Pkg {
  readonly scripts: Readonly<Record<string, string>>;
}

export interface DagNode {
  readonly id: string; // "<pkgName>#<task>"
  readonly pkg: WorkspacePkgInfo;
  readonly task: string;
  readonly rule: TaskRule;
  /** Concrete node IDs within this execution graph that must finish before this node runs. */
  readonly deps: readonly string[];
}

export interface WorkspaceGraph {
  readonly root: string;
  readonly packages: readonly WorkspacePkgInfo[];
  readonly byName: ReadonlyMap<string, WorkspacePkgInfo>;
  readonly reverseDeps: ReadonlyMap<string, readonly string[]>;
  readonly defaultTasks: ReadonlyMap<string, TaskRule>;
  readonly pkgTasks: ReadonlyMap<string, ReadonlyMap<string, TaskRule>>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function readStringArray(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter((item): item is string => typeof item === 'string');
}

function parseRawTaskRule(raw: unknown): RawTaskRule {
  if (!isRecord(raw)) return {};
  return {
    inputs: readStringArray(raw.inputs),
    outputs: readStringArray(raw.outputs),
    dependsOn: readStringArray(raw.dependsOn),
    env: readStringArray(raw.env),
    cache: typeof raw.cache === 'boolean' ? raw.cache : undefined,
    persistent: typeof raw.persistent === 'boolean' ? raw.persistent : undefined,
  };
}

function normalizeTaskRule(raw: RawTaskRule | undefined, base?: TaskRule): TaskRule {
  const baseEnv = base?.env ?? [];
  const rawEnv = raw?.env;
  let env: string[];
  if (!rawEnv) {
    env = [...baseEnv];
  } else {
    const out: string[] = [];
    for (const item of rawEnv) {
      if (item === '$TURBO_EXTENDS$' || item === '$EXTENDS$') {
        out.push(...baseEnv);
      } else {
        out.push(item);
      }
    }
    env = [...new Set(out)];
  }
  return {
    inputs: raw?.inputs ? [...raw.inputs] : [...(base?.inputs ?? [])],
    outputs: raw?.outputs ? [...raw.outputs] : [...(base?.outputs ?? [])],
    dependsOn: raw?.dependsOn ? [...raw.dependsOn] : [...(base?.dependsOn ?? [])],
    env,
    cache: raw?.cache ?? base?.cache ?? true,
    persistent: raw?.persistent ?? base?.persistent ?? false,
  };
}

function readJsonFile(path: string): RawTaskConfig | undefined {
  if (!existsSync(path)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isRecord(parsed)) return undefined;
  const tasks: Record<string, RawTaskRule> = {};
  if (isRecord(parsed.tasks)) {
    for (const [k, v] of Object.entries(parsed.tasks)) {
      tasks[k] = parseRawTaskRule(v);
    }
  }
  const packages: Record<string, Record<string, RawTaskRule>> = {};
  if (isRecord(parsed.packages)) {
    for (const [pkgKey, pkgVal] of Object.entries(parsed.packages)) {
      if (!isRecord(pkgVal)) continue;
      const pkgMap: Record<string, RawTaskRule> = {};
      const taskSource = isRecord(pkgVal.tasks) ? pkgVal.tasks : pkgVal;
      for (const [tk, tv] of Object.entries(taskSource)) {
        pkgMap[tk] = parseRawTaskRule(tv);
      }
      packages[pkgKey] = pkgMap;
    }
  }
  return { tasks, packages };
}

function readPackageScripts(pkgJsonPath: string): Record<string, string> {
  if (!existsSync(pkgJsonPath)) return {};
  const parsed: unknown = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
  if (!isRecord(parsed) || !isRecord(parsed.scripts)) return {};
  const scripts: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed.scripts)) {
    if (typeof v === 'string') scripts[k] = v;
  }
  return scripts;
}

/**
 * Loads the workspace package graph and task definitions from `workspace-tasks.json`
 * (or falls back to root `turbo.json` + per-package `<pkg>/turbo.json` overrides).
 */
export function loadWorkspaceGraph(root: string): WorkspaceGraph {
  const basePkgs = readWorkspace(root);
  const packages: WorkspacePkgInfo[] = basePkgs.map((p) => ({
    ...p,
    scripts: readPackageScripts(join(root, p.dir, 'package.json')),
  }));
  const byName = new Map(packages.map((p) => [p.name, p]));

  const revSets = new Map<string, Set<string>>();
  for (const p of packages) revSets.set(p.name, new Set());
  for (const p of packages) {
    for (const dep of p.deps) {
      revSets.get(dep)?.add(p.name);
    }
  }
  const reverseDeps = new Map<string, readonly string[]>(
    [...revSets.entries()].map(([k, set]) => [k, [...set].sort()]),
  );

  const rootConfig =
    readJsonFile(join(root, 'workspace-tasks.json')) ?? readJsonFile(join(root, 'turbo.json'));
  const defaultTasks = new Map<string, TaskRule>();
  if (rootConfig?.tasks) {
    for (const [taskName, rawRule] of Object.entries(rootConfig.tasks)) {
      defaultTasks.set(taskName, normalizeTaskRule(rawRule));
    }
  }

  const pkgTasks = new Map<string, ReadonlyMap<string, TaskRule>>();
  for (const p of packages) {
    const merged = new Map<string, TaskRule>(defaultTasks);
    const inlineOverride = rootConfig?.packages?.[p.name] ?? rootConfig?.packages?.[p.dir];
    const perPkgTurbo = readJsonFile(join(root, p.dir, 'turbo.json'))?.tasks;
    const overrides = inlineOverride ?? perPkgTurbo;
    if (overrides) {
      for (const [taskName, rawRule] of Object.entries(overrides)) {
        merged.set(taskName, normalizeTaskRule(rawRule, defaultTasks.get(taskName)));
      }
    }
    pkgTasks.set(p.name, merged);
  }

  return { root, packages, byName, reverseDeps, defaultTasks, pkgTasks };
}

/** Resolves the effective task rule for `pkgName` + `task`. */
export function resolveTaskRule(graph: WorkspaceGraph, pkgName: string, task: string): TaskRule {
  return (
    graph.pkgTasks.get(pkgName)?.get(task) ??
    graph.defaultTasks.get(task) ?? {
      inputs: [],
      outputs: [],
      dependsOn: [],
      env: [],
      cache: true,
      persistent: false,
    }
  );
}

/** Returns all workspace packages transitively depended upon by `pkgName` (excluding `pkgName`). */
export function resolveUpstreamPackages(graph: WorkspaceGraph, pkgName: string): string[] {
  const visited = new Set<string>();
  const stack = [...(graph.byName.get(pkgName)?.deps ?? [])];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || visited.has(cur) || cur === pkgName) continue;
    visited.add(cur);
    const depPkg = graph.byName.get(cur);
    if (depPkg) {
      for (const next of depPkg.deps) {
        if (!visited.has(next)) stack.push(next);
      }
    }
  }
  return [...visited].sort();
}

/**
 * Computes affected workspace package names from a list of repo-relative changed files,
 * expanding transitively along workspace reverse-dependencies. Root/global config or asset
 * edits mark all workspace packages affected.
 */
export function resolveAffectedPackages(
  graph: WorkspaceGraph,
  changedFiles: readonly string[],
): Set<string> {
  const normalized = changedFiles.map((f) => f.replace(/\\/g, '/'));
  for (const f of normalized) {
    if (ROOT_INPUTS.has(f) || ROOT_INPUT_PREFIXES.some((prefix) => f.startsWith(prefix))) {
      return new Set(graph.packages.map((p) => p.name));
    }
  }

  const directlyChanged = new Set<string>();
  for (const f of normalized) {
    for (const p of graph.packages) {
      if (f === p.dir || f.startsWith(`${p.dir}/`)) {
        directlyChanged.add(p.name);
      }
    }
  }

  // Reverse-dependency BFS: changing `@arcward/core` affects all downstream consumers.
  const affected = new Set<string>(directlyChanged);
  const queue = [...directlyChanged];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur) continue;
    for (const dependent of graph.reverseDeps.get(cur) ?? []) {
      if (!affected.has(dependent)) {
        affected.add(dependent);
        queue.push(dependent);
      }
    }
  }
  return affected;
}

/** Reads committed + untracked changed files relative to `baseRef` using `git`. */
export function listChangedFilesSince(root: string, baseRef: string): string[] {
  const diff = spawnSync('git', ['diff', '--name-only', baseRef], {
    cwd: root,
    encoding: 'utf8',
  });
  const untracked = spawnSync('git', ['ls-files', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  });
  const out = new Set<string>();
  if (diff.status === 0) {
    for (const line of diff.stdout.split('\n')) {
      const trimmed = line.trim();
      if (trimmed) out.add(trimmed);
    }
  }
  if (untracked.status === 0) {
    for (const line of untracked.stdout.split('\n')) {
      const trimmed = line.trim();
      if (trimmed) out.add(trimmed);
    }
  }
  return [...out].sort();
}

/**
 * Applies `--filter` selectors (`@arcward/pkg`, `!@arcward/pkg`, `...[base]`) and `--affected`
 * against the workspace package list.
 */
export function selectTargetPackages(
  graph: WorkspaceGraph,
  opts: {
    readonly filters?: readonly string[];
    readonly affected?: boolean;
    readonly changedFiles?: readonly string[];
    readonly listChanged?: (baseRef: string) => readonly string[];
  } = {},
): Set<string> {
  const allNames = new Set(graph.packages.map((p) => p.name));
  let selected = new Set<string>(allNames);

  if (opts.affected) {
    selected = resolveAffectedPackages(graph, opts.changedFiles ?? []);
  }

  const includes: string[] = [];
  const excludes: string[] = [];
  const scmBases: string[] = [];
  for (const raw of opts.filters ?? []) {
    const f = raw.trim();
    if (!f) continue;
    const scmMatch = /^\.\.\.\[([^\]]+)\]$/.exec(f);
    if (scmMatch?.[1]) {
      scmBases.push(scmMatch[1]);
    } else if (f.startsWith('!')) {
      excludes.push(f.slice(1));
    } else {
      includes.push(f);
    }
  }

  for (const baseRef of scmBases) {
    const files = opts.listChanged
      ? opts.listChanged(baseRef)
      : listChangedFilesSince(graph.root, baseRef);
    const baseAffected = resolveAffectedPackages(graph, files);
    selected = new Set([...selected].filter((name) => baseAffected.has(name)));
  }

  if (includes.length > 0) {
    const includeSet = new Set(
      includes.map((name) => (name.startsWith('@') ? name : `@arcward/${name}`)),
    );
    selected = new Set([...selected].filter((name) => includeSet.has(name)));
  }

  if (excludes.length > 0) {
    const excludeSet = new Set(
      excludes.map((name) => (name.startsWith('@') ? name : `@arcward/${name}`)),
    );
    selected = new Set([...selected].filter((name) => !excludeSet.has(name)));
  }

  return selected;
}

/**
 * Builds the concrete, topologically sorted task execution DAG for `tasks` across `targetPackages`,
 * automatically pulling in explicit cross-package `dependsOn` targets (e.g. `@arcward/web#build`
 * before `@arcward/collector#build`) and rejecting any dependency cycle.
 */
export function buildTaskDag(
  graph: WorkspaceGraph,
  tasks: readonly string[],
  targetPackages: ReadonlySet<string>,
): DagNode[] {
  const nodes = new Map<
    string,
    { pkg: WorkspacePkgInfo; task: string; rule: TaskRule; deps: Set<string> }
  >();

  const ensureNode = (pkgName: string, task: string): string | undefined => {
    const pkg = graph.byName.get(pkgName);
    if (!pkg || !Object.hasOwn(pkg.scripts, task)) return undefined;
    const id = `${pkgName}#${task}`;
    if (nodes.has(id)) return id;

    const rule = resolveTaskRule(graph, pkgName, task);
    const deps = new Set<string>();
    const entry = { pkg, task, rule, deps };
    nodes.set(id, entry);

    for (const depSpec of rule.dependsOn) {
      if (depSpec === 'transit' || depSpec === '^transit') {
        // Virtual transit marker: propagates upstream hashes in cache.ts without creating script edges.
        continue;
      }
      if (depSpec.includes('#')) {
        const hashIdx = depSpec.indexOf('#');
        const depPkg = depSpec.slice(0, hashIdx);
        const depTask = depSpec.slice(hashIdx + 1);
        const depId = ensureNode(depPkg, depTask);
        if (depId) deps.add(depId);
      } else if (depSpec.startsWith('^')) {
        const depTask = depSpec.slice(1);
        for (const upstream of pkg.deps) {
          const depId = ensureNode(upstream, depTask);
          if (depId) deps.add(depId);
        }
      } else {
        const depId = ensureNode(pkgName, depSpec);
        if (depId) deps.add(depId);
      }
    }
    return id;
  };

  for (const pkgName of [...targetPackages].sort()) {
    for (const task of tasks) {
      ensureNode(pkgName, task);
    }
  }

  // Deterministic Kahn's topological sort + cycle detection.
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const [id, node] of nodes) {
    inDegree.set(id, node.deps.size);
    for (const depId of node.deps) {
      let list = dependents.get(depId);
      if (!list) {
        list = [];
        dependents.set(depId, list);
      }
      list.push(id);
    }
  }

  const ready = [...inDegree.entries()]
    .filter(([, deg]) => deg === 0)
    .map(([id]) => id)
    .sort();
  const ordered: DagNode[] = [];

  while (ready.length > 0) {
    const id = ready.shift();
    if (!id) break;
    const entry = nodes.get(id);
    if (!entry) continue;
    ordered.push({
      id,
      pkg: entry.pkg,
      task: entry.task,
      rule: entry.rule,
      deps: [...entry.deps].sort(),
    });
    for (const nextId of (dependents.get(id) ?? []).sort()) {
      const nextDeg = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) {
        ready.push(nextId);
        ready.sort();
      }
    }
  }

  if (ordered.length !== nodes.size) {
    const remaining = [...nodes.keys()].filter((id) => (inDegree.get(id) ?? 0) > 0).sort();
    throw new Error(`DAG cycle detected among tasks: ${remaining.join(' -> ')}`);
  }

  return ordered;
}
