# 2026-12-09 — Soaring HUD Yield (`Refs #3050`) & World Lab / Sound Mixer Forced-Colors + Clean View Guards (`Closes #3075`)

- **Agent:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Branch:** `antigravity/fix-3050-and-3075-ringworld-flight-world-lab-sound-mixer`

## Scope & Overlap Coordination
- Skipped `#3053` (`packages/ui/src/style.ts` — covered by `#3076`) and `#3055` (`apps/web/src/flight-trials/*` — covered by `#3078`) per coordinator course-correction `#8431`.
- Kept `apps/web/src/ringworld-flight/*` untouched so this branch has zero overlap with pushed `origin/antigravity/fix-3050-ringworld-flight-hud` (`85ae384e`), while retaining the standalone `soaring-hud` bottom-yield fix (`Refs #3050`).
- Preserved `#2791` / `#2950` `bottom: 14px; right: 372px` docking on `origin/main` for `sound-mixer` (avoiding the stale `top: 112px` dock from `fix-2902` which pre-dated `#2791`/`#2950`).

## What Changed

1. **`apps/web/src/soaring-hud/{boot.ts,soaring-hud.browser.test.ts}` (`Refs #3050`)**
   - Added `#5106`-clean `:has(...)` yield rules for `.aw-sh-root` above `.aw-p-audio-captions:not([hidden]):not(:empty)` (`bottom: 72px` or `132px` when multi-pill captions `.aw-cap-pill:not([hidden])` are active), `.aw-toast.aw-show` (`bottom: 112px`), and stacked toast + active captions (`bottom: 176px`).
   - Added a Chromium browser test verifying non-empty `.aw-p-audio-captions` and `.aw-toast.aw-show` bottom yield transitions and hidden-caption fallback.

2. **`packages/ui/src/panels/world-lab/{panel.ts,panel.test.ts,panel.browser.test.ts}` (`Closes #3075`, `#3033`)**
   - Matched full `(0,2,1)` / `(0,3,1)` selector specificities inside `@media (forced-colors: active)` across all buttons and `:hover` / `:hover:not(:disabled)` states (`.aw-ui button.aw-worldlab-open`, `search-clear`, `cat-filter`, `showcase-copy`, `showcase`, `card`, `band`, `seed-roll`, `switch`, `secondary`, `primary`) plus `button.aw-worldlab-*` fallbacks, using `ButtonFace` / `ButtonText`, `Highlight` / `HighlightText` (`[aria-pressed="true"]`, `[aria-checked="true"]`, `.aw-worldlab-primary`, `.aw-worldlab-switch-badge`), `GrayText` (`.aw-worldlab-band:disabled`, `.aw-worldlab-search::placeholder`, `.aw-worldlab-seed-input::placeholder`), `Field` / `FieldText`, `Canvas` / `CanvasText`, `forced-color-adjust: auto`, and explicit `Highlight` `:focus-visible` outlines.
   - Guarded `syncClosedState()` with `!isClean()` so closing the dialog during Clean View does not focus the hidden trigger button.
   - Added Node and Chromium `CSSMediaRule` assertions covering forced-colors selectors, system color tokens, and Clean View focus restoration.

3. **`apps/web/src/sound-mixer/{boot.ts,sound-mixer.test.ts,sound-mixer.browser.test.ts}` (`Closes #3075`, `#3034`)**
   - Updated `@media (forced-colors: active)` to style interactive buttons (`.aw-sm-pill`, `.aw-sm-btn`, `.aw-sm-preset-btn` + `:hover` + `:focus-visible`) with `ButtonFace` / `ButtonText`, pressed/checked states and active telemetry chips (`[data-active="true"]`, `[data-chip="mute"][data-active="true"]`) with `Highlight` / `HighlightText`, static badges/strips (`[data-kind]`, `[data-atmosphere="vacuum"]`, `[data-strip]`) with `Canvas` / `CanvasText`, explicit `Highlight` `:focus-visible` outlines, `accent-color: Highlight` on `.aw-sm-range`, and `forced-color-adjust: auto`.
   - Called `keyEv.stopPropagation?.()` on capture-phase `Escape`, guarded `pillBtn?.focus?.()` with `!isSoundMixerCleanViewActive(doc)` in both `Escape` and `Close` click handlers, and cleared `muteBtn` / `monoBtn` refs inside `stop()`.
   - Updated unit and Chromium `CSSMediaRule` tests for forced-colors overrides, `stopPropagation()`, and Clean View `Close` click focus guard.

## Verification
- `pnpm exec biome check`: PASS (8 modified TS files, 0 issues)
- `pnpm --filter @arcward/ui exec tsc --noEmit` & `pnpm --filter @arcward/web exec tsc --noEmit`: PASS (0 errors)
- `pnpm --filter @arcward/ui exec vitest run --project node`: PASS (53/53 files, 214/214 tests)
- `pnpm --filter @arcward/web exec vitest run --project node src/soaring-hud/ src/sound-mixer/`: PASS (2/2 files, 12/12 tests)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated --no-file-parallelism src/panels/world-lab/panel.browser.test.ts`: PASS (1/1 file, 1/1 test in 3.62s)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated --no-file-parallelism src/soaring-hud/soaring-hud.browser.test.ts src/sound-mixer/sound-mixer.browser.test.ts`: PASS (2/2 files, 3/3 tests in 1.20s)
- `node tools/check/src/cli.ts`: PASS (16/16 checks)
- `pnpm --filter @arcward/web build`: PASS
