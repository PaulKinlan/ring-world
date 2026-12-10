// Lazy-loaded Categorized Explore Modes & Spectacle Mixer drawer for `?flags=living-explore` (Living Explore v7).
// `#5106`-clean: zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`.
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { buildFlagHubUrl } from '../flag-hub/url.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import {
  BARE_MINIMAL_PRESET,
  buildSpectacleThemeFlags,
  buildToggledLivingExploreFlags,
  buildToggledSpectacleGroupFlags,
  discoverSiblingFlags,
  EXPLORE_MODE_PRESETS,
  EXPLORE_PRESET_PACKS,
  type ExploreModeCategory,
  type ExploreModePreset,
  isExploreModuleActive,
  LIVING_EXPLORE_DEFAULT_SPECTACLES,
  LIVING_EXPLORE_FLAGS,
  type LivingExplorePlan,
  resolvePresetFlags,
  resolveVisibleExploreCategories,
  SPECTACLE_GROUP_FILTERS,
  SPECTACLE_THEMES,
  type SpectacleGroupId,
  type SpectacleThemeId,
} from './compose.ts';

import { classifyLivingExploreHabitat, type LivingExploreHabitatSummary } from './habitat.ts';

export const LIVING_EXPLORE_EVENT = 'arcward:living-explore';

const STYLE_ID = 'aw-living-explore-style';
const DRAWER_ID = 'aw-explore-modes-drawer';
const WRAP_CLASS = 'aw-explore-modes';

const styleRefCounts = new WeakMap<Document, number>();

