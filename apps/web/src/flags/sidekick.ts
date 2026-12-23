// ?flags=sidekick (docs/tasks/web-sidekick-integration.md, #4881):
// Wires voice/text commands, sim ref-resolver, on-device brain, sim sidekick entity & terraform,
// render SK4 drone, HUD panel, and SK6 WebMCP capabilities behind a lazy dynamic import so bare `/`
// pays zero sidekick implementation bytes.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import type { SidekickController } from '../sidekick/boot.ts';
import { flagsOn, getBootHostMeta } from '../skeleton/flag-helpers.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

import sidekickBuild from './sidekick-build.ts';

export const SIDEKICK_FLAG = 'sidekick';

export interface ActiveSidekick {
  readonly controller: SidekickController;
  readonly simWorker: Worker | null;
}

type Listener = (session: ActiveSidekick | null) => void;
const sessions = new WeakMap<App, ActiveSidekick>();
const listeners = new WeakMap<App, Set<Listener>>();

/** Replay an active session synchronously; send null before the base flag stops it. */
export function subscribeSidekick(app: App, listener: Listener): () => void {
  const group = listeners.get(app) ?? new Set<Listener>();
  listeners.set(app, group);
  const notify: Listener = (session) => {
    try {
      listener(session);
    } catch (err) {
      obs.error(err, { source: 'sidekick-subscriber' });
    }
  };
  group.add(notify);
  const current = sessions.get(app);
  if (current) notify(current);
  return () => {
    group.delete(notify);
  };
}

function publish(app: App, session: ActiveSidekick | null): void {
  if (session) sessions.set(app, session);
  else sessions.delete(app);
  const group = listeners.get(app);
  if (!group) return;
  for (const notify of [...group]) {
    if (sessions.get(app) !== (session ?? undefined)) break;
    if (group.has(notify)) notify(session);
  }
}

const flag: FeatureFlag = {
  name: SIDEKICK_FLAG,
  task: 'web-sidekick-integration',
  stage: 'experimental',
  ownerIssue: 4881,
  hub: {
    label: 'AI Sidekick',
    milestone: 'other',
    description: 'On-device AI survey drone with voice/text commands, terraforming, and WebMCP.',
  },
  turnsOn:
    'On-device AI sidekick drone with voice/text commands, terraforming, HUD panel, and WebMCP tools',
  apply(app) {
    if (!app.spec || app.address?.shared) return undefined;
    const simWorker = getBootHostMeta(app)?.getSimWorker?.() ?? null;
    const lookup = new AbortController();
    let controller: SidekickController | undefined;

    void import('../sidekick/boot.ts').then(
      async (boot) => {
        if (lookup.signal.aborted || app.address?.shared) return;
        const ownerId = flagsOn(app.flags, [sidekickBuild]).length
          ? await boot.buildOwner(lookup.signal)
          : undefined;
        if (lookup.signal.aborted || app.address?.shared) return;
        controller = boot.attachSidekick(app, ownerId ? { simWorker, ownerId } : { simWorker });
        if (controller.active) publish(app, { controller, simWorker });
      },
      (err: unknown) => {
        obs.error(err, { source: 'sidekick-flag' });
      },
    );

    return () => {
      if (lookup.signal.aborted) return;
      lookup.abort();
      if (controller && sessions.get(app)?.controller === controller) publish(app, null);
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
