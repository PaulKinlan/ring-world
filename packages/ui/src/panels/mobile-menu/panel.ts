// The phone layout's Menu button and sheet (task ui-mobile-layout, #382). When the page
// allows it (`UiApi.mobileLayout`) and the layout applies (coarse pointer, short side under
// 500 CSS px; see mobile-layout.ts), this panel moves the laptop panels into a modal sheet
// behind one Menu button at the top right, puts the survey readout and hints at the top
// centre, and leaves the bottom corners to the touch controls. It moves the panels' own
// elements, so they keep working unchanged, and puts them back when the layout stops
// applying (a rotation or a resize to tablet size).
import {
  isQualityPreset,
  QUALITY_PRESETS,
  type QualityPreset,
  resolveQualityPreset,
} from '@arcward/core';
import { handleDialogTabTrap } from '../../dialog-motion.ts';
import { h, setAttr, uid } from '../../dom.ts';
import {
  BOTTOM_CENTRE_PANEL_IDS,
  classifyPhonePanel,
  isPortrait,
  MENU_PANEL_IDS,
  PHONE_CSS,
  phoneLayoutApplies,
  TOP_CENTRE_PANEL_IDS,
} from '../../mobile-layout.ts';
import type { Panel, UiApi } from '../../types.ts';

export const MOBILE_MENU_PANEL_ID = 'mobile-menu';
export const MOBILE_MENU_STYLE_ID = 'aw-mobile-menu-style';

