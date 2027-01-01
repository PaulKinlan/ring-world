import type {
  Blueprint,
  BuildJob,
  BuildStep,
  SidekickBuildJobMessage,
  SidekickPlacementReceipt,
} from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../../app.ts';
import type { ActiveSidekick } from '../../flags/sidekick.ts';
import type { SidekickBrain } from '../brain/types.ts';
import { projectCardRefs } from '../capabilities.ts';
import { buildContextCard } from '../context/index.ts';
import type { mountSidekickCost } from '../cost/index.ts';
import { refineBuild } from '../refine/index.ts';
import { applyBuildStepStream, type BuildJobUpdate, validateBuildStep } from '../stream/index.ts';
import { trackPlacements } from '../stream/placements.ts';
import { hostedPlan, layout, localPlan, permitted, validator } from './plan.ts';
import { captureBuild, commit, resolveSite } from './worker.ts';

// A 34-character verified owner leaves 14 characters in the sim's 64-character
// agent:sidekick:<owner>:<command> author. Keep task ids separate from authors.
export function commandId() {
  return crypto.randomUUID().replaceAll('-', '').slice(-14);
}

export interface Wish {
  job: BuildJob;
  hosted: boolean;
  blueprint?: Blueprint;
  abort: AbortController;
  commands: string[];
}
interface Services {
  app: App;
  session: ActiveSidekick;
  brain: SidekickBrain;
  meter: ReturnType<typeof mountSidekickCost>;
  update(card: BuildJobUpdate & { refinement?: string }): void;
  completed(blueprint: Blueprint): void;
  save(): boolean;
}

export async function runWish(wish: Wish, services: Services) {
  const { app, session, brain, meter } = services;
  const { job, hosted, commands, abort, blueprint } = wish;
  const { signal } = abort;
  const { ownerId, sidekick, taskId, id } = job;
  const identity = { ownerId, sidekick, taskId, id };
  const tools = permitted(job.request);
  const spec = app.spec;
  if (!spec || app.address.shared || signal.aborted) return;
  const key = ringKey(spec);
  const active = () =>
    !signal.aborted &&
    app.spec === spec &&
    !app.address.shared &&
    !location.pathname.startsWith('/w/');
  function update(card: BuildJobUpdate & { refinement?: string }) {
    if (!active()) return;
    Object.assign(job, card);
    services.update(card);
  }
  update({ ...job, phase: 'thinking' });
  const refs = blueprint ? [] : await resolveSite(app, { ownerId, sidekick }, signal);
  if (!active()) return;
  const view = app.readCurrentView?.();
  const state = session.controller.getState();
  const pose = {
    ringKey: key,
    mode: view?.mode ?? 'walk',
    yawDeg: Math.round(((view?.look[0] ?? 0) * 180) / Math.PI) % 360,
  };
  const context = {
    pose,
    sidekick: { ownerId, sidekick, mode: state?.mode ?? 'fly', status: state?.status ?? 'idle' },
    perception: [],
    packs: { digHeld: false },
  };
  const card = buildContextCard({ ...context, refs: projectCardRefs(refs, true) });
  const source = blueprint
    ? (async function* () {
        yield `${JSON.stringify({ kind: 'place', at: '@target', blueprint })}\n`;
      })()
    : hosted
      ? hostedPlan(meter, job, card, signal)
      : localPlan(brain, job, card, tools, signal);
  const ledger = trackPlacements(identity, key, signal);
  const live = new Map<number, SidekickPlacementReceipt['parts'][number]>();
  let target: string | undefined;
  let count = 0;
  let save = false;
  async function send(
    step: SidekickBuildJobMessage['step'],
    refineOf?: SidekickBuildJobMessage['refineOf'],
  ) {
    if (!active() || commands.length >= 24) return { ok: false, fatal: true };
    const command = commands.length === 0 ? id : commandId();
    commands.push(command);
    const result = await commit(
      app,
      {
        v: 1,
        type: 'sidekickBuildJob',
        job: { ...identity, id: command },
        step,
        ...(refineOf ? { refineOf } : {}),
      },
      key,
      signal,
      (placed) => {
        if (!refineOf) update({ ...job, partsPlaced: count + placed });
      },
    );
    count += result.partsPlaced ?? 0;
    const receipt = result.committed;
    if (!active() || !result.ok || !receipt) return result;
    const committed = { ...receipt, id };
    ledger.add(result.partsPlaced ?? 0, committed);
    for (const removed of receipt.removedPartIds) live.delete(removed);
    for (const part of receipt.parts) live.set(part.partId, part);
    if (step.kind === 'place') {
      services.completed(step.blueprint);
      if (commands.length === 1) target = command;
    }
    return { ...result, committed, captureFor: ledger.captureFor };
  }
  const result = await applyBuildStepStream(source, {
    enabled: true,
    job: identity,
    ringKey: key,
    signal,
    validateStep: blueprint ? validateBuildStep : validator(tools, refs, !hosted),
    onProgress: (card) => update({ ...card, partsPlaced: Math.max(count, card.partsPlaced) }),
    async applyStep(step: BuildStep) {
      if (!active()) return { ok: false, fatal: true };
      if (step.kind === 'save') {
        save = true;
        return { ok: true, changed: false };
      }
      if (step.kind === 'layout_script') {
        const site = refs.find((r) => r.ref === step.at);
        if (!site) return { ok: false };
        return send(await layout(spec, site, step.source, signal));
      }
      return send(step);
    },
  });
  if (!active()) return;
  if (save && !services.save()) update({ ...job, phase: 'failed' });
  if (!result.appliedSteps && result.job.phase === 'done') update({ ...job, phase: 'failed' });
  if (
    !hosted ||
    !target ||
    commands.length !== 1 ||
    !live.size ||
    !location.pathname.startsWith('/r/')
  )
    return;
  const jobId = target;
  await refineBuild({
    result,
    tools,
    signal,
    update,
    capture: captureBuild(app),
    current: () =>
      active()
        ? { job, ringKey: key, solo: true, pathname: location.pathname, flags: app.flags }
        : null,
    async ask(views) {
      // Describe only the committed instance, never the current reticle or library tags.
      const parts = [...live.values()];
      if (!parts.length) return [];
      function extent(axis: 's' | 'u' | 'h') {
        return Math.ceil(
          Math.max(...parts.map((p) => p[axis] + p.radius)) -
            Math.min(...parts.map((p) => p[axis] - p.radius)),
        );
      }
      const selected = {
        partCount: parts.length,
        bounds: { sizeS: extent('s'), sizeU: extent('u'), heightM: extent('h') },
      };
      const summary = buildContextCard({
        ...context,
        refs: [
          {
            ref: '@selected',
            selected,
            radiusM: Math.ceil(Math.max(selected.bounds.sizeS, selected.bounds.sizeU) / 2),
            surface: 'unknown',
            slopeDeg: 0,
          },
        ],
      });
      const fixes: unknown[] = [];
      for await (const line of hostedPlan(meter, job, summary, signal, views)) {
        fixes.push(JSON.parse(line));
        if (fixes.length === 8) break;
      }
      return fixes;
    },
    apply: (step) => send(step, { jobId, partIds: [...live.keys()] }),
  });
}
