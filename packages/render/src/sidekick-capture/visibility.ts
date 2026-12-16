import { AuthoredVisibility } from '../frame/authored-visibility.ts';
import type { Renderer } from '../frame/renderer.ts';
import type { SidekickAuthoredCategory, SidekickCaptureHost } from './index.ts';

const passNames = {
  builds: 'building',
  markings: 'world-markings',
  cairns: 'signal-cairns',
  avatars: 'explorer-avatars',
} satisfies Record<SidekickAuthoredCategory, string>;
const auditedPasses = new Set(Object.values(passNames));

/** Arm only this handler's shot, never live frames during boot or async readback. */
export function createGuardedCapture(
  renderer: Pick<Renderer, 'captureOneShot'>,
): Pick<SidekickCaptureHost, 'visibilityGuard' | 'captureOneShot'> {
  let armed = false;
  return {
    visibilityGuard: {
      coveredCategories: Object.keys(passNames) as SidekickAuthoredCategory[],
      hideOthers() {
        armed = true;
        return () => {
          armed = false;
        };
      },
    },
    async captureOneShot(opts) {
      if (!armed) return renderer.captureOneShot(opts);
      let guarded = false;
      const frame = await renderer.captureOneShot(opts, (passes) => {
        const restore = hideOtherAuthors(passes);
        guarded = true;
        return restore;
      });
      if (!guarded)
        throw new Error('sidekick capture fail-closed: renderer skipped visibility guard');
      return frame;
    },
  };
}

/** Validate the actual draw list after staged boot. Unmounted categories cannot draw. */
export function hideOtherAuthors(
  passes: readonly { readonly name: string; readonly authoredVisibility?: AuthoredVisibility }[],
): () => void {
  const previous = new Map<AuthoredVisibility, boolean>();
  for (const pass of passes) {
    // Absence from the audited list is not evidence of safety. Even terrain and trees
    // can encode edits, so refuse the whole shot before drawing any unknown pass.
    if (!auditedPasses.has(pass.name)) {
      throw new Error(`sidekick capture fail-closed: unaudited pass ${pass.name}`);
    }
    const filter = pass.authoredVisibility;
    if (!(filter instanceof AuthoredVisibility)) {
      throw new Error(`sidekick capture fail-closed: missing ${pass.name} visibility filter`);
    }
    previous.set(filter, filter.onlyLocal);
  }
  for (const filter of previous.keys()) filter.onlyLocal = true;
  return () => {
    for (const [filter, value] of previous) filter.onlyLocal = value;
  };
}
