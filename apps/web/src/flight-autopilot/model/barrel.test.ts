import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as ModelBarrel from '../model.ts';

const MODEL_DIR = dirname(fileURLToPath(import.meta.url));
const PARENT_MODEL = join(MODEL_DIR, '..', 'model.ts');

const EXPECTED_VALUE_EXPORTS = [
  'AUTOPILOT_DRAG_YIELD_PX',
  'FLIGHT_AUTOPILOT_ALTITUDE_PRESETS',
  'FLIGHT_AUTOPILOT_AXIS_FRAC',
  'FLIGHT_AUTOPILOT_CIRCUIT_GENERATORS',
  'FLIGHT_AUTOPILOT_CONTOUR_AGL_OPTIONS',
  'FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT',
  'FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC',
  'FLIGHT_AUTOPILOT_DEFAULT_CONTOUR_AGL_M',
  'FLIGHT_AUTOPILOT_HEADING_SNAPS',
  'FLIGHT_AUTOPILOT_HOTKEY_CODE',
  'FLIGHT_AUTOPILOT_HOTKEY_LABEL',
  'FLIGHT_AUTOPILOT_MAX_CONTOUR_AGL_M',
  'FLIGHT_AUTOPILOT_MIN_CLEARANCE_M',
  'FLIGHT_AUTOPILOT_MIN_CONTOUR_AGL_M',
  'FLIGHT_AUTOPILOT_ORBITAL_HANDOFF_FRAC',
  'FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M',
  'FLIGHT_AUTOPILOT_PRESETS',
  'applyAutopilotAltitudePreset',
  'applyAutopilotHeadingSnap',
  'buildAutopilotCircuitShareUrl',
  'buildAutopilotScenicCircuit',
  'buildAutopilotTelemetry',
  'clampAutopilotAltitudeM',
  'clampContourAglM',
  'createFlightAutopilotSession',
  'engageAutopilotPreset',
  'formatCraftRegimeLabel',
  'getFlightAutopilotAltitudePreset',
  'getFlightAutopilotHeadingSnap',
  'getFlightAutopilotPreset',
  'getVisibleAltitudePresets',
  'hasCuratedAutopilotGenerator',
  'isAutopilotManualOverrideKey',
  'isPointerDragOverThreshold',
  'resolveAutopilotAltitudePresetM',
  'resolveAutopilotGeneratorDefaults',
  'resolveOneillBandPairs',
  'resolveOneillStripCorridor',
  'resolveOrbitalClimbStatus',
  'resolveOrbitalClimbTargetAltM',
  'sanitizeCraftEnvelopeSnapshot',
  'shouldToggleFlightAutopilotKey',
  'stepAutopilotSession',
  'supportsLandStripGuard',
  'wrapAutopilotAbsS',
] as const;

describe('flight-autopilot/model modular barrel (#6978)', () => {
  it('preserves all runtime exports identically', () => {
    expect(Object.keys(ModelBarrel).sort()).toEqual([...EXPECTED_VALUE_EXPORTS].sort());
  });

  it('keeps model.ts and all model/*.ts modules <= 600 LOC with an acyclic import graph', () => {
    const subFiles = readdirSync(MODEL_DIR).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    );
    expect(subFiles.length).toBeGreaterThanOrEqual(6);

    const files = new Map<string, string>();
    files.set('model.ts', readFileSync(PARENT_MODEL, 'utf8'));
    for (const f of subFiles) {
      files.set(`model/${f}`, readFileSync(join(MODEL_DIR, f), 'utf8'));
    }

    const adj = new Map<string, string[]>();
    for (const [name, src] of files) {
      const lines = src.split('\n').length - (src.endsWith('\n') ? 1 : 0);
      expect(lines, `${name} exceeds 600 LOC (${lines})`).toBeLessThanOrEqual(600);

      const deps: string[] = [];
      const importRe = /from\s+['"](\.[^'"]+\.ts)['"]/g;
      for (const m of src.matchAll(importRe)) {
        const rel = m[1];
        if (!rel) continue;
        if (name === 'model.ts' && rel.startsWith('./model/')) {
          deps.push(rel.slice(2));
        } else if (name.startsWith('model/') && rel.startsWith('./')) {
          deps.push(`model/${rel.slice(2)}`);
        }
      }
      adj.set(name, deps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const hasCycle = (node: string): boolean => {
      if (visiting.has(node)) return true;
      if (visited.has(node)) return false;
      visiting.add(node);
      for (const dep of adj.get(node) ?? []) {
        if (files.has(dep) && hasCycle(dep)) return true;
      }
      visiting.delete(node);
      visited.add(node);
      return false;
    };

    for (const node of files.keys()) {
      expect(hasCycle(node), `circular import detected at ${node}`).toBe(false);
    }
  });
});
