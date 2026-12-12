import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  createExtendedPanelPayloads,
  EXTENDED_PANELS,
  M1_PANEL_IDS,
  M3_M6_PANEL_IDS,
  SHOWCASE_TAB_PANEL_IDS,
  WORKBENCH_COVERED_PANEL_IDS,
} from '../workbench/all-panels.ts';
import { SHOWCASE_TABS } from '../workbench/m3-m6.ts';
import {
  normalizeChordDriveDetail,
  normalizeCoriolisHopsDetail,
  normalizeFlightOverdriveDetail,
  normalizeHydroSkimmerDetail,
  normalizeRimAscenderDetail,
  normalizeThermalDetail,
  UI_MARKING_PIGMENT_IDS,
  UI_MARKING_STAMP_IDS,
} from './index.ts';
import { discoverPanels } from './mount.ts';
import { isValidUiCairnPhrase } from './panels/cairns/types.ts';

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = resolve(SRC_DIR, '..');
const PANELS_DIR = resolve(SRC_DIR, 'panels');
const ALL_PANELS_HTML = resolve(UI_ROOT, 'workbench/all-panels.html');
const ALL_PANELS_TS = resolve(UI_ROOT, 'workbench/all-panels.ts');
const M3_M6_TS = resolve(UI_ROOT, 'workbench/m3-m6.ts');

function listDiskPanelDirs(): string[] {
  return readdirSync(PANELS_DIR, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(resolve(PANELS_DIR, entry.name, 'panel.ts')),
    )
    .map((entry) => entry.name)
    .sort();
}

