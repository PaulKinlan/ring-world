# 2026-12-10 — Tool Dock Prototype, Cardinality, Control-Char, IME & Clean View Hardening

- **Agent:** `m2-world` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-ui-tool-dock-proto-cap-ime-clean-guards`
- **Scope:** `packages/ui/src/panels/tool-dock/{types.ts,panel.ts,panel.test.ts}`

## What changed

1. **Own-property, array, control-character, and cardinality guards (`types.ts`):**
   - Exported `MAX_TOOL_DOCK_ITEMS = 256` to bound DOM rendering from oversized event payloads.
   - Rejected arrays and enforced `Object.hasOwn` across every field of `normalizeToolDockDetail` and each item entry.
   - Stripped C0/C1/DEL control characters from normalized item strings and search queries, case-insensitively normalized `category`, and guarded `filterToolDockItems` against non-array `items` and non-string `query`.
2. **IME, Clean View, modal query, and lifecycle guards (`panel.ts`):**
   - Guarded `onDocKeyDown`, `searchInput` `keydown` (`ArrowDown`/`ArrowUp`/`Enter`), and `dialog` `Escape` `keydown` against `destroyed` and `isComposing || keyCode === 229` so CJK/IME composition cannot prematurely invoke or dismiss items.
   - Added `doc.body.classList.contains('aw-clean')`, `el.closest('.aw-clean')`, and 5th Clean View CSS selector parity (zero `!important`).
   - Wrapped `hasOpenModal` `doc.querySelector` in `try/catch` and guarded `dialog` `cancel` and backdrop `click` against `destroyed` and non-finite rects.
3. **Unit regression tests (`panel.test.ts`):**
   - Added pure-Node tests verifying array/prototype rejection, C0/C1/DEL stripping, case-insensitive categories, `MAX_TOOL_DOCK_ITEMS` cap, safe `filterToolDockItems`, and 5th Clean View CSS selector.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/tool-dock/`: 5 files, 0 issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/ui --project node`: 56/56 files, 245/245 PASS (`943 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/tool-dock/panel.browser.test.ts`: 1/1 PASS (`45 ms`)
