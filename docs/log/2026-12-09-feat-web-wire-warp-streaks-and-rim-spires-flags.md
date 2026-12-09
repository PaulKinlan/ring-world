# 2026-12-09 — feat(web): wire ?flags=warp-streaks, ?flags=rim-spires, and ?flags=space-tethers

Tool/model: `[antigravity hydrogen-l-tf-high]`

## What was done

Wired live opt-in browser flags and zero-overhead worker render bridges (`0` edits to `workers/render.ts`, `skeleton/wire.ts`, `packages/core`, or `packages/render`; strictly dormant on bare `/`) for three newly landed Ringworld render passes:

1. **`?flags=warp-streaks` (`apps/web/src/flags/warp-streaks.ts`, `apps/web/src/warp-streaks/{boot,render-bridge}.ts`):**
   - Transfers a dedicated `MessagePort` (`__arcwardWarpStreaksPort`) to the render worker via `workers/render-bridges.ts` (`attachRenderBridge`), enforcing `ringKey` across `onRing` and sanitizing `speedMps`, `boost`, `underground`, `mode`, `focusOffsetX`, and `focusOffsetY`.
   - Lazy `boot.ts` streams live velocity telemetry from `subscribeCraftTelemetry` (priority when craft is mounted/moving) and free-flight rAF `deltaPosS` fallback plus `prefers-reduced-motion: reduce`.

2. **`?flags=rim-spires` (`apps/web/src/flags/rim-spires.ts`, `apps/web/src/rim-spires/{boot,render-bridge}.ts`):**
   - Transfers `__arcwardRimSpiresPort` to `RimSpiresPass` (`name === 'rim-spires'`), synchronizing `enabled`, `reducedMotion`, and `ringKey` across ring hot-swaps and `prefers-reduced-motion: reduce`.

3. **`?flags=space-tethers` (`apps/web/src/flags/space-tethers.ts`, `apps/web/src/space-tethers/{boot,render-bridge}.ts`):**
   - Transfers `__arcwardSpaceTethersPort` to `SpaceTethersPass` (`name === 'space-tethers'`), clamping `drawDistM` (`[800, 48_000]`), `intensity` (`[0, 2]`), and `enclosure` (`[0, 1]`), scaling draw distance by `app.quality` (`12,000 m` on `low`, `16,000 m` on `high`), and syncing underground/cave culling + `prefers-reduced-motion: reduce`.

4. **Tests (`apps/web/src/flags/warp-streaks-rim-spires-space-tethers.test.ts`):**
   - Verified `allFlags()` uniqueness, bare `/` dormancy (`SKELETON_DEFAULT_FLAGS`), `workers/render-bridges` auto-discovery, MessageChannel port transfer/teardown, sanitization bounds, craft/rAF motion forwarding, and `ringKey` gating.

## Verification

- `pnpm exec biome check apps/web/src/flags/warp-streaks* apps/web/src/flags/rim-spires.ts apps/web/src/flags/space-tethers.ts apps/web/src/warp-streaks apps/web/src/rim-spires apps/web/src/space-tethers`
- `pnpm --filter @arcward/web exec tsc --noEmit`
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/warp-streaks-rim-spires-space-tethers.test.ts src/workers/render-bridges.test.ts src/skeleton/flags.test.ts`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
