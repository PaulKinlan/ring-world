# 2026-12-08: Guard `shader-debug`, `crash-replay`, and `ui-adaptive-scrim` flags (#954)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `#954` (`bug`, `found`, `size-S`)
- **Branch:** `antigravity/fix-954-web-flag-guards`

## What changed

1. **`apps/web/src/keyboard-guards.ts`**:
   - Added shared `isEditableKeyTarget()` and `hasOpenModalDialog()` guards safe across both browser DOM and Node environments.
2. **`apps/web/src/integration/shader-debug-overlay.ts`**:
   - Reordered `onKeyDown` so `e.defaultPrevented`, `hasOpenModalDialog()`, and `isEditableKeyTarget(e.target)` run before `Escape && probing`, preserving `1`–`4`/`P` shortcuts on `<input type="range">` (`splitInput`) while never capturing `Escape` behind open `<dialog open>` modals.
   - Clamped `splitInput` values via `clamp01` and guarded `formatProbeReadout` against non-finite `normX`, `normY`, `worldPos`, and `normal`.
3. **`apps/web/src/flags/ui-adaptive-scrim.ts`**:
   - Subscribed `app.onRingChange` (cleaned up on stop) so in-place ring class switches reset stale `repairedMask` and recompute `--aw-bg-alpha` immediately.
4. **`apps/web/src/flags/crash-replay.ts`**:
   - Guarded `Shift+Alt+R` with `ke.defaultPrevented`, `ke.repeat`, `hasOpenModalDialog()`, and `isEditableKeyTarget(ke.target)`.
5. **Regression tests**:
   - `apps/web/src/flags/shader-debug.test.ts` (Node)
   - `apps/web/src/flags/crash-replay.test.ts` (Node)
   - `apps/web/src/flags/shader-debug.browser.test.ts` (Chromium)
   - `apps/web/src/flags/ui-adaptive-scrim.browser.test.ts` (Chromium)

## Verification

- `pnpm exec biome check --write apps/web/`: checked `167` files, `0` issues.
- `pnpm --filter @arcward/web typecheck`: passed (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`).
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/web exec vitest run --project node`: **`38/38` test files, `230/230` tests passed in `5.73 s`**.
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/shader-debug.browser.test.ts src/flags/ui-adaptive-scrim.browser.test.ts`: **`2/2` test files, `5/5` tests passed in `2.54 s`**.
- `pnpm --filter @arcward/web build`: `402 modules transformed`, build passed.
