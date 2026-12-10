# 2026-12-10 — M5 Opt-In Survival & Craft Progression Playable Loop (`?flags=survival`)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-m5-survival-loop`

## Summary

Strictly inside `apps/web/src/survival/**` (zero edits to `apps/web/src/flags/survival.ts`, `packages/core`, `packages/sim`, `packages/ui`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero Explore-mode overhead):

1. **Pure Biome-Aware Foraging, Terrain Gathering, Ruins Salvaging & Craft Progression Engine (`progression.ts`):**
   - Full `20+`-generator climate & harvest pools (`resolveSurvivalBiomeProfile`, future-proof for `22+` generators) feeding realistic `biomeHeatC` + live `arcward:weather` / `arcward:weather-coupled` `precipCooling` & `windMps` into `stepSurvivalState`.
   - O'Neill Option B even (`6`) & odd (`3`) glass window-strip awareness (`isSurvivalOnOptionBWindow`) refusing flora foraging, terrain digging, Shelter Beacon anchoring, and Transit Relay repairs on transparent glass strips.
   - Deterministic `120 m` wrap-safe cell-seeded `performFieldHarvest` (`forage`, `gather`, `salvage`) with bounded `256`-cell depletion tracking encouraging ring exploration.
   - Real crafted gear gameplay: passive **Insulated Rim Cloak** (`insulated-wrap`) cold protection, field **Resin Ember Torch** (`camp-torch`) warmth outside shelter, **Shelter Respawn Beacon** (`shelter-beacon`) camp deployment relocating `shelterPos` with per-ring persistence (`arcward.survival.progress.v1.<ringKey>`), and **Transit Relay Repair Kit** (`transit-relay-kit`) sector restoration across `2 km` sectors.
   - 5-step M5 Progression Milestones (`Field Forager`, `Field Crafter`, `Builders' Salvager`, `Shelter Homesteader`, `Transit Relay Engineer`) broadcast on `arcward:survival-progression`.
2. **Accessible M5 Field Craft & Progression Drawer (`field-hud.ts`, wired in `boot.ts`):**
   - Zero `innerHTML`, zero `!important`, ref-counted `<style>`, full idempotent `stop()`, `#5106`- & `pr-quality-guards`-clean CSS.
   - Compact pill `Field Craft · X/5` docked at `top: 12px; right: 176px;` (yielding left for `.aw-mcpc-trigger`, clear of `Share | Saved` & `.aw-perf`), opening native `<dialog class="aw-sf-dialog">` via click or `Alt+Shift+B` with guarded capture-phase `Escape`, Clean View hiding & `focus()` suppression, WCAG 2.2 AA `>= 4.5:1`, and complete `@media (forced-colors: active)` system colors.

## Verification

- `node tools/check/src/cli.ts`: **0 errors in `apps/web/src/survival/**`** (`pr-quality-guards` clean)
- `biome check apps/web/src/survival/`: **8 files, 0 issues**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`survival/boot`, `survival/audio`, `survival/progression`, `skeleton/flags`, `skeleton/bundle-diet`): **5/5 files, 19/19 PASS (`1.33 s`; `sampleNow = 5.13 us/poll`, budget `400 us`)**
- `vite build apps/web`: **PASS**
