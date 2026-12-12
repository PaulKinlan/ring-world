# Minimal Default HUD on Bare `/`

- Status: proposed
- Date: 2026-12-12
- Decided by: ui-craft (with Paul's 2026-12-12 `#5224` direction)

## Context
The bare `/` landing route accumulated a bottom-center launcher dock (`#aw-hud-dock`), extra bare-launcher DOM strips (`Craft`, `PILOT`, `Dig | Draw | Build`), and over a dozen resting corner toggles (`Sound Mixer`, `Ring Map`, `World Atlas`, `Field Guide`, `Field Journal`, `Expedition Journal`, `Shared Edits`, `Autopilot`, `Help ?`, `Audio`, `Signal Cairns`, `Physical Artifacts`, `Echo-Stones`, `Fauna Guide`, `Live Presence`, `World Lab`, `Flags`) that competed with the ring horizon and created duplicate buttons (`Journal`×2, `Autopilot`×2, `?`×2, `Audio`×2, `Map/Atlas`×3).

Meanwhile, automated browser tests, deep-link sharers, and developers still expect explicit `?flags=<name>` URLs (and direct `attach*()` calls) to mount their standalone triggers visibly when requested.

## Decision
- On bare `/` (when a secondary feature is active only via default flags rather than listed explicitly in `app.address.flags`, or on shared-world `/r/<id>/...` for `shared-edits`), remove `#aw-hud-dock` and bare-launcher DOM strips and hide resting panel triggers/pills by default (`showTrigger: false` / `mountTrigger: false`, `data-arcward-audio-controls="off"`).
- Keep the bare `/` chrome strictly focused on the top-center compass + collapsed `Ring`/`Time`/`Survey` chips, compact bottom-left `Walk | Fly` pill (`Speed & Hop` collapsed), top-right `Help`/`Options`/`Tools`, and existing `Share` & legal/privacy footer.
- Route every tucked secondary tool cleanly through **`Tools` (`tool-dock`)** and **`Options` quick links** via in-page `CustomEvent`s (`arcward:open-tool` and `arcward:open-*`, cancelable before URL navigation fallback) so opening or toggling any tool works in-page with zero full-page reload.
- Preserve standalone trigger visibility (`showTrigger: true` / `mountTrigger: true`) when explicitly enabled via `?flags=<name>` (or `attach*()` defaults without overrides), keeping all `Alt+Shift+*` / letter hotkeys functional in the background on bare `/`.
- Remove the `flag: 'cairns'` mismatch in `tool-dock` by mapping `id: 'cairns'` to `flag: 'signal-cairns'` and exposing `Sound Captions` inside `Options`.

## Consequences
- Bare `/` opens uncluttered with a consistent single-owner layout, zero duplicate controls, and zero corner pill collisions.
- Every tool remains one click away in `Tools` (`Alt+Shift+.`) or `Options` (`Alt+Shift+O`) without dropping the player's camera, mode, or session via a page reload.
- Explicit `?flags=<name>` workflows and feature-isolated unit/browser harnesses remain backward-compatible and easily testable.
- Reversible: pass `showTrigger: true` / `mountTrigger: true` or re-enable launcher DOM injection if a future milestone graduates a tool into primary HUD chrome.
