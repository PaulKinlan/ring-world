# 2026-12-09 — `assets-models-publish` (PR 1/2: publish `personal-ship` and 8 ruin kit models)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Task:** `docs/tasks/assets-models-publish.md` (Wave 16, M2)  
**Issue:** #1115 (`Refs #1115` — PR 1/2; keeps `#1115` open for PR 2/2 publishing `craft/flycycle` once upstream Draft PR #1126 merges)  
**Branch:** `antigravity/feat-1115-assets-models-publish`

## What changed

Ran `pnpm models import` on the committed procedural generators (`tools/models/generate/personal-ship.ts` and `tools/models/generate/ruins/index.ts` across two contrasting builder cultures: seed `1` masonry blocks / parabolic arch / 8-sided tower and seed `9` cast lifts / triple glyph bands / round arch / 12-sided tower) and updated `assets/models/manifest.json`:

| Model ID | Kind | Runtime file | Bytes | Vertices | LOD triangles (0 / 1 / 2) |
| --- | --- | --- | ---: | ---: | --- |
| `craft/personal-ship` | `craft` | `craft/personal-ship/personal-ship.2e637171.glb` | 116,804 | 3,184 | 2,852 / 2,852 / 800 |
| `ruin/arch-1` | `ruin` | `ruin/arch-1/arch-1.ba1f3346.glb` | 156,592 | 5,194 | 2,244 / 2,244 / 600 |
| `ruin/arch-9` | `ruin` | `ruin/arch-9/arch-9.23e350de.glb` | 144,832 | 4,770 | 2,112 / 2,112 / 600 |
| `ruin/plinth-1` | `ruin` | `ruin/plinth-1/plinth-1.dd1ddf4e.glb` | 285,044 | 9,882 | 4,144 / 3,000 / 600 |
| `ruin/plinth-9` | `ruin` | `ruin/plinth-9/plinth-9.537c4100.glb` | 149,732 | 4,954 | 2,152 / 2,152 / 600 |
| `ruin/tower-1` | `ruin` | `ruin/tower-1/tower-1.f13a38d0.glb` | 235,248 | 7,974 | 3,476 / 3,000 / 600 |
| `ruin/tower-9` | `ruin` | `ruin/tower-9/tower-9.187dfd07.glb` | 241,844 | 8,194 | 3,696 / 3,000 / 600 |
| `ruin/wall-1` | `ruin` | `ruin/wall-1/wall-1.a27d27e2.glb` | 202,264 | 6,699 | 3,080 / 3,000 / 600 |
| `ruin/wall-9` | `ruin` | `ruin/wall-9/wall-9.bb49b19c.glb` | 261,788 | 8,877 | 4,288 / 3,000 / 600 |

- **Total `.glb` payload:** `1,794,148 B` (`1.71 MiB`); total `assets/models/` directory: `1,824 KiB` (`1.78 MiB`) vs `< 4 MiB` task budget (**2.2× under budget**, leaving `> 2.2 MiB` headroom for `craft/flycycle` in PR 2/2).
- Every model directory includes its generated `SOURCE.md` recording `Id`, `Kind`, `Source`, `Licence`, `Materials`, `File`, and exact `Command` (AGENTS.md Rule 5).

## Verification

- `pnpm models check`: PASS (`9 models`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models`)
- `pnpm --filter @arcward/tool-check test`: **4/4 files, 32/32 tests PASS** (`366 ms`)
- `pnpm --filter @arcward/tool-models test`: **5/5 files, 97/97 tests PASS** (`4.86 s`)
- Runtime decode check via `@arcward/render` `readModelGlb(...)`: **9/9 `.glb` files decoded cleanly** with exact 3-LOD triangle counts matching `manifest.json`.
