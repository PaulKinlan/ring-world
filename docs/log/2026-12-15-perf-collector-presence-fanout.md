# 2026-12-15 — `RegionShardDO` O(N) MP3 pose fan-out & attachment cache (`#6647`, `Refs #5376, #5374`)

## Scope & selection

Profiled all three pure-Node `@arcward/collector` benchmark suites (`edge-router.bench.ts`, `mcp-worldgen.bench.ts`, `presence-do.bench.ts`) on `origin/main@5388743aa` (`0` Chromium):

- `render_topo_card` (`3.04–3.50 ms`) and `sample_local_grid` (`0.86–2.27 ms`) were already optimized inside `apps/collector/src/mcp/{local-grid,topo-card}.ts` (`#6137`); >95% of their remaining CPU sits inside `@arcward/worldgen` `groundAndWaterAt` (outside `apps/collector/**`).
- Inside `apps/collector/**`, the #1 hottest Cloudflare Durable Object CPU path was **`RegionShardDO` 44-byte binary pose fan-out** (`apps/collector/src/presence-do/region-shard-do.ts`), which exhibited **$O(N^2 \log N)$ quadratic scaling**:
  - `8 peers`: `p50 = 0.012 ms`, `p99 = 0.015 ms` (`84,370 ops/s`)
  - `32 peers`: `p50 = 0.102 ms`, `p99 = 0.206 ms` (`9,647 ops/s`)
  - `64 peers`: **`p50 = 0.427 ms`, `p99 = 0.569 ms` (`2,294 ops/s`)** — `35.6x` slower for `8x` peers (`~273 ms` billable DO CPU/sec at 10 Hz across 64 players).

## Changes (pure TS, `0 B` WASM, `workerd`-native, Design 70)

1. **`apps/collector/src/presence-do/codec.ts`** (`327` LOC):
   - Exported canonical MP3 tier constants (`MP3_TIER1_MAX_RANK = 16`, `MP3_TIER2_MAX_RANK = 32`, `MP3_TIER1_INTERVAL_MS = 100`, `MP3_TIER2_INTERVAL_MS = 500`, `MP3_TIER3_INTERVAL_MS = 2_000`) as a single source of truth shared by `selectInterestTiers` and `broadcast-rank.ts`.
2. **`apps/collector/src/presence-do/broadcast-rank.ts`** (`411` LOC, new):
   - Implemented re-entrancy-guarded `BroadcastScratch` (flat SoA typed arrays for posed humans & posed agents, dynamically growing past `MAX_SHARD_ACTORS`, clearing all WebSocket/object references in `finally` to prevent retaining closed sockets).
   - Replaced per-recipient `selectInterestTiers` full $O(N \log N)$ sort + `Map` allocation with bit-exact `shouldDeliverByMp3Cadence` / `isSenderWithinRankLimit`:
     - Checks `lastSentBySender` elapsed interval **before** computing rank (`undefined` or `>= 2,000 ms` delivers in $O(1)$; `< 100 ms` skips in $O(1)$; `eligibleCount <= rankLimit` delivers in $O(1)$).
     - For `100 <= elapsed < 2,000 ms` (`rankLimit` 16 or 32), counts strictly closer peers over flat coordinate arrays using a squared-distance fast path (`1e-14` relative tolerance falling back to exact `Math.hypot` on ties, near-ties, and non-finite/overflow coordinates) with immediate early exit once `better >= rankLimit`.
   - Implemented `broadcastPoseToShard(...)` in a single `O(N)` snapshot pass + recipient fan-out pass reusing `peerState` directly (eliminating duplicate `#actors.get()` lookups and per-recipient allocations).
