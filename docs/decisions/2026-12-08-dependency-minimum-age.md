# Dependencies must be at least 14 days old

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul ("Let's use 14 for now")

## Context
`pnpm install` failed on Paul's machine: his registry returned 404 for `vite-8.4.1.tgz`,
published six days earlier. His registry holds back new releases. 43 of the 260 packages
in the lock file were under a week old (wrangler, turbo, Biome, Playwright, workerd among
them), because agents had pinned the newest version of everything.

## Decision
- No package version younger than 14 days is installed. `pnpm-workspace.yaml` sets
  `minimumReleaseAge: 20160` (minutes), which pnpm enforces for direct and transitive
  dependencies when it resolves.
- Direct dependencies stay pinned to exact versions; pick the newest one old enough.
- pnpm stays the only package manager. npm would download the same files and fail the
  same way, and the workspace relies on pnpm.
- A security fix that cannot wait 14 days is an exception Paul approves, through
  `minimumReleaseAgeExclude` for that one package.

## Consequences
- Moved back on 2026-12-08: vite 8.4.1 to 8.3.8, vitest 5.1.2 to 5.1.1, wrangler 4.171.1
  to 4.167.0 (previews need 4.135 or later), `@cloudflare/vite-plugin` 1.72.1 to 1.70.1,
  workers types to 5.20261124.1, Biome 2.6.10 to 2.6.8, turbo 2.11.14 to 2.11.13,
  Playwright 1.65.2 to 1.65.1, `@types/node` 22.20.7 to 22.20.5.
- Open branches must merge `main` and run `pnpm install` again.
- If Paul's registry turns out to need more than 14 days, change the one number and
  re-resolve.
