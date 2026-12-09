# Fix #2575: Ring Atlas `dialog` `close` / `html.aw-clean` / `activeElement` & Models Test Software-GPU / Rule-9 Guard

- **Branch:** `antigravity/fix-2575-ring-atlas-and-models-test`
- **Issue:** `Closes #2575`
- **Tool / Model:** `worldgen-terrain` (`[antigravity hydrogen-l-tf-high]`)
- **Scope:** `apps/web/src/ring-atlas/{boot.ts,types.ts,ring-atlas.test.ts}`, `packages/render/src/models/pass.browser.test.ts`, `docs/log/2026-12-09-fix-2575-ring-atlas-and-models-test.md`

## Changes

1. **`apps/web/src/ring-atlas/boot.ts` & `types.ts` (from `#2526`):**
   - Attached `dialogEl.addEventListener('close', onDialogClose)` (removed cleanly in `stop()`) to sync `dialogOpen = false`, `aria-expanded="false"`, focus restoration on `triggerBtn`, and `emitStatus()` whenever `dialogEl.close()` is called directly or natively (idempotent with `setOpen(false)`).
   - Extended `shouldToggleRingAtlas` to check `doc.activeElement` via `isEditableNode` and `doc.documentElement?.classList?.contains?.('aw-clean')` inside `try/catch`, alongside `.aw-ui.aw-clean` and modal guards.
   - Added unit regression tests in `apps/web/src/ring-atlas/ring-atlas.test.ts` covering `html.aw-clean`, `doc.activeElement` editable controls, throwing DOM hooks, and native `dialog.close()` state/focus sync + listener cleanup.

2. **`packages/render/src/models/pass.browser.test.ts` (from `#2528`):**
   - Removed `isSoftwareWebGpuAdapter(adapter)` from the `t.skip()` guard in the 64-instance mixed PBR test (`#938`) so functional WebGPU rendering and error checking run on SwiftShader as well as real hardware, gating only `timestamp-query` timing metrics (`hardwareGpu && timesMs.length > 0`).
   - Added the explicit numeric Rule-9 real GPU budget comment (`// Real hardware GPU budget: 1.0 ms -> 10x Rule-9 CI guard = 10 ms.`) right above `expect(p50).toBeLessThan(10)`.

## Checks Run

- `pnpm --filter @arcward/web exec biome check src/ring-atlas/`
- `pnpm --filter @arcward/render exec biome check src/models/pass.browser.test.ts`
- `pnpm --filter @arcward/web exec tsc --noEmit`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/web exec vitest run --project node src/ring-atlas/`
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/models/pass.browser.test.ts`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
