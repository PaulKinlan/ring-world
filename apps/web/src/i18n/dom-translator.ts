// Additive DOM Options Language picker & live UI label translator (`#5261`, design 63).
// Touches zero `packages/ui/**` files: injects the Language selector inside mounted Options
// dialogs via DOM hooks, snapshots original English text in a `Map<Element, string>`, refreshes
// visible UI via `textContent` only (never `innerHTML`), and restores originals completely on `stop()`.
import {
  LOCALE_LABELS,
  type LocalePreference,
  type MessageKey,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  tForLocale,
} from '@arcward/ui';

export const I18N_PICKER_STYLE_ID = 'aw-i18n-picker-style';
export const I18N_LANGUAGE_ROW_ATTR = 'data-aw-i18n-row';
export const I18N_LOCALE_SELECT_ID = 'aw-i18n-locale-select';
export const I18N_LOCALE_SELECT_TESTID = 'ui-i18n-locale-select';

export const I18N_PICKER_CSS = `
.aw-ui .aw-opt-select,
dialog.aw-opt-dialog .aw-opt-select {
  min-width: 148px;
  min-height: 36px;
  padding-block: 6px;
  padding-inline: 12px;
  border: 1px solid var(--aw-control-line, rgba(255, 255, 255, 0.28));
  border-radius: 999px;
  background: #1b2437;
  color: #f4f7fc;
  font: 600 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  cursor: pointer;
}
.aw-ui .aw-opt-select:focus-visible,
dialog.aw-opt-dialog .aw-opt-select:focus-visible {
  outline: 2px solid var(--aw-accent, #ffc872);
  outline-offset: 2px;
}
html.aw-clean [${I18N_LANGUAGE_ROW_ATTR}],
body.aw-clean [${I18N_LANGUAGE_ROW_ATTR}],
.aw-clean [${I18N_LANGUAGE_ROW_ATTR}],
body:has(.aw-ui.aw-clean) [${I18N_LANGUAGE_ROW_ATTR}] {
  display: none;
}
@media (forced-colors: active) {
  .aw-ui .aw-opt-select,
  dialog.aw-opt-dialog .aw-opt-select {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-ui .aw-opt-select:focus-visible,
  dialog.aw-opt-dialog .aw-opt-select:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

const ENGLISH_LABEL_TO_KEY: Readonly<Record<string, MessageKey>> = {
  // Options trigger & modal
  Options: 'options.title',
  'Options & Settings': 'options.title',
  'Graphics & Display': 'options.graphics',
  Graphics: 'options.graphics',
  'Graphics quality': 'options.quality',
  Low: 'options.qualityLow',
  'Low (lighter)': 'options.qualityLow',
  Medium: 'options.qualityMedium',
  High: 'options.qualityHigh',
  Audio: 'options.audio',
  'Mute All Audio': 'options.audioMute',
  'Mute audio': 'options.audioMute',
  'Master Volume': 'options.audioVolume',
  'Master volume': 'options.audioVolume',
  'Reduced Motion': 'options.reducedMotion',
  'High Contrast': 'options.highContrast',
  'Controls & Flight': 'controls.title',
  Close: 'hud.close',
  'Close (Esc)': 'hud.close',
  Reset: 'hud.reset',

  // Help & Controls modal
  Help: 'help.title',
  'Help & Controls': 'help.title',
  'Shortcuts, movement, and tools': 'help.subtitle',
  'Walk, Run & Jump': 'help.movement',
  Movement: 'help.movement',
  Camera: 'help.camera',
  Shortcuts: 'help.shortcuts',
  'Controls Quick-Reference Guide': 'controls.title',
  Controls: 'controls.title',
  Move: 'controls.moveForward',
  'Move forward': 'controls.moveForward',
  'Move back': 'controls.moveBack',
  'Strafe left': 'controls.moveLeft',
  'Strafe right': 'controls.moveRight',
  'Jump / Ascend': 'controls.jumpAscend',
  'Crouch / Descend': 'controls.crouchDescend',
  'Sprint / Boost': 'controls.sprintBoost',
  'Sprint / Run': 'controls.sprintBoost',
  'Walk / Fly': 'controls.toggleFlight',
  'Toggle flight': 'controls.toggleFlight',

  // Mode HUD
  Walk: 'hud.walk',
  Fly: 'hud.fly',
  Tools: 'hud.tools',
};

const TRANSLATABLE_SELECTORS = [
  '.aw-opt-trigger span:last-child',
  '.aw-help-trigger span:last-child',
  'h2.aw-opt-title',
  '.aw-opt-section-title',
  '.aw-opt-label',
  '.aw-opt-close',
  '.aw-opt-reset',
  'button[data-opt-quality], button[data-quality-preset], button[data-quality]',
  'h2.aw-help-title',
  '.aw-help-sub',
  '.aw-help-section-title',
  '.aw-help-label',
  '.aw-help-close',
  '.aw-cg-title',
  '.aw-cg-close',
  '.aw-p-mode button[data-aw-kind="choice"]',
].join(', ');

const styleRefCounts = new WeakMap<Document, { node: HTMLStyleElement; refs: number }>();

function acquirePickerStyle(doc: Document): boolean {
  if (typeof doc.createElement !== 'function' || !doc.head) return false;
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return true;
  }
  const style = doc.createElement('style');
  style.id = I18N_PICKER_STYLE_ID;
  style.textContent = I18N_PICKER_CSS;
  doc.head.appendChild(style);
  styleRefCounts.set(doc, { node: style, refs: 1 });
  return true;
}

function releasePickerStyle(doc: Document): void {
  const existing = styleRefCounts.get(doc);
  if (!existing) return;
  existing.refs -= 1;
  if (existing.refs <= 0) {
    styleRefCounts.delete(doc);
    try {
      existing.node.remove();
    } catch {
      // Ignore already detached style node.
    }
  }
}

function setTextIfDifferent(el: Element, value: string): void {
  if (el.textContent !== value) el.textContent = value;
}

export interface DomI18nBridgeOptions {
  readonly doc: Document;
  readonly getState: () => {
    readonly preference: LocalePreference;
    readonly locale: SupportedLocale;
  };
  readonly onSelectPreference: (preference: LocalePreference) => void;
}

export interface DomI18nBridge {
  refresh: () => void;
  stop: () => void;
}

/**
 * Mounts an event-driven Options Language selector and live label translator on `doc`
 * using `Map<Element, string>`-snapshotted English originals so switching or `stop()` restores cleanly.
 */
export function createDomI18nBridge(opts: DomI18nBridgeOptions): DomI18nBridge {
  const { doc, getState, onSelectPreference } = opts;
  const hasDom = typeof doc.querySelectorAll === 'function' && Boolean(doc.body);
  if (!hasDom) {
    return { refresh: () => {}, stop: () => {} };
  }

  let stopped = false;
  const styleHeld = acquirePickerStyle(doc);
  const originals = new Map<Element, string>();
  const rows = new Set<HTMLElement>();
  const cleanups: Array<() => void> = [];
  let flushQueued = false;

  const ensurePickerRow = (section: Element): HTMLElement | null => {
    const existing = section.querySelector<HTMLElement>(`[${I18N_LANGUAGE_ROW_ATTR}="1"]`);
    if (existing) {
      rows.add(existing);
      return existing;
    }
    if (typeof doc.createElement !== 'function') return null;

    const row = doc.createElement('div');
    row.className = 'aw-opt-row';
    row.setAttribute(I18N_LANGUAGE_ROW_ATTR, '1');

    const label = doc.createElement('label');
    label.className = 'aw-opt-label';
    label.setAttribute('for', I18N_LOCALE_SELECT_ID);

    const select = doc.createElement('select');
    select.id = I18N_LOCALE_SELECT_ID;
    select.className = 'aw-opt-select';
    select.setAttribute('data-testid', I18N_LOCALE_SELECT_TESTID);

    const autoOpt = doc.createElement('option');
    autoOpt.value = 'auto';
    select.appendChild(autoOpt);

    for (const loc of SUPPORTED_LOCALES) {
      const opt = doc.createElement('option');
      opt.value = loc;
      opt.textContent = LOCALE_LABELS[loc];
      select.appendChild(opt);
    }

    const onChange = (): void => {
      if (stopped) return;
      onSelectPreference(select.value as LocalePreference);
    };
    select.addEventListener('change', onChange);
    cleanups.push(() => select.removeEventListener('change', onChange));

    row.appendChild(label);
    row.appendChild(select);
    section.appendChild(row);
    rows.add(row);
    return row;
  };

  const syncPickerRows = (preference: LocalePreference, locale: SupportedLocale): void => {
    const targetSections = doc.querySelectorAll(
      'dialog.aw-opt-dialog section[data-opt-section="graphics"], #aw-options-drawer-dialog section[data-opt-section="graphics"]',
    );
    const labelText = tForLocale(locale, 'options.language');
    const autoText = tForLocale(locale, 'options.languageAuto');

    for (const section of targetSections) {
      const row = ensurePickerRow(section);
      if (!row) continue;
      const label = row.querySelector('label');
      const select = row.querySelector('select');
      if (label) setTextIfDifferent(label, labelText);
      if (select) {
        select.setAttribute('aria-label', labelText);
        const autoOpt = select.querySelector<HTMLOptionElement>('option[value="auto"]');
        if (autoOpt) setTextIfDifferent(autoOpt, autoText);
        if (select.value !== preference) select.value = preference;
      }
    }
  };

  const translateLabels = (locale: SupportedLocale): void => {
    const nodes = doc.querySelectorAll(TRANSLATABLE_SELECTORS);
    for (const el of nodes) {
      if (el.closest?.(`[${I18N_LANGUAGE_ROW_ATTR}]`)) continue;
      let original = originals.get(el);
      if (original === undefined) {
        const current = (el.textContent ?? '').trim();
        if (!Object.hasOwn(ENGLISH_LABEL_TO_KEY, current)) continue;
        original = current;
        originals.set(el, original);
      }
      const key = ENGLISH_LABEL_TO_KEY[original];
      if (!key) continue;
      const next = locale === 'en' ? original : tForLocale(locale, key);
      setTextIfDifferent(el, next);
    }
  };

  const refresh = (): void => {
    if (stopped) return;
    const { preference, locale } = getState();
    syncPickerRows(preference, locale);
    translateLabels(locale);
  };

  let observer: MutationObserver | null = null;
  if (typeof MutationObserver === 'function' && doc.body) {
    observer = new MutationObserver(() => {
      if (stopped || flushQueued) return;
      flushQueued = true;
      queueMicrotask(() => {
        flushQueued = false;
        refresh();
      });
    });
    observer.observe(doc.body, { childList: true, subtree: true });
  }

  refresh();

  return {
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      observer?.disconnect();
      observer = null;
      for (const fn of cleanups) fn();
      cleanups.length = 0;

      for (const [el, original] of originals) {
        setTextIfDifferent(el, original);
      }
      originals.clear();

      for (const row of rows) {
        try {
          row.remove();
        } catch {
          // Ignore already detached nodes.
        }
      }
      rows.clear();
      if (styleHeld) releasePickerStyle(doc);
    },
  };
}
