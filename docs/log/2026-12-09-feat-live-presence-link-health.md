# 2026-12-09 — Live Presence Connection Health & Deterministic Backoff Reconnect (`?flags=live-presence`)

- **Agent:** `[antigravity gemini-4-neon]` (`contracts` swarm worker)
- **Branch:** `antigravity/feat-live-presence-link-health`
- **Scope:** Strictly inside `apps/web/src/live-presence/**` + this log file (zero edits to `apps/web/src/flags/live-presence.ts`, `packages/transport/`, `packages/core`, `apps/collector/`, or `pnpm-lock.yaml`; cold-boot-diet safe; ZERO new HUD pills).

## Summary

Wired `@arcward/transport`'s freshly merged **`LinkQualityTracker`** and **`ReconnectBackoff`** (`#2812`) into `?flags=live-presence` so shared `/w/<ring>` sessions measure real connection RTT/timeouts and recover gracefully from transient disconnects and tab wakeups:

1. **Real Heartbeat / Shard `ping`/`pong` RTT & Timeout Tracking (`apps/web/src/live-presence/client.ts`):**
   - Sends lightweight `{ type: 'ping', ts }` probes on the active `RegionShardDO` socket (matching `apps/collector/src/presence-do/region-shard-do.ts` `{ type: 'pong', ts }` echo) with fallback to `RingPresenceDO`, and attaches `ts` to coarse `heartbeat` frames to measure `heartbeat_ack`/`pong`/echoed `summary` RTT.
   - Feeds measured RTT samples and unanswered probe timeouts (`pingTimeoutMs`) directly into `@arcward/transport`'s fixed-memory `LinkQualityTracker`, exposing `linkQuality`, `reconnecting`, `reconnectInMs`, and `reconnectAttempt` additively on `LivePresenceStatus`.
   - Clears in-flight shard probes on clean Level-5 region border exits so crossing shards never records false packet loss.
2. **Deterministic `ReconnectBackoff` & Wakeup Recovery (`apps/web/src/live-presence/client.ts`):**
   - Uses `@arcward/transport`'s seeded, zero-`Math.random` `ReconnectBackoff` for transient `RingPresenceDO` and per-shard disconnects, preventing premature duplicate socket storms while backing off and resetting cleanly on reconnect open, `setRing()`, or `handleWakeup()`.
   - Tears down all reconnect timers and resets tracker/backoff state cleanly in `stop()`.
3. **Compact Inline WCAG 2.2 AA Health Readout (`apps/web/src/live-presence/health.ts`, `apps/web/src/live-presence/boot.ts`):**
   - Added pure `formatLivePresenceHealth()` mapping link telemetry & reconnect countdowns to compact copy (`Excellent · 24 ms`, `Good · 68 ms`, `Degraded`, `Reconnecting in 2.4 s…`, `Offline`, `Connecting…`; hidden in solo `/r/` mode).
   - Mounted inline `<span class="aw-live-presence__health" role="status" aria-live="polite" aria-atomic="true" data-role="link-health">` inside the existing `.aw-live-presence` pill (ZERO new HUD pills, zero `innerHTML`, `#5106`-clean CSS, WCAG 2.2 AA `>= 9.5:1` contrast on dark pill + `forced-colors: active` support).
   - Wired `document` `visibilitychange` (`visible`) and `window` `online` / `offline` listeners for tab-wakeup recovery, removing all listeners cleanly in `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`15/15`, incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `exports`, `determinism`)**
- `pnpm exec biome check apps/web/src/live-presence/`: **PASS (`5` files, `0` issues)**
- `pnpm --filter @arcward/web typecheck` (`tsconfig.json` & `tsconfig.node.json`): **PASS (`0` errors)**
- `pnpm exec vitest run --root apps/web --project node src/live-presence/live-presence.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **PASS (`4/4` files, `20/20` tests, `3.42 s`; `live-presence.test.ts` `8/8` in `17 ms`)**
- `pnpm --filter @arcward/web build`: **PASS (`1,613` modules, `1.35 s`)**
