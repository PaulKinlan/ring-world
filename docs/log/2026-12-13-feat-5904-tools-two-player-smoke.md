# 2026-12-13 — `tools-two-player-smoke` (`#5904`, Wave 46 M4)

- **Issue:** Closes #5904
- **Scope:** Strictly `tools/bench/src/two-player/**`, one script line in `tools/bench/package.json` (`"two-player": "node src/two-player/cli.ts"`), `docs/ops/two-player-smoke.md`, and this log file. Zero changes to `packages/core`, `apps/web`, `apps/collector`, or `pnpm-lock.yaml`.

## What Was Built

1. **CLI & Fail-Closed Write Safety (`tools/bench/src/two-player/args.ts`, `cli.ts`, `types.ts`):**
   - Implements `pnpm --filter @arcward/tool-bench two-player <url>` accepting `/w/<ring>` URLs and optional `--flags`, `--write`, `--read-only`, `--keep-writes`, `--timeout-ms`, `--pose-wait-ms`, `--poll-timeout-ms`, `--out`, and `--headed`/`--headless`.
   - Enforces read-only safety against production (`arcward.app`, `*.arcward.app`, `arcward.kinlan-test.workers.dev`, and any `GET /_/health` returning `env: "prod"`): passing `--write` exits immediately with code `2` before launching browsers; default mode on production is strictly read-only. Loopback local dev defaults to full read + write verification unless `--read-only` is passed; remote previews default to read-only unless `--write` is explicitly passed.
2. **Playwright Two-Player Orchestrator & Traffic Analyzer (`tools/bench/src/two-player/run.ts`, `analyze.ts`, `writes.ts`):**
   - Opens two isolated Chromium contexts on the target `/w/` URL, attaches HTTP request and WebSocket frame collectors before navigation, waits for matching non-read-only `/shard/:rs/:ru/ws` sockets and `summary` `humanCount >= 2` on `/presence/ws`.
   - Transitions both players to `public` (clicking `[data-panel="live-presence"] button[data-role="visibility-toggle"]` when starting in `stealth`, while remaining forward-compatible with default-public), pulses brief movement (`KeyW`/`KeyD`) to trigger 10 Hz pose frames, and validates valid 44-byte binary pose flow in both directions.
   - Verifies single canonical `ringKey` across all `/_/w/:ringKey/...` HTTP + WS routes (`sameRingKey`), zero `explorer-local` occurrences (`noExplorerLocal`), zero unexpected content mutations in read-only mode (`readOnlySafety`), and (in `write` mode) cairn (`POST /ops` + `GET /region`) and terrain dig (`POST /edits` + `GET /edits`) persistence from Player A read back by Player B, cleaning up the smoke trail cairn afterwards unless `--keep-writes` is passed.
3. **Preview Runbook (`docs/ops/two-player-smoke.md`):**
   - Documents usage against `pnpm dev`, PR previews, and read-only `arcward.app`, JSON output semantics, and exit codes (`0` pass, `1` failed check, `2` invalid args or production write refusal).

## Verification

- **Part 1 Off-GPU Node & Strict Workspace Check (`--browser=none`, 0 Chromium):**
  - Recorded on Draft PR comment with exact HEAD SHA (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`).
  - `src/two-player/two-player.test.ts`: `6/6` offline unit tests passing (`parseTwoPlayerArgs`, production `--write` refusal & safety policy, green traffic pass, split `ringKey` `#5901` & `viewerId=explorer-local` `#5902` detection, read-only mutation guard, write round-trip verdict).
- **Part 2 Live Verification (pending `[chromium-slot]`):**
  - Live runs against `pnpm dev` (write round-trip) and read-only `https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1` will be recorded here once `[chromium-slot]` is granted.