3. **`apps/collector/src/presence-do/region-shard-do.ts`** (`1,010 <= 1,035` LOC, `-23` LOC vs `origin/main`):
   - Added hibernation-safe per-DO `WeakMap<DoWebSocketLike, ShardSocketAttachment>` attachment cache (`#attachmentCache`): lazily hydrates from `ws.deserializeAttachment()` once per live socket after wake, updates with a fresh immutable copy only after `ws.serializeAttachment()` succeeds, never caches invalid attachments, and evicts on `webSocketClose` / `#cleanupActor`.
   - Replaced `Array.shift()` in `#recordAndCheckRate` with an `O(1)` head cursor (`msgTimestampsHead`, compacting only when `head >= 64`).
   - Short-circuited `sweepExpiredAgents()` and `webSocketMessage` agent sweep when `#virtualAgents.size === 0`.
   - Delegated `#broadcastPose` to `broadcastPoseToShard` with pre-bound callbacks (zero per-broadcast closure allocations).
4. **`apps/collector/src/presence-do/broadcast-rank.test.ts`** (`396` LOC, new):
   - Verified `>15,000` differential parity assertions vs reference `selectInterestTiers` across random swarms (`N = 2..64`), exact equal-distance rings (entityId tie-breaking), `1e-15..1e-13` near-ties + `1e160` `dSq` overflow + `NaN` (`Math.hypot` fallback), `hideAgents`, `recipientPose === null`, and all cadence interval boundaries.
   - Verified dynamic scratch growth (`300` posed peers), attachment cache hit rate + hibernation wake hydration, failed `serializeAttachment()` cache safety, re-entrant `ws.send()` scratch isolation, and rate-limiter sliding-window compaction past 64 messages.

## Measurements (`pnpm --filter @arcward/collector bench`, pure Node, `0` Chromium)

| Benchmark | Baseline (`origin/main@5388743aa`) | After (`#6647`) | Speedup (Throughput / p99) |
| --- | --- | --- | --- |
| `RegionShardDO` 44B pose fan-out (`8 peers`) | `p50=0.012ms`, `p99=0.015ms`, `84,370 ops/s` (`681.8x` 10ms) | **`p50=0.001ms` (`mean=0.0012ms`), `p99=0.0015ms`, `857,935 ops/s` (`6,485.1x` 10ms)** | **`10.2x` ops / `10.0x` p99 (`-90.0%` CPU)** |
| `RegionShardDO` 44B pose fan-out (`32 peers`) | `p50=0.102ms`, `p99=0.206ms`, `9,647 ops/s` (`48.6x` 10ms) | **`p50=0.004ms` (`mean=0.0043ms`), `p99=0.0053ms`, `235,660 ops/s` (`1,889.6x` 10ms)** | **`24.4x` ops / `38.9x` p99 (`-95.8%` CPU)** |
| `RegionShardDO` 44B pose fan-out (`64 peers`) | `p50=0.427ms`, `p99=0.569ms`, `2,294 ops/s` (`17.6x` 10ms) | **`p50=0.009ms` (`mean=0.0099ms`), `p99=0.0132ms`, `102,287 ops/s` (`759.5x` 10ms)** | **`44.6x` ops / `43.1x` p99 (`-97.7%` CPU)** |

- **Design 70 accounting:** `PURE_TS_WINS` (`0 B` WASM added, `0` new 3P deps, `workerd`-native with dynamic WASM compilation blocked).
- **Billable DO CPU impact (64 live peers @ 10 Hz = `640` broadcasts/s):** `~273 ms/s -> ~6.3 ms/s` (`-97.7%`).

## Verification

- `pnpm --filter @arcward/collector exec vitest run src/presence-do/`: `4/4` files, `32/32` tests passed (including `>15,000` differential parity checks).
- Stage-1 off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): passed uncached on `7fd8def26` in `36 s` (`24/24` repo checks, `@arcward/collector` lint `243` clean / typecheck / build / `test:node` `87/87` files / `628/628` tests, `bundle-budget: passed`, `0` Chromium).
- Stage-2 full browser check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict`): passed uncached on `8edde16a2` in `44 s` (`24/24` repo checks in `5.1 s`, `5/5` affected tasks incl. `@arcward/collector:test:node` `87/87` / `628/628`, `bundle-budget: passed`, `@arcward/collector:test:browser` `1/1` in `3.4 s` / `2/2` tasks in `7.6 s`, `0` reruns).
