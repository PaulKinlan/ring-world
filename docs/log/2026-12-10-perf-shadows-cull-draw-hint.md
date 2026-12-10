# 2026-12-10: Shadows skip tree-cull work for reused far cascades (`CascadeFrame.drawHint`)

- **Tool / Model:** `[antigravity opus-5.5-high]` (implementation & off-GPU checks); `[antigravity gemini-flash-next]` (Metal 3 verification & 5×5 paired bench)
- **Branch:** `antigravity/perf-shadows-cull-draw-hint`
- **Issue:** `Refs #4722` (Retina structural GPU follow-ups); from the read-only `shadows/` audit on the swarm board (`#11716`)

## Problem

`CascadeShadowPart.encode` (`packages/render/src/shadows/cascade-part.ts`) called every caster's `prepareShadow` before it decided which far cascades (`i >= 2`) it would reuse from an earlier frame instead of redrawing (`#tryReuseCascade`, max age 2 frames for Cascade 2). `TreeShadowCaster.prepareShadow` (`packages/render/src/trees/shadow-caster.ts`) builds its tile/chunk list from overlap with every cascade and dispatches clear/count/prefix/scatter over all those chunks. Trees cast into Cascades 0..2 (`MAX_TREE_SHADOW_CASCADES = 3`). Cascade 2 is wide, so most plant tiles are in the list only for Cascade 2. On frames where Cascade 2 is reused (the common case while walking), that culling was thrown away.

## Change

1. `shadows/cascades.ts`: new `CascadeFrame.drawHint`, a bitmask of cascades that may be redrawn this frame. It defaults to all bits set, so callers that never touch it behave as before.
2. `shadows/cascade-part.ts`:
   - Before casters prepare, plan the far-cascade reuse set and publish `frame.drawHint = ~reusePlan`.
   - The plan is conservative. Cascade 3 is checked with the strict rule (no Cascade 2 stagger leniency), which can only reject more reuses than the final decision, so every cascade left out of the hint is certainly reused.
   - The reuse test is split into a side-effect-free `#checkReuse` and `#applyReuse`. The final post-prepare decision is unchanged and still authoritative.
   - If a caster throws in `prepareShadow` and is dropped, the caster set has changed, so no far cascade may be reused (as before). In that case the survivors are prepared again with a full hint.
3. `trees/shadow-caster.ts`:
   - A tile is culled only for `cMask & drawHint`. Tiles that only touch reused cascades contribute no chunks.
   - The per-cascade variant masks and `activeCascadeMask` are still built from the full overlap, so cascade-count trimming and reuse decisions see the full caster footprint.
   - When every overlapping cascade is reused, no compute pass is opened at all.
   - `drawShadow` refuses cascades not culled this frame (`lastCulledCascadeMask`), as a guard.
   - New telemetry: `lastCulledCascadeMask`, `lastCulledChunkCount`.

Expected effect: identical images. Drawn layers receive exactly the instances they did before, and reused layers are not redrawn. Less compute in the `gpu.shadows` segment on reuse frames. The only behaviour difference is in chunk-cap overflow (`MAX_SHADOW_CHUNKS`): with the hint, fewer chunks are spent, so more tiles fit before the cap.

## Tests

- `shadows/cascade-part.test.ts` (+2):
  - `drawHint` drops exactly the reused far cascades before casters prepare, across the stagger sequence (`1111 -> 0011 -> 0011 -> 0111 -> 1011`).
  - Over 12 walking frames, every drawn cascade was in the hint.
  - A large jump hints everything again.
  - A caster throwing on a reuse frame triggers a re-prepare with a full hint, and all cascades redraw.
- `trees/shadow-caster.test.ts` (+1), with a mock device and 5 plant tiles (1 near, 4 only in Cascade 2):
  - full hint culls `20` chunks (`activeCascadeMask = 0b111`);
  - `drawHint = 0b011` culls `4` chunks, keeps `activeCascadeMask = 0b111`, and draws nothing into Cascade 2;
  - `drawHint = 0` keeps the cascades active, opens no compute pass and draws nothing.

## Verification

