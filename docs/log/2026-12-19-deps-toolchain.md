# 2026-12-19 deps: refresh test/lint toolchain (biome, vitest trio) within pinned minors

- **Agent:** fleet `ring-world-deps` (deepseek-flash)
- **Why:** the standing deps pass on `main` (`b5fc3f966`) found the test and lint half of the
  root `devDependencies` a patch behind the newest releases the 24-day rule allows.
  `pnpm audit` is clean (0 advisories), so this is currency, not a fix.

| package | was | now | published |
|---|---|---|---|
| `@biomejs/biome` | 2.6.8 | **2.6.9** | 2026-11-24 |
| `vitest` | 5.1.1 | **5.1.2** | 2026-11-25 |
| `@vitest/browser` | 5.1.1 | **5.1.2** | 2026-11-25 |
| `@vitest/browser-playwright` | 5.1.1 | **5.1.2** | 2026-11-25 |

- **Version choice:** each is the newest release of its current minor that is at least
  24 days old (`minimumReleaseAge: 34560`). No `minimumReleaseAgeExclude`; nothing crosses
  a major.
- **Peers checked:** `@vitest/browser@5.1.2` and `@vitest/browser-playwright@5.1.2` both
  require `vitest 5.1.2` exactly, so the three move together; `playwright` stays 1.65.1.
- **Left alone on purpose:**
  - `wrangler` 4.164.0 -> 4.168.0 is admissible (2026-11-24) but is coupled to the
    `workerd` and `miniflare` `pnpm.overrides` (`1.20261117.1` / `5.20261117.0-beta`):
    `wrangler@4.168.0` declares `workerd 1.20261123.1` and `miniflare 5.20261123.1-beta`,
    so it has to move together with those overrides in its own PR. Left out of this one.
  - `@types/node` 22.20.5: the newest admissible is 24.19.4 (a different major line); types
    should track the runtime major deliberately, not as a patch refresh.
  - `vite` 8.3.8, `playwright` 1.65.1, `typescript` 7.0.2, `@webgpu/types` 0.1.74: already
    the newest admissible. `vite` 8.4.0 (which carries the patched bundled `ws`, see
    issue #5347) becomes admissible on 2026-12-20.
- **Lockfile:** the diff is the biome platform CLIs, the vitest family and one added
  optional `@cloudflare/workerd-windows-64@1.20261117.1` entry; the `ws`, `workerd` and
  `miniflare` overrides are untouched.
- **Changelog risk:** patch releases of a linter and a test runner; the only things that
  can change results are a new biome lint rule (would fail `pnpm check`) and vitest
  runner fixes (covered by the Node tests in `pnpm check`).
- **Verified:** `pnpm install --frozen-lockfile` PASS, `pnpm audit` 0 vulnerabilities,
  `biome --version` 2.6.9, `vitest --version` 5.1.2, `pnpm check` recorded on the pull request.