export const EXPLORE_MODES_CSS = `
.${WRAP_CLASS} {
  position: fixed;
  top: 60px;
  right: 12px;
  z-index: var(--aw-z-hud-pill, 15);
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  box-sizing: border-box;
  max-width: calc(100dvw - 24px);
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  color: #edf6ff;
  pointer-events: auto;
}
.${WRAP_CLASS}[data-open="true"],
.${WRAP_CLASS}:has([data-open="true"]),
.${WRAP_CLASS}:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
/* Yield cleanly below the live bare-/ .aw-top-right stack (Share, Help, Options, Tool Dock) + co-mounted overlays. */
:where(body:has(.aw-p-help:not([hidden]))) .${WRAP_CLASS},
:where(body:has(.aw-p-options:not([hidden]))) .${WRAP_CLASS},
:where(body:has(.aw-p-tool-dock:not([hidden]))) .${WRAP_CLASS} {
  top: 108px;
}
:where(body:has(.aw-ac-host:not([hidden]))) .${WRAP_CLASS},
:where(body:has(.aw-postcard-host:not([hidden]))) .${WRAP_CLASS} {
  top: 148px;
}
:where(body:has(.aw-p-help:not([hidden])):has(.aw-p-options:not([hidden]))) .${WRAP_CLASS},
:where(body:has(.aw-p-help:not([hidden])):has(.aw-p-tool-dock:not([hidden]))) .${WRAP_CLASS},
:where(body:has(.aw-p-options:not([hidden])):has(.aw-p-tool-dock:not([hidden]))) .${WRAP_CLASS} {
  top: 156px;
}
:where(body:has(.aw-p-help:not([hidden])):has(.aw-p-options:not([hidden])):has(.aw-p-tool-dock:not([hidden]))) .${WRAP_CLASS} {
  top: 204px;
}
:where(body:has(.aw-p-help:not([hidden])):has(.aw-p-options:not([hidden])):has(.aw-p-tool-dock:not([hidden])):has(.aw-ac-host:not([hidden]))) .${WRAP_CLASS},
:where(body:has(.aw-p-help:not([hidden])):has(.aw-p-options:not([hidden])):has(.aw-p-tool-dock:not([hidden])):has(.aw-postcard-host:not([hidden]))) .${WRAP_CLASS} {
  top: 248px;
}
.${WRAP_CLASS}__trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.38);
  background: rgba(12, 18, 26, 0.88);
  color: #edf6ff;
  font: inherit;
  cursor: pointer;
  backdrop-filter: blur(8px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);
}
.${WRAP_CLASS}__trigger:hover,
.${WRAP_CLASS}__trigger:focus-visible {
  background: rgba(24, 38, 54, 0.96);
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.${WRAP_CLASS}__drawer {
  box-sizing: border-box;
  width: min(312px, calc(100dvw - 24px));
  max-width: calc(100dvw - 24px);
  max-height: min(72dvh, calc(100dvh - 160px));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 10px;
  border-radius: 12px;
  border: 1px solid rgba(180, 224, 255, 0.32);
  background: rgba(10, 16, 24, 0.94);
  backdrop-filter: blur(12px);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.46);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
@media (max-width: 600px) {
  .${WRAP_CLASS} {
    top: 64px;
    right: 12px;
    left: 12px;
    max-width: calc(100dvw - 24px);
  }
  .${WRAP_CLASS}__drawer {
    width: 100%;
    max-width: calc(100dvw - 24px);
    max-height: calc(100dvh - 180px);
  }
}
body:has(.aw-toast.aw-show) .${WRAP_CLASS}__drawer {
  max-height: min(64dvh, calc(100dvh - 220px));
}
body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])) .${WRAP_CLASS}__drawer {
  max-height: min(62dvh, calc(100dvh - 240px));
}
body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show) .${WRAP_CLASS}__drawer {
  max-height: min(56dvh, calc(100dvh - 280px));
}
.${WRAP_CLASS}__drawer[hidden] {
  display: none;
}
.${WRAP_CLASS}__header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.${WRAP_CLASS}__copy-btn {
  appearance: none;
  flex: none;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid #7dd3fc;
  background: #075985;
  color: #f8fafc;
  font: inherit;
  font-size: 10px;
  font-weight: 700;
  cursor: pointer;
}
.${WRAP_CLASS}__copy-btn:hover,
.${WRAP_CLASS}__copy-btn:focus-visible {
  background: #0369a1;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.${WRAP_CLASS}__copy-status {
  font-size: 10px;
  color: #bae6fd;
  padding: 0 2px;
  min-height: 14px;
}
.${WRAP_CLASS}__copy-status:empty {
  display: none;
}
.${WRAP_CLASS}__theme-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 2px 0;
}
.${WRAP_CLASS}__theme-bar[hidden] {
  display: none;
}
.${WRAP_CLASS}__theme-pill {
  appearance: none;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid rgba(123, 224, 195, 0.42);
  background: #132a36;
  color: #e6f7f2;
  font: inherit;
  font-size: 10px;
  font-weight: 600;
  cursor: pointer;
}
.${WRAP_CLASS}__theme-pill:hover,
.${WRAP_CLASS}__theme-pill:focus-visible {
  background: #1d4052;
  border-color: #7be0c3;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.${WRAP_CLASS}__meta {
  font-size: 11px;
  color: #c4dcf2;
  padding: 0 2px;
}
.${WRAP_CLASS}__filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 2px 0;
}
.${WRAP_CLASS}__filter-pill {
  appearance: none;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.3);
  background: #162435;
  color: #d8e6f5;
  font: inherit;
  font-size: 10px;
  font-weight: 600;
  cursor: pointer;
}
.${WRAP_CLASS}__filter-pill:hover,
.${WRAP_CLASS}__filter-pill:focus-visible {
  background: #223750;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.${WRAP_CLASS}__filter-pill[aria-pressed="true"] {
  border-color: #7be0c3;
  background: #7be0c3;
  color: #071620;
  font-weight: 700;
}
.${WRAP_CLASS}__filter-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10px;
  color: #c4dcf2;
  padding: 0 2px;
}
.${WRAP_CLASS}__group-toggle {
  appearance: none;
  flex: none;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.36);
  background: #18283c;
  color: #edf6ff;
  font: inherit;
  font-size: 10px;
  font-weight: 700;
  cursor: pointer;
}
.${WRAP_CLASS}__group-toggle:hover,
.${WRAP_CLASS}__group-toggle:focus-visible {
  background: #253d59;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.${WRAP_CLASS}__group-toggle[hidden] {
  display: none;
}
.${WRAP_CLASS}__section {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.${WRAP_CLASS}__section[hidden] {
  display: none;
}
.${WRAP_CLASS}__item[hidden] {
  display: none;
}
.${WRAP_CLASS}__section-title {
  margin: 2px 2px 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #9fd0ff;
}
.${WRAP_CLASS}__item {
  appearance: none;
  text-align: left;
  width: 100%;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.22);
  background: rgba(24, 36, 52, 0.72);
  color: #edf6ff;
  font: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.${WRAP_CLASS}__item:hover,
.${WRAP_CLASS}__item:focus-visible {
  background: rgba(38, 60, 86, 0.92);
  border-color: #8cd2ff;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.${WRAP_CLASS}__item--preset {
  border-color: rgba(123, 224, 195, 0.34);
  background: rgba(18, 36, 46, 0.84);
}
.${WRAP_CLASS}__item--footer {
  margin-top: 2px;
  border-style: dashed;
  background: rgba(18, 26, 36, 0.82);
}
.${WRAP_CLASS}__item-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
}
.${WRAP_CLASS}__item-title {
  font-weight: 600;
  color: #edf6ff;
}
.${WRAP_CLASS}__item-desc {
  font-size: 11px;
  color: #c4dcf2;
}
.${WRAP_CLASS}__badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.03em;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #1c2a3a;
  color: #d8e6f5;
}
.${WRAP_CLASS}__badge--on {
  border-color: #7be0c3;
  background: #7be0c3;
  color: #071620;
}
html.aw-clean .${WRAP_CLASS},
body.aw-clean .${WRAP_CLASS},
.aw-ui.aw-clean .${WRAP_CLASS},
body:has(.aw-ui.aw-clean) .${WRAP_CLASS},
.aw-clean .${WRAP_CLASS} {
  display: none;
}
@media (forced-colors: active) {
  .${WRAP_CLASS}__drawer {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .${WRAP_CLASS}__meta,
  .${WRAP_CLASS}__section-title,
  .${WRAP_CLASS}__copy-status,
  .${WRAP_CLASS}__filter-meta {
    color: inherit;
  }
  .${WRAP_CLASS}__trigger,
  .${WRAP_CLASS}__item,
  .${WRAP_CLASS}__item--preset,
  .${WRAP_CLASS}__item--footer,
  .${WRAP_CLASS}__badge,
  .${WRAP_CLASS}__filter-pill,
  .${WRAP_CLASS}__group-toggle,
  .${WRAP_CLASS}__copy-btn,
  .${WRAP_CLASS}__theme-pill {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .${WRAP_CLASS}__trigger:hover:not(:disabled),
  .${WRAP_CLASS}__trigger:focus-visible,
  .${WRAP_CLASS}__item:hover:not(:disabled),
  .${WRAP_CLASS}__item:focus-visible,
  .${WRAP_CLASS}__filter-pill:hover:not(:disabled),
  .${WRAP_CLASS}__filter-pill:focus-visible,
  .${WRAP_CLASS}__group-toggle:hover:not(:disabled),
  .${WRAP_CLASS}__group-toggle:focus-visible,
  .${WRAP_CLASS}__copy-btn:hover:not(:disabled),
  .${WRAP_CLASS}__copy-btn:focus-visible,
  .${WRAP_CLASS}__theme-pill:hover:not(:disabled),
  .${WRAP_CLASS}__theme-pill:focus-visible {
    background: ButtonFace;
    color: ButtonText;
    border-color: Highlight;
    outline: 2px solid Highlight;
  }
  .${WRAP_CLASS}__trigger:disabled,
  .${WRAP_CLASS}__item:disabled,
  .${WRAP_CLASS}__filter-pill:disabled,
  .${WRAP_CLASS}__group-toggle:disabled,
  .${WRAP_CLASS}__copy-btn:disabled,
  .${WRAP_CLASS}__theme-pill:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .${WRAP_CLASS}__item-title,
  .${WRAP_CLASS}__item-desc {
    color: inherit;
  }
  .${WRAP_CLASS}__filter-pill[aria-pressed="true"],
  .${WRAP_CLASS}__filter-pill[aria-pressed="true"]:hover:not(:disabled),
  .${WRAP_CLASS}__filter-pill[aria-pressed="true"]:focus-visible,
  .${WRAP_CLASS}__badge--on {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
@media (prefers-reduced-motion: reduce) {
  .${WRAP_CLASS}__trigger,
  .${WRAP_CLASS}__item,
  .${WRAP_CLASS}__filter-pill,
  .${WRAP_CLASS}__group-toggle,
  .${WRAP_CLASS}__copy-btn,
  .${WRAP_CLASS}__theme-pill {
    transition: none;
  }
}
`;

