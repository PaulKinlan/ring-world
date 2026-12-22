# Sidekick building security regressions — fleet implementer

Weekly security audit playbook (#7203): run `pnpm check` with
`apps/web/src/sidekick/redteam-build/` in scope. Check shared-world context,
owner provenance, modification permission, part limits and layout isolation.
For the focused audit run `pnpm --filter @arcward/web exec vitest run --project node src/sidekick/redteam-build`.

- Check that hostile metadata fails closed, raw contact IDs are aliased, and
  neither a foreign command nor a sim event can authorise a shared-world edit.
  Six owner modifications pass; the seventh is blocked until the minute turns.
- Run the real QuickJS worker handler against loop, allocation and prototype
  limits and require a clean subsequent blueprint.
- Through the public sim worker, reject an empty owner task, observe eight of
  nine parts before refill, then verify that the owner's editable selection
  cannot be modified by the next player even with land permission.

All four tests passed with #7460 (`719469f9f`) temporarily merged locally;
focused TypeScript and Biome checks passed. Before that worker integration,
main emits no build state at all. #7468 was closed in favour of the worker
route. Draft #7467 needs #7460 landed and a full `pnpm check` on the merged
head. No shipped code or flag defaults changed.
