# 26. Input and devices

Status: **proposal for Paul to edit.** Choice I1 is open; I2 is decided (gamepad in M1, decision `2026-12-08-gamepad-in-m1`). Decided so far:
laptops with integrated graphics and up, mobile later (decision
`2026-12-07-minimum-hardware`); Chrome first (decision `2026-12-08-workers-and-threads`).

## Actions, not keys

Game code never reads a key or a button. It reads **actions** (`move`, `look`,
`jump`, `survey`, `glide`, `photo`, `place`, ...). A binding table maps devices to
actions. Bindings are content data (05 rule 5), one file per device type, and players
can change every one (30).

Two kinds of action:

- **Axes:** move, look, zoom. Continuous values.
- **Buttons:** with press, hold and toggle variants, chosen per action in settings.

## Devices

| Device | Status | Notes |
| --- | --- | --- |
| Keyboard and mouse | First | Pointer lock for look, requested with `unadjustedMovement` for raw mouse input where supported. Keys bound by physical position (`KeyboardEvent.code`), so WASD works on any layout; labels shown in the player's layout via the Keyboard Map API in Chrome |
| Gamepad | First, alongside | Standard mapping; dead zones and response curves in settings; glyphs for the detected pad. Covers handheld PCs too |
| Touch | Later, with mobile | The action layer allows it; no touch UI is built now (I1) |
| VR / WebXR | Not planned; feasibility studied in 41 | 00, 41 |

## Threads

Input events arrive on the main thread (14), which owns the DOM and pointer lock.
The Gamepad API is a page API too: as far as checked it is not available inside
workers, so the main thread polls pads once per frame.

- The main thread turns events and pad state into an **input snapshot**: current axis
  values, buttons down, and presses since the last snapshot.
- Where the page is cross-origin isolated, the snapshot is written to a shared buffer
  with one writer (the main thread), read by the render worker (camera look, for low
  latency, T3 in 14) and the sim worker (everything else).
- Otherwise it is posted over a port every frame, through the same interface.
- Main-thread input work fits inside its couple-of-milliseconds budget (14).

## Latency

Target: mouse movement to camera change within one frame at 60 fps. Camera look is
applied in the render worker from the latest snapshot just before drawing, so it does
not wait for a sim tick.

## Text and UI

UI is HTML (05), so menus work with keyboard, mouse, gamepad (through a focus
navigation layer in `ui`) and screen readers. When pointer lock is active, opening any
menu releases it; closing it asks again.

## Open choices

**I1. Touch.**
- (a) **Action layer ready now, touch controls built with mobile.** *Recommended:*
  costs nothing now.
- (b) Basic touch controls now (for tablets with good GPUs).

**Decided by Paul, 2026-12-08: (b), as a first mobile slice** (decision
`2026-12-08-mobile-first-slice`; tasks `input-touch-and-drag-look`, `mobile-shell`,
`mobile-quality-tier`, `bench-phone-report`, `ui-mobile-layout`). Since task
`mobile-integration` (#476) all of it is on by default: a phone opening a ring link gets
the start tap, touch controls and the phone layout with no `?flags=`, and each part
acts only on a touch screen (coarse pointer), so mouse and keyboard laptops are unchanged.

**I2. Gamepad from the first prototype?** Recommended: keyboard and mouse in the step
3 prototype, gamepad in the next step. The action layer is in from the start, so
adding it is small. **Decided by Paul, 2026-12-08: gamepad is in M1** (decision
`2026-12-08-gamepad-in-m1`). As built in `packages/input`: standard mapping only,
left stick move, right stick look (1,200 px/s at full tilt, squared curve), 0.15
radial dead zone, buttons bound as `Pad<n>`, d-pad up/down step fly speed; polled on
animation frames only while a pad is connected.
