// Static test-hygiene gates across `*.test.ts` and `*.browser.test.ts` (Refs #2047, #2528, #2575, #2609):
//   1. Forbids skipping browser tests (`skip(` / `skipIf(`) conditioned on `isSoftwareWebGpuAdapter`
//      (allow gating ONLY GPU timing assertions / `timestamp-query` on `!isSoftwareWebGpuAdapter(adapter)`).
//   2. Forbids flaky relative wall-clock speedup-ratio assertions (`expect(speedup).toBeGreaterThan*`,
//      `expect(tsMs / wasmMs).toBeGreaterThan*`, `expect(wasmMs).toBeLessThan(tsMs)`) per Rule 9;
//      tests must assert constant 10x `measureBudget().normalisedMs` ceilings and log speedups.
//   3. Requires `vi.dynamicImportSettled()` in `apps/web/src/**/*.test.ts` Node tests that `.apply(`
//      a lazy flag or trigger boot imports (#4662, #4723, #7545): otherwise a pending
//      dynamic import can still be loading when Vitest tears the worker down, which surfaces as an
//      `EnvironmentTeardownError` in a later test file under parallel test load.
import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { stripNonCode } from './determinism.ts';
import { readSnapshotStrippedCode, readSnapshotText } from './snapshot.ts';
import { GROUPS, listTs } from './workspace.ts';

