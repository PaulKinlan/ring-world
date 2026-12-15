// ?flags=mobile-shell (task mobile-shell, issue #378): the page behaves on a phone. Full
// screen, landscape, wake lock and no stray browser gestures (src/mobile/shell.ts).
// It is one of the skeleton's default flags, so it is considered on every page, but the
// shell installs only where the primary pointer is coarse, unless `mobile-shell` is in the
// link (desktop testing). `?flags=no-mobile-shell` turns it off everywhere.
import { parseFlags } from '@arcward/core';
import { isCoarsePointer } from '../mobile/coarse-pointer.ts';
import { installMobileShell, type MobileShell } from '../mobile/shell.ts';
import {
  type FeatureFlag,
  getBootHostMeta,
  getBootInitialSearch,
} from '../skeleton/flag-helpers.ts';

export const MOBILE_SHELL_FLAG = 'mobile-shell';
const SHARED_AUDIO_PEEK_SYMBOL = Symbol.for('arcward.audio.peekSharedAudioGestureContext');

/** Whether the shell goes on: forced by the link, or a coarse primary pointer. */
export function wantsMobileShell(
  search: string,
  win: { matchMedia?(q: string): { matches: boolean } } = globalThis,
): boolean {
  const flags = parseFlags(search);
  if (flags.has(`no-${MOBILE_SHELL_FLAG}`)) return false;
  return flags.has(MOBILE_SHELL_FLAG) || isCoarsePointer(win);
}

let shell: MobileShell | undefined;

function disposeShell(mine: MobileShell): void {
  mine.dispose();
  if (shell === mine) shell = undefined;
}

/** Resumes an already-created suspended shared AudioContext inside the tap gesture without allocating one, importing audio/boot-shared, or blocking `shell.start()`. */
function startSharedAudio(): void {
  const peek = (globalThis as unknown as Record<symbol, (() => AudioContext | null) | undefined>)[
    SHARED_AUDIO_PEEK_SYMBOL
  ];
  const ctx = typeof peek === 'function' ? peek() : null;
  if (ctx?.state !== 'suspended' || typeof ctx.resume !== 'function') return;
  void Promise.resolve(ctx.resume()).catch(() => {});
}

const flag: FeatureFlag = {
  name: MOBILE_SHELL_FLAG,
  defaults: { group: 'core', order: 2 },
  coarsePointerOnly: true,
  task: 'mobile-shell',
  hub: {
    label: 'Mobile Shell',
    milestone: 'm5-survival-inventory',
    description: 'Fullscreen phone shell, landscape orientation, wake lock & pinch guard.',
  },
  turnsOn:
    'phone mode: full screen, landscape lock, wake lock, no scroll or zoom (on by default on touch devices)',
  configure(opts) {
    // Before boot, so the canvas is the right size from the first resize message.
    shell?.dispose();
    shell = undefined;
    const hasWebGPU = opts.hasWebGPU ?? (typeof navigator !== 'undefined' && 'gpu' in navigator);
    if (!hasWebGPU) return undefined;
    const search = (opts.location ?? globalThis.location).search;
    if (!wantsMobileShell(search)) return undefined;
    const mine = installMobileShell(document, {
      canvas: opts.canvas,
      startAudio: startSharedAudio,
    });
    shell = mine;
    return () => disposeShell(mine);
  },
  apply(app) {
    if (shell) {
      const mine = shell;
      return () => disposeShell(mine);
    }
    const meta = getBootHostMeta(app);
    const hasWebGPU = meta?.hasWebGPU ?? (typeof navigator !== 'undefined' && 'gpu' in navigator);
    const canvas =
      meta?.canvas ??
      (typeof document !== 'undefined'
        ? (document.querySelector('canvas') as HTMLElement | null)
        : null);
    const search = getBootInitialSearch(app);
    if (!hasWebGPU || !canvas || !wantsMobileShell(search)) return undefined;
    const mine = installMobileShell(document, { canvas, startAudio: startSharedAudio });
    shell = mine;
    return () => disposeShell(mine);
  },
};

export default flag;
