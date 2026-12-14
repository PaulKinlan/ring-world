# 2026-12-13 — `tools-two-player-smoke` (`#5904`, Wave 46 M4)

- **Issue:** Closes #5904
- **Scope:** Strictly `tools/bench/src/two-player/**`, one script line in `tools/bench/package.json` (`"two-player": "node src/two-player/cli.ts"`), `docs/ops/two-player-smoke.md`, and this log file. Zero changes to `packages/core`, `apps/web`, `apps/collector`, or `pnpm-lock.yaml`.

## What Was Built

1. **CLI & Fail-Closed Write Safety (`tools/bench/src/two-player/args.ts`, `cli.ts`, `types.ts`):**
   - Implements `pnpm --filter @arcward/tool-bench two-player <url>` accepting explicit `/w/<ring>` URLs (rejecting bare `/w` and `/w/` redirects) and optional `--flags`, `--write`, `--read-only`, `--keep-writes`, `--timeout-ms`, `--pose-wait-ms`, `--poll-timeout-ms`, `--out`, and `--headed`/`--headless`.
   - Enforces read-only safety against production (`arcward.app`, `*.arcward.app`, `arcward.kinlan-test.workers.dev`, and any `GET /_/health` returning `env: "prod"`): passing `--write` exits immediately with code `2` before launching browsers; default mode on production is strictly read-only. Loopback local dev enables cairn (`POST /ops` + cleanup) and terrain dig (`POST /edits`) cross-player read-back automatically; remote previews run read-only unless `--write` is explicitly passed.
2. **Playwright Two-Player Orchestrator & Traffic Analyzer (`tools/bench/src/two-player/run.ts`, `analyze.ts`, `writes.ts`):**
   - Opens two isolated Chromium contexts on the target `/w/<ring>` URL, attaches HTTP request and WebSocket frame collectors before navigation, waits for matching non-`ro=1` `/shard/:rs/:ru/ws` sockets and `summary` `humanCount >= 2` on `/presence/ws`.
   - Transitions both players to `public` (clicking `[data-panel="live-presence"] button[data-role="visibility-toggle"]` when starting in `stealth`, while remaining forward-compatible with default-public), pulses movement (`KeyW`/`KeyD`) to trigger 10 Hz pose frames, and validates 44-byte binary pose flow in both directions.
   - Verifies single canonical `ringKey` across all `/_/w/:ringKey/...` HTTP + WS routes (`sameRingKey`), zero `explorer-local` (`noExplorerLocal`), zero non-heartbeat content mutations in read-only mode (`readOnlySafety`), and cross-player cairn + dig read-back in `write` mode.
3. **Preview Runbook (`docs/ops/two-player-smoke.md`):**
   - Documents usage against `pnpm dev`, PR previews, and read-only `arcward.app`, JSON check definitions, and exit codes (`0` pass, `1` failed check, `2` invalid args or production write refusal).

## Verification

### Production Write Refusal & Live Read-Only Run (`https://arcward.app`)
- `pnpm --filter @arcward/tool-bench two-player "https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1" --write`:
  - Exited with code **`2`** in `718 ms` with zero browsers launched (`"error": "Refusing --write against production target (https://arcward.app); remove --write to run read-only."`).
- `pnpm --filter @arcward/tool-bench two-player "https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1"` (strictly read-only):
  - Exited with code **`0`** (`"ok": true`) in **`5,956 ms`**:
    - `sameShard`: `true` (`254/0`, canonical key `1-dev:06f9910c7bde3b8a:aeacd557f559f2a0` on both players).
    - `summaryCount2`: `true` (`maxA: 2`, `maxB: 2`).
    - `poseFramesBothWays`: `true` (`sentA: 9, receivedA: 8`, `sentB: 10, receivedB: 9`, valid `44 B` frames after `Go Public`).
    - `sameRingKey`: `true` (`6` shared samples: `http:GET echo-stones`, `ws:WS presence/ws`, `ws:WS shard/ws`).
    - `noExplorerLocal`: `true` (`0` leaks).
    - `readOnlySafety`: `true` (`0` mutating requests).
    - `writes`: `skipped` (`production target forces strictly read-only mode`).

### Live `pnpm dev` Discovery & Green Verification (`http://localhost:5173/w/delvor-furraszen/ba-bil/-2.5,1`)
- Initial live run surfaced a real dev-proxy origin bug in `apps/web/dev/collector-proxy.ts` (`403 forbidden_origin` on local `/_/w/` writes and WS upgrades), filed and fixed separately as #5996 (`PR #5997`, merged at `facb94b54`).
- Re-run against `pnpm dev` (after `facb94b54` merged in):
  - Exited with code **`0`** (`"ok": true`) in **`7,647 ms`** with `0` page errors and `0` console errors:
    - `sameShard`: `true` (`254/0`, canonical key `1-dev:06f9910c7bde3b8a:aeacd557f559f2a0`).
    - `summaryCount2`: `true` (`maxA: 2`, `maxB: 2`).
    - `poseFramesBothWays`: `true` (`sentA: 5, receivedA: 4`, `sentB: 5, receivedB: 4`, valid `44 B` frames after `Go Public`).
    - `sameRingKey`: `true` (`11` samples across `echo-stones`, `edits`, `region`, `ops`, `presence/ws`, `shard/ws`).
    - `noExplorerLocal`: `true` (`0` leaks).
    - `writes`: `passed` (`cairn`: `visibleOnB: true`, `cleanedUp: true`; `dig`: `visibleOnB: true`, `chunk: { chunkX: 16260, chunkY: 0, chunkZ: 4 }`; server-minted `authorIdA`).

### Automated Tests & Strict Check
- `src/two-player/two-player.test.ts`: `6/6` pure offline unit tests passing.
- Full `env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` recorded in PR comment on latest commit.
