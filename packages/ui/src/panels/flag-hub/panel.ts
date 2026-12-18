// Dormant Feature & Milestone Flag Explorer panel (`?flags=flag-hub`, #1414).
// Starts hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `FLAG_HUB_EVENT`. Zero `style.ts` edits.
// CSS, dialog skeleton and section builders live in `./panel/` (#7117).
import { setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance, UiApi } from '../../types.ts';
import { createFlagHubDom } from './panel/dom.ts';
import { rebuildFlagHubSections } from './panel/sections.ts';
import { FLAG_HUB_CSS } from './panel/styles.ts';
import {
  applyPresetToFlags,
  FLAG_HUB_APPLY_EVENT,
  FLAG_HUB_EVENT,
  FLAG_HUB_FLAG,
  FLAG_HUB_READY_EVENT,
  type FlagHubApplyDetail,
  type FlagHubControlEntry,
  type FlagHubEntry,
  type FlagHubPanelDetail,
  type FlagHubPreset,
  type FlagHubWorkbench,
  formatFlagsQuery,
  matchingPresetId,
  normalizeFlagHubDetail,
  normalizeFlagList,
  toggleFlagInList,
} from './types.ts';

export { FLAG_HUB_CSS } from './panel/styles.ts';

const STYLE_ID = 'aw-flag-hub-style';

const CSS = FLAG_HUB_CSS;

export interface FlagHubPanelOptions
  extends FlagHubPanelDetail,
    Partial<Pick<UiApi, 'exitPointerLock' | 'releaseGameInput'>> {
  readonly onApply?: (detail: FlagHubApplyDetail) => void;
}

export interface FlagHubPanelHandle {
  apply(detail: FlagHubPanelDetail): void;
  setOpen(open: boolean): void;
  getFlags(): readonly string[];
  destroy(): void;
}

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  host.appendChild(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  if (prev <= 1) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(STYLE_ID)?.remove();
  } else {
    styleUsersByDoc.set(doc, prev - 1);
  }
}

