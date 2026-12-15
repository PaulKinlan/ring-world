# 2026-12-15 · Consolidate duplicate `ice-halo`, `eclipse-corona`, and `subsun-glint` render passes (`#6486`, `Refs #5374, #6468`)

## What changed

- **Removed redundant duplicate render-pass directories (`16` files, `-6,468` LOC):**
  - Deleted `packages/render/src/ice-halo/**` (`5` files, `-2,072` LOC) -> kept canonical `halo-sundogs` (`2,069` LOC, Option B cylinder awareness, `#5009` `warmupGpu()` lazy GPU compilation, `shader-f16`, coalesced `sharedColorPass`, `SCENERY_EXTRAS_FLAGS`, `world-lab`, `cell-cache.test.ts`).
  - Deleted `packages/render/src/eclipse-corona/**` (`6` files, `-2,404` LOC) -> kept canonical `solar-corona` (`2,089` LOC, Flag Hub `Eclipse Solar Corona` preset, tight projected NDC solar quad, `shader-f16`, coalesced `sharedColorPass`). Kept `'eclipse-corona'` audio choir mode identifiers inside `apps/web/src/audio-director/` and `apps/web/src/sound-mixer/` untouched.
  - Deleted `packages/render/src/subsun-glint/**` (`5` files, `-1,992` LOC) -> kept canonical `subsun-glitter` (`2,057` LOC, Metal 3 `subTightTri` optimization, O'Neill Option B Window Strip aperture mask, live `MessagePort` bridge, public `@arcward/render` exports).
- **Backward-compatible flag aliasing & registries:**
  - Extended `PASS_FLAG_ALIASES` in `packages/render/src/frame/pass-filter.ts` with `'halo-sundogs': 'ice-halo'`, `'solar-corona': 'eclipse-corona'`, and `'subsun-glitter': 'subsun-glint'`, and expanded coverage in `packages/render/src/frame/passes.test.ts`.
  - Removed deleted pass entries from `packages/render/src/frame/passes-lazy.ts` and `apps/web/src/flag-hub/render-pass-flags.ts`, updated `apps/web/src/flag-hub/presets.ts`, `apps/web/src/flag-hub/catalog.test.ts`, and `packages/ui/src/panels/world-lab/{types,panel.test}.ts` to reference `subsun-glitter`.
  - Removed duplicate spectacles and updated spectacle counts (`66 -> 64`, `84 -> 82` active curated flags) in `apps/web/src/living-explore/{compose,configure,living-explore.test,living-explore.browser.test}.ts`.
  - Cleaned allowlists (`god-files-allowlist.json` `-1` entry for `ice-halo/pass.ts`, `tools/check/src/ip-hygiene.ts` `-3` entries for `eclipse-corona/*`, `tools/check/src/pr-quality-guards.ts` `-2` entries) and regenerated `README.md` (`282 -> 279` flags via `pnpm --filter @arcward/web flags:doc`).

## Checks run

- `pnpm --filter @arcward/web flags:doc` -> PASS (`README.md` updated to `279` flags)
- `pnpm --filter @arcward/tool-check exec vitest run` -> PASS (`29/29` files, `225/225` tests)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` -> pending run on committed HEAD.
