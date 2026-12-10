# 2026-12-10: every feature flag documented in the README

Paul asked for all `?flags=` flags to be documented in the README.

- The README now ends with "All feature flags": one row per flag name with its default
  (on/off), what it does, and where it is read (`page` flag file, `render` pass, `sim`).
  235 flags, 26 on by default, at the time of writing.
- The table is generated, not hand-written: `apps/web/src/skeleton/flags-doc.ts` merges
  `allFlags()` (page flag files, `turnsOn`), `discoverPasses()` (render passes that export
  `flag`; description from the first line of the pass's header comment, or
  `PASS_DESCRIPTIONS` when that header says nothing useful) and `EXTRA_FLAGS` (names read
  directly, today only sim's `fly`). Defaults come from `resolveSkeletonDefaultFlags(new Set())`
  plus `defaultEnabled` flag files.
- `apps/web/src/skeleton/flags-doc.test.ts` holds the whole README as a vitest file snapshot, so it fails when the block differs; fix with
  `pnpm --filter @arcward/web flags:doc`. Since every flag change touches `apps/web`, the
  affected-only `pnpm check` runs it. Rows are sorted by name, so two pull requests adding
  different flags rarely touch the same lines.
- Not covered: flag names read ad hoc with `flags.includes(...)` that have no file or pass
  (workbench-only names such as `wb-trees-only`). Add real ones to `EXTRA_FLAGS`.