describe('@arcward/ui complete panel & workbench coverage', () => {
  test('discoverPanels() auto-discovers every panel directory under src/panels/* with valid metadata', () => {
    const diskDirs = listDiskPanelDirs();
    const discovered = discoverPanels();
    const discoveredIds = discovered.map((p) => p.id).sort();

    expect(diskDirs.length).toBeGreaterThanOrEqual(39);
    expect(discoveredIds).toEqual(diskDirs);

    const allowedAreas = new Set(['top-left', 'top-right', 'bottom-left', 'bottom-right']);
    const seenIds = new Set<string>();
    for (const panel of discovered) {
      expect(seenIds.has(panel.id)).toBe(false);
      seenIds.add(panel.id);
      expect(allowedAreas.has(panel.area)).toBe(true);
      expect(Number.isFinite(panel.order)).toBe(true);
      expect(typeof panel.mount).toBe('function');
    }
  });

  test('WORKBENCH_COVERED_PANEL_IDS covers 100% of discovered panels with disjoint groups', () => {
    const discoveredIds = discoverPanels()
      .map((p) => p.id)
      .sort();

    expect(M1_PANEL_IDS.length).toBeGreaterThanOrEqual(17);
    expect(M3_M6_PANEL_IDS.length).toBe(12);
    expect(EXTENDED_PANELS.length).toBe(17);

    const uniqueCovered = new Set(WORKBENCH_COVERED_PANEL_IDS);
    expect(uniqueCovered.size).toBe(WORKBENCH_COVERED_PANEL_IDS.length);
    expect([...WORKBENCH_COVERED_PANEL_IDS].sort()).toEqual(discoveredIds);
  });

  test('m3-m6 SHOWCASE_TABS stays intact at 12 tabs and maps cleanly to M3_M6_PANEL_IDS', () => {
    expect(SHOWCASE_TABS).toHaveLength(12);
    const mappedIds = SHOWCASE_TABS.map((t) => SHOWCASE_TAB_PANEL_IDS[t.id]);
    expect(mappedIds).toEqual(M3_M6_PANEL_IDS);
  });

  test('all-panels workbench HTML and scripts contain valid anchors, a11y guards, and zero innerHTML', () => {
    const html = readFileSync(ALL_PANELS_HTML, 'utf8');
    const ts = readFileSync(ALL_PANELS_TS, 'utf8');
    const m3m6 = readFileSync(M3_M6_TS, 'utf8');

    for (const requiredId of [
      'id="game"',
      'id="all-panels-bar"',
      'id="all-panels-tabs"',
      'id="wb-open-modal"',
      'id="wb-sky-toggle"',
      'id="wb-phone-toggle"',
      'id="wb-craft-cycle"',
      'id="wb-status"',
      'id="ui"',
      'src="./all-panels.ts"',
    ]) {
      expect(html).toContain(requiredId);
    }

    expect(html).toContain('prefers-reduced-motion');
    expect(html).toContain('forced-colors: active');
    expect(html).toContain(':focus-visible');

    for (const source of [ts, m3m6]) {
      expect(source).not.toMatch(/\.innerHTML\s*[+=]?=/);
      expect(source).not.toMatch(/\.outerHTML\s*[+=]?=/);
      expect(source).not.toContain('insertAdjacentHTML');
    }
  });

  test('createExtendedPanelPayloads produces valid normalized fixtures for all 11 extended panels', () => {
    const payloads = createExtendedPanelPayloads({ nonce: 3, openModal: true });

    expect(payloads.artifacts.artifacts?.length).toBeGreaterThanOrEqual(2);
    expect(payloads.artifacts.openComposerNonce).toBe(3);
    expect(payloads.audioCaptionCue.direction).toBe('right');
    expect(payloads.cairns.cairns?.every((c) => isValidUiCairnPhrase(c.phrase))).toBe(true);

    const normalizedChord = normalizeChordDriveDetail(payloads.chordArc);
    expect(normalizedChord).not.toBeNull();
    expect(normalizedChord?.active).toBe(true);
    expect(normalizedChord?.phase).toBe('coast');
    expect(normalizedChord?.previewPoints?.length).toBeGreaterThanOrEqual(2);

    const normalizedCoriolis = normalizeCoriolisHopsDetail(payloads.coriolisHops);
    expect(normalizedCoriolis).not.toBeNull();
    expect(normalizedCoriolis?.active).toBe(true);
    expect(normalizedCoriolis?.antiSpinHop?.apexM).toBeGreaterThan(0);

    expect(payloads.craft.tier).toBe('flycycle');
    expect(payloads.craft.mounted).toBe(true);

    expect(payloads.echoStones.stones?.length).toBeGreaterThanOrEqual(1);
    expect(payloads.fieldJournal.entries?.length).toBeGreaterThanOrEqual(1);
    expect(payloads.fieldJournal.summary?.totalEntries).toBe(1);

    const normalizedOverdrive = normalizeFlightOverdriveDetail(payloads.flightOverdrive);
    expect(normalizedOverdrive).not.toBeNull();
    expect(normalizedOverdrive?.active).toBe(true);
    expect(normalizedOverdrive?.comboMultiplier).toBe(4);

    const normalizedHydroSkimmer = normalizeHydroSkimmerDetail(payloads.hydroSkimmer);
    expect(normalizedHydroSkimmer).not.toBeNull();
    expect(normalizedHydroSkimmer?.active).toBe(true);
    expect(normalizedHydroSkimmer?.regime).toBe('foil-borne');
    expect(normalizedHydroSkimmer?.gliderHandoffReady).toBe(true);

    expect(payloads.presence.beacons?.length).toBeGreaterThanOrEqual(2);

    const normalizedRimAscender = normalizeRimAscenderDetail(payloads.rimAscender);
    expect(normalizedRimAscender).not.toBeNull();
    expect(normalizedRimAscender?.active).toBe(true);
    expect(normalizedRimAscender?.phase).toBe('vacuum-cruise');
    expect(normalizedRimAscender?.inVacuum).toBe(true);

    expect(payloads.surveyCallouts.pins?.length).toBeGreaterThanOrEqual(1);

    const normalizedThermals = normalizeThermalDetail(payloads.thermals);
    expect(normalizedThermals).not.toBeNull();
    expect(normalizedThermals?.active).toBe(true);
    expect(normalizedThermals?.liftMps).toBeGreaterThan(0);

    expect(payloads.toolDock.active).toBe(true);
    expect(payloads.toolDock.items.length).toBeGreaterThanOrEqual(2);
    expect(payloads.worldLab.active).toBe(true);
    expect(payloads.worldLab.selection.preset).toBe('closed-cylinder');
    expect(payloads.worldMarkings.counts?.ringCount).toBeGreaterThanOrEqual(1);
    expect(UI_MARKING_STAMP_IDS.length).toBe(16);
    expect(UI_MARKING_PIGMENT_IDS.length).toBe(6);
  });
});
