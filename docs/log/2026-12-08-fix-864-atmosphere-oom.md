# 2026-12-08 — Clean up partial GPU allocations on `init()` OOM/rejection and preserve live textures on resize OOM in `atmosphere` & `atmosphere-hifi` (#864)

Tool/model: `antigravity gemini-4-neon` (`@water-border`)

## What I did

Audited GPU OOM partial-`init()` cleanup, `#initToken` destroy-fences, and resize stale-bindGroup handling across `packages/render/src/{water,waterfalls,micro-life,atmosphere-hifi,atmosphere,sky-delighters,digging}/**`. Verified `water`, `waterfalls`, `micro-life`, `sky-delighters`, and `digging` already roll back cleanly; filed `#864` (`found`, `bug`, `size-S`) for four concrete GPU OOM/stale-view bugs in `atmosphere` & `atmosphere-hifi` and fixed them:

1. **`AtmosphereHifiPass.init()` (`packages/render/src/atmosphere-hifi/pass.ts`):**
   - Wrapped buffer/texture allocations and the 5 sequential `createComputePipelineAsync(...)` calls in `try / catch`, calling `if (this.#initToken === token) this.destroy()` on failure so partial buffers/textures never leak and `this.resources` never exposes a half-initialized pass.
2. **`AtmosphereHifiPass.#ensureFroxelTexture()` (`packages/render/src/atmosphere-hifi/pass.ts`):**
   - Switched to allocate-before-destroy (`nextTex` + `nextView` inside `try / catch`, destroying `nextTex` on throw) so OOM during quality-tier resizes (`16 <-> 32` slices) leaves the existing valid froxel texture, view, and bindGroup intact with zero leaks.
3. **`HifiSkyPass.#uploadOverviewData()` (`packages/render/src/atmosphere-hifi/hifi-sky-pass.ts`):**
   - Switched overview resize to allocate `nextAlbedo`, `nextHeights`, `nextAlbedoView`, `nextHeightsView`, and `nextShadow` into locals first inside `try / catch` (destroying partial replacements on throw), only destroying previous textures and resetting `#bindGroup` once all replacements succeed.
4. **`AtmospherePass.init()` (`packages/render/src/atmosphere/pass.ts`):**
   - Wrapped the 4 LUT textures, 3 uniform buffers, and 3 `createRenderPipelineAsync(...)` stages in `try / catch` with token-guarded `this.destroy()` rollback on throw/rejection.

## Checks & measurements

- `pnpm --filter @arcward/render typecheck` — passed.
- `pnpm --filter @arcward/render lint` — passed.
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/lifecycle.test.ts src/atmosphere/` — `2/2` files / `17/17` tests passed (`442 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts src/atmosphere/pass.browser.test.ts` — `2/2` files / `15/15` WebGPU tests passed (`0.02%` / `0.00%` golden diff, `2.23 s`).
- `node tools/check/src/cli.ts` — passed.

## Left unfinished

None for `#864`.
