# 2026-12-10 — Publish 10 `111+` Showcase Wave Procedural 3D Runtime GLBs (`110 -> 120` Models)

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-110-to-120-batch`
- **Scope:** Strictly `assets/models/**` (`10` newly imported `.glb` + `SOURCE.md` pairs + updated `assets/models/manifest.json`) and this log file. Zero edits to `packages/`, `tools/`, prior logs, or `pnpm-lock.yaml`.

## Published Models (`111/120` .. `120/120`)

Imported sequentially from already-merged `111+` Showcase Wave procedural generators (`#3923`, `#3945`, `#3977`) via `pnpm models import`:

| # | Model ID | Kind | Source Generator | Committed Runtime GLB | Size (B) | Vertices | LODs |
| --- | --- | --- | --- | --- | ---: | ---: | ---: |
| 111 | `station/equatorial-space-elevator-anchor` | `station` | `tools/models/generate/equatorial-space-elevator-anchor.ts` | `equatorial-space-elevator-anchor.8cf6d0f3.glb` | 458,288 | 16,188 | 3 |
| 112 | `ruin/canyon-cliffside-wind-aqueduct` | `ruin` | `tools/models/generate/canyon-cliffside-wind-aqueduct.ts` | `canyon-cliffside-wind-aqueduct.ed30fa72.glb` | 271,656 | 9,564 | 3 |
| 113 | `station/arctic-ice-shelf-resonance-dome` | `station` | `tools/models/generate/arctic-ice-shelf-resonance-dome.ts` | `arctic-ice-shelf-resonance-dome.45126d52.glb` | 445,808 | 15,708 | 3 |
| 114 | `station/biolum-fjord-tidal-observatory` | `station` | `tools/models/generate/biolum-fjord-tidal-observatory.ts` | `biolum-fjord-tidal-observatory.1e7c11f0.glb` | 430,832 | 15,132 | 3 |
| 115 | `station/redwood-caldera-canopy-cathedral` | `station` | `tools/models/generate/redwood-caldera-canopy-cathedral.ts` | `redwood-caldera-canopy-cathedral.9da00dd7.glb` | 447,636 | 15,780 | 3 |
| 116 | `ruin/volcanic-fumarole-geothermal-forge` | `ruin` | `tools/models/generate/volcanic-fumarole-geothermal-forge.ts` | `volcanic-fumarole-geothermal-forge.815bdb13.glb` | 276,320 | 9,744 | 3 |
| 117 | `ruin/salt-flat-solar-heliostat` | `ruin` | `tools/models/generate/salt-flat-solar-heliostat.ts` | `salt-flat-solar-heliostat.97164527.glb` | 301,616 | 10,716 | 3 |
| 118 | `station/mangrove-canopy-skybridge-pylon` | `station` | `tools/models/generate/mangrove-canopy-skybridge-pylon.ts` | `mangrove-canopy-skybridge-pylon.130192c3.glb` | 443,296 | 15,612 | 3 |
| 119 | `ruin/alpine-glacier-weather-cairn` | `ruin` | `tools/models/generate/alpine-glacier-weather-cairn.ts` | `alpine-glacier-weather-cairn.81c7cb9e.glb` | 336,860 | 12,072 | 3 |
| 120 | `station/starlight-rimwall-signal-beacon` | `station` | `tools/models/generate/starlight-rimwall-signal-beacon.ts` | `starlight-rimwall-signal-beacon.a68623d2.glb` | 466,700 | 16,512 | 3 |

## Verification

- `pnpm models check`: **PASS** (`120 models` verified against `MODEL_LIMITS`, SHA-256 hashes, LOD invariants, and `SOURCE.md` provenance).
- `pnpm --filter @arcward/render exec vitest run --project node src/models/glb-wasm.test.ts src/models/pass.test.ts`: **PASS** (exact TS/WASM decode parity across all 120 committed `.glb` assets).
- `node tools/check/src/cli.ts`: **PASS** (`17/17` checks green).
