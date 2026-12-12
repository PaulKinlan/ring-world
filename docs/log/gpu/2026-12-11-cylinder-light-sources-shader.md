# 2026-12-11: real GPU check — `cylinder-light-sources-shader`

- **Commit:** `c5e7b8046d86`
- **Adapter:** apple · metal-3
- **GPU timestamp queries:** supported
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6`
- **JSON summary:** `2026-12-11-cylinder-light-sources-shader.json`

## Task checklist ("Needs a real GPU")

The agent's own checks are the tests, the software-rendered goldens and parity kernels, and CPU time; numbers from software rendering are never reported as performance. The items below run with `pnpm bench --gpu-check cylinder-light-sources-shader` on Paul's computer, results committed to the pull request, which carries the `needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Full-resolution before and after screenshots (flag off, flag on) of the open ring's reference views and of the axis-line base ring at day, dusk and night, and of Island Three, banded Island Three, the three-strip preset and the topopolis at day, dusk and night, including ground views (terrain, trees, water under the frame light from the sources); sky pass GPU time (`gpu.hifi-sky`, and `gpu.sky` with `?flags=no-atmo-hifi`) on the hero and laptop tiers with the flag on.

## Frame-time and per-pass GPU histograms

| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Budget |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `cylinder-sources-banded-hero` | thread | `gpu.frame` | 161 | 2.98 | 5.26 | 5.73 | 5.95 | — |
| `cylinder-sources-banded-hero` | thread | `main.loaf` | 2 | 52.86 | 102.02 | 102.02 | 102.02 | — |
| `cylinder-sources-banded-hero` | thread | `render.frame` | 645 | 1.50 | 2.92 | 19.54 | 46.39 | — |
| `cylinder-sources-banded-hero` | thread | `render.interval` | 644 | 17.22 | 17.86 | 35.43 | 100.00 | — |
| `cylinder-sources-banded-hero` | thread | `sim.tick` | 599 | 0.20 | 0.44 | 1.76 | 49.65 | — |
| `cylinder-sources-banded-hero` | thread | `ui.update` | 21 | 0.13 | 1.06 | 1.09 | 1.09 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.airglow-limb` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.alpine-spindrift` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.ambient` | 150 | 0.07 | 0.12 | 0.13 | 0.13 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.anticrepuscular-rays` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.arch-earthshine` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.arch-optics` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.artifacts` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.atmo-hifi-apply` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.atmosphere-hifi` | 150 | 0.04 | 0.13 | 0.20 | 0.20 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.axial-beams` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.banner-clouds` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.blossom-drift` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.brash-ice` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.building` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.caldera-glow` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.canopy-mist` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.canyon-shimmer` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.caves-lighting` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.cirrus-wisps` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.cliff-spray` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.cloud-glory` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.cloud-virga` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.clouds` | 150 | 0.28 | 0.54 | 0.56 | 0.56 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.coastal-surf` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.contact-shadows` | 150 | 0.06 | 0.10 | 0.11 | 0.11 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.craft` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.cylinder-cityglow` | 148 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.diamond-dust` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.digging` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.dune-saltation` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.echo-stones` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.ecology` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.endcap-veil` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.fauna` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.fog-bow` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.galactic-band` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.gegenschein` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.geothermal-plumes` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.glacier-calving` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.gorge-spraybows` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.green-flash` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.groundcover` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.habitat-lights` | 148 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.halo-sundogs` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.hifi-sky` | 150 | 0.00 | 0.05 | 0.41 | 0.41 | 0.5 ms (PASS) |
| `cylinder-sources-banded-hero` | pass | `gpu.horizon-skirt` | 150 | 0.41 | 0.83 | 0.90 | 0.94 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.iceberg-drift` | 150 | 1.42 | 2.87 | 3.11 | 3.11 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.lagoon-shafts` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.langmuir-foam` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.lenticular-caps` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.lunar-moonbow` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.micro-life` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.migration-flocks` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.models` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.nacreous-clouds` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.noctilucent-clouds` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.oneill-mirror-glint` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.parhelic-circle` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.post` | 150 | 0.12 | 0.24 | 0.36 | 0.36 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.prepass` | 150 | 0.09 | 0.32 | 0.36 | 0.36 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.reflections` | 150 | 0.04 | 0.11 | 0.26 | 0.26 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.resolve` | 150 | 0.30 | 0.67 | 0.70 | 0.70 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.river-rapids` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.salt-mirage` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.sand-devils` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.scene-copy` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.sea-phosphor` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.sea-smoke` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.shadows` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.signal-cairns` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.sky-delighters` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.sky-living-artefact` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.sky-rainbow` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.summit-alpenglow` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.sun-glitter` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.sun-pillars` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.surfaces` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.tangent-halo` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.tonemap` | 11 | 0.10 | 0.11 | 0.11 | 0.11 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.trees` | 150 | 0.05 | 0.14 | 0.17 | 0.17 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.twilight-arch` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.underground-caves` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.upper-sprites` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.valley-mist` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.volcanic-embers` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.water-caustics` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.weather` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.weather-terminator` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `gpu.world-markings` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero` | pass | `render.encode` | 645 | 1.40 | 2.73 | 18.09 | 46.11 | — |
| `cylinder-sources-banded-hero` | pass | `render.read` | 645 | 0.01 | 0.05 | 0.05 | 0.12 | — |
| `cylinder-sources-banded-hero` | pass | `render.submit` | 645 | 0.03 | 0.05 | 0.05 | 0.06 | — |
| `cylinder-sources-banded-hero` | pass | `render.uniforms` | 645 | 0.07 | 0.26 | 0.65 | 1.95 | — |
| `cylinder-sources-banded-laptop` | thread | `gpu.frame` | 147 | 1.20 | 2.18 | 2.45 | 2.57 | — |
| `cylinder-sources-banded-laptop` | thread | `render.frame` | 590 | 0.60 | 1.52 | 8.99 | 26.68 | — |
| `cylinder-sources-banded-laptop` | thread | `render.interval` | 588 | 16.67 | 17.83 | 17.89 | 33.34 | — |
| `cylinder-sources-banded-laptop` | thread | `sim.tick` | 599 | 0.17 | 0.43 | 1.39 | 49.02 | — |
| `cylinder-sources-banded-laptop` | thread | `ui.update` | 19 | 0.12 | 0.78 | 0.80 | 0.80 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.airglow-limb` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.alpine-spindrift` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.ambient` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.anticrepuscular-rays` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.arch-earthshine` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.arch-optics` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.artifacts` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.atmo-hifi-apply` | 137 | 0.05 | 0.10 | 0.18 | 0.18 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.atmosphere-hifi` | 137 | 0.03 | 0.06 | 0.14 | 0.15 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.axial-beams` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.banner-clouds` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.blossom-drift` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.brash-ice` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.building` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.caldera-glow` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.canopy-mist` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.canyon-shimmer` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.caves-lighting` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.cirrus-wisps` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.cliff-spray` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.cloud-glory` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.cloud-virga` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.clouds` | 137 | 0.15 | 0.29 | 0.31 | 0.31 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.coastal-surf` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.contact-shadows` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.craft` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.cylinder-cityglow` | 135 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.diamond-dust` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.digging` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.dune-saltation` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.echo-stones` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.ecology` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.endcap-veil` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.fauna` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.fog-bow` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.galactic-band` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.gegenschein` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.geothermal-plumes` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.glacier-calving` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.gorge-spraybows` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.green-flash` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.groundcover` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.habitat-lights` | 135 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.halo-sundogs` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.hifi-sky` | 137 | 0.00 | 0.05 | 0.26 | 0.27 | 0.5 ms (PASS) |
| `cylinder-sources-banded-laptop` | pass | `gpu.horizon-skirt` | 137 | 0.21 | 0.43 | 0.71 | 0.73 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.iceberg-drift` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.lagoon-shafts` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.langmuir-foam` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.lenticular-caps` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.lunar-moonbow` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.micro-life` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.migration-flocks` | 137 | 0.16 | 0.30 | 0.33 | 0.33 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.models` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.nacreous-clouds` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.noctilucent-clouds` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.oneill-mirror-glint` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.parhelic-circle` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.post` | 137 | 0.13 | 0.24 | 0.30 | 0.31 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.prepass` | 137 | 0.04 | 0.09 | 0.57 | 0.58 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.reflections` | 137 | 0.03 | 0.05 | 0.15 | 0.15 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.resolve` | 137 | 0.30 | 0.68 | 0.90 | 0.90 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.river-rapids` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.salt-mirage` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.sand-devils` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.scene-copy` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.sea-phosphor` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.sea-smoke` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.shadows` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.signal-cairns` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.sky-delighters` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.sky-living-artefact` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.sky-rainbow` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.summit-alpenglow` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.sun-glitter` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.sun-pillars` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.surfaces` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.tangent-halo` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.tonemap` | 10 | 0.09 | 0.23 | 0.23 | 0.23 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.trees` | 137 | 0.05 | 0.12 | 0.61 | 0.63 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.twilight-arch` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.underground-caves` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.upper-sprites` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.valley-mist` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.volcanic-embers` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.water-caustics` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.weather` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.weather-terminator` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `gpu.world-markings` | 137 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop` | pass | `render.encode` | 590 | 0.51 | 1.31 | 8.32 | 26.23 | — |
| `cylinder-sources-banded-laptop` | pass | `render.read` | 590 | 0.01 | 0.05 | 0.05 | 0.10 | — |
| `cylinder-sources-banded-laptop` | pass | `render.submit` | 590 | 0.03 | 0.05 | 0.05 | 0.07 | — |
| `cylinder-sources-banded-laptop` | pass | `render.uniforms` | 590 | 0.07 | 0.19 | 0.44 | 1.25 | — |
| `cylinder-sources-lamp-hero` | thread | `gpu.frame` | 144 | 2.49 | 4.64 | 4.75 | 4.75 | — |
| `cylinder-sources-lamp-hero` | thread | `main.loaf` | 1 | 87.41 | 89.31 | 89.31 | 89.31 | — |
| `cylinder-sources-lamp-hero` | thread | `render.frame` | 578 | 1.29 | 3.27 | 18.19 | 79.03 | — |
| `cylinder-sources-lamp-hero` | thread | `render.interval` | 577 | 17.22 | 17.85 | 79.17 | 133.32 | — |
| `cylinder-sources-lamp-hero` | thread | `sim.tick` | 599 | 0.14 | 0.36 | 1.26 | 49.12 | — |
| `cylinder-sources-lamp-hero` | thread | `ui.update` | 19 | 0.12 | 0.84 | 0.84 | 0.84 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.airglow-limb` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.alpine-spindrift` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.ambient` | 134 | 0.07 | 0.12 | 0.12 | 0.12 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.anticrepuscular-rays` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.arch-earthshine` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.arch-optics` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.artifacts` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.atmo-hifi-apply` | 134 | 0.04 | 1.03 | 1.03 | 1.03 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.atmosphere-hifi` | 134 | 0.04 | 0.09 | 0.11 | 0.11 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.axial-beams` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.banner-clouds` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.blossom-drift` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.brash-ice` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.building` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.caldera-glow` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.canopy-mist` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.canyon-shimmer` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.caves-lighting` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.cirrus-wisps` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.cliff-spray` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.cloud-glory` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.cloud-virga` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.clouds` | 134 | 0.44 | 0.80 | 0.83 | 0.83 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.coastal-surf` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.contact-shadows` | 134 | 0.07 | 0.11 | 0.11 | 0.11 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.craft` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.cylinder-cityglow` | 132 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.diamond-dust` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.digging` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.dune-saltation` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.echo-stones` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.ecology` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.endcap-veil` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.fauna` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.fog-bow` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.galactic-band` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.gegenschein` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.geothermal-plumes` | 134 | 0.04 | 1.31 | 1.31 | 1.31 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.glacier-calving` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.gorge-spraybows` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.green-flash` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.groundcover` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.habitat-lights` | 132 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.halo-sundogs` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.hifi-sky` | 134 | 0.00 | 0.05 | 0.77 | 0.77 | 0.5 ms (PASS) |
| `cylinder-sources-lamp-hero` | pass | `gpu.horizon-skirt` | 134 | 0.33 | 0.67 | 0.67 | 0.67 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.iceberg-drift` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.lagoon-shafts` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.langmuir-foam` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.lenticular-caps` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.lunar-moonbow` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.micro-life` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.migration-flocks` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.models` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.nacreous-clouds` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.noctilucent-clouds` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.oneill-mirror-glint` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.parhelic-circle` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.post` | 134 | 0.13 | 0.23 | 0.31 | 0.31 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.prepass` | 134 | 0.08 | 0.16 | 0.36 | 0.37 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.reflections` | 134 | 0.00 | 0.05 | 0.14 | 0.14 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.resolve` | 134 | 0.35 | 0.67 | 0.71 | 0.72 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.river-rapids` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.salt-mirage` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.sand-devils` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.scene-copy` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.sea-phosphor` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.sea-smoke` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.shadows` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.signal-cairns` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.sky-delighters` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.sky-living-artefact` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.sky-rainbow` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.summit-alpenglow` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.sun-glitter` | 134 | 0.63 | 1.46 | 1.48 | 1.48 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.sun-pillars` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.surfaces` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.tangent-halo` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.tonemap` | 10 | 0.06 | 0.39 | 0.39 | 0.39 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.trees` | 134 | 0.05 | 0.13 | 0.14 | 0.14 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.twilight-arch` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.underground-caves` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.upper-sprites` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.valley-mist` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.volcanic-embers` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.water-caustics` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.weather` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.weather-terminator` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `gpu.world-markings` | 134 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-hero` | pass | `render.encode` | 578 | 1.20 | 3.10 | 16.83 | 78.51 | — |
| `cylinder-sources-lamp-hero` | pass | `render.read` | 578 | 0.03 | 0.05 | 0.05 | 0.12 | — |
| `cylinder-sources-lamp-hero` | pass | `render.submit` | 578 | 0.03 | 0.05 | 0.07 | 0.09 | — |
| `cylinder-sources-lamp-hero` | pass | `render.uniforms` | 578 | 0.07 | 0.17 | 0.46 | 1.25 | — |
| `cylinder-sources-lamp-laptop` | thread | `gpu.frame` | 147 | 1.23 | 2.35 | 2.85 | 2.94 | — |
| `cylinder-sources-lamp-laptop` | thread | `render.frame` | 589 | 0.68 | 1.67 | 9.72 | 21.69 | — |
| `cylinder-sources-lamp-laptop` | thread | `render.interval` | 587 | 16.67 | 17.84 | 33.34 | 33.34 | — |
| `cylinder-sources-lamp-laptop` | thread | `sim.tick` | 659 | 0.15 | 0.39 | 1.51 | 47.91 | — |
| `cylinder-sources-lamp-laptop` | thread | `ui.update` | 21 | 0.10 | 0.88 | 0.88 | 0.88 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.airglow-limb` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.alpine-spindrift` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.ambient` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.anticrepuscular-rays` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.arch-earthshine` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.arch-optics` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.artifacts` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.atmo-hifi-apply` | 136 | 0.07 | 0.16 | 0.18 | 0.18 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.atmosphere-hifi` | 136 | 0.03 | 0.06 | 0.07 | 0.07 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.axial-beams` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.banner-clouds` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.blossom-drift` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.brash-ice` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.building` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.caldera-glow` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.canopy-mist` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.canyon-shimmer` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.caves-lighting` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.cirrus-wisps` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.cliff-spray` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.cloud-glory` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.cloud-virga` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.clouds` | 136 | 0.20 | 0.38 | 0.39 | 0.39 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.coastal-surf` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.contact-shadows` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.craft` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.cylinder-cityglow` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.diamond-dust` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.digging` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.dune-saltation` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.echo-stones` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.ecology` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.endcap-veil` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.fauna` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.fog-bow` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.galactic-band` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.gegenschein` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.geothermal-plumes` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.glacier-calving` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.gorge-spraybows` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.green-flash` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.groundcover` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.habitat-lights` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.halo-sundogs` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.hifi-sky` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | 0.5 ms (PASS) |
| `cylinder-sources-lamp-laptop` | pass | `gpu.horizon-skirt` | 136 | 0.20 | 0.39 | 0.66 | 0.66 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.iceberg-drift` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.lagoon-shafts` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.langmuir-foam` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.lenticular-caps` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.lunar-moonbow` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.micro-life` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.migration-flocks` | 136 | 0.17 | 0.35 | 0.37 | 0.37 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.models` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.nacreous-clouds` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.noctilucent-clouds` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.oneill-mirror-glint` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.parhelic-circle` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.post` | 136 | 0.12 | 0.23 | 0.24 | 0.24 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.prepass` | 136 | 0.04 | 0.09 | 0.36 | 0.36 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.reflections` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.resolve` | 136 | 0.32 | 0.67 | 0.68 | 0.68 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.river-rapids` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.salt-mirage` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.sand-devils` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.scene-copy` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.sea-phosphor` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.sea-smoke` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.shadows` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.signal-cairns` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.sky-delighters` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.sky-living-artefact` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.sky-rainbow` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.summit-alpenglow` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.sun-glitter` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.sun-pillars` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.surfaces` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.tangent-halo` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.tonemap` | 11 | 0.11 | 0.62 | 0.63 | 0.63 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.trees` | 136 | 0.04 | 0.13 | 0.51 | 0.51 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.twilight-arch` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.underground-caves` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.upper-sprites` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.valley-mist` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.volcanic-embers` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.water-caustics` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.weather` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.weather-terminator` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `gpu.world-markings` | 136 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-lamp-laptop` | pass | `render.encode` | 589 | 0.58 | 1.41 | 9.72 | 21.47 | — |
| `cylinder-sources-lamp-laptop` | pass | `render.read` | 589 | 0.03 | 0.05 | 0.05 | 0.15 | — |
| `cylinder-sources-lamp-laptop` | pass | `render.submit` | 589 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `cylinder-sources-lamp-laptop` | pass | `render.uniforms` | 589 | 0.08 | 0.17 | 0.41 | 1.62 | — |
| `cylinder-sources-banded-hero-m1` | thread | `gpu.frame` | 161 | 2.67 | 4.97 | 5.62 | 5.62 | — |
| `cylinder-sources-banded-hero-m1` | thread | `main.loaf` | 1 | 59.37 | 60.13 | 60.13 | 60.13 | — |
| `cylinder-sources-banded-hero-m1` | thread | `render.frame` | 644 | 1.58 | 2.98 | 18.12 | 44.41 | — |
| `cylinder-sources-banded-hero-m1` | thread | `render.interval` | 643 | 16.67 | 17.85 | 35.14 | 133.33 | — |
| `cylinder-sources-banded-hero-m1` | thread | `sim.tick` | 659 | 0.18 | 0.55 | 1.29 | 48.39 | — |
| `cylinder-sources-banded-hero-m1` | thread | `ui.update` | 21 | 0.12 | 0.83 | 0.83 | 0.83 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.airglow-limb` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.alpine-spindrift` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.ambient` | 150 | 0.07 | 0.12 | 0.12 | 0.12 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.anticrepuscular-rays` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.arch-earthshine` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.arch-optics` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.artifacts` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.atmosphere` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.axial-beams` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.banner-clouds` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.blossom-drift` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.brash-ice` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.building` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.caldera-glow` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.canopy-mist` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.canyon-shimmer` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.caves-lighting` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.cirrus-wisps` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.cliff-spray` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.cloud-glory` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.cloud-virga` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.clouds` | 150 | 0.25 | 0.53 | 0.60 | 0.60 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.coastal-surf` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.contact-shadows` | 150 | 0.06 | 0.09 | 0.11 | 0.11 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.craft` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.cylinder-cityglow` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.diamond-dust` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.digging` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.dune-saltation` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.echo-stones` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.ecology` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.endcap-veil` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.fauna` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.fog-bow` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.galactic-band` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.gegenschein` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.geothermal-plumes` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.glacier-calving` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.gorge-spraybows` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.green-flash` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.groundcover` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.habitat-lights` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.halo-sundogs` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.horizon-skirt` | 150 | 0.37 | 0.85 | 0.88 | 0.88 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.iceberg-drift` | 150 | 1.28 | 2.82 | 3.05 | 3.05 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.lagoon-shafts` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.langmuir-foam` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.lenticular-caps` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.lunar-moonbow` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.micro-life` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.migration-flocks` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.models` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.nacreous-clouds` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.noctilucent-clouds` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.oneill-mirror-glint` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.parhelic-circle` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.post` | 150 | 0.12 | 0.23 | 0.24 | 0.25 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.prepass` | 150 | 0.09 | 0.35 | 0.54 | 0.54 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.reflections` | 150 | 0.03 | 0.05 | 0.06 | 0.06 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.resolve` | 150 | 0.29 | 0.66 | 0.70 | 0.73 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.river-rapids` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.salt-mirage` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.sand-devils` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.scene-copy` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.sea-phosphor` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.sea-smoke` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.shadows` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.signal-cairns` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.sky` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | 0.5 ms (PASS) |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.sky-delighters` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.sky-living-artefact` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.sky-rainbow` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.summit-alpenglow` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.sun-glitter` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.sun-pillars` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.surfaces` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.tangent-halo` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.tonemap` | 11 | 0.07 | 0.61 | 0.61 | 0.61 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.trees` | 150 | 0.04 | 0.14 | 0.23 | 0.23 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.twilight-arch` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.underground-caves` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.upper-sprites` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.valley-mist` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.volcanic-embers` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.water-caustics` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.weather` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.weather-terminator` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `gpu.world-markings` | 150 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-hero-m1` | pass | `render.encode` | 644 | 1.46 | 2.79 | 16.77 | 44.29 | — |
| `cylinder-sources-banded-hero-m1` | pass | `render.read` | 644 | 0.03 | 0.05 | 0.05 | 0.12 | — |
| `cylinder-sources-banded-hero-m1` | pass | `render.submit` | 644 | 0.03 | 0.05 | 0.05 | 0.12 | — |
| `cylinder-sources-banded-hero-m1` | pass | `render.uniforms` | 644 | 0.07 | 0.25 | 0.55 | 1.22 | — |
| `cylinder-sources-banded-laptop-m1` | thread | `gpu.frame` | 161 | 1.14 | 2.01 | 2.06 | 2.06 | — |
| `cylinder-sources-banded-laptop-m1` | thread | `render.frame` | 647 | 0.58 | 1.44 | 11.36 | 48.09 | — |
| `cylinder-sources-banded-laptop-m1` | thread | `render.interval` | 645 | 16.67 | 17.85 | 34.89 | 50.00 | — |
| `cylinder-sources-banded-laptop-m1` | thread | `sim.tick` | 599 | 0.17 | 0.43 | 1.63 | 49.12 | — |
| `cylinder-sources-banded-laptop-m1` | thread | `ui.update` | 21 | 0.18 | 0.95 | 0.95 | 0.95 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.airglow-limb` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.alpine-spindrift` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.ambient` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.anticrepuscular-rays` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.arch-earthshine` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.arch-optics` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.artifacts` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.atmosphere` | 152 | 0.15 | 0.29 | 0.30 | 0.30 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.axial-beams` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.banner-clouds` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.blossom-drift` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.brash-ice` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.building` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.caldera-glow` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.canopy-mist` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.canyon-shimmer` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.caves-lighting` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.cirrus-wisps` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.cliff-spray` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.cloud-glory` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.cloud-virga` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.clouds` | 152 | 0.16 | 0.29 | 0.31 | 0.31 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.coastal-surf` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.contact-shadows` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.craft` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.cylinder-cityglow` | 151 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.diamond-dust` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.digging` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.dune-saltation` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.echo-stones` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.ecology` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.endcap-veil` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.fauna` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.fog-bow` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.galactic-band` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.gegenschein` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.geothermal-plumes` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.glacier-calving` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.gorge-spraybows` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.green-flash` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.groundcover` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.habitat-lights` | 151 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.halo-sundogs` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.horizon-skirt` | 152 | 0.23 | 0.42 | 0.53 | 0.55 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.iceberg-drift` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.lagoon-shafts` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.langmuir-foam` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.lenticular-caps` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.lunar-moonbow` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.micro-life` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.migration-flocks` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.models` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.nacreous-clouds` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.noctilucent-clouds` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.oneill-mirror-glint` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.parhelic-circle` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.post` | 152 | 0.14 | 0.23 | 0.25 | 0.25 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.prepass` | 152 | 0.04 | 0.17 | 0.44 | 0.44 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.reflections` | 152 | 0.00 | 0.03 | 0.03 | 0.03 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.resolve` | 152 | 0.36 | 0.67 | 0.67 | 0.67 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.river-rapids` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.salt-mirage` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.sand-devils` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.scene-copy` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.sea-phosphor` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.sea-smoke` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.shadows` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.signal-cairns` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.sky` | 152 | 0.00 | 0.05 | 0.11 | 0.12 | 0.5 ms (PASS) |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.sky-delighters` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.sky-living-artefact` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.sky-rainbow` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.summit-alpenglow` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.sun-glitter` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.sun-pillars` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.surfaces` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.tangent-halo` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.tonemap` | 9 | 0.05 | 0.33 | 0.34 | 0.34 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.trees` | 152 | 0.04 | 0.18 | 0.49 | 0.51 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.twilight-arch` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.underground-caves` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.upper-sprites` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.valley-mist` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.volcanic-embers` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.water-caustics` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.weather` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.weather-terminator` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `gpu.world-markings` | 152 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `render.encode` | 647 | 0.49 | 1.24 | 10.52 | 47.65 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `render.read` | 647 | 0.01 | 0.05 | 0.05 | 0.11 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `render.submit` | 647 | 0.03 | 0.05 | 0.05 | 0.06 | — |
| `cylinder-sources-banded-laptop-m1` | pass | `render.uniforms` | 647 | 0.07 | 0.19 | 0.48 | 1.12 | — |

## Full-resolution screenshots

### open-ref-first-light-off — Open ring reference view ref-first-light: Reference view: open edge, star low behind you, arch climbing out of the haze., flag off (before)

![open-ref-first-light-off](2026-12-11-cylinder-light-sources-shader/open-ref-first-light-off.jpg)

### open-ref-first-light-on — Open ring reference view ref-first-light: Reference view: open edge, star low behind you, arch climbing out of the haze., flag on (after)

![open-ref-first-light-on](2026-12-11-cylinder-light-sources-shader/open-ref-first-light-on.jpg)

### open-ref-from-the-ridge-off — Open ring reference view ref-from-the-ridge: Reference view: ~1 km up over a valley and water, distant ridges fading to blue., flag off (before)

![open-ref-from-the-ridge-off](2026-12-11-cylinder-light-sources-shader/open-ref-from-the-ridge-off.jpg)

### open-ref-from-the-ridge-on — Open ring reference view ref-from-the-ridge: Reference view: ~1 km up over a valley and water, distant ridges fading to blue., flag on (after)

![open-ref-from-the-ridge-on](2026-12-11-cylinder-light-sources-shader/open-ref-from-the-ridge-on.jpg)

### open-ref-high-day-off — Open ring reference view ref-high-day: Reference view: noon on open downs, cumulus decks and cloud shadows crossing the land., flag off (before)

![open-ref-high-day-off](2026-12-11-cylinder-light-sources-shader/open-ref-high-day-off.jpg)

### open-ref-high-day-on — Open ring reference view ref-high-day: Reference view: noon on open downs, cumulus decks and cloud shadows crossing the land., flag on (after)

![open-ref-high-day-on](2026-12-11-cylinder-light-sources-shader/open-ref-high-day-on.jpg)

### open-ref-into-the-ground-off — Open ring reference view ref-into-the-ground: Reference view: valley approach facing a steep rocky mountain wall with digging active., flag off (before)

![open-ref-into-the-ground-off](2026-12-11-cylinder-light-sources-shader/open-ref-into-the-ground-off.jpg)

### open-ref-into-the-ground-on — Open ring reference view ref-into-the-ground: Reference view: valley approach facing a steep rocky mountain wall with digging active., flag on (after)

![open-ref-into-the-ground-on](2026-12-11-cylinder-light-sources-shader/open-ref-into-the-ground-on.jpg)

### open-ref-into-the-star-off — Open ring reference view ref-into-the-star: Reference view: same place turned round, backlit ground/hills, star low ahead., flag off (before)

![open-ref-into-the-star-off](2026-12-11-cylinder-light-sources-shader/open-ref-into-the-star-off.jpg)

### open-ref-into-the-star-on — Open ring reference view ref-into-the-star: Reference view: same place turned round, backlit ground/hills, star low ahead., flag on (after)

![open-ref-into-the-star-on](2026-12-11-cylinder-light-sources-shader/open-ref-into-the-star-on.jpg)

### open-ref-long-dusk-off — Open ring reference view ref-long-dusk: Reference view: the land in dusk shadow while the arch remains lit overhead., flag off (before)

![open-ref-long-dusk-off](2026-12-11-cylinder-light-sources-shader/open-ref-long-dusk-off.jpg)

### open-ref-long-dusk-on — Open ring reference view ref-long-dusk: Reference view: the land in dusk shadow while the arch remains lit overhead., flag on (after)

![open-ref-long-dusk-on](2026-12-11-cylinder-light-sources-shader/open-ref-long-dusk-on.jpg)

### open-ref-under-the-plate-off — Open ring reference view ref-under-the-plate: Reference view: great ring with the shadow-plate edge moving across the land., flag off (before)

![open-ref-under-the-plate-off](2026-12-11-cylinder-light-sources-shader/open-ref-under-the-plate-off.jpg)

### open-ref-under-the-plate-on — Open ring reference view ref-under-the-plate: Reference view: great ring with the shadow-plate edge moving across the land., flag on (after)

![open-ref-under-the-plate-on](2026-12-11-cylinder-light-sources-shader/open-ref-under-the-plate-on.jpg)

### open-axis-line-day-off — Open base ring (axis-line) at day, t=0.5, flag off (before)

![open-axis-line-day-off](2026-12-11-cylinder-light-sources-shader/open-axis-line-day-off.jpg)

### open-axis-line-day-on — Open base ring (axis-line) at day, t=0.5, flag on (after)

![open-axis-line-day-on](2026-12-11-cylinder-light-sources-shader/open-axis-line-day-on.jpg)

### open-axis-line-dusk-off — Open base ring (axis-line) at dusk, t=0.75, flag off (before)

![open-axis-line-dusk-off](2026-12-11-cylinder-light-sources-shader/open-axis-line-dusk-off.jpg)

### open-axis-line-dusk-on — Open base ring (axis-line) at dusk, t=0.75, flag on (after)

![open-axis-line-dusk-on](2026-12-11-cylinder-light-sources-shader/open-axis-line-dusk-on.jpg)

### open-axis-line-night-off — Open base ring (axis-line) at night, t=0, flag off (before)

![open-axis-line-night-off](2026-12-11-cylinder-light-sources-shader/open-axis-line-night-off.jpg)

### open-axis-line-night-on — Open base ring (axis-line) at night, t=0, flag on (after)

![open-axis-line-night-on](2026-12-11-cylinder-light-sources-shader/open-axis-line-night-on.jpg)

### island-three-day-off — Island Three, continuous land at day, t=0.5 (lamp at full output), flag off (before)

![island-three-day-off](2026-12-11-cylinder-light-sources-shader/island-three-day-off.jpg)

### island-three-day-on — Island Three, continuous land at day, t=0.5 (lamp at full output), flag on (after)

![island-three-day-on](2026-12-11-cylinder-light-sources-shader/island-three-day-on.jpg)

### island-three-dusk-off — Island Three, continuous land at dusk, t=0.28 (lamp rising, about 45%), flag off (before)

![island-three-dusk-off](2026-12-11-cylinder-light-sources-shader/island-three-dusk-off.jpg)

### island-three-dusk-on — Island Three, continuous land at dusk, t=0.28 (lamp rising, about 45%), flag on (after)

![island-three-dusk-on](2026-12-11-cylinder-light-sources-shader/island-three-dusk-on.jpg)

### island-three-night-off — Island Three, continuous land at night, t=0.9 (lamp off), flag off (before)

![island-three-night-off](2026-12-11-cylinder-light-sources-shader/island-three-night-off.jpg)

### island-three-night-on — Island Three, continuous land at night, t=0.9 (lamp off), flag on (after)

![island-three-night-on](2026-12-11-cylinder-light-sources-shader/island-three-night-on.jpg)

### island-three-banded-day-off — Island Three, three window strips at day, t=0.5 (mirrors open, beams square on), flag off (before)

![island-three-banded-day-off](2026-12-11-cylinder-light-sources-shader/island-three-banded-day-off.jpg)

### island-three-banded-day-on — Island Three, three window strips at day, t=0.5 (mirrors open, beams square on), flag on (after)

![island-three-banded-day-on](2026-12-11-cylinder-light-sources-shader/island-three-banded-day-on.jpg)

### island-three-banded-dusk-off — Island Three, three window strips at dusk, t=0.72 (mirrors closing at full tilt), flag off (before)

![island-three-banded-dusk-off](2026-12-11-cylinder-light-sources-shader/island-three-banded-dusk-off.jpg)

### island-three-banded-dusk-on — Island Three, three window strips at dusk, t=0.72 (mirrors closing at full tilt), flag on (after)

![island-three-banded-dusk-on](2026-12-11-cylinder-light-sources-shader/island-three-banded-dusk-on.jpg)

### island-three-banded-night-off — Island Three, three window strips at night, t=0.9 (mirrors shut), flag off (before)

![island-three-banded-night-off](2026-12-11-cylinder-light-sources-shader/island-three-banded-night-off.jpg)

### island-three-banded-night-on — Island Three, three window strips at night, t=0.9 (mirrors shut), flag on (after)

![island-three-banded-night-on](2026-12-11-cylinder-light-sources-shader/island-three-banded-night-on.jpg)

### rama-day-off — Three-strip cylinder (R = 8 km) at day, t=0.5 (lamp at full output), flag off (before)

![rama-day-off](2026-12-11-cylinder-light-sources-shader/rama-day-off.jpg)

### rama-day-on — Three-strip cylinder (R = 8 km) at day, t=0.5 (lamp at full output), flag on (after)

![rama-day-on](2026-12-11-cylinder-light-sources-shader/rama-day-on.jpg)

### rama-dusk-off — Three-strip cylinder (R = 8 km) at dusk, t=0.28 (lamp rising, about 45%), flag off (before)

![rama-dusk-off](2026-12-11-cylinder-light-sources-shader/rama-dusk-off.jpg)

### rama-dusk-on — Three-strip cylinder (R = 8 km) at dusk, t=0.28 (lamp rising, about 45%), flag on (after)

![rama-dusk-on](2026-12-11-cylinder-light-sources-shader/rama-dusk-on.jpg)

### rama-night-off — Three-strip cylinder (R = 8 km) at night, t=0.9 (lamp off), flag off (before)

![rama-night-off](2026-12-11-cylinder-light-sources-shader/rama-night-off.jpg)

### rama-night-on — Three-strip cylinder (R = 8 km) at night, t=0.9 (lamp off), flag on (after)

![rama-night-on](2026-12-11-cylinder-light-sources-shader/rama-night-on.jpg)

### topopolis-day-off — Topopolis at day, t=0.5 (lamp at full output), flag off (before)

![topopolis-day-off](2026-12-11-cylinder-light-sources-shader/topopolis-day-off.jpg)

### topopolis-day-on — Topopolis at day, t=0.5 (lamp at full output), flag on (after)

![topopolis-day-on](2026-12-11-cylinder-light-sources-shader/topopolis-day-on.jpg)

### topopolis-dusk-off — Topopolis at dusk, t=0.28 (lamp rising, about 45%), flag off (before)

![topopolis-dusk-off](2026-12-11-cylinder-light-sources-shader/topopolis-dusk-off.jpg)

### topopolis-dusk-on — Topopolis at dusk, t=0.28 (lamp rising, about 45%), flag on (after)

![topopolis-dusk-on](2026-12-11-cylinder-light-sources-shader/topopolis-dusk-on.jpg)

### topopolis-night-off — Topopolis at night, t=0.9 (lamp off), flag off (before)

![topopolis-night-off](2026-12-11-cylinder-light-sources-shader/topopolis-night-off.jpg)

### topopolis-night-on — Topopolis at night, t=0.9 (lamp off), flag on (after)

![topopolis-night-on](2026-12-11-cylinder-light-sources-shader/topopolis-night-on.jpg)
