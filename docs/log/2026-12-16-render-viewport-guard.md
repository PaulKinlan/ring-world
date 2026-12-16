# Pairing `applySharedColorViewport` in `avatars` & `world-markings` and Auditing `LEGACY_MISSING_VIEWPORT_PASSES` (`#6877`)

- **Task / Issues:** `#6877` (`Refs #5374`)
- **Date:** 2026-12-16
- **Branch:** `antigravity/render-viewport-guard-6877`

## Summary

Paired standalone `beginRenderPass(` calls directly with `applySharedColorViewport(` in `avatars/pass.ts` and `world-markings/pass.ts`, audited `prepass/pass.ts` and `atmosphere/pass.ts` against dynamic resolution target sizing, and ratcheted `LEGACY_MISSING_VIEWPORT_PASSES` in `tools/check/src/pr-quality-guards.ts` from 4 files (7 sites) down to 2 audited files (5 non-shared-color offscreen LUT / 1:1 prepass sites):

1. **`packages/render/src/avatars/pass.ts` (`588` LOC):**
   - Passed `(targetW, targetH, ctx.width, ctx.height)` into `#runStandalonePass(...)` and moved `applySharedColorViewport(rp, internalW, internalH, width, height)` directly after `rp = encoder.beginRenderPass(desc)`, eliminating the duplicated call in both standalone draw closures.
2. **`packages/render/src/world-markings/pass.ts` (`869` LOC):**
   - Moved `applySharedColorViewport(...)` out of `#recordDraw(...)` into both render branches: before `#recordDraw` in the coalesced `sharedColorPass` branch and directly after `pass = ctx.encoder.beginRenderPass(this.#passDesc)` in the standalone branch.
3. **DRS Target Audit — `prepass/pass.ts` (`#opaqueDesc`, `#waterDesc`, `#waterClearDesc`) & `atmosphere/pass.ts` (`#lutPassDesc`, `#blendPassDesc`):**
   - **`prepass/pass.ts` (3 sites):** `SceneTargets.ensure(device, width, height)` (`packages/render/src/frame/targets.ts`) creates `sceneDepth` (`ctx.depthView`) at exact `(internalWidth, internalHeight)`, and `HifiTargets.ensure(...)` (`packages/render/src/frame/hifi-targets.ts` + `packages/core/src/render-targets.ts`) allocates `normalRoughness`, `motion`, `waterDepth`, and `waterSurface` with `basis: 'internal'` and `scale: 1`. Every prepass attachment is sized 1:1 with `internalWidth x internalHeight` under DRS (never oversized).
   - **`atmosphere/pass.ts` (2 sites):** `#lutPassDesc` and `#blendPassDesc` render into fixed-size offscreen LUT textures (`32x32` / LUT slices), while the pass's shared-color `#passDesc` already pairs directly with `applySharedColorViewport(...)`.
4. **`tools/check/src/pr-quality-guards.ts` (`937` LOC) & `tools/check/src/pr-quality-guards.test.ts`:**
   - Removed `'avatars'` and `'world-markings'` from `LEGACY_MISSING_VIEWPORT_PASSES`, leaving strictly `{ 'packages/render/src/atmosphere/pass.ts': 2, 'packages/render/src/prepass/pass.ts': 3 }`, and updated the exact-keys test assertion in `pr-quality-guards.test.ts`.

## Verification

- Stage-1 off-GPU checks (`0` Chromium): `pr-quality-guards.test.ts` (`16/16`), `@arcward/tool-check` + `@arcward/render` (`node`, `typecheck`, `biome check`), `cli.ts` (`24/24` repo checks), `pnpm check --strict --browser=none`.
- Stage-2 browser checks (queued on `[chromium-slot]`): full `pnpm check` + `env -u CI pnpm --filter @arcward/tool-bench test:browser` (`17/17` metal-3 visual refs).
