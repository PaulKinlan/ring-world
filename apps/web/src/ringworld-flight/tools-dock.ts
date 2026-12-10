// Lazy-loaded HUD coordination & collapsed `Flight Tools` drawer for `?flags=ringworld-flight`
// (Fixes #3050). Keeps bare `/` cost at 0 bytes: imported only by `boot.ts`.
// - Ensures bottom-center `.aw-sh-root` (`soaring-hud`) yields cleanly above active
//   `.aw-p-audio-captions` and `.aw-toast.aw-show` without `!important` or editing sibling modules.
// - Mounts a single compact collapsed `Flight Tools ▾` pill at `left: 14px; top: 422px;` (10 px
//   below `flight-autopilot`'s `.aw-fa-host` at `top: 374px;`, clear of all 4 HUD corners).
// - Keeps all 13 optional flight overlay tools 1 click away inside an on-demand native `<dialog>`.
import type { RingSpec } from '@arcward/core';
import { isEditableKeyTarget } from '../keyboard-guards.ts';
import { RINGWORLD_FLIGHT_FLAG, RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_FLAG_NAMES } from './compose.ts';
import {
  RINGWORLD_FLIGHT_ENVELOPE_EVENT,
  type RingworldFlightEnvelopeSnapshot,
  type RingworldFlightHabitatStatus,
  resolveRingworldFlightHabitatStatus,
  sanitizeRingworldFlightEnvelope,
} from './envelope.ts';

export type FlightOverlayCategory = 'hud' | 'courses' | 'atmosphere';

export interface FlightOverlayTool {
  readonly flag: string;
  readonly label: string;
  readonly category: FlightOverlayCategory;
  readonly summary: string;
}

const CATEGORY_LABELS: Readonly<Record<FlightOverlayCategory, string>> = {
  hud: 'Navigation & Cockpit HUDs',
  courses: 'Flight Courses & Racing',
  atmosphere: 'Atmospheric & Beacon Overlays',
};

const CATEGORY_ORDER: readonly FlightOverlayCategory[] = ['hud', 'courses', 'atmosphere'];

/**
 * Curated directory of the 13 optional HUD-bearing flight overlays kept out of default
 * `?flags=ringworld-flight` boot so zero HUD panels collide on `1440x900` (#3050).
 */
export const RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_TOOLS: readonly FlightOverlayTool[] = [
  {
    flag: 'flight-deck',
    label: 'Flight Deck',
    category: 'hud',
    summary: 'Full cockpit instrument panel & heading attitude display.',
  },
  {
    flag: 'rim-scanner',
    label: 'Rim Scanner',
    category: 'hud',
    summary: 'Directional landmark & terrain anomaly scanner overlay.',
  },
  {
    flag: 'boost-router',
    label: 'Boost Router',
    category: 'hud',
    summary: 'Thermal & boost waypoint routing planner.',
  },
  {
    flag: 'sky-patrol',
    label: 'Sky Patrol',
    category: 'hud',
    summary: 'Aerial patrol route tracker & sector sweep readout.',
  },
  {
    flag: 'flight-trials',
    label: 'Flight Trials',
    category: 'courses',
    summary: 'Timed aerial checkpoint courses & split leaderboard.',
  },
  {
    flag: 'craft-boost-gates',
    label: 'Boost Gates',
    category: 'courses',
    summary: 'High-speed ring boost gates with gate counter HUD.',
  },
  {
    flag: 'craft-slipstream',
    label: 'Slipstream',
    category: 'courses',
    summary: 'Aerodynamic slipstream chain multiplier & speed HUD.',
  },
  {
    flag: 'craft-ghost',
    label: 'Craft Ghost',
    category: 'courses',
    summary: 'Record & race against a ghost flight replay.',
  },
  {
    flag: 'sky-trails',
    label: 'Sky Trails',
    category: 'courses',
    summary: 'Ribbon flight path recorder & trail telemetry bar.',
  },
  {
    flag: 'landing-beacons',
    label: 'Landing Beacons',
    category: 'atmosphere',
    summary: 'Drop & navigate toward glowing terrain landing beacons.',
  },
  {
    flag: 'thermal-plumes',
    label: 'Thermal Plumes',
    category: 'atmosphere',
    summary: 'Visible rising updraft plume column HUD controls.',
  },
  {
    flag: 'rim-aurora',
    label: 'Rim Aurora',
    category: 'atmosphere',
    summary: 'Rim-wall aurora curtain tuning & intensity overlay.',
  },
  {
    flag: 'starwell-beams',
    label: 'Starwell Beams',
    category: 'atmosphere',
    summary: 'Orbital starwell light shafts & control bar.',
  },
];

