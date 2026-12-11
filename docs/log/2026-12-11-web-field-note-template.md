# 2026-12-11: web-field-note-template (#4916)

Tool: Claude Code (Fable 5.2), Paul's Claude project, thread "Build field notes from a photo".

Task: `docs/tasks/web-field-note-template.md` (idea W9, design 49). Flag `field-notes`, off by
default. Try it: `arcward.app/r/amber-hollow?flags=field-notes`, then Shift+P.

## What I did

- `apps/web/src/field-notes/template/`:
  - `note.ts`: `templateNote(facts, seed)` writes two or three sentences from a
    `FieldNoteFacts` bundle: where the camera stands; then what is in the frame, or what lives
    here, or what the lens rests on; then the light and the weather. Each sentence has two to
    four shapes and the seed chooses between them. `photoNoteSeed(ringSeed, pose, timeS)` is a
    hash of the ring, the position to 8 m, the look to 0.05 rad and the time to two minutes, so
    the same photo gets the same note anywhere and the wording does not flicker while the
    camera is held still.
  - `model.ts`: `noteForPhoto(ctx, view)`, and the record of photos that have a note
    (localStorage `arcward.field-notes.v1`, newest hundred).
  - `ui.ts`, `band.ts`, `boot.ts`: the card, the note drawn across the top of a postcard, and
    the wiring.
- `apps/web/src/flags/web-field-note-template.ts` registers `field-notes` (off by default,
  lazy import).
- With the flag on, while photo mode is open:
  - the note for the current view sits at the end of the photo mode drawer and follows the
    view (checked every 750 ms; the card is redrawn only when the words change);
  - photo mode's own "Save Postcard PNG" saves the note with the photo: a record in this
    feature's store and a photo entry (`postcard` kind) in the field journal;
  - "Copy note" copies it; "Save postcard with note" saves a postcard with the note across the
    top and the usual address caption along the bottom.
