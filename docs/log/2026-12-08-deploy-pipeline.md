# 2026-12-08 deploy-pipeline (issue #29)

Tool: Claude Code, Claude Opus 5.5. PR #100, branch `claude/deploy-pipeline-2942`.

## Done
- Claimed #29 at 02:42 UTC; draft PR #100.
- Checked the account through the Cloudflare connector: one account, no `arcward*`
  Worker or database, the GitHub app can read the repo (`config_autofill` found
  `apps/collector/wrangler.jsonc`, Worker `arcward`). It reported `npm` as package
  manager for `apps/collector`, which is why the build installs with pnpm itself.
- Asked Paul before creating anything (question file, card). He chose to create them
  and reuse an existing build token (03:01 UTC). A new build token needs a Cloudflare
  API token secret, which the connector would have had to handle.
- Created through the connector at 03:02 UTC: D1 `arcward_obs`
  (`c9f37928-...`), D1 `arcward_obs_preview` (`f9347cd7-...`), Worker `arcward` as a
  one-line placeholder with workers.dev and preview URLs on, the repo connection and
  the Builds configuration. Full ids in `docs/ops/cloudflare.md`.
- `wrangler.jsonc`: top level is production, `previews` block, `preview_urls`,
  `upload_source_maps`, `workers_dev`; `env.preview` and `env.production` removed.
- `scripts/build-for-deploy.mjs`, `wrangler.preview-migrations.jsonc`,
  `docs/ops/cloudflare.md`, decision records.

## Checked locally
- `wrangler deploy --dry-run`: bindings `OBS_DB (arcward_obs)`, `OBS_AE (arcward_obs)`,
  `ENV=prod`, `ISOLATION_MODE=enforce`; 25.3 KiB upload (8.1 KiB gzip).
- `wrangler preview` has no dry run in 4.171.1; checked on the real preview instead.
- `wrangler d1 migrations list OBS_DB --local -c wrangler.preview-migrations.jsonc`
  finds the migration; the same against `wrangler.jsonc` by the preview name fails,
  hence the second config.
- `node scripts/build-for-deploy.mjs`: 0.3 s locally, copies the fixture page.
- Collector tests: 51 of 51 pass after defaulting tests to `ENV=dev` (2 failed before).
  `pnpm check` passes.

## Learned
- Previews do not inherit top-level vars or bindings; everything is repeated.
- Workers Builds runs its install in the root directory using the lockfile it finds.

## Verified on the preview (03:05 UTC, commit 2fb0037)
- Preview build `6825743c` succeeded: migration applied to `arcward_obs_preview`,
  `wrangler preview` published
  https://claude-deploy-pipeline-2942-arcward.kinlan-test.workers.dev.
- Headers on `/`: COEP `require-corp`, COOP `same-origin` (both with `report-to`),
  CORP, Document-Policy, `Reporting-Endpoints: default="<preview origin>/_/reports"`.
  `/_/health` says `env: preview`, `isolation: enforce`.
- Headless Chromium (Playwright): `crossOriginIsolated === true`, SharedArrayBuffer
  present; the fixture's "send an obs batch" button got 204.
- D1 through the connector: `arcward_obs_preview` has 1 error ("fixture error") and 1
  event; `arcward_obs` has no tables yet (not migrated until the first production build),
  so nothing reached production.
- The GitHub check "Workers Builds: arcward" appeared on the PR, green.
- Other open branches (e.g. `claude/render-core-24`) also got preview builds; they fail
  until they merge `main` after this lands, because the build script is not on them.
  Noted in the ops guide.

- Docs-only push (commit after 2fb0037) started no preview build: checked through the
  connector, the branch's latest build is still 2fb0037.
- Copilot review: fixed the cleanup query for `errors` and the failed-migration
  procedure; reworded the local HTTPS paragraph to match Paul's 03:03 UTC decision.

## Left
- After merge: production build and the same checks on
  https://arcward.kinlan-test.workers.dev.
