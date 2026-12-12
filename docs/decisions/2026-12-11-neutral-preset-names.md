# 2026-12-11. Neutral preset and habitat names

- Status: proposed
- Date: 2026-12-11
- Decided by: proposed by Antigravity (`ui-craft`) on `#4855`; awaiting Paul

## Context

Arcward's worlds and rings should use original hard-SF geometry names rather than names from other fiction works (`#4855`, `#8544`). Previously on `main`:

- `packages/ringspec/src/presets.ts` named cylinder presets `islandThree`, `islandThreeBanded`, `rama`, and `heavensRiver` with author/book citations in comments.
- World Lab (`packages/ui/src/panels/world-lab/`), the O'Neill HUD (`apps/web/src/oneill-cylinder/`), Ring Atlas (`apps/web/src/ring-atlas/types.ts`), Flag Hub / Options Drawer (`apps/web/src/flag-hub/presets.ts`, `apps/web/src/options-drawer/preferences.ts`), and the default-page ring picker (`apps/web/src/oneill-cylinder/ui-bridge.ts`) displayed `"Island Three"` and `"Rama"`.
- `"Niven scale"` / `"Niven rings"` appeared in `packages/content/src/ring-classes/great.json`, `packages/render/src/sky/presets.ts`, and `packages/ui/src/panels/ring-picker/orrery.ts`.

Per `docs/decisions/0008-shareable-world-urls.md`, existing shareable URLs (`?cylinder=...`, `?preset=...`, `/r/...`, `/w/...`) and existing preset keys must continue resolving cleanly. General hard-SF engineering terms (`O'Neill cylinder`, `Bishop ring`, `Topopolis`) remain acceptable.

## Decision

1. **Neutral canonical preset keys & player-facing labels:**
   - `closedCylinder` (`closed-cylinder`, label **Closed Cylinder** / **Closed Cylinder · Continuous**): `6.4 km × 32 km` continuous `360°` closed cylinder (`1 g`, `oneill-habitat-v1`). Replaces `islandThree` / `"Island Three"`.
   - `bandedCylinder` (`banded-cylinder`, label **Banded Cylinder** / **Banded Cylinder · 3+3**): `6.4 km × 32 km` 3-land / 3-window closed cylinder (`bands: 6`, `oneill-banded-v1`). Replaces `islandThreeBanded` / `"Island Three (Banded)"`.
   - `deepCylinder` (`deep-cylinder`, label **Deep Cylinder** / **Deep Cylinder · 49 km**): `16 km × 50 km` enclosed dark-sea cylinder (`0.7 g` / `1 g`, `oneill-habitat-v1`). Replaces `rama` / `"Rama"`.
   - `topopolis` (`topopolis`, label **Topopolis**): `177 km × 500 km` four-river closed habitat (`0.86 g`, `topopolis-v1`). Replaces `heavensRiver` / `"Heaven's River"`.
   - **Great Ring scale description:** replace `"Niven scale"` / `"Niven rings"` with `"Star-centred great scale"` / `"Star-centred scale"` / `"great rings"`.
2. **Legacy URL & API alias preservation (`0008`):**
   - `cylinderPresets` in `@arcward/ringspec`, `ONEILL_CYLINDER_PRESETS` in `@arcward/render`, `presetById` / `normalizeWorldLabDetail` in `@arcward/ui`, and `resolveInitialCylinderSelection` / `buildOneillPresetUrl` / `select` in `apps/web/src/oneill-cylinder` continue accepting `'islandThree'` / `'island-three'`, `'islandThreeBanded'` / `'island-three-banded'`, `'rama'`, and `'heavensRiver'` / `'heavens-river'` and mapping them to the exact same specs and canonical neutral IDs.
   - `cylinderPresets` and `ONEILL_CYLINDER_PRESETS` expose legacy keys as non-enumerable own properties so callers inspecting `{ ...presets, ...cylinderPresets }` iterate only the 4 canonical presets without duplication, while `CURATED_RING_KEYS` in `apps/collector/src/mcp/id-alias.ts` uses `Object.getOwnPropertyNames(cylinderPresets)` so legacy slugs also stay curated.

## Consequences

- Every player-facing menu, label, showcase card, summary, and flag description displays neutral Arcward geometry terms, while existing URLs and downstream package callers stay compatible.
- **Paul's options when reviewing:**
  - *Accept as proposed* — keeps **Closed Cylinder**, **Banded Cylinder**, **Deep Cylinder**, **Topopolis**, and **Star-centred great scale**.
  - *Tweak a name* — e.g., prefer **Cylinder (Option A)** / **Cylinder (3+3 Windows)** or rename `Banks scale` / `Halo scale` in `orbital.json` / `small.json` in a follow-up.
