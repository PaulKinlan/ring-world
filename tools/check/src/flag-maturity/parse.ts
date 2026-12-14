// Static facts about feature flags for the maturity report (#5991). Reads source text only:
// no flag module, render pass, or game code is imported, so the report never grows the page
// bundle and runs in plain Node with no Vite.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';

const COMMENT_OR_STR_RE = /(['"`])(?:\\.|(?!\1)[^\\])*\1|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
const FLAG_NAME_RE = /^[a-z0-9-]+$/;

/** What one `apps/web/src/flags/*.ts` file declares, as read from its source. */
export interface ParsedFlagFile {
  /** Repo-relative POSIX path. */
  readonly file: string;
  readonly name?: string;
  readonly task?: string;
  readonly turnsOn?: string;
  /** Raw declared stage text (may be invalid; the lifecycle check judges it). */
  readonly stage?: string;
  readonly ownerIssue?: number;
  /** Raw `ownerIssue` text when it does not resolve to a positive integer. */
  readonly ownerIssueRaw?: string;
  readonly reviewBy?: string;
  readonly defaults?: { readonly group: string; readonly order?: number };
  readonly defaultEnabled: boolean;
  readonly implies: readonly string[];
  readonly hasHub: boolean;
  readonly hasApply: boolean;
  readonly hasConfigure: boolean;
}

/** One default group's tier policy, read from `DEFAULT_GROUP_POLICY` in `default-flags.ts`. */
export interface GroupPolicy {
  readonly dropOnLowStart: boolean;
  readonly dropWhenHifiDisabled: boolean;
  readonly inSkeletonDefaults: boolean;
  readonly umbrella: boolean;
}

function stripComments(src: string): string {
  return src.replace(COMMENT_OR_STR_RE, (m, quote?: string) => (quote ? m : ' '));
}

function skipString(code: string, start: number): number {
  const quote = code[start];
  for (let i = start + 1; i < code.length; i++) {
    if (code[i] === '\\') {
      i++;
      continue;
    }
    if (code[i] === quote) return i;
  }
  return code.length - 1;
}

/** Index of `{` opening the object literal at or after `from`, honouring strings. */
function matchingBrace(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const ch = code[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipString(code, i);
      continue;
    }
    if (ch === '{' || ch === '[' || ch === '(') depth++;
    else if (ch === '}' || ch === ']' || ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return code.length - 1;
}

/** Top-level `key: value` pairs of the object literal whose `{` is at `open`. */
function topLevelFields(code: string, open: number): Map<string, string> {
  const fields = new Map<string, string>();
  if (open < 0 || code[open] !== '{') return fields;
  const close = matchingBrace(code, open);
  let i = open + 1;
  while (i < close) {
    const rest = code.slice(i, close);
    const m = /^\s*(?:([A-Za-z_$][\w$]*)|'([^']+)'|"([^"]+)")\s*:/.exec(rest);
    const method = /^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/.exec(rest);
    if (!m && !method) {
      const comma = rest.indexOf(',');
      if (comma < 0) break;
      i += comma + 1;
      continue;
    }
    const key = (m ? (m[1] ?? m[2] ?? m[3]) : method?.[1]) ?? '';
    let j = i + (m ? m[0].length : (method?.[0].length ?? 0) - 1);
    const start = j;
    let depth = 0;
    for (; j < close; j++) {
      const ch = code[j];
      if (ch === "'" || ch === '"' || ch === '`') {
        j = skipString(code, j);
        continue;
      }
      if (ch === '{' || ch === '[' || ch === '(') depth++;
      else if (ch === '}' || ch === ']' || ch === ')') depth--;
      else if (ch === ',' && depth === 0) break;
    }
    fields.set(key, m ? code.slice(start, j).trim() : 'method');
    i = j + 1;
  }
  return fields;
}

function findFlagObject(code: string): number {
  const direct = /(?:^|[;\n])\s*export\s+default\s*\{/m.exec(code);
  if (direct) return direct.index + direct[0].length - 1;
  const ident = /(?:^|[;\n])\s*export\s+default\s+([A-Za-z_$][\w$]*)\b/m.exec(code);
  if (ident?.[1]) {
    const decl = new RegExp(`\\b(?:const|let|var)\\s+${ident[1]}\\b[^=;]*=\\s*\\{`).exec(code);
    if (decl) return decl.index + decl[0].length - 1;
  }
  const typed = /:\s*FeatureFlag\b[^=;]*=\s*\{/.exec(code);
  return typed ? typed.index + typed[0].length - 1 : -1;
}

function collectConsts(code: string): Map<string, string> {
  const consts = new Map<string, string>();
  for (const m of code.matchAll(
    /\b(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=]+)?=\s*(['"][^'"\n]*['"]|-?\d+)/g,
  )) {
    if (m[1] && m[2]) consts.set(m[1], m[2]);
  }
  return consts;
}

function stripAssertion(expr: string): string {
  return expr.replace(/\s+(?:as|satisfies)\s+[\s\S]+$/, '').trim();
}

function resolveString(raw: string | undefined, consts: ReadonlyMap<string, string>) {
  if (raw === undefined) return undefined;
  const clean = stripAssertion(raw);
  const lit = /^(['"])([^'"\n]*)\1$/.exec(clean);
  if (lit) return lit[2];
  const viaConst = consts.get(clean);
  const constLit = viaConst ? /^(['"])([^'"\n]*)\1$/.exec(viaConst) : null;
  return constLit?.[2];
}

function resolveInt(raw: string | undefined, consts: ReadonlyMap<string, string>) {
  if (raw === undefined) return undefined;
  const clean = stripAssertion(raw);
  const candidate = consts.get(clean) ?? clean;
  return /^[1-9]\d*$/.test(candidate) ? Number(candidate) : undefined;
}

function stringArray(raw: string | undefined, consts: ReadonlyMap<string, string>): string[] {
  if (!raw) return [];
  const body = /^\[([\s\S]*)\]$/.exec(stripAssertion(raw))?.[1] ?? '';
  return body
    .split(',')
    .map((part) => resolveString(part.trim(), consts))
    .filter((v): v is string => typeof v === 'string' && v.length > 0);
}

function listTsRecursive(dir: string): string[] {
  const cached = dirCache.get(dir);
  if (cached) return cached;
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listTsRecursive(p));
    else if (e.name.endsWith('.ts') && !/\.(?:test|bench|d)\.ts$/.test(e.name)) out.push(p);
  }
  dirCache.set(dir, out);
  return out;
}

// Package trees and constant tables are read at most once per process; a report run is one
// snapshot of the tree, so caching by absolute path is safe.
const dirCache = new Map<string, string[]>();
const constCache = new Map<string, Map<string, string>>();

function fileConsts(path: string): Map<string, string> {
  let consts = constCache.get(path);
  if (!consts) {
    consts = collectConsts(stripComments(readFileSync(path, 'utf8')));
    constCache.set(path, consts);
  }
  return consts;
}

/**
 * Resolves a string constant imported into `fromAbs` (one hop): a relative module, or any
 * source file of an `@arcward/<pkg>` package. Returns `undefined` when it cannot be found.
 */
function resolveImportedString(
  root: string,
  fromAbs: string,
  code: string,
  ident: string,
): string | undefined {
  const imp = new RegExp(
    `import\\s*(?:type\\s+)?\\{[^}]*\\b${ident}\\b[^}]*\\}\\s*from\\s*['"]([^'"]+)['"]`,
  ).exec(code);
  const spec = imp?.[1];
  if (!spec) return undefined;
  let candidates: string[] = [];
  if (spec.startsWith('.')) {
    const base = join(fromAbs, '..', spec);
    candidates = [base, `${base}.ts`, join(base, 'index.ts')].filter(
      (p) => existsSync(p) && p.endsWith('.ts'),
    );
  } else if (spec.startsWith('@arcward/')) {
    const pkg = spec.slice('@arcward/'.length).split('/')[0] ?? '';
    candidates = listTsRecursive(join(root, 'packages', pkg, 'src'));
  }
  for (const file of candidates) {
    const value = resolveString(ident, fileConsts(file));
    if (value !== undefined) return value;
  }
  return undefined;
}

/** Parses one flag file's source text. `file` is the repo-relative path used in the report. */
export function parseFlagSource(file: string, source: string, root?: string): ParsedFlagFile {
  const code = stripComments(source);
  const consts = collectConsts(code);
  if (root) {
    // Fold imported string constants (e.g. `name: CRAFT_FLAG` from `@arcward/core`) into scope.
    for (const m of code.matchAll(/\b(name|task|stage)\s*:\s*([A-Z][A-Z0-9_]+)\b/g)) {
      const ident = m[2];
      if (!ident || consts.has(ident)) continue;
      const value = resolveImportedString(root, join(root, file), code, ident);
      if (value !== undefined) consts.set(ident, `'${value}'`);
    }
  }
  const open = findFlagObject(code);
  const fields = topLevelFields(code, open);
  const rawOwner = fields.get('ownerIssue');
  const ownerIssue = resolveInt(rawOwner, consts);

  let defaults: ParsedFlagFile['defaults'];
  const rawDefaults = fields.get('defaults');
  if (rawDefaults && rawDefaults !== 'undefined') {
    const dOpen = code.indexOf('{', code.indexOf(rawDefaults));
    const df = topLevelFields(code, dOpen);
    const group = resolveString(df.get('group'), consts);
    if (group) defaults = { group, order: resolveInt(df.get('order'), consts) };
  }

  let implies: string[] = [];
  const rawHub = fields.get('hub');
  if (rawHub && rawHub !== 'undefined') {
    const hOpen = code.indexOf('{', code.indexOf(rawHub));
    implies = stringArray(topLevelFields(code, hOpen).get('implies'), consts);
  }

  return {
    file,
    name: resolveString(fields.get('name'), consts),
    task: resolveString(fields.get('task'), consts),
    turnsOn: resolveString(fields.get('turnsOn'), consts),
    stage: resolveString(fields.get('stage'), consts) ?? fields.get('stage'),
    ownerIssue,
    ownerIssueRaw: rawOwner !== undefined && ownerIssue === undefined ? rawOwner : undefined,
    reviewBy: resolveString(fields.get('reviewBy'), consts),
    defaults,
    defaultEnabled: stripAssertion(fields.get('defaultEnabled') ?? '') === 'true',
    implies,
    hasHub: rawHub !== undefined && rawHub !== 'undefined',
    hasApply: fields.has('apply'),
    hasConfigure: fields.has('configure'),
  };
}

function toPosix(root: string, abs: string): string {
  return relative(root, abs).split(sep).join('/');
}

/** Flag files the runtime glob (`./*.ts`, non-recursive) would load, minus tests. */
function listFlagFiles(root: string): string[] {
  const dir = join(root, 'apps/web/src/flags');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.ts'))
    .map((e) => e.name)
    .filter((n) => !/\.(?:test|bench|d)\.ts$/.test(n))
    .sort()
    .map((n) => toPosix(root, join(dir, n)));
}

export function readFlagFiles(root: string): ParsedFlagFile[] {
  return listFlagFiles(root).map((rel) =>
    parseFlagSource(rel, readFileSync(join(root, rel), 'utf8'), root),
  );
}

/** Reads `DEFAULT_GROUP_POLICY` from `apps/web/src/skeleton/default-flags.ts` as text. */
export function readGroupPolicy(root: string): Map<string, GroupPolicy> {
  const out = new Map<string, GroupPolicy>();
  const path = join(root, 'apps/web/src/skeleton/default-flags.ts');
  if (!existsSync(path)) return out;
  const code = stripComments(readFileSync(path, 'utf8'));
  const at = /DEFAULT_GROUP_POLICY\b[^=]*=\s*\{/.exec(code);
  if (!at) return out;
  const fields = topLevelFields(code, at.index + at[0].length - 1);
  for (const [group, raw] of fields) {
    const flag = (k: string) => new RegExp(`\\b${k}\\s*:\\s*true\\b`).test(raw);
    out.set(group, {
      dropOnLowStart: flag('dropOnLowStart'),
      dropWhenHifiDisabled: flag('dropWhenHifiDisabled'),
      inSkeletonDefaults: flag('inSkeletonDefaults'),
      umbrella: /\bumbrella\s*:/.test(raw),
    });
  }
  return out;
}

/** Flag names exported by render passes (`export const flag = ...` in `packages/render/src/<id>/pass.ts`). */
export function readRenderPassFlags(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const dir = join(root, 'packages/render/src');
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const pass = join(dir, e.name, 'pass.ts');
    if (!e.isDirectory() || !existsSync(pass)) continue;
    const code = stripComments(readFileSync(pass, 'utf8'));
    const m = /export\s+const\s+flag\s*=\s*([^;\n]+)/.exec(code);
    if (!m?.[1]) continue;
    const ident = stripAssertion(m[1]);
    let name = resolveString(m[1], collectConsts(code));
    if (!name) name = resolveImportedString(root, pass, code, ident);
    if (!name) {
      // The constant may live in an unimported sibling module; look one file over.
      for (const sib of readdirSync(join(dir, e.name)).filter((f) => f.endsWith('.ts'))) {
        const sc = stripComments(readFileSync(join(dir, e.name, sib), 'utf8'));
        name = resolveString(ident, collectConsts(sc));
        if (name) break;
      }
    }
    if (name && FLAG_NAME_RE.test(name)) out.set(name, toPosix(root, pass));
  }
  return out;
}

/** Names in `RENDER_ONLY_DEFAULTS` and `SCENERY_DEFAULT_FLAGS` (default-on without a page file). */
export function readRenderOnlyDefaults(root: string): string[] {
  const names = new Set<string>();
  const files = [
    ['apps/web/src/skeleton/default-flags.ts', /RENDER_ONLY_DEFAULTS\b[^=]*=\s*\[/],
    ['apps/web/src/skeleton/scenery-defaults.ts', /SCENERY_DEFAULT_FLAGS\b[^=]*=\s*\[/],
  ] as const;
  for (const [rel, re] of files) {
    const path = join(root, rel);
    if (!existsSync(path)) continue;
    const code = readFileSync(path, 'utf8');
    const at = re.exec(code);
    if (!at) continue;
    const open = at.index + at[0].length - 1;
    const body = code.slice(open, matchingBrace(code, open));
    for (const m of body.matchAll(/(?:name:\s*)?'([a-z0-9-]+)'/g)) {
      if (m[1] && !/group|order/.test(m[1])) names.add(m[1]);
    }
  }
  // Group names appear as quoted values too; keep only names that are not default groups.
  for (const g of readGroupPolicy(root).keys()) names.delete(g);
  return [...names].sort();
}

export function fileBase(file: string): string {
  return basename(file);
}
