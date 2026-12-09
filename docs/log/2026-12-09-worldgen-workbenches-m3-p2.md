# 2026-12-09 — `worldgen-workbenches-m3` PR 2/2 (`#1359`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** `#1359` (follow-up PR 2/2 to `#1342` / `PR #1352`)
- **Branch:** `antigravity/feat-worldgen-workbenches-m3-p2`

## Goal

Add the remaining two interactive Wave-16/17 HTML workbenches inside `packages/worldgen/workbench/` with zero `src/**` edits and zero `innerHTML`:
- `transit.html`: under-floor tube stations, rim terminals, `getTransitLayout` ring network overview, `stationsNear` spatial map, and `findTransitRoute` multi-hop route explorer.
- `caves.html`: cross-sectional 3D cave SDF slice (`caveSampleInto`), `caveEntrancesNear` sinkhole/mouth/starwell map, `heightAt`/`foundationHeightAt` cover depth, skylight factor, and flooded cavern visualization.


## What I Did

1. Added `packages/worldgen/workbench/transit.html` (DOM-safe `createElement`/`replaceChildren` rendering, 0 `innerHTML`):
   - Presets (`pale-span`, `iron-veil`, `amber-hollow`, `silver-arch`, `salt-reef`) + ring class selector + condition override (`auto`, `pristine`, `weathered`, `failing`, `wrecked`).
   - Interactive A* route finder (`findTransitRoute`) between all listed lattice/rim stations (`stationsNear`, `getTransitLayout`, `stationById`) with endpoint swap button, allow-broken toggle, clickable 2D network schematic (`#netCanvas` `760x200`), and clickable hop itinerary table (`#hopsBody`).
2. Added `packages/worldgen/workbench/caves.html` (DOM-safe rendering, 0 `innerHTML`):
   - Ring presets (`amber-hollow` default spine `sNorm=0.10`, `uNorm=0.00`), slice window sliders (`sNorm`, `uNorm`, slice span `160..640 m`), `Center Nearest Entrance` snap (`exactAnchor` avoiding range quantization on multi-million-meter ring circumferences), and clickable nearby entrances table (`caveEntrancesNear` within `12 km`).
   - Live 2D `s x h` cross-section SDF slice (`#sliceCanvas` `240x96`) sampling `heightAt`, `foundationHeightAt`, and `caveSampleInto` with color coding per void kind (`tunnel`, `cavern`, `sinkhole`, `undercroft`, `starwell`, flooded water, foundation slab) modulated by `skylightFactor`.

## Verification

- `pnpm biome check --write packages/worldgen/workbench/transit.html packages/worldgen/workbench/caves.html`: `Checked 2 files in 68ms. No fixes applied.` (`0` warnings, `0` errors).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `pnpm --filter @arcward/web build`: PASS (`553 modules transformed`, `built in 575ms`).
- Headless Chromium via Playwright + Vite (`root: packages/worldgen`, `host: 127.0.0.1`):
  - `/workbench/transit.html`: `0` console/page/request errors; `6` metrics (`Lattice Size 22 x 2`, `Stations Listed 44`, `Route Dist 8934.0 km`, `Ride Time 18.2 s`, `Hops / Broken 6 / 0`), `6` hop rows, `#netCanvas` (`760x200`, `5071` non-zero alpha px); interactive `#swapBtn` (`st:21:1` <-> `st:5:1`) and `#condSelect = failing` (`6` rows) verified.
  - `/workbench/caves.html`: `0` console/page/request errors; `6` initial metrics (`Entrances (<12km) 34`, `34` rows, `#sliceCanvas` `240x96` `23040` non-zero alpha px); `#snapEntranceBtn` click updated to `Dominant Void cavern`, `Carved Void Cells 1104`, `Max Skylight 0.86`, `Entrances (<12km) 35`, `Slice Height -70..22 m`.
