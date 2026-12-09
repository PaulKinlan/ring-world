# 2026-12-09 — Harden `sky-delighters` & `sky-living-artefact` async init, TAA dynres viewport/scissor, and pass cleanup (`#1305`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@scale-specs`)
- **Issue:** Closes `#1305`
- **Branch:** `antigravity/fix-1305-sky-delighters-artefact`

## What changed

1. **`packages/render/src/sky-delighters/pass.ts`:**
   - Upgraded `init()` to `createRenderPipelineAsync` (with sync fallback for mocks), added `#initToken` stale-init cancellation (also bumped in `destroy()`), and moved `#paramsBuffer` allocation after awaiting pipeline creation (with OOM rollback).
   - Preferred `HifiFrameContext.targets.internalWidth`/`internalHeight` over `ctx.width`/`ctx.height` for `fbW`/`fbH` so TAA dynamic-resolution scissor/viewport bounds never exceed internal attachment dimensions.
   - Reset `setViewport(0, 0, fbW, fbH, 0, 1)` (and full scissor when unclipped) when coalescing into `sharedColorPass`, and cleared `#color.view` / `#depth.view` in `finally` on standalone passes.
2. **`packages/render/src/sky-living-artefact/pass.ts`:**
   - Guarded `catch` rollback with `if (this.#initToken === token)` so stale rejected inits cannot clobber a newer active init.
   - Preferred `HifiFrameContext.targets.internalWidth`/`internalHeight` for `fbW`/`fbH`, reset coalesced `setViewport`/`setScissorRect`, and cleared `#color.view` / `#depth.view` in `finally` on standalone passes.
3. **`packages/render/src/sky-delighters/pass.test.ts` & `packages/render/src/sky-living-artefact/lifecycle.test.ts`:**
   - Added unit tests covering stale async init cancellation, zero buffer leak on pipeline failure, `2×` TAA dynamic-resolution internal viewport/scissor clamping, and `finally` standalone attachment view clearing.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render exec biome check .`: PASS
- `pnpm --filter @arcward/render exec vitest run src/sky-delighters/ src/sky-living-artefact/`: PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-delighters/pass.browser.test.ts src/sky-living-artefact/pass.browser.test.ts`: PASS
