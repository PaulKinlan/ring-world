# Static `#5106` / `#6208` UI-Hygiene Gate in `tools/check`

- **Date:** 2026-12-09
- **Tool / Model:** Antigravity (`light`)
- **Branch:** `antigravity/feat-check-ui-hygiene-static-gate` (`Refs #2047, #5106, #6208`)
- **Scope:** `tools/check/src/{ui-hygiene.ts,ui-hygiene.test.ts,cli.ts}`, `docs/log/2026-12-09-feat-check-ui-hygiene-static-gate.md` (`0` edits to `apps/web/**`, `packages/**`, lockfile, or `.github/workflows/**`)

## Summary of Changes

1. **`tools/check/src/ui-hygiene.ts` (`checkUiHygiene`):**
   - Scans non-test runtime TypeScript files under `apps/web/src/**/*.ts` (excluding `*.test.ts`, `*.browser.test.ts`, and `*.d.ts`) across 4 `#5106` / `#6208` hygiene rules:
     1. **Unsafe HTML writes:** Rejects `.innerHTML =`, `.innerHTML +=`, `.outerHTML =`, and `.insertAdjacentHTML(` outside comments/strings (`stripNonCode`).
     2. **CSS `!important`:** Extracts string and template literals (`stripCommentsPreserveStrings` + `extractStringSpans`) and rejects `!\s*important\b` inside CSS-context strings (`[:;{}]|<style\b`), avoiding false positives on TypeScript `!important` boolean negations and capping pre-existing `origin/main` occurrences via `LEGACY_CSS_IMPORTANT_ALLOWLIST` (`ecology/boot.ts: 1`, `expedition/boot.ts: 1`, `first-light/boot.ts: 1`, `interaction-v2/boot.ts: 2`; `0` allowed anywhere else).
     3. **`.aw-ui[hidden]` selectors:** Rejects `.aw-ui[hidden]` inside string/template literals while capping the sole pre-existing `apps/web/src/flag-hub/boot.ts` (`1`) occurrence (`LEGACY_WEB_AW_UI_HIDDEN_ALLOWLIST`).
     4. **`aw-ui` root class collisions (`#6208`):** Rejects `className =`, `setAttribute('class', ...)`, and `classList.{add,toggle,replace}(...)` on elements that combine `aw-ui` with a panel class (`aw-<name>`) or `data-panel=`/`dataset.panel` (both same-call and split-statement on the same identifier), while permitting `.aw-ui.aw-clean` / `body:has(.aw-ui.aw-clean)` / `.aw-ui button.aw-*` selectors cleanly.
2. **`tools/check/src/cli.ts`:**
   - Wired `checkUiHygiene(root)` into `runAll(root)` and added `ui-hygiene` to the passed summary line.
3. **`tools/check/src/ui-hygiene.test.ts`:**
   - Verified clean pass on the entire `origin/main` repository (`checkUiHygiene` + `runAll`), compliant `#5106`/`#6208` fixtures, rejection across all 4 rules (all 6 `aw-ui` collision variants), and legacy allowlist cap enforcement.

## Verification (Post-Final-Edit)

- `pnpm exec biome check --write tools/check/src/{ui-hygiene.ts,ui-hygiene.test.ts,cli.ts}` -> PASS
- `pnpm --filter @arcward/tool-check exec tsc --noEmit -p tsconfig.json` -> PASS
- `pnpm --filter @arcward/tool-check exec vitest run` -> PASS (`9/9` files, `54/54` tests; `ui-hygiene.test.ts` `4/4`)
- `node tools/check/src/cli.ts` -> PASS
