# 2026-12-10 — Bottom-Center HUD Utility Dock for Graduated Bare-`/` Launchers (`Closes #4734` Slice 2)

- **Agent:** `[antigravity auto]` (`render-terrain`, stacked cleanly atop `PR #4742` Slice 1 `892ce226c`)
- **Branch:** `antigravity/fix-4734-hud-positioning-dock`
- **Scope (4 files added/edited on top of Slice 1 `PR #4742`):**
  - `apps/web/src/hud/launcher-dock.ts` (new): ref-counted bottom-center glass utility dock (`#aw-hud-dock`) adopting the 11 graduated bare-`/` launcher hosts (`controls-guide`, `options-drawer`, `field-guide`, `expedition-journal`, `flight-autopilot`, `ring-minimap`, `ring-atlas`, `live-presence`, `shared-edits`, `sound-mixer`, `contextual-hud`) via `MutationObserver` on `document.body`.
  - `apps/web/src/flags/ui-onboarding-and-privacy.ts`: mounts `attachLauncherDock(document)` alongside `ensureHudLadderStyle(document)` and tears it down on `stop()`.
  - `apps/web/src/skeleton/hud-layering.browser.test.ts`: extended from `4` to `8` real Chromium tests verifying the 4-zone cockpit at `1280×720`, `1440×900`, and `390×844` phone.
  - `docs/log/2026-12-10-fix-4734-hud-positioning-dock.md` (this log).

## Layout Solved (Paul's Full-Width Screenshot, `#11715`)

1. **Top-Center = Compass ONLY:** Clears `Field Guide`, `?` (`controls-guide`), `Options` (`options-drawer`), `Edits` (`shared-edits`), `Ring Atlas`, `Live Presence`, and `Ring Map` (`ring-minimap`) out of the upper sky completely.
2. **Top-Left = `RING` card + `Presence` ONLY:** Removes `Journal` and `Autopilot` from beneath `.aw-top-left` so `.aw-presence-flyout` opens into completely open sky at `z-index: 60`.
3. **Top-Right = `.aw-top-right` stack untouched:** `.aw-ui button.aw-opt-trigger` inside `#arcward-ui` is never adopted (`adopt` only matches direct children of `document.body`).
4. **Bottom-Center = Unified Glass Utility Dock (`#aw-hud-dock`):**
   - Desktop (`min-width: 761px` and `min-height: 561px`): fixed centered wrapping flex bar (`max-width: min(620px, calc(100vw - 680px))`, `bottom: max(12px, env(safe-area-inset-bottom, 0px))`), resting at `z-index: 15`, lifting to `bottom: 72px` when audio captions or toasts are active.
   - Zero ghost glass bar: `#aw-hud-dock:not(:has(> :not([hidden]))) { display: none; }` hides the dock whenever it is empty or only holds `[hidden]` triggers (such as `contextual-hud` peek pill or `/r/`-hidden `live-presence` / `shared-edits`).
   - Upward-opening popovers: `.aw-live-presence__drawer`, `.aw-se-drawer`, `.aw-rm-card`, and `.aw-sm-panel` open upward (`bottom: calc(100% + 10px); top: auto; max-height: min(65dvh, 460px); overflow-y: auto`) without reflowing sibling pills and elevate `#aw-hud-dock` to `z-index: 50` via `:has(...)`, dropping back to `15` when closed.
   - Preserves Clean View (`aw-clean`), `prefers-reduced-motion`, `forced-colors: active`, and phone mode (`display: contents` below `761px` / `561px` so `mobile-shell` and individual module tests stay untouched).
   - Zero breakage to isolated module tests: standalone module mounts without `#aw-hud-dock` keep their own fixed coordinates, and dock teardown returns adopted hosts cleanly back to `document.body`.

## Verification

- `biome check` (`3` files clean), `@arcward/web typecheck` PASS.
- Targeted Chromium run (`[chromium-slot]`):
  - `src/skeleton/hud-layering.browser.test.ts`: **`8/8` tests PASS** (`1280×720` & `1440×900` 0 px pairwise overlap across all docked launchers & `@arcward/ui` panels, all pills in bottom band & viewport, top half clear of body launchers, `.aw-presence-flyout` open in clear sky + `elementsFromPoint` topmost, all 4 popovers `live-presence` / `shared-edits` / `ring-minimap` / `sound-mixer` open upward inside viewport bounds & lift `15 -> 50 -> 15`, Clean View `aw-clean` hides/restores dock, `[hidden]`-only children draw no empty glass bar, `390×844` phone `display: contents` + clean release back to `document.body`).
  - `src/skeleton/bare-launchers.browser.test.ts`: **`1/1` PASS**.
  - `src/mobile/integration.browser.test.ts`: **`2/2` PASS** (`844×390` touch phone + `1280×720` laptop).
- Off-GPU `pnpm check --browser=none`: PASS in `18 s` (`17/17` repo checks; `@arcward/ui` + `@arcward/web` lint/typecheck/node/build, `@arcward/web:test:node` `269/269` files / `1,532/1,532` tests; IP scan clean).
- Full `[chromium-slot]` `pnpm check` on `ae05e1052` (merged with `origin/main` post-`#4749`/`#4742`/`#4744`/`#4737`/`#4740`, `f3149dcf0`):
  - **`pnpm check passed on ae05e1052 in 42 s`**:
    - `17/17` repo checks (`3.6 s`)
    - `@arcward/web`: `lint` (`969` files), `typecheck`, `build`, `test:node` **`270/270` files / `1,536/1,536` tests**
    - `@arcward/web:test:browser` (`37.3 s`, uncached): `chromium-isolated` **`96/96` files / `255/255` tests** (including `hud-layering.browser.test.ts` `8/8` in `238 ms` and `hud-layering-wave2.browser.test.ts` `4/4` in `66 ms`), `vitest.copy.config.ts` **`22/23` files / `72/74` tests** (existing `skeleton-shared.browser.test.ts` skip).
  - Unrelated finding logged for follow-up: `apps/web/src/flags/instant-class-switch.browser.test.ts:156` uses `vi.waitFor` without an explicit `timeout` (default `1,000 ms`) across a cold lazy `import('../instant-class-switch/swap.ts')`, whereas line `290` in test 2 uses `{ timeout: 10_000, interval: 5 }`; under concurrent heavy GPU load it timed out once in `vitest.copy.config.ts` and passed cleanly on the subsequent run (`3.8 s`).
