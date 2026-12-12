# 2026-12-11 Minimal Default HUD (`#5224`)

- **Tool / Model:** Antigravity swarm (`ui-craft` / `coordinator`)
- **Issue:** `#5224` (coordinating with `#5225` `@player-controller`)
- **Branch:** `antigravity/feat-5224-minimal-default-hud`

## What changed

### Slice 1 — `@arcward/ui` collapsible core controls & `showTrigger` support
- **`packages/ui/src/panels/ring-picker/panel.ts`**:
  - Start the `Ring` corner card collapsed (`collapsibleHeader('Ring', body, false)`) on initial load so only the compact `Ring` header renders at rest.
  - Moved `habitatBtn` (`Open 3D Ring`) and `orreryBtn` (`Orrery`) from the always-visible header into `viewsRow` inside the collapsible `body`.
- **`packages/ui/src/panels/time/panel.ts`**:
  - Start `Time` collapsed (`collapsibleHeader('Time', body, false)`) so the time slider, presets, and `Time Spectacles` sit cleanly behind the compact header chip.
- **`packages/ui/src/panels/mode/panel.ts`**:
  - Kept the compact `Walk` / `Fly` switcher pill always visible and gated Fly sub-controls (`Speed`, `Hop`, `Pilot`, `Speed & Hop`) behind a compact `Speed & Hop` disclosure toggle (`flyToolsOpen = false` on boot).
- **`packages/ui/src/panels/survey-readout/panel.ts`**:
  - Wrapped Survey metrics & controls in `collapsibleHeader('Survey', details, false)` with a compact header summary so bare `/` renders only a concise collapsed `Survey` chip until expanded.
- **`packages/ui/src/panels/audio-captions/{captions,panel,public}.ts`**:
  - Added `AUDIO_SOUNDSCAPE_CONTROLS_ATTR` and `showControls` support in `AUDIO_SOUNDSCAPE_STATE_EVENT` so bare `/` can suppress resting `.aw-cap-controls` (`Sound: Muted` / `Captions: On`) while still showing live caption cues and explicit `?flags=audio-soundscape` controls.
  - Added `AUDIO_CAPTIONS_CHANGE_EVENT` to keep `Options` and `audio-captions` synchronized.
- **`packages/ui/src/panels/options/{types,panel,public}.ts`**:
  - Added `Sound Captions` toggle row under Audio, synced via `AUDIO_CAPTIONS_STORAGE_KEY` & `AUDIO_CAPTIONS_CHANGE_EVENT`.
  - Extended `OPTIONS_QUICK_LAUNCHERS` with `sound-mixer` and `flag-hub` and optional `toolId`.
  - Added cancelable `OPTIONS_OPEN_TOOL_EVENT` (`arcward:open-tool`) in `triggerQuickLauncher` so integrated `apps/web` `tool-dock` handlers open tucked tools in-page with zero full-page reload (resolving Walk-mode reload issues for Autopilot & others) while keeping standalone `@arcward/ui` tests working identically.
- **`packages/ui/src/panels/{cairns,artifacts,echo-stones,fauna-guide,field-journal,flag-hub}/`**:
  - Added optional `showTrigger?: boolean` (default `true`) on panel details/normalized types so bare `/` default boots can suppress resting bottom-left launcher pills (`barEl` / `openBtn` + empty `el`) while keeping dialogs, proximity cards, 3D markers, and explicit `?flags=...` pills working properly.
  - Ensured `el.hidden = false` is set before calling `dialog.showModal()` when opening any `<dialog>` whose trigger is hidden at rest, and restored hidden state on close.
- **Browser & Node tests updated in `@arcward/ui`:**
  - Updated collapsed-by-default assertions in `ring-picker`, `time`, `mode`, `survey-readout` `.browser.test.ts` and `options/panel.test.ts`; added `showTrigger: false` coverage in `cairns`, `fauna-guide`, `field-journal`, and `flag-hub` `.test.ts`.

