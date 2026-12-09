# Flight & Ring-Sky Showcase (`demos/flight-and-sky-showcase/`)

**Question:** How do Arcward's opt-in flight, soaring sky fauna, thermal/weather telemetry, photography, and soundscape capabilities (`craft-boost-gates`, `craft-ghost`, `landing-beacons`, `sky-patrol`, `thermal-radar`, `photo-mode`, `waypoints`, `eclipse-watch`, `biome-scanner`, `ambient-mixer`, `flythrough-tours`, `arch-lens`, `thermal-plumes`) combine into collision-free presets without adding startup cost to bare `/`?

**Answer (verified 2026-12-09):** All 13 opt-in flags share zero colliding `Shift+<Key>` shortcuts, launch cleanly into `/r/<ring>?flags=...,flag-hub` with `0` base-bundle overhead when inactive, and pair interactively with a standalone zero-`innerHTML` Canvas 2D thermal & ring-arch preview.

## Run Standalone

```bash
# Serve standalone interactive demo + preview (Vite transpiles main.ts directly)
npx vite demos/flight-and-sky-showcase

# Run standalone Node verification suite (0 external dependencies)
node --test demos/flight-and-sky-showcase/showcase.test.ts
```

When testing against the local full app dev server (`pnpm dev`), switch the **Target** dropdown in the showcase header from `https://arcward.app` to `http://localhost:5173`.

## Curated Flags & Collision-Free Hotkeys

| Flag | Hotkey | Focus |
| --- | --- | --- |
| `craft-boost-gates` | `Shift+H` | Procedural 8–12 gate valley slalom & split timer |
| `craft-ghost` | `Shift+R` | 10 Hz holographic PB & Ring-Champion ghost replay |
| `landing-beacons` | `Shift+D` | Flat-terrain LZ scanner & glide-slope guidance |
| `thermal-plumes` | `Shift+S` | Volumetric rising spiral thermal updraft columns |
| `sky-patrol` | `Shift+Y` | Soaring ring-sky flocks & distant Kzinti sky-patrol wings |
| `thermal-radar` | `Shift+T` | Circular Canvas 2D pilot thermal & weather scope (`2/8/25 km`) |
| `photo-mode` | `Shift+P` | Solar timelapse scrubber & PNG Ring-Address postcard |
| `waypoints` | `Shift+M` / `Shift+N` | Shortest-arc azimuth compass strip & custom pins |
| `eclipse-watch` | `Shift+I` | Shadow-square eclipse countdown & orbital diagram |
| `biome-scanner` | `Shift+J` | Local geology, slope & climate field survey visor |
| `ambient-mixer` | `Shift+A` | 7-channel soundscape mixer with Mute/Solo & presets |
| `flythrough-tours` | `Shift+Z` | Autopilot sightseeing paths & narration captions |
| `arch-lens` | `Shift+X` | Overhead arch astronomy & chord scale lens |

## Measurements & Checks

- `node --test demos/flight-and-sky-showcase/showcase.test.ts`: `3/3` standalone specs PASS (`0` `innerHTML`, `0` `!important`, all `13` flags & unique hotkeys verified).
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS.
