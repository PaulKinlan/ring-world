# 2026-12-10: Scrub external IP terms from user-facing UI modules (`#8544`)

Tool: Antigravity (`gemini-flash-next`). Refs `#8544`.

## Scope & changes

Scrubbed external book/game IP terms out of visible user-facing UI labels, titles, descriptions, geometry classes, and copy across 8 `@arcward/web` UI modules (`52 -> 8` matches in `LEGACY_IP_HYGIENE_ALLOWLIST`, `-44` hits removed) and fixed the `Open Open Ring` subtitle string interpolation in `apps/web/src/field-guide/boot.ts`:

- `apps/web/src/field-guide/entries.ts` (`16 -> 1`): `FieldGuideHabitatClass` updated to `'Open Ring' | 'Island Three' | 'Deep Cylinder'`, entry `'open-ring-horizon'` (`Open Ring Spinward Horizon`), `ring-v1` label `'Standard Open Ring'`, `fist-of-god-v1` label `'Caldera Impact Spire'`, and empty-name fallback `'Open Ring'`. Retained canonical generator key `id: 'fist-of-god-v1'` (`1` hit).
- `apps/web/src/field-guide/boot.ts`: updated `subEl` non-cylinder subtitle from `Open ${latest.habitatClass}` to `${latest.habitatClass}`.
- `apps/web/src/field-guide/live-discoveries.ts` (`1 -> 0`): `'Open Ring Orbital View'`.
- `apps/web/src/expedition-journal/model.ts` (`17 -> 3`): `HabitatGeometryClass` updated to `'Open Ring' | 'Island Three' | 'Deep Cylinder'`, `'ring-v1': 'Classic Open Ring'`, `'fist-of-god-v1': 'Caldera Impact Spire'`, markdown fallback `'Open Ring'`. Retained canonical parser/key matches `'fist-of-god-v1'`, `'rama-sea-v1'`, and legacy JSON migration check `rawHab === 'Rama' -> 'Deep Cylinder'` (`3` hits).
- `apps/web/src/expedition-journal/boot.ts` (`1 -> 0`): `stampHabitatEl.textContent = 'Open Ring'`.
- `apps/web/src/expedition-journal/live-hooks.ts` (`1 -> 0`): `'Open Ring Orbital View'`.
- `apps/web/src/fast-travel/model.ts` (`7 -> 2`): `'ring-v1'` -> `'Classic Open Ring'`, `'fist-of-god-v1'` -> `'Caldera Impact Spire'`, fallback `'Open Ring'`, vista tagline updated. Retained canonical generator keys `'fist-of-god-v1'` (`2` hits).
- `apps/web/src/flag-hub/presets.ts` (`8 -> 2`): scrubbed all visible descriptions (`m6-beyond-ring-showcase`, `world-lab`, `ring-minimap`, `flight-autopilot`, `rim-spires`, `arch-earthshine`). Retained `?flags=ringworld-flight` query flag keys (`2` hits).
- `apps/web/src/controls-guide/bindings.ts` (`1 -> 0`): `'Open Ring · O’Neill 3+3 Banded · Deep Cylinder · 13+ Generators'`.
- `tools/check/src/ip-hygiene.ts`: removed 4 zero-hit entries and shrunk the remaining 4 caps in `LEGACY_IP_HYGIENE_ALLOWLIST`.
- Updated unit test assertions in `apps/web/src/field-guide/field-guide.test.ts` and `apps/web/src/expedition-journal/expedition-journal.test.ts` (including verifying legacy `"habitatClass":"Ringworld"` JSON migration).

## Verification (off-GPU)

- `node --experimental-strip-types tools/check/src/cli.ts`: `19/19` repo checks passed (incl. `ip-hygiene`).
- `@arcward/tool-check`: `14/14` test files (`104/104` tests) passed.
- `@arcward/web` `field-guide`, `expedition-journal`, `fast-travel`, `flag-hub`, `controls-guide` Node tests (`6/6` files, `57/57` tests) passed; full `pnpm check --browser=none` & `[chromium-slot]` full `pnpm check` next.
