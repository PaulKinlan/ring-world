# 2026-12-09 — Flag Graduation Wave 2: Core Craft, Flight & Exploration Defaults

**Agent / Tool:** Antigravity swarm worker (`render-post`)
**Branch:** `antigravity/feat-core-craft-and-exploration-graduation-w2`

## Summary

Graduates 5 mature, cold-boot-safe craft, flight, and exploration tools to default-on core via `FeatureFlag.defaultEnabled: true` (per accepted `2026-12-09-graduate-flags-to-core-with-options.md`), keeping `0` overlap with `skeleton/flags.ts` (`#10443`), Wave 1 Options Drawer / presets, and Boost Gates / Flight Deck integration:

- `apps/web/src/flags/craft.ts` (`craft`, `defaultEnabled: true`)
- `apps/web/src/flags/field-guide.ts` (`field-guide`, `defaultEnabled: true`)
- `apps/web/src/flags/expedition-journal.ts` (`expedition-journal`, `defaultEnabled: true`)
- `apps/web/src/flags/ring-minimap.ts` (`ring-minimap`, `defaultEnabled: true`)
- `apps/web/src/flags/flight-autopilot.ts` (`flight-autopilot`, `defaultEnabled: true`)
- `apps/web/src/flags/craft.browser.test.ts`: Updated the Craft opt-out test to `?flags=no-craft` (`no-craft` hides the Craft HUD cleanly while bare boot activates Craft by default).
- `apps/web/src/skeleton/skeleton-test-helpers.ts`: Switched `PLUMBING` opt-outs to derive `no-<name>` dynamically from `allFlags().filter((f) => f.defaultEnabled)` (covering `audio-soundscape`, `lighter-graphics-offer`, Wave 2 flags, and future Wave 3 default-on flags cleanly).
- `apps/web/src/flags/core-graduation-w2.test.ts`: Unit tests verifying `defaultEnabled: true`, `configure === undefined`, `flagsOn([], allFlags())` default activation, and independent `no-<name>` / `-<name>` opt-outs for all 5 Wave 2 flags.
- `README.md`: Regenerated via `pnpm --filter @arcward/web run flags:doc` (`236 flags, 31 on by default`).

## Off-GPU Verification (`origin/main` `df7aad0dc`)

- `biome check --vcs-enabled=false` on touched `.ts` files, `@arcward/web` `tsc --noEmit` (`tsconfig.json` + `tsconfig.node.json`), `pnpm check --browser=none` (`repo checks` `17/17`, `flags-doc.test.ts`, `bundle-diet.test.ts`, `@arcward/web:test:node`, `@arcward/web:build`).
- Browser suite + full `pnpm check`: pending `[gpu-lock]` slot.
