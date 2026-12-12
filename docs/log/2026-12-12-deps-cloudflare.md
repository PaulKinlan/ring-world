# 2026-12-12 deps: Cloudflare dev chain (wrangler, vite-plugin, workers-types) together

- **Agent:** fleet `ring-world-deps` (deepseek-flash), issue #5327
- **Why:** the standing dependency pass found the Cloudflare half of the root
  `devDependencies` a few patches behind the newest releases the 24-day rule allows, and
  the three are peer-coupled so they can only move as a set. Nothing is broken; this is
  currency for the local dev server, the deployment path, and the worker types that track
  the deployed `workerd`.

| package | was | now | published |
|---|---|---|---|
| `wrangler` | 4.162.0 | **4.164.0** | 2026-11-17 |
| `@cloudflare/vite-plugin` | 1.69.1 | **1.70.0** | 2026-11-17 |
| `@cloudflare/workers-types` | 5.20261114.1 | **5.20261118.1** | 2026-11-18 |

- **Why they move together:** `@cloudflare/vite-plugin@1.70.0` declares
  `peerDependencies.wrangler: "^4.163.0"`, and `wrangler@4.164.0` declares
  `peerDependencies["@cloudflare/workers-types"]: "^5.20261117.1"`. Any subset is a peer
  conflict.
- **Version choice:** each is the newest release of its current major that is at least
  24 days old. Newer ones exist and are too young (wrangler 4.165.0+ of 2026-11-18,
  vite-plugin 1.70.1+ of 2026-11-19). No `minimumReleaseAgeExclude`.
- **Pulled through, one pair per path — the dev server and wrangler end up on
  different `workerd` builds:** the Vite plugin's own `miniflare`
  5.20261110.0-beta -> **5.20261116.0-beta**, which pins `workerd`
  **1.20261116.1**; `wrangler` 4.164.0's `miniflare` 5.20261117.0-beta pins
  `workerd` **1.20261117.1**. Both pairs are exact upstream pins, so the repo
  carries two `workerd` builds: `pnpm dev` (the plugin) runs the 11-16 build,
  `wrangler` (deploy, `d1 migrations`, `dev:fixture`) the 11-17 one. The skew
  narrows from three days at `main` to one day here, and closes when
  `@cloudflare/vite-plugin` 1.70.1 (which takes miniflare 5.20261117.0-beta)
  ages past 2026-12-13.
- **Lockfile:** the single `ws` resolution stays 8.23.0 with the `pnpm.overrides` entry
  from #5312 in force; nothing un-patches the advisory fix.
- **Not a fix for `ring-world-rbm`:** these releases still bundle their own unpatched
  `ws` copy (no `maxPendingAutoPongs` marker in `miniflare@5.20261117`, `wrangler@4.164.0`
  or `vite@8.3.8`). That stays age-blocked until `vite` 8.4.0 on 2026-12-20.
- **Changelog risk:** patch/minor releases of a deploy CLI, its Vite integration and the
  worker type definitions. The one that can move types is `@cloudflare/workers-types`
  (three days of definitions); `pnpm check` type-checks every package and runs the dev
  server path, so it covers both.
- **Verified:** `pnpm install --frozen-lockfile` PASS, `pnpm audit` 0 vulnerabilities,
  `wrangler --version` 4.164.0, `pnpm check --strict` recorded on the pull request.
