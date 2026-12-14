// Unit tests for default M1.5 visual stack resolution & `render-hifi` umbrella preset
// (decision 2026-12-08-default-m15-visual-stack).
import { parseFlags } from '@arcward/core';
import { PASS_METADATA } from '@arcward/render';
import { describe, expect, it } from 'vitest';
import type { AppOptions } from '../app.ts';
import { RENDER_PASS_FLAGS } from '../flag-hub/render-pass-flags.ts';
import atmoHifiFlag from '../flags/atmo-hifi.ts';
import renderHifiFlag from '../flags/render-hifi.ts';
import { allFlags, flagsOn } from './flags.ts';
import {
  DOCKED_TOOLS_DEFAULT_FLAGS,
  isFlagDisabled,
  LIVING_RING_DEFAULT_FLAGS,
  M15_HIFI_VISUAL_FLAGS,
  resolveBareRootWorkerFlags,
  resolveBrowserDefaultFlags,
  resolveSkeletonDefaultFlags,
  resolveSkeletonWorkerFlags,
  SCENERY_DEFAULT_FLAGS,
  SCENERY_EXTRAS_FLAGS,
  SKELETON_DEFAULT_FLAGS,
  statusText,
  viewSpeedMps,
  WORLD_OBJECTS_DEFAULT_FLAGS,
} from './wire.ts';

it('mounts passive edit renderers even on low-start shared worlds, respecting opt-outs', () => {
  const shared = (search: string) =>
    resolveSkeletonDefaultFlags(parseFlags(search), { lowStart: true, shared: true });
  expect(shared('')).toEqual(expect.arrayContaining(['building', 'digging']));
  for (const flag of ['no-shared-worlds', 'no-shared-edits', 'no-digging']) {
    expect(shared(`?flags=${flag}`)).not.toContain('digging');
  }
  expect(shared('?flags=-building')).not.toContain('building');
});

it('boots the digging bridge for sidekick tasks unless explicitly disabled', () => {
  expect(resolveSkeletonDefaultFlags(parseFlags('?flags=sidekick'))).toContain('digging');
  expect(resolveSkeletonDefaultFlags(parseFlags('?flags=sidekick,no-digging'))).not.toContain(
    'digging',
  );
  expect(resolveSkeletonDefaultFlags(parseFlags(''))).not.toContain('digging');
});

