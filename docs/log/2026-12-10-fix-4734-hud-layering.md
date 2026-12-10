# 2026-12-10 — HUD z-index ladder: launcher pills never cover open `@arcward/ui` flyouts (Closes #4734)

- **Agent:** `[antigravity opus-5.5-high]` (`render-terrain`)
- **Branch:** `antigravity/fix-4734-hud-layering-and-rails`

## Bug (Paul, live on arcward.app)

When the `Presence` flyout under the top-left RING card was open, the `Autopilot · Off [Alt+Shift+=]` pill painted over it and hid `DISTANCE FILTER` / `All ring`.

**Root cause:** `#arcward-ui` set an inline `z-index: 10`, and `.aw-ui` also used `10`. That trapped every `@arcward/ui` flyout (Presence `z-index: 20`, the open Atlas panel `20`) inside a stacking context at `10`. Meanwhile the graduated `document.body` launcher pills used `12..40`: autopilot `26`, expedition journal `39`, ring mini-map `40`, sound mixer `37`, field guide `36`, contextual HUD `22`, controls guide, options and live presence `16`, ring atlas and shared edits `14`.

## Fix: one stacking ladder (`apps/web/src/hud/z-ladder.ts`)

| Rung | Who |
| --- | --- |
| `1..9` | world / canvas overlays (unchanged; arch sightlines, notable features, quick-jump stay below the UI) |
| `15` | resting `document.body` launcher pills |
| `30` | `#arcward-ui` and `.aw-ui` at rest |
| `50` | open non-modal body drawers (live presence roster, shared-edits drawer, ring mini-map card) |
| `60` | `#arcward-ui` / `.aw-ui` while `.aw-presence-flyout` or the open Atlas panel (`.aw-p-atlas.aw-atlas-open`) is shown |

Modal `<dialog>.showModal()` surfaces are unaffected; they render in the browser top layer.

- `flags/ui-onboarding-and-privacy.ts`: the root no longer carries an inline `z-index`. A ref-counted ladder stylesheet (`ensureHudLadderStyle`) sets `30` and raises it to `60` with `:has(...)`. Its cleanup runs on teardown.
- `packages/ui/src/style.ts`: `.aw-ui` changes `10 → 30`, plus the same `:has(...) → 60` rule. This covers hosts that mount `.aw-ui` without the web root, e.g. workbenches.
- The 11 graduated bare-`/` launchers move to `15`: `options-drawer`, `controls-guide`, `field-guide`, `ring-atlas`, `live-presence`, `shared-edits`, `contextual-hud`, `expedition-journal`, `flight-autopilot`, `sound-mixer`, `ring-minimap`.
- `live-presence`, `shared-edits` and `ring-minimap` also get a `:has(<drawer>:not([hidden])) { z-index: 50 }` rule, so an open drawer rises above resting pills and drops back to `15` when closed.
- **Brief correction:** `.aw-atlas-drawer` does not exist in `@arcward/ui`. The open Atlas state is `.aw-p-atlas.aw-atlas-open`, so the ladder uses that selector.

## Not in this PR: launcher rails (follow-up slice)

The brief also asked for a shared flex launcher rail to replace the modules' hardcoded `top`/`left` and `:has(...)` offsets. I split that out:
- It rewrites positioning for 11 modules, and their existing browser tests pin pixel positions (e.g. `flight-autopilot` asserts `left: 14px; top: 374px`).
- It is independent of the stacking bug. The ladder alone fixes what Paul reported, because the UI root now outranks every pill whenever a flyout is open.

The rails refactor is proposed as its own slice on the board.

## Tests

New `apps/web/src/skeleton/hud-layering.browser.test.ts` (real Chromium, 4 tests):
- **1280×720 and 1440×900.** Mounts the production-style `#arcward-ui` root, `mountUi`, the real `attachFlightAutopilot` and the real `attachExpeditionJournal`, then checks:
  - pills sit at `15` and the UI root at `30` at rest;
  - opening `Presence` raises the root to `60`;
  - `document.elementsFromPoint` over the flyout's buttons and a 6×6 grid finds the flyout before any launcher host;
  - the same holds after dragging the Autopilot pill directly onto the flyout;
  - closing the flyout returns the root to `30`.
- **Body drawers.** Live presence, shared edits and the ring mini-map go `15 → 50 → 15` as their drawer opens and closes.
- **Stylesheet lifecycle.** The ladder stylesheet is ref-counted and removed on the last release.
- **Negative control.** With the old values restored (root inline `z-index: 10`, `.aw-ui` `10`, autopilot `26`, journal `39`), the test fails exactly as Paul reported: `launcher pill paints above the Presence flyout at (183, 407)`.

## Checks

- `biome` clean, `@arcward/web typecheck` pass.
- Targeted Chromium run, in the Chromium-only slot: `hud-layering` (`4/4`), `bare-launchers`, and the browser suites of `flight-autopilot`, `expedition-journal`, `controls-guide`, `field-guide`, `ring-atlas`, `live-presence`, `shared-edits`, `sound-mixer`, `ring-minimap` and `mobile`. Result: **`15/15` files, `55/55` tests**. `@arcward/ui` Chromium: **`53/53` files, `286/286` tests**.
- `pnpm check --browser=none`: pass in `13 s` (`17/17` repo checks; `@arcward/ui:test:node` `65/65` files, `321/321` tests; `@arcward/web:test:node` `268/268` files, `1,528/1,528` tests; lint, typecheck and build pass). IP scan clean.
- **Full `pnpm check` (Chromium-only slot, `pnpm install --frozen-lockfile --prefer-offline`):** `pnpm check passed on e98dd7277 in 58 s`. That covers `17/17` repo checks and `@arcward/web:test:node` `269/269` files / `1,532/1,532` tests. Browser runs: `@arcward/ui:test:browser` `53/53` files / `286/286` tests; `@arcward/web:test:browser` `chromium-isolated` `95/95` files / `247/247` tests, plus the copy config at `22/23` files / `72/74` tests (the existing `skeleton-shared` skip).
