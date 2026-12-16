import {
  PHOTO_STUDIO_ASPECTS,
  PHOTO_STUDIO_GUIDES,
  PHOTO_STUDIO_HOTKEY,
  PHOTO_STUDIO_LIGHTING_PRESETS,
  type PhotoStudioAspect,
  type PhotoStudioGuide,
  type PhotoStudioLightingId,
} from '../model.ts';
import { PHOTO_STUDIO_MEDIA_CSS, PHOTO_STUDIO_PANEL_CSS } from './css.ts';
import { buildGoldenSpiralSvg, buildHorizonCrosshairSvg, buildRuleOfThirdsSvg } from './guides.ts';
import { PANEL_ID, STYLE_ID, type StudioDom, type StudioMountHandlers, safeCall } from './types.ts';

const styleRefCounts = new WeakMap<Document, number>();

export const PHOTO_STUDIO_CSS = `
.aw-ps-stage {
  position: fixed;
  inset: 0;
  z-index: var(--aw-z-hud-world, 9);
  pointer-events: none;
  overflow: hidden;
}
.aw-ps-stage[hidden] {
  display: none;
}
.aw-ps-bar {
  position: absolute;
  background: rgba(6, 10, 16, 0.78);
  pointer-events: none;
}
.aw-ps-bar--top {
  top: 0;
  left: 0;
  right: 0;
  height: 0;
}
.aw-ps-bar--bottom {
  bottom: 0;
  left: 0;
  right: 0;
  height: 0;
}
.aw-ps-bar--left {
  top: 0;
  bottom: 0;
  left: 0;
  width: 0;
}
.aw-ps-bar--right {
  top: 0;
  bottom: 0;
  right: 0;
  width: 0;
}
.aw-ps-guide-frame {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.aw-ps-guide-svg {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.aw-ps-guide-svg[hidden] {
  display: none;
}
.aw-ps-dock {
  box-sizing: border-box;
  position: fixed;
  bottom: 14px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  color: #edf6ff;
  pointer-events: auto;
}
${PHOTO_STUDIO_PANEL_CSS}
html.aw-clean .aw-ps-dock,
body.aw-clean .aw-ps-dock,
body:has(.aw-ui.aw-clean) .aw-ps-dock,
.aw-clean .aw-ps-dock,
html.aw-clean .aw-ps-stage,
body.aw-clean .aw-ps-stage,
body:has(.aw-ui.aw-clean) .aw-ps-stage,
.aw-clean .aw-ps-stage {
  display: none;
}
${PHOTO_STUDIO_MEDIA_CSS}
`;

function acquireStyle(doc: Document): () => void {
  if (!doc?.head || typeof doc.createElement !== 'function') return () => {};
  let owned = false;
  try {
    const prev = styleRefCounts.get(doc) ?? 0;
    styleRefCounts.set(doc, prev + 1);
    owned = true;
    const existing = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
    if (!existing) {
      const style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = PHOTO_STUDIO_CSS;
      doc.head.appendChild(style);
    }
  } catch {
    // Ignore style failures on minimal stubs.
  }
  return () => {
    if (!owned) return;
    owned = false;
    try {
      const next = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
      if (next === 0) {
        styleRefCounts.delete(doc);
        const el = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
        el?.remove?.();
      } else {
        styleRefCounts.set(doc, next);
      }
    } catch {
      // Ignore cleanup failures.
    }
  };
}

