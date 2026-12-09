# 2026-12-08 — Fix ResolvePass per-frame alloc & OOM bind-group cache, DynamicResolution overflow/budgetMs guards, and reproject NaN guards (#1000)

**Tool / model:** Antigravity (`gemini-4-neon-high`)  
**Issue:** #1000 (`found`, `bug`, `size-S`)  
**Branch:** `antigravity/fix-1000-resolve-guards`

## What changed

1. **`ResolvePass` (`packages/render/src/resolve/pass.ts`):**
   - Returned `Bound` directly from `#acquireSlot(...)` instead of allocating a fresh `{ slot, motion, history }` object on every `encode()` call (0 steady-state per-frame heap allocations).
   - Updated `#computeGroupFor(...)` so `slot.csGroup` and `slot.writeTex` are committed only *after* `writeTex.createView(...)` and `device.createBindGroup(...)` succeed, preventing OOM from corrupting the cache with a stale bind group bound to a prior texture.
   - Wrapped compute/render pass `end()` calls in `try / finally` and cleared `#color.view` in `finally`.
2. **`DynamicResolution` (`packages/render/src/resolve/dynres.ts`):**
   - Rejected `(max - min) / step` overflowing `Number.MAX_SAFE_INTEGER` in the constructor (`RangeError`), preventing `#top = Infinity` from making step-down impossible.
   - Guarded mutable `budgetMs` (`Number.isFinite` and `> 0`) in `frame()` before GPU-time scaling decisions.
3. **`reproject.ts` & `resolve.wgsl` (`packages/render/src/resolve/{reproject.ts,resolve.wgsl}`):**
   - Guarded `reprojectFromDepth` against `cw = Infinity` and non-finite `outX`/`outY` before writing `out`.
   - Removed per-call `[0, 0, 0]` array allocations in `toWork`/`fromWork` via module-level `scratchRgb`, guarded `toneFwd` negative channels, and guarded non-finite inputs in `toWork`, `fromWork`, `historyLobe`, `sampleWeight`, and `accumulate`.
   - Changed `reprojectFromClip` in `resolve.wgsl` from `c.w <= 0.0` to `!(c.w > 0.0)` so `NaN` `c.w` cleanly takes the off-screen fallback.
4. **Tests (`packages/render/src/resolve/{pass,dynres,reproject}.test.ts`):**
   - Added unit regression tests for `#computeGroupFor` OOM cache safety, `try/finally` `pass.end()`, `step = 1e-300` & mutated `budgetMs` guards, and non-finite/overflow `reproject` math.

## Checks

- `pnpm --filter @arcward/render test --project node src/resolve/` — `4/4` files, `49/49` tests passed (`2.13 s`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/resolve/` (`apple · metal-3`) — `2/2` files, `15/15` tests passed (`3.06 s`).
- `node tools/check/src/cli.ts && pnpm turbo run typecheck lint --affected` — `4/4` tasks passed (`997 ms`).
