# 2026-12-11 — `perf-5009-parallel-pass-init` (`Refs #5009`)

- **Tool / Model:** Antigravity (`render-post`, `auto`)
- **Issue:** `Refs #5009` (parallelize `Renderer.#initPasses` and `#mountAdditionalPasses`)
- **Branch:** `antigravity/perf-5009-parallel-pass-init` (off `origin/main` `a2199a6ff`)

## What Changed

1. **`packages/render/src/frame/renderer.ts`:**
   - Exported `PASS_INIT_CONCURRENCY = 8`.
   - Extracted `#initPassBatch(slots, device, ring, isStale)` shared by both `#initPasses` and `#mountAdditionalPasses`, replacing the strictly serial `for (const s of candidates) { await this.#initSinglePass(...); }` loop (up to 89 serial `createRenderPipelineAsync` + `gpuErrorScope` round-trips on boot) with a bounded worker pool of up to `PASS_INIT_CONCURRENCY = 8` concurrent pass initializers.
   - Preserves all safety invariants:
     - `gpuErrorScope` in `@arcward/obs` runs synchronously around each pass's synchronous `init()` prefix, so error-scope push/pop stacks never interleave across concurrent awaits.
     - Results are written by candidate index (`results[idx]`) and sorted via `sortPassesInOrder(this.#passes)`, keeping mount order 100% deterministic.
     - Per-pass sync/async init failures remain isolated, destroyed, recorded in `#droppedSlots`, and reported via `obs.error`.
     - Mid-batch `destroy()` or `setRing()` cancellation halts queued slots immediately and destroys every already-resolved and in-flight pass once settled (zero leaked GPU resources).
2. **`packages/render/src/frame/renderer.test.ts`:**
   - Added a comprehensive unit test verifying bounded concurrency (`peakActive === PASS_INIT_CONCURRENCY`), balanced synchronous `gpuErrorScope` depth (`<= 2`, `0` across awaits), isolated sync + async init failures, deterministic ascending `pass.order` mount order, zero GPU leaks on mid-batch `destroy()`, and concurrent `#mountAdditionalPasses` on open -> closed-cylinder transitions.

## Verification

### Off-GPU Checks (Draft / Part-1 Audit)
- `biome check packages/render/src/frame/`: clean (`41` files, `0` errors).
- `tsc --noEmit -p packages/render/tsconfig.json`: clean (`0` errors).
- `vitest --project node --repeats 5 src/frame/renderer.test.ts`: **`16/16 × 6` PASS**.
- `vitest --project node src/frame/`: **`14/14` files / `97/97` tests PASS**.
- `pnpm check --browser=none`: **PASS** (`19/19` repo checks, `7/7` tasks — `@arcward/render:lint`, `typecheck`, `test:node` `305/305`; `@arcward/web:lint`, `typecheck`, `test:node` **`323/323` / `1,903/1,903`**, `build`).

### Chromium & Real Metal 3 Verification
- Queued for `[chromium-slot]` full uncached `pnpm check` (`@arcward/render:test:browser`, incl. `src/frame/renderer.browser.test.ts`) alongside `PR #5051`, plus boot-to-world timing verification on `[gpu-lock]`.
