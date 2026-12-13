// Pure departures-board view model (`web-world-screen-transit-board`, #4900, design 44):
// Turns station metadata, the live transit runtime snapshot (`TransitRidePanelDetail`), and the
// corridor timetable (`sampleWebTransitTimetableInto`) into readable departure rows and exact
// `TransitRideActionDetail` payloads. Generated station data only — never player free text.
import type { RingSpec } from '@arcward/core';
import {
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
  UI_TRANSIT_STATION_KIND_LABELS,
  type UiTransitDirection,
  type UiTransitStation,
} from '@arcward/ui';
import type { TransitStation } from '@arcward/worldgen';
import {
  createWebTransitTimetableSample,
  defaultRelayStageForSpec,
  resolveStationLineClass,
  sampleWebTransitTimetableInto,
  type WebTransitBoardingPhase,
  type WebTransitLineClass,
  type WebTransitRelayStage,
} from '../../transit/relay-bridge.ts';
import { formatStationName } from '../../transit/station-name.ts';

/** Most destination rows shown on one station departures board. */
export const MAX_BOARD_ROWS = 6;

export type DepartureRowStatus = 'on-time' | 'degraded' | 'broken' | 'undiscovered';

export interface TransitDepartureRow {
  readonly fromId: string;
  readonly toId: string;
  readonly destinationName: string;
  readonly direction: UiTransitDirection;
  readonly directionLabel: string;
  readonly lineLabel: string;
  readonly distanceText: string;
  readonly departsInS: number;
  readonly departsText: string;
  readonly rideText: string;
  readonly status: DepartureRowStatus;
  readonly statusLabel: string;
  readonly boardable: boolean;
}

export interface TransitBoardViewModel {
  readonly stationId: string;
  readonly stationName: string;
  readonly stationKindLabel: string;
  readonly lineClass: WebTransitLineClass;
  readonly lineClassLabel: string;
  readonly relayStage: WebTransitRelayStage;
  readonly boardingPhase: WebTransitBoardingPhase;
  readonly doorsOpen: boolean;
  readonly nextDepartureText: string;
  readonly activeRideNotice: string | null;
  readonly rows: readonly TransitDepartureRow[];
}

const timetableScratch = createWebTransitTimetableSample();

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out.trim();
}

