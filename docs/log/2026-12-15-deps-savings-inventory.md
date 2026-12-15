# Session Log: Measure Removable Dependency Chains & Rank Real Install Savings (#6501)

- **Author:** `[antigravity wave41-builder]`
- **Issue / PR:** `#6501` (`deps-savings-inventory`, Design 73 §6) — Draft PR `#6511`
- **Base commit:** `origin/main@d6b76f048` (`Node v26.8.2`, `pnpm v10.28.0`, `darwin-arm64`)
- **Constraint check:** Zero edits to `pnpm-lock.yaml`, `package.json`, or `pnpm-workspace.yaml`; zero runtime dependencies added; zero Chromium launched (`--browser=none`).

---

## 1. Delivered Files (`tools/check/src/dependency-inventory*`)

1. `tools/check/src/dependency-inventory-lock.ts`: Zero-dependency `pnpm-lock.yaml` v9 parser and per-root owner graph analyzer (`readWorkspace` skips nested `tools/check/fixtures/*`, resolves `npm:` aliases, tracks peer-suffixed variants distinctly, prevents diamond double-counting, flags unresolved edges, and prevents shared transitives from being counted as removable while any other root owner remains).
2. `tools/check/src/dependency-inventory-disk.ts`: Host-specific `node_modules/.pnpm` measurement (`lstatSync`-only symlink skipping with `0` payload bytes, unique `(dev, ino)` inode deduplication, `logicalBytes` vs `allocatedBytes` vs `reclaimableHostBytes` where all hardlinks `nlink <= refsInSet` live inside the measured set vs `hardlinkedSharedBytes`, exclusion of stale unreferenced `.pnpm` dirs from root totals, and separate scanning of bundled `ws` copies linked to `#5347` / `GHSA-37g9-w4hg-h9qr`).
3. `tools/check/src/dependency-inventory.ts`: Read-only CLI (`node tools/check/src/dependency-inventory.ts [--json] [--root=<dir>]`) and ranked removal candidate classifier (`keep` / `remove` / `investigate` + rollback paths).
4. `tools/check/src/dependency-inventory.test.ts`: Deterministic unit tests covering diamond dependencies, `npm:` aliases, optional platform binaries, two peer variants, unresolved edges, fixture isolation, hardlink/symlink deduplication, bundled `ws` detection (`#5347`), missing-install errors, and live-repo negative `@vitest/browser` invariants.

---

## 2. Reproduction Commands & Environment

```bash
# Run unit tests, typecheck, and lint
pnpm --filter @arcward/tool-check exec vitest run src/dependency-inventory.test.ts
pnpm --filter @arcward/tool-check typecheck
pnpm --filter @arcward/tool-check lint

# Run read-only inventory report (human-readable or deterministic JSON)
node tools/check/src/dependency-inventory.ts
node tools/check/src/dependency-inventory.ts --json

# Stage 1 off-GPU workspace verification
CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none
```

---

## 3. Portable Lock Graph vs Host Disk Measurements (`origin/main@d6b76f048`)

### Worktree Checkout Measurement (`node tools/check/src/dependency-inventory.ts`)
- **Workspace packages:** `29` (plus root `.`, `0` external runtime dependencies, `10` direct root `devDependencies`, Rule 12 compliant per `#6482`).
- **Portable lock graph:** `200` snapshots (`83` non-optional, `117` optional platform/peer entries), `0` unresolved edges.
- **Host `.pnpm` active store (`darwin-arm64`):** `92` materialized dirs (`3,231` unique inodes, `122` symlinks, `108` unmapped foreign-platform optional binaries), `logical=381.52 MiB`, `allocated=390.09 MiB`, `reclaimable=390.09 MiB`, `hardlinked(ext)=0.00 MiB`. (`15` unreferenced stale `.pnpm` dirs totaling `245.74 MiB` in this reused worktree were cleanly excluded from active lockfile totals.)
- **Note on fresh vs reused worktree host bytes:** In a clean disposable install (`--config.enable-global-virtual-store=false`), `workerd` postinstall unpacks/hardlinks `workerd/bin/workerd` (`nlink=2` inside `.pnpm`) and writes `playwright`/`workerd` platform payloads cleanly (`536.25 MiB` logical / `544.82 MiB` allocated across `92` dirs, deduplicating the shared `144.63 MiB` `workerd` hardlink when `workerd` postinstall runs).

### Root Owners Breakdown

