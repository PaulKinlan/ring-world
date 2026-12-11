# First-time player feedback (2026-12-11)

- Source: a playtester who describes themselves as "not what you'd call a gamer", passed on by
  Paul on 2026-12-11. Played arcward.app on a laptop with Intel graphics (Windows/Chrome for
  the main session, then Chrome on Kubuntu for the Linux report). Their screenshots were not
  shared with us.
- Triage: Claude (Opus 5.5), checking each point against arcward.app at 1440x900 in headless
  Chromium (no GPU, so HUD only) and against `main` at 9f6ca9b.
- Paul's guidance for the Linux point: "I'm ok if it's just a warning we offer to people on how
  to fix it."

## What they said, what we found, and the issue for each

| # | Feedback (summary) | What we found | Issue |
|---|---|---|---|
| 1 | Panels open far from the button that opened them (Tools on the right, tool options on the left). Group Tools with Foot/Fly. | Stamp Kit and Builder Kit open in the left column, the whole screen away from the Tools dock; with Build open the left column runs past the bottom of a 900 px window. | #4827 (layout choice carded to Paul) |
| 2 | Radio-style and checkbox-style buttons look alike apart from yellow vs blue. | All are `aria-pressed` pills with the same shape; colours also differ between the HUD and Options. Several tools can be on at once. | #4828 |
| 3 | Took "Use lighter graphics"; unsure how they would have changed it later. | Only the card body mentions Options; the Options row is called "Render Quality: High / Low", not "lighter". Auto step-down (#4603) makes this more pressing. | #4829 |
| 4 | Liked the dig cursor changing; make it more pronounced. | Reticle meaning rests on cyan / dashed grey / amber colour of a 24 px ring. | #4830 |
| 5 | Chrome's "press Esc to show your cursor" banner outshines our small "Tab for cursor" hint; Tab is the better key. | Our hint is a dim 0.88em pill directly under Chrome's banner and fades after 3.5 s. | #4831 |
| 6 | Build felt clunky: no preview, placed instantly, once placed out of view, repeated clicks gave an "error" sound. | Parts are placed at the player's own position, not at the aim point, with no preview; repeated clicks stack parts in the same cell. The "error" sound is unconfirmed. | #4832 |
| 7 | Could not move or adjust a part after placing it. | Only Remove (nearest to the player) and Undo exist. | #4833 |
| 8 | Linux (Kubuntu, Flatpak Chrome, Intel + NVIDIA): WebGPU adapter error; worked only when Chrome was forced onto the Intel GPU (`DRI_PRIME`, `VK_LOADER_DRIVERS_SELECT`, Wayland). | A null adapter shows only a red "The renderer stopped: no WebGPU adapter" banner over a black world; the non-WebGPU preview runs only when `navigator.gpu` is missing. | #4834 |

## Decisions

- Panel layout (#4827): Paul chose "play controls together on the right" (2026-12-11),
  recorded in `docs/decisions/2026-12-11-hud-play-controls-on-the-right.md`.
- Linux adapter failure (#4834): Paul chose a troubleshooting warning, not a code workaround
  (2026-12-11).
