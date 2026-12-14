# 2026-12-14 — skip ephemeral .wrangler/tmp & tolerate ENOENT in auto-research repo walkers (#6109)

- **Issue:** `#6109` (`Closes #6109`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/fix-6109-wrangler-tmp-scan`

## Root Cause

During parallel Turbo runs (`@arcward/collector:test:node` alongside `@arcward/tool-bench:test:node`), `wrangler` creates and removes `apps/collector/.wrangler/tmp/bundle-*/middleware-loader.entry.ts` inside `apps/collector`. Both `tools/bench/src/auto-research/repo-wasm-scan.ts` (`walkFiles`) and `tools/bench/src/auto-research/wat-vs-ts.ts` (`walkWasmFiles`) skipped `node_modules`, `dist`, and `.turbo`, but walked dot-directories such as `.wrangler`, throwing `ENOENT` in `parseFileLinks` (`import-graph.ts:108`) when a transient bundle disappeared mid-scan.

## Fix

- **`tools/bench/src/auto-research/import-graph.ts`:** Added shared `walkRepoFiles`, `isTransientFsError`, and `emptyParsedFileLinks` helpers; skips all dot-directories (`entry.name.startsWith('.')`, including `.wrangler`, `.turbo`, `.logs`, `.vite`, `.git`), `node_modules`, `dist`, and optional `fixtures`, and ignores `ENOENT`/`ENOTDIR` races on ephemeral directories (also in `resolveGlobPattern`).
- **`tools/bench/src/auto-research/repo-wasm-scan.ts`:** Replaced duplicate `walkFiles` with shared `walkRepoFiles` and gracefully skips vanished ephemeral files (`ENOENT`/`ENOTDIR`) during parse/read loops.
- **`tools/bench/src/auto-research/wat-vs-ts.ts`:** Replaced duplicate `walkWasmFiles` with shared `walkRepoFiles` and skips vanished `.wasm` paths cleanly.
- **`tools/bench/src/auto-research/lifecycle.test.ts`:** Added regression test verifying `.wrangler/tmp/...` exclusion across `scanRepoWasmLifecycle` and `scanRepoWasmKernels` plus missing-directory resilience in `walkRepoFiles`.

## Verification

- Stage 1 off-GPU `pnpm check --strict --browser=none` passed on `9d30ac0cd` in `10 s` (`repo checks` `3.2 s`, `3/3` Turbo tasks `6.7 s`, `@arcward/tool-bench:test:node` `26/26` files / `163/163` tests including `lifecycle.test.ts` `9/9`).
- Stage 2 strict Metal 3 `pnpm check --strict` runs on the final pushed commit and is recorded on `PR #6134`.
