# 2026-12-15 — Consolidate Duplicate `noctilucent` & `cloud-glory` Sky Passes (`#6468`, `#5374`)

- **Role:** `[antigravity render-terrain]`
- **Branch:** `antigravity/chore-6468-consolidate-sky-glories` (off `origin/main@17dcef4ef`)
- **Issue:** Closes `#6468` (`#5374` #5 bloat pruning)

## Summary
- Consolidated duplicate atmospheric sky/optics passes onto their canonical Flag Hub passes (`noctilucent-clouds` & `cloud-glories`) and stopped `living-explore/compose.ts` from activating both pairs simultaneously:
  - Deleted `packages/render/src/noctilucent/**` (`5` files, `1,581` lines incl. WGSL & tests) and `packages/render/src/cloud-glory/**` (`5` files, `1,835` lines incl. WGSL & tests) = **`3,416` lines** (`1,816` non-test LOC + `1,600` test LOC).
  - Added legacy URL flag aliases in `packages/render/src/frame/pass-filter.ts` (`PASS_FLAG_ALIASES`: `cloud-glories <- cloud-glory`, `noctilucent-clouds <- noctilucent`, honoring `no-*` / `-*` opt-outs) covered in `packages/render/src/frame/passes.test.ts`.
  - Upgraded `packages/render/src/cloud-glories/pass.ts` to `#5009` lazy GPU compilation (`init()` compiles `0` GPU resources, `warmupGpu()` pre-compiles asynchronously, `#compileGpuResourcesSync()` compiles on first active `encode()`) and aligned `packages/render/src/cloud-glories/pass.test.ts` + `packages/render/src/frame/cell-cache.test.ts` (`wave4Passes` `25 -> 24`).
  - Updated `packages/render/src/frame/passes-lazy.ts`, `apps/web/src/flag-hub/render-pass-flags.ts`, `apps/web/src/skeleton/scenery-defaults.ts`, `apps/web/src/living-explore/{configure,compose,living-explore.test,living-explore.browser.test}.ts`, `packages/ui/src/panels/world-lab/types.ts`, `tools/check/src/pr-quality-guards.ts`, and `README.md` (`flags:doc`).
- Left `packages/render/src/frame/{renderer,uniforms,hifi-hooks,nextgen-hooks}.ts`, `resolve/**`, `craft-slipstream/**`, `worker.ts`, and `apps/web/dev/rolldown-chunks.ts` untouched.
