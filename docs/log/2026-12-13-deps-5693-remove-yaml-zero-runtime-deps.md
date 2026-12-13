# 2026-12-13 — Wave 41 Tier 2A (`#5693`): Zero-Dependency `yaml-lite` Frontmatter & Lockfile Parser

- **Tool / Model:** `[antigravity gemini-4-neon-high]` (Part-1 staged PR) / `[antigravity gemini-flash-next]` (post-`#5692` lockfile finalization)
- **Task:** `docs/tasks/deps-remove-yaml-zero-runtime-deps.md` (`#5693`, Design 73 §4.1)
- **Branch:** `antigravity/deps-5693-remove-yaml-zero-runtime-deps`
- **Status:** Finalized (`Closes #5693`) after `#5692` (`PR #5705`, `07cc36bac`) landed on `main` — deleted `"yaml": "2.9.1"` from `tools/check/package.json` and removed `yaml@2.9.1` cleanly from `pnpm-lock.yaml`, leaving **0 third-party runtime `dependencies` across all 29 workspace `package.json` files**.

## What was built

1. **`tools/check/src/yaml-lite.ts`** (`<= 350` LOC, zero external imports):
   - `parseFrontmatter(src)`: strict YAML subset parser handling LF/CRLF, `#` comments outside quotes (YAML 1.2 whitespace rule), single-quoted (`''` escape) and double-quoted (`\"`, `\\`, `\/`, `\n`, `\r`, `\t`, `\0`, `\uXXXX`) strings, unquoted strings, booleans, finite numbers, `null`/`~`, block sequences (0-indent and indented), and inline flow arrays/objects, rejecting unquoted `: ` in scalars, unclosed quotes/brackets/braces, tabs, duplicate keys, and invalid indentation.
   - `parseLockfileSections(src)`: single-pass linear indentation scanner extracting `packages:` keys (`indent === 2`), `snapshots:` keys (`indent === 2`), and per-snapshot `optionalDependencies:` maps (`indent === 6` under `optionalDependencies:` at `indent === 4`), normalizing single/double-quoted scoped keys and inline `{}` entries while rejecting non-mapping / malformed lockfiles.
   - **Prototype-pollution safety:** every returned mapping object is created with `Object.create(null)`, preventing `__proto__`, `constructor`, or `prototype` keys from mutating `Object.prototype`.
2. **`tools/check/src/yaml-lite.test.ts`**:
   - Unit tests covering frontmatter scalars, quotes/escapes, comments, CRLF, flow arrays/objects, malformed syntax rejection, prototype-pollution guards, lockfile extraction & error handling, plus full-repo golden tests against every `docs/tasks/*.md`, `docs/decisions/*.md`, and `pnpm-lock.yaml`.
3. **Call-Site Migration (`tools/check/src/{decisions,tasks,lockfile}.ts`)**:
   - Replaced all three `import { parse } from 'yaml'` imports across the repository with `parseFrontmatter` and `parseLockfileSections` from `./yaml-lite.ts`.

## Equivalence & Parser Timing Measurements (Node 26, Apple Silicon)

Verified 100% exact deep-equal output against `yaml@2.9.1` across all **347 `docs/tasks/*.md`** frontmatter blocks and all **222 `packages:` + 222 `snapshots:` + `optionalDependencies:`** entries in `pnpm-lock.yaml`:

| Workload | `yaml@2.9.1` | `yaml-lite.ts` (zero-dep) | Speedup |
| --- | --- | --- | --- |
| Parse all 347 `docs/tasks/*.md` frontmatter blocks | `65.94 ms` | **`11.92 ms`** | **5.5x faster** |
| Parse `pnpm-lock.yaml` (`222` packages, `222` snapshots) | `17.28 ms` | **`2.03 ms`** | **8.5x faster** |

## Part-1 Verification (Zero Chromium)

- `pnpm --filter @arcward/tool-check typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-check lint`: PASS (`73` files checked, `0` errors)
- `pnpm --filter @arcward/tool-check test:node`: PASS (`23/23` test files, `182/182` tests, including `yaml-lite.test.ts`, `checks.test.ts`, `cli.test.ts`, `ui-hygiene.test.ts`)
- `node tools/check/src/cli.ts --skip-bundle-budget`: PASS (all `22` repo checks green, including `dead-code`, `layers`, `imports`, `lockfile`, `decisions`, `tasks`, `ip-hygiene`, `ratchets`)

## Finalization & Lockfile Delta (Post-`#5692` `07cc36bac`, Tier 2A)

- **`tools/check/package.json`:** Deleted `"dependencies": { "yaml": "2.9.1" }`. Workspace scan across all 29 `package.json` files reports **0** third-party runtime `dependencies`, and resolving `"yaml"` from `tools/check` fails with `MODULE_NOT_FOUND`.
- **`pnpm-lock.yaml` (`origin/main` `07cc36bac` -> `#5693`):**
  - Packages / snapshots: `215` -> **`214`** (`-1` `yaml@2.9.1`, plus removal of `(yaml@2.9.1)` optional-peer suffix from `vite@8.3.8`, `vitest@5.1.1`, `@vitest/browser@5.1.1`, `@vitest/browser-playwright@5.1.1`, `@vitest/mocker@5.1.1`, and `@cloudflare/vite-plugin@1.70.0`).
  - File size: `2,556` -> **`2,544` lines** (`-12`), `81,846 B` -> **`81,283 B`** (`-563 B`).
  - `yaml` package/snapshot entries remaining in `pnpm-lock.yaml`: **`0`** (`checkLockfile` Linux/macOS/Windows/musl cross-platform optional binaries preserved identically to `origin/main`).
- **GVS Install:** `env -u CI pnpm install --frozen-lockfile --offline` -> `Already up to date` in `1.8 s` (`node_modules` `176 KiB`, `node_modules/.pnpm` `108 KiB`).
- **Final Verification:** Post-finalization `TURBO_FORCE=true pnpm check --strict --browser=none` and `[chromium-slot]` `pnpm check --strict` runs are recorded with exact commit SHA and counts on `PR #5707`. (Tooling/dependency change — no visible change on the game page.)
