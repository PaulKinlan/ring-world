// Zero-glob pass metadata types and flag filtering shared by `passes.ts`, `renderer.ts`,
// and per-pass tests so tests do not eagerly pull all `src/*/pass.ts` modules via `import.meta.glob`.
import type { RenderPassFactory, RingSpec } from '@arcward/core';

/**
 * Pass flags auto-activated in core when `isClosedCylinderRing(ring)` is true unless opted out
 * via `?flags=no-<flag>` or `?flags=-<flag>` (#2219). Open `ends === 'rim'` rings never create
 * or execute these passes.
 */
export const CLOSED_CYLINDER_AUTO_FLAGS: readonly string[] = [
  'endcap-veil',
  'oneill-mirror-glint',
  'axial-beams',
  'cylinder-cityglow',
  'habitat-lights',
];

const CLOSED_CYLINDER_AUTO_FLAG_SET: ReadonlySet<string> = new Set(CLOSED_CYLINDER_AUTO_FLAGS);

/** True when `ring` describes a closed cylinder (`ends === 'caps'` or Option B `bands > 1`). */
export function isClosedCylinderRing(
  ring: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): boolean {
  return (
    ring?.ends === 'caps' ||
    (typeof ring?.bands === 'number' && Number.isFinite(ring.bands) && ring.bands > 1)
  );
}

function isFlagDisabled(flags: ReadonlySet<string>, flagName: string): boolean {
  return flags.has(`no-${flagName}`) || flags.has(`-${flagName}`);
}

export interface PassModule {
  default: RenderPassFactory;
  /** The pass runs only when this flag is set. */
  flag?: string;
  /** Optional flags that suppress this pass when active (e.g. `atmo-hifi` supersedes M1 sky/atmosphere). */
  supersededBy?: readonly string[];
}

export interface PassEntry {
  /** Folder name, for errors before the pass has a name. */
  id: string;
  module: PassModule;
}

/**
 * The entries that should run with these flags (plus closed-cylinder passes when `ring` closes
 * its ends or enables Option B strips, unless explicitly opted out via `no-<flag>` / `-<flag>`).
 */
export function enabledPasses(
  entries: readonly PassEntry[],
  flags: ReadonlySet<string>,
  ring?: Pick<RingSpec, 'ends' | 'bands'> | null,
): PassEntry[] {
  const autoCylinder = isClosedCylinderRing(ring);
  return entries.filter((e) => {
    if (e.module.supersededBy?.some((f) => flags.has(f))) return false;
    const flagName = e.module.flag;
    if (flagName === undefined || flags.has(flagName)) return true;
    return (
      autoCylinder &&
      CLOSED_CYLINDER_AUTO_FLAG_SET.has(flagName) &&
      !isFlagDisabled(flags, flagName)
    );
  });
}
