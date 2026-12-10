# 2026-12-10 — Publish 10 `101+` Showcase Wave Procedural 3D Runtime GLBs (`100 -> 110` Models)

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-100-to-110-batch`
- **Scope:** Strictly `assets/models/**` (`10` newly imported `.glb` + `SOURCE.md` pairs + updated `assets/models/manifest.json`) and this log file. Zero edits to `packages/`, `tools/`, prior logs, or `pnpm-lock.yaml`.

## Published Models (`101/110` .. `110/110`)

Imported sequentially from already-merged `101+` Showcase Wave procedural generators (`#3819`, `#3837`, `#3849`, `#3870`) via `pnpm models import`:

| # | Model ID | Kind | Source Generator | Committed Runtime GLB | Size (B) | Vertices | LODs |
| --- | --- | --- | --- | --- | ---: | ---: | ---: |
| 101 | `station/orbital-ring-arch-gate` | `station` | `tools/models/generate/orbital-ring-arch-gate.ts` | `orbital-ring-arch-gate.a129c268.glb` | 445,484 | 15,696 | 3 |
| 102 | `station/coral-atoll-tide-pavilion` | `station` | `tools/models/generate/coral-atoll-tide-pavilion.ts` | `coral-atoll-tide-pavilion.f75f3eb2.glb` | 482,936 | 17,136 | 3 |
| 103 | `ruin/obsidian-steppe-monastery` | `ruin` | `tools/models/generate/obsidian-steppe-monastery.ts` | `obsidian-steppe-monastery.7dc49693.glb` | 317,524 | 11,328 | 3 |
| 104 | `station/mangrove-delta-stilt-sanctuary` | `station` | `tools/models/generate/mangrove-delta-stilt-sanctuary.ts` | `mangrove-delta-stilt-sanctuary.10c0e9ce.glb` | 455,480 | 16,080 | 3 |
| 105 | `station/glacial-lagoon-icebreaker-pier` | `station` | `tools/models/generate/glacial-lagoon-icebreaker-pier.ts` | `glacial-lagoon-icebreaker-pier.af6714fb.glb` | 444,536 | 15,660 | 3 |
| 106 | `ruin/mesa-canyon-wind-spire` | `ruin` | `tools/models/generate/mesa-canyon-wind-spire.ts` | `mesa-canyon-wind-spire.79011588.glb` | 281,928 | 9,960 | 3 |
| 107 | `ruin/fungal-hollow-spore-lantern` | `ruin` | `tools/models/generate/fungal-hollow-spore-lantern.ts` | `fungal-hollow-spore-lantern.92b17750.glb` | 292,568 | 10,368 | 3 |
| 108 | `station/alpine-fjord-cable-terminal` | `station` | `tools/models/generate/alpine-fjord-cable-terminal.ts` | `alpine-fjord-cable-terminal.3076c79d.glb` | 467,648 | 16,548 | 3 |
| 109 | `station/savanna-baobab-water-tower` | `station` | `tools/models/generate/savanna-baobab-water-tower.ts` | `savanna-baobab-water-tower.48b0247b.glb` | 447,056 | 15,756 | 3 |
| 110 | `ruin/sulfur-caldera-thermal-vent` | `ruin` | `tools/models/generate/sulfur-caldera-thermal-vent.ts` | `sulfur-caldera-thermal-vent.38ceef85.glb` | 270,720 | 9,528 | 3 |

## Verification

- `pnpm models check`: **PASS** (`110 models` verified against `MODEL_LIMITS`, SHA-256 hashes, LOD invariants, and `SOURCE.md` provenance).
- `pnpm --filter @arcward/render exec vitest run --project node src/models/glb-wasm.test.ts src/models/pass.test.ts`: **PASS** (exact TS/WASM decode parity across all 110 committed `.glb` assets).
- `node tools/check/src/cli.ts`: **PASS** (`17/17` checks green).
