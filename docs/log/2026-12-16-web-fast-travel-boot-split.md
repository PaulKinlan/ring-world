# 2026-12-16 — Modularize `apps/web/src/fast-travel/boot.ts` (`#6915`)

## Summary

Modularized `apps/web/src/fast-travel/boot.ts` from `2,050` LOC down to `595` LOC (`-1,455` LOC) into cohesive submodules under `apps/web/src/fast-travel/boot/` (`55–595` LOC each, zero circular imports, all existing named exports preserved) and graduated `apps/web/src/fast-travel/boot.ts` completely out of `tools/check/src/ratchets/god-files-allowlist.json` (`-2,050` cap LOC).

## Module Breakdown

| File | LOC | Responsibility |
| --- | ---: | --- |
| `apps/web/src/fast-travel/boot.ts` | `595` | `attachFastTravel` entrypoint, height sampler loader, filter/bookmark state, and controller wiring |
| `apps/web/src/fast-travel/boot/types.ts` | `55` | `FastTravelWarpOptions`, `FastTravelController`, `AttachFastTravelOptions` |
| `apps/web/src/fast-travel/boot/styles.ts` | `473` | `FAST_TRAVEL_CSS`, `ensureFastTravelStyles`, `releaseFastTravelStyles` |
| `apps/web/src/fast-travel/boot/dom.ts` | `489` | Dialog/pill/form DOM construction, modal guards (`hasOtherOpenDialog` / `hasOtherAriaModal`), DOM teardown |
| `apps/web/src/fast-travel/boot/render-cards.ts` | `420` | Curated, live-beacon/relay, O'Neill strip, scenic, history breadcrumb, and bookmark renderers |
| `apps/web/src/fast-travel/boot/warp.ts` | `228` | `createFastTravelWarpCoordinator` (`warpTo`, rAF swoop, `importAndWarp`, `warpBack`, `jumpBackTo`, `cancelWarp`) |
| `apps/web/src/fast-travel/boot/events.ts` | `175` | `attachFastTravelEvents` (keydown/Escape/dialog listeners, live beacon/relay events, sim `view`, `onRingChange`) |

## Verification (`0` Chromium, Stage-1)

- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit` app + node tsconfigs)
- `pnpm --filter @arcward/web exec vitest run --project node src/fast-travel/`: `1/1` file, `14/14` tests passed
- `node tools/check/src/cli.ts`: `24/24` repo checks passed (including `layers`, `imports`, `dead-code`, `ui-hygiene`, `hud-z-ladder`, `pr-quality-guards`, `ratchets`, `no-model-names`)
- `pnpm --filter @arcward/web build`: cold-boot gzip parity verified (`initialHtmlAndPreloadGz=71,123`, `onboardingBootGz=45,242`, `bootFeaturesGz=51,422`, `worldgenBootGz=7,352`, `frame1DefaultPassesGz=179,127`)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`
