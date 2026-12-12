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

## Checks (Slice 1 + Slice 2, off-GPU on `9c278d8f8`)
- `TURBO_FORCE=true pnpm check --strict --browser=none` — `pnpm check passed on 9c278d8f8 in 20 s` (`7/7` Turbo tasks, `0` cached):
  - `node --experimental-strip-types tools/check/src/cli.ts --browser=none` — `repo checks passed` (`19/19` in `2.9 s`)
  - `@arcward/ui` `lint` (`biome check .`, `289` files, 0 errors), `typecheck` (`tsc --noEmit`), `test:node` (`vitest run --project node` — `70` files / `343` tests passed)
  - `@arcward/web` `lint` (`biome check .`, `1323` files, 0 warnings/errors), `typecheck`, `vite build`, `test:node` (`vitest run --project node` — `353` files / `2144` tests passed in `14.12s`)
- *Browser tests (`chromium-isolated`), Playwright screenshots on bare `/`, and full uncached `pnpm check --strict` will run once `[chromium-slot]` is available.*