describe('default M1.5 visual stack & render-hifi umbrella', () => {
  it('enables all 16 M1.5 visual flags by default alongside render-terrain and UI/mobile defaults', () => {
    const defaults = resolveSkeletonDefaultFlags(parseFlags(''));
    for (const f of M15_HIFI_VISUAL_FLAGS) {
      expect(defaults).toContain(f);
      expect(SKELETON_DEFAULT_FLAGS).toContain(f);
    }
    expect(defaults).toContain('render-terrain');
    expect(defaults).toContain('ui-onboarding-and-privacy');
    // atmo-hifi strips legacy M1 sky & atmosphere when active so they never double-render.
    const opts = { workerFlags: [...defaults] } as unknown as AppOptions;
    atmoHifiFlag.configure?.(opts);
    expect(opts.workerFlags).toContain('atmo-hifi');
    expect(opts.workerFlags).not.toContain('render-sky');
    expect(opts.workerFlags).not.toContain('render-atmosphere');
  });

  it('disables the entire M1.5 bundle with no-render-hifi or -render-hifi and restores M1 sky/atmo', () => {
    for (const search of ['?flags=no-render-hifi', '?flags=-render-hifi']) {
      const defaults = resolveSkeletonDefaultFlags(parseFlags(search));
      for (const f of M15_HIFI_VISUAL_FLAGS) {
        expect(defaults).not.toContain(f);
      }
      expect(defaults).toContain('render-sky');
      expect(defaults).toContain('render-atmosphere');
      expect(defaults).toContain('render-terrain');
      expect(defaults).toContain('ui-onboarding-and-privacy');
    }
  });

  it('expands ?flags=render-hifi as a true umbrella preset while honoring individual opt-outs', () => {
    const full = resolveSkeletonDefaultFlags(parseFlags('?flags=render-hifi'));
    for (const f of M15_HIFI_VISUAL_FLAGS) {
      expect(full).toContain(f);
    }
    const partial = resolveSkeletonDefaultFlags(
      parseFlags('?flags=render-hifi,no-render-clouds,-taa'),
    );
    expect(partial).not.toContain('render-clouds');
    expect(partial).not.toContain('taa');
    expect(partial).toContain('render-hifi');
    expect(partial).toContain('atmo-hifi');
    expect(partial).toContain('render-water');
    expect(partial).toContain('render-trees');
    expect(partial).toContain('render-ground-cover');
  });

  it('supports individual no-<flag> and -<flag> opt-outs and restores M1 sky/atmo on no-atmo-hifi', () => {
    expect(isFlagDisabled(parseFlags('?flags=no-render-clouds'), 'render-clouds')).toBe(true);
    expect(isFlagDisabled(parseFlags('?flags=-render-clouds'), 'render-clouds')).toBe(true);
    expect(isFlagDisabled(parseFlags('?flags=render-clouds'), 'render-clouds')).toBe(false);

    const noAtmoHifi = resolveSkeletonDefaultFlags(parseFlags('?flags=no-atmo-hifi'));
    expect(noAtmoHifi).not.toContain('atmo-hifi');
    expect(noAtmoHifi).toContain('render-sky');
    expect(noAtmoHifi).toContain('render-atmosphere');
    expect(noAtmoHifi).toContain('render-water');
    expect(noAtmoHifi).toContain('render-trees');

    const minusClouds = resolveSkeletonDefaultFlags(parseFlags('?flags=-render-clouds'));
    expect(minusClouds).not.toContain('render-clouds');
    expect(minusClouds).toContain('render-water');
    expect(minusClouds).toContain('atmo-hifi');
  });

  it('registers render-hifi flag metadata cleanly', () => {
    expect(renderHifiFlag.name).toBe('render-hifi');
    expect(renderHifiFlag.task).toBe('render-hifi-integration');
    expect(renderHifiFlag.turnsOn.length).toBeGreaterThan(0);
  });

  it('guards non-finite inputs, subnormal dtMs overflow, and extreme ts0 in statusText() and viewSpeedMps()', () => {
    expect(statusText('fly', Number.NaN, Number.POSITIVE_INFINITY, 'kalo')).toBe(
      'Flying 0 m/s · height 0.0 m · kalo · scroll changes speed, F walks',
    );
    expect(statusText('fly', -50, 12.34, 'kalo')).toBe(
      'Flying 0 m/s · height 12.3 m · kalo · scroll changes speed, F walks',
    );
    expect(statusText('walk', 0, 0, null as unknown as string)).toBe('Walking ·  · F flies');

    // Normal motion and wrap around circumference.
    const p0 = { ts0: 0, s: 10, u: 0, h: 0 };
    const p1 = { ts0: 0, s: 60, u: 0, h: 0 };
    expect(viewSpeedMps({ pos: p0, t: 1000 }, { pos: p1, t: 1500 }, 65536)).toBeCloseTo(100, 6);

    // Subnormal dtMs must not overflow (d / dtMs) * 1000 to Infinity.
    expect(viewSpeedMps({ pos: p0, t: 0 }, { pos: p1, t: 1e-308 }, 65536)).toBe(0);

    // Extreme finite ts0 = 1e308 with same ts0 (unwrapped) or wrapped circumference stays finite.
    expect(
      viewSpeedMps(
        { pos: { ts0: 1e308, s: 10, u: 0, h: 0 }, t: 0 },
        { pos: { ts0: 1e308, s: 35, u: 0, h: 0 }, t: 500 },
      ),
    ).toBeCloseTo(50, 6);
    const wrappedExtreme = viewSpeedMps(
      { pos: { ts0: 1e308, s: 10, u: 0, h: 0 }, t: 0 },
      { pos: { ts0: 1e308, s: 35, u: 0, h: 0 }, t: 500 },
      65536,
    );
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(wrappedExtreme).toBeCloseTo(50, 6);

    // Nullish / non-finite pos or t returns 0 cleanly.
    expect(
      viewSpeedMps(null as unknown as { pos: typeof p0; t: number }, { pos: p1, t: 1000 }, 65536),
    ).toBe(0);
    expect(
      viewSpeedMps(
        { pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 }, t: 0 },
        { pos: p1, t: 1000 },
        65536,
      ),
    ).toBe(0);

    // Non-quantised circumference must not throw RangeError from deltaPosS inside viewSpeedMps.
    expect(viewSpeedMps({ pos: p0, t: 1000 }, { pos: p1, t: 1500 }, 1000)).toBeCloseTo(100, 6);
    expect(isFlagDisabled(null as unknown as ReadonlySet<string>, 'render-clouds')).toBe(false);
    expect(
      resolveSkeletonDefaultFlags(null as unknown as ReadonlySet<string>).length,
    ).toBeGreaterThan(0);
  });
});

