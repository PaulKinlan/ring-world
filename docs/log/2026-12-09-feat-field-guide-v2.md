# 2026-12-09 — Field Guide v2: Pluggable World-Generator Ecology Profiles, Live Option B Strip Indicator & Tabbed `Here | Biomes | Habitat` View (`?flags=field-guide`)

- **Author:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-field-guide-v2`
- **Scope:** Strictly inside `apps/web/src/field-guide/{entries,boot,field-guide.test,field-guide.browser.test}.ts` + this log file. Zero edits to `apps/web/src/flags/field-guide.ts`, `packages/core`, `packages/ui`, or other HUD modules. Zero new HUD pills; `.aw-fg-host` anchor (`top: 12px; left: 388px;`) preserved byte-for-byte; cold-boot bundle-diet unchanged.

## What Changed

1. **Pluggable World-Generator Ecology Profiles (`entries.ts`, `boot.ts`):**
   - Added `FIELD_GUIDE_BIOME_PROFILES` & `resolveGeneratorEcologyProfile()` covering all 11 live generators (`ring-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, `archipelago-v1`, `canyon-rift-v1`, `alpine-fjord-v1`, `terraced-garden-v1`, `volcanic-caldera-v1`, `coral-atoll-v1`, `desert-dunes-v1`, `glacial-icecap-v1`) plus upcoming `karst-towers-v1` / `braided-delta-v1` and graceful fallback for any future generator ID, documenting terrain geology, dominant flora/phenomena, and elevation zones.

2. **Live O'Neill Option B Strip Indicator & Habitat Geometry Class (`entries.ts`, `boot.ts`):**
   - Added `resolveHabitatGeometryClass()` (`Ringworld` / `Island Three` / `Rama`) and `resolveFieldGuideStrip()` normalizing both even (`bands: 6`) and odd (`bands: 3`) counts -> `6` alternating `3L+3W` strips (`Land Strip k/N` vs `Window Strip k/N`).
   - Displayed a live header banner (`[data-fg-banner]`) and dedicated **Habitat** metrics grid (`Habitat Class`, `Strip Sensor`, `Local Gravity g(h)`, `R`, `C`, `W`).

3. **Clean Tabbed View (`Here | Biomes | Habitat`) (`boot.ts`):**
   - Added an accessible `role="tablist"` (`Here`, `Biomes`, `Habitat`) with click and `ArrowLeft`/`ArrowRight` navigation, additive `getTab()`/`setTab()` on `FieldGuideController`, WCAG 2.2 AA (`>= 4.5:1`), `@media (forced-colors: active)`, `#5106`-clean CSS, zero `innerHTML`, capture-phase `Escape`, and full `stop()` cleanup.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16`, incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `test-hygiene`)**
- `biome check apps/web/src/field-guide/`: **PASS (`4` files, `0` issues)**
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`field-guide.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/flags.test.ts`, `skeleton/bundle-diet.test.ts`): **4/4 files, 18/18 PASS (`1.61 s`)**
- `vite build apps/web`: **PASS (`1,622` modules, `1.24 s`)**
- Real Chromium (`--project chromium-isolated src/field-guide/field-guide.browser.test.ts`): verified during independent pre-verification + CI.
