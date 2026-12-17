// The overlay on a phone (task ui-mobile-layout, #382; designs 26, 30 and 31). On a phone
// held in landscape the two bottom corners belong to the player's thumbs, so the laptop
// panels fold behind one Menu button (panels/mobile-menu) and the play area stays clear.
// This file holds the rules that decide when the phone layout applies, where the thumb
// zones are, which panel goes where, and the CSS. Every rule here sits under
// `.aw-ui.aw-phone`, so the laptop layout is untouched when the layout is off.

/** The phone layout applies when the short side of the viewport is under this, in CSS px. */
export const PHONE_SHORT_SIDE_MAX_PX = 500;

/** Thumb zones start this far down the viewport (they are its lower 60%). */
export const THUMB_ZONE_TOP_FRACTION = 0.4;

/** A box in viewport CSS px, as `getBoundingClientRect` gives it. */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function safePositiveDim(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function isFiniteBox(b: Box | null | undefined): b is Box {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return false;
  try {
    return (
      typeof b.left === 'number' &&
      typeof b.top === 'number' &&
      typeof b.right === 'number' &&
      typeof b.bottom === 'number' &&
      Number.isFinite(b.left) &&
      Number.isFinite(b.top) &&
      Number.isFinite(b.right) &&
      Number.isFinite(b.bottom)
    );
  } catch {
    return false;
  }
}

/**
 * The two thumb zones of a `width` x `height` viewport: the lower 60% of its left and
 * right thirds. Nothing but the touch controls may sit in them on a phone.
 */
export function thumbZones(width: number, height: number): readonly [Box, Box] {
  const w = safePositiveDim(width);
  const h = safePositiveDim(height);
  const top = h * THUMB_ZONE_TOP_FRACTION;
  const third = w / 3;
  return [
    { left: 0, top, right: third, bottom: h },
    { left: w - third, top, right: w, bottom: h },
  ];
}

/** True when the two boxes share some area (touching edges do not count). */
export function overlaps(a: Box, b: Box): boolean {
  if (!isFiniteBox(a) || !isFiniteBox(b)) return false;
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** True when `box` has an area and enters either thumb zone of the viewport. */
export function inThumbZone(box: Box, width: number, height: number): boolean {
  if (!isFiniteBox(box)) return false;
  if (box.right - box.left <= 0 || box.bottom - box.top <= 0) return false;
  const w = safePositiveDim(width);
  const h = safePositiveDim(height);
  if (w <= 0 || h <= 0) return false;
  return thumbZones(w, h).some((z) => overlaps(box, z));
}

/** True when the viewport is taller than it is wide. */
export function isPortrait(win: Window): boolean {
  if (!win || typeof win !== 'object') return false;
  let w: number;
  let h: number;
  try {
    w = win.innerWidth;
    h = win.innerHeight;
  } catch {
    return false;
  }
  if (!Number.isFinite(w) || !Number.isFinite(h)) return false;
  return h > w;
}

/**
 * Whether the phone layout applies in `win` now: the primary pointer is coarse and the
 * short side of the viewport is under 500 CSS px. Tablets and laptops keep the M1 layout.
 */
export function phoneLayoutApplies(win: Window): boolean {
  if (!win || typeof win !== 'object') return false;
  let coarse = false;
  try {
    coarse = win.matchMedia?.('(pointer: coarse)')?.matches === true;
  } catch {
    coarse = false;
  }
  if (!coarse) return false;
  let w: number;
  let h: number;
  try {
    w = win.innerWidth;
    h = win.innerHeight;
  } catch {
    return false;
  }
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return false;
  return Math.min(w, h) < PHONE_SHORT_SIDE_MAX_PX;
}

/** Panels that move into the menu sheet on a phone, in the order the sheet shows them. */
export const MENU_PANEL_IDS: readonly string[] = [
  'ring-picker',
  'time',
  'mode',
  'craft',
  'share',
  'telemetry-notice',
  'perf-hud',
  'errors',
];

/** Panels that move to the top centre of the screen on a phone, in this order. */
export const TOP_CENTRE_PANEL_IDS: readonly string[] = ['survey-readout'];

/**
 * Panels that move to the bottom centre, between the thumbs, on a landscape phone. In
 * portrait the touch pad is wider than the right third, so they join the top centre flow.
 */
export const BOTTOM_CENTRE_PANEL_IDS: readonly string[] = ['controls-hint', 'audio-captions'];

/**
 * Panels that stay in place on a phone (the Menu trigger itself, thumb touch controls, and
 * non-interactive full-viewport or top-bar HUD overlays that never intrude into thumb zones).
 * Every other panel (M1–M6 and future opt-in panels) automatically folds into `.aw-sheet`.
 */
export const PHONE_STAY_PANEL_IDS: ReadonlySet<string> = new Set([
  'mobile-menu',
  'touch-controls',
  'reticle',
  'compass',
  'waypoints',
  'survey-callouts',
  'discovery-toast',
]);

const TOP_CENTRE_SET: ReadonlySet<string> = new Set(TOP_CENTRE_PANEL_IDS);
const BOTTOM_CENTRE_SET: ReadonlySet<string> = new Set(BOTTOM_CENTRE_PANEL_IDS);

export type PhonePanelPlacement = 'sheet' | 'top-centre' | 'bottom-centre' | 'stay';

/**
 * Decides where a mounted overlay panel lives when the phone layout is active.
 * Any panel not explicitly in the HUD/touch stay list or centre slots folds dynamically into
 * `.aw-sheet` so M2–M6 panels cannot intrude into landscape/portrait thumb zones.
 */
export function classifyPhonePanel(panelId: string | null | undefined): PhonePanelPlacement {
  if (typeof panelId !== 'string' || panelId.length === 0) return 'stay';
  if (TOP_CENTRE_SET.has(panelId)) return 'top-centre';
  if (BOTTOM_CENTRE_SET.has(panelId)) return 'bottom-centre';
  if (PHONE_STAY_PANEL_IDS.has(panelId)) return 'stay';
  return 'sheet';
}

/** The phone layout's CSS. All of it is under `.aw-ui.aw-phone`. */
export const PHONE_CSS = `
/* The corner areas are layout only on a phone: thumbs dragging over their empty parts
   must reach the canvas (below 640x520 the laptop CSS makes them full grid cells). */
.aw-ui.aw-phone .aw-area { pointer-events: none; }
.aw-ui.aw-phone .aw-top-right {
  top: max(8px, env(safe-area-inset-top, 0px));
  right: max(8px, env(safe-area-inset-right, 0px));
}
.aw-ui.aw-phone .aw-bottom-right {
  bottom: max(8px, env(safe-area-inset-bottom, 0px));
  right: max(8px, env(safe-area-inset-right, 0px));
}
.aw-ui.aw-phone .aw-panel.aw-p-mobile-menu {
  padding: 0;
  border: 0;
  background: transparent;
  backdrop-filter: none;
  box-shadow: none;
}
.aw-ui.aw-phone .aw-menu-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.45em;
  min-width: 48px;
  min-height: 48px;
  padding: 0 0.95em;
  border-radius: 999px;
  border: 1px solid var(--aw-line);
  background: linear-gradient(180deg, var(--aw-surface-hi), transparent 45%), var(--aw-bg);
  backdrop-filter: blur(14px) saturate(1.25);
  box-shadow: 0 1px 0 inset rgb(255 255 255 / 0.14), 0 8px 22px rgb(0 0 0 / 0.42);
  font-weight: 600;
  touch-action: manipulation;
}
.aw-ui.aw-phone .aw-menu-icon,
.aw-ui.aw-phone .aw-menu-icon::before,
.aw-ui.aw-phone .aw-menu-icon::after {
  display: block;
  width: 16px;
  height: 2px;
  border-radius: 1px;
  background: currentColor;
}
.aw-ui.aw-phone .aw-menu-icon { position: relative; }
.aw-ui.aw-phone .aw-menu-icon::before,
.aw-ui.aw-phone .aw-menu-icon::after {
  content: "";
  position: absolute;
  left: 0;
}
.aw-ui.aw-phone .aw-menu-icon::before { top: -5px; }
.aw-ui.aw-phone .aw-menu-icon::after { top: 5px; }
.aw-ui.aw-phone .aw-menu-dot {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--aw-accent);
  box-shadow: 0 0 0 2px #0a0d14;
}
.aw-ui.aw-phone .aw-menu-dot[hidden] { display: none; }
.aw-ui.aw-phone .aw-phone-top {
  position: absolute;
  top: max(8px, env(safe-area-inset-top, 0px));
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  max-width: min(
    27.5em,
    calc(100vw - 2 * (max(16px, env(safe-area-inset-left, 0px), env(safe-area-inset-right, 0px)) + 102px))
  );
  /* Keep out of the thumb zones: they start 40% of the way down. */
  max-height: calc(40dvh - max(8px, env(safe-area-inset-top, 0px)) - 4px);
  overflow: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  pointer-events: none;
}
.aw-ui.aw-phone .aw-phone-top > .aw-panel { max-width: 100%; }
.aw-ui.aw-phone .aw-phone-bottom {
  position: absolute;
  bottom: max(8px, env(safe-area-inset-bottom, 0px));
  left: 50%;
  transform: translateX(-50%);
  /* The middle third only: the thirds either side are the thumbs'. */
  width: calc(100vw / 3 - 16px);
  max-height: calc(100dvh - 40dvh - 16px);
  overflow: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  pointer-events: none;
}
.aw-ui.aw-phone .aw-phone-bottom > .aw-panel { max-width: 100%; }
/* Portrait: the survey readout and hints share one column under the Menu button and rotate hint. */
@media (orientation: portrait) {
  .aw-ui.aw-phone .aw-phone-top {
    top: calc(max(8px, env(safe-area-inset-top, 0px)) + 66px);
    width: calc(100vw - 32px);
    max-width: calc(100vw - 32px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px));
    max-height: calc(40dvh - max(8px, env(safe-area-inset-top, 0px)) - 70px);
    align-items: stretch;
  }
}
.aw-ui.aw-phone .aw-phone-bottom .aw-row { flex-wrap: wrap; }
html.aw-clean .aw-ui.aw-phone .aw-phone-top,
html.aw-clean .aw-ui.aw-phone .aw-phone-bottom,
body.aw-clean .aw-ui.aw-phone .aw-phone-top,
body.aw-clean .aw-ui.aw-phone .aw-phone-bottom,
.aw-clean .aw-ui.aw-phone .aw-phone-top,
.aw-clean .aw-ui.aw-phone .aw-phone-bottom,
.aw-ui.aw-phone.aw-clean .aw-phone-top,
.aw-ui.aw-phone.aw-clean .aw-phone-bottom { display: none; }
/* Toasts are brief: on a phone they show at the top centre, clear of both thumbs. */
.aw-ui.aw-phone .aw-toast {
  top: max(8px, env(safe-area-inset-top, 0px));
  bottom: auto;
  z-index: 1;
  max-width: calc(100vw - 2 * (48px + 24px));
  white-space: normal;
  text-align: center;
  border-radius: 1em;
}
.aw-ui.aw-phone .aw-sheet {
  pointer-events: auto;
  position: fixed;
  inset: 0 0 0 auto;
  margin: 0;
  width: min(46em, 100vw);
  max-width: 100vw;
  height: 100dvh;
  max-height: 100dvh;
  padding: 0;
  border: 0;
  border-left: 1px solid var(--aw-line);
  background: #0b0e16;
  color: var(--aw-text);
  box-shadow: -16px 0 40px rgb(0 0 0 / 0.5);
  overscroll-behavior: contain;
}
.aw-ui.aw-phone .aw-sheet[open] {
  display: flex;
  flex-direction: column;
  animation: aw-sheet-in 0.18s ease-out;
}
.aw-ui.aw-phone .aw-sheet::backdrop { background: rgb(0 0 0 / 0.45); }
@keyframes aw-sheet-in {
  from { transform: translateX(24px); opacity: 0; }
  to { transform: none; opacity: 1; }
}
.aw-ui.aw-phone .aw-sheet-head {
  display: flex;
  align-items: center;
  gap: 0.75em;
  padding:
    max(8px, env(safe-area-inset-top, 0px))
    max(12px, env(safe-area-inset-right, 0px))
    8px
    max(16px, env(safe-area-inset-left, 0px));
  border-bottom: 1px solid var(--aw-line);
}
.aw-ui.aw-phone .aw-sheet-head h2 {
  flex: 1;
  margin: 0;
  font-size: 1.05em;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.aw-ui.aw-phone .aw-sheet-close {
  min-width: 48px;
  min-height: 48px;
}
.aw-ui.aw-phone .aw-sheet-body {
  flex: 1;
  overflow: auto;
  overscroll-behavior: contain;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(19em, 100%), 1fr));
  align-content: start;
  align-items: start;
  gap: 10px;
  padding:
    12px
    max(12px, env(safe-area-inset-right, 0px))
    max(12px, env(safe-area-inset-bottom, 0px))
    max(12px, env(safe-area-inset-left, 0px));
}
.aw-ui.aw-phone .aw-sheet-body > .aw-panel {
  max-width: none;
  max-height: none;
  overflow: visible;
  backdrop-filter: none;
  box-shadow: none;
}
.aw-ui.aw-phone .aw-sheet-body > .aw-hud,
.aw-ui.aw-phone .aw-sheet-body > .aw-p-perf-hud { width: auto; }
.aw-ui.aw-phone :is(.aw-sheet, .aw-phone-top, .aw-phone-bottom) button,
.aw-ui.aw-phone :is(.aw-sheet, .aw-phone-top, .aw-phone-bottom) select,
.aw-ui.aw-phone :is(.aw-sheet, .aw-phone-top, .aw-phone-bottom) input[type="range"],
.aw-ui.aw-phone :is(.aw-sheet, .aw-phone-top, .aw-phone-bottom) input[type="text"],
.aw-ui.aw-phone :is(.aw-sheet, .aw-phone-top, .aw-phone-bottom) input[type="search"] {
  min-height: 44px;
}
.aw-ui.aw-phone .aw-quality-row { flex-wrap: wrap; }
@media (prefers-reduced-motion: reduce) {
  .aw-ui.aw-phone .aw-sheet[open] { animation: none; }
}
@media (prefers-reduced-transparency: reduce) {
  .aw-ui.aw-phone .aw-menu-btn { backdrop-filter: none; background: var(--aw-bg-strong); }
}
@media (forced-colors: active) {
  .aw-ui.aw-phone .aw-sheet {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-ui.aw-phone .aw-menu-btn,
  .aw-ui.aw-phone .aw-menu-btn:hover:not(:disabled),
  .aw-ui.aw-phone .aw-sheet button,
  .aw-ui.aw-phone .aw-sheet button:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui.aw-phone .aw-menu-btn:disabled,
  .aw-ui.aw-phone .aw-sheet button:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui.aw-phone .aw-menu-btn:focus-visible,
  .aw-ui.aw-phone .aw-sheet button:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-ui.aw-phone .aw-menu-dot { background: Highlight; }
}
`;
