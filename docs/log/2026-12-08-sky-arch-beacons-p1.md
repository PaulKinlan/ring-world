# 2026-12-08 — sky-arch-beacons PR 1/2 (presence protocol, float64 arch math, clustering & demo feed)

**Tool / model:** Antigravity (`gemini-4-neon`, swarm worker `@water-border`)  
**Issue:** `#170` (PR 1/2, `Refs #170`)  
**Task spec:** `docs/tasks/sky-arch-beacons.md`

## What was done

Implemented PR 1/2 of `docs/tasks/sky-arch-beacons.md` strictly inside `owns` (`packages/sim/src/presence/**` + additive re-exports in `packages/sim/src/index.ts`), with zero `@arcward/core` or `pnpm-lock.yaml` edits and zero `Date.now()`, `Math.random()`, or DOM globals so the entire module stays Cloudflare Durable Object safe (`22-multiplayer.md`):

1. **Types, privacy defaults & closed enums (`packages/sim/src/presence/types.ts`):**
   - `SKY_ARCH_BEACONS_FLAG = 'sky-arch-beacons'`, opt-in `PresenceVisibility = 'public' | 'friends' | 'stealth'` (`DEFAULT_PRESENCE_VISIBILITY = 'stealth'` per `32-telemetry-privacy.md`), closed `PresenceActivity = 'walking' | 'gliding' | 'camped' | 'rally'` (zero free-text per `22-multiplayer.md` MP2), `PresenceDistanceFilter = 'all' | 'arch' | 'regional'`, rate/TTL/merge/cap constants (`PRESENCE_HEARTBEAT_MIN_S = 30`, `PRESENCE_HEARTBEAT_MAX_S = 60`, `PRESENCE_STALE_TTL_S = 180`, `MAX_PRESENCE_CLUSTERS = 24`, `REGIONAL_FILTER_MAX_M = 500_000`, `ARCH_MIN_PHI_RAD = 0.04`, `ARCH_CLUSTER_MERGE_PHI_RAD = 0.004`), Set-backed validators, `PresenceHeartbeat`, `PresenceCluster`, and transport-agnostic `PresenceFeed`.
2. **Float64 ring-angle math & deterministic clustering (`packages/sim/src/presence/cluster.ts`):**
   - `ringPosFromNorm(spec, sNorm, uNorm, hM?)` with `floorMod` & `TILE_BASE_M` seam-boundary guard.
   - `angularOffsetAndChordM(spec, viewerPos, targetPos)` using float64 `deltaPosS` across `s = 0` (`phiRad in (-pi, pi]`, `chordDistanceM = hypot(2 * R * sin(|phi| / 2), du)` exact to `< 1e-6` relative error at great-ring scale `R ~ 1.53e11 m`).
   - `clusterPresenceBeacons(spec, viewerPos, heartbeats, options)`: drops stale (`> 180 s`) and non-finite heartbeats, merges same-sector heartbeats before computing per-sector trig/chord distances (fast-pathing `[0, 1)` `sNorm` and honoring `exactPos` strictly for `'rally'` beacons), applies `'all' | 'arch' | 'regional'` filters, merges overhead-arch clusters within `ARCH_CLUSTER_MERGE_PHI_RAD` (including across the `±pi` seam), sorts deterministically (rally first, count desc, chord distance asc, ASCII sector), and caps at `24`.
3. **Deterministic offline preview feed (`packages/sim/src/presence/demo-feed.ts`):**
   - `createDemoPresenceFeed(spec, ringKey)` using a self-contained deterministic PRNG (`FNV-1a + splitmix32` seeded from `spec.seed` + `ringKey`, zero `@arcward/rng` dependency) generating `8–16` explorers including a multi-explorer regional rally cluster and a far overhead-arch cluster (`~90°–180°` overhead) with real `@arcward/address` sector names via `sectorNameAt`.
   - Enforces `'stealth'` privacy default (suppresses outbound heartbeats, emits privacy-safe `obs.event('presence.visibility', { mode })` without coordinates or tags) and cleans up on `dispose()`.
4. **Unit & budget tests (`packages/sim/src/presence/presence.test.ts`):**
   - Verified enum validation, great-ring `s = 0` seam and `phi = pi` (`2 * R`) chord accuracy, same-sector & overhead-arch clustering, TTL expiry, distance filters, 24-cluster cap, demo-feed determinism & stealth privacy, and 256-heartbeat clustering median budget.

## Checks & measurements

- `pnpm --filter @arcward/sim typecheck` — PASS (`0` errors)
- `pnpm --filter @arcward/sim lint` — PASS (`82` files, `0` issues)
- `pnpm --filter @arcward/sim exec vitest run --project node` — `22/22` active files / `189/189` active tests PASS (`1` pre-existing skipped capture harness)
  - `[sky-arch-beacons] clusterPresenceBeacons(256) median=0.0493 ms (budget 0.050 ms)` (beating the real `0.050 ms` budget after merging same-sector heartbeats before trig/chord computation)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`)

## Follow-up

- PR 2/2 (`Closes #170`): `packages/ui/src/panels/presence/**`, additive `SKY_ARCH_BEACONS_EVENT` in `packages/ui/src/index.ts`, `apps/web/src/presence/**`, and `apps/web/src/flags/sky-arch-beacons*.ts` once PR 1/2 lands.
