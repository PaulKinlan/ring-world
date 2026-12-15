// Builds `virtual:arcward-flag-manifest` from `apps/web/src/flags/*.ts` at Vite/Vitest load
// time using Vite's built-in Oxc parser (#5374), keeping opt-in and `apply`-only flags out of the
// initial HTML `<script>` / `<link rel="modulepreload">` graph while preserving single-source truth.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';
import { parseAst, transformWithOxc } from 'vite';

export const FLAG_MANIFEST_VIRTUAL_ID = 'virtual:arcward-flag-manifest';
export const FLAG_DEFAULT_LAZY_VIRTUAL_ID = 'virtual:arcward-default-flags-lazy';
export const FLAG_OPTIN_LAZY_VIRTUAL_ID = 'virtual:arcward-optin-flags-lazy';
export const FLAG_HUB_CATALOG_VIRTUAL_ID = 'virtual:arcward-flag-hub-catalog';
const RESOLVED_FLAG_MANIFEST_ID = `\0${FLAG_MANIFEST_VIRTUAL_ID}`;
const RESOLVED_FLAG_DEFAULT_LAZY_ID = `\0${FLAG_DEFAULT_LAZY_VIRTUAL_ID}`;
const RESOLVED_FLAG_OPTIN_LAZY_ID = `\0${FLAG_OPTIN_LAZY_VIRTUAL_ID}`;
const RESOLVED_FLAG_HUB_CATALOG_ID = `\0${FLAG_HUB_CATALOG_VIRTUAL_ID}`;
const FLAG_NAME_RE = /^[a-z0-9-]+$/;

interface AstNode {
  readonly type: string;
  readonly [key: string]: unknown;
}

interface DiscoveredFlagHubListing {
  readonly label: string;
  readonly milestone: string;
  readonly description?: string;
  readonly implies?: readonly string[];
}

interface DiscoveredBootPortSpec {
  readonly worker: 'render' | 'sim';
  readonly token: string;
  readonly unlessFlag?: string;
}

interface DiscoveredFlagEntry {
  readonly name: string;
  readonly task: string;
  readonly turnsOn: string;
  readonly file: string;
  readonly absPath: string;
  readonly defaults?: { readonly group: string; readonly order: number };
  readonly hub?: DiscoveredFlagHubListing;
  readonly defaultEnabled: boolean;
  readonly replacesSkeletonHud: boolean;
  readonly hasConfigure: boolean;
  readonly hasApply: boolean;
  readonly bootPorts?: readonly DiscoveredBootPortSpec[];
  readonly bootWorkerFlags?: readonly string[];
  readonly bootStripWorkerFlags?: readonly string[];
  readonly bootEnableSmartQualityDefault?: boolean;
  readonly sharedRouteOnly: boolean;
  readonly coarsePointerOnly: boolean;
}

function isObjectNode(v: unknown): v is AstNode {
  return typeof v === 'object' && v !== null && typeof (v as AstNode).type === 'string';
}

function propKeyName(prop: AstNode): string | null {
  if (prop.type !== 'Property' || prop.computed) return null;
  const key = prop.key as AstNode | undefined;
  if (!key) return null;
  if (key.type === 'Identifier' && typeof key.name === 'string') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return null;
}

