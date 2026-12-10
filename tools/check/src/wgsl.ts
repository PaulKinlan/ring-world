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
const WGSL_RESERVED_IDENTIFIERS = new Set([
  'abstract',
  'active',
  'alignas',
  'alignof',
  'as',
  'asm',
  'catch',
  'class',
  'co_await',
  'co_return',
  'co_yield',
  'compl',
  'const_assert_disabled',
  'debugger',
  'decltype',
  'delete',
  'demote',
  'do',
  'dynamic_cast',
  'enum',
  'explicit',
  'export',
  'extends',
  'extern',
  'external',
  'filter',
  'final',
  'finally',
  'friend',
  'from',
  'fxgroup',
  'get',
  'goto',
  'groupshared',
  'highp',
  'impl',
  'implements',
  'import',
  'inline',
  'instanceof',
  'interface',
  'layout',
  'lowp',
  'macro',
  'match',
  'mediump',
  'meta',
  'mod',
  'module',
  'move',
  'mut',
  'mutable',
  'namespace',
  'new',
  'nil',
  'noexcept',
  'noinline',
  'nointerpolation',
  'noperspective',
  'null',
  'nullptr',
  'of',
  'operator',
  'package',
  'packoffset',
  'partition',
  'pass',
  'patch',
  'pixelfragment',
  'precise',
  'precision',
  'premerge',
  'priv',
  'protected',
  'pub',
  'public',
  'readonly',
  'ref',
  'regardless',
  'register',
  'reinterpret_cast',
  'require',
  'resource',
  'restrict',
  'self',
  'set',
  'shared',
  'sizeof',
  'smooth',
  'snorm',
  'static',
  'static_assert',
  'static_cast',
  'std',
  'subroutine',
  'super',
  'target',
  'template',
  'this',
  'thread_local',
  'throw',
  'trait',
  'try',
  'type',
  'typedef',
  'typeid',
  'typename',
  'typeof',
  'union',
  'unless',
  'unorm',
  'unsafe',
  'unsized',
  'use',
  'using',
  'varying',
  'virtual',
  'volatile',
  'wgsl',
  'where',
  'with',
  'writeonly',
  'yield',
]);