export interface LivingExploreStatusDetail {
  readonly active: boolean;
  readonly open: boolean;
  readonly activeCount: number;
  readonly totalCount: number;
  readonly activeNames: readonly string[];
  readonly disabledNames: readonly string[];
  readonly missingNames: readonly string[];
}

export interface LivingExploreController {
  readonly open: boolean;
  readonly activeGroup: SpectacleGroupId;
  readonly plan: LivingExplorePlan;
  setOpen(open: boolean): void;
  setActiveGroup(group: SpectacleGroupId): void;
  selectPreset(presetId: string): string | null;
  selectTheme(themeId: SpectacleThemeId): string | null;
  toggleFlag(flagName: string): string | null;
  toggleActiveGroup(): string | null;
  copyShareUrl(): Promise<boolean>;
  getHabitatSummary(): LivingExploreHabitatSummary;
  stop(): void;
}

export interface AttachLivingExploreOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly presets?: readonly ExploreModePreset[];
  readonly registeredFlags?: readonly FeatureFlag[];
  readonly navigate?: (url: string) => void;
  readonly copyText?: (text: string) => Promise<void> | void;
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate DOM, listener, navigation, and telemetry errors cleanly.
  }
}

function emitEvent(doc: Pick<Document, 'dispatchEvent'>, detail: LivingExploreStatusDetail): void {
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(LIVING_EXPLORE_EVENT, { detail }));
    } else {
      doc.dispatchEvent({ type: LIVING_EXPLORE_EVENT, detail } as unknown as Event);
    }
  } catch {
    // Isolate listener throws from controller transitions.
  }
}

const EDITABLE_ARIA_ROLES = new Set(['textbox', 'searchbox', 'combobox']);
const NO_ACTIVE_DOC = { activeElement: null } as unknown as Document;

function isEditableNodeWithAria(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  try {
    if (isEditableKeyTarget(target as EventTarget, NO_ACTIVE_DOC)) return true;
    const raw = target as {
      nodeType?: unknown;
      parentElement?: unknown;
      getAttribute?: (name: string) => string | null;
    };
    const el =
      raw.nodeType === 3 && raw.parentElement && typeof raw.parentElement === 'object'
        ? (raw.parentElement as { getAttribute?: (name: string) => string | null })
        : raw;
    if (typeof el.getAttribute === 'function') {
      const role = el.getAttribute('role');
      if (typeof role === 'string' && EDITABLE_ARIA_ROLES.has(role.trim().toLowerCase())) {
        return true;
      }
    }
  } catch {
    // Isolate throwing DOM getters/stubs.
  }
  return false;
}

