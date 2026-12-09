# 2026-12-09 — `tools/check` Static Guardrails (`wasm-budget` + `no-innerhtml`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-tools-check-wasm-and-dom-guards` (from `origin/main@dad45018`)
- **Refs:** `#2059`

## What Changed

Added two fast static guardrails to `tools/check/src/` and wired both into `runAll()` (`node tools/check/src/cli.ts`):

1. **`tools/check/src/wasm-budget.ts` (`checkWasmBudget`):**
   - Recursively inspects every `.wasm` binary under `packages/` (skipping `node_modules`, `dist`, and `fixtures`).
   - Enforces the synchronous `<= 4,096 B` binary size cap (`MAX_SYNC_WASM_BYTES = 4096`) and sibling `.wat` source file presence.
   - Parses binary headers (`\0asm`, version `1`) and LEB128 section headers/import entries directly in TypeScript (no external dependencies, no host WebAssembly runtime calls) to reject any unexpected WASM import: all new kernels and all `audio`/`render`/`sim`/`light` kernels must declare `0` WASM imports, while legacy deterministic sibling-WASM / `@arcward/detmath` links are constrained to the frozen `LEGACY_ALLOWED_WASM_IMPORTS` table (`detmath-trig.wasm`, `noise-tile.wasm`, and the `8` `worldgen` kernels linking `env.dsin`/`env.dcos`/`env.dexp`).
2. **`tools/check/src/no-innerhtml.ts` (`checkNoInnerHtml`):**
   - Scans non-test `.ts` files under `packages/ui/src` and `apps/web/src` (stripping comments and literal contents via `stripNonCode`) and rejects `.innerHTML =`, `.innerHTML +=`, `.outerHTML =`, `.outerHTML +=`, and `.insertAdjacentHTML(` DOM writes (`0` runtime hits across the repository).
3. **`tools/check/src/cli.ts` & `tools/check/src/wasm-and-dom.test.ts`:**
   - Wired `checkWasmBudget(root)` and `checkNoInnerHtml(root)` into `runAll(root)` and added 5 unit tests covering real-repo clean passes, oversized/corrupt/unbacked/imported WASM binaries, LEB128 parsing, and unsafe DOM HTML writes vs comments/strings/tests/comparisons.

## Measurements

- **Runtime overhead (`node -e` post-final-edit):**
  - `checkWasmBudget(root)` (`43` `.wasm` files): **`24.83 ms`**
  - `checkNoInnerHtml(root)`: **`58.73 ms`**
  - Combined added runtime: **`83.55 ms`** (`runAll`: `1,125.49 ms`, `0` errors)

## Checks Run (Post-Final Edit)

- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
- `pnpm --filter @arcward/tool-check test` — PASS (`6/6` files, `42/42` tests, `957ms`)
- `pnpm --filter @arcward/tool-check typecheck` — PASS
- `pnpm --filter @arcward/tool-check lint` — PASS (`29` files checked)
