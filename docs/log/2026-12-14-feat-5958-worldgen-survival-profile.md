# 2026-12-14 — `worldgen-survival-profile` (`#5958`, Wave 47 M5)

## Summary

Implemented deterministic per-ring survival difficulty profiles (`survivalProfileOf(spec)`) and zero-allocation per-sector danger ratings (`sectorDangerAt(spec, s, u, out)`) under `packages/worldgen/src/survival-profile/` (Design 75 section 5, Decision `2026-12-13-survival-mode-design` SM1).

- **Ring profile (`survivalProfileOf`):** maps `Condition` (`pristine`, `weathered`, `failing`, `wrecked`) to base Expedition multipliers centered near `1.0` on a temperate weathered ring, adds physical day-length & light-scheme cooling terms (no `ringClass` literal switches), atmosphere density/greenhouse penalties, and climate rain deficit below `DRY_RAIN_MM` (`350 mm/yr`) for `waterRate`.
- **Sector danger (`sectorDangerAt`):** evaluates `climateInto` rain/temperature, coarse altitude barometric air lapse (`exp(-alt / scaleHeight)`), per-sector airless probability matching `airlessSectorShare`, stalled `permanent-night` shadow plates / unlit light segments (`dark`), and breach corridors (`breach`), writing `{ rating: 0..3, cause }` into `out` with zero allocations.
- **Note on `?flags=survival`:** pure worldgen data/query layer; runtime HUD/pack wiring is scoped separately in `sim-survival-pacing` (`#5961`) and `web-survival-start` (`#5967`).

## Golden Ring Profiles (`golden/1-dev/survival-profile.json`)

| Preset | Condition | `waterRate` | `foodRate` | `coldNightDropC` | `heatBiasC` | `airlessSectorShare` | `salvageRichness` | `lifeRichness` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `bishop` | `pristine` | `0.7551` | `0.8` | `7.7676` | `2.909` | `0` | `0.55` | `1.2899` |
| `great` | `weathered` | `1.0381` | `1.0259` | `15.1071` | `-0.385` | `0.0388` | `1` | `0.9565` |
| `orbital` | `failing` | `1.2456` | `1.15` | `18.3635` | `0.2875` | `0.12` | `1.45` | `0.8131` |
| `small` | `pristine` | `0.752` | `0.8` | `6.0343` | `0.7649` | `0` | `0.55` | `1.2961` |
| `tuned` | `wrecked` | `1.4765` | `1.35` | `28.3012` | `-6.5786` | `0.38` | `1.75` | `0.5385` |

## Performance & Verification

- `sectorDangerAt` microbench (`survival-profile.test.ts` via `@arcward/perfkit` `measureBudget`, 4,000 calls): **`1.097 ms` total = `0.274 µs/call`** (`runner=1.00`), strictly within the `< 2 µs/call` (`8.0 ms` real, `80 ms` 10x CI) budget with zero steady-state allocations.
- `vitest run --project node src/survival-profile/survival-profile.test.ts`: `7/7` passed (`1.78s`).
- Off-GPU strict check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): recorded on PR.