function isEventFromEditable(e: KeyboardEvent, doc: Document): boolean {
  try {
    if (isEditableNodeWithAria(e.target)) return true;
    if (typeof e.composedPath === 'function') {
      const path = e.composedPath();
      if (Array.isArray(path) && isEditableNodeWithAria(path[0])) return true;
    }
  } catch {
    // Ignore composedPath failures on minimal stubs.
  }
  try {
    if (isEditableNodeWithAria(doc.activeElement)) return true;
  } catch {
    // Ignore activeElement getter failures on minimal stubs.
  }
  return false;
}

/** True when Clean View is active via `html.aw-clean`, `body.aw-clean`, or `.aw-ui.aw-clean`. */
export function isLivingExploreCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore classList failures on minimal stubs.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector failures on minimal DOM stubs.
    }
  }
  return false;
}

function isModalOrCleanViewActive(doc: Document): boolean {
  if (hasOpenModalDialog(doc)) return true;
  if (isLivingExploreCleanViewActive(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on minimal DOM stubs.
    }
  }
  return false;
}

/** Guards `Alt+Shift+L` (Explore Modes drawer toggle) against IME, repeat, inputs, modals & `.aw-clean`. */
export function shouldIgnoreExploreModesHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (e.code !== 'KeyL') return true;
  if (isEventFromEditable(e, doc)) return true;
  if (isModalOrCleanViewActive(doc)) return true;
  return false;
}

/** Guards capture-phase `Escape` against IME, repeat, modifiers, inputs, open modals & Clean View (#2707). */
export function shouldCloseExploreModesOnEscape(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return false;
  if (e.code !== 'Escape') return false;
  if (isEventFromEditable(e, doc)) return false;
  if (isModalOrCleanViewActive(doc)) return false;
  return true;
}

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
      style.textContent = EXPLORE_MODES_CSS;
      doc.head.appendChild(style);
    }
  } catch {
    // Ignore style injection failures on minimal stubs.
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
      // Ignore style cleanup failures on minimal stubs.
    }
  };
}

function readRequestedFlags(app: App, win?: Window): Set<string> {
  const search = typeof win?.location?.search === 'string' ? win.location.search : '';
  const requested = new Set<string>(parseFlags(search));
  if (Array.isArray(app?.address?.flags)) {
    for (const f of app.address.flags) {
      if (typeof f === 'string' && f.trim()) requested.add(f.trim().toLowerCase());
    }
  }
  return requested;
}

interface DrawerDom {
  readonly root: HTMLElement;
  readonly trigger: HTMLButtonElement;
  readonly drawer: HTMLElement;
  readonly applyGroupFilter: (group: SpectacleGroupId) => void;
  readonly setHabitatSummary: (summary: LivingExploreHabitatSummary) => void;
  readonly setCopyStatus: (msg: string) => void;
  readonly remove: () => void;
}

