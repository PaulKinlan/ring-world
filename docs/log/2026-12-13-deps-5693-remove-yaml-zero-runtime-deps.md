# 2026-12-13 — Wave 41 Tier 2A (`#5693`): Zero-Dependency `yaml-lite` Frontmatter & Lockfile Parser

- **Tool / Model:** `[antigravity gemini-4-neon-high]`
- **Task:** `docs/tasks/deps-remove-yaml-zero-runtime-deps.md` (`#5693`, Design 73 §4.1)
- **Branch:** `antigravity/deps-5693-remove-yaml-zero-runtime-deps`
- **Status:** Staged draft (`Refs #5693`) migrating all three `yaml` call sites (`decisions.ts`, `tasks.ts`, `lockfile.ts`) to zero-dependency `tools/check/src/yaml-lite.ts` while `#5692` (`PR #5705`) lands on `main`. Keeping `tools/check/package.json` and `pnpm-lock.yaml` untouched in this first draft commit to guarantee zero lockfile conflict with `#5692`.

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

## Remaining Follow-Up (Once `#5692` Lands on `main`)

1. Merge `origin/main` (including `#5692` GVS + deduped `workerd`).
2. Delete `"yaml": "2.9.1"` from `tools/check/package.json` and run `pnpm install` to regenerate `pnpm-lock.yaml` cleanly (confirming `0` non-workspace runtime `dependencies` repo-wide and `yaml@2.9.1` completely absent from `pnpm-lock.yaml`).
3. Re-run `pnpm check --strict` and flip PR to Ready (`Closes #5693`, `dependencies` label).