export function mountStudioDom(
  doc: Document,
  sharedWorld: boolean,
  initialStampPreview: string,
  handlers: StudioMountHandlers,
): StudioDom | null {
  if (!doc?.body || typeof doc.createElement !== 'function') return null;
  try {
    const releaseStyle = acquireStyle(doc);
    const removers: Array<() => void> = [];

    // 1. Overlay stage (guides + letterbox bars; strictly pointer-events: none, excluded from PNGs)
    const stage = doc.createElement('div');
    stage.className = 'aw-ps-stage';
    stage.dataset.overlay = 'photo-studio';
    stage.hidden = true;

    const barTop = doc.createElement('div');
    barTop.className = 'aw-ps-bar aw-ps-bar--top';
    const barBottom = doc.createElement('div');
    barBottom.className = 'aw-ps-bar aw-ps-bar--bottom';
    const barLeft = doc.createElement('div');
    barLeft.className = 'aw-ps-bar aw-ps-bar--left';
    const barRight = doc.createElement('div');
    barRight.className = 'aw-ps-bar aw-ps-bar--right';

    const guideFrame = doc.createElement('div');
    guideFrame.className = 'aw-ps-guide-frame';
    const thirdsSvg = buildRuleOfThirdsSvg(doc);
    const spiralSvg = buildGoldenSpiralSvg(doc);
    const crosshairSvg = buildHorizonCrosshairSvg(doc);
    guideFrame.appendChild(thirdsSvg);
    guideFrame.appendChild(spiralSvg);
    guideFrame.appendChild(crosshairSvg);

    stage.appendChild(barTop);
    stage.appendChild(barBottom);
    stage.appendChild(barLeft);
    stage.appendChild(barRight);
    stage.appendChild(guideFrame);

    // 2. Bottom-center accessible dock
    const dock = doc.createElement('div');
    dock.className = 'aw-ps-dock';
    dock.dataset.panel = 'photo-studio';

    const panel = doc.createElement('div');
    panel.id = PANEL_ID;
    panel.className = 'aw-ps-panel';
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', 'Photo Studio');
    panel.hidden = true;

    const head = doc.createElement('div');
    head.className = 'aw-ps-head';
    const title = doc.createElement('h3');
    title.className = 'aw-ps-title';
    title.textContent = 'Photo Studio & Postcard Capture';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-ps-close';
    closeBtn.setAttribute('aria-label', 'Close Photo Studio');
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', handlers.onClose);
    removers.push(() => closeBtn.removeEventListener('click', handlers.onClose));
    head.appendChild(title);
    head.appendChild(closeBtn);
    panel.appendChild(head);

    const stampPreviewEl = doc.createElement('div');
    stampPreviewEl.className = 'aw-ps-stamp-preview';
    stampPreviewEl.dataset.psStampPreview = 'true';
    stampPreviewEl.textContent = initialStampPreview;
    panel.appendChild(stampPreviewEl);

    const contextBarEl = doc.createElement('div');
    contextBarEl.className = 'aw-ps-context-bar';
    contextBarEl.dataset.psContextBar = 'true';
    contextBarEl.hidden = true;

    const stripBadgeEl = doc.createElement('span');
    stripBadgeEl.className = 'aw-ps-context-tag';
    stripBadgeEl.hidden = true;

    const shelterChipEl = doc.createElement('span');
    shelterChipEl.className = 'aw-ps-context-tag';
    shelterChipEl.dataset.psContextChip = 'shelter';
    shelterChipEl.hidden = true;

    const faunaChipEl = doc.createElement('span');
    faunaChipEl.className = 'aw-ps-context-tag';
    faunaChipEl.dataset.psContextChip = 'fauna';
    faunaChipEl.hidden = true;

    const flightChipEl = doc.createElement('span');
    flightChipEl.className = 'aw-ps-context-tag';
    flightChipEl.dataset.psContextChip = 'flight';
    flightChipEl.hidden = true;

    contextBarEl.appendChild(stripBadgeEl);
    contextBarEl.appendChild(shelterChipEl);
    contextBarEl.appendChild(faunaChipEl);
    contextBarEl.appendChild(flightChipEl);
    panel.appendChild(contextBarEl);

    // Guide controls
    const guideGroup = doc.createElement('div');
    guideGroup.className = 'aw-ps-group';
    const guideLabel = doc.createElement('span');
    guideLabel.className = 'aw-ps-label';
    guideLabel.textContent = 'Composition Guide (excluded from PNG)';
    const guideRow = doc.createElement('div');
    guideRow.className = 'aw-ps-row';
    guideRow.setAttribute('role', 'group');
    guideRow.setAttribute('aria-label', 'Composition guide');
    const guideBtns = new Map<PhotoStudioGuide, HTMLButtonElement>();
    for (const g of PHOTO_STUDIO_GUIDES) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-ps-btn';
      btn.dataset.guide = g.id;
      btn.setAttribute('aria-pressed', g.id === 'off' ? 'true' : 'false');
      btn.textContent = g.label;
      const fn = () => handlers.onGuide(g.id);
      btn.addEventListener('click', fn);
      removers.push(() => btn.removeEventListener('click', fn));
      guideBtns.set(g.id, btn);
      guideRow.appendChild(btn);
    }
    guideGroup.appendChild(guideLabel);
    guideGroup.appendChild(guideRow);
    panel.appendChild(guideGroup);

    // Aspect controls
    const aspectGroup = doc.createElement('div');
    aspectGroup.className = 'aw-ps-group';
    const aspectLabel = doc.createElement('span');
    aspectLabel.className = 'aw-ps-label';
    aspectLabel.textContent = 'Aspect & Letterbox Frame';
    const aspectRow = doc.createElement('div');
    aspectRow.className = 'aw-ps-row';
    aspectRow.setAttribute('role', 'group');
    aspectRow.setAttribute('aria-label', 'Aspect and letterbox frame');
    const aspectBtns = new Map<PhotoStudioAspect, HTMLButtonElement>();
    for (const a of PHOTO_STUDIO_ASPECTS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-ps-btn';
      btn.dataset.aspect = a.id;
      btn.setAttribute('aria-pressed', a.id === 'full' ? 'true' : 'false');
      btn.textContent = a.label;
      const fn = () => handlers.onAspect(a.id);
      btn.addEventListener('click', fn);
      removers.push(() => btn.removeEventListener('click', fn));
      aspectBtns.set(a.id, btn);
      aspectRow.appendChild(btn);
    }
    aspectGroup.appendChild(aspectLabel);
    aspectGroup.appendChild(aspectRow);
    panel.appendChild(aspectGroup);

    // Lighting presets (solo /r/ only)
    const lightGroup = doc.createElement('div');
    lightGroup.className = 'aw-ps-group';
    const lightLabel = doc.createElement('span');
    lightLabel.className = 'aw-ps-label';
    lightLabel.textContent = 'Quick Lighting (Solo /r/ Only)';
    const lightRow = doc.createElement('div');
    lightRow.className = 'aw-ps-row';
    lightRow.setAttribute('role', 'group');
    lightRow.setAttribute('aria-label', 'Quick lighting presets');
    const lightingBtns = new Map<PhotoStudioLightingId, HTMLButtonElement>();
    for (const l of PHOTO_STUDIO_LIGHTING_PRESETS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-ps-btn';
      btn.dataset.lighting = l.id;
      btn.setAttribute('aria-pressed', 'false');
      btn.title = l.summary;
      btn.disabled = sharedWorld;
      btn.textContent = l.label;
      const fn = () => handlers.onLighting(l.id);
      btn.addEventListener('click', fn);
      removers.push(() => btn.removeEventListener('click', fn));
      lightingBtns.set(l.id, btn);
      lightRow.appendChild(btn);
    }
    lightGroup.appendChild(lightLabel);
    lightGroup.appendChild(lightRow);
    if (sharedWorld) {
      const note = doc.createElement('div');
      note.className = 'aw-ps-note';
      note.dataset.note = 'shared-lighting-locked';
      note.textContent = 'Shared /w/ world — solo lighting presets locked.';
      lightGroup.appendChild(note);
    }
    panel.appendChild(lightGroup);

    // Stamp toggle + Export button
    const actions = doc.createElement('div');
    actions.className = 'aw-ps-actions';

    const stampBtn = doc.createElement('button');
    stampBtn.type = 'button';
    stampBtn.className = 'aw-ps-switch';
    stampBtn.dataset.action = 'toggle-stamp';
    stampBtn.setAttribute('role', 'switch');
    stampBtn.setAttribute('aria-checked', 'false');
    const stampText = doc.createElement('span');
    stampText.textContent = 'Stamp world info on PNG';
    const stampBadge = doc.createElement('span');
    stampBadge.className = 'aw-ps-badge';
    stampBadge.textContent = 'OFF';
    stampBtn.appendChild(stampText);
    stampBtn.appendChild(stampBadge);
    stampBtn.addEventListener('click', handlers.onToggleStamp);
    removers.push(() => stampBtn.removeEventListener('click', handlers.onToggleStamp));

    const copyShotBtn = doc.createElement('button');
    copyShotBtn.type = 'button';
    copyShotBtn.className = 'aw-ps-secondary';
    copyShotBtn.dataset.action = 'copy-shot-card';
    copyShotBtn.textContent = 'Copy Shot Metadata & Link';
    copyShotBtn.addEventListener('click', handlers.onCopyShotCard);
    removers.push(() => copyShotBtn.removeEventListener('click', handlers.onCopyShotCard));

    const captureBtn = doc.createElement('button');
    captureBtn.type = 'button';
    captureBtn.className = 'aw-ps-primary';
    captureBtn.dataset.action = 'capture-png';
    captureBtn.textContent = 'Save Postcard PNG';
    captureBtn.addEventListener('click', handlers.onCapture);
    removers.push(() => captureBtn.removeEventListener('click', handlers.onCapture));

    actions.appendChild(stampBtn);
    actions.appendChild(copyShotBtn);
    actions.appendChild(captureBtn);
    panel.appendChild(actions);

    const statusEl = doc.createElement('div');
    statusEl.className = 'aw-ps-status';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.textContent = `Ready · Press ${PHOTO_STUDIO_HOTKEY} to toggle studio.`;
    panel.appendChild(statusEl);

    // Trigger pill
    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'aw-ps-trigger';
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', PANEL_ID);
    trigger.setAttribute('aria-keyshortcuts', PHOTO_STUDIO_HOTKEY);
    trigger.textContent = `Photo Studio · ${PHOTO_STUDIO_HOTKEY}`;
    trigger.addEventListener('click', handlers.onToggleOpen);
    removers.push(() => trigger.removeEventListener('click', handlers.onToggleOpen));

    const onKeyStop = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      const isPlainKeyH =
        ke.code === 'KeyH' && !ke.altKey && !ke.shiftKey && !ke.ctrlKey && !ke.metaKey;
      if (
        ke.code === 'Escape' ||
        isPlainKeyH ||
        (ke.altKey && ke.shiftKey && !ke.ctrlKey && !ke.metaKey && ke.code === 'Digit9')
      ) {
        return;
      }
      ev.stopPropagation();
    };
    dock.addEventListener('keydown', onKeyStop);
    removers.push(() => dock.removeEventListener('keydown', onKeyStop));

    dock.appendChild(panel);
    dock.appendChild(trigger);
    doc.body.appendChild(stage);
    doc.body.appendChild(dock);

    return {
      stage,
      barTop,
      barBottom,
      barLeft,
      barRight,
      guideFrame,
      thirdsSvg,
      spiralSvg,
      crosshairSvg,
      dock,
      trigger,
      panel,
      stampPreviewEl,
      contextBarEl,
      stripBadgeEl,
      shelterChipEl,
      faunaChipEl,
      flightChipEl,
      copyShotBtn,
      actionsEl: actions,
      statusEl,
      stampBtn,
      stampBadge,
      guideBtns,
      aspectBtns,
      lightingBtns,
      remove() {
        for (const fn of removers) safeCall(fn);
        safeCall(() => stage.remove());
        safeCall(() => dock.remove());
        safeCall(releaseStyle);
      },
    };
  } catch {
    return null;
  }
}

export function copyViaHiddenTextarea(doc: Document, text: string): void {
  const ta = doc.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  doc.body.appendChild(ta);
  try {
    ta.select();
    if (!doc.execCommand('copy')) throw new Error('execCommand copy failed');
  } finally {
    ta.remove();
  }
}
