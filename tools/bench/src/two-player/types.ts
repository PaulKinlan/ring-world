// Shared report, network capture, and CLI types for `@arcward/tool-bench two-player` (#5904).

export type TwoPlayerId = 'a' | 'b';
export type RequestedWriteMode = 'auto' | 'read-only' | 'write';
type WriteSafetyMode = 'read-only' | 'write';

export interface TwoPlayerCliOptions {
  readonly ok: boolean;
  readonly help: boolean;
  readonly error?: string;
  readonly url: string;
  readonly requestedWriteMode: RequestedWriteMode;
  readonly timeoutMs: number;
  readonly poseWaitMs: number;
  readonly pollTimeoutMs: number;
  readonly headless: boolean;
  readonly channel?: string;
  readonly chromeArgs: readonly string[];
  readonly keepWrites: boolean;
  readonly outPath?: string;
}

export interface HealthProbeInfo {
  readonly ok?: boolean;
  readonly env?: string;
  readonly isolation?: string;
  readonly db?: string;
}

export interface WritePolicyDecision {
  readonly ok: boolean;
  readonly isProduction: boolean;
  readonly isLocal: boolean;
  readonly mode: WriteSafetyMode;
  readonly reason: string;
  readonly error?: string;
}

export interface CapturedHttpRequest {
  readonly player: TwoPlayerId;
  readonly method: string;
  readonly url: string;
  readonly resourceType?: string;
  readonly postData?: string | null;
}

export interface CapturedWsConnection {
  readonly player: TwoPlayerId;
  readonly socketId: string;
  readonly url: string;
  readonly sentTexts: readonly string[];
  readonly receivedTexts: readonly string[];
  readonly sentBinaryLengths: readonly number[];
  readonly receivedBinaryLengths: readonly number[];
}

export interface SharedRouteSample {
  readonly player: TwoPlayerId;
  readonly transport: 'http' | 'ws';
  readonly method: string;
  readonly rawRingKey: string;
  readonly ringKey: string;
  readonly routeKind: string;
  readonly url: string;
  readonly shard?: { readonly rs: number; readonly ru: number; readonly readOnly: boolean };
}

export interface ExplorerLocalLeak {
  readonly player: TwoPlayerId;
  readonly source: 'http-url' | 'http-body' | 'ws-url' | 'ws-sent';
  readonly url: string;
  readonly detail: string;
}

export interface ProbeResult {
  readonly status: 'passed' | 'failed' | 'skipped';
  readonly elapsedMs: number;
  readonly reason?: string;
}
export interface Probes {
  reconnect: ProbeResult;
  repairsSnapshot: ProbeResult;
  spectatorDenied: ProbeResult;
}

export interface WritePhaseResult {
  readonly status: 'passed' | 'failed' | 'skipped';
  readonly reason: string;
  readonly cairn?: {
    readonly clientOpId: string;
    readonly entityId: string;
    readonly authorIdA?: string;
    readonly visibleOnB: boolean;
    readonly cleanedUp: boolean;
    readonly error?: string;
  };
  readonly dig?: {
    readonly clientOpId: string;
    readonly entityId: string;
    readonly chunk?: { readonly chunkX: number; readonly chunkY: number; readonly chunkZ: number };
    readonly authorIdA?: string;
    readonly visibleOnB: boolean;
    readonly error?: string;
  };
}

interface PlayerCaptureSummary {
  readonly visibilityStart: string | null;
  readonly visibilityAfter: string | null;
  readonly clickedGoPublic: boolean;
  readonly shardKey: string | null;
  readonly summaryHumanCounts: readonly number[];
  readonly binaryPoseSentFrames: number;
  readonly binaryPoseReceivedFrames: number;
  readonly pageErrors: readonly string[];
  readonly consoleErrors: readonly string[];
}

export interface PlayerUiSnapshot {
  readonly visibilityStart: string | null;
  readonly visibilityAfter: string | null;
  readonly clickedGoPublic: boolean;
  readonly pageErrors: readonly string[];
  readonly consoleErrors: readonly string[];
}

export interface TwoPlayerReport {
  readonly v: 1;
  readonly ok: boolean;
  readonly target: {
    readonly url: string;
    readonly origin: string;
    readonly pathname: string;
    readonly env: string;
    readonly isolation: string | null;
    readonly writeMode: WriteSafetyMode;
    readonly writePolicyReason: string;
  };
  readonly players: {
    readonly a: PlayerCaptureSummary;
    readonly b: PlayerCaptureSummary;
  };
  readonly checks: Probes & {
    readonly sameShard: {
      readonly passed: boolean;
      readonly shardA: string | null;
      readonly shardB: string | null;
      readonly ringKeyA: string | null;
      readonly ringKeyB: string | null;
    };
    readonly summaryCount2: {
      readonly passed: boolean;
      readonly observedA: readonly number[];
      readonly observedB: readonly number[];
      readonly maxA: number;
      readonly maxB: number;
    };
    readonly poseFramesBothWays: {
      readonly passed: boolean;
      readonly sentA: number;
      readonly receivedA: number;
      readonly sentB: number;
      readonly receivedB: number;
      readonly validPacketSizesOnly: boolean;
    };
    readonly sameRingKey: {
      readonly passed: boolean;
      readonly distinctRingKeys: readonly string[];
      readonly routesByRingKey: Readonly<Record<string, readonly string[]>>;
      readonly sampleCount: number;
    };
    readonly noExplorerLocal: {
      readonly passed: boolean;
      readonly leaks: readonly ExplorerLocalLeak[];
    };
    readonly readOnlySafety: {
      readonly passed: boolean;
      readonly mutatingRequests: readonly {
        readonly player: TwoPlayerId;
        readonly method: string;
        readonly url: string;
      }[];
    };
    readonly writes: WritePhaseResult;
  };
  readonly elapsedMs: number;
  readonly error?: string;
}
