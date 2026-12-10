# Four-tier quality ladder (Low / Medium / High / Ultra), smart integrated-GPU default, and auto-downshift

- Status: accepted
- Date: 2026-12-10
- Decided by: Paul (in conversation; confirmed on a decision card in the planning thread, 2026-12-10 22:59 UTC, option "Four levels, drop down automatically")
- Supersedes in part: `2026-12-10-lighter-graphics-offer` (its "offer, do not switch" rule)

## Context
Real-world playtesting on an Apple M1 Pro (16 GB RAM) showed `< 30 fps` under desktop multitasking when `apps/web/src/quality.ts` defaulted every desktop browser to `'high'` (`hero` tier: 4 shadow cascades at 2048px, 96 cloud steps, GTAO, contact shadows, opaque SSR, 2x Retina DPR). Only two tiers (`low` and `high`) existed, with no intermediate balanced step and no opt-in showcase maximum (`ultra`).

## Decision
1. **Expand the quality ladder to four selectable tiers (`low` | `medium` | `high` | `ultra`)** across `?q=low|medium|high|ultra`, the in-game Options panel, and mobile/desktop quality pickers:
   - **`low`**: mobile and low-power GPUs (current `laptop` baseline).
   - **`medium`** *(Balanced)*: intermediate preset tuned for smooth 60 fps on Apple Silicon and integrated laptop GPUs.
   - **`high`**: desktop discrete GPU 60 fps preset (current `hero` baseline).
   - **`ultra`**: opt-in showcase maximum for high-end discrete GPUs and screenshots.
2. **Smart hardware default on first load** (when no explicit `?q=` or saved user preference exists): default mobile to `low`, Apple Silicon / integrated laptop GPUs to `medium`, and discrete desktop GPUs to `high`.
3. **Keep fast automatic downshift** stepping down the ladder (`ultra -> high -> medium -> low`) when sustained over-budget frame / dynres-floor signals (`#4573`) detect GPU contention, while letting users manually pick any tier at any time.

## Consequences
- Tracked in `#4603` (additive `QualityPreset` contract in `packages/core` followed by smart GPU detection, 4-tier Options/URL wiring, and downshift integration on top of `#4573`).
- Laptop/M1 visitors get smooth 60 fps out of the box without giving up an opt-in `ultra` mode on fast hardware.
