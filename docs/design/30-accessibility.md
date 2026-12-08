# 30. Accessibility

Status: **proposal for Paul to edit.** Choice AC1 is open. Accessibility is cheaper
built in than added, and the decision to write UI in HTML (05) already gives a lot of
it for free.

## Motion and comfort

Large views and fast travel are where people feel sick. So:

- Field of view setting (21); head bob and camera sway **off** by default.
- Camera smoothing and a turn-speed setting; optional snap turning on gamepad.
- Comfort vignette (darkened edges) for gliding, falls and rides, on by default during
  fast travel.
- `prefers-reduced-motion` is read at start: if set, the compressed ride (13) is
  replaced by a short fade, and camera shake is off.

## Flashing

Several planned effects flash: lightning (23), and the compressed ride in 13, where "the
day and night bands flick past". At ride speed those bands can pass several times a
second, which is a photosensitive seizure risk. Rule: **no large bright-dark change
more than three times a second** (the WCAG flash threshold), enforced by the renderer
(it blends or slows the bands) rather than left to each effect. Lightning and other
flashes have a setting to soften them.

## Seeing

- UI scaling from 75 to 200 percent; high-contrast UI mode.
- Colour-blind-safe palettes for the map, the atlas and all UI markers; nothing is shown
  by colour alone.
- Subtitles and captions for important sounds, with direction (25).
- Survey readouts (20) can be read aloud by the screen reader, because they are HTML.

## Hearing

Captions; a visual indicator for sound direction; mono output; separate volume for
ambience, effects, music, UI.

## Motor

- Every binding can be changed, on every device (26).
- Hold or toggle for every held action (run, crouch, glide, survey).
- Auto-walk, and one-handed presets for keyboard and for gamepad.
- No timed button challenges in explore mode.
- Aim assist for the survey pointer: it snaps to the nearest notable thing.

## Thinking and memory

- Single player pauses anywhere.
- The atlas and journal say what you were doing last session (31).
- Waypoints can be set from the atlas, not only by pointing.

## Screen readers

Menus, settings, the atlas and journal are HTML, so they work with screen readers. Where
UI is drawn into the canvas (HTML-in-canvas, 05), the HTML elements stay in the page,
which should keep them in the accessibility tree; this is checked when that API is
used, and the overlay path remains the fallback (14).

## Testing

Each UI task includes a keyboard-only check and an automated accessibility scan of its
HTML. The flash limit has its own test scene in the benchmark set (08).

## Open choice

**AC1. Target.** Recommended: meet WCAG 2.2 AA for all HTML UI, and follow the Game
Accessibility Guidelines' basic and intermediate levels for gameplay.
