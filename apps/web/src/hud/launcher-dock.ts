// Bottom-center HUD utility dock for the graduated bare-`/` launcher pills (Closes #4734).
//
// Paul's wide screenshot showed launcher pills scattered over the sky (Field Guide at
// `left: 388px`, the `?` and `⚙` triggers overlapping beside the compass, Edits / Atlas /
// Presence stacked under it, the Ring Map orphaned mid-sky) and Journal + Autopilot loose
// under the top-left RING card. The target layout keeps four clean zones:
//
//   top-center   compass only
//   top-left     RING card + Presence only
//   top-right    the existing `.aw-top-right` stack (untouched)
//   bottom-center ONE wrapping glass dock holding every graduated launcher pill
//
// Each launcher module still creates and owns its own host element and appends it to
// `document.body`. This dock adopts those hosts (by class) as they appear, so no module needs
// to know about the dock, and tests that mount a module on its own keep their own geometry.
// An id-scoped stylesheet (`#aw-hud-dock > ...`, specificity 1-0-0) neutralises each module's
// fixed coordinates and `:has(...)` offset ladders without `!important`. Non-modal drawers
// inside docked hosts open upward. On phones (narrow or short viewports) the dock becomes
// `display: contents` and every module falls back to its own mobile layout.
import { HUD_Z_DRAWER_OPEN, HUD_Z_LAUNCHER } from './z-ladder.ts';

export const HUD_DOCK_ID = 'aw-hud-dock';
export const HUD_DOCK_STYLE_ID = 'aw-hud-dock-style';

/** Graduated bare-`/` launcher hosts, in left-to-right dock order. */
export const HUD_DOCK_LAUNCHERS: ReadonlyArray<{
  readonly selector: string;
  readonly name: string;
}> = Object.freeze([
  { selector: '.aw-cg-trigger', name: 'controls-guide' },
  { selector: '.aw-opt-trigger', name: 'options-drawer' },
  { selector: '.aw-fg-host', name: 'field-guide' },
  { selector: '.aw-ej-host', name: 'expedition-journal' },
  { selector: '.aw-fa-host', name: 'flight-autopilot' },
  { selector: '.aw-rm-root', name: 'ring-minimap' },
  { selector: '.aw-atlas-trigger', name: 'ring-atlas' },
  { selector: '.aw-live-presence', name: 'live-presence' },
  { selector: '.aw-se-root', name: 'shared-edits' },
  { selector: '.aw-sm-root', name: 'sound-mixer' },
  { selector: '.aw-chud-peek-pill', name: 'contextual-hud' },
  { selector: '.aw-surv-pill', name: 'survival' },
]);

/** Non-modal popovers inside docked hosts; any of them open lifts the dock to the drawer rung. */
const DOCK_POPOVERS = [
  '.aw-live-presence__drawer',
  '.aw-se-drawer',
  '.aw-rm-card',
  '.aw-sm-panel',
] as const;

/** Desktop only: phones keep each module's own mobile placement (`mobile-shell`, #378). */
const DESKTOP_MQ = '(min-width: 761px) and (min-height: 561px)';

const orderRules = HUD_DOCK_LAUNCHERS.map(
  (l, i) => `  #${HUD_DOCK_ID} > ${l.selector} { order: ${i}; }`,
).join('\n');

const openSelector = DOCK_POPOVERS.map((p) => `${p}:not([hidden])`).join(', ');