export const RINGWORLD_FLIGHT_STYLE_ID = 'aw-ringworld-flight-style';

/**
 * Pure URL helper that toggles an optional flight overlay flag in `?flags=...` while preserving
 * `ringworld-flight`, all other active flags, and non-flag query parameters (`ring`, `s`, `u`, `h`).
 */
export function buildFlightOverlayToggleUrl(
  flagName: string,
  currentSearch: string,
  currentPathname = '/',
): string {
  const cleanName = flagName.trim();
  const params = new URLSearchParams(
    currentSearch.startsWith('?') ? currentSearch.slice(1) : currentSearch,
  );
  const rawFlags = params.get('flags') ?? '';
  const tokens = rawFlags
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  if (!tokens.includes(RINGWORLD_FLIGHT_FLAG)) {
    tokens.unshift(RINGWORLD_FLIGHT_FLAG);
  }

  const nextTokens: string[] = [];
  let hadFlag = false;
  for (const token of tokens) {
    if (token === cleanName) {
      hadFlag = true;
      continue;
    }
    if (token === `no-${cleanName}` || token === `-${cleanName}`) {
      continue;
    }
    if (!nextTokens.includes(token)) {
      nextTokens.push(token);
    }
  }

  if (!hadFlag && cleanName.length > 0) {
    nextTokens.push(cleanName);
  }

  params.set('flags', nextTokens.join(','));
  const pairs: string[] = [];
  for (const [key, val] of params.entries()) {
    if (key === 'flags') {
      pairs.push(`flags=${nextTokens.map((t) => encodeURIComponent(t)).join(',')}`);
    } else {
      pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(val)}`);
    }
  }
  const rawPath = typeof currentPathname === 'string' ? currentPathname.trim() : '/';
  const path =
    rawPath.startsWith('/') && !rawPath.startsWith('//') && !rawPath.startsWith('/\\')
      ? rawPath
      : '/';
  return pairs.length > 0 ? `${path}?${pairs.join('&')}` : path;
}

const RINGWORLD_FLIGHT_HUD_CSS = `
/* Progressive bottom-center Soaring HUD clearance above active audio captions & toast (#3050, #3053). */
body:has(.aw-toast.aw-show) .aw-sh-root {
  bottom: 68px;
}
body:has(.aw-p-audio-captions:not([hidden]):not(:empty)) .aw-sh-root {
  bottom: 64px;
}
body:has(.aw-p-audio-captions:not([hidden]):not(:empty)):has(.aw-toast.aw-show) .aw-sh-root {
  bottom: 112px;
}
body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])) .aw-sh-root {
  bottom: 116px;
}
body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show) .aw-sh-root {
  bottom: 162px;
}
body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])) .aw-sh-root {
  bottom: 152px;
}
body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show) .aw-sh-root {
  bottom: 198px;
}

