// Trigger button, modal dialog shell, header, search/tabs, and list assembly (`#6955`).
import type { A11yPreferences } from '@arcward/ui';
import { formatShortcut } from '@arcward/ui';
import type { App } from '../../app.ts';
import {
  OPTION_CATEGORIES,
  type OptionCategoryId,
  RING_TRAVEL_PACK_FLAGS,
} from '../preferences.ts';
import {
  buildQuickAudioSection,
  buildQuickComfortSection,
  buildQuickWorldSection,
} from './dom-sections.ts';
import { OPTIONS_DRAWER_HOTKEY_LABEL, suppressSkeletonOptionsPills } from './helpers.ts';
import type { HabitatPresetId, OptionsRuntimeState } from './types.ts';

interface BuildDomParams {
  readonly app: App;
  readonly doc: Document;
  readonly win: Window | undefined;
  readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined;
  readonly state: OptionsRuntimeState;
  readonly lowStart: boolean;
  readonly initialSearch: string;
  readonly removers: Array<() => void>;
  readonly navigateOverride?: (url: string) => void;
  readonly onSetOpen: (open: boolean) => void;
  readonly onToggleFieldPack: () => void;
  readonly onToggleRingTravelPack: () => void;
  readonly onResetDefaults: () => void;
  readonly onApplyReload: () => void;
  readonly onSelectHabitat: (presetId: HabitatPresetId) => Promise<boolean>;
  readonly onToggleMute: () => void;
  readonly onCommitA11y: (patch: Partial<A11yPreferences>) => void;
  readonly onSetFovDeg: (fovDeg: number) => number;
  readonly syncUi: () => void;
}

/**
 * Mounts the Options trigger pill, suppresses competing bare-UI Options pills, and builds
 * the `#aw-options-drawer-dialog` modal DOM tree.
 */