describe('living ring defaults (M3, decision 2026-12-11-flags-on-as-much-as-possible)', () => {
  it('are on with a bare link and reach the workers through SKELETON_DEFAULT_FLAGS', () => {
    const on = resolveSkeletonDefaultFlags(new Set());
    for (const f of LIVING_RING_DEFAULT_FLAGS) {
      expect(SKELETON_DEFAULT_FLAGS).toContain(f);
      expect(on).toContain(f);
    }
  });

  it('are all left out on a low-quality start, while the M1.5 stack stays', () => {
    const on = resolveSkeletonDefaultFlags(new Set(), { lowStart: true });
    for (const f of LIVING_RING_DEFAULT_FLAGS) expect(on).not.toContain(f);
    expect(on).toContain('render-hifi');
    expect(on).toContain('render-terrain');
  });

  it('go off one at a time, all at once with no-living-ring, and with the M1.5 stack', () => {
    const one = resolveSkeletonDefaultFlags(new Set(['no-fauna']));
    expect(one).not.toContain('fauna');
    expect(one).toContain('weather');
    for (const umbrella of ['no-living-ring', '-living-ring', 'no-render-hifi']) {
      const on = resolveSkeletonDefaultFlags(new Set([umbrella]));
      for (const f of LIVING_RING_DEFAULT_FLAGS) expect(on).not.toContain(f);
    }
  });
});

describe('scenery defaults (decision 2026-12-11-scenery-extras-on)', () => {
  it('are render passes only: each name is a pass flag and none has a page file', () => {
    const passFlags = new Set(Object.values(PASS_METADATA).map((m) => m.flag));
    const pageFlags = new Set(allFlags().map((f) => f.name));
    for (const f of SCENERY_DEFAULT_FLAGS) {
      expect(passFlags.has(f), `${f} must be a render pass flag`).toBe(true);
      expect(pageFlags.has(f), `${f} must not have a page file`).toBe(false);
    }
    expect(new Set(SCENERY_DEFAULT_FLAGS).size).toBe(SCENERY_DEFAULT_FLAGS.length);
  });

  it('are on with a bare link and off on a low-quality start', () => {
    const on = resolveSkeletonDefaultFlags(new Set());
    const low = resolveSkeletonDefaultFlags(new Set(), { lowStart: true });
    for (const f of SCENERY_DEFAULT_FLAGS) {
      expect(on).toContain(f);
      expect(low).not.toContain(f);
    }
  });

  it('keeps arch-optics on and demotes the 50 noisy scenery passes to opt-in / ?flags=scenery (#5374)', () => {
    expect(SCENERY_DEFAULT_FLAGS).toEqual(['arch-optics']);
    expect(SCENERY_EXTRAS_FLAGS).toHaveLength(50);

    const bare = resolveSkeletonDefaultFlags(new Set());
    expect(bare).toContain('arch-optics');
    for (const f of SCENERY_EXTRAS_FLAGS) {
      expect(bare).not.toContain(f);
    }

    expect(resolveSkeletonDefaultFlags(new Set(['no-arch-optics']))).not.toContain('arch-optics');
    for (const umbrella of ['no-scenery', '-scenery', 'no-render-hifi']) {
      const on = resolveSkeletonDefaultFlags(new Set([umbrella]));
      for (const f of SCENERY_DEFAULT_FLAGS) expect(on).not.toContain(f);
    }
    // ?flags=scenery expands all 50 opt-in scenery extras while still honoring no-<name> opt-outs.
    const sceneryBundle = resolveSkeletonDefaultFlags(new Set(['scenery', 'no-green-flash']));
    expect(sceneryBundle).not.toContain('green-flash');
    expect(sceneryBundle).toContain('sky-rainbow');
    expect(sceneryBundle).toContain('valley-mist');
    // The living ring has its own switch.
    expect(resolveSkeletonDefaultFlags(new Set(['no-scenery']))).toContain('fauna');
  });

  it('leaves out passes that clash with decisions or duplicate something already on', () => {
    for (const f of [
      'sea-phosphor', // demoted spectacle (#5374): still opt-in via ?flags=sea-phosphor or ?flags=scenery
      'ice-halo', // duplicate of halo-sundogs
      'eclipse-corona', // sky-delighters already draws the eclipse corona
      'cloud-virga', // disabled by default (#5223); still opt-in via ?flags=cloud-virga
      'debug-grid',
    ]) {
      expect(SCENERY_DEFAULT_FLAGS).not.toContain(f);
    }
  });

  it('keeps Flag Hub RENDER_PASS_FLAGS strictly 1:1 with @arcward/render PASS_METADATA (#5002)', () => {
    const expected = Object.keys(PASS_METADATA)
      .sort()
      .map((id) => [id, PASS_METADATA[id]?.flag] as const);
    expect(RENDER_PASS_FLAGS).toEqual(expected);
  });
});

