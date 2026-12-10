# 2026-12-09 — Publish `station/transit-portal` & `ruin/lore-obelisk` GLBs into `assets/models/`

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-portal-and-obelisk`
- **Scope:** Strictly additive asset publish in `assets/models/` + session log (zero edits to `packages/core`, `packages/render/src/models/`, `tools/models/`, or `pnpm-lock.yaml`).

## What was published

Published the two procedural hero landmark generators merged in PR #2485 (`tools/models/generate/transit-portal.ts` and `tools/models/generate/lore-obelisk.ts`) through the official `pnpm models import` pipeline:

| Model Id | Kind | File | Size | Vertices | LOD Triangles | Source |
| --- | --- | --- | ---: | ---: | --- | --- |
| `station/transit-portal` | `station` | `station/transit-portal/transit-portal.b12813fa.glb` | `260,692 B` | `7,552` | `[7016, 5000, 1000]` | `tools/models/generate/transit-portal.ts` |
| `ruin/lore-obelisk` | `ruin` | `ruin/lore-obelisk/lore-obelisk.23453070.glb` | `204,088 B` | `6,439` | `[4428, 3000, 600]` | `tools/models/generate/lore-obelisk.ts` |

- Generated `assets/models/station/transit-portal/SOURCE.md` and `assets/models/ruin/lore-obelisk/SOURCE.md` recording `Id`, `Kind`, `Source`, `Licence`, `Materials`, `File`, and exact `Command` per Rule 5.
- Regenerated `assets/models/manifest.json` cleanly via `pnpm models import` (12 total committed models).

## Verification
- `pnpm models check`: PASS (`12` models in `assets/models`)
- `node tools/check/src/cli.ts`: PASS (`14/14` repo checks including `models` & `content-manifest`)
- `pnpm --filter @arcward/tool-models test`: PASS (`7/7` files, `117/117` tests)
- `pnpm --filter @arcward/render exec vitest run --project node src/models/glb-wasm.test.ts src/models/pass.test.ts`: PASS (WASM & TS GLB decoders verified byte-matching on all 12 committed GLBs including both new hero landmarks)
