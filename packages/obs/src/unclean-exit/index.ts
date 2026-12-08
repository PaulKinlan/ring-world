export {
  DEFAULT_STALE_MS,
  HEARTBEAT_MS,
  type LockLike,
  MARKER_PREFIX,
  parseMarker,
  type UncleanExitMarker,
  type UncleanExitMemory,
  type UncleanExitOptions,
  watchUncleanExit,
  writeHeartbeatMarker,
} from './watch.ts';