describe('default Craft 3D model pass wiring across quality tiers (#4854)', () => {
  it('enables the `models` flag & pass on Desktop High bare / and enables craft-only `models` pass on Low Quality', () => {
    const registered = allFlags();
    const highReq = parseFlags('');
    const highDefaults = resolveSkeletonDefaultFlags(highReq);
    const highOn = flagsOn([...highReq, ...highDefaults], registered);
    const highWorker = resolveSkeletonWorkerFlags({
      requested: highReq,
      defaults: highDefaults,
      on: highOn,
    });
    expect(highDefaults).toContain('models');
    expect(highOn.some((f) => f.name === 'models')).toBe(true);
    expect(highWorker.workerFlags).toContain('models');
    expect(highWorker.craftNeedsModelsPass).toBe(true);

    const lowReq = parseFlags('');
    const lowDefaults = resolveSkeletonDefaultFlags(lowReq, { lowStart: true });
    const lowOn = flagsOn([...lowReq, ...lowDefaults], registered);
    const lowWorker = resolveSkeletonWorkerFlags({
      requested: lowReq,
      defaults: lowDefaults,
      on: lowOn,
    });
    expect(lowDefaults).not.toContain('models');
    expect(lowOn.some((f) => f.name === 'models')).toBe(false);
    expect(lowWorker.lazyWorkerFlags).toContain('craft');
    expect(lowWorker.craftNeedsModelsPass).toBe(true);
    expect(lowWorker.workerFlags).toContain('models');
  });

  it('respects explicit ?flags=no-models and leaves `models` off Low quality when ?flags=no-craft is set', () => {
    const registered = allFlags();
    const noModelsReq = parseFlags('?flags=no-models');
    const noModelsDefaults = resolveSkeletonDefaultFlags(noModelsReq, { lowStart: true });
    const noModelsOn = flagsOn([...noModelsReq, ...noModelsDefaults], registered);
    const noModelsWorker = resolveSkeletonWorkerFlags({
      requested: noModelsReq,
      defaults: noModelsDefaults,
      on: noModelsOn,
    });
    expect(noModelsWorker.craftNeedsModelsPass).toBe(false);
    expect(noModelsWorker.workerFlags).not.toContain('models');

    const noCraftReq = parseFlags('?flags=no-craft');
    const noCraftDefaults = resolveSkeletonDefaultFlags(noCraftReq, { lowStart: true });
    const noCraftOn = flagsOn([...noCraftReq, ...noCraftDefaults], registered);
    const noCraftWorker = resolveSkeletonWorkerFlags({
      requested: noCraftReq,
      defaults: noCraftDefaults,
      on: noCraftOn,
      hud: false,
    });
    expect(noCraftWorker.craftNeedsModelsPass).toBe(false);
    expect(noCraftWorker.workerFlags).not.toContain('models');

    const explicitCraftReq = parseFlags('?flags=craft');
    const explicitCraftDefaults = resolveSkeletonDefaultFlags(explicitCraftReq, { lowStart: true });
    const explicitCraftOn = flagsOn([...explicitCraftReq, ...explicitCraftDefaults], registered);
    const explicitCraftWorker = resolveSkeletonWorkerFlags({
      requested: explicitCraftReq,
      defaults: explicitCraftDefaults,
      on: explicitCraftOn,
      hud: false,
    });
    expect(explicitCraftWorker.craftNeedsModelsPass).toBe(true);
    expect(explicitCraftWorker.workerFlags).toContain('models');
  });
});

