# How should survival mode play: difficulty, death, needs, time away and creatures (SM1–SM5)?

- Status: answered (see `docs/decisions/2026-12-13-survival-mode-design.md`)
- Asked: 2026-12-13 by Claude Code (Opus 5.5), for design `docs/design/75-survival-mode.md`
- Blocks: survival task files and issues (design 75, section 13); no survival code changes until answered

## Context
Opt-in gentle survival is decided (`docs/decisions/2026-12-09-survival-opt-in-with-lore.md`), and
a lot of survival code already exists behind `?flags=survival`, built from task files before any
design. Design 75 sets out how survival should feel and fit a ring whose time is real. Five
choices shape it. One question file, five cards.

## SM1. Difficulty and tone
a) **One Expedition setting, made harder or easier by the ring's condition** (pristine to wrecked).
   Trips need planning; mistakes cost time and things, not the save.
b) Cosy everywhere: needs are gentle and forgiving on every ring.
c) Expedition plus Gentle and Harsh presets the player picks.
d) Harsh: survival is the game.

Recommendation: (a). The ring becomes the difficulty, which makes rings feel different to
survive on; presets are a data change later if playtests ask.

## SM2. Death
a) **Wake at your last camp; what you carried stays where you fell, marked, until you fetch it.**
b) Wake at your last camp and keep everything; a death only costs time.
c) As (a), plus an optional one-life setting chosen when the save starts.

Recommendation: (a). It gives a death a cost and a reason to go back, without losing the save.

## SM3. Needs and how they show
a) **Water, food, warmth, and air where it is thin; shown by cues (sound, text, frost) instead of
   meters, with a "Check yourself" view and a setting for always-on meters.**
b) The same needs as always-on meters, as built today.
c) Water and warmth only for now; food later.

Recommendation: (a). Keeps the screen clear for the view, which is the point of the game.

## SM4. Time away and long nights
a) **Needs run only while you play; a camp is the safe place to stop; nights are never skipped,
   you play through them with fire and light or step away at camp.**
b) Survival saves keep their own faster clock so sleeping skips the night (single player only;
   those saves leave real ring time).
c) Needs keep draining while you are away, but you cannot die offline.

Recommendation: (a). Ring nights last hours to days of real time, and the real-time rule keeps the
sky the same for everyone.

## SM5. Creatures
a) **Not a danger in the first version: the land, weather and machinery are.**
b) Territorial creatures that warn, then charge and knock you down (no fighting back).
c) Predators that hunt you, which you scare off or escape.

Recommendation: (a). Readable creature danger needs animation and AI that do not exist yet; it is
the first addition once the needs loop is proven.
