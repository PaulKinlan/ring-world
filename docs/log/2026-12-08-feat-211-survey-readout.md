# 2026-12-08 — Survey Readout Pocket Theodolite (`#211`)

- **Agent:** `antigravity gemini-pro-next` (`@render-trees`)
- **Issue:** `#211` (`Idea: Survey Readout Upgrade — Bearing/Elevation, Scale Equivalencies, Copy Coordinates & Pin History`)
- **Branch:** `antigravity/feat-211-survey-readout`

## What changed

Strictly additive changes inside `packages/ui/src/panels/survey-readout/` (zero edits to `packages/core`, other panels, or shared package contracts, and zero ring-class names hardcoded):

1. **[`theodolite.ts`](../../packages/ui/src/panels/survey-readout/theodolite.ts)** — Pure, zero-DOM formatting and geometry helpers:
   - `formatRingBearing(yawRad)` / `formatElevationPitch(pitchRad, kind)` / `formatSurveyOrientation(...)`: formats local camera frame heading (`0 = +s` Spinward, `+π/2 = +u` Rimward) onto an 8-point spinward/rimward rose with 3-digit degree bearing and signed elevation pitch (`0° level`, `+N° up`, `+N° up-arch` on arch hits, `-N° down`).
   - `formatScaleHint(distanceM)`: secondary comparison sub-line for distances `>= 1 km` grounded in SI/IAU constants (`12,742 km` Earth diameter, `299,792,458 m/s` speed of light) and travel tiers from `docs/design/13-fast-travel.md` (`5 km/h` walking, `1,000 km/h` aircraft, `10 km/s` fast under-floor tube).
   - `buildSurveyPointUrl(...)`: produces a canonical shareable URL via `@arcward/address` (`decodeSector` validated, `formatAddress` encoded, preserving `ring`, `t`, `gen`, `overrides`, and `flags` while omitting viewer `look`/`alt`). When the hit lies in the viewer's current addressed sector with known `(x, y)`, `viewPos`, and `hitPos`, computes exact seam-wrapped `<x>,<y>` offsets in km using `deltaPosS`; cross-sector hits emit `/r/<ring>/<sector>` without inventing an unverified sector size (follow-up note: exposing optional `sectorSizeM` on `UiRing` would enable cross-sector `<x>,<y>` offsets too).
   - `pushSurveyPin(...)` / `computePinDelta(...)`: maintains up to `MAX_SURVEY_PINS = 3` newest-first in-memory pins and computes shortest wrapped horizontal surface span (`Math.hypot(deltaPosS, du)`) plus signed height delta (`Δh = to.h - from.h`), clamping `< 1e-3 m` float64 noise to `0 m`.
2. **[`panel.ts`](../../packages/ui/src/panels/survey-readout/panel.ts)**:
   - Captures viewer `(pos, yaw, pitch)` and estimates hit position via `estimateSurveyHitPos` on non-sky surveys whenever `api.readViewSnapshot` succeeds (keeping the `Mark` button gated on `explore`), and falls back cleanly to `state.address.look` (`lookToRadians`) + sector-local tangent projection (`estimateLocalSectorPinPos` / `computeLocalSectorPinDelta`) when `api.readViewSnapshot` is absent (default HUD without `?flags=ui-atlas-and-waypoints`, caught during live Cloudflare preview spot-check of `5e7d77a`). Captures `state.address` at survey time so walking afterward does not shift copied coordinates.
   - Displays compact `Bearing` row, muted `.aw-survey-scale` sub-line beneath `Distance`, a `Copy link` action below `dl.aw-facts` (so `Clear` remains the first connected `<button>` in the header row) reusing the `share` panel's `api.copyText` + readonly selectable fallback `<input>` with stale-promise guards, and a pre-allocated 3-row recent-pins history list with clickable comparison anchor buttons (`aria-pressed`) and live `Span: … · Δh: …` delta (omitting `Δh` rather than guessing viewer altitude change when moving without `readViewSnapshot`).
   - Refines `pins[0]` in place if an accompanying `atlas` snapshot delivers exact feature coordinates; resets pin history and hides the fallback input on ring changes; preserves pins across temporary `Clear` dismissal within the same ring.
   - Keeps `format.ts` (`formatSurveyReadout`) output shape untouched for backward compatibility.
   - Uses existing WCAG 2.2 AA overlay palette tokens (`--aw-text`, `--aw-dim`, `--aw-accent`, `--aw-line`, `--aw-surface-hi`) and `forced-colors` border highlight. Collapses the secondary Pocket Theodolite rows (`Bearing`, scale hint, `Copy link`, pin history) on short landscape phone viewports (`.aw-ui.aw-phone` at `@media (max-height: 460px)`) so `.aw-phone-top` stays strictly clear of mobile thumb zones down to `740×360` while keeping portrait phones and desktop layouts full-featured.
