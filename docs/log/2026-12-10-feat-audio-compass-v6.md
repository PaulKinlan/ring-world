# 2026-12-10 — Audio Compass v6: Bare-`/` Wide-Share Clearance, Mobile 390×844 Fix, Defaulted Option B 3L+3W & 4-Selector Clean View

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-audio-compass-v6`
**Owned files:** `apps/web/src/audio-compass/{radar.ts,boot.ts,audio-compass.test.ts,audio-compass.browser.test.ts}`, `docs/log/2026-12-10-feat-audio-compass-v6.md`

## What changed

1. **Fixed Desktop Wide-Share (`#3725`/`#5522`) & Mobile `390×844` Off-Screen Drawer Collisions (`boot.ts`):**
   - Previously `.aw-ac-host` stayed pinned at `top: 12px; right: 184px;` at all widths, which collided with the wider `#3725` `.aw-p-share` bar (`Share | Photo | Live | Saved | ? | ⚙`) on desktop and pushed the `276px`-wide `.aw-ac-drawer` `-70 px` off the left edge on a `390px` phone screen.
   - Exported `AUDIO_COMPASS_HUD_CSS`, anchored `.aw-ac-host` at `top: 104px; right: 12px;` (strictly below both `.aw-p-share` and `.aw-p-tools` with `0 px` overlap against wide `340px` `Share`, `Tools`, `Compass`, `O'Neill pill`, `First Light`, `Captions`, and `Toast`), and placed `@media (max-width: 600px)` after `.aw-ac-drawer` (before `:has(...)` max-height yields and `@media (max-width: 980px)` pill yields) so `.aw-ac-drawer` cleanly expands to `width: 100%` (`366px`, strictly inside `12..378px`) on `390×844` mobile.
2. **Defaulted O'Neill Option B `3L+3W` Parity & Prototype-Safe `26/26` Generator Helper (`radar.ts`):**
   - Added and exported `resolveAudioCompassOptionBBandPairs(spec)` (omitted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` -> `3` pairs, explicit `bands: 1` Option A or `ends !== 'caps'` -> `0`, even `6` -> `3`, odd `3` -> `3`) and `hasCuratedAudioCompassGenerator(id)` (`Object.hasOwn`-safe across all 26 live generators + `27+` fallback).
   - Wired `resolveAudioCompassOptionBBandPairs` into both `resolveAudioCompassSoundscapeClass` and `resolveAudioCompassHabitatStatus`.
3. **Full 4-Selector Clean View & Forced-Colors Hygiene (`boot.ts`):**
   - Added `body.aw-clean` to `isCleanViewActive(doc)` and expanded the Clean View CSS rule to cover `html.aw-clean`, `body.aw-clean`, `.aw-clean`, `.aw-ui.aw-clean`, and `body:has(.aw-ui.aw-clean)` (zero `!important`).
   - Added `forced-color-adjust: auto` and explicit `:disabled` states inside `@media (forced-colors: active)`.

## Verification

- `pnpm exec biome check apps/web/src/audio-compass/` — 5 files, 0 issues.
- `node tools/check/src/cli.ts` — 17/17 PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/audio-compass/audio-compass.test.ts src/skeleton/bundle-diet.test.ts` — 2/2 files, 10/10 PASS (`835 ms`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/audio-compass/audio-compass.browser.test.ts` — 1/1 file, 1/1 PASS (`200 ms`, `1440×900` + `820×820` + `390×844` mobile full-width `drawer.width > 340px`, `0 px` overlap vs wide `340px` Share, Tools, Compass, O'Neill pill, First Light, Captions & Toast + defaulted `oneill-banded-v1` + `body.aw-clean` & `html.aw-clean`).
- `pnpm --filter @arcward/web build` — PASS (`2,145` modules, `1.09 s`).
