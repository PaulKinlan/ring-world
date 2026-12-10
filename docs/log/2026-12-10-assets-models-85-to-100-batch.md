# 2026-12-10 — Publish 15 M3–M6 Procedural 3D Runtime GLBs (`85 -> 100` Models)

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-85-to-100-batch`
- **Scope:** Strictly `assets/models/**` (`15` newly imported `.glb` + `SOURCE.md` pairs + updated `assets/models/manifest.json`) and this log file. Zero edits to `packages/`, `tools/`, or `pnpm-lock.yaml`.

## Published Models (`86/100` .. `100/100`)

Imported sequentially from already-merged procedural generators (`#3583`, `#3598`, `#3645`, `#3670`, `#3690`, `#3721`, `#3747`) via `pnpm models import`:

| # | Model ID | Kind | Source Generator | Committed Runtime GLB | Size (B) | Vertices | LODs |
| --- | --- | --- | --- | --- | ---: | ---: | ---: |
| 86 | `station/desert-wind-cistern` | `station` | `tools/models/generate/desert-wind-cistern.ts` | `desert-wind-cistern.99800e53.glb` | 495,416 | 17,616 | 3 |
| 87 | `ruin/orbital-jump-pylon` | `ruin` | `tools/models/generate/orbital-jump-pylon.ts` | `orbital-jump-pylon.07a76d3f.glb` | 353,404 | 12,708 | 3 |
| 88 | `station/basalt-geyser-bathhouse` | `station` | `tools/models/generate/basalt-geyser-bathhouse.ts` | `basalt-geyser-bathhouse.75d32374.glb` | 486,980 | 17,292 | 3 |
| 89 | `ruin/archlight-sundial-obelisk` | `ruin` | `tools/models/generate/archlight-sundial-obelisk.ts` | `archlight-sundial-obelisk.e23ebd0d.glb` | 328,444 | 11,748 | 3 |
| 90 | `station/glacier-ice-observatory` | `station` | `tools/models/generate/glacier-ice-observatory.ts` | `glacier-ice-observatory.643ba10a.glb` | 484,172 | 17,184 | 3 |
| 91 | `ruin/karst-cenote-sanctuary` | `ruin` | `tools/models/generate/karst-cenote-sanctuary.ts` | `karst-cenote-sanctuary.0f93922a.glb` | 388,664 | 14,064 | 3 |
| 92 | `station/cloud-forest-skybridge` | `station` | `tools/models/generate/cloud-forest-skybridge.ts` | `cloud-forest-skybridge.e2e37a6b.glb` | 445,808 | 15,708 | 3 |
| 93 | `ruin/salt-flat-mirror-array` | `ruin` | `tools/models/generate/salt-flat-mirror-array.ts` | `salt-flat-mirror-array.0bee8fa1.glb` | 292,868 | 10,380 | 3 |
| 94 | `station/sea-stack-lighthouse` | `station` | `tools/models/generate/sea-stack-lighthouse.ts` | `sea-stack-lighthouse.c6081576.glb` | 504,776 | 17,976 | 3 |
| 95 | `ruin/tundra-aurora-relay` | `ruin` | `tools/models/generate/tundra-aurora-relay.ts` | `tundra-aurora-relay.3f06d50f.glb` | 320,640 | 11,448 | 3 |
| 96 | `station/oasis-palm-caravanserai` | `station` | `tools/models/generate/oasis-palm-caravanserai.ts` | `oasis-palm-caravanserai.195f5bd3.glb` | 526,616 | 18,816 | 3 |
| 97 | `ruin/volcanic-forge-monolith` | `ruin` | `tools/models/generate/volcanic-forge-monolith.ts` | `volcanic-forge-monolith.afa3895b.glb` | 267,600 | 9,408 | 3 |
| 98 | `station/bioluminescent-fjord-beacon` | `station` | `tools/models/generate/bioluminescent-fjord-beacon.ts` | `bioluminescent-fjord-beacon.c4c82bac.glb` | 477,320 | 16,920 | 3 |
| 99 | `station/redwood-caldera-observatory` | `station` | `tools/models/generate/redwood-caldera-observatory.ts` | `redwood-caldera-observatory.9f22d47c.glb` | 464,216 | 16,416 | 3 |
| 100 | `ruin/oneill-strip-sky-pier` | `ruin` | `tools/models/generate/oneill-strip-sky-pier.ts` | `oneill-strip-sky-pier.2ec2f7d5.glb` | 316,280 | 11,280 | 3 |

## Verification

- `pnpm models check`: **PASS** (`100 models` verified against `MODEL_LIMITS`, SHA-256 hashes, LOD invariants, and `SOURCE.md` provenance).
- `pnpm --filter @arcward/render exec vitest run --project node src/models/glb-wasm.test.ts src/models/pass.test.ts`: **PASS** (`2/2` files, `13/13` tests — exact TS/WASM decode parity across all 100 committed `.glb` assets in `512ms`, `plinth-1` decode `0.061 ms` vs `80.0 ms` Rule-9 10x limit).
- `node tools/check/src/cli.ts`: **PASS** (`17/17` checks green).
