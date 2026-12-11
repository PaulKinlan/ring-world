# 2026-12-11: sim-field-note-facts (#4915)

Tool: Claude Code (Fable 5.2), Paul's Claude project, thread "Build field notes from a photo".

Task: `docs/tasks/sim-field-note-facts.md` (idea W9, design 49). Library only: nothing on the
page calls it yet and no flag is added here (`field-notes` arrives with #4916).

## What I did

- `packages/sim/src/field-notes/`:
  - `fieldNoteFacts(ctx, pose, fovDeg, timeS, options?)` returns a `FieldNoteFacts` bundle:
    the address sector, the province, the lie of the land under the camera, what the middle of
    the picture lands on (ground, water, arch or sky), up to three named features in the frame
    with bearing, offset from the middle and distance, up to four lineages (plants from the
    province's assemblage, with at least one slot kept for an animal that suits the climate),
    the weather, the season, the star (scheme, phase, how much shows, where it stands, whether
    it is in the picture) and the eclipse state. Pure; never throws on a bad pose, lens or time.
  - `prepareFieldNoteFacts(ctx, near?)` does the slow cached parts ahead of time (the ring's
    tree of life and fauna catalogue; the feature cells round a place). Call it when photo mode
    opens.
  - `fieldNoteFactsAreGenerated(ctx, facts)`: the runtime check that a bundle holds no foreign
    text (below).
  - `fovDeg` is the vertical field of view; the picture is taken as 16:9 unless
    `options.aspect` says otherwise.
- Sources, all public functions as merged: `provinceBlendAt`, `heightAt`, `materialAt`,
  `featuresNear`, `vistaSightBlocked`, `generateTreeOfLife` + `provinceAssemblage`,
  `generateFaunaCatalog` + `climateInto`, `weatherAt` (which carries the season phase),
  `lightAt`, `sectorNameAt`, `featureName`. Water under the camera and in the frame is read
  only when the caller passes `options.water` (`createWater(ctx)`); ground after digging only
  when the caller passes `options.heightAt`. `features`, `lineages` and `weather` can each be
  switched off, and then contribute nothing. A wrecked or airless ring has no lineages and no
  weather.
- `packages/sim/src/index.ts` gained its one generated line (`gen-exports`).
- Design 49 says what is built.

## No player text, twice over

- By type: every string in `FieldNoteFacts` is a closed union, a `ContentWord` (a province
  style or material key from the game's own content tables) or a `GeneratedName` (made from a
  seed that sits beside it in the bundle). Both are branded, so a plain `string` fits nowhere;
  a test proves `string` is not assignable to any string in the bundle.
- At run time: `fieldNoteFactsAreGenerated` walks a bundle and accepts a string only if it is
  in the fixed vocabulary, is in this ring's content tables, decodes as a sector address, or
  comes out the same when the name is made again from its seed. Unknown arrays, deep nesting,
  non-plain objects and non-finite numbers are refused. The model task (#4917) should run it on
  any bundle before it goes into a brief.

## Choices I made (none constrain later work beyond this folder)

- The middle of the picture is found by a short march over the ground (2 m steps growing by
  12%, out to 6 km) and then the ring's arch by geometry, not by `surveyView`. I measured
  `surveyView` at 0.2 to 3.7 ms a call at the reference views, and 0.4 to 6.8 ms with water,
  which alone is over this task's 2 ms. The march costs about 0.1 ms. The distance is rough
  (the middle of the last step); a note needs "a ridge about 600 m off", not the metre.
- Features are looked for within 2,500 m. A wider search is slow the first time (6 km: up to
  140 ms cold; 20 km: over a second).
- A feature is listed when it is inside 95% of the frame and the near ground (400 m) does not
  hide it, by the same `vistaSightBlocked` the vista hunts use. At most eight candidates get a
  sight check.
- Lineage names: the bare name from `featureName('', lineage.nameSeed)`. The page's field
  guide and biome scanner each have their own private name tables, which the sim cannot
  import; the template task should use the names in the bundle so that notes agree with
  themselves. Whether the field guide should use the same names is for that task or a
  follow-up.
- The province seed for the assemblage is the biome scanner's formula, so the scanner and the
  note list the same plants.
- Animals: the fauna catalogue has no "who lives here" query below the sim's herd state (which
  is per world and flag-gated), so animals are picked by fit to the local mean temperature and
  wetness, the same rule the biome scanner shows. `role` is null for an animal the ecology grid
  does not know.

## Measurements

Node 22, cloud container (shared CPU), `vitest`. Budget: under 2 ms a call.

- Steady state at the seven reference views: 0.58 to 1.06 ms a call (200 calls each, with
  water passed in). The budget test prints the mean and fails only at 20 ms (AGENTS.md rule 9).
- First call at a new place after `prepareFieldNoteFacts(ctx, pos)`: 1.1 to 2.1 ms at six
  views, 11 ms at the first view measured (JIT warm-up of the process, not of the place).
- `prepareFieldNoteFacts` itself: 34 to 84 ms (tree of life and fauna once a ring, feature
  cells once a place). Without it the first photo on a ring pays that.

## Bundles for the seven reference views

Camera and look are the bench keyframes of `tools/bench/scenes/ref-*.ts`; the ring is built
from each scene's address; the time is `timeForDayFraction` at the address's `t`. Field of view
60 degrees, water passed in.

### ref-first-light

`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.268&look=0,9`, camera `{"ts0":34089392,"s":0,"u":-2688000,"h":46.28}`, look `[0.000, 0.157]`, time 21195 s.
Prepare 83.9 ms, first call 11.06 ms, then 1.017 ms a call. Runtime check: true.

```json
{"v":1,"place":{"sector":"basne-gen"},"province":{"styleId":"bloom-downs","name":"Bloom downs"},"terrain":{"form":"rolling","groundM":44.6,"aboveGroundM":1.7,"slopeDeg":9.5,"material":"grass","water":null},"subject":{"kind":"arch","distanceM":108641004,"water":null},"features":[{"kind":"ridge","name":"the Kogosho Heights","nameSeed":3276627794,"bearingDeg":21.8,"heading":"spinward","offsetDeg":22.1,"distanceM":205},{"kind":"shore","name":"the Rilil Zubo Coast","nameSeed":2459103972,"bearingDeg":352.2,"heading":"spinward","offsetDeg":-8,"distanceM":630},{"kind":"ridge","name":"Baltis Mefen Spine","nameSeed":2243465735,"bearingDeg":334.8,"heading":"spinward","offsetDeg":-25.7,"distanceM":428}],"lineages":[{"name":"Niholsa","nameSeed":2448980600,"kingdom":"flora","habitat":"land","surface":"glassy","gait":"sessile","role":"producer","body":null,"share":"dominant"},{"name":"Biskirhos","nameSeed":306086923,"kingdom":"flora","habitat":"land","surface":"chitin","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Gilipas","nameSeed":3465598521,"kingdom":"flora","habitat":"land","surface":"chitin","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Gigunli","nameSeed":2420178647,"kingdom":"drifters","habitat":"air","surface":"chitin","gait":"drift","role":"filter-feeder","body":"glider","share":"common"}],"weather":{"sky":"broken","precip":"none","precipLevel":"none","wind":"breeze","windMps":4.8,"windHeading":"antispinward","tempC":5,"air":"clear","storm":"none"},"season":"autumn-drift","star":{"scheme":"orbital","phase":"dawn","visible":1,"elevationDeg":6,"azimuthDeg":157.8,"inFrame":false},"eclipse":"none"}
```

### ref-from-the-ridge

`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.38&alt=1000&look=10,-7`, camera `{"ts0":34089392,"s":0,"u":-2688000,"h":1000}`, look `[0.175, -0.122]`, time 26053 s.
Prepare 48.1 ms, first call 1.80 ms, then 0.712 ms a call. Runtime check: true.

```json
{"v":1,"place":{"sector":"basne-gen"},"province":{"styleId":"bloom-downs","name":"Bloom downs"},"terrain":{"form":"rolling","groundM":44.6,"aboveGroundM":955.4,"slopeDeg":9.5,"material":"grass","water":null},"subject":{"kind":"arch","distanceM":8216,"water":null},"features":[{"kind":"shore","name":"Setonbu Shore","nameSeed":2859253966,"bearingDeg":11.5,"heading":"spinward","offsetDeg":1.3,"distanceM":1819},{"kind":"shore","name":"Lafohi Strand","nameSeed":4246683471,"bearingDeg":11.3,"heading":"spinward","offsetDeg":1.2,"distanceM":1887},{"kind":"shore","name":"Pezos Munul Shore","nameSeed":2359146719,"bearingDeg":353.7,"heading":"spinward","offsetDeg":-15.3,"distanceM":1930}],"lineages":[{"name":"Niholsa","nameSeed":2448980600,"kingdom":"flora","habitat":"land","surface":"glassy","gait":"sessile","role":"producer","body":null,"share":"dominant"},{"name":"Biskirhos","nameSeed":306086923,"kingdom":"flora","habitat":"land","surface":"chitin","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Gilipas","nameSeed":3465598521,"kingdom":"flora","habitat":"land","surface":"chitin","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Gigunli","nameSeed":2420178647,"kingdom":"drifters","habitat":"air","surface":"chitin","gait":"drift","role":"filter-feeder","body":"glider","share":"common"}],"weather":{"sky":"broken","precip":"none","precipLevel":"none","wind":"breeze","windMps":4.9,"windHeading":"antispinward","tempC":1,"air":"clear","storm":"none"},"season":"winter-refuge","star":{"scheme":"orbital","phase":"day","visible":1,"elevationDeg":42.5,"azimuthDeg":149.3,"inFrame":false},"eclipse":"none"}
```

### ref-high-day

`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.5&alt=140&look=12,2`, camera `{"ts0":34089392,"s":0,"u":-2688000,"h":140}`, look `[0.209, 0.035]`, time 31258 s.
Prepare 34.3 ms, first call 1.14 ms, then 0.579 ms a call. Runtime check: true.

```json
{"v":1,"place":{"sector":"basne-gen"},"province":{"styleId":"bloom-downs","name":"Bloom downs"},"terrain":{"form":"rolling","groundM":44.6,"aboveGroundM":95.4,"slopeDeg":9.5,"material":"grass","water":null},"subject":{"kind":"arch","distanceM":25410454,"water":null},"features":[{"kind":"ridge","name":"the Kogosho Heights","nameSeed":3276627794,"bearingDeg":21.8,"heading":"spinward","offsetDeg":10,"distanceM":225},{"kind":"shore","name":"the Rilil Zubo Coast","nameSeed":2459103972,"bearingDeg":352.2,"heading":"spinward","offsetDeg":-20,"distanceM":642},{"kind":"ridge","name":"Baltis Mefen Spine","nameSeed":2243465735,"bearingDeg":334.8,"heading":"spinward","offsetDeg":-37.6,"distanceM":442}],"lineages":[{"name":"Niholsa","nameSeed":2448980600,"kingdom":"flora","habitat":"land","surface":"glassy","gait":"sessile","role":"producer","body":null,"share":"dominant"},{"name":"Biskirhos","nameSeed":306086923,"kingdom":"flora","habitat":"land","surface":"chitin","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Gilipas","nameSeed":3465598521,"kingdom":"flora","habitat":"land","surface":"chitin","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Gigunli","nameSeed":2420178647,"kingdom":"drifters","habitat":"air","surface":"chitin","gait":"drift","role":"filter-feeder","body":"glider","share":"common"}],"weather":{"sky":"broken","precip":"none","precipLevel":"none","wind":"breeze","windMps":6.7,"windHeading":"antispinward","tempC":7,"air":"clear","storm":"none"},"season":"winter-refuge","star":{"scheme":"orbital","phase":"day","visible":1,"elevationDeg":67.9,"azimuthDeg":90,"inFrame":false},"eclipse":"none"}
```

### ref-into-the-ground

`/r/amber-hollow/fes-du?class=tuned&t=0.35&alt=175&look=14,4`, camera `{"ts0":974848,"s":0,"u":1048576,"h":175}`, look `[0.244, 0.070]`, time 23489 s.
Prepare 37.9 ms, first call 2.01 ms, then 1.058 ms a call. Runtime check: true.

```json
{"v":1,"place":{"sector":"fes-du"},"province":{"styleId":"needle-sea","name":"Needle sea"},"terrain":{"form":"shore","groundM":106.2,"aboveGroundM":68.8,"slopeDeg":0.4,"material":"water","water":"river"},"subject":{"kind":"ground","distanceM":157,"water":null},"features":[{"kind":"peak","name":"Mount Nopun Vasvol","nameSeed":185509700,"bearingDeg":339.8,"heading":"spinward","offsetDeg":-34.6,"distanceM":606},{"kind":"canyon","name":"the Dulhurlel Chasm","nameSeed":97281676,"bearingDeg":334.5,"heading":"spinward","offsetDeg":-39.7,"distanceM":1085}],"lineages":[{"name":"Loza Tildus","nameSeed":450697415,"kingdom":"flora","habitat":"land","surface":"glassy","gait":"sessile","role":"producer","body":null,"share":"dominant"},{"name":"Zunzisas","nameSeed":2065900232,"kingdom":"flora","habitat":"land","surface":"chitin","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Boke Lassu","nameSeed":532154288,"kingdom":"flora","habitat":"land","surface":"glassy","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Gigunli","nameSeed":2420178647,"kingdom":"drifters","habitat":"air","surface":"chitin","gait":"drift","role":"filter-feeder","body":"glider","share":"common"}],"weather":{"sky":"broken","precip":"none","precipLevel":"none","wind":"strong","windMps":10.5,"windHeading":"antispinward","tempC":5,"air":"clear","storm":"none"},"season":"winter-refuge","star":{"scheme":"orbital","phase":"day","visible":1,"elevationDeg":33,"azimuthDeg":153.3,"inFrame":false},"eclipse":"none"}
```

### ref-into-the-star

`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.268&look=180,6`, camera `{"ts0":34089392,"s":0,"u":-2688000,"h":46.28}`, look `[3.142, 0.105]`, time 21195 s.
Prepare 40.6 ms, first call 1.35 ms, then 0.726 ms a call. Runtime check: true.

```json
{"v":1,"place":{"sector":"basne-gen"},"province":{"styleId":"bloom-downs","name":"Bloom downs"},"terrain":{"form":"rolling","groundM":44.6,"aboveGroundM":1.7,"slopeDeg":9.5,"material":"grass","water":null},"subject":{"kind":"arch","distanceM":72823606,"water":null},"features":[{"kind":"ridge","name":"Maborpi Ridge","nameSeed":1488031121,"bearingDeg":219.4,"heading":"antispinward","offsetDeg":39.7,"distanceM":107},{"kind":"vista","name":"Garlal Lookout","nameSeed":2222443435,"bearingDeg":199.7,"heading":"antispinward","offsetDeg":19.9,"distanceM":373},{"kind":"ridge","name":"Saldel Lunku Ridge","nameSeed":3003474845,"bearingDeg":147.8,"heading":"antispinward","offsetDeg":-32.5,"distanceM":129}],"lineages":[{"name":"Niholsa","nameSeed":2448980600,"kingdom":"flora","habitat":"land","surface":"glassy","gait":"sessile","role":"producer","body":null,"share":"dominant"},{"name":"Biskirhos","nameSeed":306086923,"kingdom":"flora","habitat":"land","surface":"chitin","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Gilipas","nameSeed":3465598521,"kingdom":"flora","habitat":"land","surface":"chitin","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Gigunli","nameSeed":2420178647,"kingdom":"drifters","habitat":"air","surface":"chitin","gait":"drift","role":"filter-feeder","body":"glider","share":"common"}],"weather":{"sky":"broken","precip":"none","precipLevel":"none","wind":"breeze","windMps":4.8,"windHeading":"antispinward","tempC":5,"air":"clear","storm":"none"},"season":"autumn-drift","star":{"scheme":"orbital","phase":"dawn","visible":1,"elevationDeg":6,"azimuthDeg":157.8,"inFrame":true},"eclipse":"none"}
```

### ref-long-dusk

`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.762&look=180,18`, camera `{"ts0":34089392,"s":0,"u":-2688000,"h":46.28}`, look `[3.142, 0.314]`, time 42621 s.
Prepare 39.0 ms, first call 1.19 ms, then 0.782 ms a call. Runtime check: true.

```json
{"v":1,"place":{"sector":"basne-gen"},"province":{"styleId":"bloom-downs","name":"Bloom downs"},"terrain":{"form":"rolling","groundM":44.6,"aboveGroundM":1.7,"slopeDeg":9.5,"material":"grass","water":null},"subject":{"kind":"arch","distanceM":214609177,"water":null},"features":[{"kind":"ridge","name":"Maborpi Ridge","nameSeed":1488031121,"bearingDeg":219.4,"heading":"antispinward","offsetDeg":41.1,"distanceM":107},{"kind":"vista","name":"Garlal Lookout","nameSeed":2222443435,"bearingDeg":199.7,"heading":"antispinward","offsetDeg":21,"distanceM":373},{"kind":"ridge","name":"Saldel Lunku Ridge","nameSeed":3003474845,"bearingDeg":147.8,"heading":"antispinward","offsetDeg":-33.9,"distanceM":129}],"lineages":[{"name":"Niholsa","nameSeed":2448980600,"kingdom":"flora","habitat":"land","surface":"glassy","gait":"sessile","role":"producer","body":null,"share":"dominant"},{"name":"Biskirhos","nameSeed":306086923,"kingdom":"flora","habitat":"land","surface":"chitin","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Gilipas","nameSeed":3465598521,"kingdom":"flora","habitat":"land","surface":"chitin","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Gigunli","nameSeed":2420178647,"kingdom":"drifters","habitat":"air","surface":"chitin","gait":"drift","role":"filter-feeder","body":"glider","share":"common"}],"weather":{"sky":"broken","precip":"none","precipLevel":"none","wind":"breeze","windMps":6,"windHeading":"antispinward","tempC":7,"air":"clear","storm":"none"},"season":"winter-refuge","star":{"scheme":"orbital","phase":"night","visible":0,"elevationDeg":-4,"azimuthDeg":22.2,"inFrame":false},"eclipse":"none"}
```

### ref-under-the-plate

`/r/amber-hollow/dos-ne?class=great&t=0.752&look=0,6`, camera `{"ts0":6926336,"s":0,"u":59768832,"h":155.91}`, look `[0.000, 0.105]`, time 94006 s.
Prepare 40.2 ms, first call 2.12 ms, then 0.857 ms a call. Runtime check: true.

```json
{"v":1,"place":{"sector":"dos-ne"},"province":{"styleId":"banded-reach","name":"Banded reach"},"terrain":{"form":"cliff","groundM":154.2,"aboveGroundM":1.7,"slopeDeg":41.8,"material":"rock","water":null},"subject":{"kind":"arch","distanceM":38186035645,"water":null},"features":[{"kind":"vista","name":"the Menganhar Watch","nameSeed":1335152083,"bearingDeg":8.7,"heading":"spinward","offsetDeg":8.9,"distanceM":313},{"kind":"ridge","name":"the Lurori Crest","nameSeed":2451113516,"bearingDeg":325.2,"heading":"spinward","offsetDeg":-35.9,"distanceM":381},{"kind":"canyon","name":"Muge Gorge","nameSeed":1250178889,"bearingDeg":16.8,"heading":"spinward","offsetDeg":17,"distanceM":658}],"lineages":[{"name":"Boke Lassu","nameSeed":532154288,"kingdom":"flora","habitat":"land","surface":"glassy","gait":"sessile","role":"producer","body":null,"share":"dominant"},{"name":"Loza Tildus","nameSeed":450697415,"kingdom":"flora","habitat":"land","surface":"glassy","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Biskirhos","nameSeed":306086923,"kingdom":"flora","habitat":"land","surface":"chitin","gait":"sessile","role":"producer","body":null,"share":"scattered"},{"name":"Gigunli","nameSeed":2420178647,"kingdom":"drifters","habitat":"air","surface":"chitin","gait":"drift","role":"filter-feeder","body":"glider","share":"common"}],"weather":{"sky":"broken","precip":"none","precipLevel":"none","wind":"breeze","windMps":7.7,"windHeading":"antispinward","tempC":14,"air":"clear","storm":"none"},"season":"summer-peak","star":{"scheme":"squares","phase":"dusk","visible":0.51,"elevationDeg":90,"azimuthDeg":270,"inFrame":false},"eclipse":"partial"}
```

## Not done, and found

- Nothing calls this yet: `web-field-note-template` (#4916) is next on this thread.
- Occlusion beyond 400 m is not checked, so a far feature behind a mountain range can be
  listed. On a ring the ground rises with distance, which makes this rarer than on a planet.
- The star's `inFrame` does not check for ground in the way.