/** Strips WGSL line (`//`) and nested block (`/* ... *\/`) comments, preserving line numbers. */
export function stripWgslComments(src: string): string {
  let out = '';
  let i = 0;
  let blockDepth = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i] as string;
    const d = src[i + 1];
    if (blockDepth > 0) {
      if (c === '/' && d === '*') {
        blockDepth++;
        out += '  ';
        i += 2;
      } else if (c === '*' && d === '/') {
        blockDepth--;
        out += '  ';
        i += 2;
      } else {
        out += c === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') {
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

/** Splits a WGSL parameter list by top-level commas, respecting nested `<...>` and `(...)`. */
function splitTopLevelParams(params: string): string[] {
  const out: string[] = [];
  let angle = 0;
  let paren = 0;
  let start = 0;
  for (let i = 0; i < params.length; i++) {
    const c = params[i];
    if (c === '<') angle++;
    else if (c === '>' && angle > 0) angle--;
    else if (c === '(') paren++;
    else if (c === ')' && paren > 0) paren--;
    else if (c === ',' && angle === 0 && paren === 0) {
      out.push(params.slice(start, i));
      start = i + 1;
    }
  }
  const tail = params.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/** Returns true if any function parameter has a top-level `array<...>` type passed by value. */
function hasByValueArrayParam(params: string): boolean {
  for (const param of splitTopLevelParams(params)) {
    const colon = param.indexOf(':');
    if (colon < 0) continue;
    const typeExpr = param.slice(colon + 1).trim();
    if (/^array\s*</.test(typeExpr)) return true;
  }
  return false;
}

/** Checks a single WGSL source string for portability and binding-contract issues. */
export function lintWgslSource(code: string, fileLabel: string, lineOffset = 0): string[] {
  const errors: string[] = [];
  const stripped = stripWgslComments(code);

  // Rule 1: Every `FrameUniforms` variable binding must be `@group(0) @binding(0) var<uniform>`.
  // Supports optional whitespace before `<uniform>` and WGSL integer suffixes (e.g. `0u`, `0i`, `0x0u`).
  const intLit = '(?:0[xX][0-9a-fA-F]+|\\d+)[iuIU]?';
  const frameBindRe = new RegExp(
    `(@group\\s*\\(\\s*(${intLit})\\s*\\)\\s*@binding\\s*\\(\\s*(${intLit})\\s*\\)|@binding\\s*\\(\\s*(${intLit})\\s*\\)\\s*@group\\s*\\(\\s*(${intLit})\\s*\\))\\s*var\\s*(?:<([^>]+)>)?\\s+[A-Za-z_]\\w*\\s*:\\s*FrameUniforms\\b`,
    'g',
  );
  let fb: RegExpExecArray | null = frameBindRe.exec(stripped);
  while (fb !== null) {
    const groupRaw = fb[2] ?? fb[5];
    const bindingRaw = fb[3] ?? fb[4];
    const group = parseWgslInt(groupRaw);
    const binding = parseWgslInt(bindingRaw);
    const addrSpace = (fb[6] ?? '').trim();
    if (group !== 0 || binding !== 0 || addrSpace !== 'uniform') {
      const ln = lineOffset + lineAt(stripped, fb.index);
      errors.push(
        `${fileLabel}:${ln}: FrameUniforms must be bound at @group(0) @binding(0) var<uniform> (found @group(${groupRaw}) @binding(${bindingRaw}) var<${addrSpace}>)`,
      );
    }
    fb = frameBindRe.exec(stripped);
  }

  // Rule 2: Apple Metal 3 MTLCompiler crash guard (#165) — disallow passing fixed-size `array<...>`
  // by value into WGSL helper functions (except single-statement forwarding wrappers such as
  // legacy `lightSampleAt`, pointer parameters like `ptr<function, array<...>>`, or lines
  // annotated with `// wgsl-allow: array-by-value`).
  // Match balanced parentheses so attributed params like `@location(0)` or `@builtin(vertex_index)`
  // never truncate the parameter list.
  const rawLines = code.split('\n');
  const fnHeadRe = /\bfn\s+([A-Za-z_]\w*)\s*\(/g;
  let fn: RegExpExecArray | null = fnHeadRe.exec(stripped);
  while (fn !== null) {
    const fnName = fn[1] ?? '';
    const openParen = fn.index + fn[0].length;
    let parenDepth = 1;
    let closeParen = openParen;
    while (closeParen < stripped.length && parenDepth > 0) {
      const ch = stripped[closeParen];
      if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth--;
      closeParen++;
    }
    if (parenDepth !== 0) break;
    const params = stripped.slice(openParen, closeParen - 1);
    if (hasByValueArrayParam(params)) {
      const lineIdx = lineAt(stripped, fn.index);
      const rawLine = rawLines[lineIdx - 1] ?? '';
      const prevLine = rawLines[lineIdx - 2] ?? '';
      const allowed =
        rawLine.includes('wgsl-allow: array-by-value') ||
        prevLine.includes('wgsl-allow: array-by-value');
      // Inspect function body: allow a single-return forwarding wrapper like `lightSampleAt`
      // while flagging any non-trivial array-by-value helper (and flagging calls below).
      const afterSig = stripped.slice(closeParen);
      const braceStart = afterSig.indexOf('{');
      let isTrivialForwarder = false;
      if (braceStart >= 0) {
        let depth = 1;
        let p = braceStart + 1;
        while (p < afterSig.length && depth > 0) {
          if (afterSig[p] === '{') depth++;
          else if (afterSig[p] === '}') depth--;
          p++;
        }
        const body = afterSig.slice(braceStart + 1, p - 1).trim();
        isTrivialForwarder = /^return\s+[A-Za-z_]\w*\s*\([^;{}]*\)\s*;$/.test(body);
      }
      if (!allowed && !isTrivialForwarder) {
        const ln = lineOffset + lineIdx;
        errors.push(
          `${fileLabel}:${ln}: fn '${fnName}' takes fixed-size array<...> by value (triggers Apple Metal 3 MTLCompiler crash #165; unpack vec4 arguments instead)`,
        );
      }
    }
    fnHeadRe.lastIndex = closeParen;
    fn = fnHeadRe.exec(stripped);
  }

  // Rule 2b: Never call the legacy array-by-value `lightSampleAt(` in shaders — use `lightSampleAtVec4(`.
  const legacyCallRe = /\blightSampleAt\s*\(/g;
  let lc: RegExpExecArray | null = legacyCallRe.exec(stripped);
  while (lc !== null) {
    // Ignore the declaration `fn lightSampleAt(` itself.
    const prefix = stripped.slice(Math.max(0, lc.index - 8), lc.index);
    if (!/\bfn\s+$/.test(prefix)) {
      const ln = lineOffset + lineAt(stripped, lc.index);
      errors.push(
        `${fileLabel}:${ln}: call lightSampleAtVec4(l0, l1, l2, ...) instead of lightSampleAt(array, ...) to avoid Apple Metal 3 MTLCompiler crash (#165)`,
      );
    }
    lc = legacyCallRe.exec(stripped);
  }

  // Rule 3: Reserved WGSL keywords as struct field names (`struct Foo { ... meta: vec4<u32>, }`).
  const structRe = /\bstruct\s+[A-Za-z_]\w*\s*\{([^}]*)\}/g;
  let st: RegExpExecArray | null = structRe.exec(stripped);
  while (st !== null) {
    const body = st[1] ?? '';
    const bodyStart = st.index + st[0].indexOf('{') + 1;
    const memberRe = /(?:^|[,;\n])\s*(?:@\w+(?:\([^)]*\))?\s*)*([A-Za-z_]\w*)\s*:/g;
    let mem: RegExpExecArray | null = memberRe.exec(body);
    while (mem !== null) {
      const ident = mem[1] ?? '';
      if (WGSL_RESERVED_IDENTIFIERS.has(ident)) {
        const ln = lineOffset + lineAt(stripped, bodyStart + mem.index);
        errors.push(
          `${fileLabel}:${ln}: '${ident}' is a reserved WGSL keyword and cannot be used as a struct member name`,
        );
      }
      mem = memberRe.exec(body);
    }
    st = structRe.exec(stripped);
  }

  return errors;
}

function listShaderFiles(dir: string): { wgsl: string[]; ts: string[] } {
  const wgsl: string[] = [];
  const ts: string[] = [];
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'fixtures' || e.name === 'dist') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.wgsl')) wgsl.push(p);
      else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')) ts.push(p);
    }
  };
  walk(dir);
  return { wgsl: wgsl.sort(), ts: ts.sort() };
}

/** Runs WGSL portability & binding checks across all packages in `root`. */
export function checkWgsl(root: string, roots = ['packages', 'apps']): string[] {
  const errors: string[] = [];
  for (const rel of roots) {
    const { wgsl, ts } = listShaderFiles(resolve(root, rel));
    for (const file of wgsl) {
      const label = relative(root, file).replace(/\\/g, '/');
      errors.push(...lintWgslSource(readSnapshotText(file), label, 0));
    }
    for (const file of ts) {
      const src = readSnapshotText(file);
      if (!src.includes('wgsl')) continue;
      const snippets = extractInlineWgsl(src);
      if (snippets.length === 0) continue;
      const label = relative(root, file).replace(/\\/g, '/');
      for (const s of snippets) {
        errors.push(...lintWgslSource(s.code, label, s.startLine - 1));
      }
    }
  }
  return errors;
}
