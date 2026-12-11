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

### Real Apple Metal 3 Verification (`apple · metal-3`, `sw=false`, `0` errors)
- **Balanced `ABBA` `macbook-great-bare-high` (`2429×1518`, `origin/main` `c3fa92495` vs `PASS_INIT_CONCURRENCY = 8`):**
  - Pre-world `gpu.tonemap` frames during `#initPasses`: **`19, 19 -> 8, 7`** (median **`19.0 -> 7.5`**, **`-60.5%`** / `~2.5×` faster `#initPasses`).
  - Rendered world `gpu.terrain` frames in the first 2 s: **`49, 48 -> 59, 55`** (`+17%`, `0` errors).
- **Balanced 8-run `ABBAABBA` fresh-browser cold boot (`ref-high-day`, `1440×900@2x`, `0` errors):**
  - Wall time to first world frame (`__arcwardShotReady`, `settleMs=0`): **`3363.3 -> 3185.7 ms`** (**`-177.6 ms` / `-5.3%`**).

### Chromium Verification
- Targeted Apple Metal 3 WebGPU suite (`pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/renderer.browser.test.ts src/frame/worker.browser.test.ts`): **`2/2` files, `10/10` tests PASS in `6.13 s`** (`renderer.browser.test.ts` `9/9` in `103 ms`, `worker.browser.test.ts` `1/1` in `5072 ms`, `seam vs far: 0 of 9216 pixels differ`).
- Full uncached `pnpm check` (post-`origin/main` `b5973e95b` merge, `0` cached across all tasks): **`pnpm check passed on 271ac0bcd in 37 s`** (`19/19` repo checks `2.7 s`; `@arcward/render:test:node` `306/306` / `2169/2169`; `@arcward/web:test:node` `330/330` / `1953/1953`; `@arcward/render:test:browser` `184 passed | 1 skipped (185)` / `547 passed | 1 skipped (548)` in `14.77 s`).
