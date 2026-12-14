// Typed message protocol between the page thread and the dedicated multiplayer Web Worker
// (`apps/web/src/workers/net.ts`), covering:
//   - `lp:*`  live-presence WebSockets + 44 B PosePacket binary decode/encode
//   - `av:*`  remote avatar interpolation & direct `net -> render` packed Float32Array / SAB feed
//   - `sw:*`  shared-world HTTP polling & JSON op-log sync
//   - `se:*`  shared-edits HTTP polling, JSON parsing & optimistic delta sync
import type { RingKey, RingPos } from '@arcward/core';
import type { ReconnectBackoffConfig } from '@arcward/transport';
import type { AvatarBridgeItem } from '../avatars/render-bridge.ts';
import type {
  SharedEditDeltaEventDetail,
  SharedEditOpInput,
  SharedEditOverlayEntry,
  SharedEditsStatus,
} from '../shared-edits/types.ts';
import type {
  SharedWorldOpKind,
  SharedWorldOpRecord,
  SharedWorldOpSubmission,
  SharedWorldRegionHandoffEvent,
  SharedWorldRejectionKind,
  SharedWorldSyncStatus,
} from '../shared-world/types.ts';
import type {
  LivePresenceStatus,
  LivePresenceVisibility,
  LocalExplorerSample,
  RemoteExplorerActor,
} from './client.ts';
import type { WsChannelKind } from './ws-telemetry.ts';

export interface NetLivePresenceInitConfig {
  readonly ringKey: string;
  readonly circumferenceM: number;
  readonly sharedMode: boolean;
  readonly origin?: string;
  readonly localEntityId?: number;
  readonly initialVisibility?: LivePresenceVisibility;
  readonly initialHideAgents?: boolean;
  readonly borderMarginM?: number;
  readonly stalePeerMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly idleThresholdMs?: number;
  readonly pingIntervalMs?: number;
  readonly pingTimeoutMs?: number;
  readonly reconnectBackoff?: ReconnectBackoffConfig;
  readonly maxConnectFailures?: number;
  readonly linkWindowSize?: number;
}

export interface NetSharedWorldInitConfig {
  readonly origin?: string;
  readonly ringKey?: string;
  readonly circumferenceM?: number;
  readonly generator?: string;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly sharedMode?: boolean;
  readonly allowOnUntouched?: boolean;
  readonly hideAgents?: boolean;
  readonly pollIntervalMs?: number;
  readonly pageLimit?: number;
  readonly maxPagesPerPull?: number;
  readonly maxPendingOps?: number;
  readonly maxAttempts?: number;
  readonly baseBackoffMs?: number;
  readonly maxTrackedCursors?: number;
  readonly eagerHandoffSync?: boolean;
  readonly online?: boolean;
}

export interface NetSharedEditsInitConfig {
  readonly origin?: string;
  readonly ringKey?: string;
  readonly ringSpecHeader?: string;
  readonly circumferenceM?: number;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly generator?: string;
  readonly authorId?: string;
  readonly sharedMode?: boolean;
  readonly allowOnUntouched?: boolean;
  readonly hideAgents?: boolean;
  readonly pollIntervalMs?: number;
  readonly maxPendingOps?: number;
  readonly maxAttempts?: number;
  readonly baseBackoffMs?: number;
  readonly online?: boolean;
}

