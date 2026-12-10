# 2026-12-10 — Flag Graduation Wave 3: Core Exploration, Comfort & Audio Stings Defaults

**Agent / Tool:** Antigravity swarm worker (`render-post`)
**Branch:** `antigravity/feat-core-exploration-graduation-w3`

## Summary

Graduates 5 mature, cold-boot-safe, `apply()`-only exploration, comfort, and audio ambience/sting flags to default-on core via `FeatureFlag.defaultEnabled: true` (per accepted `2026-12-09-graduate-flags-to-core-with-options.md`), while leaving `configure()`-based flags (`signal-cairns`), top/right fixed-strip overlays (`waypoints`, `eclipse-watch`), and `ui-survey-callouts` (whose pill sits inside the left mobile thumb zone on `844x390` phones) separate to preserve zero layout/thumb-zone collisions on bare `/` and zero overlap with Wave 2 (`PR #4637`), `#4604`, `#4603`, or `#2330`:

- `apps/web/src/flags/audio-ambience.ts` (`audio-ambience`, `defaultEnabled: true`, gesture-gated AudioWorklet wind/thin-air/submersion/shoreline water ambience, zero DOM)
- `apps/web/src/flags/audio-stings.ts` (`audio-stings`, `defaultEnabled: true`, gesture-gated `AudioContext`, zero idle CPU, zero DOM overlays)
- `apps/web/src/flags/field-journal.ts` (`field-journal`, `defaultEnabled: true`, `@arcward/ui` toggled `field-journal` panel `KeyJ`, zero fixed overlay)
- `apps/web/src/flags/ring-thermals.ts` (`ring-thermals`, `defaultEnabled: true`, dormant `KeyL` thermal lift-variometer HUD, `{ progressiveInit: true }`, zero fixed overlays)
- `apps/web/src/flags/ui-adaptive-scrim.ts` (`ui-adaptive-scrim`, `defaultEnabled: true`, adaptive `--aw-bg-alpha` luminance contrast, zero DOM elements)
- `apps/web/src/flags/core-graduation-w3.test.ts`: Unit regression tests verifying `defaultEnabled: true`, `configure === undefined`, bare-boot `flagsOn([], allFlags())` activation, and independent `no-<name>` / `-<name>` opt-outs for all 5 Wave 3 flags.
- `README.md`: Regenerated via `pnpm --filter @arcward/web run flags:doc` (`242 flags, 36 on by default`).

## Verification (`origin/main` `d3fb9b0ec`)

- Uncached `pnpm check` (`pnpm install --frozen-lockfile --prefer-offline`) on `cf2ff0d48`: **`pnpm check passed on cf2ff0d48 in 40 s`**
  - `repo checks`: `17/17` passed in `2.3 s`
  - `typecheck, lint, Node tests, and build (affected)`: passed in `7.7 s` (`biome` `914` files, `@arcward/web` `tsc --noEmit`, `vite build` `2250` modules, `@arcward/web:test:node` `254 passed (254)` files / `1465 passed (1465)` tests)
  - `browser tests (@arcward/web)`: passed in `28.2 s` (`chromium-isolated` `91 passed (91)` files / `240 passed (240)` tests including `src/mobile/integration.browser.test.ts`, `src/flags/instant-class-switch.browser.test.ts`, `src/skeleton/bare-launchers.browser.test.ts`, `src/skeleton/skeleton-defaults.browser.test.ts`; `chromium` copy fallback `22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests with pre-existing `skeleton-shared.browser.test.ts` skip).
