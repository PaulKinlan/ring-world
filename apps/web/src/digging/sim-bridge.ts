import type { VolumeBrushOp } from '@arcward/worldgen';

export interface DiggingSimPortMessage {
  readonly __arcwardDiggingSimPort: true;
  readonly port: MessagePort;
}

export type DiggingSimPortPayload =
  | { readonly type: 'applyOp'; readonly ringKey?: string; readonly op: VolumeBrushOp }
  | { readonly type: 'undo'; readonly ringKey?: string }
  | { readonly type: 'clear'; readonly ringKey?: string }
  | {
      readonly type: 'restore';
      readonly prepend?: boolean;
      readonly ringKey?: string;
      readonly ops: readonly VolumeBrushOp[];
    };

export interface DiggingSimSender {
  applyOp(op: VolumeBrushOp, ringKey?: string): void;
  undo(ringKey?: string): void;
  clear(ringKey?: string): void;
  restore(ops: readonly VolumeBrushOp[], ringKey?: string): void;
  close(): void;
}

/** Type guard identifying private `__arcwardDiggingSimPort` handoff messages. */
export function isDiggingSimPortMessage(value: unknown): value is DiggingSimPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (!Object.hasOwn(rec, '__arcwardDiggingSimPort') || rec.__arcwardDiggingSimPort !== true) {
    return false;
  }
  const port = Object.hasOwn(rec, 'port') ? rec.port : undefined;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** The bidirectional controller shares this cursor with its digPatch receiver.
 * Standalone senders without a cursor still replace history on restore. */
export function createDiggingSimSender(
  port: MessagePort,
  cursor?: { command: number; revision: number },
): DiggingSimSender {
  const safePort =
    port && typeof port === 'object' && typeof port.postMessage === 'function' ? port : null;
  let closed = !safePort;
  const post = (payload: DiggingSimPortPayload): void => {
    if (closed || !safePort) return;
    try {
      if (cursor) cursor.command++;
      safePort.postMessage(cursor ? { ...payload, ...cursor } : payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    applyOp(op: VolumeBrushOp, rk?: string): void {
      if (!op || typeof op !== 'object') return;
      post(rk ? { type: 'applyOp', ringKey: rk, op } : { type: 'applyOp', op });
    },
    undo(rk?: string): void {
      post(rk ? { type: 'undo', ringKey: rk } : { type: 'undo' });
    },
    clear(rk?: string): void {
      post(rk ? { type: 'clear', ringKey: rk } : { type: 'clear' });
    },
    restore(ops: readonly VolumeBrushOp[], rk?: string): void {
      const safeOps = Array.isArray(ops) ? ops.slice() : [];
      post({
        type: 'restore',
        ...(rk ? { ringKey: rk } : {}),
        ops: safeOps,
        ...(cursor ? { prepend: true } : {}),
      });
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        safePort?.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}
