---
id: obs-noconsole-and-transport-errors
title: "Enforce Biome noConsole on runtime code and add onError hooks to @arcward/transport"
milestone: M4
wave: 36
package: packages/transport
owns:
  - biome.json
  - packages/transport/src/channel.ts
  - packages/transport/src/job-pool.ts
  - packages/transport/src/snapshot.ts
  - packages/transport/src/ws-port.ts
  - packages/transport/src/lifecycle.test.ts
  - packages/transport/src/ws-port.test.ts
  - packages/transport/src/job-pool.browser.test.ts
  - packages/transport/src/snapshot.browser.test.ts
  - apps/web/src/app.ts
  - apps/web/src/integration/start-view.ts
  - apps/web/src/integration/worldgen-link.ts
depends_on: []
critical_path: false
size: S
design: [08-performance-and-observability.md, 09-parallel-development.md, 32-telemetry-privacy.md]
---

## Goal

Enforce `docs/design/08-performance-and-observability.md`'s single-instrumentation rule at lint time across all shipping runtime code (`apps/web/src/` and `packages/*/src/`) and eliminate the final 7 raw `console.error` calls in `@arcward/transport` by exposing optional `onError` callbacks forwarded to `obs.errorFrom(...)` by `apps/web` callers (tracked in `#5505`, decision `docs/decisions/2026-12-12-observability-hardening-no-console-patch.md`).

> **Hold note:** Held per Paul's instruction (2026-12-12) pending go-ahead before claiming or dispatching. Also note open PR `#5426` touches `biome.json` (`$schema` bump); merge latest `origin/main` before editing `biome.json`.

## Consumes

- `biome.json` (root Biome 2.6.x config)
- `packages/transport/src/channel.ts` (`ChannelOptions.onError`, line 44 & 79)
- `packages/transport/src/ws-port.ts` (`WebSocketPortOptions.onError`, line 141)
- `packages/transport/src/job-pool.ts` (`JobPoolOptions`, `ServeJobsOptions`, lines 239, 245, 350)
- `packages/transport/src/snapshot.ts` (`SnapshotReaderOptions`, lines 190, 198)
- `packages/obs/src/recorder.ts` (`obs.errorFrom` exported from `@arcward/obs`)
- `apps/web/src/app.ts` (`new Channel` at lines 919 and 1006 — frozen `max-loc` cap `1374` LOC)
- `apps/web/src/integration/start-view.ts` (`new JobPool` at line 129)
- `apps/web/src/integration/worldgen-link.ts` (`new JobPool` at line 556 — frozen `max-loc` cap `1650` LOC)

## Produces

- `biome.json`:
  - Scoped `overrides` entry enabling `linter.rules.suspicious.noConsole: "error"` for:
    - `apps/web/src/**/*.ts`
    - `apps/web/src/**/*.tsx`
    - `packages/*/src/**/*.ts`
  - Explicit negative-glob exemptions inside the override for:
    - Tests & specs: `!**/*.test.*`, `!**/*.spec.*`
    - Benchmarks & soaks: `!**/*.bench*`, `!**/*.soak*`, `!**/bench/**`
    - Workbenches: `!**/*workbench*`
    - WASM build/kernel scripts: `!**/wasm/*.ts`, `!**/*-wasm/*.ts`
    - Test helpers & fixtures: `!**/testing/**`, `!**/*-test-helpers.ts`, `!**/fixtures/**`
    - `@arcward/obs` internals (console sink & sink-failure fallback): `!packages/obs/src/**`
- `packages/transport/src/job-pool.ts`:
  - Adds optional `onError?(error: Error, detail?: unknown): void` to `JobPoolOptions` and `ServeJobsOptions` (default silent no-op; `@arcward/transport` stays Layer 3 independent of `@arcward/obs`).
  - Replaces the 3 raw `console.error` calls (protocol version mismatch and unknown message in `JobPool.#onMessage`, protocol version mismatch in `serveJobs`) with `onError(new Error(...), m)`.
