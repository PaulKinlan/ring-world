---
id: infra-deterministic-crash-replay-link
title: "1-click Replay Locally URL builder in /admin and deterministic quantized playback in apps/web"
milestone: M4
wave: 35
package: apps/web
owns:
  - apps/web/src/crash-replay/playback.ts
  - apps/web/src/crash-replay/playback.test.ts
  - apps/web/src/crash-replay/boot.ts
  - apps/collector/src/routes/admin-replay-link.ts
  - apps/collector/src/routes/admin-replay-link.test.ts
  - apps/collector/src/routes/admin-page.ts
depends_on: [infra-admin-perf-command-center]
critical_path: false
size: M
design: [07-world-addresses.md, 08-performance-and-observability.md, 32-telemetry-privacy.md, 40-security-and-agent-threat-model.md]
---

## Goal

Turn production/preview crash entries into 1-click deterministic local reproductions (umbrella `#5422`, Wave D). Add a validated "Replay Locally" URL builder in `/admin` (`apps/collector/src/routes/admin-replay-link.ts`, surfaced in `admin-page.ts` on error/crash rows that carry a `crashReplay` trace) producing safe `/r/<address>?flags=crash-replay&replay=<base64url>` links, and implement deterministic quantized input playback in `apps/web/src/crash-replay/playback.ts` (wired into `apps/web/src/crash-replay/boot.ts`) so opening a replay link automatically decodes, validates, and steps through the exact recorded 30 s input stream locally.

## Consumes

- `packages/sim/src/replay/codec.ts` (`decodeCrashReplay`, `encodeCrashReplay`)
- `packages/sim/src/replay/types.ts` (`CrashReplayTrace`, `CrashReplayAnchor`, `CrashReplayTick`, `CRASH_REPLAY_MAX_DECODE_CHARS`, `REPLAY_MOVE_QUANT`, `REPLAY_LOOK_QUANT`, `REPLAY_WHEEL_QUANT`)
- `packages/sim/src/replay/replayer.ts` (`replayCrashTrace` — exact tick/anchor reconstruction semantics)
- `apps/web/src/crash-replay/boot.ts` (`attachCrashReplay`, `MAX_CRASH_REPLAY_BYTES`, `isDevOrPreviewHost`)
- `apps/collector/src/routes/admin-page.ts` (error & crash report row rendering; zero unsafe `innerHTML`)

## Produces

- `apps/collector/src/routes/admin-replay-link.ts` & `apps/collector/src/routes/admin-replay-link.test.ts`:
  - `MAX_REPLAY_URL_PARAM_CHARS = 8192` (caps URL query length so browsers/proxies never reject the link; oversized traces fall back to a copyable CLI/clipboard payload instead of an oversized URL)
  - `extractReplayTraceFromRecord(record: Record<string, unknown>): string | null` — safely extracts base64url crash-replay payloads from error rows (`data_json` / `replay` / `crashReplay`) or crash report bodies without prototype pollution or control chars
  - `buildLocalReplayUrl(opts: { address?: string | null; encodedReplay: string; localOrigin?: string }): { url: string; truncated: boolean; targetOrigin: string } | null` — validates `address` strictly against `/r/...` or `/w/...` (defaulting to `/r/amber-hollow`), validates `encodedReplay` strictly as `[A-Za-z0-9_-]+`, restricts `localOrigin` to `http://localhost:*` / `http://127.0.0.1:*` (default `http://localhost:5173`) or relative `/r/...`, and returns `{ url, truncated, targetOrigin }`
- `apps/collector/src/routes/admin-page.ts`:
  - Renders a safe DOM-constructed **Replay Locally** link (`target="_blank" rel="noopener noreferrer"`) + **Copy Trace** fallback button on `/admin` Error and Report rows that include a valid crash-replay trace
