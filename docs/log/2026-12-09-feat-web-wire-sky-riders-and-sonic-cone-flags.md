# 2026-12-09 — Wire `?flags=sky-riders` (#2786) & `?flags=craft-sonic-cone` (#2787) in `@arcward/web`

- **Agent / Model:** Antigravity (`player-controller`, model `auto`)
- **Branch:** `antigravity/feat-web-wire-sky-riders-and-sonic-cone-flags`
- **Owned files:**
  - `apps/web/src/flags/sky-riders.ts`
  - `apps/web/src/sky-riders/render-bridge.ts`
  - `apps/web/src/sky-riders/boot.ts`
  - `apps/web/src/flags/craft-sonic-cone.ts`
  - `apps/web/src/craft-sonic-cone/render-bridge.ts`
  - `apps/web/src/craft-sonic-cone/boot.ts`
  - `apps/web/src/flags/sky-riders-and-sonic-cone.test.ts`
  - `docs/log/2026-12-09-feat-web-wire-sky-riders-and-sonic-cone-flags.md`

## What changed

1. **Opt-in flag registration (`apps/web/src/flags/{sky-riders,craft-sonic-cone}.ts`):**
   - Auto-discovered via `allFlags()` so `?flags=sky-riders`, `?flags=craft-sonic-cone`, and combined `?flags=sky-riders,craft-sonic-cone` parse cleanly and appear in Flag Hub.
   - Strictly excluded from `SKELETON_DEFAULT_FLAGS` — completely dormant on bare `/`, with lazy dynamic `import()` of `boot.ts` and `MessageChannel` creation scoped inside `configure()` so bare `/` pays zero extra cold-boot runtime or GPU cost.
2. **Auto-discovered render-worker MessagePort bridges (`apps/web/src/{sky-riders,craft-sonic-cone}/render-bridge.ts`):**
   - Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`import.meta.glob('../*/render-bridge.ts')`) with zero edits to `workers/render.ts` or `packages/core`.
   - `sky-riders/render-bridge.ts` validates/clamps config (`drawDistanceM` in `[300, 4500]`, `enabled`, `reducedMotion`), forwards to `SkyRidersPass`, and replays cleanly across `onPasses` / `onRing`.
   - `craft-sonic-cone/render-bridge.ts` validates/sanitizes `SonicConeCraftBridgeInput`, rejects stale ring keys across ring switches, forwards `setCraftState` / `setActive` / `setReducedMotion` to `CraftSonicConePass`, and resets to dormant `tier: 'none'` on teardown.
3. **Lazy controllers (`apps/web/src/{sky-riders,craft-sonic-cone}/boot.ts`):**
   - `sky-riders/boot.ts` syncs `prefers-reduced-motion` (`matchMedia`) and emits ring-habitability telemetry without floating DOM HUD clutter.
   - `craft-sonic-cone/boot.ts` maps live `subscribeCraftTelemetry(app)` + `readCurrentView()` into wrap-safe (`floorMod`/`fromAbsS`) nose-apex coordinates ahead of mounted boosting/transonic `flycycle` and `ship` craft (event-driven, zero idle rAF loop, 0-draw dormant fast-skip when walking/unmounted/airless/slow).
4. **Unit tests (`apps/web/src/flags/sky-riders-and-sonic-cone.test.ts`):**
   - 7 tests covering flag parsing, `allFlags()`/`flagsOn()`, bare `/` default dormancy, `workers/render-bridges.ts` auto-discovery, `MessagePort` transfer & teardown, `prefers-reduced-motion`, wrap-safe seam crossing, stale ring-key rejection, and clean `stop()`.

## Verification

- `pnpm exec biome check apps/web/src/flags/sky-riders.ts apps/web/src/flags/craft-sonic-cone.ts apps/web/src/flags/sky-riders-and-sonic-cone.test.ts apps/web/src/sky-riders/ apps/web/src/craft-sonic-cone/` — PASS (7 files)
- `pnpm --filter @arcward/web exec tsc --noEmit` — PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/sky-riders-and-sonic-cone.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts` — PASS (`3/3` files, `16/16` tests)
- `node tools/check/src/cli.ts` — PASS (`16/16` repo checks)
- `pnpm --filter @arcward/web run build` — PASS (`built in 1.38s`)
