// ?flags=cylinder-light-sources (task cylinder-light-sources-shader, decision 2026-12-10-cylinder-light-sources): closed cylinders are lit by their own physical sources (`RingSpec.lightSources`: the star through window strips via mirrors, or an axial lamp) in the sky passes, at the hero tier on `high` quality and the laptop tier on `low`, and in the shared frame light every other lit pass reads (decision 2026-12-11-cylinder-light-sources-in-the-frame-light). Open rings keep their light scheme. The render worker reads the name from the link's flags (app.ts passes every `?flags=` name to the workers): it picks the frame's `lightFill` from it, and the Renderer hands it to the sky and shadow passes through `setRenderFlags`, so this file adds no page code of its own: it registers the name with the Flag Hub and the README flags table, and `cylinderLightSourcesOn` lets the main-thread models that feed render passes through a bridge (arch-sunbeams, starwell-beams, rim-aurora, meteor-shower) sample the same light the frame does (`frameLightAtInto` with the flag). The constant is inlined so the cold-boot chunk does not import `@arcward/render`; `cylinder-light-sources.test.ts` keeps it equal to the render constant.
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CYLINDER_LIGHT_SOURCES_FLAG = 'cylinder-light-sources';

const flag: FeatureFlag = {
  name: CYLINDER_LIGHT_SOURCES_FLAG,
  task: 'cylinder-light-sources-shader',
  turnsOn:
    'Closed cylinders lit by their own sources: sunlight through mirrored window strips, or an axial lamp',
};

export default flag;

/**
 * True when the page's resolved flags (`app.flags`, the same list every worker gets, so it agrees with the render worker's `lightFill` choice) include `cylinder-light-sources`. A value that is not an array (a test stub without `flags`) reads as off.
 */
export function cylinderLightSourcesOn(app: { readonly flags?: unknown }): boolean {
  return Array.isArray(app.flags) && app.flags.includes(CYLINDER_LIGHT_SOURCES_FLAG);
}
