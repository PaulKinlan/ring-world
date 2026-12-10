// Canonical HUD stacking ladder for the web shell (Closes #4734).
//
// Every fixed HUD layer on the page picks one rung, so a resting launcher pill can never paint
// over an open `@arcward/ui` flyout (Paul's live report: `Autopilot · Off` at `z-index: 26`
// covering the open `Presence` flyout, which was trapped inside `#arcward-ui` at `z-index: 10`).
//
//   1..9  world / canvas overlays (arch sightlines, notable features, quick-jump targeting)
//   15    resting `document.body` launcher pills (controls guide, options, autopilot, journal, ...)
//   30    the `@arcward/ui` root (`#arcward-ui`, and `.aw-ui` inside it) at rest
//   50    an open non-modal `document.body` drawer (live presence, shared edits, ring mini-map)
//   60    the `@arcward/ui` root while one of its flyouts / drawers is open
//
// Modal `<dialog>.showModal()` surfaces use the browser top layer and sit above all of these.

export const HUD_Z_WORLD_MAX = 9;
export const HUD_Z_LAUNCHER = 15;
export const HUD_Z_UI_ROOT = 30;
export const HUD_Z_DRAWER_OPEN = 50;
export const HUD_Z_UI_ROOT_OPEN = 60;

export const HUD_LADDER_STYLE_ID = 'aw-hud-ladder-style';

/** `.aw-ui` descendants that, while shown, must float above every resting launcher pill. */
export const UI_OPEN_FLYOUT_SELECTOR =
  '.aw-presence-flyout:not([hidden]), .aw-p-atlas.aw-atlas-open:not([hidden])';

export const HUD_LADDER_CSS = `
#arcward-ui {
  z-index: ${HUD_Z_UI_ROOT};
}
#arcward-ui:has(${UI_OPEN_FLYOUT_SELECTOR}) {
  z-index: ${HUD_Z_UI_ROOT_OPEN};
}
`;

const ladderRefCounts = new WeakMap<Document, number>();

/**
 * Installs the ladder rules for `#arcward-ui` once per document (ref-counted) and returns a
 * release callback. The root must not carry an inline `z-index`, or it would beat these rules.
 */
export function ensureHudLadderStyle(doc: Document): () => void {
  if (!doc?.head || typeof doc.createElement !== 'function') return () => undefined;
  const count = ladderRefCounts.get(doc) ?? 0;
  if (count === 0 && !doc.getElementById(HUD_LADDER_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = HUD_LADDER_STYLE_ID;
    style.textContent = HUD_LADDER_CSS;
    doc.head.appendChild(style);
  }
  ladderRefCounts.set(doc, count + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (ladderRefCounts.get(doc) ?? 1) - 1;
    if (next <= 0) {
      ladderRefCounts.delete(doc);
      doc.getElementById(HUD_LADDER_STYLE_ID)?.remove();
    } else {
      ladderRefCounts.set(doc, next);
    }
  };
}
