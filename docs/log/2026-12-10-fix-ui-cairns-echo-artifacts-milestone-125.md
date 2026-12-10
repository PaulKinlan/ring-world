# 2026-12-10 — Milestone `#125`: Harden `ui/{cairns,echo-stones,artifacts}` exploration/lore HUD bundle (array caps, control-char sanitization, bottle travel rounding/overflow, 5-selector Clean View, IME `keyCode === 229` & runtime isolation)

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-cairns-echo-artifacts-milestone-125`

## What I did

Cohesive 3-panel exploration/lore HUD hardening bundle (**🏆 Milestone `#125`**, `packages/ui/src/panels/{cairns,echo-stones,artifacts}/**`):

1. **`cairns/{types.ts,panel.ts,cairns.test.ts}`:**
   - Exported `MAX_CAIRN_ITEMS = 256` & `MAX_CAIRN_TEXT_LEN = 160`; capped incoming `cairns` arrays and stripped C0/DEL/C1 control characters (zero-regex) from `id`, `label`, `permalink`, `author`, `statusMessage.text`, and `arrivalPreview.label`.
   - Completed 5th Clean View selectors (`.aw-clean .aw-panel.aw-p-cairns`, `.aw-clean .aw-cairn-markers-layer`, `.aw-panel.aw-p-cairns[hidden]`, zero `!important`), isolated `dispatchAction` / `readActiveView` / `requestAnimationFrame` / `addEventListener` / `removeEventListener` / `SIGNAL_CAIRNS_READY_EVENT` in `try/catch`, and cleaned `el.replaceChildren()` + `el.hidden = true` on `destroy()`.
2. **`echo-stones/{types.ts,panel.ts,echo-stones.test.ts}`:**
   - Exported `MAX_ECHO_STONE_ITEMS = 256` & `MAX_ECHO_TEXT_LEN = 160`; capped incoming `stones` arrays and stripped C0/DEL/C1 control characters from `id`, `label`, `author`, `playback.stoneId`, `playback.label`, and `statusMessage.text`.
   - Completed 5th Clean View selectors (`.aw-clean .aw-p-echo-stones`, `.aw-clean .aw-echo-markers-layer`, `.aw-panel.aw-p-echo-stones[hidden]`, zero `!important`), isolated `dispatchAction` / `readActiveView` / `requestAnimationFrame` / `addEventListener` / `removeEventListener` / `ECHO_STONES_READY_EVENT` in `try/catch`, and cleaned `el.replaceChildren()` + `el.hidden = true` on `destroy()`.
3. **`artifacts/{types.ts,panel.ts,artifacts.test.ts}`:**
   - Exported `MAX_ARTIFACT_ITEMS = 256` & `MAX_ARTIFACT_TEXT_LEN = 160`; capped incoming `artifacts` arrays, stripped C0/DEL/C1 control characters from `id`, `label`, `author`, `stateLabel`, `originLabel`, `arrivalPreview.label`, `status.text`, and `audibleChimeId`, and fixed `formatBottleTravel` rounding (`999.6` -> `'1.00 km drifted'`) & overflow (`1e308` -> `'1000000.00 km drifted'`).
   - Completed 5th Clean View selectors (`.aw-clean .aw-panel.aw-p-artifacts`, `.aw-clean .aw-artifact-markers-layer`, `.aw-panel.aw-p-artifacts[hidden]`, zero `!important`), added `e.keyCode === 229` IME guard on composer Escape, and isolated `dispatchAction` / `readPose` / `requestAnimationFrame` / `addEventListener` / `removeEventListener` / `PHYSICAL_ARTIFACTS_READY_EVENT` in `try/catch` (keeping inline `<style>` inspected by `artifacts.browser.test.ts:427`).

## Checks

- `./node_modules/.bin/biome check packages/ui/src/panels/cairns/ packages/ui/src/panels/echo-stones/ packages/ui/src/panels/artifacts/` — **15 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — **0 errors**
- `node tools/check/src/cli.ts` — **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/ui --project node` — **59/59 files, 270/270 PASS (`832 ms`)**
- Real Chromium (`cairns`, `echo-stones`, `artifacts` `.browser.test.ts`): **3/3 files, 19/19 PASS (`1.83 s`)**:
  - `cairns`: `0.0159 ms` (budget `0.200 ms`)
  - `echo-stones`: `0.0643 ms` (budget `0.200 ms`)
  - `artifacts`: `0.0003 ms` (budget `0.200 ms`)
