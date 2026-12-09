# 2026-12-09: real GPU check — `bench-reference-views`

- **Commit:** `cfb6d797b2c5`
- **Adapter:** apple · metal-3
- **GPU timestamp queries:** supported
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6`
- **JSON summary:** `2026-12-09-bench-reference-views.json`

## Task checklist ("Needs a real GPU")

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check bench-reference-views` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Full-resolution images of every view on Paul's computer, committed as the baseline.

## Full-resolution screenshots

### ref-first-light — Reference view: open edge, star low behind you, arch climbing out of the haze.

![ref-first-light](2026-12-09-bench-reference-views/ref-first-light.png)

### ref-from-the-ridge — Reference view: ~1 km up over a valley and water, distant ridges fading to blue.

![ref-from-the-ridge](2026-12-09-bench-reference-views/ref-from-the-ridge.png)

### ref-high-day — Reference view: noon on open downs, cumulus decks and cloud shadows crossing the land.

![ref-high-day](2026-12-09-bench-reference-views/ref-high-day.png)

### ref-into-the-ground — Reference view: valley approach facing a steep rocky mountain wall with digging active.

![ref-into-the-ground](2026-12-09-bench-reference-views/ref-into-the-ground.png)

### ref-into-the-star — Reference view: same place turned round, backlit ground/hills, star low ahead.

![ref-into-the-star](2026-12-09-bench-reference-views/ref-into-the-star.png)

### ref-long-dusk — Reference view: the land in dusk shadow while the arch remains lit overhead.

![ref-long-dusk](2026-12-09-bench-reference-views/ref-long-dusk.png)

### ref-under-the-plate — Reference view: great ring with the shadow-plate edge moving across the land.

![ref-under-the-plate](2026-12-09-bench-reference-views/ref-under-the-plate.png)
