// Dormant World Lab — Geometry & Generator Switcher panel (`?flags=world-lab`, #2219).
// Starts hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `WORLD_LAB_EVENT`. Zero `style.ts` edits; zero `innerHTML`.
import type { Panel } from '../../types.ts';
import { createWorldLabControllerDom } from './panel/dom.ts';
import { hasOpenModal, isCleanView, isEditableEventTarget } from './panel/helpers.ts';
import { WORLD_LAB_CSS, WORLD_LAB_PANEL_ID, WORLD_LAB_STYLE_ID } from './panel/styles.ts';
import type { WorldLabState } from './panel/sync.ts';
import {
  normalizeWorldLabDetail,
  WORLD_LAB_DEFAULT_GENERATORS,
  WORLD_LAB_EVENT,
  WORLD_LAB_READY_EVENT,
} from './types.ts';

export { WORLD_LAB_CSS, WORLD_LAB_PANEL_ID, WORLD_LAB_STYLE_ID };

const panel: Panel = {
  id: WORLD_LAB_PANEL_ID,
  area: 'top-right',
  order: 6,
  mount({ api, el, toast }) {
    el.hidden = true;
    const doc = el.ownerDocument;
    const state: WorldLabState = {
      destroyed: false,
      active: false,
      styleAcquired: false,
      currentHref: '/r/amber-hollow',
      selection: {
        preset: 'open-ring',
        ends: 'rim',
        bands: 1,
        generator: 'ring-v1',
        livingExplore: true,
      },
      generators: WORLD_LAB_DEFAULT_GENERATORS,
      specPhysics: undefined,
      activeShowcaseCategory: 'all',
      showcaseQuery: '',
      seedRollCounter: 0,
      dialogWasOpen: false,
      returnFocusEl: null,
    };

    const shouldHandleEscape = (e: KeyboardEvent): boolean =>
      !state.destroyed &&
      Boolean(controller.getDialog()?.open) &&
      !e.defaultPrevented &&
      !e.repeat &&
      !e.isComposing &&
      e.keyCode !== 229 &&
      (e.key === 'Escape' || e.code === 'Escape') &&
      !isEditableEventTarget(e, doc);

    const controller = createWorldLabControllerDom(api, el, doc, state, toast, shouldHandleEscape);

    const onLabEvent = (ev: Event) => {
      if (state.destroyed) return;
      const detail = normalizeWorldLabDetail((ev as CustomEvent<unknown>).detail);
      state.active = detail.active;
      state.currentHref = detail.currentHref;
      state.selection = detail.selection;
      state.specPhysics = detail.specPhysics;
      if (detail.generators) state.generators = detail.generators;
      if (!state.active) {
        controller.teardownDom();
        return;
      }
      controller.setStyleActive(true);
      controller.ensureDom();
      el.hidden = false;
      controller.syncAndPopulate();
      if (detail.open === true) controller.openDialog();
      else if (detail.open === false) controller.closeDialog();
    };

    const onDocKeyDown = (e: KeyboardEvent) => {
      if (
        state.destroyed ||
        !state.active ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.ctrlKey ||
        e.metaKey ||
        !e.altKey ||
        !e.shiftKey
      ) {
        return;
      }
      if (e.code !== 'Digit0' && e.key !== '0' && e.key !== ')') return;
      if (isEditableEventTarget(e, doc)) return;
      if (isCleanView(el, doc)) return;
      if (controller.getDialog()?.open) {
        e.preventDefault();
        controller.closeDialog();
        return;
      }
      if (hasOpenModal(doc)) return;
      e.preventDefault();
      controller.openDialog();
    };

    const onCaptureEscape = (e: KeyboardEvent) => {
      if (!shouldHandleEscape(e)) return;
      e.preventDefault();
      e.stopPropagation();
      controller.closeDialog();
    };

    try {
      doc.addEventListener(WORLD_LAB_EVENT, onLabEvent);
      doc.addEventListener('keydown', onCaptureEscape, true);
      doc.addEventListener('keydown', onDocKeyDown);
    } catch {
      // Ignore host document listener attachment failures.
    }
    try {
      doc.dispatchEvent(new CustomEvent(WORLD_LAB_READY_EVENT));
    } catch {
      // Isolate ready handshake listener failures.
    }

    return {
      destroy() {
        if (state.destroyed) return;
        state.destroyed = true;
        try {
          doc.removeEventListener(WORLD_LAB_EVENT, onLabEvent);
          doc.removeEventListener('keydown', onCaptureEscape, true);
          doc.removeEventListener('keydown', onDocKeyDown);
        } catch {
          // Ignore host document listener removal failures.
        }
        controller.teardownDom();
      },
    };
  },
};

export default panel;
