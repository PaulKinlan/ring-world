# Dependencies moved back to versions at least 14 days old

Paul could not install: his registry 404s on recent package files. Checked the publish
date of every package in the lock file; 43 were under 7 days old and 75 under 14.

Done: `minimumReleaseAge: 20160` in `pnpm-workspace.yaml`; direct dependencies re-pinned
(list in the decision record); lock file resolved from scratch. To make pnpm forget the
newer versions, `node_modules` had to be removed first, because pnpm prefers what is
already installed. After resolving, the youngest package in the lock file is 14.1 days
old (267 packages). `pnpm check:all`: 72 of 72 turbo tasks pass, browser tests included.

Not checked: an install against Paul's registry itself.
