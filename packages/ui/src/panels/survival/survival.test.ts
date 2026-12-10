import { describe, expect, it } from 'vitest';
import { SURVIVAL_HUD_CSS } from './panel.ts';
import {
  formatSurvivalAlertLabel,
  formatSurvivalStatBadge,
  normalizeSurvivalHudDetail,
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
  });
});