export type NetWorkerInMessage =
  // ─── Live Presence (WebSockets + 44 B binary PosePacket) ───────────────────
  | { readonly type: 'lp:init'; readonly id: number; readonly config: NetLivePresenceInitConfig }
  | { readonly type: 'lp:tick'; readonly id: number; readonly sample?: LocalExplorerSample | null }
  | {
      readonly type: 'lp:setVisibility';
      readonly id: number;
      readonly visibility: LivePresenceVisibility;
    }
  | { readonly type: 'lp:setHideAgents'; readonly id: number; readonly hide: boolean }
  | {
      readonly type: 'lp:setRing';
      readonly id: number;
      readonly ringKey: string;
      readonly circumferenceM: number;
    }
  | { readonly type: 'lp:wakeup'; readonly id: number }
  | { readonly type: 'lp:offline'; readonly id: number }
  | { readonly type: 'lp:stop'; readonly id: number }
  // ─── Avatars (Worker-side WebAvatarInterpolator -> Render Worker Port) ─────
  | {
      readonly type: 'av:attach';
      readonly id: number;
      readonly port: MessagePort;
      readonly ringKey: RingKey;
      readonly circumferenceM: number;
      readonly visible: boolean;
      readonly hideAgents: boolean;
      readonly reducedMotion: boolean;
      readonly tickMs: number;
      readonly useSab?: boolean;
    }
  | {
      readonly type: 'av:setRing';
      readonly id: number;
      readonly ringKey: RingKey | null;
      readonly circumferenceM: number;
    }
  | {
      readonly type: 'av:setState';
      readonly id: number;
      readonly visible?: boolean;
      readonly hideAgents?: boolean;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'av:ingest';
      readonly id: number;
      readonly avatars: readonly AvatarBridgeItem[];
      readonly nowS?: number;
    }
  | { readonly type: 'av:flush'; readonly id: number; readonly nowS?: number }
  | { readonly type: 'av:clear'; readonly id: number }
  | { readonly type: 'av:visibility'; readonly id: number; readonly hidden: boolean }
  | { readonly type: 'av:detach'; readonly id: number }
  // ─── Shared World HTTP Polling & Op-Log Sync ───────────────────────────────
  | { readonly type: 'sw:init'; readonly id: number; readonly config: NetSharedWorldInitConfig }
  | { readonly type: 'sw:start'; readonly id: number }
  | { readonly type: 'sw:stop'; readonly id: number }
  | {
      readonly type: 'sw:setRing';
      readonly id: number;
      readonly ringKey: string;
      readonly circumferenceM: number;
      readonly sharedMode?: boolean;
      readonly meta?: {
        readonly generator?: string;
        readonly ends?: 'rim' | 'caps';
        readonly bands?: number;
      };
    }
  | { readonly type: 'sw:setPosition'; readonly id: number; readonly pos: RingPos }
  | { readonly type: 'sw:setHideAgents'; readonly id: number; readonly hide: boolean }
  | { readonly type: 'sw:enqueueOp'; readonly id: number; readonly op: SharedWorldOpSubmission }
  | {
      readonly type: 'sw:syncNow';
      readonly id: number;
      readonly reqId: number;
      readonly pos?: RingPos | null;
    }
  | { readonly type: 'sw:flushQueue'; readonly id: number; readonly reqId: number }
  | {
      readonly type: 'sw:pullRegion';
      readonly id: number;
      readonly reqId: number;
      readonly rs: number;
      readonly ru: number;
      readonly kindFilter?: SharedWorldOpKind;
    }
  | { readonly type: 'sw:visibility'; readonly id: number; readonly hidden: boolean }
  | { readonly type: 'sw:online'; readonly id: number; readonly online: boolean }
  // ─── Shared Edits HTTP Polling & Delta Sync ────────────────────────────────
  | { readonly type: 'se:init'; readonly id: number; readonly config: NetSharedEditsInitConfig }
  | { readonly type: 'se:start'; readonly id: number }
  | { readonly type: 'se:stop'; readonly id: number }
  | {
      readonly type: 'se:setRing';
      readonly id: number;
      readonly ringKey: string;
      readonly ringSpecHeader?: string;
      readonly circumferenceM: number;
      readonly sharedMode?: boolean;
      readonly meta?: {
        readonly ends?: 'rim' | 'caps';
        readonly bands?: number;
        readonly generator?: string;
      };
    }
  | { readonly type: 'se:setPosition'; readonly id: number; readonly pos: RingPos }
  | { readonly type: 'se:setHideAgents'; readonly id: number; readonly hide: boolean }
  | {
      readonly type: 'se:submitOp';
      readonly id: number;
      readonly input: SharedEditOpInput;
      readonly clientOpId: string;
      readonly createdAt: number;
    }
  | { readonly type: 'se:undoLast'; readonly id: number; readonly pendingOnly?: boolean }
  | {
      readonly type: 'se:rollbackAuthor';
      readonly id: number;
      readonly reqId: number;
      readonly authorId?: string;
    }
  | {
      readonly type: 'se:syncNow';
      readonly id: number;
      readonly reqId: number;
      readonly pos?: RingPos | null;
    }
  | { readonly type: 'se:flushQueue'; readonly id: number; readonly reqId: number }
  | {
      readonly type: 'se:pullChunk';
      readonly id: number;
      readonly reqId: number;
      readonly coord: import('../shared-world/region-refresh.ts').EditTarget;
    }
  | { readonly type: 'se:visibility'; readonly id: number; readonly hidden: boolean }
  | { readonly type: 'se:online'; readonly id: number; readonly online: boolean };

