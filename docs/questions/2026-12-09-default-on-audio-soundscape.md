# Should the procedural M2 soundscape turn on by default with the M1.5 living world?

- Status: answered (see `docs/decisions/2026-12-09-default-on-audio-soundscape.md`)
- Asked: 2026-12-09 by `[antigravity gemini-4-neon]` (`m2-audio`), for `audio-soundscape` (`#178`, `#1132`)
- Blocks: nothing yet (work continues cleanly behind `?flags=audio-soundscape`)

## Context

`#1080` promoted the 16-pass M1.5 living-world visual stack to default-on on bare `/` (`docs/decisions/2026-12-08-default-m15-visual-stack.md`), while procedural soundscape (`?flags=audio-soundscape` — wind, rim-wall shear, upper-slab thin-air hiss, cave/canyon acoustics, spatial coastal surf/rivers/waterfalls, living canopy & chorus, craft slipstream, shadow-edge stillness, and WCAG 2.2 AA directional captions) remains opt-in behind a query flag. Starting audio strictly on the first user gesture satisfies browser autoplay rules (`docs/design/31-onboarding.md`), and the AudioWorklet runs at ~0.05 ms per 128-frame quantum with zero downloads; however, enabling it on bare `/` affects first-visit audio expectation and places the captions/mute affordance in the HUD.

## Options

a) **(Recommended) Default-on after first gesture, with a quiet compact mute + captions toggle in the HUD (opt-out via `?flags=no-audio-soundscape`).** Every visitor to `arcward.app` hears the living ringworld automatically once they click or move, with one-click mute and captions toggle and zero autoplay errors.
b) **Default-on muted until unmuted.** Mounts the compact soundscape mute/captions pill on bare `/` starting muted (`AudioContext` not started until the player clicks Unmute), keeping bare `/` silent by default while making soundscape one click away.
c) **Keep behind `?flags=audio-soundscape` until Paul listens and signs off.** Leaves bare `/` completely silent and HUD-unchanged until M2 audio (including footsteps `#1172` and rain/thunder `#1189`) is auditioned live.

## Recommendation

Option **a)** once `#1131`/`#1132` (spatial water/waterfalls, living biome chorus, canyon echo, and true high-altitude envelope) land on `main` and a compact mute toggle sits cleanly alongside the existing `audio-captions` toggle (`prefers-reduced-motion` + Clean View aware). Until Paul answers, work continues safely behind `?flags=audio-soundscape` (option **c**) so bare `/` visual baselines and first-visit silence remain untouched.
