// Expedition traces (#5986): the subtle discovery cue. Appears only while a trace's first live
// marker is within ~60 m, says that someone left it (never that they are here or online), and
// goes away on dismiss, in Clean View, or when the player walks on. No map markers.
import type { RingPos } from '@arcward/core';
import { followEntry, type TraceFollowBook } from './follow.ts';
import { formatTraceAge, TRACE_CUE_RADIUS_M, type TraceRecord, traceDistanceM } from './model.ts';
import { ensureTraceStyle } from './style.ts';

interface TraceCueChoice {
  readonly trace: TraceRecord;
  readonly distanceM: number;
  readonly text: string;
}

/** Plain-language cue line, e.g. "Someone left a trace here · left 3 h ago". */
export function traceCueText(trace: TraceRecord, nowMs: number): string {
  const who = trace.authorKind === 'agent' ? 'An AI explorer' : 'Someone';
  return `${who} left a trace here · left ${formatTraceAge(trace.createdAt, nowMs)}`;
}

/**
 * The nearest trace worth cueing: someone else's, with a live first marker within the cue
 * radius, that this player has not already inspected, followed, dismissed or finished.
 */
export function pickTraceCue(
  traces: readonly TraceRecord[],
  book: TraceFollowBook,
  pos: RingPos | null,
  circumferenceM: number,
  nowMs: number,
): TraceCueChoice | null {
  if (!pos) return null;
  let best: TraceCueChoice | null = null;
  for (const trace of traces) {
    if (trace.mine || trace.ringKey !== book.ringKey) continue;
    const first = trace.markers[0];
    if (!first) continue;
    const entry = followEntry(book, trace.traceId);
    if (entry && entry.phase !== 'discovered') continue;
    const d = traceDistanceM(pos, first.pos, circumferenceM);
    if (d > TRACE_CUE_RADIUS_M || (best && best.distanceM <= d)) continue;
    best = { trace, distanceM: d, text: traceCueText(trace, nowMs) };
  }
  return best;
}

interface TraceCueHandlers {
  onInspect(traceId: string): void;
  onDismiss(traceId: string): void;
}

interface TraceCueView {
  show(choice: TraceCueChoice | null): void;
  remove(): void;
}

export function mountTraceCue(doc: Document, handlers: TraceCueHandlers): TraceCueView {
  ensureTraceStyle(doc);
  const root = doc.createElement('aside');
  root.className = 'aw-traces-cue';
  root.setAttribute('aria-label', 'Trace nearby');
  root.hidden = true;
  const text = doc.createElement('p');
  text.setAttribute('role', 'status');
  const inspect = doc.createElement('button');
  inspect.type = 'button';
  inspect.textContent = 'Look';
  const dismiss = doc.createElement('button');
  dismiss.type = 'button';
  dismiss.textContent = 'Not now';
  dismiss.setAttribute('aria-label', 'Dismiss this trace');
  root.append(text, inspect, dismiss);
  doc.body.append(root);

  let current: string | null = null;
  inspect.addEventListener('click', () => {
    if (current) handlers.onInspect(current);
  });
  dismiss.addEventListener('click', () => {
    if (current) handlers.onDismiss(current);
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && current) {
      e.stopPropagation();
      handlers.onDismiss(current);
    }
  });

  return {
    show(choice) {
      const id = choice?.trace.traceId ?? null;
      if (!choice) {
        current = null;
        root.hidden = true;
        return;
      }
      if (id !== current || text.textContent !== choice.text) text.textContent = choice.text;
      current = id;
      root.hidden = false;
    },
    remove() {
      current = null;
      root.remove();
    },
  };
}
