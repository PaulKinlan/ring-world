# 2026-12-09 — Fix `chord-drive` `.aw-ui[hidden]` modal/hotkey guard (`Refs #1844`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/fix-chord-drive-hidden-a11y`
- **Scope (`2` code/test files + log):**
  - `apps/web/src/chord-drive/boot.ts`
  - `apps/web/src/chord-drive/chord-drive.test.ts`

## What Changed

- Replaced `.aw-ui[hidden]` in `shouldIgnoreChordHotkey()` (`apps/web/src/chord-drive/boot.ts`) with the `#5106`-compliant visible modal selector `[aria-modal="true"]:not([hidden])` alongside `.aw-ui.aw-clean`, `e.isComposing` IME guard, and Shadow DOM `e.composedPath()[0]` editable-target check.
- Updated `apps/web/src/chord-drive/chord-drive.test.ts` to verify `[aria-modal="true"]:not([hidden])`, `.aw-ui.aw-clean`, hidden-UI non-blocking, `isComposing`, and `composedPath()[0]` (`0` raw `performance.now()`).

## Verification

- `pnpm exec biome check apps/web/src/chord-drive/` — **PASS** (`2` files)
- `pnpm --filter @arcward/web exec tsc --noEmit` — **PASS**
- `pnpm --filter @arcward/web exec vitest run --project node` — **`128/128 (638/638)` PASS**
- `node tools/check/src/cli.ts` — **PASS**
- `pnpm --filter @arcward/web build` — **PASS (`641ms`)**
