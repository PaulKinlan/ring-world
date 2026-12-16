// Shared-world authority audit & repeatable two-client proof for the Sill Weir water house
// (`#6500`, `docs/tasks/water-house-shared-proof.md`, Refs #6487, design 55).
// Performs ZERO production network writes and leaves `/w/` strictly gated (`NO-GO`) until the
// prerequisite collector and web-adapter issues (#6766, #6767, #6768) land.
import { parseAddress } from '@arcward/address';
import {
  absS,
  floorMod,
  fromAbsS,
  type RingFaultId,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { checkSiteProximity } from '@arcward/sim';
import { describeRingFaults, ringContext } from '@arcward/worldgen';
import { jsonHeadersWithRingSpec, sharedWorldRing } from '../shared-world/ring-spec-header.ts';
import { regionCoordForPos } from '../shared-world/types.ts';
import {
  computeWaterHouseProximity,
  isWaterHouseEligibleEnv,
  WATER_HOUSE_DOOR_OFFSET_S,
  WATER_HOUSE_FAULT_ID,
} from './water-house.ts';

type SharedVerdict = 'GO' | 'NO-GO';

interface ProtocolGapRecord {
  readonly id: string;
  readonly area: 'collector' | 'web' | 'protocol';
  readonly summary: string;
  readonly evidence: string;
  readonly prerequisiteIssue: string;
}

interface WaterHouseSharedAuditReport {
  readonly verdict: SharedVerdict;
  readonly gatedOnSharedPaths: boolean;
  readonly blockingReason: string;
  readonly prerequisiteIssues: readonly string[];
  readonly existingLocalWritePath: string;
  readonly existingCollectorPath: string;
  readonly targetSharedContract: string;
  readonly gaps: readonly ProtocolGapRecord[];
}

export const WATER_HOUSE_SHARED_AUDIT: WaterHouseSharedAuditReport = {
  verdict: 'NO-GO',
  gatedOnSharedPaths: true,
  blockingReason:
    'Collector ring-repairs routes omit terrainVersion=2/x-arcward-ring-spec verification, clientOpId idempotency, step/threshold validation, shared-world membership/spectator auth, multi-isolate progress sync, and a web shared-world repair client bridge.',
  prerequisiteIssues: ['#6766', '#6767', '#6768'],
  existingLocalWritePath:
    'attachRingRepairs -> createRingRepairsController -> localStorage(arcward.ring-repairs.v1:<ringKey>) + local sim repairArtificialSegment + render setArtificialRepairs/setWaterHouseSite (blocked on /w/)',
  existingCollectorPath:
    'GET /r/:ring/repairs, GET /r/:ring/repairs/events (in-isolate SSE), POST /r/:ring/repairs/:fault/work { amount } (unwired in apps/web)',
  targetSharedContract:
    'Authoritative /_/w/:ringKey/repairs endpoint verified by x-arcward-ring-spec, idempotent clientOpId, contributor/spectator auth, step+threshold checks, durable seq cursor, and web SharedWorldSync reconciliation.',
  gaps: [
    {
      id: 'spec-ringkey-loss',
      area: 'collector',
      summary:
        'resolveRingFaultCatalog drops terrainVersion=2, classAtmosphere, and x-arcward-ring-spec',
      evidence:
        'apps/collector/src/ring-repairs/ring.ts:43 calls ringSpecFromName(parsed.ring, parsed.overrides) without terrainVersion/classAtmosphere or verifyRingSpecHeader, resolving Sill Weir ls-8 to the wrong ringKey.',
      prerequisiteIssue: '#6766',
    },
    {
      id: 'missing-idempotency-key',
      area: 'collector',
      summary: 'POST /r/:ring/repairs/:fault/work rejects clientOpId and double-applies retries',
      evidence:
        'apps/collector/src/ring-repairs/validate.ts:42 accepts only { amount }; network retries increment work_done and ring_repair_work_log twice.',
      prerequisiteIssue: '#6766',
    },
    {
      id: 'missing-threshold-step-validation',
      area: 'collector',
      summary: 'No server validation of doorway threshold, !insideWalls, or circuit step sequence',
      evidence:
        'apps/collector/src/ring-repairs/validate.ts allows any amount in 1..24 to finish ls-8 in one remote request without location/step checks.',
      prerequisiteIssue: '#6766',
    },
    {
      id: 'missing-membership-spectator-auth',
      area: 'collector',
      summary:
        'No shared-world contributor vs unauthorized visitor vs read-only spectator enforcement',
      evidence:
        'apps/collector/src/ring-repairs/route.ts:290 calls resolveServerIdentity, minting anonymous contributor cookies without ACL/spectator checks.',
      prerequisiteIssue: '#6767',
    },
    {
      id: 'single-isolate-sse-and-missing-web-adapter',
      area: 'web',
      summary: 'Isolate-local completion SSE & zero web /w/ repairs client sync adapter',
      evidence:
        'apps/collector/src/ring-repairs/notices.ts:18 uses isolate-local Map without intermediate work sync; apps/web has no /w/ client bridge.',
      prerequisiteIssue: '#6768',
    },
  ],
};

interface LegacySpecMismatchCheck {
  readonly canonicalV2Key: string;
  readonly legacyResolvedKey: string;
  readonly mismatch: boolean;
  readonly specHeaderPresent: boolean;
  readonly headerNameUsed: boolean;
}

/**
 * Reproduces collector `ring.ts:43` spec resolution for `/r/sill-weir?class=small&terrainVersion=2`
 * vs the actual V2 Sill Weir spec to prove Gap 1 deterministically without production writes.
 */
export function probeLegacyRepairSpecMismatch(): LegacySpecMismatchCheck {
  const v2Spec = ringSpecFromName(
    'sill-weir',
    { ringClass: 'small' },
    { terrainVersion: 2, classAtmosphere: true },
  ).spec;
  const canonicalV2Key = ringKey(v2Spec);

  const parsed = parseAddress('/r/sill-weir?class=small&terrainVersion=2');
  if ('error' in parsed) {
    throw new Error(`unexpected parseAddress error: ${parsed.error}`);
  }
  const legacySpec = ringSpecFromName(parsed.ring, parsed.overrides).spec;
  const legacyResolvedKey = ringKey(legacySpec);

  const sharedInfo = sharedWorldRing(v2Spec);
  const headers = jsonHeadersWithRingSpec(sharedInfo?.specHeader);
  return {
    canonicalV2Key,
    legacyResolvedKey,
    mismatch: canonicalV2Key !== legacyResolvedKey,
    specHeaderPresent: Boolean(sharedInfo?.specHeader),
    headerNameUsed: typeof headers['x-arcward-ring-spec'] === 'string',
  };
}

type SharedActorRole = 'contributor' | 'spectator' | 'unauthorized';

interface SharedWorkSubmission {
  readonly ringKey: string;
  readonly specHeader: string;
  readonly faultId: RingFaultId;
  readonly clientOpId: string;
  readonly actorId: string;
  readonly stepIndex: number;
  readonly amount: number;
  readonly playerPos: RingPos;
}

export type SharedWorkAck =
  | {
      readonly ok: true;
      readonly status: 201;
      readonly deduplicated: boolean;
      readonly workDone: number;
      readonly workNeeded: number;
      readonly stepsCompleted: number;
      readonly completed: boolean;
      readonly justCompleted: boolean;
      readonly seq: number;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 403 | 409 | 422;
      readonly code:
        | 'spec_mismatch'
        | 'forbidden_visitor'
        | 'read_only_spectator'
        | 'already_repaired'
        | 'invalid_step'
        | 'too_far_or_inside_walls';
      readonly completed?: boolean;
      readonly seq: number;
    };

interface SharedRepairSnapshot {
  readonly ringKey: string;
  readonly faultId: RingFaultId;
  readonly workDone: number;
  readonly workNeeded: number;
  readonly stepsCompleted: number;
  readonly completed: boolean;
  readonly seq: number;
  readonly skySegmentIndex: number;
  readonly waterHouseInletOpen: boolean;
}

export interface SharedRepairAuthority {
  registerActor(actorId: string, role: SharedActorRole): void;
  submitWork(req: SharedWorkSubmission): SharedWorkAck;
  readSnapshot(ringKey: string, faultId?: RingFaultId): SharedRepairSnapshot;
  isEligibleOnSharedRoute(): boolean;
}

/**
 * In-memory reference contract model enforcing every prerequisite required before `/w/` activation:
 * ring-spec header proof, idempotent `clientOpId`, contributor/spectator ACL, doorway threshold
 * `!insideWalls`, sequential steps, atomic single completion, and monotonic snapshot seq.
 */
export function createSharedRepairAuthority(
  spec: RingSpec,
  faultId: RingFaultId = WATER_HOUSE_FAULT_ID,
): SharedRepairAuthority {
  const expectedRing = sharedWorldRing(spec);
  if (!expectedRing) throw new Error('expected valid sharedWorldRing');
  const expectedKey = expectedRing.ringKey;

  const ctx = ringContext(spec);
  const detail = describeRingFaults(ctx).find((d) => d.fault.id === faultId);
  if (!detail) throw new Error(`fault ${faultId} missing from spec`);
  const fault = detail.fault;
  const sitePos = fault.site.pos;
  const circ = spec.circumferenceM;
  const doorPos = fromAbsS(
    floorMod(absS(sitePos) + WATER_HOUSE_DOOR_OFFSET_S, circ),
    circ,
    sitePos.u,
    sitePos.h,
  );
  const siteMatch = {
    ringKey: expectedKey,
    faultId: fault.id,
    sitePos,
    doorPos,
    siteRadiusM: 40,
    circumferenceM: circ,
  };

  const roles = new Map<string, SharedActorRole>();
  const opResults = new Map<string, SharedWorkAck>();
  let workDone = 0;
  let stepsCompleted = 0;
  let completed = false;
  let seq = 0;

  return {
    registerActor(actorId, role) {
      roles.set(actorId, role);
    },
    isEligibleOnSharedRoute() {
      // Reflects live runtime gate: stays false while WATER_HOUSE_SHARED_AUDIT.verdict === 'NO-GO'.
      return isWaterHouseEligibleEnv({
        flags: ['hero-landmarks', 'ring-repairs'],
        shared: true,
        pathname: `/w/${spec.name}`,
      });
    },
    submitWork(req) {
      const role = roles.get(req.actorId) ?? 'unauthorized';
      if (role === 'unauthorized') {
        return { ok: false, status: 403, code: 'forbidden_visitor', seq };
      }
      if (role === 'spectator') {
        return { ok: false, status: 403, code: 'read_only_spectator', seq };
      }
      if (req.ringKey !== expectedKey || req.specHeader !== expectedRing.specHeader) {
        return { ok: false, status: 400, code: 'spec_mismatch', seq };
      }
      const dedupKey = `${req.actorId}:${req.clientOpId}`;
      const prior = opResults.get(dedupKey);
      if (prior?.ok) {
        return { ...prior, deduplicated: true };
      }
      if (completed) {
        const res: SharedWorkAck = {
          ok: false,
          status: 409,
          code: 'already_repaired',
          completed: true,
          seq,
        };
        opResults.set(dedupKey, res);
        return res;
      }
      const prox = computeWaterHouseProximity(req.playerPos, Math.PI, siteMatch);
      const inRadius = checkSiteProximity(req.playerPos, sitePos, circ, 40).inside;
      if (!inRadius || prox.insideWalls) {
        return { ok: false, status: 422, code: 'too_far_or_inside_walls', seq };
      }
      if (req.stepIndex !== stepsCompleted || req.amount < 1 || req.amount > 4) {
        return { ok: false, status: 422, code: 'invalid_step', seq };
      }

      workDone = Math.min(fault.workNeeded, workDone + req.amount);
      stepsCompleted += 1;
      seq += 1;
      const justCompleted = workDone >= fault.workNeeded;
      if (justCompleted) completed = true;

      const ack: SharedWorkAck = {
        ok: true,
        status: 201,
        deduplicated: false,
        workDone,
        workNeeded: fault.workNeeded,
        stepsCompleted,
        completed,
        justCompleted,
        seq,
      };
      opResults.set(dedupKey, ack);
      return ack;
    },
    readSnapshot(queryRingKey, queryFaultId = fault.id) {
      if (queryRingKey !== expectedKey || queryFaultId !== fault.id) {
        return {
          ringKey: queryRingKey,
          faultId: queryFaultId,
          workDone: 0,
          workNeeded: fault.workNeeded,
          stepsCompleted: 0,
          completed: false,
          seq: 0,
          skySegmentIndex: 8,
          waterHouseInletOpen: false,
        };
      }
      return {
        ringKey: expectedKey,
        faultId: fault.id,
        workDone,
        workNeeded: fault.workNeeded,
        stepsCompleted,
        completed,
        seq,
        skySegmentIndex: 8,
        waterHouseInletOpen: completed,
      };
    },
  };
}

interface SharedProofClientView {
  readonly profileId: string;
  readonly atmospherePref: 'default' | 'atmo-hifi';
  readonly regionCoord: { readonly rs: number; readonly ru: number };
  readonly lastAckLatencyMs: number | null;
  snapshot(): SharedRepairSnapshot;
  contributeNextStep(playerPos: RingPos, clientOpId: string, stepOverride?: number): SharedWorkAck;
  reload(): void;
  moveToRegionOffset(dsM: number): { readonly rs: number; readonly ru: number };
}

export function createSharedProofClient(
  authority: SharedRepairAuthority,
  spec: RingSpec,
  profileId: string,
  atmospherePref: 'default' | 'atmo-hifi',
  initialPos: RingPos,
): SharedProofClientView {
  const shared = sharedWorldRing(spec);
  if (!shared) throw new Error('expected valid ring');
  let pos = initialPos;
  let localSnap = authority.readSnapshot(shared.ringKey);
  let lastAckLatencyMs: number | null = null;

  return {
    profileId,
    atmospherePref,
    get regionCoord() {
      return regionCoordForPos(pos, spec.circumferenceM);
    },
    get lastAckLatencyMs() {
      return lastAckLatencyMs;
    },
    snapshot() {
      return localSnap;
    },
    contributeNextStep(playerPos, clientOpId, stepOverride) {
      const t0 = performance.now();
      const ack = authority.submitWork({
        ringKey: shared.ringKey,
        specHeader: shared.specHeader,
        faultId: WATER_HOUSE_FAULT_ID,
        clientOpId,
        actorId: profileId,
        stepIndex: stepOverride ?? localSnap.stepsCompleted,
        amount: 4,
        playerPos,
      });
      localSnap = authority.readSnapshot(shared.ringKey);
      lastAckLatencyMs = Math.max(0, performance.now() - t0);
      return ack;
    },
    reload() {
      localSnap = authority.readSnapshot(shared.ringKey);
    },
    moveToRegionOffset(dsM) {
      pos = fromAbsS(
        floorMod(absS(initialPos) + dsM, spec.circumferenceM),
        spec.circumferenceM,
        initialPos.u,
        initialPos.h,
      );
      localSnap = authority.readSnapshot(shared.ringKey);
      return regionCoordForPos(pos, spec.circumferenceM);
    },
  };
}
