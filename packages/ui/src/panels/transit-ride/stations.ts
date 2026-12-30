import { h } from '../../dom.ts';
import {
  formatTransitDistanceKm,
  UI_TRANSIT_SEGMENT_STATE_LABELS,
  UI_TRANSIT_STATION_KIND_LABELS,
  type UiTransitStation,
} from './types.ts';

export type StationFilter = 'all' | 'unlocked' | 'hubs';

export function createStationRenderer(onSelect: (id: string) => void) {
  let stationKey = '';
  return function renderStations(
    list: HTMLElement,
    stations: readonly UiTransitStation[],
    filter: StationFilter,
    selectedId: string | null,
  ): void {
    const visible = stations.filter((s) => {
      if (filter === 'unlocked') return s.unlocked;
      if (filter === 'hubs') return s.kind === 'rim-terminal' || s.kind === 'surface-hub';
      return true;
    });

    // Keep focused buttons in place when only the route or ride telemetry changes.
    const key = JSON.stringify([
      filter,
      selectedId,
      visible.map((s) => [
        s.id,
        s.name,
        s.unlocked,
        s.kind,
        s.direction,
        formatTransitDistanceKm(s.distanceKm),
        s.segmentState,
      ]),
    ]);
    if (key === stationKey) return;
    stationKey = key;
    list.replaceChildren();
    for (const s of visible) {
      const isSelected = selectedId === s.id;
      const statusText = s.unlocked ? 'Unlocked' : 'Locked';
      const dirText = s.direction === 'spinward' ? 'Spinward' : 'Anti-Spinward';
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-transit-station-btn',
          'data-station-id': s.id,
          'aria-pressed': isSelected ? 'true' : 'false',
        },
        h(
          'div',
          { class: 'aw-transit-station-top' },
          h('span', undefined, s.name),
          h('span', undefined, statusText),
        ),
        h(
          'div',
          { class: 'aw-transit-station-meta' },
          h('span', undefined, UI_TRANSIT_STATION_KIND_LABELS[s.kind]),
          h('span', undefined, dirText),
          h('span', undefined, formatTransitDistanceKm(s.distanceKm)),
          h('span', undefined, UI_TRANSIT_SEGMENT_STATE_LABELS[s.segmentState]),
        ),
      );
      btn.addEventListener('click', () => onSelect(s.id));
      list.appendChild(h('div', { class: 'aw-transit-station-row' }, btn));
    }
  };
}
