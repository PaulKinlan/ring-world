# 2026-12-08: Guard `mountUi` hotkeys and `survey-readout` focus/teardown (#927)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `#927` (`bug`, `found`, `size-S`)
- **Branch:** `antigravity/fix-927-mount-survey-guards`

## What changed

1. **`packages/ui/src/mount.ts`** (`onKey` global hotkey handler):
   - Ignored already-handled key events (`if (e.defaultPrevented) return;`).
   - Guarded `Backquote` with `!e.shiftKey && !doc.querySelector('dialog[open]')` so modal `<dialog open>` overlays and shifted `~` chords do not toggle the Perf HUD.
   - Guarded `KeyH` with `!e.shiftKey` consistently with unmodified UI toggles.
2. **`packages/ui/src/panels/survey-readout/panel.ts`**:
   - Removed `markBtn.blur()` in the click handler so keyboard activation retains focus on the `Mark spot` button.
   - Guarded `render()` with `if (destroyed) return;` so teardown safely short-circuits any late render path.
   - Guarded `pins[0]` with `else if (pins[0])` before assigning `label`.
3. **Regression tests**:
   - `packages/ui/src/mount-lifecycle.browser.test.ts`: verifies `Shift+Backquote`, `Shift+KeyH`, `defaultPrevented`, and `dialog[open]` ignore toggles while plain `Backquote` toggles `[data-panel="perf-hud"]` hidden state cleanly.
   - `packages/ui/src/panels/survey-readout/panel.browser.test.ts`: verifies `Mark spot` keeps focus after click and `ui.update`/`ui.flush` remain safe after `destroy()`.

## Verification

- `pnpm exec biome check --write packages/ui/`: checked `86` files, `0` issues.
- `pnpm --filter @arcward/ui typecheck`: passed (`tsc --noEmit -p tsconfig.json`).
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/ui test` (`node` + `chromium-isolated`): **`37/37` test files, `218/218` tests passed in `4.33 s`**.
  - `mount.browser.test.ts`: `ui: 0.104 ms per update pass, 0.0069 ms per frame`; `ui cold mount (dev:true): 1.005 ms`; `ui panel survey-readout: 0.0001 ms per frame`; `ui panel perf-hud: 0.0007 ms per frame`.
  - `mobile-layout.browser.test.ts`: `ui.update + flush in the phone layout: 0.010 ms`.
  - `atlas/panel.browser.test.ts`: `10,000 entries + 16 waypoints flush median 0.120 ms (max 0.130 ms)`.