export function mountFlagHubPanel(
  root: HTMLElement,
  initial: FlagHubPanelOptions = {},
): FlagHubPanelHandle {
  const init = normalizeFlagHubDetail(initial);
  let visible = init.visible;
  let showTrigger = init.showTrigger ?? true;
  let isOpen = init.open ?? false;
  let keepHubFlag = init.keepHubFlag;
  let activeFlags: readonly string[] = normalizeFlagList(init.activeFlags);
  let entries: readonly FlagHubEntry[] = init.entries;
  let presets: readonly FlagHubPreset[] = init.presets;
  let workbenches: readonly FlagHubWorkbench[] = init.workbenches;
  let controls: readonly FlagHubControlEntry[] = init.controls;
  let note = init.note;
  let urlPreview = init.urlPreview;
  let showActiveControlsOnly = false;
  let built = false;
  let styleAcquired = false;
  let destroyed = false;
  let returnFocusEl: HTMLElement | null = null;

  let openBtn: HTMLButtonElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let subtitleEl: HTMLElement | null = null;
  let queryEl: HTMLElement | null = null;
  let keepBtn: HTMLButtonElement | null = null;
  let extraEl: HTMLElement | null = null;
  let presetSection: HTMLElement | null = null;
  let milestonesSection: HTMLElement | null = null;
  let controlsSection: HTMLElement | null = null;
  let controlsSummaryEl: HTMLElement | null = null;
  let controlsFilterBtn: HTMLButtonElement | null = null;
  let workbenchSection: HTMLElement | null = null;

  const presetButtons = new Map<string, HTMLButtonElement>();
  const chipButtons = new Map<
    string,
    { btn: HTMLButtonElement; badge: HTMLElement; entry: FlagHubEntry }
  >();
  const controlRows = new Map<
    string,
    { row: HTMLElement; badge: HTMLElement; entry: FlagHubControlEntry }
  >();

  const doc = root.ownerDocument ?? document;

  function emitApply(
    nextFlags: readonly string[],
    source: FlagHubApplyDetail['source'],
    presetId: string | null,
  ): void {
    activeFlags = normalizeFlagList(nextFlags);
    urlPreview = '';
    renderDom();
    const detail: FlagHubApplyDetail = {
      flags: activeFlags,
      keepHub: keepHubFlag,
      presetId,
      source,
      urlQuery: formatFlagsQuery(activeFlags),
    };
    try {
      initial.onApply?.(detail);
    } catch {
      // Isolate onApply callback errors from flag-hub UI dispatch.
    }
    try {
      doc.dispatchEvent(new CustomEvent<FlagHubApplyDetail>(FLAG_HUB_APPLY_EVENT, { detail }));
    } catch {
      // Isolate action listener errors from flag-hub controls.
    }
  }

  function canFocus(el: HTMLElement | null): el is HTMLElement {
    return Boolean(
      el?.isConnected && typeof el.focus === 'function' && (!root.hidden || !root.contains(el)),
    );
  }

  function restoreFocus(): void {
    const target = returnFocusEl;
    returnFocusEl = null;
    if (destroyed) return;
    if (canFocus(target)) {
      try {
        target.focus();
        return;
      } catch {
        // Fall back to openBtn below.
      }
    }
    if (canFocus(openBtn)) {
      try {
        openBtn.focus();
      } catch {
        // Ignore focus errors in synthetic DOM environments.
      }
    }
  }

  function releaseControlsForDialog(): void {
    try {
      if (initial.exitPointerLock) {
        initial.exitPointerLock();
      } else if (doc.pointerLockElement) {
        doc.exitPointerLock?.();
      }
    } catch {
      // ignore pointer lock exit failures
    }
    try {
      initial.releaseGameInput?.();
    } catch {
      // ignore input release failures
    }
  }

  function syncRootVisibility(): void {
    if (openBtn) openBtn.hidden = !showTrigger;
    const dialogOpen = Boolean(dialog && (dialog.open || dialog.hasAttribute('open')));
    root.hidden = !visible || (!showTrigger && !dialogOpen && !isOpen);
  }

  function openDialog(): void {
    if (!dialog) return;
    isOpen = true;
    root.hidden = false;
    const alreadyOpen = dialog.open || dialog.hasAttribute('open');
    if (!alreadyOpen) {
      const active = doc.activeElement;
      returnFocusEl =
        active &&
        typeof (active as HTMLElement).focus === 'function' &&
        active !== doc.body &&
        active !== doc.documentElement
          ? (active as HTMLElement)
          : openBtn;
      releaseControlsForDialog();
      if (typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
    }
    if (openBtn) setAttr(openBtn, 'aria-expanded', 'true');
  }

  function closeDialog(shouldRestoreFocus = true): void {
    isOpen = false;
    const wasOpen = Boolean(dialog && (dialog.open || dialog.hasAttribute('open')));
    if (dialog && wasOpen) {
      if (typeof dialog.close === 'function' && dialog.open) {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute('open');
        }
      } else {
        dialog.removeAttribute('open');
      }
    }
    if (openBtn) setAttr(openBtn, 'aria-expanded', 'false');
    if (wasOpen && shouldRestoreFocus) {
      restoreFocus();
    } else if (!shouldRestoreFocus) {
      returnFocusEl = null;
    }
    syncRootVisibility();
  }

  function rebuildSections(): void {
    rebuildFlagHubSections({
      doc,
      presetSection,
      milestonesSection,
      workbenchSection,
      controlsSection,
      presetButtons,
      chipButtons,
      controlRows,
      presets,
      entries,
      workbenches,
      controls,
      onPresetClick: (preset) => {
        const nextFlags = applyPresetToFlags(activeFlags, preset, {
          keepHubFlag,
          preserveUnknown: true,
          catalog: entries,
        });
        emitApply(nextFlags, 'preset', preset.id);
      },
      onChipClick: (entry) => {
        const nextFlags = toggleFlagInList(activeFlags, entry.id, {
          keepHubFlag,
          catalog: entries,
        });
        emitApply(nextFlags, 'toggle', matchingPresetId(nextFlags, presets));
      },
    });
  }

  function ensureBuilt(): void {
    if (built) return;
    built = true;
    if (!styleAcquired) {
      styleAcquired = true;
      acquireStyle(doc);
    }

    const refs = createFlagHubDom({
      keepHubFlag,
      onTriggerClick: () => {
        if (isOpen) {
          closeDialog();
        } else {
          openDialog();
        }
      },
      onCloseClick: () => closeDialog(),
      onKeepClick: () => {
        keepHubFlag = !keepHubFlag;
        renderDom();
      },
      onClearClick: () => {
        const nextFlags = keepHubFlag ? [FLAG_HUB_FLAG] : [];
        emitApply(nextFlags, 'clear', null);
      },
      onControlsFilterClick: () => {
        showActiveControlsOnly = !showActiveControlsOnly;
        renderDom();
      },
      onDialogClosed: () => {
        isOpen = false;
        if (openBtn) setAttr(openBtn, 'aria-expanded', 'false');
        if (!destroyed && returnFocusEl !== null) {
          restoreFocus();
        }
        syncRootVisibility();
      },
    });
    ({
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
    } = refs);

    rebuildSections();
    root.append(openBtn, dialog);
  }

  function renderDom(): void {
    if (destroyed) return;
    if (!visible) {
      if (isOpen || dialog?.open || dialog?.hasAttribute('open')) closeDialog();
      syncRootVisibility();
      return;
    }

    ensureBuilt();
    syncRootVisibility();

    const activeSet = new Set(activeFlags);
    const nonHubCount = activeFlags.filter((f) => f !== FLAG_HUB_FLAG).length;
    if (openBtn) {
      setText(openBtn, nonHubCount > 0 ? `Flags (${nonHubCount})` : 'Flags');
      setAttr(openBtn, 'aria-expanded', isOpen ? 'true' : 'false');
    }

    if (subtitleEl) {
      setText(
        subtitleEl,
        note ||
          'Pick a milestone showcase bundle or toggle flags individually. Selecting an option updates the active URL flags.',
      );
    }

    if (queryEl) {
      if (urlPreview) {
        setText(queryEl, urlPreview);
      } else {
        const query = formatFlagsQuery(activeFlags);
        setText(queryEl, query ? `?${query}` : '(no active ?flags)');
      }
    }

    if (keepBtn) {
      setAttr(keepBtn, 'aria-pressed', keepHubFlag ? 'true' : 'false');
      setText(keepBtn, keepHubFlag ? 'Keep Explorer: On' : 'Keep Explorer: Off');
    }

    const activePreset = matchingPresetId(activeFlags, presets);
    for (const [presetId, btn] of presetButtons) {
      setAttr(btn, 'aria-pressed', activePreset === presetId ? 'true' : 'false');
    }

    const knownIds = new Set<string>();
    for (const [flagId, ref] of chipButtons) {
      knownIds.add(flagId);
      const on = activeSet.has(flagId);
      setAttr(ref.btn, 'aria-pressed', on ? 'true' : 'false');
      setText(ref.badge, on ? 'On' : 'Off');
    }

    let coreCtrlCount = 0;
    let flagCtrlCount = 0;
    let activeFlagCtrlCount = 0;
    for (const ref of controlRows.values()) {
      const flag = ref.entry.flag;
      const isCore = flag === undefined;
      const on = isCore || activeSet.has(flag);
      if (isCore) {
        coreCtrlCount++;
      } else {
        flagCtrlCount++;
        if (on) activeFlagCtrlCount++;
      }
      setAttr(ref.row, 'data-active', on ? 'true' : 'false');
      ref.row.hidden = showActiveControlsOnly && !on;
      setText(ref.badge, isCore ? 'Core' : on ? `Active · ${flag}` : `Flag: ${flag}`);
    }
    if (controlsFilterBtn) {
      setAttr(controlsFilterBtn, 'aria-pressed', showActiveControlsOnly ? 'true' : 'false');
      setText(
        controlsFilterBtn,
        showActiveControlsOnly ? 'Active hotkeys only: On' : 'Active hotkeys only',
      );
    }
    if (controlsSummaryEl) {
      setText(
        controlsSummaryEl,
        `${coreCtrlCount} bare-\`/\` core · ${activeFlagCtrlCount}/${flagCtrlCount} active flag shortcuts`,
      );
    }

    if (extraEl) {
      const other = activeFlags.filter((f) => f !== FLAG_HUB_FLAG && !knownIds.has(f));
      if (other.length > 0) {
        extraEl.hidden = false;
        setText(extraEl, `Custom URL flags preserved: ${other.join(', ')}`);
      } else {
        extraEl.hidden = true;
        setText(extraEl, '');
      }
    }

    if (isOpen) openDialog();
    else closeDialog();
  }

  function apply(detail: FlagHubPanelDetail): void {
    if (destroyed) return;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const raw = detail as Record<string, unknown>;
    const prevEntries = entries;
    const prevPresets = presets;
    const prevWorkbenches = workbenches;
    const prevControls = controls;
    const norm = normalizeFlagHubDetail(detail);
    visible = norm.visible;
    if (norm.showTrigger !== undefined) showTrigger = norm.showTrigger;
    if (norm.open !== undefined) isOpen = norm.open;
    if (
      (Object.hasOwn(raw, 'activeFlags') && raw.activeFlags !== undefined) ||
      (Object.hasOwn(raw, 'availableFlags') && raw.availableFlags !== undefined)
    ) {
      activeFlags = norm.activeFlags;
    }
    if (
      (Object.hasOwn(raw, 'entries') && raw.entries !== undefined) ||
      (Object.hasOwn(raw, 'availableFlags') && raw.availableFlags !== undefined)
    ) {
      entries = norm.entries;
    }
    if (Object.hasOwn(raw, 'presets') && raw.presets !== undefined) presets = norm.presets;
    if (Object.hasOwn(raw, 'workbenches') && raw.workbenches !== undefined) {
      workbenches = norm.workbenches;
    }
    if (Object.hasOwn(raw, 'controls') && raw.controls !== undefined) controls = norm.controls;
    if (Object.hasOwn(raw, 'note') && raw.note !== undefined) note = norm.note;
    if (Object.hasOwn(raw, 'urlPreview') && raw.urlPreview !== undefined) {
      urlPreview = norm.urlPreview;
    }
    if (Object.hasOwn(raw, 'keepHubFlag') && raw.keepHubFlag !== undefined) {
      keepHubFlag = norm.keepHubFlag;
    }
    if (
      built &&
      (entries !== prevEntries ||
        presets !== prevPresets ||
        workbenches !== prevWorkbenches ||
        controls !== prevControls)
    ) {
      rebuildSections();
    }
    renderDom();
  }

  function onFlagHubEvent(event: Event): void {
    if (destroyed || !event || typeof event !== 'object') return;
    const custom = event as CustomEvent<FlagHubPanelDetail>;
    if (!custom.detail || typeof custom.detail !== 'object' || Array.isArray(custom.detail)) return;
    apply(custom.detail);
  }

  try {
    doc.addEventListener(FLAG_HUB_EVENT, onFlagHubEvent);
  } catch {
    // Ignore host document listener attachment failures.
  }

  if (visible) {
    renderDom();
  } else {
    root.hidden = true;
  }

  try {
    doc.dispatchEvent(new CustomEvent(FLAG_HUB_READY_EVENT));
  } catch {
    // Isolate ready handshake listener failures.
  }

  return {
    apply,
    setOpen(open: boolean) {
      if (destroyed) return;
      isOpen = open;
      if (visible) renderDom();
    },
    getFlags() {
      return [...activeFlags];
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      try {
        doc.removeEventListener(FLAG_HUB_EVENT, onFlagHubEvent);
      } catch {
        // Ignore host document listener removal failures.
      }
      closeDialog(false);
      root.hidden = true;
      root.textContent = '';
      if (styleAcquired) {
        styleAcquired = false;
        releaseStyle(doc);
      }
    },
  };
}

const flagHubPanel: Panel = {
  id: 'flag-hub',
  area: 'bottom-left',
  order: 78,
  mount(ctx): PanelInstance {
    ctx.el.hidden = true;
    const handle = mountFlagHubPanel(ctx.el, {
      exitPointerLock: ctx.api.exitPointerLock,
      releaseGameInput: ctx.api.releaseGameInput,
    });
    return {
      render() {
        // Driven on demand by FLAG_HUB_EVENT; 0 per-frame work when dormant or idle.
      },
      destroy() {
        handle.destroy();
      },
    };
  },
};

export default flagHubPanel;
