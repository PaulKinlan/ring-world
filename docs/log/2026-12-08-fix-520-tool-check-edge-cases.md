# 2026-12-08 — Fix #520: `tools/check` WGSL, import-scanner, and determinism-stripper edge cases

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Issue:** `#520` (`bug(tool-check): WGSL array-by-value lint misses attributed params, checkImports scans comments, and stripNonCode drops newlines`)
- **Branch:** `antigravity/fix-520-tool-check-edge-cases`

## Context

Audited `tools/logs/**`, `tools/trace/**`, and `tools/check/**`. Filed three zero-duplicate `found` issues (`#520` `tools/check`, `#521` `tools/logs`, `#522` `tools/trace`) and claimed `#520` (highest impact: CI guardrails enforced on every PR).

## Changes Made

- **`tools/check/src/wgsl.ts`:**
  - Replaced `fnRe = /\bfn\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/g` with balanced parenthesis scanning (`fnHeadRe`), so functions with attributed parameters (`@builtin(position)`, `@location(0)`) no longer truncate the parameter list and bypass the Apple Metal 3 `array<...>` by-value crash guard (`#165`).
  - Replaced raw regex matching in `extractInlineWgsl` with a lexical TS scanner skipping line comments, non-WGSL block comments, string literals, regex literals, and non-WGSL templates, and skipping strings/comments/nested templates inside `${...}` interpolations so braces inside string literals do not prematurely end extraction.
- **`tools/check/src/imports.ts`:**
  - Added `stripNonImportCode` (blanking comments, regex literals, template literal text, and non-import strings while retaining specifiers after `from`, `import`, and `import(`) and ran it before `IMPORT_RE` so quotes/semicolons inside comments in multi-line imports no longer hide deep/undeclared imports and example imports in comments/strings no longer cause false positives.
- **`tools/check/src/determinism.ts`:**
  - Exported `regexMayStart` for reuse by `imports.ts` and `wgsl.ts`.
  - Fixed `stripNonCode` so unterminated string/regex literals hitting `\n` or EOF (and trailing `\` at EOF in templates) preserve exact newlines and string length instead of overwriting `\n` or appending an extra `_`.
- **`tools/check/src/checks.test.ts` & `tools/check/src/wgsl.test.ts`:**
  - Added regression tests for all four fixes.

## Verification

- `node tools/check/src/cli.ts`: passed across the full repository (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/tool-check run typecheck`: passed
- `pnpm --filter @arcward/tool-check run lint`: 13 files, 0 issues
- `pnpm --filter @arcward/tool-check test`: 2/2 files, 19/19 tests passed (`241 ms`)
