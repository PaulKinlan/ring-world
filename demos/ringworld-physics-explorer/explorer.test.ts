import assert from 'node:assert/strict';
import test from 'node:test';
import {
  archViewAtAngle,
  buildExplorerDeepLink,
  buildReferenceRingSpec,
  computeRingPhysicsMetrics,
  formatPeriod,
  sampleEclipseTimeline,
} from './physics.ts';

test('Rule-7 parity against docs/design/01-physics-and-scale.md for all 5 presets', () => {
  const great = computeRingPhysicsMetrics(buildReferenceRingSpec('great'), 600);
  // Great ring: ~1,225 km/s, ~9.1 days, ~3M Earths, ~0.3 deg arch, 3 cm @ 100km, 3 m @ 1000km.
  assert.ok(Math.abs(great.spinSpeedMps / 1000 - 1225) < 5);
  assert.ok(Math.abs(great.rotationPeriodS / 86_400 - 9.1) < 0.2);
  assert.ok(Math.abs(great.archWidthOverheadDeg - 0.3) < 0.02);
  assert.ok(Math.abs(great.surfaceAreaEarths - 3_015_000) < 50_000);
  assert.ok(Math.abs(great.groundRise100KmM - 0.0327) < 0.01);
  assert.ok(Math.abs(great.groundRise1000KmM - 3.27) < 0.1);
  assert.equal(Math.round(great.minRimWall12HM), 102_000);

  const orbital = computeRingPhysicsMetrics(buildReferenceRingSpec('orbital'), 90);
  assert.ok(Math.abs(orbital.spinSpeedMps / 1000 - 135) < 2);
  assert.ok(Math.abs(orbital.rotationPeriodS / 3600 - 24) < 0.5);
  assert.ok(Math.abs(orbital.archWidthOverheadDeg - 0.1) < 0.03);

  const small = computeRingPhysicsMetrics(buildReferenceRingSpec('small'), 90);
  assert.ok(Math.abs(small.spinSpeedMps / 1000 - 7.0) < 0.25);
  assert.ok(Math.abs(small.rotationPeriodS / 60 - 75) < 3);
  assert.ok(Math.abs(small.archWidthOverheadDeg - 1.8) < 0.2);

  const bishop = computeRingPhysicsMetrics(buildReferenceRingSpec('bishop'), 600);
  assert.ok(Math.abs(bishop.spinSpeedMps / 1000 - 3.13) < 0.25);
  assert.ok(Math.abs(bishop.rotationPeriodS / 60 - 33.4) < 3);
  assert.ok(Math.abs(bishop.archWidthOverheadDeg - 14) < 2);

  const tuned = computeRingPhysicsMetrics(buildReferenceRingSpec('tuned'), 90);
  assert.ok(Math.abs(tuned.groundRise100KmM - 50) < 2);
  assert.ok(Math.abs(tuned.archWidthOverheadDeg - 5.73) < 0.5);
  assert.ok(Math.abs(tuned.rotationPeriodS / 3600 - 5.6) < 0.3);
});

test('spinward travel adds apparent g while anti-spinward travel lightens apparent g', () => {
  const bishopSpec = buildReferenceRingSpec('bishop');
  const m = computeRingPhysicsMetrics(bishopSpec, 600);
  assert.ok(m.spinwardDeltaG > 0.35);
  assert.ok(m.antiSpinwardDeltaG < -0.3);
  assert.ok(m.coriolisAccelMps2 > 3);

  const zenith = archViewAtAngle(bishopSpec, Math.PI);
  assert.ok(Math.abs(zenith.elevationDeg - 90) < 1e-6);
  assert.ok(Math.abs(zenith.distanceM - 2 * bishopSpec.radiusM) < 1e-3);
});

test('real @arcward/light shadow-square & orbital eclipse timelines and deep-link sanitization', () => {
  const greatSpec = buildReferenceRingSpec('great');
  const greatTimeline = sampleEclipseTimeline(greatSpec, 96);
  assert.equal(greatTimeline.length, 96);
  // Fraction 0 = plate centered over star (eclipse), fraction 0.5 = noon (full sun).
  assert.ok(greatTimeline[0]!.sunVisible < 0.1);
  assert.ok(greatTimeline[48]!.sunVisible > 0.99);

  const smallSpec = buildReferenceRingSpec('small');
  const smallTimeline = sampleEclipseTimeline(smallSpec, 64);
  assert.ok(smallTimeline[0]!.sunVisible < 0.1);
  assert.ok(smallTimeline[32]!.sunVisible > 0.99);

  const link = buildExplorerDeepLink('https://arcward.app/', 'amber-hollow', 'bishop', 0.4);
  assert.equal(
    link,
    'https://arcward.app/r/amber-hollow?class=bishop&t=0.400&look=0,40&flags=eclipse-watch,arch-lens,photo-mode',
  );
  assert.ok(buildExplorerDeepLink('javascript:alert(1)', 'a b', 'small', Number.NaN).startsWith('https://arcward.app/'));
  assert.equal(formatPeriod(86_400), '24.00 h');
});
