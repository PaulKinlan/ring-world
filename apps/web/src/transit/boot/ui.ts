import type { TransitBootState, TransitUiRefs } from './helpers.ts';

/** Style element id for the in-dialog Transit v3 corridor/Option-B telemetry strip. */
export const TRANSIT_V3_STYLE_ID = 'aw-transit-v3-styles';

/** Ref-counted in-dialog CSS (zero floating HUD pills, zero `!important`, full forced-colors & Clean View parity). */
export const TRANSIT_V3_CSS = `
.aw-tr-v3-strip {
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem 0.65rem;
  margin: 0 0 0.6rem;
  padding: 0.44rem 0.65rem;
  border-radius: 0.48rem;
  border: 1px solid #3c5476;
  background: #131c2e;
  color: #e6eefb;
  font-size: 0.78em;
  line-height: 1.35;
}
.aw-tr-v3-strip[hidden],
html.aw-clean .aw-tr-v3-strip,
body.aw-clean .aw-tr-v3-strip,
.aw-clean .aw-tr-v3-strip,
.aw-ui.aw-clean .aw-tr-v3-strip,
body:has(.aw-ui.aw-clean) .aw-tr-v3-strip,
html.aw-clean dialog.aw-transit-dialog,
body.aw-clean dialog.aw-transit-dialog,
.aw-clean dialog.aw-transit-dialog,
.aw-ui.aw-clean dialog.aw-transit-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-transit-dialog {
  display: none;
}
.aw-tr-v3-strip[data-glass-crossing="true"] {
  border-color: #67e8f9;
  background: #0f2536;
  color: #e9fbff;
}
.aw-tr-v3-main {
  display: flex;
  flex-direction: column;
  gap: 0.12rem;
  min-width: 0;
}
.aw-tr-v3-title {
  font-weight: 700;
  color: #93e5ff;
}
.aw-tr-v3-profile {
  color: #cbd7ea;
}
.aw-tr-v3-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
.aw-tr-v3-badge {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  padding: 0.14rem 0.48rem;
  border-radius: 999px;
  border: 1px solid #4c6487;
  background: #182338;
  color: #f4f7fc;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.aw-tr-v3-strip[data-glass-crossing="true"] .aw-tr-v3-badge[data-role="anchor"] {
  border-color: #67e8f9;
  background: #0d3b4c;
  color: #b8f3ff;
}
@media (max-width: 600px) {
  dialog.aw-transit-dialog {
    box-sizing: border-box;
    width: calc(100vw - 24px);
    max-width: calc(100vw - 24px);
    max-height: max(220px, calc(100dvh - 32px));
    padding: 12px;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
  }
  .aw-tr-v3-strip {
    padding: 8px;
  }
  .aw-tr-v3-badge {
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
:where(body:has(.aw-live-presence:not([hidden]))) dialog.aw-transit-dialog,
:where(body:has(.aw-p-tool-dock:not([hidden]))) dialog.aw-transit-dialog {
  max-height: max(220px, calc(100dvh - 220px));
}
:where(body:has(.aw-p-tool-dock:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-transit-dialog,
:where(body:has(.aw-p-tool-dock:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-transit-dialog {
  max-height: max(220px, calc(100dvh - 300px));
}
@media (forced-colors: active) {
  .aw-tr-v3-strip,
  .aw-tr-v3-strip[data-glass-crossing="true"] {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
    forced-color-adjust: auto;
  }
  .aw-tr-v3-title,
  .aw-tr-v3-profile {
    color: CanvasText;
  }
  .aw-tr-v3-badge {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
    forced-color-adjust: auto;
  }
  .aw-tr-v3-strip[data-glass-crossing="true"] .aw-tr-v3-badge[data-role="anchor"] {
    background: Canvas;
    color: Highlight;
    border: 1px solid Highlight;
  }
}
`;

const transitV3StyleRefCount = new WeakMap<Document, number>();

