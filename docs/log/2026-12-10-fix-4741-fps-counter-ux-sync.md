# 2026-12-10: fix-4741 FPS counter discoverability and toggle sync

Tool: Antigravity (`ui-craft`, previous model). Closes #4741.

## What changed

Paul asked "is there any fps counter to enable?". There is one, but it was hard to find and its
three controls disagreed with each other.

- **⚙ Options panel (`packages/ui/src/panels/options/panel.ts`)**: the chip is now the first row
  of Graphics & Display, labelled **FPS counter (Alt+Shift+O)**. It has `aria-keyshortcuts`, a
  title, and an `aria-describedby` hint: "Shows live FPS in the corner; click it for frame times.
  Press ` (backquote) for the detailed Performance panel." The old "Show FPS / Perf HUD" row is
  gone. Toasts read "FPS counter on/off".
- **Toggle semantics (`apps/web/src/perf-profiler/toggle.ts`)**:
  - Turning off an active persistent source (`option` = chip, `flag` = Options Drawer or
    `?flags=perf-profiler`) clears every source and unmounts. Before, chip Off left a
    Drawer-enabled pill on screen.
  - Turning off a source that is not active is a no-op. Before, every unrelated Options commit
    re-applied `showPerfHud: false` and killed an `Alt+Shift+O` session.
  - `hotkey` Off drops only the session.
  - Every inactive↔active transition dispatches `arcward:perf-hud-change` on `document` with
    detail `{active, source, flag}`.
  - New `isPerfProfilerActive(app)`, plus `disposePerfProfiler(app)` for silent app teardown, so
    shutdown never rewrites the saved choice.
- **Sync**:
  - The Options panel listens for that event (`OPTIONS_PERF_HUD_EVENT`, same string). Off from
    any control turns the chip Off and saves it. A Drawer or flag On is adopted as an `option`
    source, so a later chip Off clears it. Hotkey sessions are not persisted.
  - The Options Drawer (`options-drawer/boot.ts`) listens too. A non-flag Off clears its saved
    `perf-profiler` override with `toggleOption('perf-profiler', false)`, so the counter does
    not return on the next boot.
- **Shared storage clobber (real data-loss bug found on the way)**: the ⚙ Options panel
  (`saveOptionsSettings`) and the Options Drawer (`saveOptionsPreferences`) both write
  `localStorage['arcward.options.v1']`, with different shapes. Each save erased the other's keys,
  so changing UI scale wiped all of the player's Drawer toggles. Both writers now read the
  existing object, drop only their own keys (and `__proto__`/`constructor`/`prototype`), merge,
  and write. Blobs over 16 KiB or corrupt ones are dropped rather than blocking the write.
- **One-time migration**: when `showPerfHud` is unset, `flagOverrides['perf-profiler'] === true`
  shows the chip On.

The event name is duplicated as a literal in `toggle.ts`, because that eager module must not
import `@arcward/ui` at runtime. A node test asserts that the two strings are equal.

## Tests

- `apps/web/src/perf-profiler/perf-profiler.test.ts`:
  - Updated the #4604 lifecycle test for the new Off semantics.
  - New: the transition-event matrix (chip, hotkey and flag), Drawer Off hiding a hotkey session,
    hotkey Off keeping the chip, silent dispose, and `PERF_HUD_CHANGE_EVENT ===
    OPTIONS_PERF_HUD_EVENT`.
- `packages/ui/src/panels/options/panel.test.ts`: Drawer keys survive a panel save, a stale
  `qualityPreset` is dropped, the migration and explicit-wins cases, corrupt or oversized foreign
  data, and `setItem`-only storage.
- `apps/web/src/options-drawer/options-drawer.test.ts`: panel keys survive a Drawer save, the
  event listener clears the override and stops the live flag, its own flag/On events are ignored
  (no loop), and the listener is removed on `stop()`.
- `packages/ui/src/panels/options/panel.browser.test.ts`: the FPS row comes first, plus the
  label, `aria-keyshortcuts`, the backquote hint, hotkey On ignored, flag On adopted and saved
  with the Drawer keys intact, flag Off mirrored, and the listener removed on destroy.
- `apps/web/src/perf-profiler/perf-profiler.browser.test.ts` (release build, `dev: false`): with
  the real Options panel and real `attachPerfProfiler`:
  - chip On renders `NN fps · ` from requestAnimationFrame;
  - Drawer flag plus chip Off unmounts;
  - Drawer cold On is mirrored by the chip;
  - Drawer Off unmounts and saves `showPerfHud: false`.

## Checks

- `@arcward/ui` and `@arcward/web` typecheck and Biome lint pass; `tools/check` passes 18/18
  (including `hud-z-ladder`).
- Node tests (web perf-profiler, options-drawer and flags; ui options) pass, and `--repeats 10`
  is green.
- Full `pnpm check passed on 5e0165286 in 60 s` (uncached after `origin/main` merge):
  - `18/18` repo checks (3.1 s)
  - `@arcward/ui:test:node`: 65/65 files, 322/322 tests
  - `@arcward/web:test:node`: 270/270 files, 1538/1538 tests
  - `@arcward/ui:test:browser` (`chromium-isolated`): 53/53 files, 287/287 tests
  - `@arcward/web:test:browser`: `chromium-isolated` 96/96 files, 256/256 tests (`perf-profiler.browser.test.ts` release-mode `dev: false` 2/2); `vitest.copy` 22/23 files (1 pre-existing skip in `skeleton-shared.browser.test.ts`), 72/74 tests (2 pre-existing skips).

## Left for later

- On a full app teardown, the Drawer's `stop()` stops the live `perf-profiler` flag. If the
  Options panel is still mounted, it would mirror that as an Off. In practice the UI is destroyed
  in the same teardown, so this is not fixed here.
