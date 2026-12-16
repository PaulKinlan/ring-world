/** CustomEvent dispatched on `document` whenever live presence status updates. */
export const LIVE_PRESENCE_EVENT = 'arcward:live-presence';
/** CustomEvent dispatched on `document` for `ExplorerAvatarsPass` (`#2435`) remote human + AI poses. */
export const EXPLORER_AVATARS_EVENT = 'arcward:explorer-avatars';
/** Collision-free hotkey (`Alt+Shift+P`) toggling the live-presence privacy/sovereignty pill. */
export const LIVE_PRESENCE_HOTKEY_CODE = 'KeyP';

export const LIVE_PRESENCE_STYLE_ID = 'aw-live-presence-style';
export const TICK_INTERVAL_MS = 67; // ~15 Hz ceiling matching craft cadence

export const LIVE_PRESENCE_CSS = `
.aw-live-presence {
  box-sizing: border-box;
  position: fixed;
  left: 50%;
  top: 60px;
  transform: translateX(-50%);
  max-width: calc(100vw - 24px);
  max-width: calc(100dvw - 24px);
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 999px;
  border: 1px solid rgba(190, 214, 245, 0.38);
  background: #0b111d;
  background-color: #0b111d;
  color: #f3f7ff;
  font: 500 12px/1.2 system-ui, -apple-system, sans-serif;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.42);
}
.aw-live-presence:has(.aw-live-presence__drawer:not([hidden])) {
  z-index: 50; /* HUD ladder: open non-modal drawer (#4734) */
}
:where(body:has(.aw-oneill-pill:not([hidden]))) .aw-live-presence,
:where(body:has(.aw-first-light:not([hidden]))) .aw-live-presence,
:where(body:has(.aw-webmcp-pill:not([hidden]))) .aw-live-presence,
:where(body:has(.aw-sd-host:not([hidden]))) .aw-live-presence,
:where(body:has(.aw-se-root:not([hidden]))) .aw-live-presence {
  top: 108px;
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-live-presence,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-webmcp-pill:not([hidden]))) .aw-live-presence,
:where(body:has(.aw-first-light:not([hidden])):has(.aw-webmcp-pill:not([hidden]))) .aw-live-presence {
  top: 152px;
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-webmcp-pill:not([hidden]))) .aw-live-presence {
  top: 196px;
}
@media (max-width: 600px) {
  .aw-live-presence {
    border-radius: 14px;
    padding: 5px 8px;
  }
}
.aw-live-presence[hidden],
html.aw-clean .aw-live-presence,
body.aw-clean .aw-live-presence,
body:has(.aw-ui.aw-clean) .aw-live-presence,
.aw-clean .aw-live-presence {
  display: none;
}
.aw-live-presence__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #8aa0bc;
  flex-shrink: 0;
}
.aw-live-presence__dot[data-state="public"] {
  background: #4be39a;
}
.aw-live-presence__label {
  white-space: nowrap;
  color: #dce7fa;
}
.aw-live-presence__health {
  white-space: nowrap;
  padding-left: 6px;
  border-left: 1px solid rgba(186, 210, 244, 0.26);
  color: #a7d8ff;
  font-variant-numeric: tabular-nums;
}
.aw-live-presence__health[hidden] {
  display: none;
}
.aw-live-presence__health[data-health="excellent"] {
  color: #7cf0b4;
}
.aw-live-presence__health[data-health="good"],
.aw-live-presence__health[data-health="connecting"] {
  color: #a7d8ff;
}
.aw-live-presence__health[data-health="degraded"] {
  color: #ffd479;
}
.aw-live-presence__health[data-health="reconnecting"],
.aw-live-presence__health[data-health="offline"] {
  color: #ffb3b8;
}
.aw-live-presence__btn {
  appearance: none;
  border: 1px solid rgba(186, 210, 244, 0.42);
  border-radius: 999px;
  padding: 3px 8px;
  background: #17243b;
  background-color: #17243b;
  color: #f5f9ff;
  font: 600 11.5px/1.2 inherit;
  cursor: pointer;
  white-space: nowrap;
}
.aw-live-presence__btn:hover:not(:disabled) {
  background: #213454;
  background-color: #213454;
  border-color: #a7d8ff;
}
.aw-live-presence__btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.aw-live-presence__btn[aria-pressed="true"] {
  background: #164e3f;
  background-color: #164e3f;
  border-color: #70e8b2;
  color: #f4fff9;
}
.aw-live-presence__btn[aria-pressed="true"]:hover:not(:disabled) {
  background: #1c624f;
  background-color: #1c624f;
  border-color: #9bf3ca;
}
.aw-live-presence__btn--primary {
  background: #075985;
  background-color: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-live-presence__btn--primary:hover:not(:disabled) {
  background: #0c6b9e;
  background-color: #0c6b9e;
  border-color: #bae6fd;
}
.aw-live-presence__btn:focus-visible {
  outline: 2px solid #8ec5ff;
  outline-offset: 2px;
}
.aw-live-presence__drawer {
  box-sizing: border-box;
  position: absolute;
  top: calc(100% + 8px);
  left: 50%;
  right: auto;
  transform: translateX(-50%);
  width: min(296px, calc(100vw - 24px));
  width: min(296px, calc(100dvw - 24px));
  max-height: calc(100vh - 220px);
  max-height: calc(100dvh - 220px);
  overflow-y: auto;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid rgba(167, 216, 255, 0.44);
  background: #0d1422;
  background-color: #0d1422;
  color: #f3f7ff;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.62);
}
.aw-live-presence__drawer[hidden] {
  display: none;
}
.aw-live-presence__drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.aw-live-presence__drawer-title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #93e5ff;
}
.aw-live-presence__drawer-meta {
  margin: 0 0 8px;
  font-size: 11.5px;
  color: #cbd7ea;
}
.aw-live-presence__activity {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin: 0 0 8px;
}
.aw-live-presence__activity[hidden] {
  display: none;
}
.aw-live-presence__activity-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid #4e7aa6;
  background: #12233a;
  background-color: #12233a;
  color: #e6f4ff;
  font-size: 11px;
  font-weight: 600;
}
.aw-live-presence__roster {
  list-style: none;
  margin: 0 0 8px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.aw-live-presence__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px solid #26354d;
  background: #121c2e;
  background-color: #121c2e;
  font-size: 11.5px;
}
.aw-live-presence__row-main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.aw-live-presence__row-name {
  font-weight: 600;
  color: #f4f7fc;
  white-space: nowrap;
}
.aw-live-presence__row-dist {
  color: #cbd7ea;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.aw-live-presence__badge {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  border: 1px solid #4d6487;
  background: #172338;
  background-color: #172338;
  color: #f3f7ff;
}
.aw-live-presence__badge--agent {
  background: #3d270a;
  background-color: #3d270a;
  border-color: #f5b963;
  color: #ffe8c2;
}
.aw-live-presence__badge--human {
  background: #113b2c;
  background-color: #113b2c;
  border-color: #6ce5ad;
  color: #dbffec;
}
.aw-live-presence__empty {
  margin: 0 0 8px;
  font-size: 11.5px;
  color: #cbd7ea;
}
.aw-live-presence__drawer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.aw-live-presence__copy-status {
  margin: 6px 0 0;
  min-height: 1.15em;
  font-size: 11.5px;
  color: #86e0a2;
}
@media (prefers-reduced-motion: reduce) {
  .aw-live-presence,
  .aw-live-presence__btn,
  .aw-live-presence__drawer {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-live-presence, .aw-live-presence__drawer, .aw-live-presence__row,
  .aw-live-presence__badge, .aw-live-presence__badge--agent, .aw-live-presence__badge--human {
    forced-color-adjust: auto; border: 1px solid ButtonText; background: Canvas; background-color: Canvas; color: CanvasText;
  }
  .aw-live-presence__activity-chip {
    forced-color-adjust: auto; border: 1px solid ButtonText; background: ButtonFace; background-color: ButtonFace; color: ButtonText;
  }
  .aw-live-presence__btn,
  .aw-live-presence__btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    background-color: ButtonFace;
    color: ButtonText;
  }
  .aw-live-presence__btn[aria-pressed="true"],
  .aw-live-presence__btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-live-presence__btn--primary,
  .aw-live-presence__btn--primary:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid Highlight;
    background: Highlight;
    background-color: Highlight;
    color: HighlightText;
  }
  .aw-live-presence__btn:disabled,
  .aw-live-presence__btn--primary:disabled {
    forced-color-adjust: auto;
    border: 1px solid GrayText;
    background: ButtonFace;
    background-color: ButtonFace;
    color: GrayText;
    opacity: 1;
  }
  .aw-live-presence__health {
    border-left-color: ButtonText;
    color: CanvasText;
  }
  .aw-live-presence__drawer-title,
  .aw-live-presence__drawer-meta,
  .aw-live-presence__copy-status,
  .aw-live-presence__empty,
  .aw-live-presence__row-name,
  .aw-live-presence__row-dist {
    color: CanvasText;
  }
  .aw-live-presence__btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const livePresenceStyleRefs = new WeakMap<
  Document,
  { count: number; el: HTMLStyleElement | null }
>();

/** Ref-counted injection of `LIVE_PRESENCE_CSS` into `doc.head`. */
export function acquireLivePresenceStyle(doc: Document): void {
  const existing = livePresenceStyleRefs.get(doc);
  if (existing) {
    existing.count += 1;
    return;
  }
  let el: HTMLStyleElement | null = null;
  if (!doc.getElementById?.(LIVE_PRESENCE_STYLE_ID) && doc.head) {
    el = doc.createElement('style');
    el.id = LIVE_PRESENCE_STYLE_ID;
    el.textContent = LIVE_PRESENCE_CSS;
    doc.head.appendChild(el);
  }
  livePresenceStyleRefs.set(doc, { count: 1, el });
}

/** Releases one style reference and removes the `<style>` tag when the last instance unmounts. */
export function releaseLivePresenceStyle(doc: Document): void {
  const existing = livePresenceStyleRefs.get(doc);
  if (!existing) return;
  existing.count -= 1;
  if (existing.count <= 0) {
    livePresenceStyleRefs.delete(doc);
    if (existing.el) {
      existing.el.remove?.();
    } else {
      doc.getElementById?.(LIVE_PRESENCE_STYLE_ID)?.remove?.();
    }
  }
}

/** Attaches an element to `document.body` (co-located with `LIVE_PRESENCE_CSS` Clean View rules). */
export function mountLivePresenceElement(doc: Document, el: HTMLElement): void {
  doc.body.appendChild(el);
}

/** Copies text via `navigator.clipboard.writeText`, falling back to a temporary textarea copy. */
export async function copyTextWithFallback(
  win: Window | null,
  doc: Document | null,
  text: string,
): Promise<boolean> {
  try {
    if (typeof win?.navigator?.clipboard?.writeText === 'function') {
      await win.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard API unavailable; fall back to textarea execCommand.
  }
  if (
    doc &&
    typeof doc.createElement === 'function' &&
    doc.body &&
    typeof doc.body.appendChild === 'function' &&
    typeof doc.execCommand === 'function'
  ) {
    const ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    doc.body.appendChild(ta);
    try {
      ta.select();
      return Boolean(doc.execCommand('copy'));
    } catch {
      return false;
    } finally {
      ta.remove();
    }
  }
  return false;
}
