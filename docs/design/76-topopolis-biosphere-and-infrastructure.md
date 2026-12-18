# 76 — Topopolis Biosphere and Dual-Layer Infrastructure

## Status
Proposed / Implementing cleanly behind deterministic worldgen and opt-in simulation flags (`?flags=topopolis-sim`). Builds directly on [36 — O'Neill Cylinders](36-oneill-cylinders.md) (`'topopolis-v1'`) and [12 — The Living World](12-living-world.md).

## Overview
A topopolis is a macro-scale elongated closed habitat spanning multiple coupled cylindrical segments (`500 km` axial segment length, `R = 88.66 km` inner radius, `0.86 g` centripetal floor gravity, `~864.5 m/s` rim tangential speed). Unlike short glass-window O'Neill habitats, its atmosphere and ecosystems are enclosed within a solid double-shell hull powered by an alternating axial lighting column and cooled by outer thermal radiators.

## 1. Double-Shell Architecture and Structural Infrastructure
- **Double-shell hull**: An inner rotating pressure and soil-retaining shell spins to provide `0.86 g` on the floor while a non-rotating outer meteor and radiation barrier shell sits `91.4 m` outside it on superconducting magnetic bearings.
- **Outer orbital assembly**: Three circumferential orbital strands carry `3` velocity-matched Spin-Transfer docks each (`9` total), anchored within outer perimeter guard shells.
- **Structural stays and radial baffles**: Four tension stays (`90 deg` apart) carry radial stay elevators whose gravity tapers linearly from `0.86 g` at the hull floor down to `0 g` at the spin axis. Annular light/seal baffles rising `R/3` inward separate segments, optically shielding adjacent segments during alternating day/night duty cycles (`50%` duty) while preserving emergency seal compartmentalization.
- **Sub-hull helical maglev network**: Beneath a sculpted shallow regolith bed (`4..18 m` thick—deepest beneath river alluvia, thin over interior uplands and barrier foothills), twin counter-wound vacuum maglev tubes loop around the hull at `-22 m` (local helical branch) and `-48 m` (express helical arterial), linked by vertical access shafts and camouflaged barrier-flank maintenance portals tucked into end mountain gorges (`|uNorm| ~ 0.915`).

## 2. Alternating Four-River Freshwater Hydrology
- Terrain carving keeps four longitudinal meandering channels in disjoint quarter-circumference lanes (`0.08` swing < `0.125` half-lane spacing) terminating at `|uNorm| >= 0.9` mountain barriers.
- Water queries report `'river'` freshwater rather than oceanic salt water:
  - Lanes `0` and `2` flow foreward (`+u`); lanes `1` and `3` flow aftward (`-u`).
  - Mid-channel current averages `~1.8 m/s`, accelerating up to `~2.9 m/s` through steep barrier gorge narrows (`0.68 -> 0.9` normalized axial reach).
  - Circumferential flow component (`flowS`) tracks the sinusoidal meander tangent and surges across discrete lateral transfer spillways (`~3.8 m/s` cross-flow) powered by benthic impellers, filtration mats, sediment-return sluices, and anti-solar ice control.

## 3. Energy, Climate, and Closed-Loop Biosphere Engine (Subsequent Stacked PRs)
Later stacked changes layer:
1. Pure deterministic multi-segment coupled simulation (`@arcward/worldgen/topopolis`) solving axial lamp thermal drive, inner-to-outer thermoelectric recovery, Stefan-Boltzmann $T^4$ anti-solar radiator rejection, impeller/DO/clarity/sediment homeostasis, eight-clade food webs, amphibious riparian physiology (`torpedo-swim`, `float-recover`, `bank-vault`, `quadruped-lope`, `bipedal-waddle`), catamaran/barge transport, multi-generational tool-use drift, and autonomous governor policy scenarios.
2. Flag-gated runtime coupling (`?flags=topopolis-sim`, `order: 54` in `@arcward/sim`) with fixed-capacity `96`-slot local entities within `600 m` and `@arcward/sim` ecology-grid updates.
3. Lazy in-app Systems Lab inspector UI in `apps/web` (`Alt+Shift+PgUp`, zero cold-boot cost when off).
