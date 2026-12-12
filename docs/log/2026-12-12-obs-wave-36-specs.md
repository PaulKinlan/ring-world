# Session Log: 2026-12-12 — Wave 36 Observability Hardening Specs, Decision & Held Issues

- **Tool / Model:** `[antigravity sharder]` (Antigravity / Gemini)
- **Branch:** `antigravity/docs-wave-36-obs-hardening`
- **Decision record:** `docs/decisions/2026-12-12-observability-hardening-no-console-patch.md` (`accepted`, decided by Paul on 2026-12-12)
- **Tracked GitHub issues (all held with `needs-planning`, zero assignees, no `task` label pending Paul's go-ahead):**
  - `#5505` — `obs-noconsole-and-transport-errors`
  - `#5506` — `obs-native-resource-http-hooks`
  - `#5507` — `obs-ws-failure-telemetry`
  - `#5508` — `obs-error-breadcrumbs-ring`
  - `#5509` — `collector-persist-error-data-json`

## What was done

Grounded all 5 Wave 36 Observability Hardening task specs against `origin/main` (`8914cf1c7`) by inspecting:
- `biome.json` and every `console.*` occurrence across `apps/web/src/` and `packages/*/src/` (confirmed `0` runtime calls in `apps/web/src/` and exactly 7 calls across 4 files in `packages/transport/src/{channel,job-pool,snapshot,ws-port}.ts`, plus 1 `vi.spyOn(console, 'error')` in `packages/transport/src/lifecycle.test.ts`).
- `packages/obs/src/{browser-sources,hub,scrub,index}.ts` and `packages/core/src/obs.ts`.
- `apps/web/src/workers/net.ts` and `apps/web/src/live-presence/{wire,net-protocol,net-worker-host,net-worker-runtime,client}.ts`.
- `apps/collector/migrations/2026-12-08-resolved-stack.sql`, `apps/collector/src/routes/{obs,admin-api,admin-page,dev-recent}.ts`, `apps/collector/src/lib/privacy.ts`, and `tools/logs/src/{queries,format,remote}.ts`.
- `tools/check/src/{tasks,decisions,claims,cli}.ts` and `tools/check/src/ratchets/{max-loc.ts,god-files-allowlist.json}`.

Created:
1. Accepted decision record `docs/decisions/2026-12-12-observability-hardening-no-console-patch.md`.
2. Five pairwise-disjoint Wave 36 task specs in `docs/tasks/`:
   - `docs/tasks/obs-noconsole-and-transport-errors.md` (`#5505`, `size: S`)
   - `docs/tasks/obs-native-resource-http-hooks.md` (`#5506`, `size: S`)
   - `docs/tasks/obs-ws-failure-telemetry.md` (`#5507`, `size: S`, sequenced after `#5490`)
   - `docs/tasks/obs-error-breadcrumbs-ring.md` (`#5508`, `size: S`)
   - `docs/tasks/collector-persist-error-data-json.md` (`#5509`, `size: S`, also unblocks `#5454`)
3. Five held GitHub issues (`#5505`–`#5509`) with prominent `> [!IMPORTANT]` hold banners per Paul's explicit instruction ("Create the task specs & GitHub issues only; wait for my go-ahead before dispatching workers").

## Key ground-truth catches encoded in the specs

- **Frozen `max-loc` caps (`god-files-allowlist.json`):**
  - `packages/obs/src/browser-sources.ts` is already at its frozen cap (`639` LOC), so Slice 2a (`#5506`) places its new capture-phase resource and `PerformanceResourceTiming` HTTP `>= 400` helpers in a new sibling `packages/obs/src/resource-errors.ts` (`<= 220` LOC) and keeps `browser-sources.ts` `<= 639` LOC.
  - `apps/web/src/app.ts` (`1374` LOC), `apps/web/src/integration/worldgen-link.ts` (`1650` LOC), `apps/web/src/live-presence/{wire.ts (676), net-worker-runtime.ts (740), client.ts (1297)}`, and `apps/collector/src/routes/{admin-api.ts (1138), admin-page.ts (1372)}` are all at their frozen caps; every spec calls out those caps explicitly and isolates new logic into small sibling modules.
- **Net worker architecture (`#5507`):** `apps/web/src/workers/net.ts` is an 8-line wrapper around `apps/web/src/live-presence/net-worker-runtime.ts`, and `net` worker currently has no direct `@arcward/obs` port. Forwarding scrubbed failures via `NetWorkerOutMessage` (`lp:wsError`) to the main-thread `obs` Hub works identically in both worker and in-process fallback modes with zero `@arcward/core` `ThreadId` changes.
- **Task dependency validation (`tools/check/src/tasks.ts`):** `depends_on` validates strictly against `docs/tasks/<id>.md` filenames, so `#5490` (a bug issue without a task spec) is documented as a sequencing dependency in prose and on `#5507` while YAML `depends_on` stays `[]`.
- **Safe holding labels:** Confirmed `tools/check` does not query GitHub labels; omitted `task` and applied `enhancement,size-S,needs-planning` with zero assignees so external bots/fleet workers will not auto-claim `#5505`–`#5509` until Paul gives the go-ahead.
- **Zero shared index conflicts:** Avoided editing `docs/design/README.md` (currently touched by open PR `#5501`).

## Checks

- Ran `pnpm tasks` to verify Wave 36 renders cleanly with zero schema or dependency errors.
- Ran `pnpm install --frozen-lockfile --prefer-offline && TURBO_FORCE=true pnpm check --strict` and verified `20/20` checks pass on the committed SHA.