- `apps/web/src/crash-replay/playback.ts` & `apps/web/src/crash-replay/playback.test.ts`:
  - `REPLAY_QUERY_PARAM = 'replay'`
  - `parseReplayParam(search: string): string | null` — extracts and validates `?replay=<base64url>` (rejects empty, non-base64url, or `> CRASH_REPLAY_MAX_DECODE_CHARS`)
  - `createCrashReplayPlayer(encoded: string, opts: { onTick: (input: QuantizedReplayInput, tickIndex: number, totalTicks: number) => void; onAnchor?: (anchor: CrashReplayAnchor) => void; onComplete?: (summary: ReplayPlaybackSummary) => void; onError?: (err: Error) => void; tickHz?: number }): CrashReplayPlayer` — decodes via `@arcward/sim`'s `decodeCrashReplay`, applies `anchor` (`spawn`, `look`, `mode`, `flySpeed`, `timeS`, `timeScale`), and steps quantized ticks deterministically (`play()`, `pause()`, `stepOnce()`, `stop()`, `state()`) using `REPLAY_MOVE_QUANT` / `REPLAY_LOOK_QUANT` / `REPLAY_WHEEL_QUANT` with zero allocation per tick
- `apps/web/src/crash-replay/boot.ts`:
  - Detects `?replay=<base64url>` on dev/preview/local sessions inside `attachCrashReplay` and boots `createCrashReplayPlayer` with a minimal, dismissible status pill (respecting `aw-clean` and a11y contrast/reduced-motion rules) and clean teardown on `stop()`

## Steps

1. Read `apps/web/src/crash-replay/boot.ts`, `packages/sim/src/replay/codec.ts`, and `packages/sim/src/replay/replayer.ts` to guarantee exact quantization and anchor parity.
2. Write unit tests first in `apps/collector/src/routes/admin-replay-link.test.ts` and `apps/web/src/crash-replay/playback.test.ts` covering:
   - `buildLocalReplayUrl`: valid `/r/amber-hollow?class=great` + base64url trace -> exact safe URL; rejects `javascript:` / external attacker origins / `..` path traversal / non-base64url characters; flags `truncated: true` when trace exceeds `MAX_REPLAY_URL_PARAM_CHARS`.
   - `parseReplayParam` & `createCrashReplayPlayer`: round-trips a real `encodeCrashReplay(trace)` payload through `createCrashReplayPlayer`, verifying every tick's dequantized move/look/button state matches `replayCrashTrace` deterministically; malformed/truncated/oversized payloads fail gracefully via `onError` without crashing the page.
   - `pause()`, `play()`, `stepOnce()`, and `stop()` cleanly cancel timers and never fire callbacks after `stop()`.
3. Implement `apps/collector/src/routes/admin-replay-link.ts` and wire the **Replay Locally** link into `apps/collector/src/routes/admin-page.ts` using safe DOM APIs (passing `tools/check` `no-innerhtml`).
4. Implement `apps/web/src/crash-replay/playback.ts` and integrate `?replay=` startup inside `apps/web/src/crash-replay/boot.ts`.
5. Run `pnpm --filter @arcward/collector test`, `pnpm --filter @arcward/web test:node`, and `pnpm check --strict`.

## Definition of done

- `/admin` Error and Crash Report rows carrying a `crashReplay` trace render a validated 1-click **Replay Locally** URL (and Copy fallback for oversized traces) with zero `innerHTML` or open-redirect vulnerabilities.
- Opening `/r/<address>?flags=crash-replay&replay=<encoded>` decodes and deterministically steps the quantized input stream via `createCrashReplayPlayer`, tearing down cleanly on `stop()`.
- `apps/collector/src/routes/admin-replay-link.test.ts`, `apps/web/src/crash-replay/playback.test.ts`, `apps/web/src/crash-replay/boot.test.ts`, and `pnpm check --strict` pass.
- Work logged in `docs/log/YYYY-MM-DD-infra-deterministic-crash-replay-link.md`.

## Out of scope

- Changing the binary `CrashReplayTrace` v1 format in `packages/sim/src/replay/` (`encodeCrashReplay` / `decodeCrashReplay`).
- Capturing crash traces automatically on production `arcward.app` (stays strictly gated by `isDevOrPreviewHost` per privacy design 32).
- Modifying `/admin/perf` (`infra-admin-perf-command-center`).
