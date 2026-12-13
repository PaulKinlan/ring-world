# 2026-12-13 — Fix `#5851`: assert `unboundedCount === 0` in render bench & enforce repo-wide `wasm-bounds` check

## Summary

Updated `packages/render/src/particles-and-wildlife.bench.ts` to assert `unboundedCount === 0` (replacing stale `15`), and added a permanent zero-unbounded-WASM repository check (`tools/check/src/wasm-bounds.ts`, wired into `tools/check/src/cli.ts`) so unbounded `(memory N)` declarations can never regress.

## Changes

- **`packages/render/src/particles-and-wildlife.bench.ts`**: Updated `expect(unboundedCount).toBe(15)` -> `expect(unboundedCount).toBe(0)`.
- **`tools/check/src/wasm-budget.ts`**: Exported existing WASM/WAT scanning utilities (`listWasmFiles`, `readVarUint`, `readName`, `walkWasmSections`, `stripWatCommentsAndStrings`, `toPosix`) without duplicating binary/source parsers.
- **`tools/check/src/wasm-bounds.ts` & `tools/check/src/wasm-bounds.test.ts`**: Added `scanWasmMemoryBounds()`, `findUnboundedWatMemories()`, and `checkWasmBounds()` checking every `.wasm` (sections 2 & 5) and `.wat` across `packages/`, `apps/`, and `demos/` for explicit maximum linear-memory page bounds (`(memory ... <initial> <max>)`).
- **`tools/check/src/cli.ts`**: Wired `checkWasmBounds(root)` into `runAll()`.

## Staging Note

Held Draft until `#5829` (`packages/worldgen` 26 modules), `#5830` (`packages/render` 13 modules), and `#5831` (`packages/sim` 7 modules) land on `main`.
