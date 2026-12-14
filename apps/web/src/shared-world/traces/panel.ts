// Expedition traces (#5986): the inspect / follow panel for someone else's trace. It says what
// the trace leads to and how long it is, lets the player follow, dismiss, hide or report it,
// and while following gives the next step in words. Nothing here implies the author is present.
import { deltaPosS, type RingPos } from '@arcward/core';
import type { TraceReportReason } from './client.ts';
import { TRACE_REPORT_REASONS } from './client.ts';
import type { TraceFollowTarget } from './follow.ts';
import {
  formatTraceAge,
  formatTraceLength,
  TRACE_OBJECTIVE_LABELS,
  type TraceRecord,
  traceDistanceM,
} from './model.ts';
import { makeButton, makeText, mountDialogShell } from './style.ts';

type TracePanelMode =
  | { readonly kind: 'inspect'; readonly trace: TraceRecord; readonly nowMs: number }
  | {
      readonly kind: 'following';
      readonly trace: TraceRecord;
      readonly target: TraceFollowTarget;
      readonly step: string;
    }
  | { readonly kind: 'complete'; readonly trace: TraceRecord }
  | { readonly kind: 'ended' };

interface TracePanelHandlers {
  onFollow(traceId: string): void;
  onStop(traceId: string): void;
  onDismiss(traceId: string): void;
  onHide(traceId: string): void;
  onReport(traceId: string, reason: TraceReportReason): void;
  onRemove(traceId: string): void;
  onClose(): void;
}

interface TracePanelView {
  show(mode: TracePanelMode): void;
  /** Updates the following step line in place without re-rendering (no focus loss). */
  updateStep(step: string): void;
  say(text: string): void;
  close(): void;
  isOpen(): boolean;
  remove(): void;
}

const REASON_LABELS: Readonly<Record<TraceReportReason, string>> = {
  offensive: 'Offensive',
  spam: 'Spam',
  griefing: 'Griefing',
  other: 'Something else',
};

function relativeWord(from: RingPos, to: RingPos, yawRad: number | null, circ: number): string {
  if (yawRad === null || !Number.isFinite(yawRad)) return '';
  const ds = deltaPosS(from, to, circ);
  const du = to.u - from.u;
  const fwd = ds * Math.cos(yawRad) + du * Math.sin(yawRad);
  const right = -ds * Math.sin(yawRad) + du * Math.cos(yawRad);
  const ang = Math.atan2(right, fwd);
  const a = Math.abs(ang);
  if (a <= Math.PI / 8) return 'ahead';
  if (a >= (Math.PI * 7) / 8) return 'behind you';
  if (a < (Math.PI * 3) / 8) return ang > 0 ? 'ahead to your right' : 'ahead to your left';
  if (a <= (Math.PI * 5) / 8) return ang > 0 ? 'to your right' : 'to your left';
  return ang > 0 ? 'behind, to your right' : 'behind, to your left';
}

/** One line describing the next step, e.g. "Cairn 2 of 4 · 340 m ahead". */
export function describeFollowStep(
  trace: TraceRecord,
  target: TraceFollowTarget,
  pos: RingPos | null,
  yawRad: number | null,
  circumferenceM: number,
): string {
  const what =
    target.kind === 'marker'
      ? `Cairn ${target.index + 1} of ${trace.markers.length}`
      : `Destination: ${TRACE_OBJECTIVE_LABELS[trace.objective.kind]}`;
  if (!pos || !(circumferenceM > 0)) return what;
  const d = traceDistanceM(pos, target.pos, circumferenceM);
  const dir = relativeWord(pos, target.pos, yawRad, circumferenceM);
  return `${what} · ${formatTraceLength(d)}${dir ? ` ${dir}` : ''}`;
}

/** Plain facts about a trace, as shown when inspecting it. */
export function describeTrace(trace: TraceRecord, nowMs: number): string[] {
  const n = trace.markers.length;
  const days = Math.max(0, Math.ceil((trace.expiresAt - nowMs) / 86_400_000));
  const lines = [
    `Leads to ${TRACE_OBJECTIVE_LABELS[trace.objective.kind]}.`,
    `${n} cairn${n === 1 ? '' : 's'}, about ${formatTraceLength(trace.lengthM)} in all.`,
    `Left ${formatTraceAge(trace.createdAt, nowMs)}${trace.authorKind === 'agent' ? ' by an AI explorer' : ''}; fades in ${days} day${days === 1 ? '' : 's'}.`,
  ];
  if (trace.missingMarkers > 0) {
    const m = trace.missingMarkers;
    lines.push(`${m} cairn${m === 1 ? ' is' : 's are'} gone and will be skipped.`);
  }
  return lines;
}

