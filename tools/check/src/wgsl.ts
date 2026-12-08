// Static WGSL portability and binding-contract lint (#187, #165).
// Catches Apple Metal 3 compiler traps, WGSL reserved keywords, and FrameUniforms binding
// mismatches before shaders reach real GPU hardware.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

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
 * Extracts inline WGSL template literals tagged with `/* wgsl *\/` from a TypeScript file,
 * returning each snippet alongside its 1-based starting line in the host file.
 */
export function extractInlineWgsl(tsSource: string): { code: string; startLine: number }[] {
  const out: { code: string; startLine: number }[] = [];
  const marker = /\/\*\s*wgsl\s*\*\/\s*`/g;
  let m: RegExpExecArray | null = marker.exec(tsSource);
  while (m !== null) {
    const start = m.index + m[0].length;
    const startLine = lineAt(tsSource, start);
    let i = start;
    let body = '';
    while (i < tsSource.length) {
      const c = tsSource[i] as string;
      if (c === '\\') {
        body += tsSource.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (c === '`') break;
      if (c === '$' && tsSource[i + 1] === '{') {
        // Blank out TS interpolation while preserving newlines.
        let depth = 1;
        i += 2;
        body += '  ';
        while (i < tsSource.length && depth > 0) {
          const ch = tsSource[i] as string;
          if (ch === '{') depth++;
          else if (ch === '}') depth--;
          body += ch === '\n' ? '\n' : ' ';
          i++;
        }
        continue;
      }
      body += c;
      i++;
    }
    out.push({ code: body, startLine });
    marker.lastIndex = i + 1;
    m = marker.exec(tsSource);
  }
  return out;
}

/** Checks a single WGSL source string for portability and binding-contract issues. */
export function lintWgslSource(code: string, fileLabel: string, lineOffset = 0): string[] {
  const errors: string[] = [];
  const stripped = stripWgslComments(code);

  // Rule 1: Every `FrameUniforms` variable binding must be `@group(0) @binding(0) var<uniform>`.
  const frameBindRe =
    /(@group\s*\(\s*(\d+)\s*\)\s*@binding\s*\(\s*(\d+)\s*\)|@binding\s*\(\s*(\d+)\s*\)\s*@group\s*\(\s*(\d+)\s*\))\s*var(?:<([^>]+)>)?\s+[A-Za-z_]\w*\s*:\s*FrameUniforms\b/g;
  let fb: RegExpExecArray | null = frameBindRe.exec(stripped);
  while (fb !== null) {
    const group = fb[2] ?? fb[5];
    const binding = fb[3] ?? fb[4];
    const addrSpace = (fb[6] ?? '').trim();
    if (group !== '0' || binding !== '0' || addrSpace !== 'uniform') {
      const ln = lineOffset + lineAt(stripped, fb.index);
      errors.push(
        `${fileLabel}:${ln}: FrameUniforms must be bound at @group(0) @binding(0) var<uniform> (found @group(${group}) @binding(${binding}) var<${addrSpace}>)`,
      );
    }
    fb = frameBindRe.exec(stripped);
  }

  // Rule 2: Apple Metal 3 MTLCompiler crash guard (#165) — disallow passing fixed-size `array<...>`
  // by value into WGSL helper functions (except single-statement forwarding wrappers such as
  // legacy `lightSampleAt`, or lines annotated with `// wgsl-allow: array-by-value`).
  const fnRe = /\bfn\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/g;
  let fn: RegExpExecArray | null = fnRe.exec(stripped);
  while (fn !== null) {
    const fnName = fn[1] ?? '';
    const params = fn[2] ?? '';
    if (/\barray\s*</.test(params)) {
      const lineIdx = lineAt(stripped, fn.index);
      const rawLine = code.split('\n')[lineIdx - 1] ?? '';
      const prevLine = code.split('\n')[lineIdx - 2] ?? '';
      const allowed =
        rawLine.includes('wgsl-allow: array-by-value') ||
        prevLine.includes('wgsl-allow: array-by-value');
      // Inspect function body: allow a single-return forwarding wrapper like `lightSampleAt`
      // while flagging any non-trivial array-by-value helper (and flagging calls below).
      const afterSig = stripped.slice(fn.index + fn[0].length);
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
    fn = fnRe.exec(stripped);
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
      errors.push(...lintWgslSource(readFileSync(file, 'utf8'), label, 0));
    }
    for (const file of ts) {
      const src = readFileSync(file, 'utf8');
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
