# 2026-12-09 — Fix #3023 audit blockers across `admin-activity`, `oneill-mirror-glint`, and `river-rapids`

- **Tool / Model:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Branch:** `antigravity/fix-3023-rapids-glint-admin-activity` (`Closes #3023`; Refs `#2970`, `#2965`, `#2959`)
- **Scope:** Strictly owned files inside `apps/collector/src/routes/{admin-activity,admin-page,admin-activity.test,admin-page.test}.ts`, `packages/render/src/oneill-mirror-glint/{model,pass,pass.test,pass.browser.test}.ts`, `packages/render/src/river-rapids/{placement,pass,pass.test}.ts`, plus this log file (`0` edits to `packages/core` or root config).

## Fixes implemented

1. **Admin Activity & Page (`#2970` — `apps/collector/src/routes/{admin-activity,admin-page}.ts` + tests):**
   - Switched `buildActivityVisitUrl` and inline `activityVisitLink` deep links from `/?r=<ringKey>&flags=shared-edits` to canonical `/w/${encodeURIComponent(ringKey)}?flags=shared-edits`.
   - Tightened `VALID_RING_KEY_RE` (and inline regex in `activityVisitLink`) to `/^(?!.*\.\.)[a-z0-9][a-z0-9._-]{0,63}$/i`, blocking `..` traversal sequences and `:` scheme delimiters.
   - Added `@media (forced-colors: active)` styling on `.filter-group button[aria-pressed="true"]` using `Highlight` / `HighlightText` (`forced-color-adjust: none`).

2. **O'Neill Mirror Glint (`#2965` — `packages/render/src/oneill-mirror-glint/`):**
   - Eliminated per-frame `OneillMirrorGlintPackResult` and `makeSkyCameraSetup()` heap allocations from `packOneillMirrorGlintInto()` in `model.ts` (mutating `scratch.result` in place and computing the scalar cylinder ratios inline with `ringFraction`).
   - Removed raw `performance.now()` timing and `lastEncodeCpuMs` from `encode()` in `pass.ts`; added `!ctx.frameUniforms` fast-skip guard, 5-arg `applySharedColorViewport(encoder, targetW, targetH, ctx.width, ctx.height)` on both coalesced and standalone `beginRenderPass` paths, and nested `try { rp?.end(); } finally { ... }` cleanup.
   - Migrated `pass.browser.test.ts` warm 1080p CPU encode benchmark to `@arcward/perfkit` `measureBudget` (`rounds: 5, warmups: 2, pauseMs: 10`) with WebGPU validation error scope check (`0` software-GPU skips).

3. **River Rapids (`#2959` — `packages/render/src/river-rapids/`):**
   - Eliminated per-frame `PackRiverRapidsResult` and `RiverRapidsCellCache.sync()` return object allocations (plus cold anchor pooling in `RiverRapidsCellCache.#anchorPool`) in `placement.ts`.
   - Added 5-arg `applySharedColorViewport` on standalone `beginRenderPass` fallback in `pass.ts`, with unit coverage verifying both result-slot reuse and fallback viewport/scissor setup.

## Verification (rebased onto `origin/main` @ `88b74c2b`)

- `biome check` across all 11 edited TypeScript files: **0 issues**.
- `@arcward/collector` `tsc --noEmit`: **0 errors**; Vitest (`src/routes/admin-page.test.ts`, `src/routes/admin-activity.test.ts`): **2/2 files, 9/9 tests PASS (240 ms)**.
- `@arcward/render` `tsc --noEmit`: **0 errors**; Node Vitest (`src/river-rapids/pass.test.ts`, `src/oneill-mirror-glint/pass.test.ts`): **2/2 files, 10/10 tests PASS (1.21 s)** (`packOneillMirrorGlintInto normalised=913.3 ns/frame (0.00091 ms)` vs `0.5 ms` CI cap).
- `@arcward/render` real Apple Metal 3 `chromium-isolated` (`src/wgsl/wgsl-compile.browser.test.ts`, `src/river-rapids/pass.browser.test.ts`, `src/oneill-mirror-glint/pass.browser.test.ts`): **3/3 files, 5/5 tests PASS in 3.11s** (`0` GPU validation errors; `[river-rapids]` `1080p high f16=true drawn=12 calls=1 p50=0.0607 ms, p95=0.1727 ms (n=6)`; `[oneill-mirror-glint]` `1080p high CPU encode norm=0.0235 ms/frame, raw=0.0235 ms, factor=1.00, f16=true, software=false`).
- `node tools/check/src/cli.ts`: **16/16 repo checks PASS**.
- `pnpm --filter @arcward/web run build`: **1,767 modules built cleanly in 1.45s**.