/* Compact left-rail Flight Tools pill: sits 10 px below flight-autopilot (top: 374px; ~38px tall). */
.aw-rf-dock {
  position: fixed;
  left: 14px;
  top: 422px;
  z-index: var(--aw-z-hud-pill, 15);
  display: inline-flex;
  align-items: center;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6fc;
}
.aw-rf-dock[data-open="true"],
.aw-rf-dock:has([data-open="true"]),
.aw-rf-dock:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
html.aw-clean .aw-rf-dock,
body.aw-clean .aw-rf-dock,
.aw-clean .aw-rf-dock,
body:has(.aw-ui.aw-clean) .aw-rf-dock,
html.aw-clean dialog.aw-rf-dialog,
body.aw-clean dialog.aw-rf-dialog,
.aw-clean dialog.aw-rf-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-rf-dialog {
  display: none;
}
.aw-rf-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 34px;
  padding: 5px 11px;
  border-radius: 10px;
  border: 1px solid rgba(147, 197, 253, 0.45);
  background: rgba(11, 18, 32, 0.94);
  color: #f0f6fc;
  font: 600 12.5px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.42);
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-rf-pill:hover,
.aw-rf-btn:hover,
.aw-rf-tool-toggle:hover {
  background: rgba(24, 42, 74, 0.96);
  border-color: rgba(147, 197, 253, 0.85);
}
.aw-rf-pill:focus-visible,
.aw-rf-btn:focus-visible,
.aw-rf-tool-toggle:focus-visible,
.aw-rf-close:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-rf-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(30, 58, 95, 0.95);
  color: #e0f2fe;
  font-size: 11px;
  font-weight: 700;
}

.aw-rf-dialog {
  box-sizing: border-box;
  width: min(520px, calc(100dvw - 28px));
  max-height: min(78dvh, 660px);
  padding: 0;
  border-radius: 14px;
  border: 1px solid rgba(147, 197, 253, 0.42);
  background: rgba(10, 16, 29, 0.97);
  color: #f0f6fc;
  box-shadow: 0 22px 54px rgba(0, 0, 0, 0.65);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  overflow: hidden;
  overscroll-behavior: contain;
}
.aw-rf-dialog::backdrop {
  background: rgba(4, 8, 16, 0.56);
}
.aw-rf-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.22);
}
.aw-rf-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-rf-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-rf-sub {
  margin: 0;
  font-size: 12px;
  color: #cbd5e1;
}
.aw-rf-close {
  min-width: 32px;
  min-height: 32px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.92);
  color: #f8fafc;
  font: 700 14px/1 system-ui, sans-serif;
  cursor: pointer;
}
.aw-rf-body {
  padding: 12px 16px 14px;
  overflow-y: auto;
  overscroll-behavior: contain;
  max-height: calc(min(78dvh, 660px) - 122px);
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.aw-rf-envelope {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(147, 197, 253, 0.34);
  background: rgba(14, 24, 44, 0.92);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-rf-envelope-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.aw-rf-envelope-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid rgba(125, 211, 252, 0.55);
  background: #0c4a6e;
  color: #e0f2fe;
  font: 700 11px/1.25 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
}
.aw-rf-envelope-badge[data-state="handoff"] {
  background: #065f46;
  color: #d1fae5;
  border-color: rgba(52, 211, 153, 0.72);
}
.aw-rf-envelope-badge[data-state="warn"] {
  background: #78350f;
  color: #fef3c7;
  border-color: rgba(251, 191, 36, 0.75);
}
.aw-rf-envelope-meta {
  font: 600 11px/1.25 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #bae6fd;
  font-variant-numeric: tabular-nums;
}
.aw-rf-envelope-advisory {
  font-size: 12px;
  line-height: 1.35;
  color: #e2e8f0;
  overflow-wrap: anywhere;
}
.aw-rf-envelope-advisory[data-warn="true"] {
  color: #fde68a;
  font-weight: 600;
}
.aw-rf-group-title {
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #93c5fd;
}
.aw-rf-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-rf-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid rgba(148, 163, 184, 0.2);
  background: rgba(15, 23, 42, 0.85);
}
.aw-rf-row-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.aw-rf-row-label {
  font-size: 13px;
  font-weight: 600;
  color: #f8fafc;
}
.aw-rf-row-desc {
  font-size: 11.5px;
  color: #cbd5e1;
}
.aw-rf-tool-toggle {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 28px;
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid rgba(147, 197, 253, 0.45);
  background: rgba(17, 29, 52, 0.94);
  color: #f0f6fc;
  font: 600 12px/1.2 system-ui, sans-serif;
  text-decoration: none;
  white-space: nowrap;
}
.aw-rf-tool-toggle[data-active="true"] {
  border-color: rgba(56, 189, 248, 0.9);
  background: rgba(12, 74, 110, 0.95);
  color: #f0f9ff;
}
.aw-rf-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  border-top: 1px solid rgba(148, 163, 184, 0.22);
  background: rgba(8, 13, 24, 0.95);
}
.aw-rf-status {
  font-size: 11.5px;
  color: #cbd5e1;
}
.aw-rf-btn {
  min-height: 30px;
  padding: 4px 11px;
  border-radius: 8px;
  border: 1px solid rgba(147, 197, 253, 0.45);
  background: rgba(15, 23, 42, 0.94);
  color: #f0f6fc;
  font: 600 12px/1.2 system-ui, sans-serif;
  cursor: pointer;
}

