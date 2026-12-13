// Client-side types for SK5 sidekick hand-off and take-back with replay (Design 39 §7, #4879).
import type {
  RingPos,
  RingSpec,
  SidekickAddress,
  SidekickEvent,
  SidekickSnapshot,
  SidekickState,
  SidekickTask,
} from '@arcward/core';
import type { VolumeBrushOp } from '@arcward/worldgen';

export type SidekickWorldScope = 'private' | 'shared';
export type SidekickLeaseHolder = 'client' | 'server';
export type SidekickRunnerMode = 'client' | 'handing-off' | 'server' | 'taking-back';
export type HandoffTriggerReason = 'manual' | 'visibility_timeout' | 'pagehide';

export interface SidekickOwnerAuth {
  readonly authenticated: boolean;
  readonly ownerId: string | null;
  readonly bearerToken?: string | null;
}

export interface SidekickLease {
  readonly holder: SidekickLeaseHolder;
  readonly version: number;
  readonly ownerId: string;
  readonly updatedAtMs: number;
}

export interface SidekickRecordedOp {
  readonly seq: number;
  readonly tick: number;
  readonly taskId: string;
  readonly commandId: string;
  readonly author: string;
  readonly authorKind: 'agent';
  readonly op: VolumeBrushOp;
  readonly hitFoundation: boolean;
  readonly clampedVoxels: number;
}

export type SidekickStopReason =
  | 'none'
  | 'completed'
  | 'stuck'
  | 'blocked'
  | 'cap_cpu'
  | 'cap_wall'
  | 'revoked'
  | 'expired';

export interface SidekickResolvedSnapshot {
  readonly spec: RingSpec;
  readonly state: SidekickState;
  readonly areaEdits: ArrayBuffer;
  readonly resolvedRefs: Readonly<Record<string, RingPos>>;
}

export interface HandoffRequestPayload {
  readonly worldScope: 'private';
  readonly leaseVersion: number;
  readonly snapshot: SidekickSnapshot;
  readonly resolvedRefs: Readonly<Record<string, RingPos>>;
}

export type HandoffTransportResult =
  | {
      readonly ok: true;
      readonly lease?: SidekickLease;
      readonly active: boolean;
      readonly acceptedTasks: number;
      readonly queuedViaBeacon?: boolean;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly lease?: SidekickLease;
    };

export type StatusTransportResult =
  | {
      readonly ok: true;
      readonly empty: boolean;
      readonly active: boolean;
      readonly lease?: SidekickLease;
      readonly stopReason?: SidekickStopReason;
      readonly pendingTasks?: number;
      readonly completedOps?: number;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
    };

export type TakeBackTransportResult =
  | {
      readonly ok: true;
      readonly lease: SidekickLease;
      readonly stopReason: SidekickStopReason;
      readonly specSeed: string | null;
      readonly state: SidekickState | null;
      readonly ops: readonly SidekickRecordedOp[];
      readonly events: readonly SidekickEvent[];
      readonly finalAreaEdits: ArrayBuffer;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly lease?: SidekickLease;
    };

export type AckTransportResult =
  | { readonly ok: true; readonly purged: boolean; readonly lease?: SidekickLease }
  | { readonly ok: false; readonly status: number; readonly code: string };

export interface HandoffTransportCallOptions {
  readonly bearerToken?: string | null;
  readonly keepalive?: boolean;
  readonly useBeacon?: boolean;
}

export interface HandoffTransport {
  handoff(
    sidekickId: string,
    payload: HandoffRequestPayload,
    opts?: HandoffTransportCallOptions,
  ): Promise<HandoffTransportResult>;
  status(sidekickId: string, opts?: HandoffTransportCallOptions): Promise<StatusTransportResult>;
  takeBack(
    sidekickId: string,
    expectedLeaseVersion: number,
    opts?: HandoffTransportCallOptions,
  ): Promise<TakeBackTransportResult>;
  ack(
    sidekickId: string,
    leaseVersion: number,
    opts?: HandoffTransportCallOptions,
  ): Promise<AckTransportResult>;
}

export interface SidekickHandoffReport {
  readonly summaryLine: string;
  readonly completedTasks: number;
  readonly totalTasks: number;
  readonly opsApplied: number;
  readonly stopReason: SidekickStopReason;
  readonly events: readonly SidekickEvent[];
}

export interface HandoffSimBridge {
  pauseClientRunner(): void;
  resumeClientRunner(
    snapshot: SidekickSnapshot | null,
    replayOps: readonly SidekickRecordedOp[],
  ): Promise<void> | void;
}

export interface LeaseStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type HandoffOutcome =
  | { readonly ok: true; readonly lease: SidekickLease | null; readonly queuedViaBeacon: boolean }
  | {
      readonly ok: false;
      readonly reason:
        | 'opt_in_required'
        | 'owner_auth_required'
        | 'shared_world_unsupported'
        | 'busy'
        | 'empty_queue'
        | 'disposed'
        | 'rejected';
    };

export type TakeBackOutcome =
  | {
      readonly ok: true;
      readonly restored: boolean;
      readonly report: SidekickHandoffReport | null;
      readonly opsApplied: number;
    }
  | { readonly ok: false; readonly reason: string };

export interface HandoffControllerConfig {
  readonly worldScope: SidekickWorldScope;
  readonly optInEnabled: boolean;
  readonly ownerAuth: SidekickOwnerAuth;
  readonly sidekick: SidekickAddress;
  readonly snapshotProvider: () => Promise<SidekickResolvedSnapshot> | SidekickResolvedSnapshot;
  readonly simBridge: HandoffSimBridge;
  readonly transport: HandoffTransport;
  readonly leaseStorage?: LeaseStorageLike | null;
  readonly tabId?: string;
  readonly longHideMs?: number;
  readonly onReport?: (report: SidekickHandoffReport) => void;
  readonly onStateChange?: (mode: SidekickRunnerMode, lease: SidekickLease | null) => void;
  readonly now?: () => number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export type {
  RingPos,
  RingSpec,
  SidekickAddress,
  SidekickEvent,
  SidekickSnapshot,
  SidekickState,
  SidekickTask,
};