/** Formats countdown seconds for a departure row ("Boarding now", "in 43 s", "in 2m 05s"). */
export function formatDepartureEta(etaS: number, doorsOpen: boolean): string {
  if (doorsOpen) return 'Boarding now';
  if (!Number.isFinite(etaS) || etaS <= 0) return 'Boarding now';
  const totalS = Math.max(1, Math.ceil(etaS));
  if (totalS < 60) return `in ${totalS} s`;
  const mins = Math.floor(totalS / 60);
  const secs = totalS % 60;
  return `in ${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function formatRideDuration(rideS: number): string {
  if (!Number.isFinite(rideS) || rideS <= 0) return '—';
  const s = Math.max(1, Math.round(rideS));
  return `${s} s`;
}

export function formatDistanceKm(km: number): string {
  if (!Number.isFinite(km) || km < 0) return '—';
  if (km < 1) return `${Math.max(1, Math.round(km * 1000))} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km)} km`;
}

function resolveRowStatus(st: UiTransitStation): {
  readonly status: DepartureRowStatus;
  readonly label: string;
} {
  if (!st.unlocked) return { status: 'undiscovered', label: 'Undiscovered' };
  if (st.segmentState === 'broken' || st.brokenHops > 0) {
    return { status: 'broken', label: 'Line broken' };
  }
  if (st.segmentState === 'degraded') return { status: 'degraded', label: 'Degraded' };
  return { status: 'on-time', label: 'On time' };
}

function statusSortRank(status: DepartureRowStatus): number {
  if (status === 'on-time') return 0;
  if (status === 'degraded') return 1;
  if (status === 'broken') return 2;
  return 3;
}

/**
 * Builds the pure departures-board snapshot for one station in view.
 * Reads live station routes from `detail` (published by `apps/web/src/transit`) and live corridor
 * timetable cadence from `sampleWebTransitTimetableInto`.
 */
export function buildTransitBoardViewModel(
  spec: RingSpec,
  station: TransitStation,
  detail: TransitRidePanelDetail | null,
  timeS: number,
  relayStage?: WebTransitRelayStage,
): TransitBoardViewModel {
  const stage = relayStage ?? defaultRelayStageForSpec(spec);
  const lineClass = resolveStationLineClass(station);
  sampleWebTransitTimetableInto(spec, station, stage, lineClass, timeS, timetableScratch);

  const stationName =
    detail?.currentStationId === station.id && detail.currentStationName
      ? stripControlChars(detail.currentStationName)
      : formatStationName(spec, station);

  const stationKindLabel = UI_TRANSIT_STATION_KIND_LABELS[station.kind] ?? 'Station';
  const lineClassLabel = lineClass === 'rim-wall' ? 'Rim Express' : 'Under-Floor Tube';
  const baseEtaS = timetableScratch.nextDepartureEtaS;
  const headwayS = timetableScratch.headwayS;
  const doorsOpen = timetableScratch.doorsOpen;
  const boardingPhase = timetableScratch.boardingPhase;
  const nextDepartureText = formatDepartureEta(baseEtaS, doorsOpen);

  const activeRide = detail?.ride ?? null;
  const activeRideNotice = activeRide
    ? `Ride in progress · ${Math.max(1, Math.ceil(activeRide.remainingS))} s remaining`
    : null;

  const candidates = Array.isArray(detail?.stations)
    ? detail.stations.filter((s) => s && s.id !== station.id)
    : [];

  const decorated = candidates.map((st) => {
    const { status, label } = resolveRowStatus(st);
    return { st, status, statusLabel: label };
  });

  decorated.sort(
    (a, b) =>
      statusSortRank(a.status) - statusSortRank(b.status) ||
      a.st.distanceKm - b.st.distanceKm ||
      a.st.name.localeCompare(b.st.name),
  );

  const rows: TransitDepartureRow[] = decorated.slice(0, MAX_BOARD_ROWS).map((item, idx) => {
    const { st, status, statusLabel } = item;
    // Direction-matched stagger: first spinward and first anti-spinward departures align with
    // the live station platform carriage; subsequent slots step cleanly by headway fractions.
    const slotOffsetS = idx === 0 ? 0 : Math.round((headwayS * idx) / 3);
    const rowDoorsOpen = idx === 0 && doorsOpen && status !== 'broken' && status !== 'undiscovered';
    const departsInS = rowDoorsOpen ? 0 : baseEtaS + slotOffsetS;
    const isRim = st.kind === 'rim-terminal' || station.kind === 'rim-terminal';
    const boardable = !activeRide && st.unlocked && status !== 'broken';

    return {
      fromId: station.id,
      toId: st.id,
      destinationName: stripControlChars(st.name) || st.id,
      direction: st.direction,
      directionLabel: st.direction === 'spinward' ? 'Spinward' : 'Anti-spin',
      lineLabel: isRim ? 'Rim Express' : 'Tube',
      distanceText: formatDistanceKm(st.distanceKm),
      departsInS,
      departsText:
        status === 'broken'
          ? 'Suspended'
          : status === 'undiscovered'
            ? 'Unmapped'
            : formatDepartureEta(departsInS, rowDoorsOpen),
      rideText: formatRideDuration(st.estimatedRideS),
      status,
      statusLabel,
      boardable,
    };
  });

  return {
    stationId: station.id,
    stationName,
    stationKindLabel,
    lineClass,
    lineClassLabel,
    relayStage: stage,
    boardingPhase,
    doorsOpen,
    nextDepartureText,
    activeRideNotice,
    rows,
  };
}

/**
 * Translates picking a row on the board into the exact `TRANSIT_RIDE_ACTION_EVENT` detail expected
 * by `apps/web/src/transit/boot.ts`.
 */
export function buildBoardActionDetail(
  stationId: string,
  row: TransitDepartureRow,
): TransitRideActionDetail {
  if (row.boardable) {
    return {
      action: 'board-route',
      fromId: stationId,
      toId: row.toId,
      direction: row.direction,
    };
  }
  return {
    action: 'select-station',
    stationId: row.toId,
  };
}

/** Stable text signature so the view only repaints HTML-in-canvas when visible text changes. */
export function snapshotSignature(vm: TransitBoardViewModel): string {
  const rowSig = vm.rows
    .map(
      (r) =>
        `${r.toId}|${r.destinationName}|${r.direction}|${r.departsText}|${r.rideText}|${r.status}|${r.boardable ? '1' : '0'}`,
    )
    .join(';');
  return `${vm.stationId}|${vm.stationName}|${vm.nextDepartureText}|${vm.boardingPhase}|${vm.activeRideNotice ?? ''}|${rowSig}`;
}