export const MOBILE_MENU_CSS = `${PHONE_CSS}
.aw-panel.aw-p-mobile-menu[hidden],
html.aw-clean .aw-panel.aw-p-mobile-menu,
body.aw-clean .aw-panel.aw-p-mobile-menu,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-mobile-menu,
.aw-ui.aw-clean .aw-panel.aw-p-mobile-menu,
.aw-clean .aw-panel.aw-p-mobile-menu,
html.aw-clean .aw-ui.aw-phone dialog.aw-sheet,
body.aw-clean .aw-ui.aw-phone dialog.aw-sheet,
body:has(.aw-ui.aw-clean) .aw-ui.aw-phone dialog.aw-sheet,
.aw-ui.aw-clean.aw-phone dialog.aw-sheet,
.aw-clean .aw-ui.aw-phone dialog.aw-sheet {
  display: none;
}
/* dialog.aw-sheet opens via showModal() in the top layer covering the full viewport
   (height: 100dvh; max-height: 100dvh; from PHONE_CSS), so it must not shrink for
   underlying canvas-layer toasts, audio-caption pills, or banner pills — doing so slices
   196-328px off the bottom of the phone menu (leaving ~1px of body in 844x390 landscape). */
.aw-ui.aw-phone .aw-menu-btn:focus-visible,
.aw-ui.aw-phone .aw-sheet-close:focus-visible,
.aw-ui.aw-phone .aw-sheet button:focus-visible,
.aw-ui.aw-phone .aw-sheet select:focus-visible,
.aw-ui.aw-phone .aw-sheet input:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
.aw-ui.aw-phone .aw-p-quality .aw-quality-row {
  flex-wrap: wrap;
}
.aw-ui.aw-phone .aw-quality-hint {
  margin: 0.35em 0 0;
  font-size: 0.78em;
  line-height: 1.3;
  color: #cbd5e1;
}
@media (prefers-reduced-motion: reduce) {
  .aw-ui.aw-phone .aw-sheet,
  .aw-ui.aw-phone .aw-sheet *,
  .aw-ui.aw-phone .aw-menu-btn {
    animation: none;
    transition: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-ui.aw-phone .aw-sheet {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid CanvasText;
  }
  .aw-ui.aw-phone .aw-menu-btn,
  .aw-ui.aw-phone .aw-menu-btn:hover:not(:disabled),
  .aw-ui.aw-phone .aw-sheet-close,
  .aw-ui.aw-phone .aw-sheet-close:hover:not(:disabled),
  .aw-ui.aw-phone .aw-p-quality button,
  .aw-ui.aw-phone .aw-p-quality button:hover:not(:disabled),
  .aw-ui.aw-phone .aw-sheet button,
  .aw-ui.aw-phone .aw-sheet button:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 2px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-ui.aw-phone .aw-p-quality button[aria-pressed="true"],
  .aw-ui.aw-phone .aw-p-quality button[aria-pressed="true"]:hover:not(:disabled) {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-ui.aw-phone .aw-menu-btn:disabled,
  .aw-ui.aw-phone .aw-sheet-close:disabled,
  .aw-ui.aw-phone .aw-p-quality button:disabled,
  .aw-ui.aw-phone .aw-sheet button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui.aw-phone .aw-sheet input,
  .aw-ui.aw-phone .aw-sheet select {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-ui.aw-phone .aw-menu-btn:focus-visible,
  .aw-ui.aw-phone .aw-sheet-close:focus-visible,
  .aw-ui.aw-phone .aw-sheet button:focus-visible,
  .aw-ui.aw-phone .aw-sheet select:focus-visible,
  .aw-ui.aw-phone .aw-sheet input:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-ui.aw-phone .aw-quality-hint {
    color: CanvasText;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(MOBILE_MENU_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = MOBILE_MENU_STYLE_ID;
  style.textContent = MOBILE_MENU_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(MOBILE_MENU_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function releaseControlsForDialog(api: UiApi, doc: Document): void {
  try {
    if (api.exitPointerLock) {
      api.exitPointerLock();
    } else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
      doc.exitPointerLock();
    }
  } catch {
    // ignore pointer lock exit failures
  }
  try {
    api.releaseGameInput?.();
  } catch {
    // ignore game input release failures
  }
}

/** Moved panel elements and the placeholders that mark where they came from. */
interface Moved {
  el: HTMLElement;
  mark: Comment;
}

type Quality = 'low' | 'high';

/** The overlay's panel hotkeys (mount.ts) whose panels live in the sheet on a phone. */
const SHEET_HOTKEYS: ReadonlySet<string> = new Set(['KeyM', 'KeyR', 'KeyT', 'KeyK']);
const TYPING_ROLES: ReadonlySet<string> = new Set(['textbox', 'searchbox', 'combobox']);

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || typeof el !== 'object') return false;
  if (el.isContentEditable) return true;
  const ce = typeof el.getAttribute === 'function' ? el.getAttribute('contenteditable') : null;
  if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
  const role = typeof el.getAttribute === 'function' ? el.getAttribute('role') : null;
  if (role && TYPING_ROLES.has(role.trim().toLowerCase())) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (!tag) return false;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const type = String((el as HTMLInputElement).type ?? '').toLowerCase();
  return type !== 'range' && type !== 'button' && type !== 'checkbox' && type !== 'radio';
}

function hasOpenModal(doc: Document): boolean {
  try {
    if (typeof doc.querySelector !== 'function') return false;
    return doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') !== null;
  } catch {
    return false;
  }
}

function isCleanViewActive(doc: Document, host: HTMLElement): boolean {
  return Boolean(
    host.classList?.contains('aw-clean') ||
      doc.documentElement?.classList?.contains('aw-clean') ||
      doc.body?.classList?.contains('aw-clean'),
  );
}

export function currentQuality(search: string | null | undefined): Quality | null {
  if (typeof search !== 'string' || !search) return null;
  try {
    const q = new URLSearchParams(search).get('q')?.trim().toLowerCase();
    return q === 'low' || q === 'high' ? q : null;
  } catch {
    return null;
  }
}

/** Parses an explicit `?q=low|medium|high|ultra` preset query parameter cleanly (#4603). */
export function currentQualityPreset(search: string | null | undefined): QualityPreset | null {
  if (typeof search !== 'string' || !search) return null;
  try {
    const q = new URLSearchParams(search).get('q')?.trim().toLowerCase();
    return isQualityPreset(q) ? q : null;
  } catch {
    return null;
  }
}

function buildQualityQueryPath(href: string | null | undefined, value: string): string | null {
  if (typeof href !== 'string' || !href) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  url.searchParams.set('q', value);
  const rawPath = url.pathname.replace(/^\/{2,}/, '/');
  const pathname = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  return `${pathname}${url.search}${url.hash}`;
}

/**
 * Builds a safe same-origin relative navigation path with `?q=low|high` set.
 * Rejects non-http(s) URLs and normalizes protocol-relative `//` pathnames to `/`.
 */
export function buildQualityNavigationPath(
  href: string | null | undefined,
  quality: Quality,
): string | null {
  if (quality !== 'low' && quality !== 'high') return null;
  return buildQualityQueryPath(href, quality);
}

