---
id: deps-remove-yaml-zero-runtime-deps
title: "Replace yaml in tools/check with a zero-dep strict frontmatter & lockfile parser for 0 third-party runtime deps repo-wide"
milestone: M4
wave: 41
package: tools/check
owns:
  - tools/check/src/yaml-lite.ts
  - tools/check/src/yaml-lite.test.ts
  - tools/check/src/decisions.ts
  - tools/check/src/tasks.ts
  - tools/check/src/lockfile.ts
  - tools/check/package.json
  - pnpm-lock.yaml
depends_on: [deps-dedupe-workerd-and-shared-store]
critical_path: false
size: M
design: [73-lean-zero-dep-build-and-worktree-architecture.md, 09-parallel-development.md]
---

## Goal

Remove `yaml@2.9.1` from `tools/check/package.json` — the **only** non-workspace runtime `dependencies` entry across all 29 `package.json` files in Arcward — by replacing its three call sites (`decisions.ts`, `tasks.ts`, `lockfile.ts`) with a focused ~120-line zero-dependency strict frontmatter and pnpm lockfile parser (`tools/check/src/yaml-lite.ts`), achieving **0 third-party runtime dependencies repository-wide**, tracked in `#5693` (Wave 41 Tier 2A, dedicated `dependencies` PR per `AGENTS.md` Rule 5).

## Consumes

- `tools/check/src/decisions.ts` (`parseDecisionHeader`, optional YAML frontmatter)
- `tools/check/src/tasks.ts` (`readTasks`, strict YAML frontmatter validation)
- `tools/check/src/lockfile.ts` (`checkLockfile`, top-level `packages:` / `snapshots:` and nested `optionalDependencies:` lookup)
- `tools/check/src/checks.test.ts` (existing regression tests for tasks, decisions, and lockfile checks)
- `docs/design/73-lean-zero-dep-build-and-worktree-architecture.md` (§1, §4.1)

## Produces

- `tools/check/src/yaml-lite.ts` (`~120–180` LOC, zero external imports):
  - `parseFrontmatter(src: string): Record<string, unknown>`: strict parser supporting LF/CRLF, `#` comments outside quotes, single-quoted (`''` escape) and double-quoted (`\"`, `\\`, `\n`, `\t`) strings, unquoted strings, booleans (`true`/`false`), integers/numbers, block sequences (`- item`), and inline flow arrays (`[a, b, "c"]`), throwing a clear `Error` on malformed YAML (unclosed quotes/brackets, invalid top-level non-mapping syntax, duplicate or invalid indentation).
  - `parseLockfileSections(src: string): { packages: Record<string, true>; snapshots: Record<string, { optionalDependencies?: Record<string, string> }> }`: single-pass linear indentation scanner extracting top-level `packages:` keys (`indent === 2`), `snapshots:` keys (`indent === 2`), and each snapshot's `optionalDependencies:` map (`indent === 6` under `optionalDependencies:` at `indent === 4`), normalizing single/double-quoted lockfile keys cleanly and rejecting non-mapping / malformed documents.
- `tools/check/src/yaml-lite.test.ts`:
  - Unit tests covering all frontmatter scalar/array/comment/escape/error edge cases and lockfile parsing (quoted scoped keys, inline `{}` empty entries, missing Linux optionalDependencies detection, malformed input rejection).
  - Full-repo golden test verifying `parseFrontmatter` parses every file in `docs/tasks/*.md` and `docs/decisions/*.md` cleanly and `parseLockfileSections` parses the real repository `pnpm-lock.yaml` with exact `workerd` / Linux-twin parity.
- `tools/check/src/{decisions.ts,tasks.ts,lockfile.ts}`:
  - Replace `import { parse } from 'yaml'` with `parseFrontmatter` / `parseLockfileSections` from `./yaml-lite.ts`.
- `tools/check/package.json` & `pnpm-lock.yaml`:
  - Delete `"dependencies": { "yaml": "2.9.1" }` from `tools/check/package.json` and regenerate `pnpm-lock.yaml` (`vite@8.3.8` declares `yaml` strictly as an optional peer, so `yaml@2.9.1` drops completely from `pnpm-lock.yaml`).

## Steps

1. Write tests first in `tools/check/src/yaml-lite.test.ts` covering frontmatter scalars, block lists, inline flow arrays, quoted strings/escapes, inline `#` comments, CRLF, syntax errors, lockfile `packages:`/`snapshots:`/`optionalDependencies:` extraction, and full-repo parsing of all `docs/tasks/*.md`, `docs/decisions/*.md`, and `pnpm-lock.yaml`.
2. Implement `tools/check/src/yaml-lite.ts` (`<= 600` LOC, targeting `~120–180` LOC, zero dependencies, using `Object.create(null)` or `Object.hasOwn` to prevent prototype pollution on untrusted keys like `__proto__`).
3. Switch `tools/check/src/decisions.ts`, `tools/check/src/tasks.ts`, and `tools/check/src/lockfile.ts` from `yaml` to `./yaml-lite.ts`.
4. Ensure `#5692` is merged into `origin/main` (merge `origin/main` if staging in parallel), remove `"yaml": "2.9.1"` from `tools/check/package.json`, and run `pnpm install` to regenerate `pnpm-lock.yaml`.
5. Confirm with a workspace scan that **0** `package.json` files declare any non-workspace runtime `dependencies` and `yaml@2.9.1` is absent from `pnpm-lock.yaml`.
6. Run `pnpm --filter @arcward/tool-check test:node`, `node tools/check/src/cli.ts`, and `pnpm check --strict`. Record before/after lockfile stats and parser timing in `docs/log/YYYY-MM-DD-deps-remove-yaml-zero-runtime-deps.md`.

## Definition of done

- Zero non-workspace runtime `dependencies` exist across all 29 workspace `package.json` files, and `yaml` is completely absent from `pnpm-lock.yaml`.
- `tools/check/src/yaml-lite.ts` has comprehensive unit & full-repo equivalence tests (`yaml-lite.test.ts`), passes all existing `checks.test.ts` cases unchanged, and guards against prototype-pollution keys.
- `checkLockfile` continues verifying Linux CI optional binary twins identically.
- PR carries the `dependencies` label and `pnpm check --strict` passes cleanly. (Tooling change — no visible change on the game page.)

## Out of scope

- Replacing `turbo` (`#5694`) or `@cloudflare/vite-plugin` (`#5695`).
- Parsing arbitrary general-purpose YAML anchors/aliases/tags beyond frontmatter and `pnpm-lock.yaml`.
