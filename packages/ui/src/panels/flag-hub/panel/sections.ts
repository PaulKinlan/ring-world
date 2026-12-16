// Rebuilds the Flag Explorer preset, milestone, workbench and controls sections (#1414).
import { h } from '../../../dom.ts';
import { formatShortcut } from '../../../key-labels.ts';
import {
  FLAG_HUB_MILESTONES,
  type FlagHubControlEntry,
  type FlagHubEntry,
  type FlagHubPreset,
  type FlagHubWorkbench,
  sanitizeWorkbenchHref,
} from '../types.ts';

export interface FlagHubChipRef {
  btn: HTMLButtonElement;
  badge: HTMLElement;
  entry: FlagHubEntry;
}

export interface FlagHubControlRef {
  row: HTMLElement;
  badge: HTMLElement;
  entry: FlagHubControlEntry;
}

export interface FlagHubSectionsArgs {
  readonly doc: Document;
  readonly presetSection: HTMLElement | null;
  readonly milestonesSection: HTMLElement | null;
  readonly workbenchSection: HTMLElement | null;
  readonly controlsSection: HTMLElement | null;
  readonly presetButtons: Map<string, HTMLButtonElement>;
  readonly chipButtons: Map<string, FlagHubChipRef>;
  readonly controlRows: Map<string, FlagHubControlRef>;
  readonly presets: readonly FlagHubPreset[];
  readonly entries: readonly FlagHubEntry[];
  readonly workbenches: readonly FlagHubWorkbench[];
  readonly controls: readonly FlagHubControlEntry[];
  readonly onPresetClick: (preset: FlagHubPreset) => void;
  readonly onChipClick: (entry: FlagHubEntry) => void;
}

/** Clears and rebuilds every catalog-driven section; click handlers read live state through the callbacks. */
export function rebuildFlagHubSections(args: FlagHubSectionsArgs): void {
  const {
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
    onPresetClick,
    onChipClick,
  } = args;
  if (!presetSection || !milestonesSection || !workbenchSection) return;
  presetSection.textContent = '';
  milestonesSection.textContent = '';
  workbenchSection.textContent = '';
  if (controlsSection) controlsSection.textContent = '';
  presetButtons.clear();
  chipButtons.clear();
  controlRows.clear();

  for (const preset of presets) {
    const btn = h('button', {
      type: 'button',
      class: 'aw-flaghub-preset',
      'data-flaghub-preset': preset.id,
      'aria-pressed': 'false',
    }) as HTMLButtonElement;
    const nameEl = h('span', { class: 'aw-flaghub-preset-name' }, preset.label);
    const descEl = h('span', { class: 'aw-flaghub-preset-desc' }, preset.summary);
    btn.append(nameEl, descEl);
    btn.addEventListener('click', () => onPresetClick(preset));
    presetButtons.set(preset.id, btn);
    presetSection.appendChild(btn);
  }

  for (const milestone of FLAG_HUB_MILESTONES) {
    const groupEntries = entries.filter((e) => e.milestone === milestone.id);
    if (groupEntries.length === 0) continue;
    const groupEl = h('section', {
      class: 'aw-flaghub-group',
      'data-flaghub-milestone': milestone.id,
    });
    const headEl = h('div', { class: 'aw-flaghub-group-head' });
    headEl.append(
      h('h3', { class: 'aw-flaghub-group-title' }, milestone.label),
      h('span', { class: 'aw-flaghub-group-summary' }, milestone.summary),
    );
    const chipsWrap = h('div', {
      class: 'aw-flaghub-chips',
      role: 'group',
      'aria-label': milestone.label,
    });

    for (const entry of groupEntries) {
      const btn = h('button', {
        type: 'button',
        class: 'aw-flaghub-chip',
        'data-flaghub-flag': entry.id,
        'aria-pressed': 'false',
      }) as HTMLButtonElement;
      const topRow = h('div', { class: 'aw-flaghub-chip-top' });
      const titleEl = h('span', { class: 'aw-flaghub-chip-name' }, entry.label);
      const badgeEl = h('span', { class: 'aw-flaghub-chip-state' }, 'Off');
      topRow.append(titleEl, badgeEl);
      const descEl = h('span', { class: 'aw-flaghub-chip-desc' }, entry.description);
      btn.append(topRow, descEl);
      btn.addEventListener('click', () => onChipClick(entry));
      chipButtons.set(entry.id, { btn, badge: badgeEl, entry });
      chipsWrap.appendChild(btn);
    }

    groupEl.append(headEl, chipsWrap);
    milestonesSection.appendChild(groupEl);
  }

  for (const wb of workbenches) {
    const safeHref = sanitizeWorkbenchHref(wb.href);
    if (!safeHref) continue;
    const link = h('a', {
      class: 'aw-flaghub-wb',
      'data-flaghub-wb': wb.id,
      href: safeHref,
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    const topRow = h('div', { class: 'aw-flaghub-wb-top' });
    topRow.append(
      h('span', { class: 'aw-flaghub-wb-name' }, wb.label),
      h('span', { class: 'aw-flaghub-wb-pkg' }, `${wb.pkg} \u2197`),
    );
    link.append(topRow, h('span', { class: 'aw-flaghub-wb-desc' }, wb.summary));
    workbenchSection.appendChild(link);
  }

  if (controlsSection) {
    for (const ctrl of controls) {
      const row = h('div', {
        class: 'aw-flaghub-ctrl',
        role: 'listitem',
        'data-flaghub-control': ctrl.id,
        'data-control-kind': ctrl.flag ? 'flag' : 'core',
        'data-active': ctrl.flag ? 'false' : 'true',
      });
      const topRow = h('div', { class: 'aw-flaghub-ctrl-top' });
      const kbdEl = h(
        'kbd',
        { class: 'aw-flaghub-kbd' },
        formatShortcut(ctrl.keys, { nav: doc.defaultView?.navigator }),
      );
      const badgeEl = h(
        'span',
        { class: 'aw-flaghub-ctrl-badge' },
        ctrl.flag ? `Flag: ${ctrl.flag}` : 'Core',
      );
      topRow.append(kbdEl, badgeEl);
      const actionEl = h('span', { class: 'aw-flaghub-ctrl-action' }, ctrl.action);
      const descEl = h('span', { class: 'aw-flaghub-ctrl-desc' }, ctrl.summary);
      row.append(topRow, actionEl, descEl);
      controlRows.set(ctrl.id, { row, badge: badgeEl, entry: ctrl });
      controlsSection.appendChild(row);
    }
  }
}
