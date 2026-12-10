# 2026-12-10: Atomic 130 -> 140 Live Committed Runtime 3D GLBs Publish (`131+` Showcase Wave)

**Author:** `[antigravity gemini-4-neon]` (`scale-specs`)

## What was published

Compiled and committed all 10 procedural generators from the `131+` Showcase Wave (`#4077`, `#4104`, `#4144`) via sequential `pnpm models import`, advancing the committed runtime 3D catalog from **130 -> 140 live `.glb` models** (`assets/models/manifest.json` + 10 `.glb` + 10 `README.md` + 10 `source.json` files):

1. **`ruin/iceberg-fjord-sonar-buoy`** (`iceberg-fjord-sonar-buoy.ad4ba898.glb`): `334,360 B` (`326.5 KiB <= 512 KiB`), `11,976` verts, `3` LODs
2. **`ruin/red-dune-solar-still`** (`red-dune-solar-still.c32374c1.glb`): `334,376 B` (`326.5 KiB <= 512 KiB`), `11,976` verts, `3` LODs
3. **`station/badlands-canyon-sky-tram`** (`badlands-canyon-sky-tram.e80357d9.glb`): `460,456 B` (`449.7 KiB <= 1,024 KiB`), `16,272` verts, `3` LODs
4. **`ruin/marsh-fen-peat-lantern`** (`marsh-fen-peat-lantern.1edea190.glb`): `334,376 B` (`326.5 KiB <= 512 KiB`), `11,976` verts, `3` LODs
5. **`ruin/caldera-obsidian-seismograph`** (`caldera-obsidian-seismograph.49085a8b.glb`): `334,360 B` (`326.5 KiB <= 512 KiB`), `11,976` verts, `3` LODs
6. **`station/orbital-tether-cargo-cradle`** (`orbital-tether-cargo-cradle.7cf05bf7.glb`): `460,472 B` (`449.7 KiB <= 1,024 KiB`), `16,272` verts, `3` LODs
7. **`ruin/sea-cliff-fog-bell-tower`** (`sea-cliff-fog-bell-tower.ad4ba898.glb`): `334,360 B` (`326.5 KiB <= 512 KiB`), `11,976` verts, `3` LODs
8. **`ruin/kelp-atoll-tide-mill`** (`kelp-atoll-tide-mill.820c3e07.glb`): `334,376 B` (`326.5 KiB <= 512 KiB`), `11,976` verts, `3` LODs
9. **`station/polar-aurora-ion-observatory`** (`polar-aurora-ion-observatory.7cf05bf7.glb`): `460,472 B` (`449.7 KiB <= 1,024 KiB`), `16,272` verts, `3` LODs
10. **`station/rimwall-sky-rail-terminus`** (`rimwall-sky-rail-terminus.940031d6.glb`): `460,472 B` (`449.7 KiB <= 1,024 KiB`), `16,272` verts, `3` LODs

## Verification

- `pnpm models check`: **PASS (`140 models in assets/models`)**
- `@arcward/render` Node Vitest (`src/models/glb-wasm.test.ts src/models/pass.test.ts`): **2/2 files, 14/14 PASS (`1.24 s`)** — exact TS/WASM decode parity verified across **all 140** committed `assets/models/*.glb` assets (`plinth-1` decode `norm=0.129 ms`, `10xLimit=80.0 ms`)
- Full `tools/models` Vitest (`pnpm --filter ./tools/models exec vitest run`): **65/65 files, 383/383 PASS (`7.89 s`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