export function acquireTransitV3Styles(doc: Document): void {
  const prev = transitV3StyleRefCount.get(doc) ?? 0;
  transitV3StyleRefCount.set(doc, prev + 1);
  if (prev > 0) return;
  if (typeof doc.getElementById !== 'function' || typeof doc.createElement !== 'function') return;
  try {
    if (doc.getElementById(TRANSIT_V3_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = TRANSIT_V3_STYLE_ID;
    style.textContent = TRANSIT_V3_CSS;
    const host = doc.head ?? doc.documentElement;
    host?.appendChild?.(style);
  } catch {
    // Isolate synthetic/stub document style injection errors.
  }
}

export function releaseTransitV3Styles(doc: Document): void {
  const count = transitV3StyleRefCount.get(doc) ?? 0;
  if (count <= 0) return;
  const next = count - 1;
  if (next > 0) {
    transitV3StyleRefCount.set(doc, next);
    return;
  }
  transitV3StyleRefCount.delete(doc);
  if (typeof doc.getElementById !== 'function') return;
  try {
    doc.getElementById(TRANSIT_V3_STYLE_ID)?.remove?.();
  } catch {
    // Isolate teardown errors on minimal document stubs.
  }
}

export function createEmptyTransitUiRefs(): TransitUiRefs {
  return {
    stripEl: null,
    stripTitleEl: null,
    stripProfileEl: null,
    stripAnchorEl: null,
    stripRelayEl: null,
  };
}

export function removeTransitDialogStrip(ui: TransitUiRefs): void {
  try {
    ui.stripEl?.remove?.();
  } catch {
    // Isolate DOM removal errors on stub documents.
  }
  ui.stripEl = null;
  ui.stripTitleEl = null;
  ui.stripProfileEl = null;
  ui.stripAnchorEl = null;
  ui.stripRelayEl = null;
}

export function syncTransitDialogStrip(
  state: TransitBootState,
  ui: TransitUiRefs,
  doc: Document,
): void {
  if (state.stopped || !state.hasCorridorContext || !state.openDialog) {
    if (ui.stripEl) ui.stripEl.hidden = true;
    return;
  }
  if (typeof doc.querySelector !== 'function' || typeof doc.createElement !== 'function') return;
  let dialogEl: Element | null = null;
  try {
    dialogEl = doc.querySelector('dialog.aw-transit-dialog');
  } catch {
    return;
  }
  if (!dialogEl) return;

  if (!ui.stripEl || ui.stripEl.parentNode !== dialogEl) {
    try {
      const root = doc.createElement('div');
      root.className = 'aw-tr-v3-strip';
      root.setAttribute('data-transit-v3-strip', 'true');
      const main = doc.createElement('div');
      main.className = 'aw-tr-v3-main';
      const title = doc.createElement('span');
      title.className = 'aw-tr-v3-title';
      const profile = doc.createElement('span');
      profile.className = 'aw-tr-v3-profile';
      main.appendChild(title);
      main.appendChild(profile);

      const badges = doc.createElement('div');
      badges.className = 'aw-tr-v3-badges';
      const anchor = doc.createElement('span');
      anchor.className = 'aw-tr-v3-badge';
      anchor.setAttribute('data-role', 'anchor');
      const relay = doc.createElement('span');
      relay.className = 'aw-tr-v3-badge';
      relay.setAttribute('data-role', 'relay');
      badges.appendChild(anchor);
      badges.appendChild(relay);

      root.appendChild(main);
      root.appendChild(badges);

      const subtitle =
        typeof dialogEl.querySelector === 'function'
          ? dialogEl.querySelector('.aw-transit-subtitle')
          : null;
      if (subtitle?.nextSibling && typeof dialogEl.insertBefore === 'function') {
        dialogEl.insertBefore(root, subtitle.nextSibling);
      } else {
        dialogEl.appendChild(root);
      }
      ui.stripEl = root;
      ui.stripTitleEl = title;
      ui.stripProfileEl = profile;
      ui.stripAnchorEl = anchor;
      ui.stripRelayEl = relay;
    } catch {
      return;
    }
  }

  if (
    !ui.stripEl ||
    !ui.stripTitleEl ||
    !ui.stripProfileEl ||
    !ui.stripAnchorEl ||
    !ui.stripRelayEl
  )
    return;
  ui.stripEl.hidden = !state.openDialog;
  ui.stripEl.setAttribute(
    'data-glass-crossing',
    state.corridorScratch.crossingGlassBay ? 'true' : 'false',
  );
  ui.stripEl.setAttribute('data-generator', state.corridorScratch.generator);
  ui.stripTitleEl.textContent = state.corridorScratch.corridorTitle;
  const service = state.timetableScratch;
  const platform =
    state.hasTimetable && !state.ride
      ? ` · ${service.lineClass === 'rim-wall' ? 'Rim express' : 'Tube'}: ${service.doorsOpen ? 'docked' : service.boardingPhase.replace('-', ' ')}`
      : '';
  const skip = state.lastSnapshot.reducedMotion ? ' · Ride motion skipped' : '';
  ui.stripProfileEl.textContent = `${state.corridorScratch.tubeProfile}${platform}${skip}`;
  ui.stripAnchorEl.textContent = state.corridorScratch.anchorSummary;
  const stageLabel =
    state.corridorScratch.relayStage === 'online'
      ? 'Online'
      : state.corridorScratch.relayStage === 'salvaged'
        ? 'Salvaged'
        : 'Damaged';
  const etaText = state.hasTimetable
    ? ` · Next ${Math.ceil(state.timetableScratch.nextDepartureEtaS)}s`
    : '';
  ui.stripRelayEl.textContent = `Relay ${stageLabel} · ${state.corridorScratch.corridorSpeedFactor.toFixed(2)}×${etaText}`;
}