describe('tool-docked default flags & traversal-feel parity (#5006, #5374)', () => {
  it('keeps a11y-settings, serene baseline, and lazy M2 launchers on bare / while demoting gear, system-space, signal-cairns, and rim-ascender to opt-in', () => {
    const bare = resolveSkeletonDefaultFlags(new Set());
    const low = resolveSkeletonDefaultFlags(new Set(), { lowStart: true });
    expect(DOCKED_TOOLS_DEFAULT_FLAGS).toEqual(['a11y-settings']);
    for (const flag of DOCKED_TOOLS_DEFAULT_FLAGS) {
      expect(SKELETON_DEFAULT_FLAGS).toContain(flag);
      expect(bare).toContain(flag);
      expect(low).not.toContain(flag);
      expect(resolveSkeletonDefaultFlags(new Set([`no-${flag}`]))).not.toContain(flag);
      expect(resolveSkeletonDefaultFlags(new Set([`-${flag}`]))).not.toContain(flag);
    }

    // Serene baseline and M2 lazy bare-dock launchers remain active on bare /.
    for (const kept of [
      'micro-life',
      'sky-delighters',
      'render-waterfalls',
      'fauna',
      'models',
      'echo-stones',
      'weather',
      'underground-caves',
    ]) {
      expect(bare).toContain(kept);
    }
    const lazyBare = resolveBareRootWorkerFlags(new Set());
    for (const launcher of ['craft', 'digging', 'world-markings']) {
      expect(lazyBare).toContain(launcher);
    }

    // Demoted tools and secondary flags stay off on bare / and activate cleanly via ?flags=<name>.
    const registered = allFlags();
    const bareFlagNames = new Set(flagsOn(bare, registered).map((f) => f.name));
    for (const demoted of [
      'gear',
      'system-space',
      'signal-cairns',
      'rim-ascender',
      'chord-drive',
      'coriolis-hops',
      'expedition-journal',
      'field-guide',
      'field-journal',
      'flight-autopilot',
      'hydro-skimmer',
      'migration-flocks',
      'overview-plants',
      'physical-artifacts',
      'ring-atlas',
      'ring-minimap',
      'ring-thermals',
      'shared-edits',
      'shared-world-sync',
      'sky-living-artefact-signals',
      'sound-mixer',
      'terminator-weather',
      'world-lab',
    ]) {
      expect(SKELETON_DEFAULT_FLAGS).not.toContain(demoted);
      expect(bare).not.toContain(demoted);
      expect(bareFlagNames.has(demoted)).toBe(false);
      const explicitOn = new Set(flagsOn([demoted], registered).map((f) => f.name));
      expect(explicitOn.has(demoted)).toBe(true);
    }

    // Active `#5375` / `#5490` / `#5378` bare `/` guardrails stay ON by default.
    expect(bareFlagNames.has('live-presence')).toBe(true);
    expect(bareFlagNames.has('echo-stones')).toBe(true);
    expect(bareFlagNames.has('world-screens')).toBe(true);

    expect(SKELETON_DEFAULT_FLAGS).toContain('traversal-feel');
    expect(bare).toContain('traversal-feel');
    expect(resolveSkeletonDefaultFlags(new Set(['no-traversal-feel']))).not.toContain(
      'traversal-feel',
    );
  });

  it('graduates hero-landmarks, habitat-lights, season-look, vista-hunts, and first-lap onto bare / while keeping lowStart and opt-out gates clean (#5375, #4853)', () => {
    const registered = allFlags();
    for (const renderName of ['hero-landmarks', 'habitat-lights', 'season-look'] as const) {
      expect(LIVING_RING_DEFAULT_FLAGS).toContain(renderName);
      expect(SKELETON_DEFAULT_FLAGS).toContain(renderName);

      expect(resolveSkeletonDefaultFlags(new Set(), { lowStart: false })).toContain(renderName);
      expect(resolveSkeletonDefaultFlags(new Set(), { lowStart: true })).not.toContain(renderName);
      expect(resolveBrowserDefaultFlags(new Set(), '?q=low')).not.toContain(renderName);
      expect(resolveBrowserDefaultFlags(new Set(), '')).toContain(renderName);

      expect(resolveSkeletonDefaultFlags(parseFlags(`?flags=no-${renderName}`))).not.toContain(
        renderName,
      );
      expect(resolveSkeletonDefaultFlags(parseFlags(`?flags=-${renderName}`))).not.toContain(
        renderName,
      );
    }

    const defaultActive = new Set(flagsOn([], registered).map((f) => f.name));
    for (const uiName of ['vista-hunts', 'first-lap'] as const) {
      expect(SKELETON_DEFAULT_FLAGS).not.toContain(uiName);
      expect(defaultActive.has(uiName)).toBe(true);
      expect(flagsOn([`no-${uiName}`], registered).some((f) => f.name === uiName)).toBe(false);
      expect(flagsOn([`-${uiName}`], registered).some((f) => f.name === uiName)).toBe(false);
    }

    expect(defaultActive.has('arch-telescope')).toBe(false);
    expect(SKELETON_DEFAULT_FLAGS).not.toContain('arch-telescope');
    expect(flagsOn(['arch-telescope'], registered).some((f) => f.name === 'arch-telescope')).toBe(
      true,
    );
    expect(DOCKED_TOOLS_DEFAULT_FLAGS).toEqual(['a11y-settings']);
  });

  it('graduates world-screens with lowStart bypass and keeps glass-hud opt-in (#5378)', () => {
    const registered = allFlags();
    expect(WORLD_OBJECTS_DEFAULT_FLAGS).toContain('world-screens');
    expect(SKELETON_DEFAULT_FLAGS).toContain('world-screens');
    expect(resolveSkeletonDefaultFlags(new Set(), { lowStart: false })).toContain('world-screens');
    expect(resolveSkeletonDefaultFlags(new Set(), { lowStart: true })).not.toContain(
      'world-screens',
    );
    expect(resolveBrowserDefaultFlags(new Set(), '?q=low')).not.toContain('world-screens');
    expect(resolveBrowserDefaultFlags(new Set(), '')).toContain('world-screens');
    expect(resolveSkeletonDefaultFlags(parseFlags('?flags=no-world-screens'))).not.toContain(
      'world-screens',
    );
    expect(resolveSkeletonDefaultFlags(parseFlags('?flags=-world-screens'))).not.toContain(
      'world-screens',
    );

    const skeletonActive = new Set(
      flagsOn(resolveSkeletonDefaultFlags(new Set()), registered).map((f) => f.name),
    );
    expect(skeletonActive.has('world-screens')).toBe(true);
    expect(skeletonActive.has('glass-hud')).toBe(false);
    expect(flagsOn([], registered).some((f) => f.name === 'glass-hud')).toBe(false);
    expect(SKELETON_DEFAULT_FLAGS).not.toContain('glass-hud');
    expect(PASS_METADATA['glass-hud']).toEqual({ flag: 'glass-hud' });
    expect(RENDER_PASS_FLAGS).toContainEqual(['glass-hud', 'glass-hud']);
    expect(flagsOn(['glass-hud'], registered).some((f) => f.name === 'glass-hud')).toBe(true);
  });

  it('graduates transit, building, and lore-decoder into world-objects defaults with lowStart bypass and no-<flag> opt-outs (#5905)', () => {
    const registered = allFlags();
    const bareDefaults = resolveSkeletonDefaultFlags(new Set(), { lowStart: false });
    const lowDefaults = resolveSkeletonDefaultFlags(new Set(), { lowStart: true });
    const activeDefaultNames = new Set(flagsOn(bareDefaults, registered).map((f) => f.name));

    for (const name of ['transit', 'building', 'lore-decoder'] as const) {
      expect(WORLD_OBJECTS_DEFAULT_FLAGS).toContain(name);
      expect(SKELETON_DEFAULT_FLAGS).toContain(name);
      expect(bareDefaults).toContain(name);
      expect(lowDefaults).not.toContain(name);
      expect(resolveBrowserDefaultFlags(new Set(), '')).toContain(name);
      expect(resolveBrowserDefaultFlags(new Set(), '?q=low')).not.toContain(name);
      expect(activeDefaultNames.has(name)).toBe(true);

      const optedOutNo = resolveSkeletonDefaultFlags(parseFlags(`?flags=no-${name}`));
      const optedOutMinus = resolveSkeletonDefaultFlags(parseFlags(`?flags=-${name}`));
      expect(optedOutNo).not.toContain(name);
      expect(optedOutMinus).not.toContain(name);
      expect(flagsOn(optedOutNo, registered).some((f) => f.name === name)).toBe(false);
    }
  });
});
