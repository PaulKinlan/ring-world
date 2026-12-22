import type { BuildJob } from '@arcward/core';
import { type NdjsonSource, readNdjsonLines } from '../stream/ndjson.ts';

type Job = Pick<BuildJob, 'ownerId' | 'sidekick' | 'id' | 'taskId'>;
interface Options {
  panel: HTMLDialogElement;
  flags: readonly string[];
  ownerId: string;
  sidekick: string;
}

interface Usage {
  kind: 'usage';
  day: string;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  dailyMicros: number;
  capMicros: number;
  jobs: number;
  jobCap: number;
}

function isUsage(value: unknown): value is Usage {
  if (!value || typeof value !== 'object') return false;
  const u = value as Usage;
  return (
    u.kind === 'usage' &&
    typeof u.day === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(u.day) &&
    [
      u.inputTokens,
      u.outputTokens,
      u.costMicros,
      u.dailyMicros,
      u.capMicros,
      u.jobs,
      u.jobCap,
    ].every((n) => Number.isSafeInteger(n) && n >= 0) &&
    Number.isSafeInteger(u.inputTokens + u.outputTokens) &&
    u.jobs > 0 &&
    u.jobs <= u.jobCap &&
    u.costMicros <= u.dailyMicros &&
    u.dailyMicros <= u.capMicros
  );
}

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 6,
});
const money = (micros: number) => usd.format(micros / 1_000_000);
const key = (job: Job) => JSON.stringify([job.id, job.taskId]);

/** One meter per owner session. Only pass streams from the authenticated hosted route. */
export function mountSidekickCost({ panel, flags, ownerId, sidekick }: Options) {
  const enabled = flags.includes('sidekick') && flags.includes('sidekick-build');
  const controller = new AbortController();
  const { signal } = controller;
  const matches = (job: Job) =>
    enabled && !signal.aborted && job.ownerId === ownerId && job.sidekick === sidekick;
  const daily = panel.ownerDocument.createElement('small');
  daily.setAttribute('role', 'status');
  let latest: Usage | undefined;
  let midnight: ReturnType<typeof setTimeout> | undefined;
  let warming = false;
  const cards = new Map<string, HTMLElement>();
  const pending = new Map<string, string>();

  function updateDaily(u: Usage) {
    const now = new Date();
    if (u.day !== now.toISOString().slice(0, 10)) return;
    // Within a reservation count the collector only refunds unused micros as jobs settle.
    if (
      latest?.day === u.day &&
      (latest.jobs > u.jobs || (latest.jobs === u.jobs && latest.dailyMicros <= u.dailyMicros))
    )
      return;
    latest = u;
    if (!daily.parentNode) panel.append(daily);
    daily.textContent = `Hosted today (UTC): ${money(u.dailyMicros)} / ${money(u.capMicros)} · ${u.jobs} / ${u.jobCap} requests`;
    clearTimeout(midnight);
    const delay = now.setUTCHours(24, 0, 0, 0) - Date.now();
    midnight = setTimeout(() => {
      daily.remove();
      latest = undefined;
    }, delay);
  }

  function recordUsage(job: Job, frame: unknown) {
    if (!matches(job) || !isUsage(frame)) return;
    updateDaily(frame);
    const count = frame.inputTokens + frame.outputTokens;
    const text = `${count.toLocaleString('en-US')} tokens · ${money(frame.costMicros)}`;
    const card = cards.get(key(job));
    if (card) {
      card.textContent = text;
      card.hidden = false;
      card.style.display = 'block';
    } else {
      // A job can finish in overflow before its card is mounted.
      pending.set(key(job), text);
    }
  }

  return {
    renderCost(job: Job) {
      if (!matches(job)) return;
      for (const [id, node] of cards) if (!panel.contains(node)) cards.delete(id);
      const node = panel.ownerDocument.createElement('small');
      node.className = 'aw-job-cost';
      const id = key(job);
      const text = pending.get(id);
      if (text) {
        node.textContent = text;
        node.style.display = 'block';
      } else node.hidden = true;
      pending.delete(id);
      cards.set(id, node);
      return node;
    },
    recordUsage,
    /** Feed into applyBuildStepStream without counting the final receipt as a bad step. */
    async *steps(job: Job, source: NdjsonSource, abort: AbortSignal = signal) {
      if (!matches(job)) return;
      for await (const item of readNdjsonLines(source, {
        signal: AbortSignal.any([signal, abort]),
      })) {
        if (!item.ok) throw new Error('Hosted build line too long');
        let frame: unknown;
        try {
          frame = JSON.parse(item.line);
        } catch {
          // The step validator reports malformed lines.
        }
        if (isUsage(frame)) recordUsage(job, frame);
        else yield `${item.line}\n`;
      }
    },
    async onWishOpen(hosted: boolean) {
      if (!enabled || signal.aborted || !hosted || warming) return;
      warming = true;
      try {
        const response = await fetch('/_/sidekick/build/warm?flags=sidekick-build', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ownerId, sidekick }),
          signal,
        });
        if (!response.ok) return;
        const frame: unknown = await response.json();
        if (!signal.aborted && isUsage(frame)) updateDaily(frame);
      } catch {
        // Cache priming is optional; the wish box remains usable offline.
      } finally {
        warming = false;
      }
    },
    dispose() {
      controller.abort();
      clearTimeout(midnight);
      daily.remove();
      for (const node of cards.values()) node.remove();
      cards.clear();
      pending.clear();
    },
  };
}