export type NetWorkerOutMessage =
  | {
      readonly type: 'lp:shard';
      readonly id: number;
      readonly event: import('../shared-world/region-refresh.ts').ShardEvent;
    }
  // ─── Live Presence -> Main ─────────────────────────────────────────────────
  | { readonly type: 'lp:status'; readonly id: number; readonly status: LivePresenceStatus }
  | {
      readonly type: 'lp:actors';
      readonly id: number;
      readonly ringKey: string;
      readonly hideAgents: boolean;
      readonly actors: readonly RemoteExplorerActor[];
      /** True when the net worker already fed these poses directly to the Render Worker. */
      readonly fedDirectToRender: boolean;
    }
  | {
      readonly type: 'lp:wsError';
      readonly id: number;
      readonly channel: WsChannelKind;
      readonly code: number;
      readonly wasClean: boolean;
      readonly retries: number;
    }
  // ─── Avatars -> Main ───────────────────────────────────────────────────────
  | {
      readonly type: 'av:status';
      readonly id: number;
      readonly visible: boolean;
      readonly hideAgents: boolean;
      readonly trackedCount: number;
      readonly renderedCount: number;
      readonly transportMode: 'sab' | 'transferable';
    }
  // ─── Shared World -> Main ──────────────────────────────────────────────────
  | {
      readonly type: 'sw:status';
      readonly id: number;
      readonly status: SharedWorldSyncStatus;
      readonly cursors: readonly (readonly [string, number])[];
    }
  | { readonly type: 'sw:op'; readonly id: number; readonly op: SharedWorldOpRecord }
  | {
      readonly type: 'sw:ack';
      readonly id: number;
      readonly ringKey: string;
      readonly op: SharedWorldOpSubmission;
      readonly duplicate: boolean;
    }
  | {
      readonly type: 'sw:rejected';
      readonly id: number;
      readonly op: SharedWorldOpSubmission;
      readonly status: number;
      readonly reason: string;
      readonly kind?: SharedWorldRejectionKind;
    }
  | {
      readonly type: 'sw:handoff';
      readonly id: number;
      readonly event: SharedWorldRegionHandoffEvent;
    }
  | {
      readonly type: 'sw:reply';
      readonly id: number;
      readonly reqId: number;
      readonly result: unknown;
    }
  // ─── Shared Edits -> Main ──────────────────────────────────────────────────
  | {
      readonly type: 'se:status';
      readonly id: number;
      readonly status: SharedEditsStatus;
      readonly activeOps: readonly SharedEditOverlayEntry[];
    }
  | {
      readonly type: 'se:delta';
      readonly id: number;
      readonly detail: SharedEditDeltaEventDetail;
      readonly activeOps: readonly SharedEditOverlayEntry[];
    }
  | {
      readonly type: 'se:reply';
      readonly id: number;
      readonly reqId: number;
      readonly result: unknown;
    };
