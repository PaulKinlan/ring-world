// @arcward/transport: Typed ports, request/response, the job pool, and shared-memory snapshots with a copy fallback.
// Public entry point. Other packages may import only from here.
export {
  Channel,
  type ChannelOptions,
  REPLY_TYPE,
  type RequestOptions,
  Transfer,
  withTransfer,
} from './channel.ts';
export {
  type JobOutput,
  JobPool,
  type JobPoolOptions,
  type JobPoolStats,
  type ServeJobsOptions,
  serveJobs,
} from './job-pool.ts';
export { CancelledError, listen, type PortLike, RemoteError, TimeoutError } from './port.ts';
export {
  type DecodedPosePacket,
  decodePosePacket,
  encodePosePacket,
  INTEREST_FAR_HZ,
  INTEREST_MID_HZ,
  INTEREST_MID_LIMIT,
  INTEREST_NEAR_HZ,
  INTEREST_NEAR_LIMIT,
  POSE_MAX_VEL_MPS,
  POSE_PACKET_BYTES,
  POSE_PACKET_VERSION,
  POSE_SEND_HZ_CRAFT,
  POSE_SEND_HZ_IDLE,
  POSE_SEND_HZ_WALK,
  POSE_VEL_STEP_MPS,
  type PoseActorKind,
  type PoseEmote,
  type PoseLocomotionMode,
  type PosePacket,
  type PresenceInterestAssignment,
  type PresenceInterestCandidate,
  type PresenceInterestOptions,
  type PresenceInterestTier,
  posePacketFromJson,
  posePacketToJson,
  poseSendIntervalMs,
  poseSendRateHz,
  selectPresenceInterest,
} from './presence-wire.ts';
export {
  createSnapshotBuffer,
  isShared,
  type SnapshotName,
  SnapshotReader,
  type SnapshotReaderOptions,
  SnapshotWriter,
  type SnapshotWriterOptions,
} from './snapshot.ts';
export {
  DEFAULT_WS_MAX_MESSAGE_BYTES,
  DEFAULT_WS_MAX_QUEUED,
  type WebSocketLike,
  WebSocketPort,
  type WebSocketPortOptions,
  WS_READY_CLOSED,
  WS_READY_CLOSING,
  WS_READY_CONNECTING,
  WS_READY_OPEN,
} from './ws-port.ts';
