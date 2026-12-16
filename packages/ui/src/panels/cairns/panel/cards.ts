// Compact corner trigger (`Place Cairn` + count badge), read-only `?cairn=` arrival strip, and
// the inspector card for the selected cairn (Track as Waypoint, Copy Permalink, Remove).
import { h, setText } from '../../../dom.ts';
import { formatLength } from '../../../format.ts';
import {
  formatPatinaPercent,
  formatPatinaState,
  type SignalCairnsActionDetail,
  type UiCairnItem,
} from '../types.ts';

export interface CairnTriggerBar {
  readonly barEl: HTMLDivElement;
  readonly openBtn: HTMLButtonElement;
  readonly badgeEl: HTMLSpanElement;
  readonly arrivalEl: HTMLDivElement;
}

/** Builds the `Place Cairn` trigger bar and the hidden shared-arrival status strip. */
export function createCairnTriggerBar(opts: {
  isDestroyed: () => boolean;
  onOpen: () => void;
}): CairnTriggerBar {
  const { isDestroyed, onOpen } = opts;
  const badgeEl = h('span', { class: 'aw-cairn-badge' }, '0');
  const openBtn = h(
    'button',
    {
      type: 'button',
      class: 'aw-cairn-open-btn',
      'aria-keyshortcuts': 'B',
    },
    'Place Cairn',
    badgeEl,
  );
  openBtn.addEventListener('click', () => {
    if (!isDestroyed()) onOpen();
  });
  const arrivalEl = h('div', { class: 'aw-cairn-arrival', hidden: true, role: 'status' });
  const barEl = h('div', { class: 'aw-cairn-bar' }, openBtn);
  return { barEl, openBtn, badgeEl, arrivalEl };
}

export interface CairnInspectorCard {
  readonly el: HTMLElement;
  isVisible: () => boolean;
  /** Shows `item` (or hides the card when `null`). */
  render: (item: UiCairnItem | null) => void;
}

/** Builds the compact inspector `<section>` for the selected cairn. */
export function createCairnInspectorCard(opts: {
  isDestroyed: () => boolean;
  getSelected: () => UiCairnItem | null;
  /** Clears the selection and re-renders the inspector. */
  onDeselect: () => void;
  dispatchAction: (detail: SignalCairnsActionDetail) => void;
  copyText: (text: string) => unknown;
  toast: (text: string) => void;
}): CairnInspectorCard {
  const { isDestroyed, getSelected, onDeselect, dispatchAction, copyText, toast } = opts;

  const kindEl = h('span', { class: 'aw-cairn-inspector-kind' });
  const closeBtn = h('button', { type: 'button', 'aria-label': 'Close cairn details' }, 'Close');
  closeBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    onDeselect();
  });
  const phraseEl = h('p', { class: 'aw-cairn-inspector-phrase' });
  const metaEl = h('p', { class: 'aw-cairn-inspector-meta' });

  const trackBtn = h('button', { type: 'button', 'data-action': 'track' }, 'Track as Waypoint');
  trackBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    const item = getSelected();
    if (!item) return;
    dispatchAction({ type: 'track', id: item.id, pos: item.pos, label: item.label });
    toast('Tracking cairn as waypoint');
  });

  const copyBtn = h('button', { type: 'button', 'data-action': 'copy' }, 'Copy Permalink');
  copyBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    const item = getSelected();
    if (!item) return;
    void Promise.resolve(copyText(item.permalink))
      .then(() => {
        toast('Cairn permalink copied');
      })
      .catch(() => {
        toast('Could not copy permalink');
      });
    dispatchAction({ type: 'copyPermalink', id: item.id, permalink: item.permalink });
  });

  const removeBtn = h('button', { type: 'button', 'data-action': 'remove' }, 'Remove');
  removeBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    const item = getSelected();
    if (!item) return;
    dispatchAction({ type: 'remove', id: item.id });
    onDeselect();
  });

  const el = h(
    'section',
    {
      class: 'aw-cairn-inspector',
      hidden: true,
      'aria-label': 'Selected signal cairn',
    },
    h('div', { class: 'aw-cairn-inspector-head' }, kindEl, closeBtn),
    phraseEl,
    metaEl,
    h('div', { class: 'aw-cairn-inspector-actions' }, trackBtn, copyBtn, removeBtn),
  );

  return {
    el,
    isVisible: () => !el.hidden,
    render(item) {
      if (!item) {
        el.hidden = true;
        return;
      }
      el.hidden = false;
      setText(kindEl, item.kind === 'beacon' ? 'Signal Beacon' : 'Trail Cairn');
      setText(phraseEl, item.label);
      const patinaPct = formatPatinaPercent(item.patina);
      const distText = Number.isFinite(item.distanceM) ? formatLength(item.distanceM) : '—';
      setText(metaEl, `${distText} · ${formatPatinaState(item.patina)} (${patinaPct}% patina)`);
    },
  };
}
