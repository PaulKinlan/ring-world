import { AuthoredVisibility } from '../frame/authored-visibility.ts';
import type { SidekickAuthoredCategory } from './index.ts';

const passNames = {
  builds: 'building',
  markings: 'world-markings',
  cairns: 'signal-cairns',
  avatars: 'explorer-avatars',
} satisfies Record<SidekickAuthoredCategory, string>;
const authored = new Set(Object.values(passNames));

/** Validate the actual draw list after staged boot. Unmounted categories cannot draw. */
export function hideOtherAuthors(
  passes: readonly { readonly name: string; readonly authoredVisibility?: AuthoredVisibility }[],
): () => void {
  const previous = new Map<AuthoredVisibility, boolean>();
  for (const pass of passes) {
    if (!authored.has(pass.name)) continue;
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
