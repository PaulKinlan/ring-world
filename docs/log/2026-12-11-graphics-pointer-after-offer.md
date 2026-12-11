# 2026-12-11: where to change graphics after the offer (#4829)

A first-time player took "Use lighter graphics" and could not tell where to change it later.

## Plan

- After either answer on the offer card, a short note says what the graphics are now set to
  and that ⚙ Options changes it, with an Open Options button that lands on the quality row.
- Options calls the row "Graphics quality" and names Low as the lighter level, so the card
  and Options use the same words.
- The note for automatic stepping down belongs with #4603; the note is written so that work
  can call it.

## Log

- Claimed #4829.
- Tests first (seen failing): `apps/web/src/perf-offer/note.browser.test.ts`, two assertions in
  `offer.browser.test.ts`, and the Options row in `packages/ui/src/panels/options/panel.browser.test.ts`.
- `apps/web/src/perf-offer/note.ts`: `showGraphicsNote(doc, 'lighter' | 'kept')`. A manual
  popover at the card's position, 14 s, with Open Options and Got it. While it shows, the
  ⚙ Options button is ringed. `offer.ts` shows it after either answer and removes it on stop.
- Options: the row is now "Graphics quality", the low level reads "Low (lighter)" and a hint
  says Low is what the slow-device card suggests. `arcward:options-open` accepts
  `focus: 'quality'`: the row is scrolled to, outlined for 4 s and the level in use gets focus.
  The four-level picker (flag) keeps its level names and gains the same hint.
- Not here: a note when quality steps down by itself. That is #4603's; it can call
  `showGraphicsNote` (a kind for "stepped down" would be added there).
- Checked in the page without a GPU: note, ring on Options, and landing on the row.
