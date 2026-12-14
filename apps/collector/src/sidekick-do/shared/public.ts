export {
  adaptRecordedOpToSharedEdit,
  buildSidekickSharedEditClientOpId,
  deriveSidekickAgentAuthorId,
  validateSharedLeaseAuthority,
} from './adapter.ts';
export {
  createSidekickSharedShardEndpoint,
  rollbackSidekickAuthorEdits,
  type SidekickSharedEndpointOptions,
  type SubmitSidekickSharedJobOptions,
  submitSidekickSharedJobOps,
} from './bridge.ts';
export {
  INTERNAL_AGENT_EDIT_PATH,
  SHARED_EDIT_BURST_LIMIT,
  SHARED_EDIT_HOURLY_AGENT_LIMIT,
  SHARED_EDIT_REFILL_PER_S,
  type SidekickSharedBrushMeta,
  type SidekickSharedEditBroadcastEvent,
  type SidekickSharedEditDispatchResult,
  type SidekickSharedEditEnvelope,
  type SidekickSharedEditRejectionCode,
  type SidekickSharedJobStepResult,
  type SidekickSharedLeaseContext,
} from './types.ts';