function mountDrawer(
  doc: Document,
  presetPacks: readonly ExploreModePreset[],
  footerPreset: ExploreModePreset | null,
  categories: readonly ExploreModeCategory[],
  plan: LivingExplorePlan,
  requested: ReadonlySet<string>,
  totalCount: number,
  initialHabitat: LivingExploreHabitatSummary,
  onToggle: () => void,
  onSelectPreset: (presetId: string) => void,
  onSelectTheme: (themeId: SpectacleThemeId) => void,
  onToggleFlag: (flagName: string) => void,
  onSelectGroup: (group: SpectacleGroupId) => void,
  onToggleGroup: () => void,
  onCopyUrl: () => void,
): DrawerDom | null {
  if (!doc?.body || typeof doc.createElement !== 'function') return null;
  try {
    const releaseStyle = acquireStyle(doc);
    const root = doc.createElement('div');
    root.className = WRAP_CLASS;
    root.dataset.panel = 'living-explore';

    const activeCount = plan.activeNames.length;
    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = `${WRAP_CLASS}__trigger`;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', DRAWER_ID);
    trigger.setAttribute('aria-keyshortcuts', 'Alt+Shift+L');
    trigger.textContent = `Explore Modes · ${activeCount}/${totalCount}`;

    const drawer = doc.createElement('div');
    drawer.id = DRAWER_ID;
    drawer.className = `${WRAP_CLASS}__drawer`;
    drawer.setAttribute('role', 'region');
    drawer.setAttribute('aria-label', 'Explore Modes');
    drawer.hidden = true;

    const headerRow = doc.createElement('div');
    headerRow.className = `${WRAP_CLASS}__header-row`;
    const meta = doc.createElement('div');
    meta.className = `${WRAP_CLASS}__meta`;
    meta.dataset.livingHabitat = initialHabitat.summaryLabel;
    const formatMeta = (hab: LivingExploreHabitatSummary): string =>
      `Living Explore (${activeCount}/${totalCount} active · ${LIVING_EXPLORE_DEFAULT_SPECTACLES.length} spectacles · ${hab.summaryLabel} · Shift+F for all flags)`;
    meta.textContent = formatMeta(initialHabitat);

    const removers: Array<() => void> = [];

    const copyBtn = doc.createElement('button') as HTMLButtonElement;
    copyBtn.type = 'button';
    copyBtn.className = `${WRAP_CLASS}__copy-btn`;
    copyBtn.dataset.action = 'copy-living-explore-url';
    copyBtn.setAttribute('aria-label', 'Copy Living Explore URL');
    copyBtn.textContent = 'Copy Link';
    const onCopyClick = () => onCopyUrl();
    copyBtn.addEventListener('click', onCopyClick);
    removers.push(() => copyBtn.removeEventListener('click', onCopyClick));

    headerRow.appendChild(meta);
    headerRow.appendChild(copyBtn);
    drawer.appendChild(headerRow);

    const copyStatus = doc.createElement('div');
    copyStatus.className = `${WRAP_CLASS}__copy-status`;
    copyStatus.dataset.livingCopyStatus = 'true';
    copyStatus.setAttribute('role', 'status');
    copyStatus.setAttribute('aria-live', 'polite');
    drawer.appendChild(copyStatus);

    const themeSection = doc.createElement('section');
    themeSection.className = `${WRAP_CLASS}__section`;
    themeSection.dataset.section = 'spectacle-themes';
    const themeHeading = doc.createElement('h3');
    themeHeading.className = `${WRAP_CLASS}__section-title`;
    themeHeading.textContent = 'Spectacle Themes';
    themeSection.appendChild(themeHeading);

    const themeBar = doc.createElement('div');
    themeBar.className = `${WRAP_CLASS}__theme-bar`;
    themeBar.setAttribute('role', 'group');
    themeBar.setAttribute('aria-label', 'Curated Living Explore spectacle themes');
    for (const theme of SPECTACLE_THEMES) {
      const btn = doc.createElement('button') as HTMLButtonElement;
      btn.type = 'button';
      btn.className = `${WRAP_CLASS}__theme-pill`;
      btn.dataset.spectacleTheme = theme.id;
      btn.title = theme.summary;
      btn.textContent = theme.label;
      const onClick = () => onSelectTheme(theme.id);
      btn.addEventListener('click', onClick);
      removers.push(() => btn.removeEventListener('click', onClick));
      themeBar.appendChild(btn);
    }
    themeSection.appendChild(themeBar);
    drawer.appendChild(themeSection);

    const filterBar = doc.createElement('div');
    filterBar.className = `${WRAP_CLASS}__filter-bar`;
    filterBar.dataset.section = 'spectacle-filter';
    filterBar.setAttribute('role', 'group');
    filterBar.setAttribute('aria-label', 'Filter spectacles by category');

    const groupButtons = new Map<SpectacleGroupId, HTMLButtonElement>();
    for (const groupDef of SPECTACLE_GROUP_FILTERS) {
      const pill = doc.createElement('button') as HTMLButtonElement;
      pill.type = 'button';
      pill.className = `${WRAP_CLASS}__filter-pill`;
      pill.dataset.spectacleGroup = groupDef.id;
      pill.setAttribute('aria-pressed', groupDef.id === 'all' ? 'true' : 'false');
      pill.textContent = groupDef.label;
      const onClick = () => onSelectGroup(groupDef.id);
      pill.addEventListener('click', onClick);
      removers.push(() => pill.removeEventListener('click', onClick));
      groupButtons.set(groupDef.id, pill);
      filterBar.appendChild(pill);
    }
    drawer.appendChild(filterBar);

    const filterMeta = doc.createElement('div');
    filterMeta.className = `${WRAP_CLASS}__filter-meta`;
    const filterStatus = doc.createElement('span');
    filterStatus.dataset.spectacleStatus = 'true';
    filterStatus.setAttribute('role', 'status');
    filterStatus.setAttribute('aria-live', 'polite');
    filterStatus.textContent = `All categories · ${LIVING_EXPLORE_DEFAULT_SPECTACLES.length} spectacles`;
    const groupToggleBtn = doc.createElement('button') as HTMLButtonElement;
    groupToggleBtn.type = 'button';
    groupToggleBtn.className = `${WRAP_CLASS}__group-toggle`;
    groupToggleBtn.dataset.action = 'toggle-group';
    groupToggleBtn.hidden = true;
    groupToggleBtn.textContent = 'Toggle Group';
    const onGroupToggleClick = () => onToggleGroup();
    groupToggleBtn.addEventListener('click', onGroupToggleClick);
    removers.push(() => groupToggleBtn.removeEventListener('click', onGroupToggleClick));
    filterMeta.appendChild(filterStatus);
    filterMeta.appendChild(groupToggleBtn);
    drawer.appendChild(filterMeta);

    let packSection: HTMLElement | null = null;
    if (presetPacks.length > 0) {
      packSection = doc.createElement('section');
      packSection.className = `${WRAP_CLASS}__section`;
      packSection.dataset.section = 'preset-packs';

      const packHeading = doc.createElement('h3');
      packHeading.className = `${WRAP_CLASS}__section-title`;
      packHeading.textContent = 'Preset Packs';
      packSection.appendChild(packHeading);

      for (const preset of presetPacks) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = `${WRAP_CLASS}__item ${WRAP_CLASS}__item--preset`;
        btn.dataset.preset = preset.id;

        const title = doc.createElement('span');
        title.className = `${WRAP_CLASS}__item-title`;
        title.textContent = preset.label;

        const desc = doc.createElement('span');
        desc.className = `${WRAP_CLASS}__item-desc`;
        desc.textContent = preset.summary;

        btn.appendChild(title);
        btn.appendChild(desc);

        const onClick = () => onSelectPreset(preset.id);
        btn.addEventListener('click', onClick);
        removers.push(() => btn.removeEventListener('click', onClick));
        packSection.appendChild(btn);
      }

      drawer.appendChild(packSection);
    }

    const sectionRecords: Array<{
      readonly section: HTMLElement;
      readonly items: ReadonlyArray<{
        readonly btn: HTMLElement;
        readonly flag: string;
        readonly group?: Exclude<SpectacleGroupId, 'all'>;
        readonly active: boolean;
      }>;
    }> = [];

    for (const category of categories) {
      const section = doc.createElement('section');
      section.className = `${WRAP_CLASS}__section`;
      section.dataset.category = category.id;

      const heading = doc.createElement('h3');
      heading.className = `${WRAP_CLASS}__section-title`;
      heading.textContent = category.label;
      section.appendChild(heading);

      const catItems: Array<{
        readonly btn: HTMLElement;
        readonly flag: string;
        readonly group?: Exclude<SpectacleGroupId, 'all'>;
        readonly active: boolean;
      }> = [];

      for (const item of category.items) {
        const isActive = isExploreModuleActive(item.flag, plan, requested);
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = `${WRAP_CLASS}__item`;
        btn.setAttribute('role', 'switch');
        btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
        btn.dataset.flag = item.flag;
        if (item.spectacleGroup) {
          btn.dataset.spectacleGroupItem = item.spectacleGroup;
        }

        const row = doc.createElement('span');
        row.className = `${WRAP_CLASS}__item-row`;

        const title = doc.createElement('span');
        title.className = `${WRAP_CLASS}__item-title`;
        title.textContent = item.label;

        const badge = doc.createElement('span');
        badge.className = isActive
          ? `${WRAP_CLASS}__badge ${WRAP_CLASS}__badge--on`
          : `${WRAP_CLASS}__badge`;
        badge.textContent = isActive ? 'ON' : 'OFF';

        row.appendChild(title);
        row.appendChild(badge);

        const desc = doc.createElement('span');
        desc.className = `${WRAP_CLASS}__item-desc`;
        desc.textContent = item.summary;

        btn.appendChild(row);
        btn.appendChild(desc);

        const onClick = () => onToggleFlag(item.flag);
        btn.addEventListener('click', onClick);
        removers.push(() => btn.removeEventListener('click', onClick));
        section.appendChild(btn);
        catItems.push({ btn, flag: item.flag, group: item.spectacleGroup, active: isActive });
      }

      sectionRecords.push({ section, items: catItems });
      drawer.appendChild(section);
    }

    let footerBtn: HTMLButtonElement | null = null;
    if (footerPreset) {
      footerBtn = doc.createElement('button') as HTMLButtonElement;
      footerBtn.type = 'button';
      footerBtn.className = `${WRAP_CLASS}__item ${WRAP_CLASS}__item--footer`;
      footerBtn.dataset.preset = footerPreset.id;

      const title = doc.createElement('span');
      title.className = `${WRAP_CLASS}__item-title`;
      title.textContent = footerPreset.label;

      const desc = doc.createElement('span');
      desc.className = `${WRAP_CLASS}__item-desc`;
      desc.textContent = footerPreset.summary;

      footerBtn.appendChild(title);
      footerBtn.appendChild(desc);

      const onClick = () => onSelectPreset(footerPreset.id);
      footerBtn.addEventListener('click', onClick);
      removers.push(() => footerBtn?.removeEventListener('click', onClick));
      drawer.appendChild(footerBtn);
    }

    const applyGroupFilter = (group: SpectacleGroupId): void => {
      for (const [id, pill] of groupButtons.entries()) {
        pill.setAttribute('aria-pressed', id === group ? 'true' : 'false');
      }
      if (packSection) packSection.hidden = group !== 'all';
      themeSection.hidden = group !== 'all';
      if (footerBtn) footerBtn.hidden = group !== 'all';

      let matched = 0;
      let matchedActive = 0;
      for (const rec of sectionRecords) {
        let visibleInSection = 0;
        for (const entry of rec.items) {
          const show = group === 'all' || entry.group === group;
          entry.btn.hidden = !show;
          if (show) {
            visibleInSection += 1;
            matched += 1;
            if (entry.active) matchedActive += 1;
          }
        }
        rec.section.hidden = visibleInSection === 0;
      }

      if (group === 'all') {
        filterStatus.textContent = `All categories · ${LIVING_EXPLORE_DEFAULT_SPECTACLES.length} spectacles`;
        groupToggleBtn.hidden = true;
      } else {
        const label = SPECTACLE_GROUP_FILTERS.find((g) => g.id === group)?.label ?? group;
        filterStatus.textContent = `${label}: ${matchedActive}/${matched} ON`;
        groupToggleBtn.hidden = matched === 0;
        groupToggleBtn.textContent = matchedActive === matched ? 'Mute Group' : 'Enable Group';
      }
    };

    const onTriggerClick = () => onToggle();
    const onKeyStop = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      if (
        ke.code === 'Escape' ||
        (!ke.altKey && !ke.shiftKey && !ke.ctrlKey && !ke.metaKey && ke.code === 'KeyH') ||
        (ke.altKey && ke.shiftKey && !ke.ctrlKey && !ke.metaKey && ke.code === 'KeyL')
      ) {
        return;
      }
      ev.stopPropagation();
    };
    trigger.addEventListener('click', onTriggerClick);
    root.addEventListener('keydown', onKeyStop);

    root.appendChild(trigger);
    root.appendChild(drawer);
    doc.body.appendChild(root);

    return {
      root,
      trigger,
      drawer,
      applyGroupFilter,
      setHabitatSummary(summary: LivingExploreHabitatSummary) {
        meta.dataset.livingHabitat = summary.summaryLabel;
        meta.textContent = formatMeta(summary);
      },
      setCopyStatus(msg: string) {
        copyStatus.textContent = msg;
      },
      remove() {
        safeCall(() => trigger.removeEventListener('click', onTriggerClick));
        safeCall(() => root.removeEventListener('keydown', onKeyStop));
        for (const fn of removers) safeCall(fn);
        groupButtons.clear();
        safeCall(() => root.remove());
        safeCall(releaseStyle);
      },
    };
  } catch {
    return null;
  }
}

