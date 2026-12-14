// Quiet Check-yourself & Camp UI for `?flags=survival` (#5967, Design 75 §3–8).
// Uses native `<dialog>`, yields to existing top-left pills, cleans up completely on `stop()`,
// and builds zero nodes via `innerHTML` with full forced-colors & reduced-motion support.
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { CHECK_CSS, CHECK_STYLE_ID } from './check-css.ts';
import { DROPPED_PACK_PICKUP_RANGE_M } from './helpers.ts';
import type { SurvivalBridgeSnapshot } from './types.ts';

export type CheckPanelActionKind =
  | 'forage'
  | 'eat'
  | 'drink'
  | 'gather'
  | 'salvage'
  | 'make-camp'
  | 'repair-station'
  | 'fetch-pack'
  | 'wake';

interface CheckPanelCallbacks {
  readonly onAction: (kind: CheckPanelActionKind) => void;
  readonly onCraft: (recipeId: string) => void;
  readonly onConsumeSlot: (slotIndex: number) => void;
  readonly onStoreSlot: (slotIndex: number) => void;
  readonly onTakeCampItem: (itemId: string) => void;
  readonly onToggleOpen: (open: boolean) => void;
  readonly releasePointerLock: () => void;
}

interface CheckPanelHandle {
  isOpen(): boolean;
  setOpen(open: boolean): void;
  update(snapshot: SurvivalBridgeSnapshot): void;
  stop(): void;
}

function el(
  doc: Document,
  tag: string,
  attrs: Record<string, string>,
  ...children: (Node | string)[]
): HTMLElement {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of children) {
    node.append(typeof c === 'string' ? doc.createTextNode(c) : c);
  }
  return node;
}

export function shouldIgnoreCheckShortcut(e: KeyboardEvent, doc: Document): boolean {
  if (!e || typeof e !== 'object') return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
  if (doc.body?.classList?.contains?.('aw-clean')) return true;
  if (doc.querySelector?.('.aw-ui.aw-clean') != null) return true;
  return hasOpenModalDialog(doc);
}

