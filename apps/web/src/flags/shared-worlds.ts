// Umbrella flag for /w/<ring> shared worlds (task web-shared-worlds-bundle, #5907):
// Automatically turns on shared-world-sync, shared-edits, explorer-avatars, and shared-directory
// when a /w/ shared world opens, while keeping /, /r/, and ?flags=no-shared-worlds 100% silent
// (zero extra bundle chunks loaded, zero DOM, zero /_/w/ network requests).
import { parseFlags } from '@arcward/core';
import type { App, AppOptions } from '../app.ts';
import { isSharedRoutePath } from '../base-path.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

/** Umbrella flag enabling all /w/ shared-world features without extra query parameters. */
export const SHARED_WORLDS_FLAG = 'shared-worlds';

/** Child flags enabled automatically on /w/ when `shared-worlds` is active. */
export const SHARED_WORLDS_CHILD_FLAGS = [
  'shared-world-sync',
  'shared-edits',
  'explorer-avatars',
  'shared-directory',
] as const;

const isSharedPath = (p: string | null | undefined): boolean => isSharedRoutePath(p);

const readLoc = <K extends 'pathname' | 'search'>(key: K): string => {
  try {
    if (typeof window !== 'undefined' && typeof window.location?.[key] === 'string') {
      return window.location[key];
    }
    if (typeof globalThis.location?.[key] === 'string') {
      return globalThis.location[key];
    }
  } catch {
    // Ignore cross-origin or synthetic location errors.
  }
  return key === 'pathname' ? '/r/' : '';
};

function sharedSkyApplies(opts: AppOptions): boolean {
  if (!isSharedPath(opts.location?.pathname ?? readLoc('pathname'))) return false;
  const asked = parseFlags(opts.location?.search ?? readLoc('search'));
  return !asked.has(`no-${SHARED_WORLDS_FLAG}`) && !asked.has(`-${SHARED_WORLDS_FLAG}`);
}

const flag: FeatureFlag = {
  name: SHARED_WORLDS_FLAG,
  stage: 'core',
  task: 'web-shared-worlds-bundle',
  defaultEnabled: true,
  sharedRouteOnly: true,
  bootWorkerFlags: ['shared-world-sync', 'shared-edits', 'explorer-avatars', 'shared-directory'],
  bootPorts: [
    { worker: 'render', token: '__arcwardExplorerAvatarsPort', unlessFlag: 'explorer-avatars' },
  ],
  hub: {
    label: 'Shared Worlds',
    milestone: 'other',
    description:
      'Turns on shared cairns/markings sync, shared edits, explorer avatars, and the shared worlds directory on /w/ worlds (?flags=no-shared-worlds to disable).',
  },
  turnsOn:
    'Shared worlds bundle (/w/ only): shared-world-sync, shared-edits, explorer-avatars, and shared-directory (silent on /r/ and /; ?flags=no-shared-worlds disables all four)',
  configure(opts) {
    // Everyone in a shared world is under the same sky (design 79): it keeps ring time.
    if (sharedSkyApplies(opts)) opts.ringRealTime = true;
    return configureDeclarativeBoot(flag, opts);
  },
  apply(app: App) {
    let renderPort = claimBootPort(app, '__arcwardExplorerAvatarsPort');
    let stopped = false;
    let activated = false;
    let offRing: (() => void) | undefined;
    let stopChildren: (() => void) | undefined;

    const activate = () => {
      if (stopped || activated) return;
      activated = true;
      try {
        offRing?.();
      } catch {
        // Ignore unsubscribe throws.
      }
      offRing = undefined;
      const port = renderPort;
      renderPort = null;
      void import('./shared-worlds/apply.ts').then(
        ({ activateSharedWorldsChildren }) => {
          if (stopped) {
            closeBootPortQuietly(port);
            return;
          }
          stopChildren = activateSharedWorldsChildren(app, port);
        },
        () => closeBootPortQuietly(port),
      );
    };

    if (app?.address?.shared === true || isSharedPath(readLoc('pathname'))) {
      activate();
    } else if (typeof app?.onRingChange === 'function') {
      try {
        offRing = app.onRingChange((u) => {
          if (!stopped && (u?.address?.shared === true || isSharedPath(readLoc('pathname')))) {
            activate();
          }
        });
      } catch {
        offRing = undefined;
      }
    }

    return () => {
      if (stopped) return;
      stopped = true;
      try {
        offRing?.();
      } catch {
        // Ignore teardown throws.
      }
      offRing = undefined;
      closeBootPortQuietly(renderPort);
      renderPort = null;
      stopChildren?.();
      stopChildren = undefined;
    };
  },
};

export default flag;