| Root `devDependency` | Pinned Version | Total Snaps | Exclusive Snaps | Shared Snaps | Total Logical (worktree) | Exclusive Logical (worktree) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `wrangler` | `4.164.0` | 92 | 56 | 36 | `213.04 MiB` | `199.87 MiB` |
| `@biomejs/biome` | `2.6.8` | 7 | 7 | 0 | `84.48 MiB` | `84.48 MiB` |
| `typescript` | `7.0.2` | 21 | 21 | 0 | `28.61 MiB` | `28.61 MiB` |
| `@webgpu/types` | `0.1.74` | 1 | 1 | 0 | `0.12 MiB` | `0.12 MiB` |
| `vitest` | `5.1.1` | 115 | 0 | 115 | `68.44 MiB` | `0.00 MiB` |
| `@vitest/browser-playwright` | `5.1.1` | 115 | 0 | 115 | `68.44 MiB` | `0.00 MiB` |
| `@vitest/browser` | `5.1.1` | 115 | 0 | 115 | `68.44 MiB` | `0.00 MiB` |
| `vite` | `8.3.8` | 76 | 0 | 76 | `42.58 MiB` | `0.00 MiB` |
| `playwright` | `1.65.1` | 2 | 0 | 2 | `18.16 MiB` | `0.00 MiB` |
| `@types/node` | `22.20.5` | 2 | 0 | 2 | `2.41 MiB` | `0.00 MiB` |

---

## 4. Bundled Registry Dependencies (`#5347` / `GHSA-37g9-w4hg-h9qr`)

`pnpm.overrides` (`ws@>=8.0.0 <8.23.0: 8.23.0`) patches standalone `ws@8.23.0` (`maxPendingAutoPongs` present: `standaloneWsPatched = true`), while `5` active materialized `.pnpm` tool bundles still inline unpatched `ws` copies lacking `maxPendingAutoPongs` (`#5347`):

1. `wrangler@4.164.0`: `wrangler/wrangler-dist/cli.js` (`14.42 MiB`, `patched=false`)
2. `miniflare@5.20261117.0-beta`: `miniflare/dist/src/index.js` (`5.96 MiB`, `patched=false`)
3. `playwright-core@1.65.1`: `playwright-core/lib/utilsBundle.js` (`3.19 MiB`, `patched=false`)
4. `vite@8.3.8`: `vite/dist/node/chunks/node.js` (`1.33 MiB`, `patched=false`)
5. `vitest@5.1.1`: `vitest/dist/chunks/cli-api.D6E8EtSi.js` (`0.49 MiB`, `patched=false`)

---

## 5. Top Three Candidate Decisions

1. **Candidate #1 — `group:vitest-and-browser-stack` (`vitest`, `@vitest/browser`, `@vitest/browser-playwright`, `playwright`): `INVESTIGATE` (Design 73 §6 Tier 3 RFC)**
   - **Savings:** `-35` lockfile snapshots (`200 -> 165`, all `35` non-optional), `-35` materialized dirs (`92 -> 57`), `-25.53 MiB` logical / `-27.26 MiB` reclaimable host storage, AND eliminates `2` of the `5` unpatched bundled `ws` copies (`vitest`, `playwright-core`, `#5347`). Adding `vite` later unlocks `79` snapshots (`55.28 MiB`), though `apps/web` currently relies on `vite` for bundling.
   - **Decision:** Keep today; only remove in a future approved wave after Design 73 §6.1 (`node:test` shim covering `1,488` Node tests) and §6.2 (CDP WebSocket runner covering `437` browser tests + `tools/bench`/`tools/trace`/`csp.browser.mjs`) prove parity.
   - **Rollback path:** Restore the 4 pinned entries in `package.json` `devDependencies` and run `pnpm install --frozen-lockfile`.

2. **Candidate #2 — `single:wrangler` (`wrangler@4.164.0`): `KEEP` (collector/runtime boundary; investigate root dev isolation)**
   - **Savings if dropped:** `-56` exclusive lockfile snapshots (`200 -> 144`), `-28` materialized dirs on `darwin-arm64`, `199.87 MiB` logical (`204.12 MiB` allocated) in this worktree (and `344.51 MiB` logical in a pre-postinstall / non-hardlinked disposable install across `workerd`, `miniflare`, `sharp`, `@img/*`, and `wrangler`), plus removes `2` unpatched bundled `ws` copies (`wrangler`, `miniflare`, `#5347`).
   - **Decision:** **KEEP** — required by `apps/collector` Wrangler/Miniflare D1/DO/CSP tests, `pnpm dev`, `pnpm logs`, and deployment. Any future size reduction must preserve `apps/collector` runtime and D1/DO test coverage.
   - **Rollback path:** Restore `"wrangler": "4.164.0"` in `package.json` `devDependencies` and run `pnpm install --frozen-lockfile`.