export function mountCheckPanel(
  rawDoc: Document | null | undefined,
  callbacks: CheckPanelCallbacks,
): CheckPanelHandle {
  if (!rawDoc || typeof rawDoc.createElement !== 'function') {
    return {
      isOpen: () => false,
      setOpen() {},
      update() {},
      stop() {},
    };
  }
  const doc: Document = rawDoc;

  let stopped = false;
  let open = false;
  let latestSnap: SurvivalBridgeSnapshot | null = null;

  const head = doc.head ?? doc.documentElement;
  let styleEl: HTMLStyleElement | null = null;
  if (head && !doc.getElementById(CHECK_STYLE_ID)) {
    styleEl = doc.createElement('style');
    styleEl.id = CHECK_STYLE_ID;
    styleEl.textContent = CHECK_CSS;
    head.append(styleEl);
  }

  const pill = el(
    doc,
    'button',
    { type: 'button', class: 'aw-surv-pill', 'data-survival-pill': 'true' },
    'Check yourself',
  ) as HTMLButtonElement;

  const titleEl = el(doc, 'h2', { class: 'aw-surv-title' }, 'Check yourself & Camp');
  const closeBtn = el(
    doc,
    'button',
    { type: 'button', class: 'aw-surv-act-btn', 'data-survival-close': 'true' },
    'Close',
  ) as HTMLButtonElement;
  const statsGrid = el(doc, 'div', { class: 'aw-surv-grid', 'data-survival-vitals-grid': 'true' });
  const stopBox = el(doc, 'div', {
    class: 'aw-surv-stop',
    'data-survival-stop-suggestion': 'true',
  });
  const actionsRow = el(doc, 'div', { class: 'aw-surv-actions' });
  const packList = el(doc, 'div', { class: 'aw-surv-list', 'data-survival-pack-list': 'true' });
  const craftList = el(doc, 'div', { class: 'aw-surv-list', 'data-survival-craft-list': 'true' });
  const campList = el(doc, 'div', { class: 'aw-surv-list', 'data-survival-camp-list': 'true' });
  const ladderList = el(doc, 'div', { class: 'aw-surv-list', 'data-survival-ladder-list': 'true' });
  const noticeEl = el(
    doc,
    'div',
    {
      class: 'aw-surv-notice',
      role: 'status',
      'aria-live': 'polite',
      'data-survival-notice': 'true',
    },
    '',
  );

  const dialog = doc.createElement('dialog') as HTMLDialogElement;
  dialog.className = 'aw-surv-dialog';
  dialog.setAttribute('data-survival-check-dialog', 'true');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', 'Check yourself and camp');
  dialog.hidden = true;
  dialog.append(
    el(doc, 'div', { class: 'aw-surv-head' }, titleEl, closeBtn),
    statsGrid,
    stopBox,
    actionsRow,
    el(doc, 'div', { class: 'aw-surv-sec-head' }, el(doc, 'strong', {}, 'Pack & Camp Stash')),
    packList,
    campList,
    el(doc, 'div', { class: 'aw-surv-sec-head' }, el(doc, 'strong', {}, 'Craft')),
    craftList,
    el(doc, 'div', { class: 'aw-surv-sec-head' }, el(doc, 'strong', {}, 'Survival Ladder')),
    ladderList,
    noticeEl,
  );

  if (doc.body && typeof doc.body.append === 'function') {
    doc.body.append(pill, dialog);
  }

  const syncDialogOpen = (next: boolean): void => {
    if (stopped || open === next) return;
    open = next;
    if (open) {
      callbacks.releasePointerLock();
      dialog.hidden = false;
      if (typeof dialog.showModal === 'function' && !dialog.open) {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
      if (latestSnap) renderDialogContents(latestSnap);
    } else {
      if (typeof dialog.close === 'function' && dialog.open) {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute('open');
        }
      } else {
        dialog.removeAttribute('open');
      }
      dialog.hidden = true;
    }
    callbacks.onToggleOpen(open);
  };

  pill.addEventListener('click', () => {
    syncDialogOpen(!open);
  });
  closeBtn.addEventListener('click', () => {
    syncDialogOpen(false);
  });
  dialog.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    syncDialogOpen(false);
  });

  const actionDefs: ReadonlyArray<{ kind: CheckPanelActionKind; label: string }> = [
    { kind: 'forage', label: 'Forage' },
    { kind: 'eat', label: 'Eat' },
    { kind: 'drink', label: 'Drink' },
    { kind: 'gather', label: 'Gather' },
    { kind: 'salvage', label: 'Salvage ruin' },
    { kind: 'make-camp', label: 'Make camp' },
    { kind: 'repair-station', label: 'Repair station' },
  ];

  const actionButtons = new Map<CheckPanelActionKind, HTMLButtonElement>();
  for (const def of actionDefs) {
    const btn = el(
      doc,
      'button',
      { type: 'button', class: 'aw-surv-act-btn', 'data-survival-act': def.kind },
      def.label,
    ) as HTMLButtonElement;
    btn.addEventListener('click', () => {
      if (!stopped) callbacks.onAction(def.kind);
    });
    actionButtons.set(def.kind, btn);
    actionsRow.append(btn);
  }

  const fetchPackBtn = el(
    doc,
    'button',
    { type: 'button', class: 'aw-surv-act-btn', 'data-survival-act': 'fetch-pack' },
    'Pick up dropped pack',
  ) as HTMLButtonElement;
  fetchPackBtn.addEventListener('click', () => {
    if (!stopped) callbacks.onAction('fetch-pack');
  });
  const wakeBtn = el(
    doc,
    'button',
    { type: 'button', class: 'aw-surv-act-btn', 'data-survival-act': 'wake' },
    'Wake at camp',
  ) as HTMLButtonElement;
  wakeBtn.addEventListener('click', () => {
    if (!stopped) callbacks.onAction('wake');
  });
  actionsRow.append(fetchPackBtn, wakeBtn);

  function renderDialogContents(snap: SurvivalBridgeSnapshot): void {
    const { survival: s, inventory: inv, view } = snap;
    const statItems: Array<[string, string]> = [
      ['Water', `${Math.round(s.hydration)}%`],
      ['Food', `${Math.round(s.nutrition)}%`],
      ['Warmth', `${Math.round(s.warmth)}% (${Math.round(s.ambientTempC)}°C)`],
      ['Air', `${Math.round(s.air)}%`],
      ['Health', `${Math.round(s.health)}%`],
      ['Camp', s.sheltered ? view.activeCampLabel : 'Open air'],
    ];
    statsGrid.replaceChildren(
      ...statItems.map(([k, v]) =>
        el(doc, 'div', { class: 'aw-surv-stat' }, k, el(doc, 'strong', {}, v)),
      ),
    );

    const stopExtra = view.onOptionBWindow
      ? ' · Window glass strip: move to land to forage/dig/camp.'
      : view.currentDanger
        ? ` · Here: ${view.currentDanger.label}`
        : '';
    stopBox.textContent = `${view.stopSuggestion.message}${stopExtra}`;

    const inExplore = view.sharedSwitch.activeMode !== 'survival';
    for (const btn of actionButtons.values()) {
      btn.disabled = inExplore;
    }

    const marker = view.droppedPackMarker;
    fetchPackBtn.hidden = marker === null;
    const packOutOfRange = marker !== null && marker.distanceM > DROPPED_PACK_PICKUP_RANGE_M;
    fetchPackBtn.disabled = inExplore || marker === null || packOutOfRange;
    fetchPackBtn.textContent =
      marker && packOutOfRange
        ? `Pick up dropped pack (${Math.round(marker.distanceM)} m)`
        : 'Pick up dropped pack';
    wakeBtn.hidden = inExplore || (!s.needsRespawn && s.health > 0);
    wakeBtn.textContent = `Wake at ${view.activeCampLabel}`;

    const packRows =
      inv.slots.length === 0
        ? [el(doc, 'div', { class: 'aw-surv-item-row' }, 'Pack is empty')]
        : inv.slots.map((slot, idx) => {
            const rowBtns: HTMLElement[] = [];
            const useBtn = el(
              doc,
              'button',
              { type: 'button', class: 'aw-surv-act-btn', 'data-survival-use-slot': String(idx) },
              'Use',
            ) as HTMLButtonElement;
            useBtn.disabled = inExplore;
            useBtn.addEventListener('click', () => callbacks.onConsumeSlot(idx));
            rowBtns.push(useBtn);
            if (view.camps.length > 0) {
              const storeBtn = el(
                doc,
                'button',
                {
                  type: 'button',
                  class: 'aw-surv-act-btn',
                  'data-survival-store-slot': String(idx),
                },
                'Store',
              ) as HTMLButtonElement;
              storeBtn.disabled = inExplore;
              storeBtn.addEventListener('click', () => callbacks.onStoreSlot(idx));
              rowBtns.push(storeBtn);
            }
            return el(
              doc,
              'div',
              { class: 'aw-surv-item-row' },
              el(doc, 'span', {}, `${slot.label} ×${slot.count}`),
              el(doc, 'span', { class: 'aw-surv-seg' }, ...rowBtns),
            );
          });
    packList.replaceChildren(...packRows);

    const latestCamp = view.camps[view.camps.length - 1];
    if (!latestCamp || latestCamp.store.slots.length === 0) {
      campList.replaceChildren(
        el(
          doc,
          'div',
          { class: 'aw-surv-item-row' },
          view.camps.length > 0
            ? `Active camp (${latestCamp?.id}): stash empty`
            : 'No camp established yet',
        ),
      );
    } else {
      campList.replaceChildren(
        ...latestCamp.store.slots.map((cs) => {
          const takeBtn = el(
            doc,
            'button',
            { type: 'button', class: 'aw-surv-act-btn', 'data-survival-take-item': cs.itemId },
            'Take',
          ) as HTMLButtonElement;
          takeBtn.disabled = inExplore;
          takeBtn.addEventListener('click', () => callbacks.onTakeCampItem(cs.itemId));
          return el(
            doc,
            'div',
            { class: 'aw-surv-item-row' },
            el(doc, 'span', {}, `Camp stash: ${cs.label} ×${cs.count}`),
            takeBtn,
          );
        }),
      );
    }

    craftList.replaceChildren(
      ...inv.recipes.map((r) => {
        const btn = el(
          doc,
          'button',
          { type: 'button', class: 'aw-surv-act-btn', 'data-survival-craft': r.id },
          `Craft (${r.station})`,
        ) as HTMLButtonElement;
        btn.disabled = inExplore || !r.craftable;
        btn.addEventListener('click', () => callbacks.onCraft(r.id));
        return el(doc, 'div', { class: 'aw-surv-item-row' }, el(doc, 'span', {}, r.label), btn);
      }),
    );

    ladderList.replaceChildren(
      ...view.ladder.steps.map((step) =>
        el(
          doc,
          'div',
          { class: 'aw-surv-item-row', 'data-survival-ladder-step': String(step.step) },
          el(doc, 'span', {}, `${step.step}. ${step.title}`),
          el(
            doc,
            'span',
            {},
            step.done
              ? step.reachedAtMinutes !== null
                ? `Done (${step.reachedAtMinutes.toFixed(1)}m)`
                : 'Done'
              : 'Pending',
          ),
        ),
      ),
    );

    noticeEl.textContent = view.notice;
  }

  return {
    isOpen: () => open,
    setOpen: syncDialogOpen,
    update(snap) {
      if (stopped) return;
      latestSnap = snap;
      const showPill = snap.view.visible;
      pill.hidden = !showPill;
      pill.setAttribute('data-alert', snap.survival.alert);
      const modeLabel =
        snap.view.sharedSwitch.activeMode === 'explore' ? 'Explore mode' : 'Check yourself';
      const campSuffix = snap.view.camps.length > 0 ? ` · Camps ${snap.view.camps.length}` : '';
      pill.textContent = `${modeLabel}${campSuffix}`;
      if (open) renderDialogContents(snap);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      syncDialogOpen(false);
      pill.remove();
      dialog.remove();
      styleEl?.remove();
    },
  };
}