export function buildOptionsDrawerDom(params: BuildDomParams): void {
  const {
    app,
    doc,
    win,
    storage,
    state,
    lowStart,
    initialSearch,
    removers,
    navigateOverride,
    onSetOpen,
    onToggleFieldPack,
    onToggleRingTravelPack,
    onResetDefaults,
    onApplyReload,
    onSelectHabitat,
    onToggleMute,
    onCommitA11y,
    onSetFovDeg,
    syncUi,
  } = params;

  const dialogId = 'aw-options-drawer-dialog';
  const trigger = doc.createElement('button');
  trigger.type = 'button';
  trigger.className = 'aw-opt-trigger';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-controls', dialogId);
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-keyshortcuts', OPTIONS_DRAWER_HOTKEY_LABEL);
  trigger.setAttribute(
    'title',
    `Open Game Options (${formatShortcut(OPTIONS_DRAWER_HOTKEY_LABEL, { nav: win?.navigator })})`,
  );
  trigger.textContent = 'Options';
  const onTriggerClick = () => onSetOpen(!state.open);
  trigger.addEventListener('click', onTriggerClick);
  removers.push(() => trigger.removeEventListener('click', onTriggerClick));
  doc.body.appendChild(trigger);
  state.refs.triggerBtn = trigger;
  removers.push(() => trigger.remove?.());
  removers.push(suppressSkeletonOptionsPills(doc, win));

  const dialog = doc.createElement('dialog') as HTMLDialogElement;
  dialog.id = dialogId;
  dialog.className = 'aw-opt-dialog';
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-label', 'Arcward Options');
  state.refs.dialogEl = dialog;

  const head = doc.createElement('div');
  head.className = 'aw-opt-head';
  const heading = doc.createElement('h2');
  heading.className = 'aw-opt-title';
  heading.textContent = 'Options';
  const headActions = doc.createElement('div');
  headActions.className = 'aw-opt-head-actions';

  const fieldPackBtn = doc.createElement('button');
  fieldPackBtn.type = 'button';
  fieldPackBtn.className = 'aw-opt-btn';
  fieldPackBtn.dataset.role = 'field-pack-toggle';
  fieldPackBtn.setAttribute('aria-pressed', 'false');
  fieldPackBtn.textContent = 'Field Pack (All 10)';
  fieldPackBtn.addEventListener('click', onToggleFieldPack);
  removers.push(() => fieldPackBtn.removeEventListener('click', onToggleFieldPack));
  state.refs.fieldPackBtnRef = fieldPackBtn;

  const ringTravelPackBtn = doc.createElement('button');
  ringTravelPackBtn.type = 'button';
  ringTravelPackBtn.className = 'aw-opt-btn';
  ringTravelPackBtn.dataset.role = 'ring-travel-pack-toggle';
  ringTravelPackBtn.setAttribute('aria-pressed', 'false');
  const ringTravelPackLabel = doc.createElement('span');
  ringTravelPackLabel.textContent = `Ring Travel Pack (All ${RING_TRAVEL_PACK_FLAGS.length})`;
  const ringTravelPackBadge = doc.createElement('span');
  ringTravelPackBadge.className = 'aw-opt-badge';
  ringTravelPackBadge.dataset.role = 'ring-travel-pack-count';
  ringTravelPackBadge.textContent = `0/${RING_TRAVEL_PACK_FLAGS.length}`;
  ringTravelPackBtn.appendChild(ringTravelPackLabel);
  ringTravelPackBtn.appendChild(ringTravelPackBadge);
  ringTravelPackBtn.addEventListener('click', onToggleRingTravelPack);
  removers.push(() => ringTravelPackBtn.removeEventListener('click', onToggleRingTravelPack));
  state.refs.ringTravelPackBtnRef = ringTravelPackBtn;
  state.refs.ringTravelPackBadgeEl = ringTravelPackBadge;

  const resetBtn = doc.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'aw-opt-btn';
  resetBtn.dataset.role = 'reset-options';
  resetBtn.textContent = 'Reset to Core Defaults';
  resetBtn.addEventListener('click', onResetDefaults);
  removers.push(() => resetBtn.removeEventListener('click', onResetDefaults));

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-opt-close';
  closeBtn.setAttribute('aria-label', 'Close Options');
  closeBtn.textContent = 'Close';
  const onCloseBtnClick = () => onSetOpen(false);
  closeBtn.addEventListener('click', onCloseBtnClick);
  removers.push(() => closeBtn.removeEventListener('click', onCloseBtnClick));

  headActions.appendChild(fieldPackBtn);
  headActions.appendChild(ringTravelPackBtn);
  headActions.appendChild(resetBtn);
  headActions.appendChild(closeBtn);
  head.appendChild(heading);
  head.appendChild(headActions);
  dialog.appendChild(head);

  const toolbar = doc.createElement('div');
  toolbar.className = 'aw-opt-toolbar';
  const search = doc.createElement('input');
  search.type = 'search';
  search.className = 'aw-opt-search';
  search.placeholder = 'Filter options (sound, thermal, compass, Shift+E)...';
  search.setAttribute('aria-label', 'Filter options');
  const onSearchInput = () => {
    state.searchQuery = search.value;
    syncUi();
  };
  search.addEventListener('input', onSearchInput);
  removers.push(() => search.removeEventListener('input', onSearchInput));
  state.refs.searchInputEl = search;
  toolbar.appendChild(search);

  const tabs = doc.createElement('div');
  tabs.className = 'aw-opt-tabs';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Option categories');
  const allTabs: ReadonlyArray<{ id: OptionCategoryId | 'all'; label: string }> = [
    { id: 'all', label: 'All' },
    ...OPTION_CATEGORIES.map((c) => ({ id: c.id, label: c.label })),
  ];
  for (const tabMeta of allTabs) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-opt-tab';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', tabMeta.id === state.activeCategory ? 'true' : 'false');
    btn.dataset.category = tabMeta.id;
    const lbl = doc.createElement('span');
    lbl.className = 'aw-opt-tab-label';
    lbl.textContent = tabMeta.label;
    const badge = doc.createElement('span');
    badge.className = 'aw-opt-badge';
    badge.dataset.categoryCount = tabMeta.id;
    badge.textContent = '0';
    btn.appendChild(lbl);
    btn.appendChild(badge);
    const onTabClick = () => {
      state.activeCategory = tabMeta.id;
      syncUi();
    };
    btn.addEventListener('click', onTabClick);
    removers.push(() => btn.removeEventListener('click', onTabClick));
    state.refs.tabButtons.set(tabMeta.id, btn);
    state.refs.tabBadgeEls.set(tabMeta.id, badge);
    tabs.appendChild(btn);
  }
  toolbar.appendChild(tabs);
  dialog.appendChild(toolbar);

  const banner = doc.createElement('div');
  banner.className = 'aw-opt-banner';
  banner.hidden = true;
  const bannerLabel = doc.createElement('span');
  const bannerBtn = doc.createElement('button');
  bannerBtn.type = 'button';
  bannerBtn.className = 'aw-opt-btn';
  bannerBtn.dataset.role = 'apply-reload';
  bannerBtn.textContent = 'Apply & Reload';
  bannerBtn.addEventListener('click', onApplyReload);
  removers.push(() => bannerBtn.removeEventListener('click', onApplyReload));
  banner.appendChild(bannerLabel);
  banner.appendChild(bannerBtn);
  state.refs.reloadBannerEl = banner;
  state.refs.reloadLabelEl = bannerLabel;
  state.refs.reloadBtnEl = bannerBtn;
  dialog.appendChild(banner);

  dialog.appendChild(
    buildQuickWorldSection({
      app,
      doc,
      win,
      storage,
      state,
      lowStart,
      initialSearch,
      removers,
      navigateOverride,
      onSelectHabitat,
    }),
  );
  const quickAudio = buildQuickAudioSection({
    doc,
    storage,
    state,
    removers,
    onToggleMute,
    onCommitA11y,
    syncUi,
  });
  dialog.appendChild(quickAudio);
  dialog.appendChild(
    buildQuickComfortSection({
      app,
      doc,
      win,
      state,
      quickAudio,
      removers,
      onCommitA11y,
      onSetFovDeg,
      syncUi,
    }),
  );

  const listWrap = doc.createElement('section');
  listWrap.className = 'aw-opt-section';
  const listHeading = doc.createElement('h3');
  listHeading.className = 'aw-opt-section-title';
  listHeading.textContent = 'Features & Modes';
  const ul = doc.createElement('ul');
  ul.className = 'aw-opt-list';
  state.refs.listEl = ul;
  listWrap.appendChild(listHeading);
  listWrap.appendChild(ul);
  dialog.appendChild(listWrap);

  const status = doc.createElement('div');
  status.className = 'aw-opt-status';
  status.setAttribute('aria-live', 'polite');
  status.textContent = state.statusText;
  state.refs.statusEl = status;
  dialog.appendChild(status);
}
