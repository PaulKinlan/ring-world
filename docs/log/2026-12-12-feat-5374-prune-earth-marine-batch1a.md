# 2026-12-12: Deep Sweep Phase 2 Slice 2B-2 — Bucket 5.4 Batch 1A: Prune 8 Marine Earth-Creature Render Passes (`Refs #5374`)

- **Date:** 2026-12-12
- **Branch:** `antigravity/feat-5374-prune-earth-marine-batch1a` (from `origin/main` `363db04d2`)
- **Inventory & Decision:** [`docs/reviews/2026-12-12-deep-sweep-inventory.md`](../reviews/2026-12-12-deep-sweep-inventory.md) (Section 5.4 Bucket 1A), [`docs/decisions/2026-12-12-deep-sweep-serene-core-and-pruning.md`](../decisions/2026-12-12-deep-sweep-serene-core-and-pruning.md), [`docs/decisions/2026-12-08-life-native-to-the-ring.md`](../decisions/2026-12-08-life-native-to-the-ring.md)

## Summary of Changes

1. **Deleted 8 off-by-default Earth marine-creature pass directories under `packages/render/src/` (`40` files, `20,645` LOC removed):**
   - `packages/render/src/kelp-forest/` (`5` files, `2,395` LOC)
   - `packages/render/src/lagoon-manta/` (`5` files, `2,440` LOC)
   - `packages/render/src/lagoon-turtles/` (`5` files, `2,958` LOC)
   - `packages/render/src/ocean-albatross/` (`5` files, `2,825` LOC)
   - `packages/render/src/ocean-dolphins/` (`5` files, `2,514` LOC)
   - `packages/render/src/ocean-spouts/` (`5` files, `2,461` LOC)
   - `packages/render/src/reef-jellyfish/` (`5` files, `2,768` LOC)
   - `packages/render/src/reef-shoals/` (`5` files, `2,284` LOC)
   - Updated [`packages/render/src/frame/passes-lazy.ts`](../../packages/render/src/frame/passes-lazy.ts) to unregister all `8` passes and cleaned pass-order comments in sibling `placement.ts` files (`canyon-shimmer`, `glacier-calving`, `river-rapids`, `sun-glitter`, `water-caustics`).
   - Preserved Ring-native `fauna` (`shoaler` body plan in workbench), Ring-native aquatic phenomena (`coastal-surf`, `sea-phosphor`, `water-caustics`, `lagoon-shafts`, `sun-glitter`, `shore-glow`, `glacier-calving`, `brash-ice`, `iceberg-drift`), and GLB generation scripts under `tools/models/`.
2. **Removed dead references across Web, UI, Collector MCP, & Quality Ratchets:**
   - **Flag Hub & Skeleton:** Pruned the `8` tuples from [`apps/web/src/flag-hub/render-pass-flags.ts`](../../apps/web/src/flag-hub/render-pass-flags.ts), removed `lagoon-manta` & `ocean-dolphins` entries from [`apps/web/src/flag-hub/presets.ts`](../../apps/web/src/flag-hub/presets.ts) and [`apps/web/src/flag-hub/catalog.test.ts`](../../apps/web/src/flag-hub/catalog.test.ts), updated [`apps/web/src/skeleton/flags-doc.test.ts`](../../apps/web/src/skeleton/flags-doc.test.ts) (`passSummary` sample -> `coastal-surf`) and [`apps/web/src/skeleton/wire.test.ts`](../../apps/web/src/skeleton/wire.test.ts), and regenerated [`README.md`](../../README.md) via `pnpm --filter @arcward/web flags:doc` (`-8` flag rows; total Markdown table rows `298 -> 290`).
   - **Living Explore:** Pruned the `7` Ocean & Coast Earth-creature entries from [`apps/web/src/living-explore/compose.ts`](../../apps/web/src/living-explore/compose.ts) & [`apps/web/src/living-explore/configure.ts`](../../apps/web/src/living-explore/configure.ts) (`LIVING_EXPLORE_FLAGS` `91 -> 84`, `LIVING_EXPLORE_DEFAULT_SPECTACLES` `73 -> 66`, `Ocean & Coast` items `18 -> 11`), updating [`apps/web/src/living-explore/living-explore.test.ts`](../../apps/web/src/living-explore/living-explore.test.ts) and [`apps/web/src/living-explore/living-explore.browser.test.ts`](../../apps/web/src/living-explore/living-explore.browser.test.ts).
   - **WebMCP & Collector MCP Parity:** Replaced Earth-creature `recommendedRenderFlags` on `archipelago-v1` (`coastal-surf`, `sun-glitter`), `coral-atoll-v1` (`lagoon-shafts`, `water-caustics`), `sea-stacks-v1` (`coastal-surf`, `cliff-spray`), and `bioluminescent-fjords-v1` (`sea-phosphor`, `shore-glow`) in both [`apps/web/src/webmcp/capabilities.ts`](../../apps/web/src/webmcp/capabilities.ts) and [`apps/collector/src/mcp/catalog.ts`](../../apps/collector/src/mcp/catalog.ts), plus [`apps/collector/src/mcp/world-activity.test.ts`](../../apps/collector/src/mcp/world-activity.test.ts).
   - **World Lab Showcase:** Updated `pairingFlags` on coastal cards in [`packages/ui/src/panels/world-lab/types.ts`](../../packages/ui/src/panels/world-lab/types.ts) and [`packages/ui/src/panels/world-lab/panel.test.ts`](../../packages/ui/src/panels/world-lab/panel.test.ts).
   - **Repo Ratchets:** Removed deleted pass allowlist entries from `LEGACY_MISSING_VIEWPORT_PASSES` (`tools/check/src/pr-quality-guards.ts`) and `tools/check/src/ratchets/god-files-allowlist.json` (`8` stale entries removed).

## Measured Before vs After (`origin/main` `363db04d2` -> Slice 2B-2)

- **Source & test deletion:** `40` files deleted (`20,645` LOC) inside `packages/render/src/{kelp-forest,lagoon-manta,lagoon-turtles,ocean-albatross,ocean-dolphins,ocean-spouts,reef-jellyfish,reef-shoals}/`; total PR delta `63` files (`+62` / `-20,840` lines before log commit).
- **Production Vite bundle (`pnpm --filter @arcward/web build`):**
  - **Modules transformed:** `2,910 -> 2,886` (**`-24` modules**).
  - **`dist/assets/*.js` chunk count:** `960 -> 952` (**`-8` chunks**).
  - **Total `dist/assets/*.js` size:** `20,201,291 B -> 20,012,058 B` raw (**`-189,233 B` / `-184.80 KiB`**), `7,468,971 B -> 7,399,441 B` gzip level 9 (**`-69,530 B` / `-67.90 KiB`**).
  - Zero bare `/` cold-boot regression (`bundle-budget: passed`).

## Verification

- `pnpm --filter @arcward/tool-check test`: `20/20` files, `158/158` tests passed (`6.05 s`; includes `cli.ts runAll`, `ratchets.test.ts`, `pr-quality-guards.test.ts`, `ui-hygiene.test.ts`, `wgsl.test.ts`).
- `pnpm --filter @arcward/web test:node`: `381/381` files, `2,331/2,331` tests passed (`17.94 s`).
- Package lint (`biome check .`) & typecheck (`tsc --noEmit`) passed across `@arcward/render`, `@arcward/ui`, `@arcward/collector`, `@arcward/web`, and `@arcward/tool-check`.
- Uncached strict off-GPU check (`TURBO_FORCE=true pnpm check --strict --browser=none`) and final `[chromium-slot]` full browser suite (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`) recorded on the PR commit.