@media (max-width: 720px) {
  .aw-rf-dock {
    left: 8px;
    top: 416px;
  }
  .aw-rf-pill,
  .aw-rf-close,
  .aw-rf-btn,
  .aw-rf-tool-toggle {
    min-height: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-rf-pill,
  .aw-rf-btn,
  .aw-rf-tool-toggle {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-rf-dialog,
  .aw-rf-row,
  .aw-rf-envelope,
  .aw-rf-envelope-badge,
  .aw-rf-envelope-badge[data-state="handoff"],
  .aw-rf-envelope-badge[data-state="warn"],
  .aw-rf-count {
    forced-color-adjust: auto;
    border: 1px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-rf-pill,
  .aw-rf-pill:hover,
  .aw-rf-btn,
  .aw-rf-btn:hover,
  .aw-rf-close,
  .aw-rf-close:hover,
  .aw-rf-tool-toggle,
  .aw-rf-tool-toggle:hover {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-rf-pill:disabled,
  .aw-rf-btn:disabled,
  .aw-rf-close:disabled {
    forced-color-adjust: auto;
    border: 1px solid GrayText;
    background: ButtonFace;
    color: GrayText;
  }
  .aw-rf-pill:hover,
  .aw-rf-btn:hover,
  .aw-rf-close:hover,
  .aw-rf-tool-toggle:hover {
    border-color: Highlight;
  }
  .aw-rf-tool-toggle[data-active="true"],
  .aw-rf-tool-toggle[data-active="true"]:hover {
    forced-color-adjust: auto;
    border: 1px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-rf-pill:focus-visible,
  .aw-rf-btn:focus-visible,
  .aw-rf-close:focus-visible,
  .aw-rf-tool-toggle:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleRefCounts = new WeakMap<Document, number>();

function acquireStyle(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0 && !doc.getElementById(RINGWORLD_FLIGHT_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = RINGWORLD_FLIGHT_STYLE_ID;
    style.textContent = RINGWORLD_FLIGHT_HUD_CSS;
    (doc.head ?? doc.documentElement).appendChild(style);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (styleRefCounts.get(doc) ?? 1) - 1;
    if (count <= 0) {
      styleRefCounts.delete(doc);
      doc.getElementById(RINGWORLD_FLIGHT_STYLE_ID)?.remove();
    } else {
      styleRefCounts.set(doc, count);
    }
  };
}

export interface MountRingworldFlightHudOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly spec?: RingSpec;
  readonly activeCoreCount: number;
  readonly requestedFlags: ReadonlySet<string>;
  readonly currentSearch: string;
  readonly currentPathname?: string;
}

export interface RingworldFlightHudHandle {
  readonly dock: HTMLElement;
  readonly toggleButton: HTMLButtonElement;
  readonly dialog: HTMLDialogElement;
  readonly envelope: RingworldFlightEnvelopeSnapshot | null;
  getHabitatStatus(): RingworldFlightHabitatStatus;
  setRingSpec(spec: RingSpec | undefined): void;
  open(): void;
  close(): void;
  isOpen(): boolean;
  stop(): void;
}

function isCleanViewActive(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
    if (doc.body?.classList?.contains('aw-clean')) return true;
    if (typeof doc.querySelector === 'function') {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
      if (doc.querySelector('.aw-clean') !== null) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function hasOtherOpenDialog(doc: Document | undefined, self: HTMLDialogElement): boolean {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false;
  try {
    const openDialogs = doc.querySelectorAll('dialog[open]');
    for (let i = 0; i < openDialogs.length; i++) {
      if (openDialogs[i] !== self) return true;
    }
  } catch {
    // Isolate fake DOM implementations without full selector support.
  }
  return false;
}

/**
 * Mounts the zero-overlap bottom-center caption/toast clearance rules and the collapsed
 * `Flight Tools` left-rail pill + on-demand native `<dialog>` drawer for optional flight overlays.
 */
export function mountRingworldFlightHud(
  opts: MountRingworldFlightHudOptions,
): RingworldFlightHudHandle {
  const doc = opts.doc ?? document;
  const win = opts.win ?? doc.defaultView ?? globalThis.window;
  const releaseStyle = acquireStyle(doc);

  const activeOptionalCount = RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_FLAG_NAMES.filter((f) =>
    opts.requestedFlags.has(f),
  ).length;

  const dock = doc.createElement('div');
  dock.className = 'aw-rf-dock';
  dock.dataset.awFlightDock = '1';

  const toggleButton = doc.createElement('button');
  toggleButton.type = 'button';
  toggleButton.className = 'aw-rf-pill';
  toggleButton.setAttribute('aria-haspopup', 'dialog');
  toggleButton.setAttribute('aria-expanded', 'false');
  toggleButton.setAttribute(
    'aria-label',
    `Flight Tools (${RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_TOOLS.length} optional overlays)`,
  );

  const btnText = doc.createElement('span');
  btnText.textContent = 'Flight Tools';
  const badge = doc.createElement('span');
  badge.className = 'aw-rf-count';
  badge.textContent =
    activeOptionalCount > 0
      ? `+${activeOptionalCount}`
      : String(RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_TOOLS.length);
  toggleButton.append(btnText, badge);
  dock.appendChild(toggleButton);

  const dialog = doc.createElement('dialog');
  dialog.className = 'aw-rf-dialog';
  dialog.setAttribute('aria-label', 'Ringworld Flight Tools');

  const head = doc.createElement('div');
  head.className = 'aw-rf-head';
  const titleWrap = doc.createElement('div');
  titleWrap.className = 'aw-rf-title-wrap';
  const title = doc.createElement('h2');
  title.className = 'aw-rf-title';
  title.textContent = 'Ringworld Flight Tools';
  const sub = doc.createElement('p');
  sub.className = 'aw-rf-sub';
  sub.textContent = `${opts.activeCoreCount} core flight passes active · ${RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_TOOLS.length} optional overlays on demand`;
  titleWrap.append(title, sub);

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-rf-close';
  closeBtn.setAttribute('aria-label', 'Close Flight Tools');
  closeBtn.textContent = '×';
  head.append(titleWrap, closeBtn);

  const body = doc.createElement('div');
  body.className = 'aw-rf-body';

  let activeSpec: RingSpec | undefined = opts.spec;
  let liveEnvelope: RingworldFlightEnvelopeSnapshot | null = null;

  const envelopeCard = doc.createElement('section');
  envelopeCard.className = 'aw-rf-envelope';
  envelopeCard.dataset.rfEnvelope = 'true';
  envelopeCard.setAttribute('aria-label', 'Flight Envelope & Habitat Readiness');
  const envelopeHead = doc.createElement('div');
  envelopeHead.className = 'aw-rf-envelope-head';
  const envelopeBadge = doc.createElement('span');
  envelopeBadge.className = 'aw-rf-envelope-badge';
  envelopeBadge.dataset.rfEnvelopeBadge = 'true';
  const envelopeMeta = doc.createElement('span');
  envelopeMeta.className = 'aw-rf-envelope-meta';
  envelopeMeta.dataset.rfEnvelopeMeta = 'true';
  envelopeHead.append(envelopeBadge, envelopeMeta);
  const envelopeAdvisory = doc.createElement('div');
  envelopeAdvisory.className = 'aw-rf-envelope-advisory';
  envelopeAdvisory.dataset.rfEnvelopeAdvisory = 'true';
  envelopeCard.append(envelopeHead, envelopeAdvisory);
  body.appendChild(envelopeCard);

  const syncEnvelopeCard = (): RingworldFlightHabitatStatus => {
    const st = resolveRingworldFlightHabitatStatus(activeSpec, liveEnvelope);
    envelopeBadge.dataset.state = st.badgeState;
    envelopeBadge.textContent = st.badgeLabel;
    envelopeMeta.textContent = st.metaLabel;
    envelopeAdvisory.dataset.warn = st.badgeState === 'warn' ? 'true' : 'false';
    envelopeAdvisory.textContent = st.advisoryLabel;
    return st;
  };
  syncEnvelopeCard();

  const pathname = opts.currentPathname ?? win?.location?.pathname ?? '/';

  for (const cat of CATEGORY_ORDER) {
    const tools = RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_TOOLS.filter((t) => t.category === cat);
    if (tools.length === 0) continue;

    const section = doc.createElement('section');
    const heading = doc.createElement('h3');
    heading.className = 'aw-rf-group-title';
    heading.textContent = CATEGORY_LABELS[cat];
    const list = doc.createElement('div');
    list.className = 'aw-rf-list';

    for (const tool of tools) {
      const isActive = opts.requestedFlags.has(tool.flag);
      const row = doc.createElement('div');
      row.className = 'aw-rf-row';

      const meta = doc.createElement('div');
      meta.className = 'aw-rf-row-meta';
      const labelEl = doc.createElement('span');
      labelEl.className = 'aw-rf-row-label';
      labelEl.textContent = tool.label;
      const descEl = doc.createElement('span');
      descEl.className = 'aw-rf-row-desc';
      descEl.textContent = tool.summary;
      meta.append(labelEl, descEl);

      const link = doc.createElement('a');
      link.className = 'aw-rf-tool-toggle';
      link.dataset.flag = tool.flag;
      link.dataset.active = isActive ? 'true' : 'false';
      link.href = buildFlightOverlayToggleUrl(tool.flag, opts.currentSearch, pathname);
      link.textContent = isActive ? 'Active (Remove)' : '+ Enable';
      link.setAttribute(
        'aria-label',
        isActive ? `Disable ${tool.label} overlay` : `Enable ${tool.label} overlay`,
      );

      row.append(meta, link);
      list.appendChild(row);
    }

    section.append(heading, list);
    body.appendChild(section);
  }

  const foot = doc.createElement('div');
  foot.className = 'aw-rf-foot';
  const statusEl = doc.createElement('span');
  statusEl.className = 'aw-rf-status';
  statusEl.setAttribute('aria-live', 'polite');
  statusEl.textContent = 'Core HUD: Autopilot + Soaring HUD (0-overlap layout)';

  const copyBtn = doc.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'aw-rf-btn';
  copyBtn.textContent = 'Copy Flight Link';
  foot.append(statusEl, copyBtn);

  dialog.append(head, body, foot);
  doc.body.append(dock, dialog);

  const isOpen = (): boolean => dialog.open || dialog.hasAttribute('open');

  const open = (): void => {
    if (isOpen()) return;
    if (typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
    } else {
      dialog.setAttribute('open', '');
    }
    toggleButton.setAttribute('aria-expanded', 'true');
  };

  const close = (): void => {
    if (!isOpen()) return;
    if (typeof dialog.close === 'function') {
      try {
        dialog.close();
      } catch {
        dialog.removeAttribute('open');
      }
    } else {
      dialog.removeAttribute('open');
    }
    toggleButton.setAttribute('aria-expanded', 'false');
    if (!isCleanViewActive(doc) && toggleButton.isConnected !== false) {
      try {
        toggleButton.focus();
      } catch {
        // Isolate synthetic focus failures.
      }
    }
  };

  const onToggleClick = (): void => {
    if (isOpen()) {
      close();
    } else {
      open();
    }
  };

  const onCloseClick = (): void => close();

  const onDialogClick = (ev: MouseEvent): void => {
    if (ev.target === dialog) close();
  };

  const onDialogClose = (): void => {
    if (stopped || isOpen()) return;
    toggleButton.setAttribute('aria-expanded', 'false');
  };

  const onCopyClick = (): void => {
    const url =
      win?.location?.href ??
      `${pathname}${opts.currentSearch.startsWith('?') ? opts.currentSearch : opts.currentSearch ? `?${opts.currentSearch}` : ''}`;
    const clip = win?.navigator?.clipboard;
    if (clip && typeof clip.writeText === 'function') {
      void clip
        .writeText(url)
        .then(() => {
          statusEl.textContent = 'Flight link copied to clipboard.';
        })
        .catch(() => {
          statusEl.textContent = 'Copy blocked — copy URL from the address bar.';
        });
    } else {
      statusEl.textContent = 'Copy URL from the address bar.';
    }
  };

  const onKeyDownCapture = (ev: KeyboardEvent): void => {
    if (ev?.code !== 'Escape' || !isOpen()) return;
    if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return;
    if (hasOtherOpenDialog(doc, dialog)) return;
    if (isEditableKeyTarget(ev, doc)) return;
    ev.preventDefault();
    ev.stopPropagation();
    close();
  };

  const seenEnvelopeEvents = new WeakSet<Event>();
  const onCraftEnvelopeEvent = (ev: Event): void => {
    if (stopped || seenEnvelopeEvents.has(ev)) return;
    seenEnvelopeEvents.add(ev);
    const snap = sanitizeRingworldFlightEnvelope((ev as CustomEvent<unknown>).detail);
    if (!snap) return;
    liveEnvelope = snap;
    syncEnvelopeCard();
  };

  const setRingSpec = (nextSpec: RingSpec | undefined): void => {
    if (stopped) return;
    activeSpec = nextSpec;
    liveEnvelope = null;
    syncEnvelopeCard();
  };

  toggleButton.addEventListener('click', onToggleClick);
  closeBtn.addEventListener('click', onCloseClick);
  dialog.addEventListener('click', onDialogClick);
  dialog.addEventListener('close', onDialogClose);
  copyBtn.addEventListener('click', onCopyClick);
  win?.addEventListener('keydown', onKeyDownCapture, true);
  doc.addEventListener(RINGWORLD_FLIGHT_ENVELOPE_EVENT, onCraftEnvelopeEvent, { passive: true });
  win?.addEventListener(RINGWORLD_FLIGHT_ENVELOPE_EVENT, onCraftEnvelopeEvent, { passive: true });

  let stopped = false;
  return {
    dock,
    toggleButton,
    dialog,
    get envelope() {
      return liveEnvelope;
    },
    getHabitatStatus: () => resolveRingworldFlightHabitatStatus(activeSpec, liveEnvelope),
    setRingSpec,
    open,
    close,
    isOpen,
    stop() {
      if (stopped) return;
      stopped = true;
      liveEnvelope = null;
      toggleButton.removeEventListener('click', onToggleClick);
      closeBtn.removeEventListener('click', onCloseClick);
      dialog.removeEventListener('click', onDialogClick);
      dialog.removeEventListener('close', onDialogClose);
      copyBtn.removeEventListener('click', onCopyClick);
      win?.removeEventListener('keydown', onKeyDownCapture, true);
      doc.removeEventListener(RINGWORLD_FLIGHT_ENVELOPE_EVENT, onCraftEnvelopeEvent);
      win?.removeEventListener(RINGWORLD_FLIGHT_ENVELOPE_EVENT, onCraftEnvelopeEvent);
      if (isOpen()) {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute('open');
        }
      }
      dialog.remove();
      dock.remove();
      releaseStyle();
    },
  };
}
