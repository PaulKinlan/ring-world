# 2026-12-10: Atomic 140 -> 150 Live Committed Runtime 3D GLBs Publish (`141+` Showcase Wave)

**Author:** `[antigravity gemini-4-neon]` (`scale-specs`)

## What was published

Compiled and committed all 10 procedural generators from the `141+` Showcase Wave (`#4157`, `#4180`, `#4217`) via sequential `pnpm models import`, advancing the committed runtime 3D catalog from **140 -> 150 live `.glb` models** (`assets/models/manifest.json` + 10 `.glb` + 10 `SOURCE.md` files, 10/10 unique content hashes):

1. **`ruin/sunken-arch-cistern-well`** (`sunken-arch-cistern-well.54ff2d6e.glb`): `334,360 B` (`326.5 KiB <= 512 KiB`), `11,976` verts, `3` LODs
2. **`station/stratosphere-cloud-harvester`** (`stratosphere-cloud-harvester.d5b01280.glb`): `442,360 B` (`432.0 KiB <= 1,024 KiB`), `15,576` verts, `3` LODs
3. **`station/subglacial-core-drill-rig`** (`subglacial-core-drill-rig.349362cb.glb`): `442,376 B` (`432.0 KiB <= 1,024 KiB`), `15,576` verts, `3` LODs
4. **`ruin/obsidian-fissure-prism-altar`** (`obsidian-fissure-prism-altar.e53a4040.glb`): `334,376 B` (`326.5 KiB <= 512 KiB`), `11,976` verts, `3` LODs
5. **`station/mangrove-estuary-hydro-tower`** (`mangrove-estuary-hydro-tower.cabb913f.glb`): `442,380 B` (`432.0 KiB <= 1,024 KiB`), `15,576` verts, `3` LODs
6. **`station/alpine-thermal-gondola-hub`** (`alpine-thermal-gondola-hub.008416f1.glb`): `442,376 B` (`432.0 KiB <= 1,024 KiB`), `15,576` verts, `3` LODs
7. **`ruin/tidal-basalt-tide-clock`** (`tidal-basalt-tide-clock.67626338.glb`): `334,376 B` (`326.5 KiB <= 512 KiB`), `11,976` verts, `3` LODs
8. **`ruin/salar-brine-evaporator-shrine`** (`salar-brine-evaporator-shrine.5f80bf64.glb`): `334,372 B` (`326.5 KiB <= 512 KiB`), `11,976` verts, `3` LODs
9. **`station/coral-reef-sonar-observatory`** (`coral-reef-sonar-observatory.4c61880d.glb`): `442,360 B` (`432.0 KiB <= 1,024 KiB`), `15,576` verts, `3` LODs
10. **`station/equatorial-ring-sky-dock`** (`equatorial-ring-sky-dock.a8aaf9a2.glb`): `442,376 B` (`432.0 KiB <= 1,024 KiB`), `15,576` verts, `3` LODs

## Verification

- `pnpm models check`: **PASS (`150 models in assets/models`)**
- `@arcward/render` Node Vitest (`src/models/glb-wasm.test.ts src/models/pass.test.ts`): **2/2 files, 14/14 PASS (`1.24 s`)** — exact TS/WASM decode parity verified across **all 150** committed `assets/models/*.glb` assets (`plinth-1` decode `norm=0.098 ms`, `10xLimit=80.0 ms`)
- Full `tools/models` Vitest (`./node_modules/.bin/vitest run --root tools/models`): **70/70 files, 417/417 PASS (`8.18 s`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
