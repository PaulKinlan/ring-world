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
- `apps/web/src/instant-class-switch/bridge.ts` + `apps/web/src/instant-class-switch/swap.test.ts`: Fixed the `applyFlagsStaggered` / `mountUi` ordering race exposed once Wave 2 graduated 4 alphabetical flags (`craft`, `expedition-journal`, `field-guide`, `flight-autopilot`) before `instant-class-switch`. `instantClassSwitchUiApi(app)` now stays live while `'instant-class-switch'` is in `app.flags` (unless disposed) and queues pre-registration `switchPreset()` calls until `registerInstantClassSwitch()` runs.
- `apps/web/src/craft/bridge.ts` + `apps/web/src/craft/craft.test.ts`: Applied the matching pre-registration `app.flags` + queued `setCraftTier` / `setCraftReducedMotion` guard to `craftUiApi(app)` so Craft HUD controls remain immune regardless of flag stagger order.
- `README.md`: Regenerated via `pnpm --filter @arcward/web run flags:doc` (`239 flags, 31 on by default`).

## Verification (`origin/main` `717425863`)

- Uncached `pnpm check` (`pnpm install --frozen-lockfile --prefer-offline`) on `70719390e`: **`pnpm check passed on 70719390e in 50 s`**
  - `repo checks`: `17/17` passed in `2.8 s`
  - `typecheck, lint, Node tests, and build (affected)`: passed in `7.9 s` (`biome` `899` files, `@arcward/web` `tsc --noEmit`, `vite build` `2239` modules, `@arcward/web:test:node` `250 passed (250)` files / `1448 passed (1448)` tests)
  - `browser tests (@arcward/web)`: passed in `38.1 s` (`chromium-isolated` `91 passed (91)` files / `239 passed (239)` tests including `src/flags/instant-class-switch.browser.test.ts` + `src/flags/craft.browser.test.ts`; `chromium` copy fallback `22 passed | 1 skipped (23)` files / `71 passed | 2 skipped (73)` tests with pre-existing `skeleton-shared.browser.test.ts` skip).
