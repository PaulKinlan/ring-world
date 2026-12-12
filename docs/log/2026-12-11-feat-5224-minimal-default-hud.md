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

### Slice 2 — `apps/web` bare-`/` decluttering, unified `Tools` catalog & verification
- *Pending next commit.*

## Checks (Slice 1, off-GPU)
- `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/ui` — clean
- `pnpm --filter @arcward/ui typecheck` (`tsc --noEmit -p tsconfig.json`) — passed
- `pnpm --filter @arcward/ui test:node` (`vitest run --project node`) — `70` files / `343` tests passed
- `pnpm --filter @arcward/ui lint` (`biome check .`) — passed (`289` files, 0 errors)
- `node --experimental-strip-types tools/check/src/cli.ts --browser=none` — `19/19` repo checks passed
- *Browser tests (`chromium-isolated`) & full `pnpm check` will run once `[chromium-slot]` is available after Slice 2.*
