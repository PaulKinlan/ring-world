# 2026-12-12 — Static WGSL `select(matCxR)` Compiler-Trap Guard (`#5376`, `#4722`)

## Context

Tint/Dawn on Apple Metal 3 WebGPU rejects `select(falseVal, trueVal, cond)` when `falseVal`/`trueVal` have matrix types (`mat2x2`, `mat3x3`, `mat4x4`, `matCxR<T>`, `matCxRf`, `matCxRh`). That WGSL portability trap surfaced three separate times (`#5537`, `#5543`, `#5546`) because `tools/check/src/wgsl.ts` checked `FrameUniforms`, array-by-value parameters, and reserved struct keywords, but not matrix arguments inside `select(...)`.

## Changes

- **[tools/check/src/wgsl.ts](file:///tools/check/src/wgsl.ts)** (`646 <= 656` allowlist cap):
  - Unified function span collection (`collectWgslFunctions`) and struct + module declaration scanning (`scanStructsAndDecls`), scoping function-local parameters and `let`/`var`/`const` bindings without leaking locals across functions.
  - Added `checkSelectCalls` / `isMatrixExpr`: tracks `mat[234]x[234](<T>|[fh])?` declarations, inferred bindings (`let m = vcfg.cloudMatrix;`), struct matrix fields (both local and cross-file via `checkWgsl`, plus built-in `FrameUniforms` matrix fields `viewProj`, `invViewProj`, `prevViewProj`, `cloudShadow`), and unindexed `matCxR(...)` constructor expressions; flags any `select(a, b, cond)` whose `a` or `b` is a matrix with an actionable rewrite (`var m = a; if (cond) { m = b; }`), while ignoring vector/scalar selects, matrix column-indexed vectors (`m[0]`), comments, and string/regex literals.
- **[tools/check/src/wgsl.test.ts](file:///tools/check/src/wgsl.test.ts)** (`260` LOC):
  - Added positive unit tests for explicit/inferred locals, function params, struct fields, direct `matCxR(...)` constructors, comparisons in `cond`, and cross-file header+`.wgsl` detection (`checkWgsl`), plus negative tests for vectors/scalars, matrix column indexing, per-function variable shadowing, and comments.
  - Verified `0` false positives across every `.wgsl` and inline `/* wgsl */` template in `packages/` and `apps/`.
- **[docs/log/2026-12-12-check-wgsl-select-matrix-guard.md](file:///docs/log/2026-12-12-check-wgsl-select-matrix-guard.md)** (this log).

## Verification

- `pnpm install --frozen-lockfile --prefer-offline && ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` (`0` browser suites affected, `0` Chromium needed):
  - `repo checks: passed in 4.0 s` (`21/21` checks incl. `wgsl`)
  - `@arcward/tool-check`: `lint` (`67` files, `40 ms`), `tsc --noEmit`, `test:node` **`20/20` files / `158/158` tests in `6.92 s`** (`src/wgsl.test.ts` **`8/8`** passing on all live repo shaders with `0` false positives)
  - Preceding commit check: `pnpm check passed on b59f2afe4 in 14 s` (followed by log-only update verified with `pnpm check --strict`).
