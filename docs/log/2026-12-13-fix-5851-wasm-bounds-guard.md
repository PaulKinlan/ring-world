# 2026-12-13 — Fix `#5851`: assert `unboundedCount === 0` in render bench & enforce repo-wide `wasm-bounds` check

## Summary

Updated `packages/render/src/particles-and-wildlife.bench.ts` to assert `unboundedCount === 0` (replacing stale `15`), and added a permanent zero-unbounded-WASM repository check (`tools/check/src/wasm-bounds.ts`, wired into `tools/check/src/cli.ts`) so unbounded `(memory N)` declarations can never regress.

## Changes

- **`packages/render/src/particles-and-wildlife.bench.ts`**: Updated `expect(unboundedCount).toBe(15)` -> `expect(unboundedCount).toBe(0)`.
- **`tools/check/src/wasm-budget.ts`**: Exported existing WASM/WAT scanning utilities (`listWasmFiles`, `readVarUint`, `readName`, `walkWasmSections`, `stripWatCommentsAndStrings`, `toPosix`) without duplicating binary/source parsers.
- **`tools/check/src/wasm-bounds.ts` & `tools/check/src/wasm-bounds.test.ts`**: Added `scanWasmMemoryBounds()`, `findUnboundedWatMemories()`, and `checkWasmBounds()` checking every `.wasm` (sections 2 & 5) and `.wat` across `packages/`, `apps/`, and `demos/` for explicit maximum linear-memory page bounds (`(memory ... <initial> <max>)`).
- **`tools/check/src/cli.ts`**: Wired `checkWasmBounds(root)` into `runAll()`.

## Verification (Post-Unblock)

- Merged `origin/main` (`2ad964969`, with `#5829`, `#5830`, `#5831` landed).
- `ARCWARD_NODE_ONLY=1 pnpm --filter @arcward/render exec vitest bench --run src/particles-and-wildlife.bench.ts`: 29/29 render `.wasm` kernels bounded (`unbounded=0`, `pages=167`).
- `pnpm --filter @arcward/tool-check exec vitest run src/cli.test.ts src/wasm-bounds.test.ts`: `runAll(REPO_ROOT)` returns `[]` (`0` unbounded WASM errors repo-wide).
- Full `env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` executed on final head.