3. **[`theodolite.test.ts`](../../packages/ui/src/panels/survey-readout/theodolite.test.ts)** and **[`panel.browser.test.ts`](../../packages/ui/src/panels/survey-readout/panel.browser.test.ts)**:
   - Unit coverage for bearing wrap/8-point sectors, pitch suffixes, all 5 scale-hint tiers, same-sector `<x>,<y>` and cross-sector `parseAddress` round-trips, invalid/sky rejection, 3-pin cap, and seam-wrapped `Span` / `Δh`.
   - Browser test exercising bearing/elevation display, `Copy link` clipboard write and rejection fallback input, Earth/tube scale hint on a `24,600 km` arch hit at `+42°`, 3-pin history cap, interactive comparison-anchor selection, and ring-switch reset.

## Checks & measurements

- `pnpm exec biome check packages/ui/src/panels/survey-readout/` — pass (`0` errors / warnings)
- `pnpm --filter @arcward/ui exec tsc --noEmit -p tsconfig.json` — pass
- `node tools/check/src/cli.ts` — pass (layers, imports, determinism, task files, wgsl)
- `pnpm --filter @arcward/ui exec vitest run --project node` — **7/7 files, 35/35 tests pass (`211 ms`)** (`format.test.ts` `5/5`, `3 ms`; `theodolite.test.ts` `6/6`, `5 ms`)
- `pnpm --filter @arcward/web build` — **pass (`287 ms`)**
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/mobile-layout.browser.test.ts src/panels/survey-readout/panel.browser.test.ts src/a11y.browser.test.ts src/mount.browser.test.ts` — **4/4 files, 42/42 tests pass (`4.43 s`)**:
  - `src/mobile-layout.browser.test.ts` — `18/18` (`446 ms`, `740×360`, `844×390`, `932×430`, `390×844` thumb zones clear, `ui.update + flush in the phone layout: 0.007 ms`)
  - `src/panels/survey-readout/panel.browser.test.ts` — `5/5` (`89 ms`)
  - `src/a11y.browser.test.ts` — `3/3` (`167 ms`)
  - `src/mount.browser.test.ts` — `16/16` (`2.68 s`): `ui panel survey-readout: 0.0002 ms/frame` (budget `0.2 ms/frame`), `ui: 0.118 ms/pass` (`0.0079 ms/frame`), `ui cold mount (dev:true): 0.840 ms`

## Scope notes / left for follow-up

- Quick-Jump / teleport hook mentioned in `#211` for `#169` is not wired yet because `UiApi` does not expose a teleport callback; `Copy link` stands cleanly on its own inside `packages/ui/src/panels/survey-readout/`.
- Cross-sector ground hits currently copy `/r/<ring>/<sector>` rather than estimating `<x>,<y>` without an authoritative `sectorSizeM` on `UiRing` (preserving Layer-6 boundaries and avoiding hardcoded ring-class lookup tables).