function resolveImportFile(repoRoot: string, fromFile: string, spec: string): string | null {
  if (spec.startsWith('.')) {
    const base = resolve(join(fromFile, '..'), spec);
    for (const candidate of [base, `${base}.ts`, join(base, 'index.ts')]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
    return null;
  }
  if (spec.startsWith('@arcward/')) {
    const pkg = spec.slice('@arcward/'.length).split('/')[0];
    if (!pkg) return null;
    const entry = join(repoRoot, 'packages', pkg, 'src', 'index.ts');
    if (existsSync(entry) && statSync(entry).isFile()) return entry;
  }
  return null;
}

async function loadModuleAst(
  filePath: string,
  cache: Map<string, AstNode>,
): Promise<AstNode | null> {
  const norm = resolve(filePath);
  const cached = cache.get(norm);
  if (cached) return cached;
  if (!existsSync(norm)) return null;
  const raw = readFileSync(norm, 'utf8');
  const transformed = await transformWithOxc(raw, norm, { lang: 'ts' });
  const ast = parseAst(transformed.code) as unknown as AstNode;
  cache.set(norm, ast);
  return ast;
}

function literalValue(node: unknown): string | number | boolean | undefined {
  if (!isObjectNode(node)) return undefined;
  if (node.type === 'Literal') {
    const v = node.value;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
    return undefined;
  }
  if (
    node.type === 'UnaryExpression' &&
    node.operator === '-' &&
    isObjectNode(node.argument) &&
    node.argument.type === 'Literal' &&
    typeof node.argument.value === 'number'
  ) {
    return -node.argument.value;
  }
  return undefined;
}

async function resolveIdentifierValue(
  repoRoot: string,
  filePath: string,
  ident: string,
  cache: Map<string, AstNode>,
  depth = 0,
): Promise<string | number | boolean | undefined> {
  if (depth > 5) return undefined;
  const ast = await loadModuleAst(filePath, cache);
  const body = Array.isArray(ast?.body) ? (ast.body as AstNode[]) : [];

  for (const node of body) {
    if (node.type === 'VariableDeclaration' && Array.isArray(node.declarations)) {
      for (const decl of node.declarations as AstNode[]) {
        if (isObjectNode(decl.id) && decl.id.name === ident) {
          const direct = literalValue(decl.init);
          if (direct !== undefined) return direct;
        }
      }
    }
    if (node.type === 'ExportNamedDeclaration') {
      if (isObjectNode(node.declaration) && node.declaration.type === 'VariableDeclaration') {
        const decls = Array.isArray(node.declaration.declarations)
          ? (node.declaration.declarations as AstNode[])
          : [];
        for (const decl of decls) {
          if (isObjectNode(decl.id) && decl.id.name === ident) {
            const direct = literalValue(decl.init);
            if (direct !== undefined) return direct;
          }
        }
      }
      if (
        isObjectNode(node.source) &&
        typeof node.source.value === 'string' &&
        Array.isArray(node.specifiers)
      ) {
        for (const spec of node.specifiers as AstNode[]) {
          if (isObjectNode(spec.exported) && spec.exported.name === ident) {
            const local =
              isObjectNode(spec.local) && typeof spec.local.name === 'string'
                ? spec.local.name
                : ident;
            const target = resolveImportFile(repoRoot, filePath, node.source.value);
            if (target) {
              const found = await resolveIdentifierValue(repoRoot, target, local, cache, depth + 1);
              if (found !== undefined) return found;
            }
          }
        }
      }
    }
    if (
      node.type === 'ImportDeclaration' &&
      isObjectNode(node.source) &&
      typeof node.source.value === 'string' &&
      Array.isArray(node.specifiers)
    ) {
      for (const spec of node.specifiers as AstNode[]) {
        if (isObjectNode(spec.local) && spec.local.name === ident) {
          const imported =
            isObjectNode(spec.imported) && typeof spec.imported.name === 'string'
              ? spec.imported.name
              : ident;
          const target = resolveImportFile(repoRoot, filePath, node.source.value);
          if (target) {
            const found = await resolveIdentifierValue(
              repoRoot,
              target,
              imported,
              cache,
              depth + 1,
            );
            if (found !== undefined) return found;
          }
        }
      }
    }
  }

  for (const node of body) {
    if (
      node.type === 'ExportAllDeclaration' &&
      isObjectNode(node.source) &&
      typeof node.source.value === 'string'
    ) {
      const target = resolveImportFile(repoRoot, filePath, node.source.value);
      if (target) {
        const found = await resolveIdentifierValue(repoRoot, target, ident, cache, depth + 1);
        if (found !== undefined) return found;
      }
    }
  }

  return undefined;
}

async function evalNodeValue(
  repoRoot: string,
  filePath: string,
  node: unknown,
  cache: Map<string, AstNode>,
): Promise<string | number | boolean | undefined> {
  const direct = literalValue(node);
  if (direct !== undefined) return direct;
  if (!isObjectNode(node)) return undefined;
  if (node.type === 'Identifier' && typeof node.name === 'string') {
    return resolveIdentifierValue(repoRoot, filePath, node.name, cache);
  }
  if (node.type === 'TemplateLiteral' && Array.isArray(node.quasis)) {
    const quasis = node.quasis as AstNode[];
    const exprs = Array.isArray(node.expressions) ? (node.expressions as AstNode[]) : [];
    let out = '';
    for (let i = 0; i < quasis.length; i++) {
      const val = quasis[i]?.value as
        | { readonly cooked?: string; readonly raw?: string }
        | undefined;
      out += val?.cooked ?? val?.raw ?? '';
      if (i < exprs.length) {
        const evaluated = await evalNodeValue(repoRoot, filePath, exprs[i], cache);
        if (evaluated === undefined) return undefined;
        out += String(evaluated);
      }
    }
    return out;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = await evalNodeValue(repoRoot, filePath, node.left, cache);
    const right = await evalNodeValue(repoRoot, filePath, node.right, cache);
    if (typeof left === 'string' && typeof right === 'string') return left + right;
  }
  return undefined;
}

async function evalStringArray(
  repoRoot: string,
  filePath: string,
  node: unknown,
  cache: Map<string, AstNode>,
): Promise<readonly string[] | undefined> {
  if (!isObjectNode(node) || node.type !== 'ArrayExpression' || !Array.isArray(node.elements)) {
    return undefined;
  }
  const out: string[] = [];
  for (const el of node.elements) {
    const v = await evalNodeValue(repoRoot, filePath, el, cache);
    if (typeof v !== 'string') return undefined;
    out.push(v);
  }
  return out;
}

async function evalBootPorts(
  repoRoot: string,
  filePath: string,
  node: unknown,
  cache: Map<string, AstNode>,
): Promise<readonly DiscoveredBootPortSpec[] | undefined> {
  if (!isObjectNode(node) || node.type !== 'ArrayExpression' || !Array.isArray(node.elements)) {
    return undefined;
  }
  const out: DiscoveredBootPortSpec[] = [];
  for (const el of node.elements) {
    if (!isObjectNode(el) || el.type !== 'ObjectExpression' || !Array.isArray(el.properties)) {
      return undefined;
    }
    let worker: unknown;
    let token: unknown;
    let unlessFlag: unknown;
    for (const sp of el.properties as AstNode[]) {
      const sk = propKeyName(sp);
      if (sk === 'worker') worker = await evalNodeValue(repoRoot, filePath, sp.value, cache);
      if (sk === 'token') token = await evalNodeValue(repoRoot, filePath, sp.value, cache);
      if (sk === 'unlessFlag') {
        unlessFlag = await evalNodeValue(repoRoot, filePath, sp.value, cache);
      }
    }
    if ((worker !== 'render' && worker !== 'sim') || typeof token !== 'string' || !token) {
      return undefined;
    }
    out.push({
      worker,
      token,
      ...(typeof unlessFlag === 'string' && unlessFlag ? { unlessFlag } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function findDefaultObject(ast: AstNode): AstNode | null {
  const body = Array.isArray(ast.body) ? (ast.body as AstNode[]) : [];
  const localObjects = new Map<string, AstNode>();
  for (const node of body) {
    if (node.type === 'VariableDeclaration' && Array.isArray(node.declarations)) {
      for (const decl of node.declarations as AstNode[]) {
        if (
          isObjectNode(decl.id) &&
          typeof decl.id.name === 'string' &&
          isObjectNode(decl.init) &&
          decl.init.type === 'ObjectExpression'
        ) {
          localObjects.set(decl.id.name, decl.init);
        }
      }
    } else if (node.type === 'ExportDefaultDeclaration' && isObjectNode(node.declaration)) {
      if (node.declaration.type === 'ObjectExpression') return node.declaration;
      if (node.declaration.type === 'Identifier' && typeof node.declaration.name === 'string') {
        return localObjects.get(node.declaration.name) ?? null;
      }
    }
  }
  return null;
}

/**
 * Discovers and statically extracts boot metadata for all immediate `apps/web/src/flags/*.ts`
 * feature-flag modules, sorted lexicographically by flag name.
 */
export async function collectFlagManifestEntries(
  repoRoot: string,
): Promise<readonly DiscoveredFlagEntry[]> {
  const flagsDir = join(repoRoot, 'apps', 'web', 'src', 'flags');
  if (!existsSync(flagsDir)) return [];

  const files = readdirSync(flagsDir)
    .filter(
      (f) =>
        f.endsWith('.ts') &&
        !f.endsWith('.test.ts') &&
        !f.endsWith('.bench.ts') &&
        !f.endsWith('.d.ts'),
    )
    .sort();

  const astCache = new Map<string, AstNode>();
  const byName = new Map<string, string>();
  const entries: DiscoveredFlagEntry[] = [];

  for (const file of files) {
    const absPath = join(flagsDir, file);
    const ast = await loadModuleAst(absPath, astCache);
    const obj = ast ? findDefaultObject(ast) : null;
    if (!obj || !Array.isArray(obj.properties)) {
      throw new TypeError(`${file}: a flag file must default-export a FeatureFlag object`);
    }

    const props = new Map<string, unknown>();
    for (const prop of obj.properties as AstNode[]) {
      const key = propKeyName(prop);
      if (key !== null) props.set(key, prop.value);
    }

    const name = await evalNodeValue(repoRoot, absPath, props.get('name'), astCache);
    if (typeof name !== 'string' || !FLAG_NAME_RE.test(name)) {
      throw new TypeError(`${file}: bad flag name "${String(name)}"`);
    }
    const existing = byName.get(name);
    if (existing) {
      throw new TypeError(`${file}: flag "${name}" is already defined by ${existing}`);
    }
    byName.set(name, file);

    const taskRaw = await evalNodeValue(repoRoot, absPath, props.get('task'), astCache);
    const turnsOnRaw = await evalNodeValue(repoRoot, absPath, props.get('turnsOn'), astCache);
    const task = typeof taskRaw === 'string' ? taskRaw : '';
    const turnsOn = typeof turnsOnRaw === 'string' ? turnsOnRaw : '';

    const defaultEnabled =
      (await evalNodeValue(repoRoot, absPath, props.get('defaultEnabled'), astCache)) === true;
    const replacesSkeletonHud =
      (await evalNodeValue(repoRoot, absPath, props.get('replacesSkeletonHud'), astCache)) === true;

    let hub: DiscoveredFlagHubListing | undefined;
    const rawHub = props.get('hub');
    if (rawHub !== undefined) {
      if (!isObjectNode(rawHub) || rawHub.type !== 'ObjectExpression') {
        throw new TypeError(`${file}: hub must be a static object literal`);
      }
      let label: unknown;
      let milestone: unknown;
      let description: unknown;
      let implies: readonly string[] | undefined;
      for (const sp of (rawHub.properties as AstNode[]) ?? []) {
        const sk = propKeyName(sp);
        if (sk === 'label') label = await evalNodeValue(repoRoot, absPath, sp.value, astCache);
        if (sk === 'milestone') {
          milestone = await evalNodeValue(repoRoot, absPath, sp.value, astCache);
        }
        if (sk === 'description') {
          description = await evalNodeValue(repoRoot, absPath, sp.value, astCache);
        }
        if (sk === 'implies') {
          implies = await evalStringArray(repoRoot, absPath, sp.value, astCache);
        }
      }
      if (typeof label === 'string' && typeof milestone === 'string') {
        hub = {
          label,
          milestone,
          ...(typeof description === 'string' ? { description } : {}),
          ...(implies ? { implies } : {}),
        };
      }
    }

    let defaults: DiscoveredFlagEntry['defaults'];
    const rawDefaults = props.get('defaults');
    if (rawDefaults !== undefined) {
      if (!isObjectNode(rawDefaults) || rawDefaults.type !== 'ObjectExpression') {
        throw new TypeError(`${file}: defaults must be a static { group, order } object literal`);
      }
      let group: unknown;
      let order: unknown;
      for (const sp of (rawDefaults.properties as AstNode[]) ?? []) {
        const sk = propKeyName(sp);
        if (sk === 'group') group = await evalNodeValue(repoRoot, absPath, sp.value, astCache);
        if (sk === 'order') order = await evalNodeValue(repoRoot, absPath, sp.value, astCache);
      }
      if (typeof group !== 'string' || typeof order !== 'number' || !Number.isFinite(order)) {
        throw new TypeError(`${file}: defaults must define literal group string and finite order`);
      }
      defaults = { group, order };
    }

    const bootPorts = props.has('bootPorts')
      ? await evalBootPorts(repoRoot, absPath, props.get('bootPorts'), astCache)
      : undefined;
    const bootWorkerFlags = props.has('bootWorkerFlags')
      ? await evalStringArray(repoRoot, absPath, props.get('bootWorkerFlags'), astCache)
      : undefined;
    const bootStripWorkerFlags = props.has('bootStripWorkerFlags')
      ? await evalStringArray(repoRoot, absPath, props.get('bootStripWorkerFlags'), astCache)
      : undefined;
    const bootEnableSmartQualityDefault =
      (await evalNodeValue(
        repoRoot,
        absPath,
        props.get('bootEnableSmartQualityDefault'),
        astCache,
      )) === true;
    const sharedRouteOnly =
      (await evalNodeValue(repoRoot, absPath, props.get('sharedRouteOnly'), astCache)) === true;
    const coarsePointerOnly =
      (await evalNodeValue(repoRoot, absPath, props.get('coarsePointerOnly'), astCache)) === true;

    entries.push({
      name,
      task,
      turnsOn,
      file,
      absPath: absPath.split(sep).join('/'),
      ...(defaults ? { defaults } : {}),
      ...(hub ? { hub } : {}),
      defaultEnabled,
      replacesSkeletonHud,
      hasConfigure: props.has('configure'),
      hasApply: props.has('apply'),
      ...(bootPorts ? { bootPorts } : {}),
      ...(bootWorkerFlags && bootWorkerFlags.length > 0 ? { bootWorkerFlags } : {}),
      ...(bootStripWorkerFlags && bootStripWorkerFlags.length > 0 ? { bootStripWorkerFlags } : {}),
      ...(bootEnableSmartQualityDefault ? { bootEnableSmartQualityDefault: true } : {}),
      sharedRouteOnly,
      coarsePointerOnly,
    });
  }

  return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function isDefaultFlag(entry: DiscoveredFlagEntry): boolean {
  return entry.defaultEnabled || entry.defaults !== undefined;
}

/**
 * Flags whose synchronous `configure()` hook must exist on tick 0 without preloading:
 * - all default-active flags declaring `configure()`, and
 * - pure `configure()`-only opt-in flags (`!hasApply`, such as `copy-snapshots` and
 *   `keyboard-look`) so direct `startSkeleton()` callers honor them synchronously.
 */
function isEagerBootConfigure(entry: DiscoveredFlagEntry): boolean {
  return (
    entry.hasConfigure &&
    !entry.sharedRouteOnly &&
    !entry.coarsePointerOnly &&
    (isDefaultFlag(entry) || !entry.hasApply)
  );
}

function renderFlagListModule(entries: readonly DiscoveredFlagEntry[], exportName: string): string {
  const imports = entries
    .map((e, i) => `import _f${i} from ${JSON.stringify(e.absPath)};`)
    .join('\n');
  const refs = entries.map((_, i) => `_f${i}`).join(', ');
  return `${imports}\nexport const ${exportName} = [${refs}];\n`;
}

function renderManifestModule(entries: readonly DiscoveredFlagEntry[]): string {
  const eager = entries.filter(isEagerBootConfigure);
  const defaultEntries = entries
    .filter((e) => e.defaults !== undefined)
    .map((e) => ({ name: e.name, defaults: e.defaults }));
  const descriptors = entries.map((e) => ({
    name: e.name,
    ...(e.defaultEnabled ? { defaultEnabled: true } : {}),
    ...(e.defaults !== undefined ? { isDefault: true } : {}),
    ...(e.replacesSkeletonHud ? { replacesSkeletonHud: true } : {}),
    ...(e.hasConfigure ? { configure: true } : {}),
    ...(e.hasApply ? { apply: true } : {}),
    ...(e.bootPorts ? { bootPorts: e.bootPorts } : {}),
    ...(e.bootWorkerFlags ? { bootWorkerFlags: e.bootWorkerFlags } : {}),
    ...(e.bootStripWorkerFlags ? { bootStripWorkerFlags: e.bootStripWorkerFlags } : {}),
    ...(e.bootEnableSmartQualityDefault ? { bootEnableSmartQualityDefault: true } : {}),
    ...(e.sharedRouteOnly ? { sharedRouteOnly: true } : {}),
    ...(e.coarsePointerOnly ? { coarsePointerOnly: true } : {}),
  }));

  return [
    renderFlagListModule(eager, 'EAGER_DEFAULT_CONFIGURE_FLAGS'),
    `export const DEFAULT_FLAG_ENTRIES = ${JSON.stringify(defaultEntries)};`,
    `export const BOOT_FLAG_DESCRIPTORS = ${JSON.stringify(descriptors)};`,
  ].join('\n');
}

function renderFlagHubCatalogModule(entries: readonly DiscoveredFlagEntry[]): string {
  const catalog = entries.map((e) => ({
    name: e.name,
    task: e.task,
    turnsOn: e.turnsOn,
    ...(e.defaultEnabled ? { defaultEnabled: true } : {}),
    ...(e.hub ? { hub: e.hub } : {}),
  }));
  return `export const FLAG_HUB_CATALOG = ${JSON.stringify(catalog)};\n`;
}

/** Vite/Vitest plugin providing virtual boot, Flag Hub catalog, and lazy feature-flag manifests. */
export function flagManifest(repoRoot: string): Plugin {
  const flagsDir = join(resolve(repoRoot), 'apps', 'web', 'src', 'flags');
  return {
    name: 'arcward-flag-manifest',
    resolveId(id) {
      if (id === FLAG_MANIFEST_VIRTUAL_ID) return RESOLVED_FLAG_MANIFEST_ID;
      if (id === FLAG_DEFAULT_LAZY_VIRTUAL_ID) return RESOLVED_FLAG_DEFAULT_LAZY_ID;
      if (id === FLAG_OPTIN_LAZY_VIRTUAL_ID) return RESOLVED_FLAG_OPTIN_LAZY_ID;
      if (id === FLAG_HUB_CATALOG_VIRTUAL_ID) return RESOLVED_FLAG_HUB_CATALOG_ID;
      return undefined;
    },
    async load(id) {
      if (
        id !== RESOLVED_FLAG_MANIFEST_ID &&
        id !== RESOLVED_FLAG_DEFAULT_LAZY_ID &&
        id !== RESOLVED_FLAG_OPTIN_LAZY_ID &&
        id !== RESOLVED_FLAG_HUB_CATALOG_ID
      ) {
        return undefined;
      }
      const entries = await collectFlagManifestEntries(repoRoot);
      if (id === RESOLVED_FLAG_MANIFEST_ID) return renderManifestModule(entries);
      if (id === RESOLVED_FLAG_HUB_CATALOG_ID) return renderFlagHubCatalogModule(entries);
      if (id === RESOLVED_FLAG_DEFAULT_LAZY_ID) {
        return renderFlagListModule(
          entries.filter((e) => !isEagerBootConfigure(e) && isDefaultFlag(e) && e.hasApply),
          'DEFAULT_APPLY_FLAGS',
        );
      }
      return renderFlagListModule(
        entries.filter(
          (e) => !isEagerBootConfigure(e) && !isDefaultFlag(e) && (e.hasConfigure || e.hasApply),
        ),
        'OPTIN_LAZY_FLAGS',
      );
    },
    configureServer(server) {
      const invalidateIfFlag = (changedPath: string) => {
        if (!resolve(changedPath).startsWith(`${flagsDir}${sep}`)) return;
        for (const virtualId of [
          RESOLVED_FLAG_MANIFEST_ID,
          RESOLVED_FLAG_DEFAULT_LAZY_ID,
          RESOLVED_FLAG_OPTIN_LAZY_ID,
          RESOLVED_FLAG_HUB_CATALOG_ID,
        ]) {
          const mod = server.moduleGraph.getModuleById(virtualId);
          if (mod) server.moduleGraph.invalidateModule(mod);
        }
      };
      server.watcher.on('add', invalidateIfFlag);
      server.watcher.on('unlink', invalidateIfFlag);
      server.watcher.on('change', invalidateIfFlag);
    },
  };
}
