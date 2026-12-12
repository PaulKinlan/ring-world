# Session Log: 2026-12-12 — Infra Waves 33–35 Task Specs (Refs #5419, #5420, #5421, #5422)

- **Tool / Model:** `[antigravity sharder]` (Antigravity / Gemini)
- **Branch:** `antigravity/docs-5419-infra-waves-33-35-specs`
- **Umbrella issues:** `#5419` (Wave A), `#5420` (Wave B), `#5421` (Wave C), `#5422` (Wave D)

## What was done

Grounded all 15 infrastructure task specifications against `origin/main` (`13b49d495`) by reading the live collector Worker (`apps/collector/wrangler.jsonc`, `scripts/build-for-deploy.mjs`, `src/headers.ts`, `src/router.ts`, `src/worker.ts`, `src/env.ts`, `src/push/sender.ts`, `src/routes/admin*.ts`, `src/sourcemaps/store.ts`, `src/lib/analytics-sql.ts`), build/Turbo configs (`apps/web/vite.config.ts`, `turbo.json`, `apps/web/turbo.json`), check & telemetry tools (`tools/check/src/run-check.ts`, `cli.ts`, `tasks.ts`, `snapshot.ts`, `pr-quality-guards.ts`, `tools/logs/src/cli.ts`, `args.ts`, `remote.ts`), benchmark & model pipelines (`tools/bench/src/scoreboard.ts`, `cli.ts`, `visual/cli.ts`, `apps/web/src/bench/phone/`, `tools/models/src/glb/glb.ts`, `packages/render/src/models/glb.ts`), and web runtime modules (`apps/web/src/crash-replay/boot.ts`, `apps/web/src/skeleton/flags.ts`, `packages/sim/src/replay/`).

Created 15 self-contained, zero-collision task specifications across Waves 33–35:

### Wave 33 (6 parallel disjoint tasks)
1. `docs/tasks/infra-hosting-static-headers.md` (`size: M`, `critical_path: true`, parent `#5419`)
2. `docs/tasks/infra-vite-hidden-sourcemaps-chunks.md` (`size: S`, parent `#5419`)
3. `docs/tasks/infra-turbo-scoped-asset-inputs.md` (`size: S`, parent `#5419`)
4. `docs/tasks/infra-check-affected-tests-and-cache.md` (`size: M`, `critical_path: true`, parent `#5420`)
5. `docs/tasks/infra-check-anti-bloat-ratchets.md` (`size: M`, parent `#5420`)
6. `docs/tasks/infra-live-edge-smoke-verifier.md` (`size: S`, parent `#5420`)

### Wave 34 (5 parallel disjoint tasks)
7. `docs/tasks/infra-agents-six-pillar-reviews.md` (`size: S`, parent `#5420`)
8. `docs/tasks/infra-admin-perf-command-center.md` (`size: M`, `critical_path: true`, parent `#5421`, depends on `infra-hosting-static-headers`)
9. `docs/tasks/infra-bench-commit-ledger-and-phone-upload.md` (`size: M`, parent `#5421`)
10. `docs/tasks/infra-models-meshopt-compression.md` (`size: M`, parent `#5421`)
11. `docs/tasks/infra-r2-media-and-sourcemaps-offload.md` (`size: M`, parent `#5421`, depends on `infra-hosting-static-headers`)

### Wave 35 (4 parallel disjoint tasks)
12. `docs/tasks/infra-gradual-deploy-and-rollback-watchdog.md` (`size: M`, parent `#5422`, depends on `infra-live-edge-smoke-verifier`)
13. `docs/tasks/infra-visual-pr-diff-gallery.md` (`size: M`, parent `#5422`)
14. `docs/tasks/infra-deterministic-crash-replay-link.md` (`size: M`, parent `#5422`, depends on `infra-admin-perf-command-center`)
15. `docs/tasks/infra-flag-lifecycle-governance.md` (`size: S`, parent `#5422`, depends on `infra-check-anti-bloat-ratchets`)

## Key ground-truth catches encoded in the specs

- **`apps/collector/src/push/sender.ts`**: `PUSH_CRON = '* * * * *'` is compared against `controller.cron` in `worker.ts`, so `infra-hosting-static-headers` explicitly owns `sender.ts` and `worker.ts` alongside `wrangler.jsonc` when changing cron cadence to `*/5 * * * *`.
- **`apps/web/src/skeleton/flags.ts`**: `import.meta.glob(['../flags/*.ts', '!../flags/*.test.ts'])` throws if any non-flag `.ts` file lands directly in `apps/web/src/flags/`, so `infra-flag-lifecycle-governance` explicitly owns `apps/web/src/skeleton/flags.ts` to exclude `'!../flags/lifecycle.ts'`.
- **`apps/web/src/bench/phone/`**: `/bench/phone/index.html` delegates to `/src/bench/phone/entry.ts`, so `infra-bench-commit-ledger-and-phone-upload` owns both `apps/web/bench/phone/**` and `apps/web/src/bench/phone/**`.
- **`apps/collector/src/routes/admin.ts` & `router.ts`**: Adding `GET /admin/perf` and `POST /_/perf-run` requires routing hooks in `admin.ts` and `router.ts`; `infra-admin-perf-command-center` depends on Wave 33's `infra-hosting-static-headers` so those edits serialize cleanly with zero Wave 34 overlap.
- **Pairwise `owns` disjointness**: Verified 100% disjoint `owns` within Wave 33, within Wave 34, and within Wave 35, with cross-wave dependencies declared wherever a later wave extends a file touched in an earlier wave.

## Checks

- Verified `pnpm tasks` renders Waves 33, 34, and 35 with zero schema or dependency errors.
- Verified `TURBO_FORCE=true pnpm check --strict` passes cleanly on the committed SHA.
