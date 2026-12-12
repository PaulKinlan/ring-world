# Docs: UI House Style & HUD Token Reference (#5335)

- **Date:** 2026-12-12
- **Issue:** `#5335`
- **Branch:** `antigravity/docs-5335-ui-house-style`

## Summary

Created the canonical UI house-style design document (`docs/design/67-ui-house-style.md`), indexed it in `docs/design/README.md`, and added a concise top-level pointer at `docs/house-style.md` (with zero duplicated token tables so it cannot drift).

## Ground Truth Verified (`origin/main` @ `146c7633a`)

- Checked open PRs for `docs/design/` numbers: `64` is taken by PR `#5382`, `65` and `66` are on `main`; assigned unused number **`67`**.
- Cataloged every `--aw-*` custom property directly from `packages/ui/src/style.ts` (default, `prefers-contrast: more`, and `forced-colors: active`), including `#5334`'s merged typography updates (`font-size: calc(0.875rem * var(--aw-sc))`, `line-height: 1.45`, and `.aw-badge` `font-size: max(0.82em, 0.6875rem)` `11px` floor).
- Documented adaptive scrim contrast bounds (`SCRIM_ALPHA_MIN = 0.76`, default `0.78`, max `0.88` from `packages/ui/src/scrim.ts`), responsive spacing and `44px` coarse-pointer touch targets, canonical z-index stacking ladder (`apps/web/src/hud/z-ladder.ts` / `tools/check/src/hud-z-ladder.ts`), static UI-hygiene guards (`tools/check/src/ui-hygiene.ts`), and the full `packages/ui/src/panels/` component inventory.
- Recorded Rule 1 (new HUDs reference `--aw-accent`, never introduce a new accent hex) and noted the verified pre-existing drift sites (`apps/web/src/first-light/boot.ts:85,95` `#38bdf8`; `apps/web/src/gpu-help/panel.ts:75-76,83` literal `#ffc872`).

## Checks

- `CI=true pnpm check` run on the final PR commit (recorded on the PR).
