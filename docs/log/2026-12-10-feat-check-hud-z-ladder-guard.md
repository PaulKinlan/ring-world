# 2026-12-10 — Permanent HUD `z-index` Stacking Ladder Static Guard (`Refs #4734`)

- **Tool / Model:** Antigravity (`auto` / `render-taa`)
- **Branch:** `antigravity/feat-check-hud-z-ladder-guard`
- **Issue:** `Refs #4734` (permanent static prevention guard following `#4742` Wave 1 and `#4744` Wave 2)

## What I Did

1. **Added `tools/check/src/hud-z-ladder.ts`** (`checkHudZLadder`, `checkHudZLadderInSource`, `isAllowedHudZNumber`, `isAllowedHudZValue`, `isSystemOverlayAllowed`):
   - Scans every non-test runtime `.ts` and `.css` module under `apps/web/src/**` (skipping `*.test.ts`, `*.browser.test.ts`, `*.d.ts`, `fixtures/`, `node_modules/`).
   - Enforces the canonical HUD stacking ladder established in `#4734` (`apps/web/src/hud/z-ladder.ts`):
     - `0..9` world / canvas overlays
     - `15` resting launcher pills (or `var(--aw-z-hud-pill)` / `var(--aw-z-hud-pill, 15)`)
     - `50` open non-modal drawers (or `var(--aw-z-hud-popover)` / `var(--aw-z-hud-popover, 50)`)
     - CSS reset keywords (`auto`, `inherit`, `initial`, `unset`, `revert`, `revert-layer`, `''`)
   - Rejects raw off-ladder integers (`-1`, `10..14`, `16..49`, `51+`), reserved `#arcward-ui` rungs (`30`, `60`, and interpolated `HUD_Z_UI_ROOT` / `HUD_Z_UI_ROOT_OPEN`) outside `apps/web/src/hud/z-ladder.ts`, bad `var(...)` fallbacks (e.g. `var(--aw-z-hud-pill, 26)` or `var(--aw-z-hud-popover, 39)`), non-canonical custom properties, CSS `z-index:` inside TS strings/templates (including interpolated numeric/const/ternary literals), `.css` files, and DOM inline writes (`el.style.zIndex = ...`, `el.style.setProperty('z-index', ...)`).
   - Strips JS comments, regex literals, and CSS `/* ... */` block comments inside TS CSS strings so comments and non-style `{ zIndex }` fields produce zero false positives.
   - Maintains the explicit small 7-entry `HUD_Z_SYSTEM_ALLOWLIST`:
     - `apps/web/src/bench/phone/`
     - `apps/web/src/mobile/quality/unsupported.ts`
     - `apps/web/src/perf-offer/`
     - `apps/web/src/mobile/shell.ts`
     - `apps/web/src/fallback/`
     - `apps/web/src/integration/shader-debug-overlay.ts`
     - `apps/web/src/hud/z-ladder.ts`
   - Strictly caps the 11 pre-#4734 legacy files (12 occurrences) remaining on `origin/main` after `#4742` + `#4744` in `LEGACY_HUD_Z_ALLOWLIST` (zero allowed anywhere else; removing legacy entries passes automatically so follow-up cleanups can shrink it to `{}`):
     - 8 legacy low-tier (`10..14`, below `#arcward-ui` `30`) HUD pills: `digging/boot.ts` (2: `12`, `11`), `habitat-telemetry/boot.ts` (`14`), `perf-profiler/boot.ts` (`12`), `photo-mode/ui.ts` (`12`), `scale-guide/overlay.ts` (`11`), `sky-patrol/overlay.ts` (`10`), `starwell-beams/boot.ts` (`12`), `survival/field-hud.ts` (`14`).
     - 3 secondary `pointer-events: none` full-screen effect overlays: `photo-studio/boot.ts:60` (`.aw-ps-stage` `38`, hidden at rest), `quick-jump/boot.ts:130` (`.aw-qj-veil` `16`), `weather/profiles.ts:361` (`.aw-weather-flash` `18`).
2. **Wired `checkHudZLadder(root)` into `tools/check/src/cli.ts`** as the 18th repository check (`hud-z-ladder`).
3. **Added `tools/check/src/hud-z-ladder.test.ts`** (9 tests covering canonical integers `0..9`/`15`/`50`, keywords, `var(--aw-z-hud-*)`, bad fallbacks, off-ladder `26`/`39`/`30`/`60`/`HUD_Z_UI_ROOT*`, interpolations, inline `style.zIndex` / `setProperty`, comments, regexes, non-style `zIndex` fields, all 7 system-overlay allowlist entries vs lookalikes, legacy count capping, and the live `apps/web/src` repository check).

## What I Learned

- Dry-running `checkHudZLadder` against pre-`#4742`/`#4744` `origin/main` (`cf6b7431f`) caught all **53** `#4734` off-ladder occurrences (`flight-autopilot` `26`, `agent-explorer` `24`, `audio-compass` `26`, `craft-boost-gates` `40`, etc.), and immediately dropped to **0 errors** on post-`#4742`/`#4744` `origin/main` (`f3149dcf0`).
- Verified forward compatibility with in-flight `PR #4751` (`apps/web/src/hud/launcher-dock.ts` using `HUD_Z_LAUNCHER` / `HUD_Z_DRAWER_OPEN` / `auto`).
- Separating `HUD_Z_SYSTEM_ALLOWLIST` (permanent system-level full-screen overlays + `hud/z-ladder.ts`) from `LEGACY_HUD_Z_ALLOWLIST` (strict count cap on 11 pre-existing files) blocks 100% of new regressions immediately while allowing follow-up cleanups to burn the legacy table down to empty.

## Verification

- `pnpm --filter @arcward/tool-check run lint`: PASS (`biome check .`, 49 files, 0 errors, 0 warnings)
- `pnpm --filter @arcward/tool-check run typecheck`: PASS (`tsc --noEmit`)
- `node --experimental-strip-types tools/check/src/cli.ts`: PASS (`18/18` repo checks including `hud-z-ladder`)
- `pnpm --filter @arcward/tool-check exec vitest run src/hud-z-ladder.test.ts --repeats 10`: PASS (`1/1` file, `9/9` tests × 10 repeats in `6.80 s`; single run `249 ms`)
- `pnpm --filter @arcward/tool-check run test`: PASS (`12/12` files, `94/94` tests)
- Uncached full `pnpm check` (`0 cached, 3 total`, zero browser/GPU packages affected — 0 Chromium/GPU processes spawned): PASS on `1fb5ef3a9` in `13 s` (`repo checks` `18/18` in `3.9 s`; `@arcward/tool-check` `lint` + `typecheck` + `test:node` `12/12` / `94/94` in `7.2 s`), re-verified after rebasing onto `origin/main` (`e437f7bb4`).
