// Public surface of `apps/web/src/world-screens/transit-board` (#4900, design 44).
export {
  type ActiveTransitBoard,
  createWorldScreenTransitBoardController,
  type TransitBoardPassTarget,
  type TransitBoardScreenDesc,
  type TransitBoardViewState,
  type WorldScreenTransitBoardController,
  type WorldScreenTransitBoardOptions,
} from './controller.ts';
export {
  buildBoardActionDetail,
  buildTransitBoardViewModel,
  type DepartureRowStatus,
  formatDepartureEta,
  formatDistanceKm,
  formatRideDuration,
  MAX_BOARD_ROWS,
  snapshotSignature,
  type TransitBoardViewModel,
  type TransitDepartureRow,
} from './model.ts';
export {
  buildTransitBoardRay,
  type CanvasRectLike,
  computeTransitBoardPose,
  MAX_TRANSIT_BOARDS,
  selectVisibleStations,
  stationAnchorPos,
  TRANSIT_BOARD_CENTER_HEIGHT_M,
  TRANSIT_BOARD_HEIGHT_M,
  TRANSIT_BOARD_INTERACT_RADIUS_M,
  TRANSIT_BOARD_PLATFORM_OFFSET_M,
  TRANSIT_BOARD_VISIBLE_RADIUS_M,
  TRANSIT_BOARD_WIDTH_M,
  type TransitBoardPlacement,
  type VisibleTransitStation,
} from './pose.ts';
export {
  acquireTransitBoardStyles,
  type CreateTransitBoardViewOptions,
  createTransitBoardView,
  TRANSIT_BOARD_CSS,
  TRANSIT_BOARD_HEIGHT_PX,
  TRANSIT_BOARD_STYLE_ID,
  TRANSIT_BOARD_WIDTH_PX,
  type TransitBoardView,
} from './view.ts';