### Off-GPU (passed)
- `biome check` on `shadows/` and `trees/`: clean (57 files)
- `tsc --noEmit` (`@arcward/render`): clean
- `vitest --project node --repeats 10` on `cascade-part.test.ts` + `shadow-caster.test.ts`: `2/2` files, `12/12` tests
- `vitest --project node src/shadows/ src/trees/ src/models/`: `24/24` files, `235/235` tests
- `pnpm check --browser=none --no-shared-browser`: passed

### Real Metal 3 Correctness (`7c465460a`, merged with `origin/main` `f3149dcf0`, `apple · metal-3`)
All 6 shadow & tree browser test files passed (`6/6` files, `35/35` tests):
- `src/shadows/pass.browser.test.ts`: `3/3` (`1422 ms`)
- `src/shadows/cascade-part.browser.test.ts`: `8/8` (`1667 ms`)
- `src/shadows/lit-wiring.browser.test.ts`: `3/3` (`2502 ms`)
- `src/trees/pass.browser.test.ts`: `12/12` (`2552 ms`)
- `src/shadows/contact.browser.test.ts`: `2/2` (`43 ms`)
- `src/shadows/heightfield.browser.test.ts`: `7/7` (`104 ms`)

### 5×5 Alternating Paired Metal 3 Bench — **NEUTRAL / NEGLIGIBLE WIN (NO MERGE RECOMMENDED)**

Initial scene probe (`probe_branch.json`, `7c465460a`) showed `great-noon-walk` (`1280x720`, `/r/amber-hollow`) and `macbook-great-bare-high` (`2880x1800 -> 2429x1518`, bare `/r/amber-hollow`) both report `gpu.shadows = 0.00 ms` and `gpu.trees = 0.00 ms`. We therefore ran the balanced 5×5 alternating paired benchmark (`B1 -> A1 -> A2 -> B2 -> B3 -> A3 -> A4 -> B4 -> B5 -> A5`, `--headless --duration 4`, `apple · metal-3`, `0` errors across all 20 scene runs) on:
- **`great-forest-walk`** (`low`, `/r/greenwood`, 868 trees/tile walking, `1280x720 -> 960x540`)
- **`macbook-coastal-high`** (`high`, `/r/tidewater-basin`, `2880x1800 -> 2429x1518`, active shadows + trees)

`B` = `antigravity/perf-shadows-cull-draw-hint` (`7c465460a`). `A` = `origin/main` (`dc0ebb9cc` for Pairs 1–4; `3041f3564` for Pair 5, where `dc0ebb9cc..3041f3564` touched only `packages/worldgen` + docs).

#### `great-forest-walk` (p50 ms unless noted)
| Pair | `gpu.shadows` B / A | Δ raw | `shadows` p95 B / A | `gpu.resolve` B / A | `shad / resolve` B / A | Δ norm | `gpu.frame` B / A | `render.encode` B / A |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `0.166` / `0.304` | `-45.4%` | `0.360` / `0.362` | `0.311` / `0.534` | `0.534` / `0.569` | `-6.2%` | `3.808` / `6.630` | `0.928` / `0.950` |
| 2 | `0.310` / `0.100` | `+210.0%` | `0.366` / `0.325` | `0.513` / `0.179` | `0.604` / `0.559` | `+8.2%` | `6.410` / `2.194` | `0.937` / `0.894` |
| 3 | `0.175` / `0.307` | `-43.0%` | `0.354` / `0.368` | `0.274` / `0.309` | `0.639` / `0.994` | `-35.7%` | `4.480` / `5.342` | `0.912` / `0.945` |
| 4 | `0.285` / `0.304` | `-6.3%` | `0.355` / `0.386` | `0.445` / `0.302` | `0.640` / `1.007` | `-36.4%` | `4.561` / `5.189` | `0.937` / `0.942` |
| 5 | `0.180` / `0.143` | `+25.9%` | `0.355` / `0.351` | `0.319` / `0.235` | `0.564` / `0.609` | `-7.3%` | `5.247` / `3.042` | `0.891` / `0.881` |