### Slice 2 — `apps/web` bare-`/` decluttering, unified `Tools` catalog & in-page routing
- **Decision (`docs/decisions/2026-12-12-minimal-default-hud.md`, `Status: proposed`)**: documented minimal default HUD policy keeping compact corner essentials on bare `/` while preserving explicit `?flags=<name>` standalone triggers.
- **`apps/web/src/ui/onboarding-boot.ts`**: removed `attachLauncherDock(document)` (`#aw-hud-dock`) so the bottom-center pill bar no longer mounts.
- **`apps/web/src/skeleton/wire.ts` & `apps/web/src/skeleton/bare-launchers.ts`**:
  - Passed `activeFlagNames: explicitFlagNames` (`app.address?.flags`) and `injectDomUi: false` (now the default) so bare `/` stops injecting `.aw-bare-dock-strip` / `Craft` / `PILOT` / `Dig|Draw|Build` DOM strips.
  - Wired `launch('flight-autopilot')` to delegate first via cancelable `arcward:open-flight-autopilot` (`ev.preventDefault()`) and `launch('craft')` to reuse `craftUiApi(app)` / `[data-panel="craft"] button`, preventing duplicate controllers or broken selectors.
- **`apps/web/src/tool-dock/boot.ts`**:
  - Fixed `id: 'cairns'` from `flag: 'cairns'` to `flag: 'signal-cairns'` (`#5225` alignment).
  - Added bare-`/` tucked tools (`ring-minimap`, `ring-atlas`, `field-guide`, `field-journal`, `expedition-journal`, `fauna`, `artifacts`, `shared-edits`, `live-presence`, `sound-mixer`, `world-lab`, `controls-guide`) with `openEvent` bindings.
  - Subscribed to `@arcward/ui`'s `OPTIONS_OPEN_TOOL_EVENT` (`arcward:open-tool`, `ev.preventDefault()` for active/lazy tools) so `Options` quick launchers open panels in-page with zero full-page reload.
- **Secondary flags, stubs & bridges (`flags/*.ts`, stubs, boots)**:
  - `flags/audio-soundscape.ts`: sets `data-arcward-audio-controls="off"` on bare `/` (`"on"` when explicit), syncing `showControls` in `arcward:audio-soundscape-state`.
  - `controls-guide`, `ring-minimap`, `ring-atlas`, `field-guide`, `expedition-journal`, `flight-autopilot`, `sound-mixer`, `live-presence`, `shared-edits`, `field-journal`, `flag-hub`, `signal-cairns`, `physical-artifacts`, `echo-stones`, `fauna`, `world-lab`: added `mountTrigger` / `showTrigger` / `showGuideTrigger` options (`false` on bare `/` default, `true` when explicitly listed in `app.address.flags` or called directly, plus shared `/w/` for `shared-edits`), suppressed bare-`/` `?` override in `controls-guide` so `@arcward/ui` `Help` owns `?`, and wired `arcward:open-*` cancelable listeners for in-page open/toggle.
- **Tests updated/added in `apps/web`**:
  - Updated bare-`/` assertions and explicit-flag parity tests in `flags/{defer-slice-2c,field-journal,flight-autopilot,ring-minimap,audio-soundscape}.test.ts`, `flags/audio-soundscape.browser.test.ts`, `skeleton/bare-launchers.{test,browser.test}.ts`, and `tool-dock/boot.test.ts`.
  - Added `apps/web/src/skeleton/minimal-hud.browser.test.ts` covering `1440×900` + `390×844` zero-overlap/zero-duplicate layout, Tools/Options in-page opens, and explicit `?flags=...` restoration.

