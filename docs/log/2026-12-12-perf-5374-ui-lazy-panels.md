# 2026-12-12 · Deep Sweep `#5374` Phase 2 Slice 1: Cold-Boot `onboarding-boot` Lazy UI Panels Diet (`Refs #5374, Refs #4765`)

**Agent:** `@render-trees`  
**Branch:** `antigravity/perf-5374-ui-lazy-panels`  
**Issues:** `Refs #5374`, `Refs #4765`

## Summary

Trimmed the `@arcward/web` production cold-boot `@arcward/ui` onboarding chunk (`apps/web/dist/assets/onboarding-boot-*.js`) without changing initial visible bare `/` HUD, `<section data-panel>` slot ordering, `#959` `READY_EVENT` startup replay, or any existing test suites:

1. **Inlined `DORMANT_PANEL_SPECS` event/ready/dataset string literals in `packages/ui/src/lazy.ts`** (`26` specs), removing all static runtime `./panels/*/types.ts` imports from `lazy.ts` (`gear/types.ts` `11,126 B`, `inventory/types.ts` `8,582 B`, `survival/types.ts` `5,376 B`, plus `23` other dormant `types.ts` modules). Added an explicit 1:1 `EXPECTED_DORMANT_CONTRACTS` parity assertion table in `packages/ui/src/lazy.test.ts` so inline constants can never silently drift from `panels/*/types.ts`.
2. **Moved `4` dormant CustomEvent-driven panels out of `EAGER_PANELS` into `DORMANT_PANEL_SPECS`** (`#959` `readyEvent` / `readyAction` replay preserved verbatim):
   - `field-journal` (`area: 'bottom-left'`, `order: 68`, `48,441 B` panel dir source)
   - `presence` (`area: 'top-left'`, `order: 20`, `39,816 B` panel dir source)
   - `chord-arc` (`area: 'bottom-right'`, `order: 6`, `32,046 B` panel dir source)
   - `thermals` (`area: 'bottom-left'`, `order: 25`, `17,875 B` panel dir source)
3. **Introduced `CONDITIONAL_PANEL_SPECS` + `installConditionalStub` (`packages/ui/src/lazy.ts`, `packages/ui/src/mount.ts`)** for `3` state/api-gated non-CustomEvent panels that are completely inactive on bare `/` production cold boot:
   - `discovery-toast` (`area: 'top-left'`, `order: 54`, `6,804 B` panel dir source) — dynamically loads only when `api.explore` or `state.address?.flags` includes `'ui-atlas-and-waypoints'`.
   - `waypoints` (`area: 'top-left'`, `order: 52`, `26,503 B` panel dir source) — dynamically loads only when `api.explore` or `state.address?.flags` includes `'ui-atlas-and-waypoints'`.
   - `errors` (`area: 'bottom-right'`, `order: 10`, `devOnly: true`, `5,847 B` panel dir source) — filtered out completely in `dev: false` builds (`0` DOM nodes, `0` chunk fetches); on `dev: true`, dynamically loads on mount and replays up to `20` buffered `{ k: 'error' }` `ObsRecord` entries.
4. Shared `startPanelLoad` + `destroySafely` helpers in `lazy.ts` and `createLazyHandlers` in `mount.ts` cleanly handle teardown/cancellation and state changes via `mount.ts` (`probeConditionals()` on boot and `update()`).

Remaining `18` `EAGER_PANELS` (`atlas`, `audio-captions`, `compass`, `controls-hint`, `craft`, `help`, `mobile-menu`, `mode`, `options`, `perf-hud`, `reticle`, `ring-picker`, `share`, `survey-readout`, `telemetry-notice`, `time`, `tool-dock`, `touch-controls`) remain eager because bare `/` visible HUD or synchronous non-`discoverPanels()` tests (`packages/ui/src/mobile-layout.browser.test.ts`, `apps/web/src/skeleton/minimal-hud.browser.test.ts`) inspect them on frame `0`.

## `@arcward/web` Cold-Boot `onboarding-boot-*.js` Measurements

Measured via `pnpm --filter @arcward/web build` (`vite build`, `2836`–`2840` modules) on the exact same machine before edits (`94ee790d5`), after edits (`bc2e7bd3d`), and after merging `origin/main` (`d8e10d6ab`, including `#5334` HUD typography floor):

| Metric | BEFORE (`94ee790d5`) | AFTER (`bc2e7bd3d`) | AFTER (`d8e10d6ab` merge) | Delta (`94ee790d5 -> bc2e7bd3d`) |
| --- | --- | --- | --- | --- |
| `onboarding-boot-*.js` raw (Vite kB) | `399.22 kB` (`399,223 B`) | `323.51 kB` (`323,512 B`) | `323.58 kB` | **`-75.71 kB` (`-19.0%`)** |
| `onboarding-boot-*.js` gzip (Vite kB) | `103.25 kB` (`103,254 B`) | `84.49 kB` | `84.50 kB` | **`-18.76 kB` (`-18.2%`)** |
| `onboarding-boot-*.js` raw (KiB) | `389.87 KiB` | `315.93 KiB` | — | **`-73.94 KiB`** |
| Sourcemap (`dist/assets/onboarding-boot-*.js.map`) source file count | `53` files | `43` files | `43` files | **`-10` files** (`0` dormant panels, `0` dormant `types.ts` files) |

## Checks

### Off-GPU Checks
- `pnpm --filter @arcward/ui test:node`: **`72/72` files (`360/360` tests) passed in `893 ms`** (`lazy.test.ts` `4/4`: full 3-way partition `18 + 26 + 3 = 47`, metadata parity, 1:1 dormant constant contract parity, conditional predicate matrix, `installConditionalStub` buffer/replay/cancel).
- `pnpm --filter @arcward/ui typecheck`: **PASS** (`0` errors).
- `pnpm --filter @arcward/ui lint` (`biome check .`): **PASS** (`303` files checked).
- `pnpm --filter @arcward/web typecheck` & `build`: **PASS** (`0` errors, `323.58 kB` / `84.50 kB` gz).
- Strict uncached off-GPU check (`bc2e7bd3d`): `pnpm install --frozen-lockfile --prefer-offline && TURBO_FORCE=true pnpm check --strict --browser=none --concurrency=2` -> **`pnpm check passed on bc2e7bd3d in 75 s`** (`0` cached across `7` Turbo tasks: `19/19` repo checks `12.9 s`; `@arcward/ui` `72/72` `360/360`; `@arcward/web` lint `1378` / `tsc` / `vite build` / Node `364/364` `2229/2229`).

### Part-2 Full Strict Chromium Verification (`[chromium-slot]`)
- Executed `TURBO_FORCE=true pnpm check --strict` (uncached, including `@arcward/ui:test:browser` and `@arcward/web:test:browser` on Chromium) on the synced final head commit; exact `<short sha>` receipt posted directly on PR `#5396` before marking Ready (`ready` label).
