// ?flags=shared-edits (Multiplayer Phase-3 Shared World Digging & Building Bridge):
// Lazy-loaded optimistic local delta overlay + server ack/rollback + WCAG 2.2 AA HUD pill
// (`Alt+Shift+X`), enforcing strict zero-network silence on `/r/` untouched worlds.
// #4765: Explicit `?flags=shared-edits` loads eagerly; bare `/` (/r/) mounts a lightweight pill
// stub until clicked, Alt+Shift+X pressed, an edit op fires, or `/w/<ring>` opens.
import type { SharedEditsController } from '../shared-edits/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
import { mountPlayerReports } from './player-reports.ts';

/** Canonical query flag enabling Phase-3 shared-world digging/building sync (`?flags=shared-edits`). */
export const SHARED_EDITS_FLAG = 'shared-edits';

const flag: FeatureFlag = {
  name: SHARED_EDITS_FLAG,
  task: 'feat-web-shared-edits',
  hub: {
    label: 'Shared Edits',
    milestone: 'other',
    description:
      'Phase-3 collaborative synced digging & building on /w/ shared worlds with optimistic rollback (Alt+Shift+X).',
  },
  turnsOn:
    'Phase-3 shared-world digging & building optimistic delta sync, server rollback & AI edit filter (Alt+Shift+X, /w/ only)',
  apply(app) {
    let stopped = false;
    let ctrl: SharedEditsController | null = null;
    let stopStub: (() => void) | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(SHARED_EDITS_FLAG);

    // Shared worlds on: players can report what others build (#5898, docs/ops/moderation.md).
    const stopReports = explicit ? mountPlayerReports(app) : undefined;
    if (explicit) {
      void import('../shared-edits/boot.ts')
        .then(({ attachSharedEdits }) => {
          if (stopped) return;
          ctrl = attachSharedEdits(app, { mountTrigger: true });
        })
        .catch((err: unknown) => {
          if (!stopped) reportLazyImportError(err, 'shared-edits-flag');
        });
    } else {
      void import('../shared-edits/stub.ts')
        .then(({ attachSharedEditsStub }) => {
          if (stopped) return;
          stopStub = attachSharedEditsStub(app, { mountTrigger: false });
        })
        .catch((err: unknown) => {
          if (!stopped) reportLazyImportError(err, 'shared-edits-flag');
        });
    }

    return () => {
      stopped = true;
      stopReports?.();
      stopStub?.();
      stopStub = undefined;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
