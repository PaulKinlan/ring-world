// Public exports for packages/worldgen/src/faults (#4934, idea G5 ring-repairs).
export {
  classifyFaultScale,
  describeRingFaults,
  FAULT_COMMUNITY_MIN_WORK,
  FAULT_PARTY_MIN_WORK,
  type FaultReachabilityResult,
  MAX_RING_FAULTS,
  RING_REPAIRS_FLAG,
  type RingFaultDetail,
  type RingFaultScale,
  ringFaults,
  verifyFaultSiteReachable,
} from './index.ts';
