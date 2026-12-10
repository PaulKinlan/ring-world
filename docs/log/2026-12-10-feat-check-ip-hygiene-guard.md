# 2026-12-10 — Static `ip-hygiene` Repo Guard in `tools/check` (`#8544`)

- **Agent:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/feat-check-ip-hygiene-guard`
- **Scope (`4` files, `0` edits to `packages/**`, `apps/**`, `pnpm-lock.yaml`, or workflows):**
  - `tools/check/src/ip-hygiene.ts` (new): fast single-pass word-boundary static guard (`checkIpHygiene`, `findIpHygieneMatches`, `IP_HYGIENE_RE`, `LEGACY_IP_HYGIENE_ALLOWLIST`) scanning all runtime non-test `.ts`, `.tsx`, `.wgsl`, and `.css` source files under `packages/` and `apps/` for `#8544` external book/film/game IP terms. Uses `RepoSnapshot` (`listTs` + `readSnapshotText`), a 1-char trie-factored word-boundary regex (`IP_HYGIENE_RE`), and an incremental O(N) newline counter. Strictly caps the 190 pre-`#8544` legacy files on `origin/main` so zero new occurrences can enter any new or existing runtime file while legacy cleanup PRs pass automatically.
  - `tools/check/src/cli.ts`: wired `checkIpHygiene(root)` into `runAll(root)` as the **19th** repo check (`ip-hygiene`).
  - `tools/check/src/ip-hygiene.test.ts` (new): `6` unit + live-repo integration tests covering every IP category with exact 1-based line numbers, zero false positives on Arcward hard-SF/optics/terrain/code vocabulary (`ring-world`, `O'Neill`, `Bishop`, `McKendree`, `ice-halo`, `desert-dunes`, `river banks`, `panorama`, `enums`, `unscaled`, `shadow-squares`), `.ts`/`.tsx`/`.wgsl`/`.css` inclusion vs test/`.d.ts`/`dist`/`fixtures` exclusion, `LEGACY_IP_HYGIENE_ALLOWLIST` cap enforcement & validity, and full `runAll(REPO_ROOT)` pass.
  - `docs/log/2026-12-10-feat-check-ip-hygiene-guard.md` (this log).

## Notes on Guard Definitions

`tools/check/src/ip-hygiene.ts` and `tools/check/src/ip-hygiene.test.ts` necessarily contain the banned-term regex patterns and negative test fixtures themselves; `tools/` is intentionally outside `IP_HYGIENE_DIRS` (`['packages', 'apps']`).

## Verification & Measurements

- **Warm-snapshot scan latency** across all `2,687` runtime `.ts`/`.wgsl` files (`28.6 MB` total, 7 iterations inside `withRepoSnapshot`): **`93.7 ms` min / `99.2 ms` median (`< 100 ms`)** (`0` false positives across `origin/main` `353d0117a`; `611` pre-`#8544` legacy hits across `190` files strictly capped in `LEGACY_IP_HYGIENE_ALLOWLIST`).
- **Targeted repeatability:** `pnpm --filter @arcward/tool-check exec vitest run src/ip-hygiene.test.ts --repeats 10` — **`6/6` × 10 PASS** in `4.15 s` (`354 ms` single run).
- **Full uncached `pnpm check passed on 5bcea386f in 7 s`** (`0 cached, 3 total`, zero Chromium/GPU processes spawned):
  - `19/19` repo checks in **`2.2 s`** (including `ip-hygiene` and `hud-z-ladder`)
  - `@arcward/tool-check`: `lint` (`51` files in `21 ms`), `typecheck` PASS, `test:node` **`13/13` files / `100/100` tests** in `3.21 s`.
