// Public exports for client-side SK5 sidekick hand-off & take-back (`#4879`).
export {
  createSidekickHandoffController,
  type HandoffDocumentTarget,
  type HandoffEventTarget,
  type SidekickHandoffController,
} from './controller.ts';
export { dedupeAndOrderReplayOps, formatSidekickHandoffReport } from './report.ts';
export {
  type BeaconLike,
  createHttpHandoffTransport,
  type FetchLike,
  type HttpHandoffTransportOptions,
} from './transport.ts';
export type {
  AckTransportResult,
  HandoffControllerConfig,
  HandoffOutcome,
  HandoffRequestPayload,
  HandoffSimBridge,
  HandoffTransport,
  HandoffTransportCallOptions,
  HandoffTransportResult,
  HandoffTriggerReason,
  LeaseStorageLike,
  SidekickHandoffReport,
  SidekickLease,
  SidekickLeaseHolder,
  SidekickOwnerAuth,
  SidekickRecordedOp,
  SidekickResolvedSnapshot,
  SidekickRunnerMode,
  SidekickStopReason,
  SidekickWorldScope,
  StatusTransportResult,
  TakeBackOutcome,
  TakeBackTransportResult,
} from './types.ts';
export {
  base64ToArrayBuffer,
  bytesToBase64,
  decodeAckResponse,
  decodeHandoffResponse,
  decodeStatusResponse,
  decodeTakeBackResponse,
  encodeHandoffRequestBody,
  exportAreaEditsForTasks,
  packAreaEditsBinary,
  unpackAreaEditsBinary,
} from './wire.ts';
