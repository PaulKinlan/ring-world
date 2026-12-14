# Session log: static copy build helper & ARCWARD_TELEMETRY=off switch

- Date: 2026-12-13
- Branch: `antigravity/static-pages-build`
- Base: `antigravity/web-base-path` (`a44e6c46`, stacked PR B)

## What changed
Ported the static copy build helper and `ARCWARD_TELEMETRY=off` build switch cleanly onto `antigravity/web-base-path` (without any `.github/workflows/*.yml` files):
- Added `apps/web/dev/build-pages.ts` (`resolveBase`, `rebaseManifest`, static copy `404.html` + `.nojekyll`) and `apps/web/dev/build-pages.test.ts`.
- Wired `import.meta.env.ARCWARD_TELEMETRY` build-time define in `apps/web/vite.config.ts`, typed in `apps/web/src/env.d.ts`, and honoured in `apps/web/src/app.ts` (`startApp`).
- Included `docs/decisions/2026-12-09-github-pages-static-copy.md` and `docs/ops/github-pages.md` updated for upstream accuracy without claiming bundled workflow YAML.

## Verification
- Verified zero `.github/workflows/*.yml` and zero `packages/core/*` files in diff.
- Verified `dev/build-pages.test.ts`, `@arcward/web` production build (`bundle-budget`), all 22 repo checks, `pnpm check --browser=none`, and core `@arcward/web` + `@arcward/collector` browser tests.
