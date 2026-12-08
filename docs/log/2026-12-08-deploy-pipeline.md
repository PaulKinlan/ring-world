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

## Left
- Verify the preview URL, then production after merge (definition of done).
