# Dependencies moved back to versions at least 24 days old

Paul could not install: his registry 404s on recent package files. Checked the publish
date of every package in the lock file; 43 were under 7 days old and 75 under 14.

Done: `minimumReleaseAge: 20160` in `pnpm-workspace.yaml`; direct dependencies re-pinned
(list in the decision record); lock file resolved from scratch. To make pnpm forget the
newer versions, `node_modules` had to be removed first, because pnpm prefers what is
already installed. After resolving, the youngest package in the lock file is 14.1 days
old (267 packages). `pnpm check:all`: 72 of 72 turbo tasks pass, browser tests included.

Not checked: an install against Paul's registry itself.

## Second pass: 24 days

The 14 day version still failed for Paul and for his other agent (Antigravity), on
`source-map-js` 1.2.4, 18.6 days old. Paul then found the cutoff: 22 days. Re-pinned with
`minimumReleaseAge: 34560` (24 days). The youngest package in the lock file is now 24.1
days old (224 packages). `pnpm check:all`: 72 of 72 pass; `wrangler deploy --dry-run` and
the deploy build script work on wrangler 4.162.0. `tools/check/src/registry-probe.ts`
was added to list every refused file in one pass.
