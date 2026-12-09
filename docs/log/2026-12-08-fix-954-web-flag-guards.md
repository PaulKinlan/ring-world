# 2026-12-08: Guard `shader-debug`, `crash-replay`, and `ui-adaptive-scrim` flags (#954)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `#954` (`bug`, `found`, `size-S`)
- **Branch:** `antigravity/fix-954-web-flag-guards`

## What changed

1. **`apps/web/src/keyboard-guards.ts`**:
   - Shared lightweight `isEditableKeyTarget()` and `hasOpenModalDialog()` guards safe across both DOM and Node tests.
2. **`apps/web/src/integration/shader-debug-overlay.ts`**:
   - Reordered `onKeyDown` so `e.defaultPrevented`, `hasOpenModalDialog()`, and `isEditableKeyTarget(e.target)` run before `Escape && probing`, allowing `1`–`4`/`P` from `<input type="range">` (`splitInput`) while never hijacking `Escape` behind open `<dialog open>` modals.
   - Clamped `splitInput` values via `clamp01` (safe against non-finite input) and guarded `formatProbeReadout` against non-finite `normX`, `normY`, `worldPos`, and `normal`.
3. **`apps/web/src/flags/ui-adaptive-scrim.ts`**:
   - Subscribed `app.onRingChange` (cleaned up on stop) so in-place ring class switches reset stale `repairedMask` and refresh `--aw-bg-alpha` immediately.
4. **`apps/web/src/flags/crash-replay.ts`**:
   - Guarded `Shift+Alt+R` with `ke.defaultPrevented`, `ke.repeat`, `hasOpenModalDialog()`, and `isEditableKeyTarget(ke.target)`.

## Verification (in progress)

- Adding unit and Vitest browser tests; running `biome`, `typecheck`, `vitest`, and `tools/check`.
