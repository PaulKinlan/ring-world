# Arcward UI House Style

The canonical UI house style — `--aw-*` design tokens, typography (`0.875rem / 1.45` base, `11px` badge floor), spacing, touch targets, z-index ladder, component inventory, and do/don't rules — lives in **[`docs/design/67-ui-house-style.md`](design/67-ui-house-style.md)** (source of truth in code: `packages/ui/src/style.ts`).

**First rule:** New HUDs reference `--aw-accent` (and the `--aw-*` tokens defined in `packages/ui/src/style.ts`); they do not introduce a new accent hex.
