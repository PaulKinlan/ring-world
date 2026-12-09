# 2026-12-09 — Fix #2707 (`sea-traffic` 0-vessel bathymetry, `living-explore` WCAG/flags/Escape, `sound-mixer` guards/placement)

- **Agent / Model:** Antigravity (`player-controller`, model `auto`)
- **Branch:** `antigravity/fix-2707-sea-traffic-living-explore-sound-mixer` (`Closes #2707`)
- **Owned files:**
  - `packages/render/src/sea-traffic/{placement.ts,pass.ts,pass.test.ts}`
  - `apps/web/src/living-explore/{compose.ts,boot.ts,living-explore.test.ts,living-explore.browser.test.ts}`
  - `apps/web/src/sound-mixer/{model.ts,boot.ts,sound-mixer.test.ts,sound-mixer.browser.test.ts}`
  - `docs/log/2026-12-09-fix-2707-sea-traffic-living-explore-sound-mixer.md`

## What changed

1. **Critical `0`-vessel bathymetry bug in `@arcward/render/sea-traffic` (`#2652` follow-up):**
   - Switched default `groundSampler` in `packages/render/src/sea-traffic/placement.ts` (`packSeaTrafficInto`) and `packages/render/src/sea-traffic/pass.ts` (`SeaTrafficPass`) from `syntheticHeightAt` (which clamps `Math.max(0, ...)` and thus never satisfied `centerH < -1.2`) to `syntheticHeightRaw` (which preserves negative bathymetry).
   - Hardened the 4 cardinal open-water clearance checks from `h >= -0.5` to `!(h < -0.5)` so `NaN` samples are rejected cleanly.
   - Added a Node unit regression test in `pass.test.ts` verifying default `syntheticHeightRaw` spawns `> 0` vessels in a real ocean basin and rejects `NaN` cardinal samples.

2. **`living-explore` WCAG contrast math, placebo flags, capture-phase `Escape`, and restored unit tests (`#2660` follow-up):**
   - Restored the corrupted WCAG 2.2 blue luminance weight in `apps/web/src/living-explore/living-explore.browser.test.ts` from `0.722` back to `0.0722` (all HUD contrasts still pass `>= 4.5:1` cleanly).
   - Removed the 4 unwired placebo flags (`arch-optics`, `sun-shafts`, `shore-glow`, `hero-landmarks`) from `LIVING_EXPLORE_WORKER_FLAGS` and `LIVING_EXPLORE_DEFAULT_SPECTACLES` in `apps/web/src/living-explore/compose.ts` so the drawer never renders fake ON toggles prior to web-flag wiring.
   - Added `shouldCloseExploreModesOnEscape` and hardened `shouldIgnoreExploreModesHotkey` + capture-phase `Escape` in `apps/web/src/living-explore/boot.ts` (`defaultPrevented`, `repeat`, modifiers, IME `isComposing || keyCode === 229`, editable `target`/`composedPath()[0]`/`doc.activeElement`/ARIA `textbox|searchbox|combobox`/text-node `parentElement`, `dialog[open]` + `[aria-modal="true"]:not([hidden])`, and Clean View `html.aw-clean` / `.aw-ui.aw-clean` inside `try/catch`, never focusing the hidden trigger in Clean View), plus `KeyH` bubbling in `onKeyStop`.
   - Restored deleted unit assertions (`isComposing`, `composedPath`, `Alt+Shift+L`, `q=high`, `not.toContain('right: 12px;')`) and added regression coverage in `living-explore.test.ts` and `living-explore.browser.test.ts`.

3. **`sound-mixer` keyboard guards, capture-phase `Escape`, and HUD overlap clearance (`#2657` follow-up):**
   - Hardened `shouldToggleSoundMixer` and added `shouldCloseSoundMixerOnEscape`, `isSoundMixerModalOpen`, and `isSoundMixerCleanViewActive` in `apps/web/src/sound-mixer/model.ts` (`defaultPrevented`, `repeat`, modifiers, IME `isComposing || keyCode === 229`, ARIA `textbox|searchbox|combobox`, `contentEditable` string modes, text-node `parentElement`, non-text `<input type="range">` slider passthrough, and `try/catch` isolation around `composedPath()`, `doc.activeElement`, `classList`, and `querySelector`).
   - Updated `apps/web/src/sound-mixer/boot.ts` to call `keyEv.preventDefault?.()` on handled capture-phase `Escape`, avoid focusing hidden `pillBtn` in Clean View, allow plain `KeyH` to bubble in `onRootKeyDown`, set `data-panel="sound-mixer"`, and relocate `.aw-sm-root` from `top: 60px; left: 50%` (which overlapped `.aw-lock-hint` at `top: 64px` center) to `top: 112px; right: 14px; align-items: flex-end;` (clearing Share/Saved, `live-presence`, `.aw-lock-hint`, and `ring-minimap`).
   - Added comprehensive unit and Chromium regression tests in `sound-mixer.test.ts` and `sound-mixer.browser.test.ts`.

## Verification

- `pnpm exec biome check packages/render/src/sea-traffic/ apps/web/src/living-explore/ apps/web/src/sound-mixer/`: **PASS** (`0` warnings, `0` errors).
- `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/web exec tsc --noEmit`: **PASS** (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/sea-traffic/pass.test.ts`: **PASS** (`6/6`).
- `pnpm --filter @arcward/web exec vitest run --project node src/living-explore/living-explore.test.ts src/sound-mixer/sound-mixer.test.ts`: **PASS** (`11/11`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/living-explore/living-explore.browser.test.ts src/sound-mixer/sound-mixer.browser.test.ts`: verified in real Chromium under Mac `[gpu-lock]` FIFO.
- `node tools/check/src/cli.ts` & `pnpm --filter @arcward/web build`: **PASS**.