export const HUD_DOCK_CSS = `
#${HUD_DOCK_ID} { display: contents; }
html.aw-clean #${HUD_DOCK_ID},
body.aw-clean #${HUD_DOCK_ID},
.aw-clean #${HUD_DOCK_ID},
body:has(.aw-ui.aw-clean) #${HUD_DOCK_ID} {
  display: none;
}
@media ${DESKTOP_MQ} {
  #${HUD_DOCK_ID} {
    position: fixed;
    left: 0;
    right: 0;
    bottom: max(12px, env(safe-area-inset-bottom, 0px));
    margin-inline: auto;
    width: fit-content;
    max-width: min(620px, calc(100vw - 680px));
    box-sizing: border-box;
    display: flex;
    flex-wrap: wrap-reverse;
    justify-content: center;
    align-items: flex-end;
    gap: 5px;
    padding: 5px 8px;
    border-radius: 16px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(10, 13, 20, 0.72);
    backdrop-filter: blur(10px);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
    z-index: ${HUD_Z_LAUNCHER};
    pointer-events: none;
  }
  #${HUD_DOCK_ID}:not(:has(> :not([hidden]))) {
    display: none;
  }
  #${HUD_DOCK_ID}:has(${openSelector}) {
    z-index: ${HUD_Z_DRAWER_OPEN};
  }
  :where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty)), body:has(.aw-toast.aw-show)) #${HUD_DOCK_ID} {
    bottom: max(72px, env(safe-area-inset-bottom, 0px));
  }
  #${HUD_DOCK_ID} > * {
    position: relative;
    inset: auto;
    transform: none;
    margin: 0;
    max-width: none;
    z-index: auto;
    pointer-events: auto;
  }
  #${HUD_DOCK_ID} > .aw-sm-root { pointer-events: none; }
  #${HUD_DOCK_ID} > .aw-sm-root > .aw-sm-pill,
  #${HUD_DOCK_ID} > .aw-sm-root > .aw-sm-panel { pointer-events: auto; }
${orderRules}
  #${HUD_DOCK_ID} .aw-live-presence__drawer,
  #${HUD_DOCK_ID} .aw-se-drawer,
  #${HUD_DOCK_ID} .aw-rm-card,
  #${HUD_DOCK_ID} .aw-sm-panel {
    position: absolute;
    top: auto;
    bottom: calc(100% + 10px);
    left: 50%;
    right: auto;
    transform: translateX(-50%);
    max-height: min(65dvh, 460px);
    overflow-y: auto;
  }
  @supports (anchor-name: --a) and (position-anchor: --a) and (position-try-fallbacks: flip-inline) {
    @position-try --aw-dock-inline-start {
      left: anchor(left);
      right: auto;
      transform: none;
    }
    @position-try --aw-dock-inline-end {
      right: anchor(right);
      left: auto;
      transform: none;
    }
    #${HUD_DOCK_ID} > .aw-live-presence { anchor-name: --aw-dock-presence; }
    #${HUD_DOCK_ID} > .aw-se-root { anchor-name: --aw-dock-edits; }
    #${HUD_DOCK_ID} > .aw-rm-root { anchor-name: --aw-dock-minimap; }
    #${HUD_DOCK_ID} > .aw-sm-root { anchor-name: --aw-dock-mixer; }
    #${HUD_DOCK_ID} .aw-live-presence__drawer { position-anchor: --aw-dock-presence; }
    #${HUD_DOCK_ID} .aw-se-drawer { position-anchor: --aw-dock-edits; }
    #${HUD_DOCK_ID} .aw-rm-card { position-anchor: --aw-dock-minimap; }
    #${HUD_DOCK_ID} .aw-sm-panel { position-anchor: --aw-dock-mixer; }
    #${HUD_DOCK_ID} .aw-live-presence__drawer,
    #${HUD_DOCK_ID} .aw-se-drawer,
    #${HUD_DOCK_ID} .aw-rm-card,
    #${HUD_DOCK_ID} .aw-sm-panel {
      position: fixed;
      inset: auto;
      bottom: anchor(top);
      left: anchor(center);
      transform: translateX(-50%);
      margin-bottom: 10px;
      position-try-fallbacks: --aw-dock-inline-start, --aw-dock-inline-end, flip-inline;
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    #${HUD_DOCK_ID} .aw-live-presence__drawer:not([hidden]),
    #${HUD_DOCK_ID} .aw-se-drawer:not([hidden]),
    #${HUD_DOCK_ID} .aw-rm-card:not([hidden]),
    #${HUD_DOCK_ID} .aw-sm-panel:not([hidden]) {
      opacity: 1;
      translate: 0 0;
      transition: opacity 0.16s ease, translate 0.16s ease;
    }
    @starting-style {
      #${HUD_DOCK_ID} .aw-live-presence__drawer:not([hidden]),
      #${HUD_DOCK_ID} .aw-se-drawer:not([hidden]),
      #${HUD_DOCK_ID} .aw-rm-card:not([hidden]),
      #${HUD_DOCK_ID} .aw-sm-panel:not([hidden]) {
        opacity: 0.01;
        translate: 0 6px;
      }
    }
  }
  @supports (reading-flow: flex-visual) {
    #${HUD_DOCK_ID} {
      reading-flow: flex-visual;
    }
  }
  @supports (text-box: trim-both cap alphabetic) {
    #${HUD_DOCK_ID} > :is(
      button,
      .aw-cg-trigger,
      .aw-opt-trigger,
      .aw-atlas-trigger,
      .aw-chud-peek-pill,
      .aw-surv-pill
    ),
    #${HUD_DOCK_ID} > * > :is(
      button,
      .aw-fg-pill,
      .aw-ej-pill,
      .aw-fa-pill,
      .aw-rm-trigger,
      .aw-sm-pill,
      .aw-se-pill
    ) {
      text-box: trim-both cap alphabetic;
    }
  }
}
@media (prefers-reduced-motion: reduce) {
  #${HUD_DOCK_ID}, #${HUD_DOCK_ID} > *, #${HUD_DOCK_ID} > * > * {
    transition: none;
    translate: none;
  }
}
@media (forced-colors: active) {
  #${HUD_DOCK_ID} {
    border: 1px solid CanvasText;
    background: Canvas;
  }
  #${HUD_DOCK_ID} button:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

interface DockState {
  refs: number;
  stop: () => void;
}

const dockStates = new WeakMap<Document, DockState>();

function matchesLauncher(el: Element): boolean {
  for (const l of HUD_DOCK_LAUNCHERS) {
    if (el.matches(l.selector)) return true;
  }
  return false;
}

function startDock(doc: Document): () => void {
  const body = doc.body;
  const style = doc.createElement('style');
  style.id = HUD_DOCK_STYLE_ID;
  style.textContent = HUD_DOCK_CSS;
  doc.head.appendChild(style);

  const dock = doc.createElement('div');
  dock.id = HUD_DOCK_ID;
  dock.setAttribute('role', 'toolbar');
  dock.setAttribute('aria-label', 'HUD tools');
  body.appendChild(dock);

  const adopt = (el: Element): void => {
    if (el !== dock && el.parentElement === body && matchesLauncher(el)) dock.appendChild(el);
  };
  for (const el of Array.from(body.children)) adopt(el);

  const Observer = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
  const observer =
    typeof Observer === 'function'
      ? new Observer((records) => {
          for (const r of records) {
            for (const n of Array.from(r.addedNodes)) {
              if (n.nodeType === 1) adopt(n as Element);
            }
          }
        })
      : null;
  observer?.observe(body, { childList: true });

  return () => {
    observer?.disconnect();
    // Hand any still-mounted hosts back to <body> so their owners' teardown keeps working.
    for (const el of Array.from(dock.children)) body.appendChild(el);
    dock.remove();
    style.remove();
  };
}

/**
 * Mounts the bottom-center launcher dock once per document (ref-counted) and adopts every
 * graduated launcher host already on, or later appended to, `document.body`.
 * Returns an idempotent release callback.
 */
export function attachLauncherDock(doc: Document): () => void {
  if (!doc?.body || !doc.head || typeof doc.createElement !== 'function') return () => undefined;
  let state = dockStates.get(doc);
  if (!state) {
    state = { refs: 0, stop: startDock(doc) };
    dockStates.set(doc, state);
  }
  state.refs++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const s = dockStates.get(doc);
    if (!s) return;
    s.refs--;
    if (s.refs <= 0) {
      dockStates.delete(doc);
      s.stop();
    }
  };
}
