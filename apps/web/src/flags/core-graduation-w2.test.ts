// Deterministic unit tests for Wave 2 core flag graduation
// (craft, field-guide, expedition-journal, ring-minimap, flight-autopilot).
import { describe, expect, it } from 'vitest';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import craftFlag, { CRAFT_FLAG } from './craft.ts';
import expeditionJournalFlag, { EXPEDITION_JOURNAL_FLAG } from './expedition-journal.ts';
import fieldGuideFlag, { FIELD_GUIDE_FLAG } from './field-guide.ts';
import flightAutopilotFlag, { FLIGHT_AUTOPILOT_FLAG } from './flight-autopilot.ts';
import ringMinimapFlag, { RING_MINIMAP_FLAG } from './ring-minimap.ts';

const WAVE2_GRADUATED_FLAGS = [
  { flag: craftFlag, name: CRAFT_FLAG },
  { flag: fieldGuideFlag, name: FIELD_GUIDE_FLAG },
  { flag: expeditionJournalFlag, name: EXPEDITION_JOURNAL_FLAG },
  { flag: ringMinimapFlag, name: RING_MINIMAP_FLAG },
  { flag: flightAutopilotFlag, name: FLIGHT_AUTOPILOT_FLAG },
] as const;

describe('Wave 2 core craft & exploration flag graduation', () => {
  it('marks all 5 Wave 2 flags defaultEnabled: true while keeping SKELETON_DEFAULT_FLAGS slim and configure() undefined', () => {
    const registered = allFlags();
    const defaultActive = new Set(flagsOn([], registered).map((f) => f.name));

    for (const { flag, name } of WAVE2_GRADUATED_FLAGS) {
      expect(flag.name).toBe(name);
      expect(flag.defaultEnabled).toBe(true);
      expect(flag.configure).toBeUndefined();
      expect(SKELETON_DEFAULT_FLAGS).not.toContain(name);
      expect(defaultActive.has(name)).toBe(true);
    }
  });

  it('honors both no-<name> and -<name> opt-outs independently per Wave 2 flag', () => {
    const registered = allFlags();

    for (const { name } of WAVE2_GRADUATED_FLAGS) {
      const noOpt = flagsOn([`no-${name}`], registered).map((f) => f.name);
      expect(noOpt).not.toContain(name);
      for (const other of WAVE2_GRADUATED_FLAGS) {
        if (other.name !== name) expect(noOpt).toContain(other.name);
      }

      const dashOpt = flagsOn([`-${name}`], registered).map((f) => f.name);
      expect(dashOpt).not.toContain(name);
      for (const other of WAVE2_GRADUATED_FLAGS) {
        if (other.name !== name) expect(dashOpt).toContain(other.name);
      }
    }
  });
});
