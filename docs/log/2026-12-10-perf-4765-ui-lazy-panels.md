# 2026-12-10: Lazy Dormant Panel Splitting in `@arcward/ui` (`Refs #4765` Slice #4)

- **Tool/model:** Antigravity (`gemini-flash-next`), swarm worker `ui-craft`
- **Branch:** `antigravity/perf-4765-ui-lazy-panels` (merged `origin/main` @ `5fd1e9c59`, post-`#4770`/`#4771`/`#4772`)
- **Decision / Plan:** Implements `Refs #4765` Slice #4 (`#11872` audit, `#11877` greenlight).

## Problem

Although `#4770` moved `@arcward/ui` out of the cold HTML `<modulepreload>` graph into the lazy `onboarding-boot` path, loading `@arcward/ui` at UI mount still pulled a monolithic `882,075 B` (`223,391 B` gzip) barrel containing all 47 panels—including 22 genuinely dormant feature HUD/dialog panels (`world-lab`, `flag-hub`, `artifacts`, `echo-stones`, `cairns`, `transit-ride`, `script-decoder`, `world-markings`, `survey-callouts`, `rim-ascender`, `hydro-skimmer`, `coriolis-hops`, `a11y-settings`, `gear`, `inventory`, `fauna-guide`, `universe-chart`, `flight-overdrive`, `weather-hud`, `building`, `survival`, `caves-hud`) that stay hidden and unused on bare `/`. Two dynamic `import('@arcward/ui')` callers in `apps/web/src/` (`soundscape-boot.ts`, `ui-adaptive-scrim.ts`) also retained the entire package namespace, forcing Rollup/Rolldown to keep `discoverPanels()` and `panels/*/public.ts` panel re-exports statically bundled.

## Changes

- **`packages/ui/package.json`**: Added `"sideEffects": false` so pure panel barrels and unused package exports tree-shake cleanly.
- **`packages/ui/src/discover.ts`** (extracted from `packages/ui/src/mount.ts`): Houses synchronous `discoverPanels()` (`import.meta.glob('./panels/*/panel.ts', { eager: true })`) for workbenches and test suites, re-exported via `packages/ui/src/core/public.ts` and `mount.ts`.
- **`packages/ui/src/lazy.ts`**:
  - Defines `EAGER_PANELS` (25 panels: 20 core/bare-`/` HUD + 5 bare-`/` active default panels `audio-captions`, `chord-arc`, `field-journal`, `presence`, `thermals` so bare `/` avoids extra chunk waterfalls and preserves frame-accurate layout parity) and `DORMANT_PANEL_SPECS` (22 genuinely dormant `CustomEvent`-triggered feature panels with `id`/`area`/`order`, trigger event names, `readyEvent` / `readyAction`, optional `datasetKey`, and `() => import('./panels/<id>/panel.ts')`).
  - `isDormantDeactivationEvent()` skips null/malformed payloads or explicit `{ active: false }`, `{ enabled: false }`, and `{ visible: false }` deactivation broadcasts without triggering chunk loads.
  - `installDormantStub()` registers `doc` trigger listeners, buffers triggering events (deduped by `event.type`), probes `#959` pre-boot dataset flags and `READY_EVENT` / `readyAction` listeners on mount, and intercepts `doc.addEventListener` synchronously around `realPanel.mount(ctx)` to replay buffered events directly to the newly mounted panel only if a live `READY_EVENT` reply did not already deliver fresher state—avoiding duplicate `document.dispatchEvent` delivery to sibling listeners such as `apps/web/src/artifacts/render-sync.ts`. Cancels cleanly on `ui.destroy()`.