/** Builds a safe same-origin relative navigation path with `?q=low|medium|high|ultra` set (#4603). */
export function buildQualityPresetNavigationPath(
  href: string | null | undefined,
  preset: QualityPreset,
): string | null {
  if (!isQualityPreset(preset)) return null;
  return buildQualityQueryPath(href, preset);
}

const panel: Panel = {
  id: MOBILE_MENU_PANEL_ID,
  area: 'top-right',
  // First in its corner, so the button sits in the corner itself.
  order: -100,
  mount({ api, state, el }) {
    // Off unless the page asks for it: the element stays empty and `:empty` hides it, so
    // the laptop layout is exactly the M1 one.
    if (!api.mobileLayout) return {};
    const doc = el.ownerDocument;
    const win = doc.defaultView ?? window;
    const host = el.closest<HTMLElement>('.aw-ui');
    if (!host) return {};

    let destroyed = false;
    let styleAcquired = true;
    acquireStyle(doc);

    // The Menu button.
    const sheetId = uid('menu');
    const dot = h('span', { class: 'aw-menu-dot', 'aria-hidden': 'true' });
    dot.hidden = true;
    const button = h(
      'button',
      {
        type: 'button',
        class: 'aw-menu-btn',
        'aria-haspopup': 'dialog',
        'aria-controls': sheetId,
        'aria-expanded': 'false',
        'data-action': 'menu',
      },
      h('span', { class: 'aw-menu-icon', 'aria-hidden': 'true' }),
      h('span', {}, 'Menu'),
      dot,
    ) as HTMLButtonElement;

    // The sheet: a modal dialog, so focus stays in it, the rest of the page is inert while
    // it is open, and Escape or the Android back gesture closes it.
    const titleId = uid('menu-title');
    const close = h(
      'button',
      {
        type: 'button',
        class: 'aw-sheet-close',
        'aria-label': 'Close menu',
        'data-action': 'close',
      },
      'Close',
    ) as HTMLButtonElement;
    const body = h('div', { class: 'aw-sheet-body' });
    const sheet = h(
      'dialog',
      {
        id: sheetId,
        class: 'aw-sheet',
        closedby: 'any',
        'aria-labelledby': titleId,
        tabindex: '-1',
      },
      h('div', { class: 'aw-sheet-head' }, h('h2', { id: titleId }, 'Menu'), close),
      body,
    ) as HTMLDialogElement;

    // Quality: 4-tier live presets when `setQualityPreset` is wired (#4603), otherwise legacy `?q=low|high`.
    const fourTierEnabled = typeof api.setQualityPreset === 'function';
    let selectedPreset: QualityPreset | undefined = isQualityPreset(state.qualityPreset)
      ? state.qualityPreset
      : undefined;
    const presetLabels: Readonly<Record<QualityPreset, string>> = {
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      ultra: 'Ultra',
    };
    const qualityLabelId = uid('quality');
    const qualityButtons = fourTierEnabled
      ? QUALITY_PRESETS.map((preset) => {
          const b = h(
            'button',
            {
              type: 'button',
              'aria-pressed': 'false',
              'data-quality-preset': preset,
              'aria-label': `${presetLabels[preset]} quality preset`,
            },
            presetLabels[preset],
          ) as HTMLButtonElement;
          b.addEventListener('click', () => {
            if (destroyed) return;
            selectedPreset = preset;
            api.setQualityPreset?.(preset);
            syncQuality();
          });
          return b;
        })
      : (['low', 'high'] as const).map((q) => {
          const b = h(
            'button',
            { type: 'button', 'aria-pressed': 'false', 'data-quality': q },
            q === 'low' ? 'Low' : 'High',
          ) as HTMLButtonElement;
          b.addEventListener('click', () => {
            if (destroyed) return;
            const path = buildQualityNavigationPath(win.location?.href, q);
            if (!path) return;
            if (api.navigate) api.navigate(path);
            else win.location?.assign?.(path);
          });
          return b;
        });
    const qualityPanel = h(
      'section',
      {
        class: 'aw-panel aw-p-quality',
        'data-panel': 'quality',
        'aria-labelledby': qualityLabelId,
      },
      h('h2', { id: qualityLabelId }, 'Quality'),
      h(
        'div',
        { class: 'aw-row aw-quality-row', role: 'group', 'aria-labelledby': qualityLabelId },
        ...qualityButtons,
      ),
      ...(fourTierEnabled
        ? [h('p', { class: 'aw-quality-hint' }, 'Medium = balanced 60 fps · Ultra = showcase max')]
        : []),
    );
    const syncQuality = () => {
      if (fourTierEnabled) {
        const activePreset =
          selectedPreset ??
          currentQualityPreset(win.location?.search) ??
          resolveQualityPreset(
            api.getQualityInfo?.().quality ?? 'high',
            api.getQualityInfo?.().preset,
          );
        for (const b of qualityButtons) {
          setAttr(
            b,
            'aria-pressed',
            String(b.getAttribute('data-quality-preset') === activePreset),
          );
        }
        return;
      }
      const q = currentQuality(win.location?.search);
      for (const b of qualityButtons) setAttr(b, 'aria-pressed', String(b.dataset.quality === q));
    };

    const top = h('div', { class: 'aw-phone-top' });
    const bottom = h('div', { class: 'aw-phone-bottom' });

    let active = false;
    const moved: Moved[] = [];
    const panelEl = (id: string) =>
      host.querySelector<HTMLElement>(`.aw-area > [data-panel="${id}"]`);
    const moveEl = (p: HTMLElement | null, id: string, into: HTMLElement) => {
      if (!p || p.parentElement === into) return;
      const mark = doc.createComment(`aw-phone:${id}`);
      p.replaceWith(mark);
      into.append(p);
      moved.push({ el: p, mark });
    };
    const move = (id: string, into: HTMLElement) => {
      moveEl(panelEl(id), id, into);
    };

    /** A first-run notice (the privacy card) is waiting inside the closed sheet. */
    const syncDot = () => {
      const waiting = body.querySelector('.aw-privacy-card:not([hidden])') !== null;
      dot.hidden = !waiting || sheet.open;
      button.setAttribute('aria-label', waiting ? 'Menu, a notice is waiting' : 'Menu');
    };

    let isOpen = false;
    let deactivating = false;
    let returnFocusEl: HTMLElement | null = null;
    const canFocus = (node: HTMLElement | null): node is HTMLElement =>
      Boolean(node?.isConnected && typeof node.focus === 'function' && !host.hidden);

    const openSheet = () => {
      if (destroyed || !sheet.isConnected || sheet.open) return;
      const activeEl = doc.activeElement as HTMLElement | null;
      returnFocusEl =
        activeEl && typeof activeEl.focus === 'function' && activeEl !== doc.body
          ? activeEl
          : button;
      // Hand input to the sheet: exit pointer lock and release held keys, stick, look finger
      // and virtual buttons before the modal dialog covers the canvas.
      releaseControlsForDialog(api, doc);
      syncQuality();
      if (typeof sheet.showModal === 'function') {
        sheet.showModal();
      } else {
        setAttr(sheet, 'open', '');
      }
      isOpen = true;
      setAttr(button, 'aria-expanded', 'true');
      dot.hidden = true;
      close.focus();
    };
    const onClosed = () => {
      if (!isOpen) return;
      isOpen = false;
      setAttr(button, 'aria-expanded', 'false');
      syncDot();
      const target = canFocus(returnFocusEl) ? returnFocusEl : button;
      returnFocusEl = null;
      if (!destroyed && !deactivating && active && canFocus(target)) {
        target.focus();
      }
    };
    const closeSheet = () => {
      if (sheet.open) {
        if (typeof sheet.close === 'function') sheet.close();
        else sheet.removeAttribute('open');
      }
      onClosed();
    };
    button.addEventListener('click', openSheet);
    close.addEventListener('click', closeSheet);
    sheet.addEventListener('close', onClosed);
    // Escape (unless a panel inside used it first, as the privacy card does) and the back
    // gesture close the sheet. Keys stop here, so the game never sees them.
    sheet.addEventListener('keydown', (e) => {
      if (destroyed || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        closeSheet();
        return;
      }
      handleDialogTabTrap(e, sheet);
    });
    // Some panels blur their button after a press (Mode, fly speed, hops). Keep focus in the
    // open sheet, so keys still stop at the overlay instead of reaching the game.
    sheet.addEventListener('focusout', () => {
      queueMicrotask(() => {
        if (destroyed || !sheet.open || !sheet.isConnected) return;
        const a = doc.activeElement;
        if (a === null || a === doc.body || !sheet.contains(a)) sheet.focus();
      });
    });
    // The panel hotkeys (M, R, T, K) focus panels that now live in the sheet: open it
    // first (capture phase, before the overlay's own handler focuses the panel).
    const onHotkey = (e: KeyboardEvent) => {
      if (destroyed || !active || sheet.open || !SHEET_HOTKEYS.has(e.code)) return;
      if (
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey
      ) {
        return;
      }
      if (isTypingTarget(e.target)) return;
      if (hasOpenModal(doc) || isCleanViewActive(doc, host)) return;
      openSheet();
    };
    doc.addEventListener('keydown', onHotkey, { capture: true });
    sheet.addEventListener('cancel', (e) => {
      if (destroyed) return;
      e.preventDefault();
      closeSheet();
    });
    // A tap on the dimmed backdrop (outside the sheet's box) closes it too.
    sheet.addEventListener('click', (e) => {
      if (destroyed || e.target !== sheet || typeof sheet.getBoundingClientRect !== 'function') {
        return;
      }
      const r = sheet.getBoundingClientRect();
      if (
        !Number.isFinite(r.left) ||
        !Number.isFinite(r.right) ||
        !Number.isFinite(r.top) ||
        !Number.isFinite(r.bottom)
      ) {
        return;
      }
      const inside =
        e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) closeSheet();
    });

    const activate = () => {
      active = true;
      host.classList.add('aw-phone');
      el.replaceChildren(button);
      host.append(top, bottom, sheet);
      for (const id of TOP_CENTRE_PANEL_IDS) move(id, top);
      for (const id of BOTTOM_CENTRE_PANEL_IDS) move(id, isPortrait(win) ? top : bottom);
      for (const id of MENU_PANEL_IDS) {
        if (id === 'telemetry-notice') body.append(qualityPanel);
        move(id, body);
      }
      // Dynamically fold any remaining M2–M6 or opt-in panels into the sheet so none
      // can intrude into the landscape/portrait thumb zones.
      if (typeof host.querySelectorAll === 'function') {
        for (const extra of host.querySelectorAll<HTMLElement>('.aw-area > [data-panel]')) {
          const id = extra.dataset?.panel ?? extra.getAttribute?.('data-panel') ?? '';
          if (classifyPhonePanel(id) === 'sheet') {
            moveEl(extra, id, body);
          }
        }
      }
      if (!qualityPanel.isConnected) body.append(qualityPanel);
      syncQuality();
      syncDot();
    };
    const deactivate = () => {
      deactivating = true;
      active = false;
      closeSheet();
      for (const { el: p, mark } of moved.splice(0).reverse()) mark.replaceWith(p);
      qualityPanel.remove();
      top.remove();
      bottom.remove();
      sheet.remove();
      el.replaceChildren();
      host.classList.remove('aw-phone');
      deactivating = false;
    };
    /** Hints sit between the thumbs in landscape and under the survey in portrait. */
    const placeHints = () => {
      const into = isPortrait(win) ? top : bottom;
      for (const id of BOTTOM_CENTRE_PANEL_IDS) {
        const p = moved.find((m) => m.el.dataset.panel === id)?.el;
        if (p && p.parentElement !== into) into.append(p);
      }
    };
    const sync = () => {
      const want = phoneLayoutApplies(win);
      if (want && !active) activate();
      else if (!want && active) deactivate();
      else if (active) placeHints();
    };

    const coarse = win.matchMedia?.('(pointer: coarse)');
    win.addEventListener('resize', sync);
    coarse?.addEventListener?.('change', sync);
    // Every other panel has mounted by the overlay's first update; move them then.
    let started = false;

    return {
      render(changed) {
        if (started) {
          if (fourTierEnabled && changed.has('qualityPreset')) {
            selectedPreset = isQualityPreset(state.qualityPreset) ? state.qualityPreset : undefined;
            if (active) syncQuality();
          }
          return;
        }
        started = true;
        if (fourTierEnabled && isQualityPreset(state.qualityPreset)) {
          selectedPreset = state.qualityPreset;
        }
        sync();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        returnFocusEl = null;
        win.removeEventListener('resize', sync);
        coarse?.removeEventListener?.('change', sync);
        doc.removeEventListener('keydown', onHotkey, { capture: true });
        if (active) deactivate();
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;