- `apps/web/src/save-registry/stores.ts`: one `SAVE_SPECS` line for the new store (the save
  registry's tests require it). README flags table regenerated (261 flags).
- Design 49 says what is built.

## Choices I made

- **The store keeps no words.** A record is the ring's name, the pose and the time; the note
  is written again from the facts whenever it is shown. The journal entry is the same: it
  already holds the pose and the time. So a world file from someone else cannot bring their
  text into a note, a postcard or (later) a model's brief, and the journal's rule of no free
  text stands. The model task (#4917) will need to decide where a model-phrased note is kept;
  I would keep storing only the record and re-check anything shown.
- **Hooks, not edits.** `photo-mode`, `journal` and `postcard` belong to other tasks. This
  task listens for photo mode's own event and the click on its save button, sends the
  journal's own `log-entry` action (as vista hunts do), and makes its own postcard with the
  shared capture and compose functions. Nothing in those folders changed.
- **Voice** (FN2 default): plain naturalist, no jokes, jotted weather ("Broken cloud, a breeze
  blowing antispinward, 5 °C in autumn; it is dawn and the star is low.").
- A feature's kind is left out when its name says it ("Maborpi Ridge", not "Maborpi Ridge, a
  ridge"). Both rim headings read "toward the rim": the facts do not yet say which rim is near.

## Checked

- `note.test.ts`: every value of every fact one at a time against six baselines (over 20,000
  notes), and all 512 present/absent patterns of the nine facts with twelve value sets each
  (6,144 notes). Each note must be two or three sentences, each starting with a capital and
  ending with a full stop, with no doubled words, spaces or punctuation, no "a" before a
  vowel, no `undefined` or `null`, and at most 480 characters. Names in a note come only from
  the facts. Same facts and seed give the same note; a real photo on every ring and cylinder
  preset gives the same note from a fresh context.
- `model.test.ts`, `boot.test.ts`: the store (no words in or out, even from a doctored store;
  missing, broken and full storage), and the controller with stand-ins for the page.
- `ui.browser.test.ts` (Chromium): the card shows text as text, sits in the drawer or floats,
  buttons at least 36 px tall; the band darkens the top of a picture and leaves the bottom.
- In the running page (local dev server, headless Chromium, software GPU, 1280x720,
  `?flags=field-notes,photo-mode,field-journal&q=low`): Shift+P shows the note in the drawer;
  "Save Postcard PNG" gives "Note saved with this photo.", one record in the store and a
  `postcard` entry in the journal; "Save postcard with note" downloads
  `arcward-field-note-amber-hollow-<id>.png` with the note and the caption on it. No page
  errors. The picture itself is black in that file because this container has no real GPU to
  capture a frame from; that needs one look on a real machine.

## Ten photos and their notes

The bench scenes' first keyframes (`tools/bench/scenes/`), field of view 68.8 degrees, water
passed in. The address is the scene's own.

1. `flash-eclipse-pan` (`/r/amber-hollow?class=great&t=0.74`)
   > A photograph from the Bloom downs province, sector ba-bil, taken from about 300 m above the open sea. Sufo, a bark-skinned plant, grows here and there; Gigunli, a hard-shelled drifter, turns up here now and then too. A shadow square is sliding across the star; broken cloud, a strong wind blowing antispinward, 18 °C in summer.
2. `great-forest-walk` (`/r/greenwood?class=great&t=0.5`)
   > Taken on a rocky cliff in the Banded reach province, sector bul-bador. Ropibar, a bark-skinned plant, covers most of the ground here, with Buhe Leni and Pulhani among it; Bovokil, a hard-shelled grazer, is common here too. The star is high overhead under broken cloud, with a breeze blowing spinward, and the air at 5 °C in autumn.
3. `ref-first-light` (`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.268&look=0,9`)
   > Taken on rolling, grassy ground in the Bloom downs province, sector basne-gen. The growth here is mostly Niholsa, a glassy plant, mixed with Biskirhos and Gilipas; Gigunli, a hard-shelled glider, is common here too. It is dawn and the star is low; broken cloud, a breeze blowing antispinward, 5 °C in autumn.
4. `ref-from-the-ridge` (`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.38&alt=1000&look=10,-7`)
   > Taken from about 1 km above rolling, grassy ground in the Bloom downs province, sector basne-gen. The growth here is mostly Niholsa, a glassy plant, mixed with Biskirhos and Gilipas; Gigunli, a hard-shelled glider, is common here too. At 1 °C in winter, the star is well up under broken cloud, with a breeze blowing antispinward.
5. `ref-into-the-ground` (`/r/amber-hollow/fes-du?class=tuned&t=0.35&alt=175&look=14,4`)
   > A photograph from the Needle sea province, sector fes-du, taken from about 70 m above the edge of a river. In the frame: Mount Nopun Vasvol (a peak, about 610 m off) and the Dulhurlel Chasm (a canyon, about 1.1 km off). The star is well up under broken cloud, with a strong wind blowing antispinward, and the air at 5 °C in winter.
6. `ref-into-the-star` (`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.268&look=180,6`)
   > A photograph from the Bloom downs province, sector basne-gen, taken on rolling, grassy ground. In the frame: Maborpi Ridge (about 110 m off), Garlal Lookout (about 370 m off) and Saldel Lunku Ridge (about 130 m off). Broken cloud, a breeze blowing antispinward, 5 °C in autumn; it is dawn and the star is low and in the frame.
7. `ref-under-the-plate` (`/r/amber-hollow/dos-ne?class=great&t=0.752&look=0,6`)
   > The Banded reach province, sector dos-ne: the camera is on a rocky cliff. The picture takes in Honze Rolfi Strand, a stretch of shore about 460 m off to spinward, and the Menganhar Watch and Sestegen Shore beyond. Broken cloud, a breeze blowing antispinward, 14 °C in summer; a shadow square is sliding across the star.
8. `river-noon` (`/r/amber-reach?class=small&t=0.5&flags=render-water`)
   > The Blue shelf province, sector ba-bil: the camera is on a rocky cliff. The growth here is mostly Lolpo Husso, a bark-skinned plant, mixed with Talrirfus; Kendise, a hard-shelled animal, turns up here now and then too. At 7 °C in winter, the star is high overhead under an overcast sky, with heavy rain, a breeze blowing spinward, haze and a storm cell nearby.
9. `stormy-sea` (`/r/tidewater-basin?class=bishop&t=0.34&flags=render-water`)
   > Taken at the water's edge in the Banded reach province, sector ba-bil. The growth here is mostly Mudina, a bark-skinned plant, mixed with Lindilfar; Pungake, a furred drifter, turns up here now and then too. Broken cloud, a strong wind blowing antispinward, 19 °C in winter; the star is well up.
10. `waterfall` (`/r/amber-hollow?class=tuned&t=0.45`)
   > Taken from about 580 m above a steep, snow-covered slope in the Redwold province, sector bir-nis. The picture takes in Visralga Overlook, a lookout about 1.6 km off toward the rim, and Rohu Zinpol Spine and the Mekose Crest beyond. The star is high overhead; an overcast sky, light snow, a strong wind blowing rimward, -12 °C in winter.

## Not done, and found

- The journal panel does not show the note beside a photo entry, and photo mode's own postcard
  does not carry it (the separate button does). Both need a small hook in files other tasks
  own; filed as #5061 rather than edited here.
- No look at a real-GPU postcard with the band on it (see above).
- The on-device model (#4917) is group 2 and not started.
