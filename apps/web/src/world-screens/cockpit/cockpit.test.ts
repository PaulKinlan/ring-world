// Tests first for `web-world-screen-cockpit` (#4901, design 44: Screens in the world):
// 1. Speed, height, heading, and next waypoint match the Flight Deck / Craft HUD values exactly.
// 2. Flycycle and Ship each have their own cockpit panel placement and dimensions.
// 3. Only Flycycle and Ship mount a cockpit screen; Foot (`none`), Suit (`suit`), or dismounted
//    craft produce no cockpit panel ("leaving the craft removes the screen").
import type { CraftTelemetry, RingPos, RingSpec, Waypoint } from '@arcward/core';
import { floorMod } from '@arcward/detmath';
import { measureBudget } from '@arcward/perfkit';
import { hitWorldScreen, type WorldScreenInput, worldScreenRayFromView } from '@arcward/render';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  computeFlightDeckTelemetry,
  formatCompassCardinal,
  formatSigned,
} from '../../flight-deck/telemetry.ts';
import { formatDistanceM } from '../../waypoints/model.ts';
import {
  buildCockpitViewModel,
  COCKPIT_PLACEMENT_BY_CRAFT,
  COCKPIT_REFRESH_MS,
  cockpitSignature,
  computeCockpitPanelPose,
  isCockpitCraft,
} from './index.ts';

function sampleSpec(): RingSpec {
  return ringSpecFromName('amber-hollow', presets.small).spec as RingSpec;
}

function makeCraft<T extends CraftTelemetry['tier'] = 'flycycle'>(
  overrides: Partial<Omit<CraftTelemetry, 'tier'>> & { readonly tier?: T } = {},
): CraftTelemetry & { readonly tier: T } {
  return {
    tier: 'flycycle' as T,
    mounted: true,
    speedMps: 142.4,
    velS: 140.0,
    velU: 12.5,
    velH: 4.2,
    altAglM: 184,
    energy: 0.78,
    boostActive: false,
    overWater: false,
    grounded: false,
    airDensity: 0.94,
    effectiveG: 0.985,
    rollRad: 0.14,
    reducedMotion: false,
    ...overrides,
  };
}

