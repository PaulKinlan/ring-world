# Session Log — Field Guide v3 (All 18 Ecology Profiles, Biomes Searchbox & 1-Click Copy Field Note)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-field-guide-v3`

## What changed

Upgraded the opt-in Naturalist & Astrophysics Field Guide (`?flags=field-guide`, `Alt+Shift+3`) to v3 while keeping `.aw-fg-host` (`top: 12px; left: 388px;`), `Alt+Shift+3`, and cold-boot diet untouched:

1. **Complete 18-Generator Ecology Catalog (`apps/web/src/field-guide/entries.ts`):**
   - Added detailed geology, flora/wildlife/spectacles, and elevation zones for `fist-of-god-v1`, `mesa-buttes-v1`, `basalt-columns-v1`, `salt-flats-v1`, and `cloud-forest-v1`, bringing `FIELD_GUIDE_BIOME_PROFILES` to full parity with all 18 built-in `@arcward/worldgen` generators (plus graceful unknown-ID fallback).
   - Added pure `filterFieldGuideBiomeProfiles(profiles, rawQuery)` (case-insensitive substring match across `id`, `name`, `geology`, `floraAndPhenomena`, and `elevationZones`).
   - Added pure `buildFieldGuideNoteText(ctx, discovered?)` exporting a structured Markdown/plain field note summarizing habitat class, active generator ecology, Option B strip readout, local gravity/altitude, live phenomena, and milestone progress.
2. **Biomes Searchbox & 1-Click Copy Field Note (`apps/web/src/field-guide/boot.ts`):**
   - Added accessible `input.aw-fg-search[type="search"][role="searchbox"]` + `Clear` button + `aria-live="polite"` match counter (`[data-fg-biome-count]`) + empty-search notice (`[data-fg-biome-empty="true"]`) inside the Biomes tab.
   - Added high-contrast 1-click **Copy Field Note** button (`button.aw-fg-copy-btn[data-action="copy-field-note"]`, `#f8fafc` on `#075985` = `7.24:1` WCAG AAA) with `opts.copyText` seam -> `navigator.clipboard.writeText` -> `doc.execCommand('copy')` textarea fallback (`finally` cleanup) and `aria-live="polite"` status (`[data-fg-copy-status]`).
   - Hardened capture-phase `Escape` against `defaultPrevented`, `repeat`, and `isComposing`, updated `@media (forced-colors: active)` and `@media (prefers-reduced-motion: reduce)`, preserved `#5106`-clean CSS & zero `innerHTML`, and cleared all new state/references in `stop()`.
3. **Tests (`field-guide.test.ts`, `field-guide.browser.test.ts`):**
   - Verified all 18 ecology profiles, search filtering, empty state + clear reset, field note export, 1-click copy contrast & status announcement, and zero-leak `stop()`.

## Verification

- `node tools/check/src/cli.ts`
- `pnpm exec biome check apps/web/src/field-guide/`
- `pnpm --filter @arcward/web typecheck`
- `pnpm --filter @arcward/web exec vitest run --project node src/field-guide/field-guide.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts src/flag-hub/catalog.test.ts`
- `pnpm --filter @arcward/web build`
- Independent Chromium browser test & review via `@verifier-3`.
