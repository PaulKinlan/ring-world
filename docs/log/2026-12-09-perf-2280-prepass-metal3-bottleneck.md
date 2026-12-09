# Performance Investigation & Hardening: `PrepassPass` on Apple Metal 3 (`#2280`)

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`render-taa`)
- **Branch:** `antigravity/perf-2280-prepass-metal3-bottleneck`
- **Refs:** `#736`, `#2280`
- **Owned files changed:**
  - `packages/render/src/prepass/pass.ts`
  - `packages/render/src/prepass/pass.test.ts`
  - `docs/log/2026-12-09-perf-2280-prepass-metal3-bottleneck.md`
  *(Zero edits outside `packages/render/src/prepass/*` + this log.)*

---

## 1. Apple Metal 3 Sub-Pass & Participant Breakdown

Scoreboard v3 (`origin/antigravity/perf-2280-metal3-gpu-scoreboard-v3`, `de2b9f72`) flagged `gpu.prepass` as the `#2` hottest GPU pass in the frame (`0.438 / 0.737 ms` at `1080p low`, `0.936 / 1.157 ms` at `great 1440p high`, `0.377 / 0.623 ms` at `small 1440p high`, `1.525 / 2.177 ms` at `into-ground-flagged-1440p`).

Hardware GPU timestamp profiling was run on Apple Silicon (`vendor: apple, architecture: metal-3`, `--enable-dawn-features=disable_timestamp_query_quantization`, `gpuErrors: []`) across two focused harnesses:
- **R3 (`xray-prepass-r3.mjs`):** `2560x1440` `high` on `great` bank (`s=120, u=96`, `136` terrain tiles, `416` active tree chunks / `144` visible tiles / `8` baked variants, `25` drawn water tiles) and `ref-into-the-ground` (`ts0=974848, s=0, u=1048576, h=175`, `131` terrain tiles, `358` active tree chunks / `140` visible tiles).
- **R4 (`xray-prepass-r4.mjs`):** `2560x1440` `high` with dense level-0 `GroundCoverPass` (`56,856` drawn cells, `6,915` clumps, `227` rocks) + `TerrainPass` (`123` tiles) + `TreePass` (`403` active chunks, `132` visible tiles) + `WaterPass` (`8` tiles).

### 1A. Sub-Pass Attribution (`2560x1440` `high`, `p50` ms)

| Segment / Participant | R3 `great` bank | R3 `ref-into-ground` | R4 dense `gc`+`trees`+`terrain` | Notes |
| --- | ---: | ---: | ---: | --- |
| `clearOnly` (`normalRoughness` + `motion` + `depth`) | `0.0657` | `0.0656` | — | Fixed `prepass.opaque` clear baseline (`0.0249 ms` at `1080p`). |
| `terrainOnly` (clear + `TerrainPass.prepass`) | `0.4102` | `0.4222` | `0.3937` | **~`0.328–0.357 ms` marginal** (`#1` opaque offender). |
| `treesOpaqueOnly` (`prepare` + `prepassOpaque`) | `0.1416` (`0.0271` compute) | `0.1045` (`0.0254` compute) | — | Band 0/1 opaque trunk & canopy pass. |
| `treesFullOnly` (`prepare` + `opaque` + `fade/imp`) | `0.1897` (`0.0266` compute) | `0.2869` (`0.0264` compute) | `0.2588` (`0.0259` compute) | **~`0.124–0.221 ms` marginal** (`treesFade` spikes to `0.181 ms` on `ref-into-ground`). |
| `gcOnly` (`prepare` + `GroundCoverPass.prepass`) | — | — | `0.2463` (`0.0250` compute) | **~`0.181 ms` marginal** (`6,915` clumps + `227` rocks). |
| `waterEmptyAfterTerrain` (`terrain` + empty `waterSurface`) | `0.2510` (`water`) / `0.6605` total | `0.2880` (`water`) / `0.7259` total | — | **`0.251–0.288 ms` pure pass/clear/`depthReadOnly` load overhead** with **0** water draws! |
| `waterRealAfterTerrain` (`terrain` + `water.prepass`) | `0.3082` (`water`) / `0.7141` total | `—` (`dry` in real pass) | — | Actual river water shader draws add **`+0.057 ms`** on bank (`+0.008 ms` at `1080p low`). |
| `baseline` (combined opaque + compute + water) | `0.8183` (`0.0262 + 0.4734 + 0.3187`) | `0.643` dry (`0.6158 + 0.027`) | `0.7360` dry (`0.0505 + 0.6859`) | Matches Scoreboard v3 `0.936 ms` (`great`) / `0.377 ms` (`small`, mostly dry) / `1.525 ms` (`into-ground-flagged` w/ `226.5 MB` trees + `water` + `digging` + `models`). |

