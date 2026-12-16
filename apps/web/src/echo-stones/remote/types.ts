import type { EchoCadence, EchoTimbre } from '@arcward/audio';
import type { RingPos } from '@arcward/core';
import type {
  EchoRegionCache,
  EchoStoneAuthorKind,
  RemoteEchoStoneRecord,
  UnitNormal3,
} from '../region-cache.ts';

export {
  ECHO_STONE_MAX_CACHED_STONES,
  type EchoStoneAuthorKind,
  type ParsedRegionEchoStonesPage,
  type RemoteEchoStoneRecord,
  type UnitNormal3,
} from '../region-cache.ts';

/** Collector HTTP route prefix for shared-world endpoints (matches `@arcward/collector`). */
export const ECHO_STONES_ENDPOINT_PREFIX = '/_/w/';

/** Exact Level-5 terrain tile edge (`2,048 m`), matching collector `WORLD_REGION_EDGE_M`. */
export const ECHO_STONE_REGION_EDGE_M = 2048;

/** Inclusive magnitude limit for region coordinates matching collector `WORLD_MAX_REGION_COORD`. */
export const ECHO_STONE_MAX_REGION_COORD = 1_000_000_000;

/** Distance from a 2,048 m region boundary within which adjacent regions are also polled. */
export const ECHO_STONE_BORDER_MARGIN_M = 64;

/** Maximum Echo-Stone voice clip upload/download byte size (`128 KiB`). */
export const ECHO_STONE_MAX_AUDIO_BYTES = 131_072;

/** Maximum accessible transcript length in characters (`280`). */
export const ECHO_STONE_MAX_TRANSCRIPT_LEN = 280;

/** Maximum moderation report reason length in characters (`120`). */
export const ECHO_STONE_MAX_REASON_LEN = 120;

/** Default region polling interval on `/w/` shared worlds, ms. */
export const ECHO_STONE_DEFAULT_POLL_MS = 60_000;

/** Upper bound for polling interval, ms. */
export const ECHO_STONE_MAX_POLL_MS = 3_600_000;

/** Default & maximum per-region page size matching collector routes. */
export const ECHO_STONE_DEFAULT_LIMIT = 200;
export const ECHO_STONE_MAX_LIMIT = 500;

/**
 * Local placeholder author id used only for optimistic local records, object ids, and mute
 * bookkeeping when no explicit identity is supplied. Never sent to the collector (#5902).
 */
export const DEFAULT_ECHO_AUTHOR_ID = 'explorer-local';

/** Default moderation report reason when caller omits one. */
export const DEFAULT_ECHO_REPORT_REASON = 'inappropriate';

export const ECHO_STONE_AUDIO_CONTENT_TYPES = ['audio/ogg', 'audio/webm'] as const;
export type EchoStoneAudioContentType = (typeof ECHO_STONE_AUDIO_CONTENT_TYPES)[number];

export type EchoAudioStorageKind = 'r2' | 'd1';

export const TIMBRE_SET = new Set<string>(['crystal', 'brass', 'basalt', 'reed']);
export const CADENCE_SET = new Set<string>([
  'beacon',
  'welcome',
  'warning',
  'wonder',
  'farewell',
  'mystery',
]);
export const DEFAULT_UP_NORMAL: UnitNormal3 = Object.freeze([0, 0, 1]);

export interface EchoStoneRegionCoord {
  readonly rs: number;
  readonly ru: number;
}

export interface RemoteEchoStonePlaceInput {
  readonly objectId: string;
  readonly authorId?: string;
  readonly authorKind?: EchoStoneAuthorKind;
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  readonly pos: Readonly<RingPos>;
  readonly normal?: UnitNormal3;
  readonly audioKey?: string | null;
  readonly transcript: string;
  readonly createdSimS?: number;
}

export type UploadEchoAudioResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly audioKey: string;
      readonly byteLength: number;
      readonly contentType: EchoStoneAudioContentType;
      readonly storage: EchoAudioStorageKind;
      readonly duplicate: boolean;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    };

export type FetchEchoAudioResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly audioKey: string;
      readonly contentType: EchoStoneAudioContentType;
      readonly byteLength: number;
      readonly bytes: Uint8Array;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    };

export type PlaceRemoteEchoStoneResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly duplicate: boolean;
      readonly seq: number;
      readonly stone: RemoteEchoStoneRecord | null;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    };

