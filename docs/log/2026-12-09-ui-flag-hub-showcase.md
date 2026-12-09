# 2026-12-09 — Feat #1859: update Flag Hub M2–M6 showcase bundles, metadata & all-6-package workbench links

**Tool / model:** `[antigravity gemini-flash-next]` (`@render-sky`)
**Branch:** `antigravity/feat-ui-flag-hub-showcase` (off `origin/main@48ea3c88`)
**Issue:** `Closes #1859` (`Refs #1748`, `#1753`)

## What changed (`packages/ui/src/panels/flag-hub/**` only)
- **`packages/ui/src/panels/flag-hub/types.ts`**:
  - Refreshed M2–M6 `FLAG_HUB_CATALOG` descriptions (`fauna`, `ecology`, `weather`, `transit`, `caves-lighting`, `lore-decoder`, `signal-cairns`, `survival`, `gear`, `render-hifi`) to reflect newly shipped features and hotkeys (`Shift+K` fauna field guide, `Shift+C` caves HUD, `Shift+V` survey lens visor, `Shift+W` forecast HUD, `KeyB` survival HUD & audio, `KeyZ` maglev hum & chimes, SDF inscriptions, GPU cairns, vitality pollen render bridge, 3D models).
  - Upgraded `FLAG_HUB_PRESETS` with 6 milestone-spanning 1-click showcase bundles:
    - `M2 Models & Landmarks` (`render-hifi`, `craft`, `chord-drive`, `digging`, `arch-sightlines`, `audio-soundscape`, `audio-stings`)
    - `M3 Living Ring` (`fauna`, `weather`, `weather-precip`, `caves-lighting`, `ecology`, `micro-life`, `ring-thermals`, `sky-delighters`)
    - `M4 Shared Worlds & Transit` (`transit`, `signal-cairns`, `echo-stones`, `world-markings`, `lore-decoder`, `building`)
    - `M5 Survival & Survey Visor` (`survival`, `gear`, `building`, `digging`, `weather`)
    - `M6 Beyond the Ring` (`system-space`, `render-hifi`, `atmo-hifi`, `audio-soundscape`)
    - `All M2–M6 Showcase`
  - Updated `matchingPresetId` to pick the matching preset with the largest flag count (breaking ties in list order) so superset bundles like `All M2–M6 Showcase` highlight unambiguously when active while subset presets (`M6 Beyond the Ring`) still match cleanly.
  - Expanded `FLAG_HUB_WORKBENCHES` to `15` entries linking all 6 interactive package hubs (`/wb/`, `/wb/render/`, `/wb/worldgen/`, `/wb/ui/m3-m6.html`, `/wb/ui/`, `/wb/audio/`, `/wb/light/`, `/wb/noise/`) plus all M3–M6 render workbenches (`fauna.html`, `weather.html`, `building.html`, `caves-lighting.html`, `system-space.html`).
  - Left `packages/ui/src/panels/flag-hub/panel.ts` untouched, preserving all `#1748` pointer-lock, `releaseGameInput`, focus restoration, `forced-colors`, `prefers-reduced-motion`, and style ref-counting fixes.
- **`packages/ui/src/panels/flag-hub/flag-hub.test.ts`**:
  - Added catalog metadata non-empty assertions, 6-preset bundle & valid-flag validation, longest-match `matchingPresetId` verification across every preset, and 15-workbench URL sanitization checks across all 6 packages (`0` raw `performance.now()`).

## Verification (off-GPU)
- `pnpm exec biome check packages/ui/src/panels/flag-hub docs/log/2026-12-09-ui-flag-hub-showcase.md`: PASS
- `pnpm --filter @arcward/ui exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/ui exec vitest run --project node`: **PASS (`37/37` files, `141/141` tests)**
- `pnpm --filter @arcward/web exec vitest run --project node src/flag-hub/ src/flags/flag-hub.test.ts`: **PASS (`2/2` files, `5/5` tests)**
- `node tools/check/src/cli.ts`: PASS
- `pnpm turbo run typecheck lint --affected`: PASS (`4/4` tasks; `@arcward/ui` `180` files, `@arcward/web` `332` files)
- `pnpm --filter @arcward/web build`: PASS (`3.31s`)