**Key Architectural Finding:**
`PrepassPass` itself contributes **`< 0.07 ms`** (the initial `normalRoughness + motion + depth` clear). Over **`90%`** of `gpu.prepass` runtime lives in two places:
1. **Participant shaders (`~0.33–0.36 ms` `TerrainPass.prepass`, `~0.17–0.22 ms` `TreePass.prepass`, `~0.18 ms` `GroundCoverPass.prepass`, plus `DiggingPass`/`ModelsPass` when flagged).**
2. **`prepass.waterSurface` pass overhead (`~0.25–0.29 ms` empty pass + `depth32float` `depthReadOnly: true` resolve/load + `r32float` `waterDepth` & `rgba8unorm` `waterSurface` stores whenever `waterDrawers > 0`, plus `~0.06 ms` water triangles).** Wet `prepass.waterSurface` alone accounts for **`~39%`** of `great` `1440p` prepass cost (and explains why mostly-dry `small 1440p high` ran at `0.377 ms` in Scoreboard v3).

### 1B. Phase Ordering ABBA Experiments (`2560x1440` `high`, `n=12` paired ABBA)

Tested all candidate Phase (a)/(b) reorderings with dense `gc` + `trees` + `terrain` live (`aT = 0.730–0.737 ms` baseline: `gc -> models -> treesOpaque -> digging -> terrain -> treesFade -> skirt`):

| Candidate Ordering | `dOpaque` (`ms`) | `dTotal` (`ms`) | Verdict |
| --- | ---: | ---: | --- |
| `treesOpaque -> gc -> terrain -> treesFade` | `+0.0043` | `+0.0045` | Reject (`+0.6%` slower) |
| `treesOpaque -> terrain -> gc -> treesFade` | `+0.0113` | `+0.0110` | Reject (`+1.5%` slower) |
| `terrain -> treesOpaque -> gc -> treesFade` | `+0.0111` | `+0.0106` | Reject (`+1.4%` slower; `#794` confirmed) |
| `terrain -> gc -> treesOpaque -> treesFade` | `+0.0130` | `+0.0123` | Reject (`+1.7%` slower) |

The existing descending foreground Phase (a) -> base Phase (b) -> discard Phase (c) -> background Phase (d) schedule (`#794`) outperformed all tested permutations on Apple Metal 3 and was preserved unchanged.

---

## 2. Changes Implemented Strictly Inside `packages/render/src/prepass/*`

1. **Omit `depthStencilAttachment` on wet->dry transition clears (`#waterClearDesc`, `pass.ts`):**
   - Added a pre-allocated `#waterClearDesc` descriptor (same `waterDepth` + `waterSurface` clear attachments, no `depthStencilAttachment`). When transitioning `waterDrawers === 0 && #waterSurfaceDirty`, `PrepassPass` no longer binds or forces a `depth32float` `depthReadOnly: true` tile load just to clear the two color attachments (`dryTransition_noWaterDepth` ABBA: `-0.0042 ms` opaque / `-0.0065 ms` total `p50`).
2. **Single-scan prepass classification with reusable scratch queues (`pass.ts`):**
   - Replaced the 5 repeated full-array scans over `ctx.passes` (Phases b, c, d, and `waterSurface`) and repeated `hasPrepassWork` getter evaluations with a single descending classification pass into 4 pre-allocated instance arrays (`#basePasses`, `#discardPasses`, `#backgroundPasses`, `#waterPasses`, drained in reverse to preserve exact ascending execution order, reset via `.length = 0` inside `finally` and `destroy()`, `0` per-frame heap allocations, preserving `#1627` 6-view cleanup).
3. **Unit tests (`pass.test.ts`):**
   - Added unit coverage verifying `#waterClearDesc` omits `depthStencilAttachment` on dry transition clear frames while clearing both color views, and confirming `hasPrepassWork` is queried once per pass per `encode()`.

---

## 3. Checks

- `pnpm exec biome check --write packages/render/src/prepass docs/log/2026-12-09-perf-2280-prepass-metal3-bottleneck.md`
- `pnpm --filter @arcward/render typecheck`
- `pnpm --filter @arcward/render exec vitest run --project node src/prepass/` (`6/6` tests PASS)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/hifi.browser.test.ts` (`4/4` tests PASS on Metal 3)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
