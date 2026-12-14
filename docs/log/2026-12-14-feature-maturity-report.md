# 2026-12-14 — feature maturity report (#5991)

Issue #5991 (Arcward audit A01): give maintainers a usable feature inventory built from the
existing flag registry, with a "needs attention" view, without changing the existing hard checks.

## Plan

- New advisory tool under `tools/check/src/flag-maturity/`: static parsing of
  `apps/web/src/flags/*.ts` (no game imports), an optional evidence file for facts the code cannot
  show (devices, budgets, persistence, graduation criteria), JSON and Markdown output, and a
  local CLI with a fixed reference date.
- `flag-lifecycle.ts` stays authoritative and unchanged; its errors are folded into the report,
  and the legacy exemption list is read, never extended.
