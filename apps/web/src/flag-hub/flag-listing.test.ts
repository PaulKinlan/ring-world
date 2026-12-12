// The Flag Hub settings list is derived from each flag file's own `hub` listing (docs/ops/skeleton.md), so these checks police the listings and what is derived from them.
import { FLAG_HUB_MILESTONES } from '@arcward/ui';
import { describe, expect, it } from 'vitest';
import { allFlags } from '../skeleton/flags.ts';
import {
  buildWebEntries,
  WAVE_600_700_RENDER_SPECTACLE_ENTRIES,
  WEB_FLAG_HUB_ENTRIES,
} from './presets.ts';
import { RENDER_PASS_FLAGS } from './render-pass-flags.ts';

const MILESTONE_IDS: ReadonlySet<string> = new Set(FLAG_HUB_MILESTONES.map((m) => m.id));
const FLAG_NAMES: ReadonlySet<string> = new Set(allFlags().map((f) => f.name));
const PASS_FLAG_NAMES: ReadonlySet<string> = new Set(RENDER_PASS_FLAGS.map(([, flag]) => flag));

describe('flag file hub listings', () => {
  it('names a real milestone in every listing', () => {
    const bad = allFlags()
      .filter((f) => f.hub !== undefined && !MILESTONE_IDS.has(f.hub.milestone))
      .map((f) => `${f.name}: ${String(f.hub?.milestone)}`);
    expect(bad, 'hub.milestone must be an id from FLAG_HUB_MILESTONES').toEqual([]);
  });

  it('gives every listing a label and every implied flag a flag file', () => {
    for (const flag of allFlags()) {
      if (flag.hub === undefined) continue;
      expect(flag.hub.label.trim().length, `${flag.name}: empty label`).toBeGreaterThan(0);
      for (const implied of flag.hub.implies ?? []) {
        expect(
          FLAG_NAMES.has(implied),
          `${flag.name} implies ${implied}, which has no flag file`,
        ).toBe(true);
      }
    }
  });

  it('lists an entry only for a name that has a flag file or is a render pass flag', () => {
    const orphans = WEB_FLAG_HUB_ENTRIES.filter(
      (e) => !FLAG_NAMES.has(e.id) && !PASS_FLAG_NAMES.has(e.id),
    ).map((e) => e.id);
    expect(orphans, 'an entry with no flag file and no render pass behind it').toEqual([]);
    const strayWave = WAVE_600_700_RENDER_SPECTACLE_ENTRIES.filter(
      (e) => !PASS_FLAG_NAMES.has(e.id),
    ).map((e) => e.id);
    expect(strayWave, 'a render spectacle entry with no render pass behind it').toEqual([]);
  });

  it('derives each listing field for field, defaulting the description to turnsOn', () => {
    const byId = new Map(buildWebEntries().map((e) => [e.id, e]));
    let listed = 0;
    for (const flag of allFlags()) {
      if (flag.hub === undefined) continue;
      listed++;
      expect(byId.get(flag.name)).toEqual({
        id: flag.name,
        label: flag.hub.label,
        milestone: flag.hub.milestone,
        description: flag.hub.description ?? flag.turnsOn,
        ...(flag.hub.implies === undefined ? {} : { implies: flag.hub.implies }),
      });
    }
    // A scan that listed nothing would pass vacuously.
    expect(listed).toBeGreaterThan(50);
  });

  it('lists each flag file once and lists listed flags before discovered ones', () => {
    const ids = WEB_FLAG_HUB_ENTRIES.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const firstUnlisted = ids.findIndex(
      (id) => allFlags().find((f) => f.name === id)?.hub === undefined,
    );
    const lastListed = ids.findLastIndex(
      (id) => allFlags().find((f) => f.name === id)?.hub !== undefined,
    );
    expect(lastListed).toBeLessThan(firstUnlisted);
  });

  it('covers every core milestone and the flags the settings UI is known to offer', () => {
    for (const milestone of FLAG_HUB_MILESTONES.filter((m) => m.id !== 'other')) {
      expect(
        WEB_FLAG_HUB_ENTRIES.filter((e) => e.milestone === milestone.id).length,
        milestone.id,
      ).toBeGreaterThanOrEqual(8);
    }
    const ids = new Set(WEB_FLAG_HUB_ENTRIES.map((e) => e.id));
    for (const required of [
      'craft',
      'models',
      'chord-drive',
      'digging',
      'arch-sightlines',
      'gear',
      'audio-stings',
      'audio-soundscape',
      'audio-ambience',
      'fauna',
      'ecology',
      'caves-lighting',
      'underground-caves',
      'lore-decoder',
      'transit',
      'building',
      'survival',
      'signal-cairns',
      'echo-stones',
      'world-markings',
      'weather',
      'weather-precip',
      'terminator-weather',
      'overview-plants',
      'render-hifi',
      'atmo-hifi',
      'shader-debug',
      'system-space',
      'a11y-settings',
      'ui-survey-callouts',
      'mobile-shell',
    ]) {
      expect(ids.has(required), required).toBe(true);
    }
  });
});
