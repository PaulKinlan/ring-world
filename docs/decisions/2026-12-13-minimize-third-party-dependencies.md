# Minimize Third-Party Dependencies

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul Kinlan (2026-12-13, directly requested in conversation as a standing rule in `AGENTS.md`)
- Related: `AGENTS.md` (Rules 5, 10, and 12), `docs/design/73-lean-zero-dep-build-and-worktree-architecture.md`, `docs/decisions/2026-12-13-lean-zero-dep-build-and-worktree-architecture.md`, `docs/decisions/2026-12-08-dependency-minimum-age.md`

## Context

Arcward's browser client and Cloudflare Worker already ship with zero third-party runtime packages, and Wave 41 (`docs/design/73-lean-zero-dep-build-and-worktree-architecture.md`, `docs/decisions/2026-12-13-lean-zero-dep-build-and-worktree-architecture.md`) extended that discipline across the entire repository:

- `#5693` replaced `yaml` in `tools/check` with a small zero-dependency parser (`tools/check/src/yaml-lite.ts`), reaching **zero third-party runtime dependencies** across all workspace packages, apps, and tools.
- `#5692` deduplicated `workerd`/`miniflare`, enabled pnpm's host-shared global virtual store, and dropped a duplicate `playwright` declaration.
- `#5694` replaced `turbo` with a focused, zero-dependency native topological DAG runner (`workspace-tasks.json` + `tools/check/src/dag/`), eliminating unbounded multi-gigabyte `.turbo/cache` bloat.
- `#5695` replaced `@cloudflare/vite-plugin` with a direct collector dev proxy (`apps/web/dev/collector-proxy.ts`), cutting cold Vite dev boot time and severing extra native binary chains from frontend dev/test servers.

This left only 11 third-party `devDependencies` at the workspace root. Every third-party dependency still carries real ongoing costs: supply-chain attack surface, multi-worktree `node_modules` bloat, registry delay friction under the 24-day minimum release age policy (`docs/decisions/2026-12-08-dependency-minimum-age.md`), and performance or optimization ceilings that focused in-repo code and modern Node/Web platform APIs avoid.

On 2026-12-13, Paul Kinlan explicitly requested codifying this principle as a standing rule in `AGENTS.md` so every contributor and AI agent follows it by default.

## Decision

Add **Rule 12** ("As few third-party dependencies as possible") to `AGENTS.md`, establishing the following standing policy across the repository:

1. **Zero third-party runtime dependencies:** Keep zero third-party `dependencies` across all workspace packages, apps, and tools.
2. **Aggressively minimize dev/build dependencies:** Treat third-party `devDependencies` as a strict budget, not a convenience layer.
3. **Prefer platform built-ins and focused internal helpers:** Reach for Node (`>= 22.18`) and Web platform built-ins or small, audited, zero-dependency in-repo helpers before considering an external package.
4. **High bar for any new dependency:** Before adding any third-party package, justify in writing why platform built-ins or a small internal helper cannot meet the requirement, land it in a dedicated small `dependencies` pull request (Rule 5 / Rule 8), and respect Rule 10 (exact version pins, at least 24 days old, no `minimumReleaseAgeExclude` without Paul's approval).
5. **Continuous pruning:** Contributors and agents should actively look for safe opportunities to remove slow, redundant, or risky existing third-party dependencies (while keeping gated architectural removals such as Design 73 §6 Tier 3 behind Paul's approval).

## Consequences

- `AGENTS.md` Rule 12 makes dependency minimalism an explicit, discoverable requirement alongside Rule 10 (24-day minimum release age) and Rule 5 (isolated `dependencies` PRs).
- New features and tools default to Node/Web built-ins and small zero-dep workspace utilities, keeping `node_modules`, lockfile diffs, cold-start latency, and supply-chain exposure small across parallel worktrees.
- Existing dev/build dependencies remain under ongoing scrutiny for safe elimination whenever built-ins or small in-repo replacements are faster, leaner, and easier to audit.
