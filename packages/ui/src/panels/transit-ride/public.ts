// Public exports for packages/ui/src/panels/transit-ride (#1495, #2049).
export { mountTransitRidePanel, type TransitRidePanelHandle } from './panel.ts';
export { renderTransitRouteSvg } from './svg.ts';
export {
  clampShadowFlickerHz,
  formatTransitDistanceKm,
  formatTransitDurationS,
  normalizeTransitRideDetail,
  TRANSIT_RIDE_ACTION_EVENT,
  TRANSIT_RIDE_EVENT,
  TRANSIT_RIDE_READY_EVENT,
  TRANSIT_UI_FLAG,
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
  UI_TRANSIT_PHASE_LABELS,
  UI_TRANSIT_SEGMENT_STATE_LABELS,
  UI_TRANSIT_SEGMENT_STATES,
  UI_TRANSIT_STATION_KIND_LABELS,
  UI_TRANSIT_STATION_KINDS,
  type UiTransitActiveRide,
  type UiTransitDirection,
  type UiTransitRidePhase,
  type UiTransitRoutePreview,
  type UiTransitSegmentState,
  type UiTransitStation,
  type UiTransitStationKind,
  WCAG_MAX_SHADOW_FLICKER_HZ,
} from './types.ts';