- `packages/transport/src/snapshot.ts`:
  - Adds optional `onError?(error: Error, detail?: unknown): void` to `SnapshotReaderOptions` (default silent no-op).
  - Replaces the 2 raw `console.error` calls in `SnapshotReader.receive` (bad protocol version and mismatched byte length) with `this.#onError(new Error(...), msg)`.
- `packages/transport/src/channel.ts` & `packages/transport/src/ws-port.ts`:
  - Changes default `#onError` fallback from `console.error(...)` to a silent no-op `() => {}`, updating JSDoc accordingly.
- `apps/web/src/app.ts`, `apps/web/src/integration/start-view.ts`, `apps/web/src/integration/worldgen-link.ts`:
  - Pass `onError` callbacks to `Channel` (`render`, `sim`) and `JobPool` instances forwarding errors via `obs.errorFrom(err, { kind: 'transport', channel: ... })`.
  - **CRITICAL (`max-loc` ratchet):** `apps/web/src/app.ts` is capped at `1374` LOC and `apps/web/src/integration/worldgen-link.ts` is capped at `1650` LOC in `tools/check/src/ratchets/god-files-allowlist.json` — keep both files strictly at or below their frozen line caps.
- Updated and new tests in `packages/transport/src/{lifecycle.test.ts,ws-port.test.ts,job-pool.browser.test.ts,snapshot.browser.test.ts}`.

## Steps

1. Inspect `packages/transport/src/lifecycle.test.ts` (note line 73 currently spies on `console.error`) and update/add tests first covering:
   - `Channel` and `WebSocketPort` invoke custom `onError` and remain silent (zero `console.error` calls) when `onError` is omitted.
   - `JobPool` and `serveJobs` invoke custom `onError` on missing/wrong `v: 1` and unknown message types in dev mode without calling `console.error`.
   - `SnapshotReader.receive` invokes custom `onError` on wrong `v: 1` or mismatched buffer byte length without calling `console.error`.
2. Update `packages/transport/src/{channel,job-pool,snapshot,ws-port}.ts` to remove all 7 runtime `console.error` calls and wire the optional `onError` hooks.
3. Wire `onError` -> `obs.errorFrom(...)` at `apps/web/src/app.ts`, `apps/web/src/integration/start-view.ts`, and `apps/web/src/integration/worldgen-link.ts`, verifying line counts stay `<=` the frozen `god-files-allowlist.json` caps.
4. Add the scoped `suspicious.noConsole: "error"` `overrides` rule in `biome.json`.
5. Run `pnpm lint`, `pnpm --filter @arcward/transport test`, `pnpm --filter @arcward/web test:node`, and `TURBO_FORCE=true pnpm check --strict`.

## Definition of done

- `pnpm lint` (`biome check .`) passes with zero warnings/errors and fails immediately if a raw `console.log`/`console.warn`/`console.error` is introduced in shipping `apps/web/src/` or `packages/*/src/` runtime code (outside exempted paths).
- Zero runtime `console.*` calls remain in `packages/transport/src/`.
- `@arcward/transport` adds zero dependency on `@arcward/obs` (`tools/check` `layers` check passes).
- `apps/web` `Channel` and `JobPool` callers forward transport errors to `obs.errorFrom(...)` and stay strictly within their frozen `max-loc` caps.
- All transport/web tests and `pnpm check --strict` pass; work logged in `docs/log/YYYY-MM-DD-obs-noconsole-and-transport-errors.md`.

## Out of scope

- Monkey-patching `console.log`, `console.warn`, or `console.error` globally (rejected by decision `2026-12-12-observability-hardening-no-console-patch`).
- Enabling `noConsole` on `apps/collector/` (`devLog` intentionally writes structured JSON lines to `wrangler dev` stdout) or `tools/` CLIs.
- Changing `@arcward/core` contracts or modifying `packages/obs/src/**`.
