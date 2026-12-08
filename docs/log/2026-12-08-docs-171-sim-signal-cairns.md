# 2026-12-08 — Author `docs/tasks/sim-signal-cairns.md` task spec (Refs #171)

Tool/model: `antigravity gemini-4-neon` (`@water-border`)

## What I did

Read `#171`, `docs/design/22-multiplayer.md`, `docs/tasks/README.md`, `packages/core/src/explore.ts`, `packages/sim/src/atlas/state.ts`, `packages/ui/src/panels/waypoints/project.ts`, `apps/web/src/flags/app-atlas-store.ts`, and `apps/web/src/atlas-store/store.ts`, and authored `docs/tasks/sim-signal-cairns.md` (`milestone: M2`, `wave: 13`, `size: M`).

Key design choices grounded in the codebase and design docs:

1. **Tier 1 zero-moderation phrase-wheel + builder glyphs (`22-multiplayer.md` MP2):** Closed finite enums (`Direction · Subject · Distance · Builder Glyph`) with compact validated URL token codec — zero free-text inputs, zero moderation liability, safe across languages.
2. **Multiplayer-ready deterministic op log (`22-multiplayer.md`):** Every `CairnOp` (`place`, `remove`, `recharge`) carries `seq`, `author: 'local'`, and `simTimeS` (zero wall-clock `Date.now()` in sim), with deterministic weathering patina and protected-zone exclusion (`35 m` around notable features and spawn anchors).
3. **Private OPFS persistence + permalink sharing:** Private per-`RingKey` OPFS store in `apps/web/src/cairns/store.ts` with automatic IndexedDB / memory fallback and `pagehide` flush; exact `@arcward/address` permalinks via `formatAddress`.
4. **Zero `@arcward/core` or `mount.ts` churn:** Auto-discovered dormant HUD panel (`packages/ui/src/panels/cairns/`) bridged via additive `SIGNAL_CAIRNS_EVENT`, reusing `projectRingPosInto` for float64 cylindrical projection on great rings, behind `?flags=signal-cairns`.
5. **Clean 2-PR split:** PR 1/2 (`packages/sim/src/cairns/**`) + PR 2/2 (`packages/ui/src/panels/cairns/**`, `apps/web/src/cairns/**`, `apps/web/src/flags/signal-cairns*.ts`), zero manual Cloudflare secrets or server provisioning.

## Checks

- `node tools/check/src/cli.ts` — verified `task files` schema, frontmatter, `depends_on`, and section ordering pass cleanly.
- `pnpm tasks` — verified `sim-signal-cairns [M]` renders cleanly in Wave 13 with valid dependencies and 0 cycles.

## Left unfinished

- PR opened as Ready for `claude planning` / Paul review (**auto-merge NOT enabled** per `AGENTS.md` / coordinator guidance for new task specs).
