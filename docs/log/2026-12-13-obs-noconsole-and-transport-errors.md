# 2026-12-13 — Wave 36 Slice 1 (`#5505`): Enforce Biome `noConsole` & `@arcward/transport` `onError` Hooks

## Task

- Closes `#5505` (`docs/tasks/obs-noconsole-and-transport-errors.md`, decision `docs/decisions/2026-12-12-observability-hardening-no-console-patch.md`).

## Changes

1. **`biome.json`:**
   - Added a scoped `overrides` block enabling `linter.rules.suspicious.noConsole: "error"` on `apps/web/src/**/*.ts`, `apps/web/src/**/*.tsx`, and `packages/*/src/**/*.ts`, while exempting tests (`*.test.*`, `*.spec.*`), benchmarks/soaks (`*.bench*`, `*.soak*`, `**/bench/**`), workbenches (`*workbench*`), WASM build/kernel scripts (`**/wasm/**/*.ts`, `**/*-wasm/**/*.ts`), test helpers/fixtures (`**/testing/**`, `*-test-helpers.ts`, `**/fixtures/**`), and `@arcward/obs` internals (`packages/obs/src/**`).
2. **`packages/transport/src/{channel.ts,job-pool.ts,snapshot.ts,ws-port.ts}`:**
   - Added optional `onError?(error: Error, detail?: unknown): void` hooks to `JobPoolOptions`, `ServeJobsOptions`, and `SnapshotReaderOptions` (matching `ChannelOptions` and `WebSocketPortOptions`).
   - Replaced all 7 raw `console.error` calls with isolated `try/catch`-guarded `onError` dispatch and silent no-op defaults when `onError` is omitted. `@arcward/transport` remains Layer 3 with zero dependency on `@arcward/obs`.
3. **`apps/web/src/{app.ts,integration/start-view.ts,integration/worldgen-link.ts}`:**
   - Wired `onError` callbacks on `Channel` (`render`, `sim`) and `JobPool` (`start-view`, `worldgen`) forwarding errors to `obs.errorFrom(err, { kind: 'transport', channel })`.
   - Verified frozen `god-files-allowlist.json` line caps remain respected (`apps/web/src/app.ts` `<= 1374` LOC, `apps/web/src/integration/worldgen-link.ts` `<= 1650` LOC).
4. **Tests (`packages/transport/src/{lifecycle.test.ts,ws-port.test.ts,job-pool.browser.test.ts,snapshot.browser.test.ts}`):**
   - Verified silent no-op defaults (zero `console.error` calls) and custom `onError` firing + throwing-callback isolation across `Channel`, `WebSocketPort`, `JobPool`, `serveJobs`, and `SnapshotReader`.

## Verification

- Biome `noConsole` probes confirmed `apps/web/src/app.ts` and `packages/transport/src/channel.ts` fail lint on raw `console.*`, while exempt test files and `packages/obs/src/**` pass cleanly.
- `pnpm --filter @arcward/transport run test:node`, `pnpm lint`, `pnpm check --strict --browser=none`, and full `pnpm check --strict` results recorded on PR comments.
