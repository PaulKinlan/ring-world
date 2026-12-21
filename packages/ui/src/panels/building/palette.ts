import { h } from '../../dom.ts';
import {
  BUILDING_PART_KINDS,
  BUILDING_PART_META,
  type BuildingActionDetail,
  type BuildingHudDetail,
  type BuildingPartKind,
} from './types.ts';

export const FINISH_LABELS = ['Original', 'Verdigris', 'Red sandstone'] as const;

export function buildPalette(
  expanded: boolean,
  partBtns: Map<BuildingPartKind, HTMLButtonElement>,
  current: () => BuildingHudDetail | null,
  emitAction: (action: BuildingActionDetail) => void,
) {
  const paletteEl = h('div', {
    class: 'aw-bld-palette',
    role: 'group',
    'aria-label': 'Modular building parts',
  });
  for (const kind of expanded ? BUILDING_PART_KINDS : BUILDING_PART_KINDS.slice(0, 5)) {
    const meta = BUILDING_PART_META[kind];
    const btn = h(
      'button',
      {
        type: 'button',
        class: 'aw-bld-part',
        'data-part': kind,
        'aria-pressed': 'false',
        'aria-label': `${meta.label} (${meta.role})`,
      },
      h('span', undefined, meta.glyph),
    ) as HTMLButtonElement;
    btn.addEventListener('click', () => {
      if (!current()) return;
      emitAction({ action: 'select-part', partKind: kind });
    });
    partBtns.set(kind, btn);
    paletteEl.appendChild(btn);
  }

  const finishBtn = expanded
    ? (h(
        'button',
        { type: 'button', class: 'aw-bld-snap aw-bld-finish' },
        'Finish: Original',
      ) as HTMLButtonElement)
    : null;
  finishBtn?.addEventListener('click', () => {
    const lastDetail = current();
    if (!lastDetail) return;
    emitAction({
      action: 'select-part',
      partKind: lastDetail.selectedPart,
      mat: ((lastDetail.selectedMat ?? 0) + 1) % FINISH_LABELS.length,
    });
  });
  return { paletteEl, finishBtn };
}
