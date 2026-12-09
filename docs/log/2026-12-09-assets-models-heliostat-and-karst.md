# Session log — 2026-12-09 — `assets-models-heliostat-and-karst`

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-heliostat-and-karst`
- **Base:** `origin/main` (`fdd6c9d9`)

## What was done

Batch-published four already-merged procedural 3D generators into `assets/models/` via `pnpm models import`, expanding the committed runtime 3D model catalog from **37 -> 41** models with zero edits to `packages/core`, `tools/models/`, or `pnpm-lock.yaml`:

| Model ID | Kind | File | Bytes | Verts | LOD Tris (`0 / 1 / 2`) | Bounds (`m`) |
| --- | --- | --- | ---: | ---: | --- | --- |
| `station/mirror-heliostat` | `station` | `station/mirror-heliostat/mirror-heliostat.6123d243.glb` | 278,312 | 8,575 | `5,852 / 5,000 / 1,000` | `8.00 × 9.60 × 6.85` (`y >= 0`) |
| `station/coral-observatory` | `station` | `station/coral-observatory/coral-observatory.6f31c1f3.glb` | 384,728 | 12,308 | `8,656 / 5,000 / 1,000` | `9.08 × 10.20 × 9.94` (`y >= 0`) |
| `ruin/karst-cliff-pavilion` | `ruin` | `ruin/karst-cliff-pavilion/karst-cliff-pavilion.4c0e44c8.glb` | 175,512 | 5,441 | `3,656 / 3,000 / 600` | `7.30 × 9.80 × 8.36` (`y >= 0`) |
| `station/delta-stilted-mill` | `station` | `station/delta-stilted-mill/delta-stilted-mill.2dca71fb.glb` | 265,808 | 8,112 | `5,620 / 5,000 / 1,000` | `7.92 × 12.60 × 9.30` (`y >= 0`) |

Each model folder contains its content-hashed `.glb` beside `SOURCE.md` recording `Id`, `Kind`, `Source`, `Licence`, and exact build command (Rule 5), and `assets/models/manifest.json` was regenerated strictly by `pnpm models import`.

## Verification

- `pnpm models check`: **PASS** (`models check passed (41 models in .../assets/models)`)
- `node tools/check/src/cli.ts`: **PASS** (`16/16` checks incl. `models`, `determinism`, `layers`, `exports`, `test-hygiene`)
- `./node_modules/.bin/vitest run --root packages/render --project node src/models/glb-wasm.test.ts src/models/pass.test.ts`: **PASS** (`2/2` files, `11/11` tests in `561 ms`; `plinth-1 decode: raw=0.139 ms, norm=0.139 ms` vs `80.0 ms` 10× limit)