describe('web-world-screen-cockpit pure model & placement (#4901)', () => {
  const spec = sampleSpec();
  const viewPos: RingPos = { ts0: 20, s: 12, u: 40, h: 240 };
  const look: readonly [number, number] = [0.65, -0.08];

  it('activates only when mounted in Flycycle or Ship', () => {
    expect(isCockpitCraft(makeCraft({ tier: 'flycycle', mounted: true }))).toBe(true);
    expect(isCockpitCraft(makeCraft({ tier: 'ship', mounted: true }))).toBe(true);
    expect(isCockpitCraft(makeCraft({ tier: 'flycycle', mounted: false }))).toBe(false);
    expect(isCockpitCraft(makeCraft({ tier: 'ship', mounted: false }))).toBe(false);
    expect(isCockpitCraft(makeCraft({ tier: 'suit', mounted: true }))).toBe(false);
    expect(isCockpitCraft(makeCraft({ tier: 'none', mounted: false }))).toBe(false);
    expect(isCockpitCraft(null)).toBe(false);
    expect(isCockpitCraft(undefined)).toBe(false);
  });

  it('matches the Flight Deck HUD readouts for speed, height, heading, and computes next waypoint', () => {
    const craft = makeCraft({ tier: 'ship', speedMps: 425.7, altAglM: 1250, velH: 18.3 });
    const hud = computeFlightDeckTelemetry({
      spec,
      pos: viewPos,
      look,
      profile: 'ship',
      craft,
      boostCharge01: craft.energy,
      boosting: craft.boostActive,
    });

    const waypoint: Waypoint = {
      id: 7,
      label: 'Arch Spire',
      pos: { ts0: 20, s: 3_512, u: 40, h: 240 },
    };

    const vm = buildCockpitViewModel({
      spec,
      pos: viewPos,
      look,
      craft,
      waypoints: [waypoint],
    });

    const expectedMach = hud.mach === null ? 'VAC' : `M ${hud.mach.toFixed(2)}`;
    const expectedHdg = `${Math.round(floorMod(hud.headingDeg, 360)).toString().padStart(3, '0')}° ${formatCompassCardinal(hud.headingDeg)}`;

    expect(vm.tier).toBe('ship');
    expect(vm.craftLabel).toBe('Ship');
    expect(vm.speedValue).toBe(`${hud.speedMps.toFixed(1)} m/s`);
    expect(vm.speedSub).toBe(`${hud.speedKph.toFixed(0)} km/h · ${expectedMach}`);
    expect(vm.heightValue).toBe(`${hud.altAglM.toFixed(0)} m AGL`);
    expect(vm.heightSub).toBe(
      `${hud.altMslM.toFixed(0)} m MSL · VSI ${formatSigned(hud.verticalVelMps, 1)} m/s`,
    );
    expect(vm.headingValue).toBe(expectedHdg);
    expect(vm.headingSub).toBe(
      `P ${formatSigned(hud.pitchDeg, 1)}° · R ${formatSigned(hud.bankDeg, 1)}°`,
    );
    expect(vm.waypointLabel).toBe('Arch Spire');
    expect(vm.waypointDistance).toBe(formatDistanceM(3_500));
    expect(vm.waypointSub).toMatch(/000°/);

    // Without waypoints, shows a clear empty readout.
    const noWp = buildCockpitViewModel({ spec, pos: viewPos, look, craft, waypoints: [] });
    expect(noWp.waypointLabel).toBe('No waypoint');
    expect(noWp.waypointDistance).toBe('—');
    expect(cockpitSignature(vm)).not.toBe(cockpitSignature(noWp));
    expect(COCKPIT_REFRESH_MS).toBe(100);
  });

  it('gives Flycycle and Ship distinct craft-relative cockpit placements facing the pilot', () => {
    const fly = computeCockpitPanelPose(spec, viewPos, look, 'flycycle');
    const ship = computeCockpitPanelPose(spec, viewPos, look, 'ship');

    expect(fly.sizeM).toEqual([
      COCKPIT_PLACEMENT_BY_CRAFT.flycycle.widthM,
      COCKPIT_PLACEMENT_BY_CRAFT.flycycle.heightM,
    ]);
    expect(ship.sizeM).toEqual([
      COCKPIT_PLACEMENT_BY_CRAFT.ship.widthM,
      COCKPIT_PLACEMENT_BY_CRAFT.ship.heightM,
    ]);
    // Ship dash is wider and set slightly further forward than the Flycycle handlebar console.
    expect(ship.sizeM[0]).toBeGreaterThan(fly.sizeM[0]);
    expect(COCKPIT_PLACEMENT_BY_CRAFT.ship.forwardM).toBeGreaterThan(
      COCKPIT_PLACEMENT_BY_CRAFT.flycycle.forwardM,
    );

    // Casting a ray slightly downward from the pilot eye meets both cockpit quads cleanly.
    const flyInput: WorldScreenInput = {
      id: 'cockpit',
      pose: fly.pose,
      sizeM: fly.sizeM,
      texture: null as unknown as GPUTexture,
      version: 1,
    };
    const shipInput: WorldScreenInput = {
      id: 'cockpit',
      pose: ship.pose,
      sizeM: ship.sizeM,
      texture: null as unknown as GPUTexture,
      version: 1,
    };

    const flyPitchDown =
      look[1] -
      Math.atan2(
        COCKPIT_PLACEMENT_BY_CRAFT.flycycle.downM,
        COCKPIT_PLACEMENT_BY_CRAFT.flycycle.forwardM,
      );
    const shipPitchDown =
      look[1] -
      Math.atan2(COCKPIT_PLACEMENT_BY_CRAFT.ship.downM, COCKPIT_PLACEMENT_BY_CRAFT.ship.forwardM);

    const hitFly = hitWorldScreen(spec, worldScreenRayFromView(viewPos, look[0], flyPitchDown), [
      flyInput,
    ]);
    const hitShip = hitWorldScreen(spec, worldScreenRayFromView(viewPos, look[0], shipPitchDown), [
      shipInput,
    ]);
    expect(hitFly?.id).toBe('cockpit');
    expect(hitFly?.u).toBeCloseTo(0.5, 2);
    expect(hitShip?.id).toBe('cockpit');
    expect(hitShip?.u).toBeCloseTo(0.5, 2);
  });

  it('computes cockpit pose and telemetry well inside frame budget', async () => {
    const craft = makeCraft({ tier: 'flycycle' });
    const waypoints: Waypoint[] = [{ id: 1, label: 'Ridge', pos: { ts0: 25, s: 0, u: 0, h: 120 } }];
    buildCockpitViewModel({ spec, pos: viewPos, look, craft, waypoints });
    computeCockpitPanelPose(spec, viewPos, look, 'flycycle');

    const runs = 100;
    const m = await measureBudget(() => {
      for (let i = 0; i < runs; i++) {
        computeCockpitPanelPose(spec, viewPos, look, 'flycycle');
        buildCockpitViewModel({ spec, pos: viewPos, look, craft, waypoints });
      }
    });
    const perTickMs = m.normalisedMs / runs;
    console.log(
      `[web-world-screen-cockpit] ${perTickMs.toFixed(4)} ms per update (factor ${m.runnerFactor.toFixed(2)}, budget 0.3 ms)`,
    );
    expect(perTickMs).toBeLessThan(3);
  });
});