const SW_ADAPTER_RE = /\b(?:isSoftwareWebGpuAdapter|isSoftwareWebGpuAdapterInfo|tierForAdapter)\b/;
const SW_FN_RE_SRC = '(?:isSoftwareWebGpuAdapter|isSoftwareWebGpuAdapterInfo)';
const SKIP_CALL_RE = /(?:\.\s*skipIf|\.\s*skip|\bskipIf)\s*\(/g;
const SKIP_CALL_TEST_RE = /(?:\.\s*skipIf|\.\s*skip|\bskipIf)\s*\(/;
const IF_STMT_RE = /\bif\s*\(/g;
const EXPECT_RE = /\bexpect\s*\(/g;
const MATCHER_STICKY_RE = /\s*(?:\.\s*not\s*)?\.\s*(toBe(?:Greater|Less)Than(?:OrEqual)?)\s*\(/y;
const MAYBE_TIMING_ASSERT_RE = /toBe(?:Greater|Less)Than/;

const SPEEDUP_IDENT_RE = /\b[\w$]*speedup[\w$]*\b/i;
const SPEEDUP_WORD_RE = /speedup/i;
const WASM_WORD_RE = /wasm/i;
const BUDGET_ASSIGN_RE =
  /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*(?:await\s+)?measureBudget\s*\(/g;
const TIMING_PROP_RE = /\b([A-Za-z_$][\w$]*)\s*\.\s*(?:ms|normalisedMs|normalizedMs)\b/g;
const TIMING_PROP_TEST_RE = /\.\s*(?:ms|normalisedMs|normalizedMs)\b/;

// Matches standalone timing variable names for WASM vs pure-TS/JS comparisons (never byte lengths/counts).
// Anchored on literal stems (no leading `[\w$]*` scan) to avoid linear-scan regex backtracking across whole files.
const WASM_TIMING_IDENT_RE =
  /(?:wasm[\w$]*(?:Ms|Us|Ns|Time|NormMs|PerMs|PerUs|PerNs)\b|\b(?:ms|us|ns|time|norm)[A-Z]?[\w$]*Wasm\b)/i;
const TS_TIMING_IDENT_RE =
  /(?:\b(?:ts|js|pure|ref|baseline|scalar)(?:[A-Z][\w$]*)?(?:Ms|Us|Ns|Time|NormMs|PerMs|PerUs|PerNs)\b|(?:Ts|Js|Pure|Ref|Baseline|Scalar)(?:Ms|Us|Ns|Time|NormMs|PerMs|PerUs|PerNs)\b|\b(?:ms|us|ns|time|norm)(?:Ts|Js|Pure|Ref|Baseline|Scalar)\b)/;

const IDENT_RE = /[A-Za-z_$][\w$]*/g;

function hasWasmTimingIdent(s: string): boolean {
  return WASM_WORD_RE.test(s) && WASM_TIMING_IDENT_RE.test(s);
}

function hasTsTimingIdent(s: string): boolean {
  return TS_TIMING_IDENT_RE.test(s);
}

function mightHaveSoftwareWebGpuSkip(source: string): boolean {
  return source.includes('skip') && SKIP_CALL_TEST_RE.test(source) && SW_ADAPTER_RE.test(source);
}

function mightHaveSpeedupRatioAssertion(source: string): boolean {
  if (!source.includes('expect') || !MAYBE_TIMING_ASSERT_RE.test(source)) return false;
  if (source.includes('measureBudget')) return true;
  if (SPEEDUP_WORD_RE.test(source)) return true;
  if (TIMING_PROP_TEST_RE.test(source)) return true;
  if (hasWasmTimingIdent(source)) return true;
  if (hasTsTimingIdent(source)) return true;
  return false;
}

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

function lineAt(code: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (code.charCodeAt(i) === 10) line++;
  }
  return line;
}

/** Finds matching closing delimiter (`)`, `}`, `]`) starting at `openIdx`, or -1 if unbalanced. */
function findMatching(code: string, openIdx: number, openCh: string, closeCh: string): number {
  let depth = 0;
  for (let i = openIdx; i < code.length; i++) {
    const ch = code[i];
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Extracts the first top-level comma-separated argument from a parenthesized argument list. */
function firstTopLevelArg(argList: string): string {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  for (let i = 0; i < argList.length; i++) {
    const ch = argList[i];
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '{') brace++;
    else if (ch === '}') brace--;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
    else if (ch === ',' && paren === 0 && brace === 0 && bracket === 0) {
      return argList.slice(0, i);
    }
  }
  return argList;
}

/** Splits an expression on a top-level `/` operator, returning `[lhs, rhs]` or `null`. */
function splitTopLevelDiv(expr: string): readonly [string, string] | null {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '{') brace++;
    else if (ch === '}') brace--;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
    else if (ch === '/' && paren === 0 && brace === 0 && bracket === 0) {
      return [expr.slice(0, i), expr.slice(i + 1)];
    }
  }
  return null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectSoftwareAdapterBindings(code: string): {
  readonly swTerms: Set<string>;
  readonly swProps: Set<string>;
  readonly tierVars: Set<string>;
} {
  const swTerms = new Set<string>(['isSoftwareWebGpuAdapter', 'isSoftwareWebGpuAdapterInfo']);
  const swProps = new Set<string>();
  const tierVars = new Set<string>();

  // 1. Direct variable declarations & assignments bound to `isSoftwareWebGpuAdapter[Info](...)`
  //    or `tierForAdapter(...).software` (skip ternaries like `const q = isSoftwareWebGpuAdapter(a) ? 'low' : 'high'`).
  const declRe = new RegExp(
    `(?:(?:const|let|var)\\s+)?([A-Za-z_$][\\w$]*)\\s*(?::[^=;{}\n]+)?=\\s*(?:!+\\s*)?(?:await\\s+)?(?:Boolean\\s*\\(\\s*)?${SW_FN_RE_SRC}\\s*\\(`,
    'g',
  );
  for (const m of code.matchAll(declRe)) {
    const name = m[1];
    if (!name) continue;
    const callOpen = m.index + m[0].length - 1;
    const callClose = findMatching(code, callOpen, '(', ')');
    if (callClose < 0) continue;
    const tailEnd = code.indexOf(';', callClose);
    const nlEnd = code.indexOf('\n', callClose);
    const endIdx =
      tailEnd >= 0 && (nlEnd < 0 || tailEnd < nlEnd) ? tailEnd : nlEnd >= 0 ? nlEnd : code.length;
    const tail = code.slice(callClose + 1, endIdx);
    if (tail.includes('?')) continue;
    swTerms.add(name);
  }

  // Track `const tier = tierForAdapter(...)` and `const soft = tierForAdapter(...).software` / `const { software } = tierForAdapter(...)`.
  const tierDeclRe =
    /(?:(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*(?::[^=;{}\n]+)?=\s*(?:!+\s*)?tierForAdapter\s*\(/g;
  for (const m of code.matchAll(tierDeclRe)) {
    const name = m[1];
    if (!name) continue;
    const callOpen = m.index + m[0].length - 1;
    const callClose = findMatching(code, callOpen, '(', ')');
    if (callClose < 0) continue;
    const tailEnd = code.indexOf(';', callClose);
    const nlEnd = code.indexOf('\n', callClose);
    const endIdx =
      tailEnd >= 0 && (nlEnd < 0 || tailEnd < nlEnd) ? tailEnd : nlEnd >= 0 ? nlEnd : code.length;
    const tail = code.slice(callClose + 1, endIdx);
    if (tail.includes('?')) continue;
    if (/^\s*\.\s*software\b/.test(tail)) {
      swTerms.add(name);
    } else {
      tierVars.add(name);
    }
  }

  // 2. Object properties bound directly to `isSoftwareWebGpuAdapter[Info](...)` (e.g. `{ software: isSoftwareWebGpuAdapter(a) }`).
  const propRe = new RegExp(
    `\\b([A-Za-z_$][\\w$]*)\\s*:\\s*(?:!+\\s*)?(?:await\\s+)?${SW_FN_RE_SRC}\\s*\\(`,
    'g',
  );
  for (const m of code.matchAll(propRe)) {
    const prop = m[1];
    if (prop) swProps.add(prop);
  }
  if (/\btierForAdapter\s*\(/.test(code)) {
    const tierDestructRe = /(?:const|let|var)\s*\{([^}]+)\}\s*=\s*tierForAdapter\s*\(/g;
    for (const m of code.matchAll(tierDestructRe)) {
      const fields = m[1];
      if (!fields) continue;
      for (const part of fields.split(',')) {
        const trimmed = part.trim();
        if (trimmed === 'software' || trimmed.startsWith('software=')) {
          swTerms.add('software');
        } else if (trimmed.startsWith('software:')) {
          const alias = trimmed.slice('software:'.length).split('=')[0]?.trim();
          if (alias && /^[A-Za-z_$][\w$]*$/.test(alias)) swTerms.add(alias);
        }
      }
    }
  }

  // 3. Helper functions whose body directly returns `isSoftwareWebGpuAdapter[Info](...)` or a tracked `swTerm`.
  const fnRe = /(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g;
  for (const m of code.matchAll(fnRe)) {
    const fnName = m[1];
    if (!fnName) continue;
    const paramOpen = m.index + m[0].length - 1;
    const paramClose = findMatching(code, paramOpen, '(', ')');
    if (paramClose < 0) continue;
    const bodyOpen = code.indexOf('{', paramClose);
    if (bodyOpen < 0) continue;
    const bodyClose = findMatching(code, bodyOpen, '{', '}');
    if (bodyClose < 0) continue;
    const body = code.slice(bodyOpen + 1, bodyClose);
    if (!SW_ADAPTER_RE.test(body)) continue;
    // Skip helpers returning an object like `{ available: true, software: isSoftwareWebGpuAdapter(...) }`.
    if (/\breturn\s*\{/.test(body)) continue;
    const returnsSw = new RegExp(
      `\\breturn\\s+(?:!+\\s*)?(?:await\\s+)?${SW_FN_RE_SRC}\\s*\\(`,
    ).test(body);
    let returnsAlias = false;
    if (!returnsSw) {
      for (const term of swTerms) {
        if (term === 'isSoftwareWebGpuAdapter' || term === 'isSoftwareWebGpuAdapterInfo') continue;
        if (new RegExp(`\\breturn\\s+(?:!+\\s*)?${escapeRegExp(term)}\\b`).test(body)) {
          returnsAlias = true;
          break;
        }
      }
    }
    if (returnsSw || returnsAlias) {
      swTerms.add(fnName);
    }
  }

  // 4. Local bindings assigned from a tracked `swTerm` helper call (e.g. `const isSoft = await isSoftwareWebGpu()`).
  if (swTerms.size > 2) {
    const termAlt = [...swTerms].map(escapeRegExp).join('|');
    const aliasRe = new RegExp(
      `(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*(?::[^=;{}\n]+)?=\\s*(?:!+\\s*)?(?:await\\s+)?(?:${termAlt})\\b`,
      'g',
    );
    for (const m of code.matchAll(aliasRe)) {
      const name = m[1];
      if (!name) continue;
      const stmtEnd = code.indexOf(';', m.index + m[0].length);
      const nlEnd = code.indexOf('\n', m.index + m[0].length);
      const endIdx =
        stmtEnd >= 0 && (nlEnd < 0 || stmtEnd < nlEnd) ? stmtEnd : nlEnd >= 0 ? nlEnd : code.length;
      const tail = code.slice(m.index + m[0].length, endIdx);
      if (tail.includes('?')) continue;
      swTerms.add(name);
    }
  }

  // 5. Destructured bindings of tracked software object properties (e.g. `const { software } = await getWebGpuTier()`).
  if (swProps.size > 0) {
    const destructRe = /(?:const|let|var)\s*\{([^}]+)\}\s*=/g;
    for (const m of code.matchAll(destructRe)) {
      const fields = m[1];
      if (!fields) continue;
      for (const part of fields.split(',')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx >= 0) {
          const propName = trimmed.slice(0, colonIdx).trim();
          const aliasName = trimmed
            .slice(colonIdx + 1)
            .split('=')[0]
            ?.trim();
          if (swProps.has(propName) && aliasName && /^[A-Za-z_$][\w$]*$/.test(aliasName)) {
            swTerms.add(aliasName);
          }
        } else {
          const propName = trimmed.split('=')[0]?.trim();
          if (propName && swProps.has(propName)) {
            swTerms.add(propName);
          }
        }
      }
    }
  }

  return { swTerms, swProps, tierVars };
}

function compileSoftwareAdapterExprRe(
  swTerms: ReadonlySet<string>,
  swProps: ReadonlySet<string>,
  tierVars: ReadonlySet<string>,
): RegExp {
  const parts: string[] = ['\\btierForAdapter\\s*\\([^)]*\\)\\s*\\.\\s*software\\b'];
  if (swTerms.size > 0) {
    parts.push(`(?<![.\\w$])(?:${[...swTerms].map(escapeRegExp).join('|')})\\b`);
  }
  if (swProps.size > 0) {
    parts.push(`\\.\\s*(?:${[...swProps].map(escapeRegExp).join('|')})\\b`);
  }
  if (tierVars.size > 0) {
    parts.push(
      `(?<![.\\w$])(?:${[...tierVars].map(escapeRegExp).join('|')})\\s*\\.\\s*software\\b`,
    );
  }
  return new RegExp(parts.join('|'));
}

function checkSoftwareWebGpuSkipsInStripped(rel: string, code: string): string[] {
  if (!mightHaveSoftwareWebGpuSkip(code)) return [];

  const { swTerms, swProps, tierVars } = collectSoftwareAdapterBindings(code);
  const swExprRe = compileSoftwareAdapterExprRe(swTerms, swProps, tierVars);
  const errors: string[] = [];
  const reportedLines = new Set<number>();

  const report = (idx: number, detail: string): void => {
    const line = lineAt(code, idx);
    if (reportedLines.has(line)) return;
    reportedLines.add(line);
    errors.push(
      `${rel}:${line}: skipping a browser test on software WebGPU (${detail}) is forbidden (#2528/#2575); run the test on SwiftShader and gate only hardware GPU timing assertions / timestamp-query on !isSoftwareWebGpuAdapter(adapter)`,
    );
  };

  // A. Direct condition arguments: `it.skipIf(isSoftwareWebGpuAdapter(...))`, `t.skip(isSoft)`
  for (const m of code.matchAll(SKIP_CALL_RE)) {
    const callOpen = m.index + m[0].length - 1;
    const callClose = findMatching(code, callOpen, '(', ')');
    if (callClose < 0) continue;
    const argText = code.slice(callOpen + 1, callClose).trim();
    if (argText.length > 0 && swExprRe.test(argText)) {
      report(m.index, `${m[0].trim()}${argText.slice(0, 60)})`);
    }
  }

  // B. Conditional `if (<swCond>) <branch>` whose branch invokes `.skip(` or `skipIf(`.
  for (const m of code.matchAll(IF_STMT_RE)) {
    const condOpen = m.index + m[0].length - 1;
    const condClose = findMatching(code, condOpen, '(', ')');
    if (condClose < 0) continue;
    const cond = code.slice(condOpen + 1, condClose);
    if (!swExprRe.test(cond)) continue;

    let bodyStart = condClose + 1;
    while (bodyStart < code.length && /\s/.test(code[bodyStart] as string)) bodyStart++;
    let bodyEnd = bodyStart;
    if (code[bodyStart] === '{') {
      const closeBrace = findMatching(code, bodyStart, '{', '}');
      if (closeBrace < 0) continue;
      bodyEnd = closeBrace + 1;
    } else {
      const semi = code.indexOf(';', bodyStart);
      const nl = code.indexOf('\n', bodyStart);
      bodyEnd = semi >= 0 && (nl < 0 || semi < nl) ? semi + 1 : nl >= 0 ? nl : code.length;
    }
    const branch = code.slice(bodyStart, bodyEnd);
    const skipMatch = /(?:\.\s*skip|\bskipIf)\s*\(/.exec(branch);
    if (skipMatch) {
      report(bodyStart + skipMatch.index, `if (${cond.trim().slice(0, 60)})`);
    }
  }

  // C. Short-circuit or ternary skip expressions: `isSoft && t.skip()`, `isSoft ? t.skip() : ...`.
  for (const m of code.matchAll(/\.\s*skip\s*\(/g)) {
    const line = lineAt(code, m.index);
    if (reportedLines.has(line)) continue;
    let stmtStart = m.index - 1;
    while (stmtStart >= 0 && !';{}\n'.includes(code[stmtStart] as string)) stmtStart--;
    const prefix = code.slice(stmtStart + 1, m.index);
    if (/(?:&&|\|\||\?)/.test(prefix) && swExprRe.test(prefix)) {
      report(m.index, prefix.trim().slice(0, 60));
    }
  }

  return errors;
}

/**
 * Gate 1: Rejects `skip(` / `skipIf(` calls conditioned on `isSoftwareWebGpuAdapter` in browser tests.
 * Gating ONLY GPU timing assertions / `timestamp-query` on `!isSoftwareWebGpuAdapter(adapter)` is allowed.
 */
export function checkSoftwareWebGpuSkipsInSource(rel: string, source: string): string[] {
  if (!mightHaveSoftwareWebGpuSkip(source)) return [];
  return checkSoftwareWebGpuSkipsInStripped(rel, stripNonCode(source));
}

interface TimingExprInfo {
  readonly sources: Set<string>;
  readonly hasWasmTiming: boolean;
  readonly hasTsTiming: boolean;
}

function analyzeTimingExpr(
  expr: string,
  budgetVars: ReadonlySet<string>,
  derivedTimingSources: ReadonlyMap<string, string>,
): TimingExprInfo {
  const sources = new Set<string>();
  let hasWasmTiming = hasWasmTimingIdent(expr);
  let hasTsTiming = hasTsTimingIdent(expr);

  if (TIMING_PROP_TEST_RE.test(expr)) {
    for (const m of expr.matchAll(TIMING_PROP_RE)) {
      const base = m[1];
      if (!base) continue;
      if (budgetVars.has(base)) {
        sources.add(base);
      }
      if (/wasm/i.test(base)) hasWasmTiming = true;
      else if (/(?:^|[^a-z])(?:ts|js|pure|ref|baseline|scalar)/i.test(base)) hasTsTiming = true;
    }
  }

  if (derivedTimingSources.size > 0) {
    for (const m of expr.matchAll(IDENT_RE)) {
      const id = m[0];
      const src = derivedTimingSources.get(id);
      if (src) {
        sources.add(src);
        if (/wasm/i.test(id) || /wasm/i.test(src)) hasWasmTiming = true;
        else if (
          /(?:^|[^a-z])(?:ts|js|pure|ref|baseline|scalar)/i.test(id) ||
          /(?:^|[^a-z])(?:ts|js|pure|ref|baseline|scalar)/i.test(src)
        ) {
          hasTsTiming = true;
        }
      }
    }
  }

  return { sources, hasWasmTiming, hasTsTiming };
}

function isTimingSide(info: TimingExprInfo): boolean {
  return info.sources.size > 0 || info.hasWasmTiming || info.hasTsTiming;
}

function checkSpeedupRatioAssertionsInStripped(rel: string, code: string): string[] {
  if (!mightHaveSpeedupRatioAssertion(code)) return [];

  // 1. Track variables bound directly to `measureBudget(...)`.
  const budgetVars = new Set<string>();
  if (code.includes('measureBudget')) {
    for (const m of code.matchAll(BUDGET_ASSIGN_RE)) {
      const name = m[1];
      if (name) budgetVars.add(name);
    }
  }

  // 2. Track derived scalar timing variables (`const wasmPerMs = mWasm.normalisedMs / N;`)
  //    and ratio variables (`const ratio = mTs.ms / mWasm.ms;`).
  const derivedTimingSources = new Map<string, string>();
  const ratioVars = new Set<string>();
  if (
    budgetVars.size > 0 ||
    TIMING_PROP_TEST_RE.test(code) ||
    hasWasmTimingIdent(code) ||
    hasTsTimingIdent(code)
  ) {
    const assignRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;{}\n]+)?=([^;{}\n]+)/g;
    for (const m of code.matchAll(assignRe)) {
      const name = m[1];
      const rhs = m[2];
      if (!name || !rhs || budgetVars.has(name)) continue;
      const div = splitTopLevelDiv(rhs);
      if (div) {
        const numInfo = analyzeTimingExpr(div[0], budgetVars, derivedTimingSources);
        const denInfo = analyzeTimingExpr(div[1], budgetVars, derivedTimingSources);
        if (isTimingSide(numInfo) && isTimingSide(denInfo)) {
          ratioVars.add(name);
          continue;
        }
        if (numInfo.sources.size === 1 && !isTimingSide(denInfo)) {
          const only = [...numInfo.sources][0];
          if (only) derivedTimingSources.set(name, only);
          continue;
        }
      }
      const info = analyzeTimingExpr(rhs, budgetVars, derivedTimingSources);
      if (info.sources.size === 1) {
        const only = [...info.sources][0];
        if (only) derivedTimingSources.set(name, only);
      }
    }
  }

  const ratioVarRe =
    ratioVars.size > 0
      ? new RegExp(`(?<![.\\w$])(?:${[...ratioVars].map(escapeRegExp).join('|')})\\b`)
      : null;

  const errors: string[] = [];
  const reportedLines = new Set<number>();
  const report = (idx: number, snippet: string): void => {
    const line = lineAt(code, idx);
    if (reportedLines.has(line)) return;
    reportedLines.add(line);
    errors.push(
      `${rel}:${line}: flaky relative wall-clock speedup-ratio assertion ('${snippet}') violates Rule 9 (#2609); assert constant 10x measureBudget().normalisedMs caps and print speedup via console.log/console.info`,
    );
  };

  for (const m of code.matchAll(EXPECT_RE)) {
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = findMatching(code, openIdx, '(', ')');
    if (closeIdx < 0) continue;

    MATCHER_STICKY_RE.lastIndex = closeIdx + 1;
    const matcherMatch = MATCHER_STICKY_RE.exec(code);
    if (!matcherMatch) continue;
    const matcherName = matcherMatch[1] as string;
    const rhsOpen = closeIdx + 1 + matcherMatch[0].length - 1;
    const rhsClose = findMatching(code, rhsOpen, '(', ')');
    if (rhsClose < 0) continue;

    const lhs = firstTopLevelArg(code.slice(openIdx + 1, closeIdx)).trim();
    const rhs = code.slice(rhsOpen + 1, rhsClose).trim();
    const compact = `expect(${lhs}).${matcherName}(${rhs})`.replace(/\s+/g, ' ').slice(0, 90);

    // 2a. Explicit `*speedup*` identifier or tracked timing-ratio variable on LHS.
    if (SPEEDUP_IDENT_RE.test(lhs) || ratioVarRe?.test(lhs)) {
      report(m.index, compact);
      continue;
    }

    // 2b. Inline ratio division on LHS (`expect(ts.ms / wasm.ms).toBeGreaterThan(...)`).
    const lhsDiv = splitTopLevelDiv(lhs);
    if (lhsDiv) {
      const numInfo = analyzeTimingExpr(lhsDiv[0], budgetVars, derivedTimingSources);
      const denInfo = analyzeTimingExpr(lhsDiv[1], budgetVars, derivedTimingSources);
      if (isTimingSide(numInfo) && isTimingSide(denInfo)) {
        report(m.index, compact);
        continue;
      }
    }

    // 2c. Direct paired timing comparison (`expect(wasmMs).toBeLessThan(tsMs)` or vice versa).
    const lhsInfo = analyzeTimingExpr(lhs, budgetVars, derivedTimingSources);
    const rhsInfo = analyzeTimingExpr(rhs, budgetVars, derivedTimingSources);
    if (!isTimingSide(lhsInfo) || !isTimingSide(rhsInfo)) continue;

    // Distinct `measureBudget` variables compared against each other (excluding `.runnerFactor`, already ignored).
    const distinctBudgetPair =
      lhsInfo.sources.size > 0 &&
      rhsInfo.sources.size > 0 &&
      ([...lhsInfo.sources].some((s) => !rhsInfo.sources.has(s)) ||
        [...rhsInfo.sources].some((s) => !lhsInfo.sources.has(s)));

    // Explicit WASM timing variable compared against TS/JS/ref timing variable.
    const wasmVsTsPair =
      (lhsInfo.hasWasmTiming && rhsInfo.hasTsTiming) ||
      (lhsInfo.hasTsTiming && rhsInfo.hasWasmTiming);

    if (distinctBudgetPair || wasmVsTsPair) {
      report(m.index, compact);
    }
  }

  return errors;
}

/**
 * Gate 2: Rejects flaky relative wall-clock speedup-ratio assertions in `*.test.ts` (Rule 9, #2609).
 * Constant `10x` `measureBudget().normalisedMs` caps and non-timing assertions remain allowed.
 */
export function checkSpeedupRatioAssertionsInSource(rel: string, source: string): string[] {
  if (!mightHaveSpeedupRatioAssertion(source)) return [];
  return checkSpeedupRatioAssertionsInStripped(rel, stripNonCode(source));
}

/** Workspace-relative directory holding lazy page feature flags (`apps/web/src/flags/<name>.ts`). */
export const WEB_FLAGS_DIR = 'apps/web/src/flags';
const WEB_SRC_PREFIX = 'apps/web/src/';

// `import x from './y.ts'`, `import x, { y } from '../flags/z.ts'`, `export { x } from '...'`.
const STATIC_IMPORT_SPEC_RE =
  /(?:^|[;\n}])\s*(?:import|export)\s+(?:type\s+)?[^;'"`]*?\bfrom\s*(['"])(\.\.?\/[^'"\n]+)\1/g;
// `await import('../flags/x.ts')` (the specifier itself, not a template literal).
const DYNAMIC_IMPORT_SPEC_RE = /\bimport\s*\(\s*(['"])(\.\.?\/[^'"\n]+)\1\s*\)/g;
// Calls `<expr>.apply(` / `<expr>?.apply(` / `<expr>.apply?.(` in stripped code.
const APPLY_CALL_RE = /(?:\?\.|\.)\s*apply\s*(?:\?\.)?\s*\(/g;
// A dynamic `import(` call in stripped flag source (strings/comments already blanked).
const DYNAMIC_IMPORT_CALL_RE = /(?<![\w$.])import\s*\(/;

const BOOT_CALL_RE = /(?<![\w$])(startApp|startBareRingView|attachLazyInput)\s*(?:\?\.)?\s*\(/g;

// A direct input test can replace the only lazy module and await the controller's import promise.
function settlesMockedInput(rel: string, source: string, code: string, index: number): boolean {
  const controller = /\bconst\s+(\w+)\s*=\s*$/.exec(code.slice(0, index))?.[1];
  if (!controller) return false;
  // Another test may reuse the same controller name for a different attachment.
  const next = code.indexOf('attachLazyInput', index + 1);
  const scope = code.slice(index, next < 0 ? undefined : next);
  if (!new RegExp(`\\bawait\\s+${controller}\\.ready\\b`).test(scope)) return false;
  for (const mock of code.matchAll(/\bvi\.mock\s*\(/g)) {
    const args = source.slice(mock.index + mock[0].length);
    const spec = /^\s*['"](\.\.?\/[^'"\n]*input-boot\.ts)['"]\s*,/.exec(args)?.[1];
    if (spec && toPosix(join(dirname(rel), spec)) === 'apps/web/src/input-boot.ts') return true;
  }
  return false;
}

function mightNeedDynamicImportSettled(rel: string, source: string): boolean {
  // `dynamicImportSettled` is checked on comment/string-stripped code later, so a mention that
  // only appears in a comment (e.g. a TODO) does not satisfy the gate.
  return (
    rel.startsWith(WEB_SRC_PREFIX) &&
    rel.endsWith('.test.ts') &&
    !rel.endsWith('.browser.test.ts') &&
    (source.includes('apply') || /startApp|startBareRingView|attachLazyInput/.test(source))
  );
}

/**
 * Returns the workspace-relative paths of every `apps/web/src/flags/<name>.ts` module the test at
 * `rel` imports via a relative static (`import … from`) or dynamic (`import('…')`) specifier.
 */
export function collectImportedWebFlagModules(rel: string, source: string): string[] {
  const testDir = dirname(rel);
  const found = new Set<string>();
  const consider = (spec: string | undefined): void => {
    if (!spec) return;
    const target = toPosix(join(testDir, spec));
    if (!target.startsWith(`${WEB_FLAGS_DIR}/`)) return;
    if (target.slice(WEB_FLAGS_DIR.length + 1).includes('/')) return;
    if (!target.endsWith('.ts') || target.endsWith('.test.ts')) return;
    found.add(target);
  };
  for (const m of source.matchAll(STATIC_IMPORT_SPEC_RE)) consider(m[2]);
  for (const m of source.matchAll(DYNAMIC_IMPORT_SPEC_RE)) consider(m[2]);
  return [...found].sort();
}

/** True when stripped flag-module code issues a dynamic `import(...)` (comments/strings ignored). */
export function flagSourceHasDynamicImport(flagSource: string): boolean {
  if (!flagSource.includes('import')) return false;
  return DYNAMIC_IMPORT_CALL_RE.test(stripNonCode(flagSource));
}

/**
 * Gate 3: Rejects `apps/web/src/**` Node tests that trigger boot imports or apply
 * a lazy feature flag whose module issues a dynamic `import(...)`, yet never await
 * `vi.dynamicImportSettled()` (#4662, #4723). `flagHasDynamicImport` receives each imported
 * `apps/web/src/flags/<name>.ts` workspace-relative path and reports whether it lazy-loads code.
 */
export function checkDynamicImportTeardownInSource(
  rel: string,
  source: string,
  flagHasDynamicImport: (flagRel: string) => boolean,
): string[] {
  if (!mightNeedDynamicImportSettled(rel, source)) return [];
  const code = stripNonCode(source);
  if (/\bdynamicImportSettled\b/.test(code)) return [];
  const report = (index: number, trigger: string): string[] => [
    `${rel}:${lineAt(code, index)}: calls ${trigger} but never awaits vi.dynamicImportSettled() (#4662/#4723); add \`afterEach(async () => { await vi.dynamicImportSettled(); })\` so lazy imports settle before Vitest tears the worker down`,
  ];
  for (const call of code.matchAll(BOOT_CALL_RE)) {
    if (call[1] === 'attachLazyInput' && settlesMockedInput(rel, source, code, call.index))
      continue;
    return report(call.index, `${call[1]}() which triggers dynamic imports`);
  }
  APPLY_CALL_RE.lastIndex = 0;
  const applyMatch = APPLY_CALL_RE.exec(code);
  if (!applyMatch) return [];

  const lazyFlags = collectImportedWebFlagModules(rel, source).filter((flagRel) =>
    flagHasDynamicImport(flagRel),
  );
  if (lazyFlags.length === 0) return [];

  const names = lazyFlags.map((f) => f.slice(WEB_FLAGS_DIR.length + 1)).join(', ');
  return report(
    applyMatch.index,
    `.apply( on lazy flag(s) [${names}] whose module issues a dynamic import()`,
  );
}

/**
 * Runs all three test-hygiene gates across every `*.test.ts` file under `dirs`
 * (defaults to workspace `apps`, `packages`, `tools`).
 */
export function checkTestHygiene(root: string, dirs: readonly string[] = GROUPS): string[] {
  const errors: string[] = [];
  const flagDynamicImportCache = new Map<string, boolean>();
  const flagHasDynamicImport = (flagRel: string): boolean => {
    const cached = flagDynamicImportCache.get(flagRel);
    if (cached !== undefined) return cached;
    const abs = resolve(root, flagRel);
    const has = existsSync(abs) && flagSourceHasDynamicImport(readSnapshotText(abs));
    flagDynamicImportCache.set(flagRel, has);
    return has;
  };

  for (const dir of dirs) {
    for (const file of listTs(join(root, dir))) {
      if (!file.endsWith('.test.ts')) continue;
      const src = readSnapshotText(file);
      const rel = toPosix(relative(root, file));
      const checkSw = file.endsWith('.browser.test.ts') && mightHaveSoftwareWebGpuSkip(src);
      const checkSpeedup = mightHaveSpeedupRatioAssertion(src);
      const checkTeardown = mightNeedDynamicImportSettled(rel, src);
      if (!checkSw && !checkSpeedup && !checkTeardown) continue;

      if (checkSw || checkSpeedup) {
        const code = readSnapshotStrippedCode(file, stripNonCode);
        if (checkSw) {
          errors.push(...checkSoftwareWebGpuSkipsInStripped(rel, code));
        }
        if (checkSpeedup) {
          errors.push(...checkSpeedupRatioAssertionsInStripped(rel, code));
        }
      }
      if (checkTeardown) {
        errors.push(...checkDynamicImportTeardownInSource(rel, src, flagHasDynamicImport));
      }
    }
  }
  return errors;
}