export function mountTracePanel(doc: Document, handlers: TracePanelHandlers): TracePanelView {
  const shell = mountDialogShell(doc, 'aw-traces-follow', () => handlers.onClose());
  let stepLine: HTMLElement | null = null;

  const render = (mode: TracePanelMode): void => {
    shell.body.replaceChildren();
    stepLine = null;
    const row = doc.createElement('div');
    row.className = 'aw-traces-row';
    if (mode.kind === 'inspect') {
      const { trace } = mode;
      for (const line of describeTrace(trace, mode.nowMs)) {
        shell.body.append(makeText(doc, 'p', line));
      }
      const follow = makeButton(doc, 'Follow', 'follow');
      follow.addEventListener('click', () => handlers.onFollow(trace.traceId));
      const dismiss = makeButton(doc, 'Not now', 'dismiss');
      dismiss.addEventListener('click', () => handlers.onDismiss(trace.traceId));
      row.append(follow, dismiss);
      if (trace.mine) {
        const remove = makeButton(doc, 'Remove my trace', 'remove');
        remove.addEventListener('click', () => handlers.onRemove(trace.traceId));
        row.append(remove);
        shell.body.append(row);
      } else {
        const hide = makeButton(doc, 'Hide for me', 'hide');
        hide.addEventListener('click', () => handlers.onHide(trace.traceId));
        row.append(hide);
        shell.body.append(row, buildReport(trace.traceId));
      }
      shell.open('A trace someone left');
      return;
    }
    if (mode.kind === 'following') {
      stepLine = makeText(doc, 'p', mode.step);
      stepLine.setAttribute('aria-live', 'off');
      const stop = makeButton(doc, 'Stop following', 'stop');
      stop.addEventListener('click', () => handlers.onStop(mode.trace.traceId));
      const close = makeButton(doc, 'Close', 'close');
      close.addEventListener('click', () => handlers.onClose());
      row.append(stop, close);
      shell.body.append(stepLine, row);
      shell.open('Following a trace');
      return;
    }
    const close = makeButton(doc, 'Close', 'close');
    close.addEventListener('click', () => handlers.onClose());
    row.append(close);
    if (mode.kind === 'complete') {
      const label = TRACE_OBJECTIVE_LABELS[mode.trace.objective.kind];
      shell.body.append(
        makeText(doc, 'p', `You reached ${label}. Someone thought this was worth the walk.`),
        row,
      );
      shell.open('Trace complete');
      return;
    }
    shell.body.append(
      makeText(doc, 'p', 'This trace is no longer shared, so there is nothing more to follow.'),
      makeText(doc, 'p', 'You can carry on exploring from here.', 'aw-traces-muted'),
      row,
    );
    shell.open('Trace ended');
  };

  const buildReport = (traceId: string): HTMLElement => {
    const details = doc.createElement('details');
    const summary = makeText(doc, 'summary', 'Report this trace');
    const label = doc.createElement('label');
    const select = doc.createElement('select');
    for (const reason of TRACE_REPORT_REASONS) {
      const opt = makeText(doc, 'option', REASON_LABELS[reason]);
      opt.value = reason;
      select.append(opt);
    }
    label.append(makeText(doc, 'span', 'Reason'), select);
    const send = makeButton(doc, 'Send report', 'report');
    send.addEventListener('click', () => {
      const reason = TRACE_REPORT_REASONS.find((r) => r === select.value) ?? 'other';
      handlers.onReport(traceId, reason);
    });
    details.append(summary, label, send);
    return details;
  };

  return {
    show: render,
    updateStep(step) {
      if (stepLine && stepLine.textContent !== step) stepLine.textContent = step;
    },
    say(text) {
      shell.status.textContent = text;
    },
    close: () => shell.close(),
    isOpen: () => shell.isOpen(),
    remove: () => shell.remove(),
  };
}