- **`packages/ui/src/mount.ts`**: Default `mountUi()` (when `options.panels` is omitted) sorts `EAGER_PANELS` + `DORMANT_PANEL_SPECS` together into canonical `(order, id)` DOM order, creating synchronous hidden `<section class="aw-panel aw-p-<id>" data-panel="<id>">` placeholders inside `.aw-<area>` and mounting eager panels + dormant stubs.
- **`apps/web/src/audio/soundscape-boot.ts` & `apps/web/src/flags/ui-adaptive-scrim.ts`**: Replaced namespace-retaining `uiMod = ...` variables with destructured constant extraction (`{ AUDIO_SOUNDSCAPE_CUE_EVENT }` and `{ SCENE_LUMINANCE_DATASET_KEY, SCENE_LUMINANCE_EVENT }`) so `@arcward/ui` exports tree-shake down to `mountUi`.
- **Synchronous Test & Workbench Compatibility**: Passed `{ panels: discoverPanels() }` in `packages/ui/src/test-mount.ts`, `packages/ui/src/panels/{fauna-guide/fauna-guide,flag-hub/flag-hub,gear/gear}.browser.test.ts`, `packages/ui/workbench/{all-panels,m3-m6}.ts`, `apps/web/src/flag-hub/flag-hub-v2.browser.test.ts`, `apps/web/src/skeleton/hud-layering.browser.test.ts`, and `apps/web/src/flags/ui-survey-callouts.browser.test.ts`.
- **Tests Added**:
  - `packages/ui/src/lazy.test.ts`: verifies 100% disjoint partition of `discoverPanels()` into `EAGER_PANELS` (25) + `DORMANT_PANEL_SPECS` (22), metadata parity (`area`, `order`, `toggled: false`, `devOnly: false`), dynamic `load()` IDs, and `isDormantDeactivationEvent()` filtering.
  - `packages/ui/src/lazy.browser.test.ts`: real Chromium verification of synchronous slot order, dormant deactivation filtering, lazy activation with single-delivery replay (`siblingSpy` called once), `#959` pre-mount dataset + `READY_EVENT` handshake, and `ui.destroy()` cancellation.

## Bundle Measurements (`pnpm --filter @arcward/web build`)

Measured on `origin/main` (`68ddc56d2` baseline) vs branch (`antigravity/perf-4765-ui-lazy-panels` merged with `5fd1e9c59`):

| Bundle / Metric | `origin/main` (`68ddc56d2`) | Branch (`HEAD`) | Delta |
| --- | --- | --- | --- |
| `@arcward/ui` + `onboarding-boot` runtime load (`apps/web/dist/assets/`) | `896,498 B` raw (`882,075` `src-*.js` + `14,423` `onboarding-boot`) / `228,999 B` gz (`223,391` + `5,608`) | `371,210 B` (`onboarding-boot-*.js`) + `640 B` (`src-*.js`) = `371,850 B` raw / `95,225` + `446` = `95,671 B` gz | **`-524,648 B` (`-58.5%`) raw / `-133,328 B` (`-130.2 KiB` / `-58.2%`) gz** |
| Lazy dormant panel chunks (`panel-*.js`) | `0` chunks (all eager) | `22` chunks (`9,060`–`30,882 B` raw / `2,646`–`8,125 B` gz) | Deferred until first feature trigger |
| `[INEFFECTIVE_DYNAMIC_IMPORT]` on UI panels | N/A | `0` | Clean split |

## Verification

- `pnpm --filter @arcward/ui typecheck` + `lint` + `vitest run --project node --repeats 10 src/lazy.test.ts` (`2/2` x 10): PASS.
- Targeted Chromium suites (`src/lazy.browser.test.ts` `3/3`, `src/mobile-layout.browser.test.ts` `22/22`, `src/flags/audio-soundscape.browser.test.ts` `3/3`, `src/mobile/integration.browser.test.ts` `2/2`): ALL PASS.
- Full uncached `[chromium-slot]` `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on `49247b5c7`: **`pnpm check passed on 49247b5c7 in 112 s`**:
  - `19/19` repo checks in `2.1 s` (incl. `ui-hygiene`, `hud-z-ladder`, `ip-hygiene`, `test-hygiene`).
  - Affected `typecheck`, `lint`, Node tests, and build (`7/7` tasks, `10.9 s`): `@arcward/ui:test:node` **`66/66` files / `324/324` tests**; `@arcward/web:test:node` **`273/273` files / `1,549/1,549` tests**; `@arcward/web:build` PASS.
  - Uncached Chromium browser tests (`87.3 s`): `@arcward/ui:test:browser` **`54/54` files / `292/292` tests**; `@arcward/web:test:browser` `chromium-isolated` **`96/96` files / `257/257` tests**, `vitest.copy.config.ts` **`22/23` files / `72/74` tests** (pre-existing `skeleton-shared.browser.test.ts` skip).
