// Run with node --test packages/render/workbench/hamlet.test.ts (Vitest scans src only).
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHamletFixture, pathHeight } from './hamlet.ts';

test('only recognised family URLs opt into the regional camera marks and scenery', () => {
  const ground = () => 12;
  const original = buildHamletFixture(ground, new URLSearchParams());
  assert.deepEqual(
    buildHamletFixture(ground, new URLSearchParams('family=unknown&range=200&state=repaired')),
    original,
  );
  for (const family of ['water-house', 'ridge-relay', 'flood-court']) {
    const options = new URLSearchParams({ family, range: '200', seed: '42' });
    const { items, cameras } = buildHamletFixture(ground, options);
    assert.notDeepEqual(items, original.items);
    for (const [camera, distance] of [
      [cameras.approach, 20],
      [cameras.doorway, 2],
      [cameras.roof, 200],
    ] as const) {
      assert.ok(
        Math.abs(
          Math.hypot(camera.s - original.cameras.doorway.s, camera.u - original.cameras.doorway.u) -
            distance,
        ) < 1e-6,
      );
    }
    options.set('state', 'abandoned');
    const ruin = buildHamletFixture(ground, options);
    assert.deepEqual(ruin.cameras, cameras);
    assert.notDeepEqual(ruin.items, items);
  }
});

test('the 200 m mark looks over intervening ridges, not through them', () => {
  const terrain = (s: number) => (Math.abs(s) < 3 ? 40 : 0);
  const fixture = buildHamletFixture(terrain, new URLSearchParams('family=flood-court&range=200'));
  assert.ok((fixture.cameras.roof.h + fixture.floor) / 2 > 40);
});

// Conservative local mesh envelopes from building/meshes.ts, including collars.
const extents = {
  'stone-wall': [1.04, 0.28, 2.4],
  'timber-beam': [1.05, 0.16, 0.3],
  'roof-slate': [1.12, 1.1, 0.42],
  'alloy-strut': [1.1, 0.24, 1],
  'shelter-beacon': [0.36, 0.36, 1.42],
} as const;

for (const grade of [0, 0.22, -0.22]) {
  test(`water house on cross grade ${grade}`, () => {
    const ground = (s: number, u: number) => 30 + grade * (u - (s - 100));
    const fixture = buildHamletFixture(ground);
    assert.deepEqual(fixture, buildHamletFixture(ground));
    const { items, cameras, floor } = fixture;
    const { yaw } = cameras.approach;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    assert.ok(
      Math.abs(
        Math.hypot(cameras.approach.s - cameras.doorway.s, cameras.approach.u - cameras.doorway.u) -
          20,
      ) < 1e-6,
    );
    assert.equal(cameras.doorway.h, floor + 1.65);
    assert.equal(new Set(items.map((i) => i.kind)).size, 5);
    let previous = cameras.approach.h - 1.65;
    for (let j = 0; j <= 200; j++) {
      const pos = {
        ...cameras.approach,
        s: cameras.approach.s + (j * c) / 10,
        u: cameras.approach.u + (j * s) / 10,
      };
      const feet = pathHeight(fixture, pos, ground(pos.s, pos.u));
      assert.ok(Math.abs(feet - previous) <= 0.6);
      previous = feet;
    }
    assert.equal(previous, floor);
    const plinth = [];
    const rearBays = [];
    const eaves = [];
    const bed = [];
    for (const i of items) {
      const [a, b, h] = extents[i.kind];
      const [sx, sy, sz] = i.size;
      assert.ok([i.s, i.u, i.h, i.pitchRad, i.yawRad, sx, sy, sz].every(Number.isFinite));
      assert.ok(i.size.every((v) => v >= 0.2 && v <= 6));
      const x = (i.s - 100) * c + i.u * s;
      const y = i.u * c - (i.s - 100) * s;
      const pitch = Math.abs(i.pitchRad);
      const angle = i.yawRad - yaw;
      const span = a * sx * Math.cos(pitch) + h * sz * Math.sin(pitch);
      const dx = Math.abs(Math.cos(angle)) * span + Math.abs(Math.sin(angle)) * b * sy;
      const dy = Math.abs(Math.sin(angle)) * span + Math.abs(Math.cos(angle)) * b * sy;
      const bottom = i.h - a * sx * Math.sin(pitch) - (i.kind === 'timber-beam' ? 0.02 * sz : 0);
      if (i.kind === 'stone-wall' && i.h < floor - 0.01 && x > -2.3) {
        assert.ok(i.h <= ground(i.s, i.u));
        assert.ok(Math.abs(i.h + h * sz - floor) < 1e-6);
        // Top of the tapered coping is narrower than its base.
        const half = 0.26 * 0.88 * sy;
        plinth.push({ left: x - half, right: x + half });
      } else if (i.kind === 'stone-wall' && i.h === floor && Math.abs(x - 2) < 0.01) {
        // buildStoneWall: the battered block is narrowest just below the coping.
        const half = 0.98 * 0.98 * sx;
        rearBays.push({ left: y - half, right: y + half });
      } else if (i.kind === 'timber-beam' && Math.abs(y + 3.64) < 0.01) {
        bed.push(i);
        assert.ok(Math.abs(y) - dy > 3.1);
      } else if (i.kind === 'roof-slate') {
        // At the bearing line, not the cantilevered drip edge.
        const bearing = items.find(
          (w) =>
            w.kind === 'stone-wall' &&
            w.h === floor &&
            w.yawRad === yaw &&
            Math.hypot(w.s - i.s, w.u - i.u) < 1.3,
        );
        assert.ok(bearing);
        const offset = Math.abs((bearing.u - i.u) * c - (bearing.s - i.s) * s);
        assert.ok(offset < 1.1 * sx * Math.cos(pitch));
        assert.ok(y * i.pitchRad < 0);
        assert.ok(
          Math.abs(i.h - offset * Math.tan(pitch) - (floor + 2.4 * bearing.size[2])) < 0.05,
        );
        eaves.push([Math.sign(x), Math.sign(y)]);
      }
      // Sweep the sim/player/capsule.ts envelope (r=.35, height=1.8) into the room.
      if (x - dx < 0.35 && Math.abs(y) - dy < 0.35 && i.h + h * sz > floor + 1e-6)
        assert.ok(bottom > floor + 1.8, i.kind);
    }
    assert.equal(new Set(eaves.map(String)).size, 4);
    plinth.sort((a, b) => a.left - b.left);
    let edge = -2.2;
    for (const slab of plinth) {
      assert.ok(slab.left <= edge);
      edge = slab.right;
    }
    assert.ok(edge >= 2.2);
    assert.equal(rearBays.length, 3);
    rearBays.sort((a, b) => a.left - b.left);
    for (const [j, bay] of rearBays.entries()) {
      const next = rearBays[j + 1];
      if (next) assert.ok(bay.right > next.left, `rear joint ${j} admits daylight`);
    }
    assert.equal(bed.length, 4);
    for (const [j, segment] of bed.entries()) {
      const next = bed[j + 1];
      if (!next) break;
      const drop = ground(segment.s, segment.u) - ground(next.s, next.u);
      assert.ok(Math.sign(segment.h - next.h) === (Math.sign(drop) || 1));
      assert.ok(Math.abs(next.h - segment.h - 2 * Math.tan(segment.pitchRad)) < 1e-6);
    }
  });
}
