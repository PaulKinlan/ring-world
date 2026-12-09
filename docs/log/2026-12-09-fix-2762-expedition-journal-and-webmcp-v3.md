# 2026-12-09 — Fix #2762 (`expedition-journal` guards/forced-colors + `webmcp` v3 routing/telemetry)

- **Agent / Model:** Antigravity (`player-controller`, model `auto`)
- **Branch:** `antigravity/fix-2762-expedition-journal-and-webmcp-v3` (`Closes #2762`)
- **Owned files:**
  - `apps/web/src/expedition-journal/model.ts`
  - `apps/web/src/expedition-journal/boot.ts`
  - `apps/web/src/expedition-journal/expedition-journal.test.ts`
  - `apps/web/src/expedition-journal/expedition-journal.browser.test.ts`
  - `apps/web/src/webmcp/tools.ts`
  - `apps/web/src/webmcp/route-planner.ts`
  - `apps/web/src/webmcp/telemetry.ts`
  - `apps/web/src/webmcp/webmcp.test.ts`
  - `docs/log/2026-12-09-fix-2762-expedition-journal-and-webmcp-v3.md`
  (`0` edits to `apps/web/src/keyboard-guards.ts`, `packages/core`, lockfile, or workflows.)

## What changed

### 1. `apps/web/src/expedition-journal/` (`#2713` follow-up)
- Wired shared `shouldHandlePanelEscape`, `isCleanViewActive`, `isEditableKeyTarget`, and `hasOpenModalDialog` from `../keyboard-guards.ts` into both `model.ts` (`shouldIgnoreExpeditionJournalHotkey`) and `boot.ts` (`onKeyDown` via `createDialogEscapeGuardDoc` so the journal's own `<dialog open>` does not block itself while still yielding to higher `<dialog open>`, visible `[aria-modal="true"]:not([hidden])`, IME `isComposing`/`keyCode === 229`, repeat, modifiers, editable targets, and Clean View).
- Added native `<dialog>` `'close'` event sync (`onNativeClose`) to keep `open`, `aria-expanded`, focus restoration, and `EXPEDITION_JOURNAL_EVENT` synchronized when the dialog closes natively.
- Added `focusTriggerIfVisible` Clean-View / hidden-trigger focus guard so closing the journal while Clean View (`html.aw-clean` / `.aw-ui.aw-clean`) or hidden host is active never focuses a hidden trigger button.
- Added `@media (forced-colors: active)` CSS rules using only system colors (`Canvas`, `CanvasText`, `ButtonFace`, `ButtonText`, `Highlight`, `HighlightText`, zero hex/rgba inside the block) and exported `EXPEDITION_JOURNAL_CSS`.
- Fixed WCAG 2.2 blue luminance weight (`0.722 -> 0.0722`) in `expedition-journal.browser.test.ts`.
- Added unit regression tests covering forced-colors CSS, native `<dialog>` close sync, Clean-View focus guard, and shared Escape guards.

### 2. `apps/web/src/webmcp/` (`#2715` follow-up)
- `tools.ts`: fixed `arcward_plan_route` `{ targetS, targetU }` to construct the target via `fromAbsS(targetS, synced.spec.circumferenceM, targetU, origin.h)` instead of `{ ts0: origin.ts0, s: targetS, ... }`, eliminating the `+origin.ts0 * 64 m` coordinate shift on normalized live `RingPos` outside tile `0`.
- `route-planner.ts`: updated `snapOffWindowStrip` to clamp `avoidWindowStrips: true` ground detours onto `origin`'s land strip rather than jumping across a space window onto the far land strip; flagged `crossesWindowStrip = true` (`recommendedMode = 'fly'`) whenever origin lies on a window strip or any consecutive segment transitions across distinct Option B strips.
- `telemetry.ts`: added `cylinder=island-three` (for `bands === 1`) / `cylinder=island-three-banded` (for `bands >= 2`) to `launchUrl` whenever `ends === 'caps'` so Option A previews no longer fall back to `rama`; guarded `pos.ts0` with `Number.isFinite` and bounded weather telemetry string lengths.
- `webmcp.test.ts`: added regression tests for normalized `origin.ts0 === 46`, past-midpoint Option B `avoidWindowStrips: true` clamping on Strip 0, cross-strip `recommendedMode === 'fly'`, window-strip origin, and Option A `cylinder=island-three` `launchUrl`.

## Verification

- `pnpm exec biome check apps/web/src/expedition-journal/ apps/web/src/webmcp/` — PASS (13 files, 0 issues)
- `pnpm --filter @arcward/web exec tsc --noEmit` — PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/expedition-journal/ src/webmcp/` — PASS (2/2 files, 9/9 tests)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/expedition-journal/expedition-journal.browser.test.ts src/webmcp/webmcp.browser.test.ts` — PASS (2/2 files, 2/2 tests)
- `node tools/check/src/cli.ts` — PASS (all repo checks)
- `pnpm --filter @arcward/web run build` — PASS (built in 1.04s)
