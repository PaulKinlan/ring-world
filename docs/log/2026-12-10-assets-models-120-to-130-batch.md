# 2026-12-10 — Atomic `120 -> 130` Live Committed Runtime 3D GLBs Publish (`121+` Showcase Wave)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-120-to-130-batch`
- **Scope:** Strictly `assets/models/**` (`10` `.glb` + `10` `SOURCE.md` + updated `assets/models/manifest.json`) + this log file (zero edits to `tools/`, `packages/`, `apps/`, prior logs, or `pnpm-lock.yaml`).

## What was published

Sequentially imported all 10 `121+` Showcase Wave biome landmark generators landed on `main` (`#3998`, `#4018`, `#4046`) via `pnpm models import`, expanding the live committed runtime 3D model catalog from **120 -> 130 models**:

| # | Model ID | Kind | Output File | GLB Size | Verts | LODs |
| --- | --- | --- | --- | --- | --- | --- |
| 121 | `ruin/desert-oasis-qanat-wellhouse` | `ruin` | `desert-oasis-qanat-wellhouse.f92d4afa.glb` | `334,376 B` | `11,976` | `3` |
| 122 | `station/basalt-archipelago-wave-organ` | `station` | `basalt-archipelago-wave-organ.4c6cef24.glb` | `466,712 B` | `16,512` | `3` |
| 123 | `station/tundra-permafrost-seed-vault` | `station` | `tundra-permafrost-seed-vault.ce4c52ee.glb` | `455,480 B` | `16,080` | `3` |
| 124 | `ruin/karst-limestone-echo-spire` | `ruin` | `karst-limestone-echo-spire.49085a8b.glb` | `334,360 B` | `11,976` | `3` |
| 125 | `station/steppe-windbreak-caravan-beacon` | `station` | `steppe-windbreak-caravan-beacon.08a42f85.glb` | `460,460 B` | `16,272` | `3` |
| 126 | `station/coral-lagoon-kelp-harvester` | `station` | `coral-lagoon-kelp-harvester.5e4691e3.glb` | `472,952 B` | `16,752` | `3` |
| 127 | `ruin/geyser-basin-steam-condenser` | `ruin` | `geyser-basin-steam-condenser.820c3e07.glb` | `334,376 B` | `11,976` | `3` |
| 128 | `ruin/savanna-acacia-lookout-mast` | `ruin` | `savanna-acacia-lookout-mast.fdfd0a3c.glb` | `334,360 B` | `11,976` | `3` |
| 129 | `station/cloud-canopy-aerostat-mooring` | `station` | `cloud-canopy-aerostat-mooring.58561816.glb` | `460,472 B` | `16,272` | `3` |
| 130 | `station/zenith-arch-chronometer-dome` | `station` | `zenith-arch-chronometer-dome.38467676.glb` | `460,456 B` | `16,272` | `3` |

## Checks Run

- `pnpm models check`: **PASS (`130 models`)**
- `pnpm --filter @arcward/render exec vitest run --project node src/models/glb-wasm.test.ts src/models/pass.test.ts`: **2/2 files, 14/14 PASS** (byte-exact TS/WASM decode parity across ALL `130` committed `.glb`s; `plinth-1` decode `0.071 ms` vs `80.0 ms` 10x limit)
- `pnpm --filter ./tools/models test`: **61/61 files, 357/357 PASS (`7.45 s`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