/** Attaches the Living Explore v2 Categorized Explore Modes drawer cleanly to `app`. */
export function attachLivingExploreDrawer(
  app: App,
  plan: LivingExplorePlan,
  opts: AttachLivingExploreOptions = {},
): LivingExploreController {
  const safeOpts: AttachLivingExploreOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const registeredFlags = safeOpts.registeredFlags ?? discoverSiblingFlags();
  const presets = safeOpts.presets ?? EXPLORE_MODE_PRESETS;
  const presetPacks = safeOpts.presets
    ? safeOpts.presets.filter((p) => p.id !== BARE_MINIMAL_PRESET.id)
    : EXPLORE_PRESET_PACKS;
  const footerPreset = presets.find((p) => p.id === BARE_MINIMAL_PRESET.id) ?? null;
  const categories = resolveVisibleExploreCategories(registeredFlags);
  const requested = readRequestedFlags(app, win);
  const totalCount = LIVING_EXPLORE_FLAGS.length;

  let stopped = false;
  let open = false;
  let activeGroup: SpectacleGroupId = 'all';
  let habitatSummary: LivingExploreHabitatSummary = classifyLivingExploreHabitat(app?.spec);
  let dom: DrawerDom | null = null;

  function broadcast(): void {
    if (dom) {
      dom.drawer.hidden = !open;
      dom.trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    if (doc) {
      emitEvent(doc, {
        active: !stopped,
        open,
        activeCount: plan.activeNames.length,
        totalCount,
        activeNames: plan.activeNames,
        disabledNames: plan.disabledNames,
        missingNames: plan.missingNames,
      });
    }
  }

  function setOpen(next: boolean): void {
    if (stopped) return;
    open = Boolean(next);
    broadcast();
  }

  function setActiveGroup(group: SpectacleGroupId): void {
    if (stopped) return;
    if (!SPECTACLE_GROUP_FILTERS.some((g) => g.id === group)) return;
    activeGroup = group;
    dom?.applyGroupFilter(group);
  }

  function navigateToFlags(nextFlags: readonly string[]): string {
    const url = buildFlagHubUrl(
      app,
      nextFlags,
      win?.location
        ? {
            pathname: win.location.pathname ?? '/',
            search: win.location.search ?? '',
            hash: win.location.hash ?? '',
          }
        : undefined,
    );
    if (typeof safeOpts.navigate === 'function') {
      safeCall(() => safeOpts.navigate?.(url));
    } else if (
      win?.location &&
      'assign' in win.location &&
      typeof win.location.assign === 'function'
    ) {
      safeCall(() => win.location.assign(url));
    }
    return url;
  }

  function selectPreset(presetId: string): string | null {
    if (stopped) return null;
    const preset = presets.find((p) => p.id === presetId);
    if (!preset) return null;
    const targetFlags = resolvePresetFlags(preset, registeredFlags);
    safeCall(() => obs.event('living-explore.mode', { preset: preset.id }));
    return navigateToFlags(targetFlags);
  }

  function selectTheme(themeId: SpectacleThemeId): string | null {
    if (stopped) return null;
    if (!SPECTACLE_THEMES.some((t) => t.id === themeId)) return null;
    const nextFlags = buildSpectacleThemeFlags(requested, themeId);
    safeCall(() => obs.event('living-explore.theme', { theme: themeId }));
    return navigateToFlags(nextFlags);
  }

  async function copyShareUrl(): Promise<boolean> {
    if (stopped) return false;
    const rel = buildFlagHubUrl(
      app,
      Array.from(requested),
      win?.location
        ? {
            pathname: win.location.pathname ?? '/',
            search: win.location.search ?? '',
            hash: win.location.hash ?? '',
          }
        : undefined,
    );
    const parseSafeOrigin = (raw: unknown): string => {
      if (typeof raw !== 'string') return 'https://arcward.app';
      const trimmed = raw.trim();
      for (let i = 0; i < trimmed.length; i++) {
        const code = trimmed.charCodeAt(i);
        if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return 'https://arcward.app';
      }
      try {
        const parsed = new URL(trimmed);
        if (
          (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
          parsed.origin &&
          parsed.origin !== 'null'
        ) {
          return parsed.origin;
        }
      } catch {
        // Fall back to canonical https://arcward.app origin.
      }
      return 'https://arcward.app';
    };
    const origin = parseSafeOrigin(win?.location?.origin);
    const fullUrl =
      rel.startsWith('http://') || rel.startsWith('https://') ? rel : `${origin}${rel}`;

    let ok = false;
    try {
      if (typeof safeOpts.copyText === 'function') {
        await safeOpts.copyText(fullUrl);
        ok = true;
      } else if (typeof win?.navigator?.clipboard?.writeText === 'function') {
        await win.navigator.clipboard.writeText(fullUrl);
        ok = true;
      } else if (doc?.body && typeof doc.createElement === 'function') {
        const ta = doc.createElement('textarea');
        ta.value = fullUrl;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        doc.body.appendChild(ta);
        try {
          ta.select?.();
          ok = typeof doc.execCommand === 'function' ? Boolean(doc.execCommand('copy')) : false;
        } finally {
          ta.remove?.();
        }
      }
    } catch {
      ok = false;
    }

    if (stopped) return false;
    dom?.setCopyStatus(
      ok ? 'Copied Living Explore link.' : 'Copy blocked — copy URL from address bar.',
    );
    safeCall(() => obs.event('living-explore.copy_url', { ok }));
    return ok;
  }

  function toggleFlag(flagName: string): string | null {
    if (stopped || !flagName) return null;
    const currentlyActive = isExploreModuleActive(flagName, plan, requested);
    const nextFlags = buildToggledLivingExploreFlags(requested, flagName, currentlyActive);
    safeCall(() =>
      obs.event('living-explore.toggle', { flag: flagName, enabled: !currentlyActive }),
    );
    return navigateToFlags(nextFlags);
  }

  function toggleActiveGroup(): string | null {
    if (stopped || activeGroup === 'all') return null;
    const groupItems = categories.flatMap((cat) =>
      cat.items.filter((item) => item.spectacleGroup === activeGroup),
    );
    if (groupItems.length === 0) return null;
    const allOn = groupItems.every((item) => isExploreModuleActive(item.flag, plan, requested));
    const nextFlags = buildToggledSpectacleGroupFlags(
      requested,
      groupItems.map((item) => item.flag),
      !allOn,
    );
    safeCall(() =>
      obs.event('living-explore.group_toggle', { group: activeGroup, enabled: !allOn }),
    );
    return navigateToFlags(nextFlags);
  }

  if (doc) {
    dom = mountDrawer(
      doc,
      presetPacks,
      footerPreset,
      categories,
      plan,
      requested,
      totalCount,
      habitatSummary,
      () => setOpen(!open),
      (id) => {
        selectPreset(id);
      },
      (themeId) => {
        selectTheme(themeId);
      },
      (flagName) => {
        toggleFlag(flagName);
      },
      (group) => {
        setActiveGroup(group);
      },
      () => {
        toggleActiveGroup();
      },
      () => {
        void copyShareUrl();
      },
    );
    dom?.applyGroupFilter(activeGroup);
  }

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (open && shouldCloseExploreModesOnEscape(ev, doc)) {
      ev.preventDefault();
      setOpen(false);
      safeCall(() => dom?.trigger.focus?.());
      return;
    }
    if (shouldIgnoreExploreModesHotkey(ev, doc)) return;
    ev.preventDefault();
    setOpen(!open);
  };
  // Register in capture phase so Escape closes Explore Modes before boot-time `capture.ts` calls
  // preventDefault(), while checking `!hasOpenModalDialog(doc)` so any modal dialog above closes first.
  win?.addEventListener('keydown', onKeyDown as EventListener, true);
  const offRing = app?.onRingChange?.((next) => {
    if (stopped) return;
    habitatSummary = classifyLivingExploreHabitat(next?.spec ?? app?.spec);
    dom?.setHabitatSummary(habitatSummary);
  });

  safeCall(() =>
    obs.event('living-explore.attach', {
      activeCount: plan.activeNames.length,
      missingCount: plan.missingNames.length,
    }),
  );
  broadcast();

  return {
    get open() {
      return open;
    },
    get activeGroup() {
      return activeGroup;
    },
    plan,
    setOpen,
    setActiveGroup,
    selectPreset,
    selectTheme,
    toggleFlag,
    toggleActiveGroup,
    copyShareUrl,
    getHabitatSummary() {
      return habitatSummary;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      open = false;
      safeCall(() => offRing?.());
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener, true));
      safeCall(() => dom?.remove());
      dom = null;
      if (doc) {
        emitEvent(doc, {
          active: false,
          open: false,
          activeCount: 0,
          totalCount,
          activeNames: [],
          disabledNames: [],
          missingNames: [],
        });
      }
    },
  };
}
