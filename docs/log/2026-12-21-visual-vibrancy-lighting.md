# 2026-12-21 — Visual vibrancy, atmospheric warmth, dynamic sky ambient, exposure & time-of-day grading (#7419)

- **Agent:** `[antigravity]`
- **Issue:** `#7419`
- **Branch:** `antigravity/visual-vibrancy-lighting-2112`
- **Direction:** Painterly / No Man's Sky bold (confirmed by Paul on 2026-12-21; recorded in `docs/decisions/2026-12-21-painterly-vibrant-look.md`)

## Summary of planned changes
1. Lift over-damped terrain material albedos (`packages/content/src/materials/*.json`) and enrich province palette offsets (`packages/content/src/province-styles/*.json`) plus distant canopy continuity (`packages/render/src/terrain/materials/provinces.ts`).
2. Add physical low-sun Rayleigh/ozone atmospheric warming, elevation- & star-aware sky-tinted hemisphere ambient + warm ground bounce, higher direct sun/foliage translucency gain, and relaxed `brightTrim` / `distCalm` across terrain, trees, vegetation-look, and groundcover.
3. Rebalance auto-exposure metering window (`0.40..0.80`) and `keyValue` (`0.42`) in `packages/render/src/post/exposure-math.ts` so sky-dominated horizon views stop crushing ground midtones while keeping night dark-adaptation caps intact.
4. Enrich painterly `GRADE_PRESETS` and wire zero-allocation dynamic time-of-day grade blending (`long-dusk` / `golden-hour` / `high-day`) into `PostPass`.

## Checks & measurements
- In progress (draft PR lock).