- Raw `gpu.shadows` p50: median `0.180` vs `0.304 ms` (`-40.79%`, `3/5` wins), mean `0.223` vs `0.232 ms` (**`-3.63%` / `-0.009 ms`**).
- `gpu.shadows` p95 median: `0.355` vs `0.362 ms` (`-1.93%` / `-0.007 ms`).
- Clock-normalized `gpu.shadows / gpu.resolve`: median **`0.604` vs `0.609` (`-0.69%`)**, `4/5` wins (mean `0.596` vs `0.747`, `-20.21%`).
- `gpu.frame` p50 median: `4.561` vs `5.189 ms` (`-12.10%`, `3/5` wins; dominated by `3x` `gpu.resolve` DVFS swings `0.179–0.534 ms`).
- `render.encode` p50 median: `0.928` vs `0.942 ms` (`-1.49%` / `-0.014 ms`).

#### `macbook-coastal-high` (p50 ms unless noted)
| Pair | `gpu.shadows` B / A | Δ raw | `shadows` p95 B / A | `gpu.resolve` B / A | `shad / resolve` B / A | Δ norm | `gpu.frame` B / A | `render.encode` B / A |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `0.114` / `0.171` | `-33.3%` | `0.294` / `0.293` | `0.774` / `0.737` | `0.147` / `0.232` | `-36.5%` | `6.951` / `7.384` | `1.424` / `1.371` |
| 2 | `0.113` / `0.154` | `-26.6%` | `0.267` / `0.353` | `0.765` / `0.765` | `0.148` / `0.201` | `-26.6%` | `6.821` / `7.035` | `1.501` / `1.437` |
| 3 | `0.143` / `0.141` | `+1.4%` | `0.278` / `0.242` | `0.749` / `0.718` | `0.191` / `0.196` | `-2.8%` | `7.052` / `6.813` | `1.405` / `1.385` |
| 4 | `0.129` / `0.113` | `+14.2%` | `0.269` / `0.272` | `0.798` / `0.767` | `0.162` / `0.147` | `+9.7%` | `7.494` / `6.819` | `1.422` / `1.419` |
| 5 | `0.149` / `0.122` | `+22.1%` | `0.338` / `0.280` | `0.955` / `0.732` | `0.156` / `0.167` | `-6.4%` | `8.044` / `6.910` | `1.349` / `1.349` |

- Raw `gpu.shadows` p50: median `0.129` vs `0.141 ms` (`-8.51%` / **`-0.012 ms`**, `2/5` wins), mean `0.130` vs `0.140 ms` (`-7.56%` / `-0.010 ms`).
- `gpu.shadows` p95 median: `0.278` vs `0.280 ms` (`-0.71%` / `-0.002 ms`).
- Clock-normalized `gpu.shadows / gpu.resolve`: median `0.156` vs `0.196` (`-20.55%`, `4/5` wins; mean `-14.85%`), representing only `~0.02–0.03 ms` out of `~7.0 ms` `gpu.frame`.
- `gpu.frame` p50 median: `7.052` vs `6.910 ms` (`+2.05%` / `+0.142 ms`, `2/5` wins).
- `render.encode` p50 median: `1.422` vs `1.385 ms` (`+2.67%`, `+0.037 ms`).

## Outcome & Recommendation

**Result: NEUTRAL / NEGLIGIBLE (`~0.01 ms` mean raw shadow pass delta, zero measurable `gpu.frame` or `gpu.shadows p95` win).**

On real Apple Metal 3 hardware, the entire `gpu.shadows` pass is already only `0.13–0.30 ms` (`~2–4%` of `gpu.frame`), and Cascade 2 tree-cull compute represents at most `~0.01–0.03 ms`. Carrying `+456/-39` lines of `drawHint` planning, throw-recovery re-prepare, and `lastCulledCascadeMask` invariants across `shadows/` and `trees/` is not justified for a ~`10–30 µs` (`< 0.5%` of frame) savings.

- **Recommendation:** Do **not** merge `#4743`'s code changes as a `#4722` perf win (record this negative result cleanly / close `#4743` as non-actionable, keeping the main target list focused on high-leverage passes like CDLOD terrain triangles `#4745`, fused bloom seed `#4746`, and `prepass.waterSurface`).