3. **Candidate #3 — `single:@biomejs/biome` (`@biomejs/biome@2.6.8`) vs Negative Single-Package Drops (`@vitest/browser`, `playwright`): `KEEP`**
   - **`@biomejs/biome`:** `7` exclusive snapshots (`84.48 MiB` logical / `84.52 MiB` allocated on `darwin-arm64`, single static binary, `0` JS transitives). **KEEP** — mandatory for `pnpm lint` across all `30` workspace packages.
   - **Negative example (`@vitest/browser` alone & `playwright` alone):** `0` exclusive snapshots, `0 B` saved (`@vitest/browser-playwright` pulls both). Removing the direct declaration alone gives zero real install savings.
   - **Rollback path:** Restore pinned version in `package.json` `devDependencies` and run `pnpm install --frozen-lockfile`.

---

## 6. Step 3 Disposable Install Confirmation (Zero Chromium, Zero Workspace Mutation)

Tested in a clean detached git worktree under OS temp (`--config.enable-global-virtual-store=false`, `--offline`, cleaned up cleanly afterwards):

| Check / Metric | Baseline (`origin/main@d6b76f048`) | Negative: Drop `@vitest/browser` only | Candidate: Drop `vitest` + `@vitest/browser` + `@vitest/browser-playwright` + `playwright` |
| --- | ---: | ---: | ---: |
| Root `devDependencies` | `10` | `9` | `6` (`-4`) |
| Lockfile snapshots (`non-opt`) | `200` (`83`) | `200` (`0` removed) | `165` (`48`, **`-35`** removed) |
| Present `.pnpm` dirs (`darwin-arm64`) | `92` | `92` (`0` removed) | `57` (**`-35`** dirs) |
| Active store logical bytes | `536.25 MiB` | `536.25 MiB` (`0.00 MiB`) | `510.73 MiB` (**`-25.52 MiB`**) |
| Active store allocated / reclaimable | `544.82 MiB` | `544.82 MiB` | `517.57 MiB` (**`-27.25 MiB`**) |
| Unpatched bundled `ws` (`#5347`) | `5` | `5` | `3` (**`-2`**: `vitest`, `playwright-core`) |
| Cold `@arcward/web` `vite build` | PASS (`5 s`) | N/A (`0` graph change) | PASS (`2 s`) |
| `node tools/check/src/cli.ts` (`24` checks incl. `dependency-budget`) | PASS | PASS | PASS |
| `pnpm lint` (`biome check .`) | PASS | PASS | PASS |
| `typecheck` (`apps/web`, `apps/collector`) | PASS (`pnpm -r typecheck`) | PASS | Blocked on `TS2307: Cannot find module 'vitest'` in test files |
| `Node` & `Browser` test coverage | `tool-check` Node PASS | Unchanged | Blocked (`vitest` / `@vitest/browser` / `playwright` removed without Design 73 §6.1/6.2 replacements) |

- **Exact `35` removed snapshots in the confirmed candidate:** `@blazediff/core@1.10.0`, `@jridgewell/trace-mapping@0.3.31`, `@polka/url@1.0.0-next.29`, `@types/chai@5.2.3`, `@types/deep-eql@4.0.2`, `@types/estree@1.0.10`, `@vitest/browser-playwright@5.1.1(...)`, `@vitest/browser@5.1.1(...)`, `@vitest/mocker@5.1.1(...)`, `@vitest/pretty-format@5.1.1`, `@vitest/spy@5.1.1`, `@vitest/ui@5.1.1(...)`, `@vitest/utils@5.1.1`, `assertion-error@2.0.1`, `chai@6.3.0`, `convert-source-map@2.0.0`, `es-module-lexer@2.3.2`, `estree-walker@3.0.3`, `expect-type@1.4.0`, `fflate@0.8.3`, `flatted@3.4.4`, `magic-string@1.4.5`, `mrmime@2.0.1`, `obug@3.0.0`, `playwright-core@1.65.1`, `playwright@1.65.1`, `pngjs@7.0.0`, `sirv@3.0.2`, `std-env@4.3.0`, `tinybench@6.2.3`, `tinyexec@1.3.1`, `tinyrainbow@3.2.0`, `totalist@3.0.1`, `vitest@5.1.1(...)`, `why-is-node-running@3.2.1`.

### Limitations
- Single-host measurement (`darwin-arm64`); foreign optional binaries (`108` Linux/Windows/x64 snapshots) are tracked in portable lockfile counts (`hostPresent = false`) but only materialized sizes on Linux CI are not measured locally.
- Bundled dependency detection scans JS/MJS/CJS text for bundled `ws` (`#5347`); statically linked native binaries (`workerd`, `esbuild`, `biome`, `sharp`) are represented by their lockfile package snapshots rather than symbol-table disassembly.
- Dropping `@vitest/browser + @vitest/browser-playwright` alone offline without dropping `vitest` triggers `ERR_PNPM_NO_OFFLINE_META` when pnpm attempts to re-resolve `vitest`'s optional peer variants without registry metadata; dropping the full `vitest` chain avoids re-resolution and runs offline in `1.3 s`.