### Slice 3 — Chromium integration fixes & live bare-`/` visual verification
- **`apps/web/src/tool-dock/boot.ts` & `apps/web/src/skeleton/wire.ts`**: passed `activeFlagNames` (runtime `on` default-enabled main-thread flags from `startSkeleton`) into `attachToolDock` so default-on tucked panels (`world-lab`, `sound-mixer`, `ring-minimap`, `ring-atlas`, `field-guide`, `field-journal`, `expedition-journal`, `controls-guide`, `live-presence`, `shared-edits`, etc.) show `"Open"` in `Tools` and cancel `arcward:open-tool` in-page instead of falling back to `?flags=...` URL reloads (`app.flags` only holds `workerFlags` / URL tokens). Updated `apps/web/src/tool-dock/boot.test.ts`.
- **`apps/web/src/{world-lab,cairns,echo-stones}/boot.ts`**: fixed first-wake lazy panel race (`packages/ui/src/lazy.ts` drops buffered `WORLD_LAB_EVENT` / `SIGNAL_CAIRNS_EVENT` / `ECHO_STONES_EVENT` if `onReady` publishes synchronously during `mount()`): retained `pendingOpen` / `pendingOpenNonce` until `*_READY_EVENT` fires so clicking a tucked tool via `Tools` / `Options` opens the dialog immediately on first click.
- **`packages/ui/src/panels/audio-captions/panel.ts`**: added narrow desktop (`:not(.aw-phone)`) media rules (`max-width: 640px` flows static cleanly in `.aw-bottom-left` above/beside collapsed `Time`; `641px–719px` constrains width to `min(20em, max(140px, calc(100dvw - 420px)))`) so live ambient cues never overlap `Time` at `390×844`.
- **Browser test alignment**: updated collapsed-by-default test interactions in `packages/ui/src/{a11y,layout-overlap,mount,panels/survey-readout/panel}.browser.test.ts` (`56/56` files, `312/312` tests pass in `8.32s`), corrected `.aw-cap-controls` selector in `apps/web/src/flags/audio-soundscape.browser.test.ts`, and verified `apps/web/src/skeleton/minimal-hud.browser.test.ts` (`3/3` pass in `3.31s`).
- **Live WebGPU bare-`/` screenshots captured & inspected (`docs/log/2026-12-11-feat-5224-minimal-default-hud/`, `0` console/page errors):**
  - `bare-desktop-1440x900.png`: uncluttered corner HUD (compass, collapsed `Ring` & `Time` chips, top-right `Share | Photo | Live | Saved`, `? Help`, `Options`, `Tools /`, `Walk | Fly · gol-bel · 44 m`, bottom-right `Privacy`), zero `#aw-hud-dock`, zero bare-launcher strips, zero duplicate buttons.
  - `bare-tools-open.png`: `Tools` dialog lists tucked panels cleanly with `"Open"` badges (in-page open).
  - `bare-options-open.png`: `Options` dialog surfaces `Sound Captions` + `Quick Launch` buttons.
  - `bare-mobile-390x844.png`: mobile layout folds HUD behind `Menu`, leaving touch zones clear (`Tap to start`, thumb controls).

## Checks (Slice 1 + Slice 2, off-GPU on `9c278d8f8`)
- `TURBO_FORCE=true pnpm check --strict --browser=none` — `pnpm check passed on 9c278d8f8 in 20 s` (`7/7` Turbo tasks, `0` cached):
  - `node --experimental-strip-types tools/check/src/cli.ts --browser=none` — `repo checks passed` (`19/19` in `2.9 s`)
  - `@arcward/ui` `lint` (`biome check .`, `289` files, 0 errors), `typecheck` (`tsc --noEmit`), `test:node` (`vitest run --project node` — `70` files / `343` tests passed)
  - `@arcward/web` `lint` (`biome check .`, `1323` files, 0 warnings/errors), `typecheck`, `vite build`, `test:node` (`vitest run --project node` — `353` files / `2144` tests passed in `14.12s`)

## Checks (Slice 3, targeted Chromium re-runs before full `pnpm check --strict`)
- `pnpm --filter @arcward/ui test:browser` — `56 passed (56)` / `312 passed (312)` in `8.32s`
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/skeleton/minimal-hud.browser.test.ts` — `3 passed (3)` in `3.31s`
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/audio-captions/captions.browser.test.ts src/a11y.browser.test.ts src/layout-overlap.browser.test.ts` — `3 passed (3)` / `25 passed (25)` in `1.39s`
- *(Running final uncached `TURBO_FORCE=true pnpm check --strict` next on HEAD; exact receipt recorded on PR `#5253` and below if amended.)*
