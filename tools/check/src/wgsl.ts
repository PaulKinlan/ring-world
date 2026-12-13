// Static WGSL portability and binding-contract lint (#187, #165).
// Catches Apple Metal 3 compiler traps, WGSL reserved keywords, and FrameUniforms binding
// mismatches before shaders reach real GPU hardware.
import { existsSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { regexMayStart } from './determinism.ts';
import { readSnapshotText } from './snapshot.ts';

/**
 * WGSL 1.0 reserved words most likely to be accidentally used as struct/param identifiers
 * (e.g. `meta` hit during render-terrain). Kept strictly to reserved-only keywords that are
 * never valid WGSL declaration names.
 */
const WGSL_RESERVED_IDENTIFIERS = new Set(
  (
    'abstract active alignas alignof as asm catch class co_await co_return co_yield compl ' +
    'const_assert_disabled debugger decltype delete demote do dynamic_cast enum explicit export ' +
    'extends extern external filter final finally friend from fxgroup get goto groupshared highp ' +
    'impl implements import inline instanceof interface layout lowp macro match mediump meta ' +
    'mod module move mut mutable namespace new nil noexcept noinline nointerpolation noperspective ' +
    'null nullptr of operator package packoffset partition pass patch pixelfragment precise ' +
    'precision premerge priv protected pub public readonly ref regardless register ' +
    'reinterpret_cast require resource restrict self set shared sizeof smooth snorm static ' +
    'static_assert static_cast std subroutine super target template this thread_local throw ' +
    'trait try type typedef typeid typename typeof union unless unorm unsafe unsized use using ' +
    'varying virtual volatile wgsl where with writeonly yield'
  ).split(' '),
);

/** Strips WGSL line (`//`) and nested block (`/* ... *\/`) comments, preserving line numbers. */
export function stripWgslComments(src: string): string {
  let out = '';
  let blockDepth = 0;
  for (let i = 0; i < src.length; ) {
    const c = src[i] as string;
    const d = src[i + 1];
    if (blockDepth > 0) {
      if ((c === '/' && d === '*') || (c === '*' && d === '/')) {
        blockDepth += c === '/' ? 1 : -1;
        out += '  ';
        i += 2;
      } else {
        out += c === '\n' ? '\n' : ' ';
        i++;
      }
    } else if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') {
        out += ' ';
        i++;
      }
    } else if (c === '/' && d === '*') {
      blockDepth = 1;
      out += '  ';
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function lineAt(src: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (src[i] === '\n') line++;
  return line;
}

/**
 * Skips a quoted JS/TS string literal starting at `start` (`'` or `"`), returning the index
 * immediately after the closing quote (or newline/EOF if unterminated).
 */
function skipTsString(src: string, start: number): number {
  const quote = src[start];
  let i = start + 1;
  while (i < src.length && src[i] !== quote && src[i] !== '\n') {
    if (src[i] === '\\' && i + 1 < src.length) {
      i += 2;
      continue;
    }
    i++;
  }
  return i < src.length && src[i] === quote ? i + 1 : i;
}

/**
 * Skips a TS `${...}` template interpolation starting right after `${`, respecting nested
 * braces, comments, strings, regex literals, and nested template literals. Appends
 * newline-preserving blanks into `out` and also extracts any nested `/* wgsl *\/` templates
 * into `extracted`, returning the index right after the matching `}`.
 */
function skipTsInterpolation(
  src: string,
  start: number,
  out: string[],
  extracted: { code: string; startLine: number }[],
): number {
  let i = start;
  let depth = 1;
  let exprCode = '';
  const templates: number[] = [];
  let inTemplate = false;
  const blankRange = (a: number, b: number) => {
    for (let k = a; k < b; k++) out.push(src[k] === '\n' ? '\n' : ' ');
  };
  while (i < src.length && (inTemplate || depth > 0)) {
    const ch = src[i] as string;
    const nx = src[i + 1];
    if (inTemplate) {
      if (ch === '\\' && i + 1 < src.length) {
        blankRange(i, i + 2);
        i += 2;
      } else if (ch === '`') {
        inTemplate = false;
        out.push(' ');
        exprCode += '_';
        i++;
      } else if (ch === '$' && nx === '{') {
        inTemplate = false;
        templates.push(0);
        out.push(' ', ' ');
        exprCode += '  ';
        i += 2;
      } else {
        out.push(ch === '\n' ? '\n' : ' ');
        i++;
      }
      continue;
    }
    if (ch === '/' && nx !== '/' && nx !== '*' && regexMayStart(exprCode)) {
      const s = i;
      i = skipTsRegex(src, i);
      blankRange(s, i);
      exprCode += '_';
    } else if (ch === '/' && nx === '/') {
      const s = i;
      while (i < src.length && src[i] !== '\n') i++;
      blankRange(s, i);
      exprCode += ' ';
    } else if (ch === '/' && nx === '*') {
      const s = i;
      const end = src.indexOf('*/', i + 2);
      if (end === -1) {
        blankRange(s, src.length);
        return src.length;
      }
      const comment = src.slice(i, end + 2);
      i = end + 2;
      blankRange(s, i);
      exprCode += ' ';
      if (/^\/\*\s*wgsl\s*\*\/$/.test(comment)) {
        const wsStart = i;
        let j = i;
        while (j < src.length && /\s/.test(src[j] as string)) j++;
        if (src[j] === '`') {
          blankRange(wsStart, j + 1);
          i = readMarkedWgslTemplate(src, j + 1, extracted, out);
          exprCode += '_';
        }
      }
    } else if (ch === "'" || ch === '"') {
      const s = i;
      i = skipTsString(src, i);
      blankRange(s, i);
      exprCode += '_';
    } else if (ch === '`') {
      inTemplate = true;
      out.push(' ');
      i++;
    } else {
      if (templates.length > 0) {
        const top = templates.length - 1;
        if (ch === '{') templates[top] = (templates[top] as number) + 1;
        else if (ch === '}') {
          if (templates[top] === 0) {
            templates.pop();
            inTemplate = true;
            out.push(' ');
            exprCode += ' ';
            i++;
            continue;
          }
          templates[top] = (templates[top] as number) - 1;
        }
      } else {
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
      }
      out.push(ch === '\n' ? '\n' : ' ');
      exprCode += ch;
      i++;
    }
  }
  return i;
}

/**
 * Reads a `/* wgsl *\/` template body starting right after its opening backtick, pushes the
 * extracted snippet into `extracted`, optionally appends newline-preserving blanks to
 * `outerBlank`, and returns the index right after the closing backtick (or EOF).
 */
function readMarkedWgslTemplate(
  src: string,
  start: number,
  extracted: { code: string; startLine: number }[],
  outerBlank?: string[],
): number {
  const startLine = lineAt(src, start);
  const body: string[] = [];
  let i = start;
  while (i < src.length) {
    const ch = src[i] as string;
    if (ch === '\\' && i + 1 < src.length) {
      body.push(src.slice(i, i + 2));
      if (outerBlank) {
        outerBlank.push(' ', src[i + 1] === '\n' ? '\n' : ' ');
      }
      i += 2;
      continue;
    }
    if (ch === '`') {
      if (outerBlank) outerBlank.push(' ');
      i++;
      break;
    }
    if (ch === '$' && src[i + 1] === '{') {
      body.push('  ');
      const interpStart = i;
      i = skipTsInterpolation(src, i + 2, body, extracted);
      if (outerBlank) {
        for (let k = interpStart; k < i; k++) outerBlank.push(src[k] === '\n' ? '\n' : ' ');
      }
      continue;
    }
    body.push(ch);
    if (outerBlank) outerBlank.push(ch === '\n' ? '\n' : ' ');
    i++;
  }
  extracted.push({ code: body.join(''), startLine });
  return i;
}

/** Skips a regex literal starting at `/` (outside comments/strings), returning the index after `/`. */
function skipTsRegex(src: string, start: number): number {
  let i = start + 1;
  let inClass = false;
  while (i < src.length && src[i] !== '\n' && (inClass || src[i] !== '/')) {
    if (src[i] === '\\' && i + 1 < src.length && src[i + 1] !== '\n') {
      i += 2;
      continue;
    }
    if (src[i] === '[') inClass = true;
    else if (src[i] === ']') inClass = false;
    i++;
  }
  return i < src.length && src[i] === '/' ? i + 1 : i;
}

/**
 * Extracts inline WGSL template literals tagged with `/* wgsl *\/` from a TypeScript file,
 * ignoring markers inside TS comments, strings, or regexes, while still traversing executable
 * `${...}` expressions inside unmarked templates. Returns each snippet alongside its 1-based
 * starting line in the host file.
 */
export function extractInlineWgsl(tsSource: string): { code: string; startLine: number }[] {
  const out: { code: string; startLine: number }[] = [];
  const n = tsSource.length;
  let i = 0;
  let codeSoFar = '';
  const templates: number[] = [];
  let inTemplate = false;
  while (i < n) {
    const c = tsSource[i] as string;
    const d = tsSource[i + 1];
    if (inTemplate) {
      if (c === '\\' && i + 1 < n) {
        i += 2;
      } else if (c === '`') {
        inTemplate = false;
        codeSoFar += '_';
        i++;
      } else if (c === '$' && d === '{') {
        inTemplate = false;
        templates.push(0);
        codeSoFar += '  ';
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    if (c === '/' && d !== '/' && d !== '*' && regexMayStart(codeSoFar)) {
      i = skipTsRegex(tsSource, i);
      codeSoFar += '_';
    } else if (c === '/' && d === '/') {
      while (i < n && tsSource[i] !== '\n') i++;
      codeSoFar += ' ';
    } else if (c === "'" || c === '"') {
      i = skipTsString(tsSource, i);
      codeSoFar += '_';
    } else if (c === '`') {
      inTemplate = true;
      i++;
    } else if (c === '/' && d === '*') {
      const end = tsSource.indexOf('*/', i + 2);
      if (end === -1) break;
      const comment = tsSource.slice(i, end + 2);
      i = end + 2;
      codeSoFar += ' ';
      if (!/^\/\*\s*wgsl\s*\*\/$/.test(comment)) continue;
      let j = i;
      while (j < n && /\s/.test(tsSource[j] as string)) j++;
      if (tsSource[j] !== '`') continue;
      i = readMarkedWgslTemplate(tsSource, j + 1, out);
      codeSoFar += '_';
    } else {
      if (templates.length > 0) {
        const top = templates.length - 1;
        if (c === '{') templates[top] = (templates[top] as number) + 1;
        else if (c === '}') {
          if (templates[top] === 0) {
            templates.pop();
            inTemplate = true;
            codeSoFar += ' ';
            i++;
            continue;
          }
          templates[top] = (templates[top] as number) - 1;
        }
      }
      codeSoFar += c;
      i++;
    }
  }
  return out;
}

/** Parses a WGSL integer literal (decimal or 0x hex with optional i/u suffix) into a number. */
function parseWgslInt(raw: string | undefined): number {
  if (!raw) return Number.NaN;
  return Number(raw.trim().replace(/[iu]$/i, ''));
}

function findMatchingDelim(s: string, openIdx: number, openCh: string, closeCh: string): number {
  let depth = 1;
  for (let i = openIdx + 1; i < s.length; i++) {
    if (s[i] === openCh) depth++;
    else if (s[i] === closeCh && --depth === 0) return i;
  }
  return -1;
}

/** Splits WGSL comma-separated lists, respecting `(...)`, `[...]`, and optional `<...>` type args. */
function splitWgslArgs(src: string, trackAngle: boolean): string[] {
  const out: string[] = [];
  let angle = 0;
  let paren = 0;
  let bracket = 0;
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (trackAngle && c === '<') angle++;
    else if (trackAngle && c === '>' && angle > 0) angle--;
    else if (c === '(') paren++;
    else if (c === ')' && paren > 0) paren--;
    else if (c === '[') bracket++;
    else if (c === ']' && bracket > 0) bracket--;
    else if (c === ',' && angle === 0 && paren === 0 && bracket === 0) {
      out.push(src.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = src.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

type MatrixScope = {
  readonly structMats: Map<string, Set<string>>;
  readonly varTypes: Map<string, string>;
  readonly matVars: Set<string>;
};
type FnSpan = { index: number; name: string; params: string; bodyStart: number; bodyEnd: number };

const MAT_TYPE_RE = /^mat[234]x[234](?:\s*<\s*[A-Za-z_]\w*\s*>|[fh])?$/;
const MAT_CTOR_RE = /^mat[234]x[234](?:\s*<\s*[A-Za-z_]\w*\s*>|[fh])?\s*\(/;
const FRAME_MAT_FIELDS = new Set(['viewProj', 'invViewProj', 'prevViewProj', 'cloudShadow']);

function isMatrixExpr(expr: string, scope: MatrixScope): boolean {
  let s = expr.trim();
  while (
    s.startsWith('(') &&
    s.endsWith(')') &&
    findMatchingDelim(s, 0, '(', ')') === s.length - 1
  ) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return false;
  if (MAT_CTOR_RE.test(s)) return findMatchingDelim(s, s.indexOf('('), '(', ')') === s.length - 1;
  if (/^[A-Za-z_]\w*$/.test(s)) return scope.matVars.has(s);
  const mem = /^([A-Za-z_]\w*)\.([A-Za-z_]\w*)$/.exec(s);
  if (!mem) return false;
  const [, obj = '', field = ''] = mem;
  const st = scope.varTypes.get(obj);
  return Boolean(
    (st && scope.structMats.get(st)?.has(field)) ||
      (obj === 'frame' && FRAME_MAT_FIELDS.has(field)),
  );
}

function recordMatrixDecl(
  scope: MatrixScope,
  name: string,
  ty: string,
  rhs: string,
  reset: boolean,
): void {
  if (MAT_TYPE_RE.test(ty) || (!/^[A-Za-z_]\w*$/.test(ty) && rhs && isMatrixExpr(rhs, scope))) {
    scope.matVars.add(name);
    scope.varTypes.delete(name);
  } else if (/^[A-Za-z_]\w*$/.test(ty)) {
    scope.varTypes.set(name, ty);
    scope.matVars.delete(name);
  } else if (reset) {
    scope.matVars.delete(name);
    scope.varTypes.delete(name);
  }
}

function scanDecls(src: string, scope: MatrixScope, reset: boolean): void {
  const re =
    /\b(?:var\s*(?:<[^>]+>)?|let|const|override)\s+([A-Za-z_]\w*)(?:\s*:\s*([^=;]+))?(?:\s*=\s*([^;]+))?;/g;
  for (let dm = re.exec(src); dm !== null; dm = re.exec(src)) {
    recordMatrixDecl(scope, dm[1] ?? '', (dm[2] ?? '').trim(), (dm[3] ?? '').trim(), reset);
  }
}

function collectWgslFunctions(stripped: string): FnSpan[] {
  const out: FnSpan[] = [];
  const fnRe = /\bfn\s+([A-Za-z_]\w*)\s*\(/g;
  for (let fn = fnRe.exec(stripped); fn !== null; fn = fnRe.exec(stripped)) {
    const openP = fn.index + fn[0].length - 1;
    const closeP = findMatchingDelim(stripped, openP, '(', ')');
    if (closeP < 0) break;
    const brace = stripped.indexOf('{', closeP + 1);
    const end = brace >= 0 ? findMatchingDelim(stripped, brace, '{', '}') : -1;
    out.push({
      index: fn.index,
      name: fn[1] ?? '',
      params: stripped.slice(openP + 1, closeP),
      bodyStart: brace,
      bodyEnd: end,
    });
    fnRe.lastIndex = closeP + 1;
  }
  return out;
}

function scanStructsAndDecls(
  stripped: string,
  fns: readonly FnSpan[],
  scope: MatrixScope,
  reservedOut?: { errors: string[]; fileLabel: string; lineOffset: number },
): void {
  const structRe = /\bstruct\s+([A-Za-z_]\w*)\s*\{([^}]*)\}/g;
  for (let m = structRe.exec(stripped); m !== null; m = structRe.exec(stripped)) {
    const name = m[1] ?? '';
    const body = m[2] ?? '';
    const bodyStart = m.index + m[0].indexOf('{') + 1;
    const fields = scope.structMats.get(name) ?? new Set<string>();
    const fieldRe = /(?:^|[,;\n])\s*(?:@\w+(?:\([^)]*\))?\s*)*([A-Za-z_]\w*)\s*:\s*([^,;\n]+)/g;
    for (let fm = fieldRe.exec(body); fm !== null; fm = fieldRe.exec(body)) {
      const ident = fm[1] ?? '';
      if (reservedOut && WGSL_RESERVED_IDENTIFIERS.has(ident)) {
        reservedOut.errors.push(
          `${reservedOut.fileLabel}:${reservedOut.lineOffset + lineAt(stripped, bodyStart + fm.index)}: '${ident}' is a reserved WGSL keyword and cannot be used as a struct member name`,
        );
      }
      if (MAT_TYPE_RE.test((fm[2] ?? '').trim())) fields.add(ident);
    }
    if (fields.size > 0) scope.structMats.set(name, fields);
  }
  let moduleOnly = '';
  let cursor = 0;
  for (const fn of fns) {
    if (fn.bodyStart < 0 || fn.bodyEnd < 0 || fn.bodyStart < cursor) continue;
    moduleOnly += stripped.slice(cursor, fn.bodyStart);
    cursor = fn.bodyEnd + 1;
  }
  scanDecls(moduleOnly + stripped.slice(cursor), scope, false);
}

function checkSelectCalls(
  stripped: string,
  fns: readonly FnSpan[],
  fileLabel: string,
  lineOffset: number,
  external?: { structMats: Map<string, Set<string>>; varTypes: Map<string, string> },
): string[] {
  const errors: string[] = [];
  const modScope: MatrixScope = {
    structMats: new Map(external?.structMats),
    varTypes: new Map(external?.varTypes),
    matVars: new Set(),
  };
  scanStructsAndDecls(stripped, fns, modScope, { errors, fileLabel, lineOffset });
  const fnScopes = fns
    .filter((fn) => fn.bodyStart >= 0 && fn.bodyEnd >= 0)
    .map((fn) => {
      const scope: MatrixScope = {
        structMats: modScope.structMats,
        varTypes: new Map(modScope.varTypes),
        matVars: new Set(modScope.matVars),
      };
      for (const p of splitWgslArgs(fn.params, true)) {
        const colon = p.indexOf(':');
        if (colon < 0) continue;
        const ident = p
          .slice(0, colon)
          .replace(/(?:@\w+(?:\([^)]*\))?\s*)+/g, '')
          .trim();
        recordMatrixDecl(scope, ident, p.slice(colon + 1).trim(), '', true);
      }
      scanDecls(stripped.slice(fn.bodyStart, fn.bodyEnd + 1), scope, true);
      return { start: fn.bodyStart, end: fn.bodyEnd + 1, scope };
    });
  const selRe = /\bselect\s*\(/g;
  for (let sm = selRe.exec(stripped); sm !== null; sm = selRe.exec(stripped)) {
    if (/\bfn\s+$/.test(stripped.slice(Math.max(0, sm.index - 8), sm.index))) continue;
    const close = findMatchingDelim(stripped, sm.index + sm[0].length - 1, '(', ')');
    if (close < 0) continue;
    const args = splitWgslArgs(stripped.slice(sm.index + sm[0].length, close), false);
    if (args.length < 3) continue;
    const scope = fnScopes.find((f) => sm.index >= f.start && sm.index < f.end)?.scope ?? modScope;
    const [a0 = '', a1 = '', cond = 'cond'] = args;
    if (isMatrixExpr(a0, scope) || isMatrixExpr(a1, scope)) {
      errors.push(
        `${fileLabel}:${lineOffset + lineAt(stripped, sm.index)}: select() on matrix type is invalid in WGSL/Tint/Metal 3 (use \`var m = ${a0}; if (${cond}) { m = ${a1}; }\`)`,
      );
    }
  }
  return errors;
}

/** Checks a single WGSL source string for portability and binding-contract issues. */
export function lintWgslSource(
  code: string,
  fileLabel: string,
  lineOffset = 0,
  external?: { structMats: Map<string, Set<string>>; varTypes: Map<string, string> },
): string[] {
  const errors: string[] = [];
  const stripped = stripWgslComments(code);

  // Rule 1: `FrameUniforms` must bind at `@group(0) @binding(0) var<uniform>`.
  const intLit = '(?:0[xX][0-9a-fA-F]+|\\d+)[iuIU]?';
  const frameBindRe = new RegExp(
    `(@group\\s*\\(\\s*(${intLit})\\s*\\)\\s*@binding\\s*\\(\\s*(${intLit})\\s*\\)|@binding\\s*\\(\\s*(${intLit})\\s*\\)\\s*@group\\s*\\(\\s*(${intLit})\\s*\\))\\s*var\\s*(?:<([^>]+)>)?\\s+[A-Za-z_]\\w*\\s*:\\s*FrameUniforms\\b`,
    'g',
  );
  for (let fb = frameBindRe.exec(stripped); fb !== null; fb = frameBindRe.exec(stripped)) {
    const groupRaw = fb[2] ?? fb[5];
    const bindingRaw = fb[3] ?? fb[4];
    const addrSpace = (fb[6] ?? '').trim();
    if (parseWgslInt(groupRaw) !== 0 || parseWgslInt(bindingRaw) !== 0 || addrSpace !== 'uniform') {
      errors.push(
        `${fileLabel}:${lineOffset + lineAt(stripped, fb.index)}: FrameUniforms must be bound at @group(0) @binding(0) var<uniform> (found @group(${groupRaw}) @binding(${bindingRaw}) var<${addrSpace}>)`,
      );
    }
  }

  // Rule 2: Disallow non-trivial fixed-size `array<...>` by-value params (#165).
  const rawLines = code.split('\n');
  const fns = collectWgslFunctions(stripped);
  for (const fn of fns) {
    const hasArrayParam = splitWgslArgs(fn.params, true).some((p) => {
      const colon = p.indexOf(':');
      return colon >= 0 && /^array\s*</.test(p.slice(colon + 1).trim());
    });
    if (!hasArrayParam) continue;
    const lineIdx = lineAt(stripped, fn.index);
    const allowed =
      (rawLines[lineIdx - 1] ?? '').includes('wgsl-allow: array-by-value') ||
      (rawLines[lineIdx - 2] ?? '').includes('wgsl-allow: array-by-value');
    const body =
      fn.bodyStart >= 0 && fn.bodyEnd >= 0
        ? stripped.slice(fn.bodyStart + 1, fn.bodyEnd).trim()
        : '';
    if (!allowed && !/^return\s+[A-Za-z_]\w*\s*\([^;{}]*\)\s*;$/.test(body)) {
      errors.push(
        `${fileLabel}:${lineOffset + lineIdx}: fn '${fn.name}' takes fixed-size array<...> by value (triggers Apple Metal 3 MTLCompiler crash #165; unpack vec4 arguments instead)`,
      );
    }
  }

  // Rule 2b: Never call legacy array-by-value `lightSampleAt(` — use `lightSampleAtVec4(`.
  const legacyCallRe = /\blightSampleAt\s*\(/g;
  for (let lc = legacyCallRe.exec(stripped); lc !== null; lc = legacyCallRe.exec(stripped)) {
    if (!/\bfn\s+$/.test(stripped.slice(Math.max(0, lc.index - 8), lc.index))) {
      errors.push(
        `${fileLabel}:${lineOffset + lineAt(stripped, lc.index)}: call lightSampleAtVec4(l0, l1, l2, ...) instead of lightSampleAt(array, ...) to avoid Apple Metal 3 MTLCompiler crash (#165)`,
      );
    }
  }

  // Rule 3 + Rule 4: Reserved struct keywords & invalid `select(matCxR)` on Tint/Dawn/Metal 3.
  errors.push(...checkSelectCalls(stripped, fns, fileLabel, lineOffset, external));

  return errors;
}

/** Runs WGSL portability & binding checks across all packages in `root`. */
export function checkWgsl(root: string, roots = ['packages', 'apps']): string[] {
  const sources: Array<{ code: string; label: string; lineOffset: number }> = [];
  const modScope: MatrixScope = { structMats: new Map(), varTypes: new Map(), matVars: new Set() };
  const addSource = (code: string, label: string, lineOffset: number) => {
    sources.push({ code, label, lineOffset });
    const stripped = stripWgslComments(code);
    scanStructsAndDecls(stripped, collectWgslFunctions(stripped), modScope);
  };
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (e.name === 'node_modules' || e.name === 'fixtures' || e.name === 'dist') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.wgsl'))
        addSource(readSnapshotText(p), relative(root, p).replace(/\\/g, '/'), 0);
      else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')) {
        const src = readSnapshotText(p);
        if (!src.includes('wgsl')) continue;
        const label = relative(root, p).replace(/\\/g, '/');
        for (const s of extractInlineWgsl(src)) addSource(s.code, label, s.startLine - 1);
      }
    }
  };
  for (const rel of roots) walk(resolve(root, rel));
  return sources.flatMap((s) =>
    lintWgslSource(s.code, s.label, s.lineOffset, {
      structMats: modScope.structMats,
      varTypes: modScope.varTypes,
    }),
  );
}
