# 2026-12-09 — Living Explore v6 (`?flags=living-explore`): 30 -> 59 Verified Zero-HUD Spectacles, Curated Themes & Copy Link

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-living-explore-v6`

## Summary

Strictly inside `apps/web/src/living-explore/**` (zero edits to `apps/web/src/flags/living-explore.ts`, `packages/core`, `packages/ui`, `flag-hub/`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills):

1. **Expanded Zero-HUD Living Spectacles (`30 -> 59` verified live passes on `origin/main` in `compose.ts`):**
   - Folded in all 29 newly landed, verified zero-HUD Wave 600–700 render passes (`diamond-dust`, `anticrepuscular-rays`, `volcanic-embers`, `zodiacal-band`, `blossom-drift`, `sea-phosphor`, `halo-sundogs`, `circumzenithal-arc`, `cliff-spray`, `noctilucent-clouds`, `cloud-lightning`, `river-rapids`, `dune-saltation`, `oneill-mirror-glint`, `solar-corona`, `ocean-dolphins`, `glacier-calving`, `arch-earthshine`, `endcap-veil`, `subsun-glint`, `green-flash`, `lagoon-manta`, `canyon-swifts`, `alpine-spindrift`, `axial-beams`, `meadow-fireflies`, `salt-mirage`, `sun-pillars`, `twilight-arch`).
   - Every single spectacle in `LIVING_EXPLORE_DEFAULT_SPECTACLES` (`59` total, `77` flags in `LIVING_EXPLORE_FLAGS`) is verified 1:1 against `packages/render/src/<name>/pass.ts` in unit tests and keeps the default screen completely free of extra HUD widgets.
2. **Curated Spectacle Quick-Themes (`compose.ts`, `boot.ts`):**
   - Added `SPECTACLE_THEMES`, `buildSpectacleThemeFlags()`, `ctrl.selectTheme()`, and `[data-section="spectacle-themes"]` in the drawer: **All Living**, **O'Neill & Solar Optics**, **Aurora & Night Sky**, **Ocean & Coastal Life**, and **Alpine, Glacial & Volcanic**.
3. **1-Click Copy Living Explore URL & `#5106`-Clean HUD-Yield Guards (`boot.ts`):**
   - Added high-contrast **Copy Link** button (`button[data-action="copy-living-explore-url"]`, `#f8fafc` on `#075985` WCAG AAA, `aria-live="polite"` `[data-living-copy-status]`, `opts.copyText` -> Clipboard -> `execCommand` fallback with `finally` cleanup + `!stopped` guard).
   - Added `#5106`-clean `:has()` HUD-yield guard shifting `.aw-explore-modes` from `top: 12px` to `top: 52px` when `.aw-mcpc-trigger:not([hidden])` is visible (preventing top-right collision in `AI Explorers & Shared`), plus responsive drawer `max-height` clearance for active `.aw-p-audio-captions` and `.aw-toast.aw-show`.

## Verification

- `node tools/check/src/cli.ts`: **16/16 PASS**
- `biome check apps/web/src/living-explore/`: **4 files, 0 errors, 0 warnings**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `vitest run --root apps/web --project node src/living-explore/living-explore.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts src/skeleton/bundle-diet.test.ts`: **4/4 files, PASS**
- `vite build apps/web`: **PASS**
