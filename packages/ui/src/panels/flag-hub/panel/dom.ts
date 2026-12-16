// Builds the Flag Explorer trigger button and `<dialog>` skeleton (#1414).
import { h, setText } from '../../../dom.ts';

export interface FlagHubDom {
  readonly openBtn: HTMLButtonElement;
  readonly dialog: HTMLDialogElement;
  readonly subtitleEl: HTMLElement;
  readonly queryEl: HTMLElement;
  readonly keepBtn: HTMLButtonElement;
  readonly extraEl: HTMLElement;
  readonly presetSection: HTMLElement;
  readonly milestonesSection: HTMLElement;
  readonly controlsSection: HTMLElement;
  readonly controlsSummaryEl: HTMLElement;
  readonly controlsFilterBtn: HTMLButtonElement;
  readonly workbenchSection: HTMLElement;
}

export interface FlagHubDomCallbacks {
  readonly keepHubFlag: boolean;
  readonly onTriggerClick: () => void;
  readonly onCloseClick: () => void;
  readonly onKeepClick: () => void;
  readonly onClearClick: () => void;
  readonly onControlsFilterClick: () => void;
  readonly onDialogClosed: () => void;
}

/** Creates the trigger and dialog; event listeners delegate to the panel through `cb`. */
export function createFlagHubDom(cb: FlagHubDomCallbacks): FlagHubDom {
  const titleId = 'aw-flaghub-title';
  const openBtn = h('button', {
    type: 'button',
    class: 'aw-flaghub-open',
    'data-flaghub-trigger': 'true',
    'aria-haspopup': 'dialog',
    'aria-expanded': 'false',
  }) as HTMLButtonElement;
  setText(openBtn, 'Flags');
  openBtn.addEventListener('click', () => cb.onTriggerClick());

  const dialog = h('dialog', {
    class: 'aw-flaghub-dialog',
    closedby: 'any',
    'data-flaghub-dialog': 'true',
    'aria-labelledby': titleId,
  }) as HTMLDialogElement;

  const head = h('div', { class: 'aw-flaghub-head' });
  const titleWrap = h('div', {});
  titleWrap.appendChild(
    h('h2', { id: titleId, class: 'aw-flaghub-title' }, 'Feature & Milestone Flags'),
  );
  const subtitleEl = h(
    'p',
    { class: 'aw-flaghub-sub' },
    'Pick a milestone showcase bundle or toggle flags individually. Selecting an option updates the active URL flags.',
  );
  titleWrap.appendChild(subtitleEl);

  const closeBtn = h('button', {
    type: 'button',
    class: 'aw-flaghub-close',
    'data-flaghub-close': 'true',
    'aria-label': 'Close Feature Flags explorer',
  }) as HTMLButtonElement;
  setText(closeBtn, 'Close');
  closeBtn.addEventListener('click', () => cb.onCloseClick());
  head.append(titleWrap, closeBtn);

  const toolbar = h('div', { class: 'aw-flaghub-toolbar' });
  const queryEl = h(
    'div',
    { class: 'aw-flaghub-query', 'data-flaghub-query': 'true' },
    '?flags=flag-hub',
  );

  const actions = h('div', { class: 'aw-flaghub-actions' });
  const keepBtn = h('button', {
    type: 'button',
    class: 'aw-flaghub-keep',
    'data-flaghub-keep': 'true',
    'aria-pressed': cb.keepHubFlag ? 'true' : 'false',
  }) as HTMLButtonElement;
  keepBtn.addEventListener('click', () => cb.onKeepClick());

  const clearBtn = h('button', {
    type: 'button',
    class: 'aw-flaghub-clear',
    'data-flaghub-clear': 'true',
  }) as HTMLButtonElement;
  setText(clearBtn, 'Reset flags');
  clearBtn.addEventListener('click', () => cb.onClearClick());
  actions.append(keepBtn, clearBtn);
  toolbar.append(queryEl, actions);

  const presetSection = h('div', {
    class: 'aw-flaghub-presets',
    role: 'group',
    'aria-label': 'Milestone preset bundles',
  });
  const milestonesSection = h('div', { class: 'aw-flaghub-milestones' });
  const controlsBar = h('div', { class: 'aw-flaghub-controls-bar' });
  const controlsSummaryEl = h('span', {
    class: 'aw-flaghub-controls-summary',
    'data-flaghub-controls-summary': 'true',
  });
  const controlsFilterBtn = h('button', {
    type: 'button',
    class: 'aw-flaghub-ctrl-filter',
    'data-flaghub-ctrl-filter': 'true',
    'aria-pressed': 'false',
  }) as HTMLButtonElement;
  setText(controlsFilterBtn, 'Active hotkeys only');
  controlsFilterBtn.addEventListener('click', () => cb.onControlsFilterClick());
  controlsBar.append(controlsSummaryEl, controlsFilterBtn);

  const controlsSection = h('div', {
    class: 'aw-flaghub-controls-grid',
    'data-flaghub-controls': 'true',
    role: 'list',
    'aria-label': 'Controls and active-flag hotkeys reference',
  });
  const workbenchSection = h('div', {
    class: 'aw-flaghub-workbenches',
    role: 'group',
    'aria-label': 'Interactive package workbenches',
  });
  const extraEl = h('div', { class: 'aw-flaghub-extra', 'data-flaghub-extra': 'true' });

  dialog.append(
    head,
    toolbar,
    h('div', { class: 'aw-flaghub-section-title' }, 'Showcase Bundles'),
    presetSection,
    h('div', { class: 'aw-flaghub-section-title' }, 'Flags by Milestone'),
    milestonesSection,
    h('div', { class: 'aw-flaghub-section-title' }, 'Controls & Active-Flag Hotkeys'),
    controlsBar,
    controlsSection,
    h('div', { class: 'aw-flaghub-section-title' }, 'Interactive Workbenches (pnpm dev / pnpm wb)'),
    workbenchSection,
    extraEl,
  );

  dialog.addEventListener('close', () => cb.onDialogClosed());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) cb.onCloseClick();
  });
  return {
    openBtn,
    dialog,
    subtitleEl,
    queryEl,
    keepBtn,
    extraEl,
    presetSection,
    milestonesSection,
    controlsSection,
    controlsSummaryEl,
    controlsFilterBtn,
    workbenchSection,
  };
}