export type PollRegionEchoStonesResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly rs: number;
      readonly ru: number;
      readonly since: number;
      readonly nextSeq: number;
      readonly stones: readonly RemoteEchoStoneRecord[];
      readonly addedCount: number;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly rs: number;
      readonly ru: number;
      readonly retryAfter?: string | null;
      readonly code: string;
      readonly error: string;
    };

export type ReportRemoteEchoStoneResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly localOnly: boolean;
      readonly reported: boolean;
      readonly duplicate: boolean;
      readonly reportCount: number;
      readonly hiddenForReporter: boolean;
      readonly hiddenGlobally: boolean;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly hiddenLocally: boolean;
      readonly code: string;
      readonly error: string;
    };

export interface SharedEchoStonesStatus {
  readonly active: boolean;
  readonly sharedMode: boolean;
  readonly ringKey: string;
  readonly authorId: string;
  readonly hideAgents: boolean;
  readonly activeRegion: EchoStoneRegionCoord | null;
  readonly cachedCount: number;
  readonly visibleCount: number;
  readonly reportedCount: number;
  readonly mutedAuthorCount: number;
  readonly inFlightCount: number;
  readonly online: boolean;
}

export interface SharedEchoStonesClientOptions {
  readonly origin?: string;
  readonly ringKey?: string;
  readonly ringSpecHeader?: string; // proves ringKey to the collector (#5901)
  readonly circumferenceM?: number;
  readonly authorId?: string;
  /** True on `/w/<ring>` shared worlds; false enforces strict `/r/` zero-network silence. */
  readonly sharedMode?: boolean;
  readonly hideAgents?: boolean;
  readonly pollIntervalMs?: number;
  readonly limit?: number;
  readonly borderMarginM?: number;
  readonly fetchFn?: typeof fetch;
  readonly doc?: Pick<
    Document,
    'visibilityState' | 'addEventListener' | 'removeEventListener'
  > | null;
  readonly win?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  readonly nav?: Pick<Navigator, 'onLine'> | null;
  readonly onStonesChange?: () => void;
}

export interface SharedEchoStonesClient {
  readonly sharedMode: boolean;
  readonly ringKey: string;
  readonly authorId: string;
  start(): void;
  stop(): void;
  setRing(ringKey: string, circumferenceM: number, sharedMode?: boolean): void;
  setRingSpecHeader?(header: string): void;
  setPosition(pos: Readonly<RingPos> | null | undefined): EchoStoneRegionCoord | null;
  setHideAgents(hide: boolean): void;
  getHideAgents(): boolean;
  muteAuthor(authorId: string): boolean;
  unmuteAuthor(authorId: string): boolean;
  isAuthorMuted(authorId: string): boolean;
  getMutedAuthors(): readonly string[];
  isStoneReported(objectId: string): boolean;
  isStoneRemoved(objectId: string): boolean;
  getVisibleStones(): readonly RemoteEchoStoneRecord[];
  getStone(objectId: string): RemoteEchoStoneRecord | null;
  uploadAudio(
    bytes: Uint8Array | ArrayBuffer,
    contentType: EchoStoneAudioContentType,
  ): Promise<UploadEchoAudioResult>;
  fetchAudio(audioKey: string): Promise<FetchEchoAudioResult>;
  placeStone(input: RemoteEchoStonePlaceInput): Promise<PlaceRemoteEchoStoneResult>;
  pollRegion(
    rs: number,
    ru: number,
    opts?: { readonly limit?: number },
  ): Promise<PollRegionEchoStonesResult>;
  pollNow(): Promise<PollRegionEchoStonesResult[]>;
  reportStone(objectId: string, reason?: string): Promise<ReportRemoteEchoStoneResult>;
  status(): SharedEchoStonesStatus;
}

export type TrackedFetchResult =
  | { readonly res: Response }
  | { readonly aborted: boolean; readonly error: string };

export interface RemoteClientHost {
  readonly authorId: string;
  readonly defaultLimit: number;
  readonly cache: EchoRegionCache;
  readonly reportedIds: Set<string>;
  getRingKey(): string;
  getRingSpecHeader(): string;
  getSharedMode(): boolean;
  getHideAgents(): boolean;
  isStopped(): boolean;
  getRingGen(): number;
  canNetwork(): boolean;
  trackedFetch(url: string, init: RequestInit): Promise<TrackedFetchResult>;
  baseEchoUrl(): string;
  isRecordVisible(rec: RemoteEchoStoneRecord): boolean;
  notifyChange(): void;
}
