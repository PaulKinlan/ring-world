// Wire types and abortable SSE transport for `/_/w/:ringKey/repairs/events` (`#6768`).
import type { RingFaultId, RingKey, RingPos, RingSpec } from '@arcward/core';
import type { RingContext } from '@arcward/worldgen';
import type { RingRepairsController } from './model.ts';

export type SharedRepairAccessMode = 'connecting' | 'member' | 'read-only' | 'unavailable';

export interface SharedFaultProgressPayload {
  readonly id: string;
  readonly kind?: string;
  readonly workNeeded: number;
  readonly workDone: number;
  readonly completed: boolean;
  readonly completedAt?: number | null;
}

export interface SharedRepairsDocumentPayload {
  readonly version?: number;
  readonly ring?: {
    readonly name?: string;
    readonly ringKey: string;
    readonly condition?: string;
    readonly light?: string;
  };
  readonly repaired: readonly string[];
  readonly faults?: readonly SharedFaultProgressPayload[];
  readonly latestSeq: number;
}

export interface SharedRepairCompleteEventPayload {
  readonly seq: number;
  readonly ringKey: string;
  readonly faultId: string;
  readonly faultKind?: string;
  readonly completedAt?: number;
  readonly repaired: readonly string[];
}

export interface SharedWorkAcceptedResponse {
  readonly ok: true;
  readonly faultId: string;
  readonly workAdded: number;
  readonly workDone: number;
  readonly workNeeded: number;
  readonly completed: boolean;
  readonly justCompleted?: boolean;
  readonly completedAt?: number | null;
  readonly remainingInHour?: number;
  readonly capPerHour?: number;
  readonly repaired?: readonly string[];
  readonly notice?: SharedRepairCompleteEventPayload | null;
}

export interface SharedWorkRejectedResponse {
  readonly ok: false;
  readonly code?: string;
  readonly error?: string;
  readonly faultId?: string;
  readonly completed?: boolean;
  readonly repaired?: readonly string[];
  readonly retryAfterS?: number;
}

export interface SharedWorkStepOutcome {
  readonly ok: boolean;
  readonly status: number;
  readonly faultId: RingFaultId;
  readonly code:
    | 'accepted'
    | 'replayed'
    | 'not_connected'
    | 'read_only'
    | 'already_repaired'
    | 'step_conflict'
    | 'op_conflict'
    | 'outside_site'
    | 'work_cap_exceeded'
    | 'rate_limited'
    | 'identity_invalid'
    | 'invalid_request'
    | 'network_error';
  readonly message: string;
  readonly workDone: number;
  readonly workNeeded: number;
  readonly completed: boolean;
  readonly replayed?: boolean;
  readonly retryAfterS?: number;
}

export interface SharedRepairBridgeOptions {
  readonly origin?: string;
  readonly fetchFn?: typeof fetch;
  readonly contextFor?: (spec: RingSpec) => RingContext;
  readonly retryDelaysMs?: readonly number[];
  readonly reconnectDelayMs?: number;
  readonly sleepFn?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly makeClientOpId?: (faultId: RingFaultId, stepIndex: number) => string;
  readonly onStateChange?: () => void;
}

export interface SharedRepairBridge {
  readonly controller: RingRepairsController;
  readonly ringKey: RingKey;
  readonly accessMode: () => SharedRepairAccessMode;
  isConnected(): boolean;
  isReadOnly(): boolean;
  isWorkInFlight(faultId?: RingFaultId): boolean;
  latestSeq(): number;
  statusMessage(): string | null;
  connect(): Promise<boolean>;
  refreshSnapshot(): Promise<boolean>;
  submitWorkStep(faultId: RingFaultId, playerPos: RingPos): Promise<SharedWorkStepOutcome>;
  destroy(): void;
}

export interface ParsedSseEvent {
  readonly event: string;
  readonly id: number | null;
  readonly data: string;
}

export function normalizeOrigin(raw: string | undefined): string {
  if (typeof raw === 'string') return raw.trim().replace(/\/+$/, '');
  try {
    if (typeof window !== 'undefined' && typeof window.location?.origin === 'string') {
      const origin = window.location.origin;
      if (origin && origin !== 'null') return origin.replace(/\/+$/, '');
    }
  } catch {
    // Fallback to relative paths in non-DOM test contexts.
  }
  return '';
}

export function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function parseHeaderRetryAfterS(res: Response): number | undefined {
  const raw = res.headers.get('Retry-After');
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseSseBlock(block: string): ParsedSseEvent | null {
  const lines = block.split(/\r?\n/);
  let eventName = 'message';
  let eventId: number | null = null;
  const dataLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.length === 0 || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventName = value || 'message';
    else if (field === 'data') dataLines.push(value);
    else if (field === 'id') {
      const n = Number.parseInt(value, 10);
      if (Number.isSafeInteger(n) && n >= 0) eventId = n;
    }
  }
  if (dataLines.length === 0) return null;
  return { event: eventName, id: eventId, data: dataLines.join('\n') };
}

interface SharedSseStreamArgs {
  readonly basePath: string;
  readonly specHeader: string;
  readonly fetchFn: typeof fetch;
  readonly signal: AbortSignal;
  readonly reconnectDelayMs: number;
  readonly sleepFn: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly getSinceSeq: () => number;
  readonly onEvent: (ev: ParsedSseEvent) => void;
}

export async function runSharedRepairsSseLoop(args: SharedSseStreamArgs): Promise<void> {
  while (!args.signal.aborted) {
    const streamAbort = new AbortController();
    const onAbort = () => streamAbort.abort();
    args.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const url = `${args.basePath}/events?sinceSeq=${args.getSinceSeq()}`;
      const res = await args.fetchFn(url, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'x-arcward-ring-spec': args.specHeader,
        },
        credentials: 'same-origin',
        signal: streamAbort.signal,
      });
      if (!res.ok || !res.body) {
        if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
      } else {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!args.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? '';
          for (let i = 0; i < blocks.length; i++) {
            const block = blocks[i];
            if (!block) continue;
            const parsed = parseSseBlock(block);
            if (parsed) args.onEvent(parsed);
          }
        }
        await reader.cancel().catch(() => {});
      }
    } catch {
      if (args.signal.aborted) break;
    } finally {
      args.signal.removeEventListener('abort', onAbort);
    }
    if (args.signal.aborted) break;
    await args.sleepFn(args.reconnectDelayMs, args.signal);
  }
}
