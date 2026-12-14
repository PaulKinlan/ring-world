import { describe, expect, it } from 'vitest';
import { SURVIVAL_HUD_CSS } from './panel.ts';
import {
  deriveNeedCueLevel,
  formatPackSummary,
  formatSurvivalAlertLabel,
  formatSurvivalCue,
  formatSurvivalStatBadge,
  normalizeSurvivalHudDetail,
  resolveNormalizedCues,
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_HUD_EVENT,
  SURVIVAL_READY_EVENT,
} from './types.ts';

describe('ui/panels/survival pure helpers (#1330)', () => {
  it('exposes exact sim-survival event contract names and formats non-colour badges', () => {
    expect(SURVIVAL_HUD_EVENT).toBe('arcward:survival');
    expect(SURVIVAL_READY_EVENT).toBe('arcward:survival-ready');
    expect(SURVIVAL_ACTION_EVENT).toBe('arcward:survival-action');

    expect(formatSurvivalStatBadge(85)).toBe('OK');
    expect(formatSurvivalStatBadge(32)).toBe('LOW');
    expect(formatSurvivalStatBadge(12)).toBe('CRIT');
    expect(formatSurvivalAlertLabel('nominal')).toBe('Nominal');
    expect(formatSurvivalAlertLabel('critical')).toBe('Critical');
  });

  it('clamps untrusted vitals & hazard payloads cleanly', () => {
    expect(normalizeSurvivalHudDetail(null)).toBeNull();
    expect(normalizeSurvivalHudDetail(42)).toBeNull();

    const clean = normalizeSurvivalHudDetail({
      active: true,
      visible: true,
      hydration: 120,
      nutrition: -5,
      warmth: 48.6,
      air: Number.NaN,
      health: 75,
      ambientTempC: -18.4,
      airDensity: 1.5,
      wetness: -0.2,
      sheltered: true,
      pressurized: false,
      alert: 'warning',
      hazards: {
        dehydrated: false,
        hungry: true,
        chilled: true,
        hypoxia: false,
        overheated: false,
        fallImpact: false,
        sheltered: true,
        incapacitated: false,
      },
      needsRespawn: false,
      lastFallSpeedMps: 4.2,
      lastFallDamage: 0,
      respawnCount: 1,
    });

    expect(clean).not.toBeNull();
    expect(clean?.hydration).toBe(100);
    expect(clean?.nutrition).toBe(0);
    expect(clean?.warmth).toBeCloseTo(48.6, 5);
    expect(clean?.air).toBe(100);
    expect(clean?.airDensity).toBe(1);
    expect(clean?.wetness).toBe(0);
    expect(clean?.alert).toBe('warning');
    expect(clean?.hazards.hungry).toBe(true);
    expect(clean?.hazards.chilled).toBe(true);
  });

  it('rejects array payloads/hazards, unknown alert prototype keys, and -0 temps', () => {
    expect(normalizeSurvivalHudDetail([])).toBeNull();
    expect(formatSurvivalAlertLabel('constructor' as unknown as 'nominal')).toBe('Nominal');
    expect(formatSurvivalStatBadge(Number.NaN)).toBe('OK');

    const withBadHazards = normalizeSurvivalHudDetail({
      active: true,
      ambientTempC: -0,
      alert: '__proto__',
      hazards: [] as unknown as never,
      respawnCount: Number.POSITIVE_INFINITY,
    });
    expect(withBadHazards).not.toBeNull();
    expect(Object.is(withBadHazards?.ambientTempC, 0)).toBe(true);
    expect(withBadHazards?.alert).toBe('nominal');
    expect(withBadHazards?.hazards.chilled).toBe(false);
    expect(withBadHazards?.respawnCount).toBe(0);

    const protoPayload = Object.create({
      active: true,
      hydration: 10,
      alert: 'critical',
      needsRespawn: true,
      hazards: { hungry: true, incapacitated: true },
    });
    const normProto = normalizeSurvivalHudDetail(protoPayload);
    expect(normProto?.active).toBe(false);
    expect(normProto?.hydration).toBe(100);
    expect(normProto?.alert).toBe('nominal');
    expect(normProto?.needsRespawn).toBe(false);
    expect(normProto?.hazards.hungry).toBe(false);

    const protoHazards = normalizeSurvivalHudDetail({
      active: true,
      hazards: Object.create({ hungry: true, chilled: true }),
    });
    expect(protoHazards?.hazards.hungry).toBe(false);
    expect(protoHazards?.hazards.chilled).toBe(false);
  });

  it('ships complete 5-selector Clean View, 100dvw clamp & forced-colors CSS without !important', () => {
    expect(SURVIVAL_HUD_CSS).not.toContain('!important');
    expect(SURVIVAL_HUD_CSS).toContain('html.aw-clean .aw-panel.aw-p-survival');
    expect(SURVIVAL_HUD_CSS).toContain('body.aw-clean .aw-panel.aw-p-survival');
    expect(SURVIVAL_HUD_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-survival');
    expect(SURVIVAL_HUD_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-survival');
    expect(SURVIVAL_HUD_CSS).toContain('.aw-clean .aw-panel.aw-p-survival');
    expect(SURVIVAL_HUD_CSS).toContain('100dvw');
    const fcBlock = SURVIVAL_HUD_CSS.slice(
      SURVIVAL_HUD_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('forced-color-adjust: none');
    expect(fcBlock).toContain('color: GrayText;');
    expect(SURVIVAL_HUD_CSS).toContain('@media (pointer: coarse)');
    expect(SURVIVAL_HUD_CSS).toContain('min-height: 44px;');
    expect(SURVIVAL_HUD_CSS).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('derives cue thresholds, non-colour labels, captions, and pack summaries cleanly', () => {
    expect(deriveNeedCueLevel(75)).toBe('none');
    expect(deriveNeedCueLevel(50)).toBe('half');
    expect(deriveNeedCueLevel(25)).toBe('quarter');
    expect(deriveNeedCueLevel(10)).toBe('tenth');
    expect(deriveNeedCueLevel(Number.NaN)).toBe('none');

    const cHalf = formatSurvivalCue('hydration', 'half');
    expect(cHalf.tierLabel).toBe('NOTICE');
    expect(cHalf.text).toBe('Thirsty');
    expect(cHalf.caption.toLowerCase()).toContain('caption:');

    const cQuarter = formatSurvivalCue('warmth', 'quarter');
    expect(cQuarter.tierLabel).toBe('WARN');
    expect(cQuarter.text).toBe('Chilled');
    expect(cQuarter.caption.toLowerCase()).toContain('caption:');

    const cTenth = formatSurvivalCue('air', 'tenth');
    expect(cTenth.tierLabel).toBe('URGENT');
    expect(cTenth.text).toBe('Suffocating');
    expect(cTenth.caption.toLowerCase()).toContain('caption:');

    const norm = normalizeSurvivalHudDetail({
      active: true,
      hydration: 42,
      nutrition: 20,
      warmth: 8,
      air: 90,
      cues: { hydration: 'quarter', nutrition: 'half', badKey: 'tenth' },
      packSlotsUsed: 5,
      packMaxSlots: 16,
      packWeightKg: 7.25,
      packMaxWeightKg: 36,
      wakeLabel: 'Mesa Ridge Camp',
    });
    expect(norm?.cues).toEqual({ hydration: 'quarter', nutrition: 'half' });
    expect(norm?.wakeLabel).toBe('Mesa Ridge Camp');
    if (norm) {
      expect(resolveNormalizedCues(norm)).toEqual({
        hydration: 'quarter',
        nutrition: 'half',
        warmth: 'tenth',
        air: 'none',
      });
      expect(formatPackSummary(norm)).toBe('Pack: 5 / 16 slots · 7.3 / 36.0 kg');
    }
  });

  it('preserves optional alwaysMeters boolean in normalizeSurvivalHudDetail (#6086)', () => {
    expect(normalizeSurvivalHudDetail({ active: true })?.alwaysMeters).toBeUndefined();
    expect(normalizeSurvivalHudDetail({ active: true, alwaysMeters: true })?.alwaysMeters).toBe(
      true,
    );
    expect(normalizeSurvivalHudDetail({ active: true, alwaysMeters: false })?.alwaysMeters).toBe(
      false,
    );
    expect(normalizeSurvivalHudDetail({ active: true, alwaysMeters: 'yes' })?.alwaysMeters).toBe(
      undefined,
    );
  });
});
