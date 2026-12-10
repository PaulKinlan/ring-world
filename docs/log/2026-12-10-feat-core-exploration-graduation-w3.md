# 2026-12-10 — Flag Graduation Wave 3: Core Exploration, Comfort & Audio Stings Defaults

**Agent / Tool:** Antigravity swarm worker (`render-post`)
**Branch:** `antigravity/feat-core-exploration-graduation-w3`

## Summary

Graduates 5 mature, cold-boot-safe, `apply()`-only exploration, accessibility/contrast, and audio sting flags to default-on core via `FeatureFlag.defaultEnabled: true` (per accepted `2026-12-09-graduate-flags-to-core-with-options.md`), while leaving `configure()`-based flags (`signal-cairns`) and top/right fixed-strip overlays (`waypoints`, `eclipse-watch`) separate to preserve zero HUD collision on bare `/` and zero overlap with Wave 2 (`PR #4637`), `#4604`, `#4603`, or `#2330`:

- `apps/web/src/flags/audio-stings.ts` (`audio-stings`, `defaultEnabled: true`, gesture-gated `AudioContext`, zero idle CPU, zero DOM overlays)
- `apps/web/src/flags/field-journal.ts` (`field-journal`, `defaultEnabled: true`, `@arcward/ui` toggled `field-journal` panel `KeyJ`, zero fixed overlays)
- `apps/web/src/flags/ring-thermals.ts` (`ring-thermals`, `defaultEnabled: true`, dormant `KeyL` thermal lift-variometer HUD, `{ progressiveInit: true }`, zero fixed overlays)
- `apps/web/src/flags/ui-adaptive-scrim.ts` (`ui-adaptive-scrim`, `defaultEnabled: true`, adaptive `--aw-bg-alpha` luminance contrast, zero DOM elements)
- `apps/web/src/flags/ui-survey-callouts.ts` (`ui-survey-callouts`, `defaultEnabled: true`, projected survey callout pins `KeyI`, zero initial overlays)
- `apps/web/src/skeleton/skeleton-test-helpers.ts`: Updated `PLUMBING` to derive `no-<name>` dynamically from `allFlags().filter((f) => f.defaultEnabled)`.
- `apps/web/src/flags/core-graduation-w3.test.ts`: Unit regression tests verifying `defaultEnabled: true`, `configure === undefined`, bare-boot `flagsOn([], allFlags())` activation, and independent `no-<name>` / `-<name>` opt-outs for all 5 Wave 3 flags.
- `README.md`: Regenerated via `pnpm --filter @arcward/web run flags:doc`.

## Off-GPU Verification (`origin/main` `b1f1691d7`)

- Pending off-GPU verification (`flags:doc`, `biome`, `tsc --noEmit`, targeted `vitest --project node`, `pnpm check --browser=none`) and `[gpu-lock]` full `pnpm check`.
