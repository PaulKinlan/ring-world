# 2026-12-12 deps: refresh the test/lint toolchain within its pinned minors

- **Agent:** fleet `ring-world-deps` (deepseek-flash)
- **Why:** the standing deps pass found the test/lint half of the toolchain a patch or
  two behind the newest releases the 24-day rule allows. Nothing is broken and no
  advisory is involved; this keeps the gate honest rather than fixing a fault.

| package | was | now | published |
|---|---|---|---|
| `@biomejs/biome` | 2.6.7 | **2.6.8** | 2026-11-15 |
| `vitest` | 5.1.0 | **5.1.1** | 2026-11-18 |
| `@vitest/browser` | 5.1.0 | **5.1.1** | 2026-11-18 |
| `@vitest/browser-playwright` | 5.1.0 | **5.1.1** | 2026-11-18 |
| `turbo` | 2.11.11 | **2.11.12** | 2026-11-17 |

- **Version choice:** each is the newest release of its current minor that is at least
  24 days old (`minimumReleaseAge: 34560`). Newer releases exist and are too young
  (biome 2.6.9+, vitest 5.1.2 of 2026-11-25, turbo 2.11.13+). No
  `minimumReleaseAgeExclude` and no major-version move.
- **Peers checked:** `@vitest/browser@5.1.1` and `@vitest/browser-playwright@5.1.1`
  both require `vitest 5.1.1` exactly, so the three move together; they accept the
  pinned `playwright 1.65.1`. `turbo` and `biome` are standalone.
- **Deliberately left alone:** `@types/node` 22.20.5 (already the newest 22.x;
  26.x is a different major), `typescript` 7.0.2 and `vite` 8.3.8 (already newest
  old enough), `playwright` 1.65.1 (newest old enough), and the Cloudflare deploy
  chain (`wrangler` 4.162.0, `@cloudflare/vite-plugin` 1.69.1,
  `@cloudflare/workers-types` 5.20261114.1) — those three are peer-coupled
  (`vite-plugin@1.70.0` needs `wrangler ^4.163.0`, which needs
  `workers-types ^5.20261117.1`) and belong in their own PR.
- **Changelog risk:** patch releases of a test runner, a task runner and a linter.
  The only ones that can change results are biome (a new lint rule would fail
  `pnpm check`) and vitest (a browser-runner fix); `pnpm check` covers both.
- **Verified:** `pnpm install --frozen-lockfile` PASS, `pnpm audit` 0 vulnerabilities,
  binaries report 2.11.12 / 2.6.8 / 5.1.1, `pnpm check --strict` recorded on the PR.
