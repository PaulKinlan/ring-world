# 2026-12-13: Restore Underwater Habitat Passes (`kelp-forest` & `reef-shoals`, `Refs #5374`)

- **Date:** 2026-12-13
- **Branch:** `antigravity/fix-5374-restore-kelp-forest-and-reef-shoals`
- **Issue / Decision:** `Refs #5374`, [`docs/decisions/2026-12-13-preserve-underwater-habitat-passes.md`](../decisions/2026-12-13-preserve-underwater-habitat-passes.md)

## Summary of Changes

1. **Restored underwater habitat passes (`kelp-forest` & `reef-shoals` only):**
   - Restored [`packages/render/src/kelp-forest/`](../../packages/render/src/kelp-forest/) (`5` files) and [`packages/render/src/reef-shoals/`](../../packages/render/src/reef-shoals/) (`5` files) from prior `main` history (`08e65cb89^`), leaving the other `6` deleted marine Earth-animal passes (`lagoon-manta`, `lagoon-turtles`, `ocean-albatross`, `ocean-dolphins`, `ocean-spouts`, `reef-jellyfish`) removed and leaving all Batch 1B terrestrial/aerial passes untouched.
   - Internalized `15` unimported module-local constants/types (`6` in [`packages/render/src/kelp-forest/placement.ts`](../../packages/render/src/kelp-forest/placement.ts), `9` in [`packages/render/src/reef-shoals/placement.ts`](../../packages/render/src/reef-shoals/placement.ts)) to satisfy the workspace `dead-code` ratchet with zero runtime behavior change.
   - Re-registered `'kelp-forest'` and `'reef-shoals'` in [`packages/render/src/frame/passes-lazy.ts`](../../packages/render/src/frame/passes-lazy.ts) and restored pass-order annotation in [`packages/render/src/water-caustics/placement.ts`](../../packages/render/src/water-caustics/placement.ts).
2. **Restored Flag Hub, Living Explore, MCP, World Lab, README & Check Ratchets:**
   - **Flag Hub & README:** Restored tuples in [`apps/web/src/flag-hub/render-pass-flags.ts`](../../apps/web/src/flag-hub/render-pass-flags.ts) and regenerated [`README.md`](../../README.md) via `pnpm --filter @arcward/web flags:doc` (`274 -> 276` flags; `66` on by default unchanged).
   - **Living Explore (`?flags=living-explore`):** Restored `kelp-forest` and `reef-shoals` into [`apps/web/src/living-explore/compose.ts`](../../apps/web/src/living-explore/compose.ts) (`Ocean & Coastal Life`, `Coral Lagoons & Woodlands`, `EXPLORE_MODE_CATEGORIES`), [`apps/web/src/living-explore/configure.ts`](../../apps/web/src/living-explore/configure.ts) (`LIVING_EXPLORE_DEFAULT_SPECTACLES` `66 -> 68`, `LIVING_EXPLORE_FLAGS` `84 -> 86`, `Ocean & Coast` items `11 -> 13`), [`apps/web/src/living-explore/living-explore.test.ts`](../../apps/web/src/living-explore/living-explore.test.ts), and [`apps/web/src/living-explore/living-explore.browser.test.ts`](../../apps/web/src/living-explore/living-explore.browser.test.ts).
   - **MCP & Collector Capabilities:** Restored `kelp-forest` in `recommendedRenderFlags` for `sea-stacks-v1` and `bioluminescent-fjords-v1` in [`apps/web/src/webmcp/capabilities.ts`](../../apps/web/src/webmcp/capabilities.ts), [`apps/collector/src/mcp/catalog.ts`](../../apps/collector/src/mcp/catalog.ts), and [`apps/collector/src/mcp/world-activity.test.ts`](../../apps/collector/src/mcp/world-activity.test.ts).
   - **World Lab Cards:** Restored `reef-shoals` on `emerald-coral-atolls` and `kelp-forest` on `sea-stack-headlands` in [`packages/ui/src/panels/world-lab/types.ts`](../../packages/ui/src/panels/world-lab/types.ts) and [`packages/ui/src/panels/world-lab/panel.test.ts`](../../packages/ui/src/panels/world-lab/panel.test.ts).
   - **Check Ratchets:** Restored allowlist entries in [`tools/check/src/pr-quality-guards.ts`](../../tools/check/src/pr-quality-guards.ts) (`kelp-forest`, `reef-shoals`) and [`tools/check/src/ratchets/god-files-allowlist.json`](../../tools/check/src/ratchets/god-files-allowlist.json) (`packages/render/src/kelp-forest/pass.ts`: `663`).
3. **Decision Record:**
   - Recorded Paul Kinlan's 2026-12-13 directive in [`docs/decisions/2026-12-13-preserve-underwater-habitat-passes.md`](../decisions/2026-12-13-preserve-underwater-habitat-passes.md).

## Verification & Measurements

- **Biome check:** `0` issues across touched/restored source files (`README.md`, `apps/`, `packages/`, `tools/check/`).
- **Node & Package Unit Tests:**
  - `@arcward/render` (`src/kelp-forest/pass.test.ts`, `src/reef-shoals/pass.test.ts`): `2/2` files, `12/12` passed (`kelp-forest` warm pack `normalised = 0.0078 ms`; `reef-shoals` CPU warm pack `normalised = 0.0088 ms`); `4/4` files / `21/21` tests including `frame/passes.test.ts` & `water-caustics/pass.test.ts`.
  - `@arcward/ui` (`src/panels/world-lab/panel.test.ts`): `1/1` file, `5/5` passed.
  - `@arcward/collector` (`src/mcp/world-activity.test.ts`): `1/1` file, `6/6` passed.
  - `@arcward/web` (`flag-hub/catalog.test.ts`, `living-explore/living-explore.test.ts`, `skeleton/flags-doc.test.ts`, `skeleton/wire.test.ts`): `4/4` files, `35/35` passed.
  - `@arcward/tool-check` (`vitest run`): `21/21` files passed (including `cli.ts runAll`, `ui-hygiene`, `ratchets`, `affected-tests`, `wgsl`).
- **Production Vite Build (`pnpm --filter @arcward/web build`):**
  - `2,970` modules transformed, `1,027` `dist/assets/*.js` chunks (`20,698,393 B` raw / `7,721,498 B` gzip level 9). Bare `/` cold boot unaffected (both passes remain default `off`).
- **Part-2 `[chromium-slot]` Apple Metal 3 & Browser Verification:**
  - `@arcward/render` (`--project chromium-isolated`):
    - `src/reef-shoals/pass.browser.test.ts` (`3/3 PASS`, `52 ms`): `gpu.reef-shoals 1920x1080 high (f16=true, sw=false, drawn=124, calls=1): p50=0.0804 ms p95=0.0892 ms (n=16)`.
    - `src/kelp-forest/pass.browser.test.ts` (`2/2 PASS`, `67 ms`): `gpu.kelp-forest 1080p high (f16=true, sw=false, clusters=96, calls=1): p50 = 0.1149 ms, p95 = 0.1250 ms (n=6)`.
  - `@arcward/web` (`--project chromium-isolated`):
    - `src/living-explore/living-explore.browser.test.ts` (`1/1 PASS`, `38 ms`): verified `68` zero-HUD spectacles & `Ocean & Coast: 13/13 ON`.
  - Full uncached `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` result recorded on PR `#5667` against exact head SHA before marking Ready.
