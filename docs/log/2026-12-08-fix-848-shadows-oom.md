# Session Log — 2026-12-08 (`fix-848-shadows-oom`)

**Tool / Model:** `antigravity` / `hydrogen-l-tf-xhigh`  
**Issue:** `Closes #848` (`found` bug)  
**Branch:** `antigravity/fix-848-shadows-oom`

## Root Cause & Changes
1. **`packages/render/src/shadows/pass.ts` (`ShadowsPass.init`):**
   - Clean up prior parts and release previous `#resources` before initializing parts, track successfully initialized parts, and on throw destroy those parts + call `resources.release()` so `#refCount` and part GPU resources do not leak.
2. **`packages/render/src/shadows/resources.ts` (`ShadowResources` constructor):**
   - Destroy partial `uniformBuffer`, `#noCascades`, `#noHf`, and `#white` on allocation, upload, or view failure.
3. **`packages/render/src/shadows/heightfield.ts` (`HeightfieldPart.init`):**
   - Wrap texture/pipeline/buffer/bind-group initialization in `try / catch` calling `this.destroy()` on failure.
4. **`packages/render/src/shadows/cascade-part.ts` (`CascadeShadowPart.init` & `#makeMaps`):**
   - Wrap `init()` in `try / catch` calling `this.destroy()` on failure; in `#makeMaps()`, allocate replacement depth texture, array view, and per-layer render pass descriptors before updating state or destroying the previous cascade texture.
5. **`packages/render/src/shadows/contact.ts` (`ContactShadowPass` constructor & `encode` resize):**
   - Destroy `#fallbackNr` if `writeTexture` / `createView` throws; on resize, allocate replacement texture + view before updating `#width`/`#height` or destroying `#tex`.
6. **`packages/render/src/shadows/lifecycle.test.ts`:**
   - Added failure-injection tests covering all 5 OOM / partial-init cleanup paths.

## Checks
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run --project node src/shadows/`: `6 passed (6)` files, `58 passed (58)` tests in `2.29 s`.
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: `4 successful, 4 total` (`815 ms`, `biome check` `0` errors across `323` render files).
- Browser tests (`pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shadows/`): `5 passed (5)` files, `20 passed (20)` tests in `1.96 s` (`apple · metal-3`).

