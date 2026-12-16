import type { SystemSpaceJumpSequenceStatus } from '../jump-sequence.ts';
import { SYSTEM_SPACE_V3_STYLE_ID, type SystemSpaceBootState } from './types.ts';

export const SYSTEM_SPACE_V3_CSS = `
html.aw-clean .aw-ss-v3-strip,
body.aw-clean .aw-ss-v3-strip,
.aw-clean .aw-ss-v3-strip,
.aw-ui.aw-clean .aw-ss-v3-strip,
body:has(.aw-ui.aw-clean) .aw-ss-v3-strip,
html.aw-clean dialog.aw-uchart-dialog,
body.aw-clean dialog.aw-uchart-dialog,
.aw-clean dialog.aw-uchart-dialog,
.aw-ui.aw-clean dialog.aw-uchart-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-uchart-dialog {
  display: none;
}
dialog.aw-uchart-dialog {
  box-sizing: border-box;
}
:where(body:has(.aw-live-presence:not([hidden]))) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-p-tool-dock:not([hidden]))) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 180px);
}
:where(
  body:has(.aw-p-tool-dock:not([hidden])):has(.aw-toast.aw-show),
  body:has(.aw-p-tool-dock:not([hidden])):has(.aw-p-audio-captions:not([hidden]):not(:empty))
) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 328px);
}
.aw-ss-v3-strip {
  box-sizing: border-box;
  margin-top: 10px;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.36);
  background: rgba(12, 22, 42, 0.94);
  color: #f0f6fc;
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-width: 100%;
  overflow-wrap: anywhere;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
.aw-ss-v3-strip[hidden] {
  display: none;
}
.aw-ss-v3-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.aw-ss-v3-badge {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid rgba(125, 211, 252, 0.55);
  background: #0c4a6e;
  color: #e0f2fe;
  overflow-wrap: anywhere;
  font: 700 11px/1.25 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
}
.aw-ss-v3-badge[data-state="handoff"],
.aw-ss-v3-badge[data-state="gate"] {
  background: #065f46;
  color: #d1fae5;
  border-color: rgba(52, 211, 153, 0.72);
}
.aw-ss-v3-badge[data-state="warn"] {
  background: #78350f;
  color: #fef3c7;
  border-color: rgba(251, 191, 36, 0.72);
}
.aw-ss-v3-meta {
  font: 600 11px/1.25 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #bae6fd;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.aw-ss-v3-detail {
  font-size: 12px;
  line-height: 1.35;
  color: #e2e8f0;
  overflow-wrap: anywhere;
}
.aw-ss-v3-detail[data-warn="true"] {
  color: #fde68a;
  font-weight: 600;
}
@media (max-width: 600px) {
  dialog.aw-uchart-dialog {
    box-sizing: border-box;
    width: calc(100vw - 24px);
    max-width: calc(100vw - 24px);
    padding: 12px;
  }
  .aw-ss-v3-strip {
    padding: 8px 10px;
  }
}
@media (forced-colors: active) {
  .aw-ss-v3-strip,
  .aw-ss-v3-badge,
  .aw-ss-v3-badge[data-state="handoff"],
  .aw-ss-v3-badge[data-state="gate"],
  .aw-ss-v3-badge[data-state="warn"] {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ss-v3-meta,
  .aw-ss-v3-detail,
  .aw-ss-v3-detail[data-warn="true"] {
    forced-color-adjust: auto;
    color: CanvasText;
  }
  .aw-ss-v3-strip button,
  .aw-ss-v3-strip button:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-ss-v3-strip button[aria-pressed="true"],
  .aw-ss-v3-strip button[aria-pressed="true"]:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ss-v3-strip button:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ss-v3-strip button:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const v3StyleRefCounts = new WeakMap<Document, number>();

function acquireV3Styles(doc: Document | undefined): boolean {
  if (!doc || typeof doc.createElement !== 'function') return false;
  const target = doc.head ?? doc.documentElement;
  if (!target || typeof target.appendChild !== 'function') return false;
  const prev = v3StyleRefCounts.get(doc) ?? 0;
  v3StyleRefCounts.set(doc, prev + 1);
  if (
    prev === 0 &&
    (typeof doc.getElementById !== 'function' || !doc.getElementById(SYSTEM_SPACE_V3_STYLE_ID))
  ) {
    const style = doc.createElement('style');
    style.id = SYSTEM_SPACE_V3_STYLE_ID;
    style.textContent = SYSTEM_SPACE_V3_CSS;
    target.appendChild(style);
  }
  return true;
}

export function releaseV3Styles(doc: Document | undefined): void {
  if (!doc) return;
  const count = v3StyleRefCounts.get(doc) ?? 0;
  if (count <= 0) return;
  if (count === 1) {
    v3StyleRefCounts.delete(doc);
    if (typeof doc.getElementById === 'function') {
      doc.getElementById(SYSTEM_SPACE_V3_STYLE_ID)?.remove();
    }
  } else {
    v3StyleRefCounts.set(doc, count - 1);
  }
}

export function syncV3DialogStrip(
  state: SystemSpaceBootState,
  doc: Document | undefined,
  seq: SystemSpaceJumpSequenceStatus,
): void {
  if (state.stopped || !doc || typeof doc.querySelector !== 'function') return;
  let dialogNode: HTMLElement | null = null;
  try {
    dialogNode = doc.querySelector('dialog.aw-uchart-dialog') as HTMLElement | null;
  } catch {
    return;
  }
  if (!dialogNode || typeof dialogNode.appendChild !== 'function') return;
  if (!state.v3StripEl && typeof doc.createElement === 'function') {
    if (!state.hasV3Style) state.hasV3Style = acquireV3Styles(doc);
    const strip = doc.createElement('section');
    strip.className = 'aw-ss-v3-strip';
    strip.dataset.ssTelemetry = 'true';
    strip.setAttribute('aria-label', 'Orbital Handoff & Exterior Telemetry');
    const head = doc.createElement('div');
    head.className = 'aw-ss-v3-head';
    const badge = doc.createElement('span');
    badge.className = 'aw-ss-v3-badge';
    badge.dataset.ssBadge = 'true';
    const meta = doc.createElement('span');
    meta.className = 'aw-ss-v3-meta';
    meta.dataset.ssMeta = 'true';
    head.append(badge, meta);
    const detail = doc.createElement('div');
    detail.className = 'aw-ss-v3-detail';
    detail.dataset.ssDetail = 'true';
    strip.append(head, detail);
    dialogNode.appendChild(strip);
    state.v3StripEl = strip;
    state.v3BadgeEl = badge;
    state.v3MetaEl = meta;
    state.v3DetailEl = detail;
  } else if (state.v3StripEl && state.v3StripEl.parentNode !== dialogNode) {
    dialogNode.appendChild(state.v3StripEl);
  }
  if (!state.v3StripEl) return;
  state.v3StripEl.hidden = !seq.visible;
  if (state.v3BadgeEl) {
    state.v3BadgeEl.dataset.state = seq.badgeState;
    state.v3BadgeEl.textContent = seq.badgeLabel;
  }
  if (state.v3MetaEl) {
    state.v3MetaEl.textContent = seq.metaLabel;
  }
  if (state.v3DetailEl) {
    state.v3DetailEl.dataset.warn = seq.badgeState === 'warn' ? 'true' : 'false';
    state.v3DetailEl.textContent = seq.detailLabel;
  }
}
