/// <reference types="node" />
// Run from the repository root with node --test packages/render/workbench/species-turntable.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ModularFaunaAtlas } from '../src/fauna/modular-atlas.ts';
import {
  meshStatus,
  parseSpecimen,
  type Specimen,
  specimenBatch,
  specimenQuery,
  specimens,
} from './species-turntable.ts';

test('catalog URLs preserve other controls and reject malformed or unavailable specimens', () => {
  for (const animal of specimens) {
    const params = new URLSearchParams('lod=2&angle=side&plan=all');
    specimenQuery(params, animal);
    assert.equal(params.get('angle'), 'side');
    assert.equal(params.get('lod'), '2');
    assert.equal(parseSpecimen(new URLSearchParams(params.toString())), animal);
    specimenQuery(params, undefined);
    assert.equal(params.has('species'), false);
    assert.equal(params.has('ring'), false);
  }
  for (const bad of ['', '-1', '0x0', '1.0', '00', '999', 'constructor']) {
    assert.equal(
      parseSpecimen(new URLSearchParams({ ring: 'amber-hollow', species: bad })),
      undefined,
    );
  }
  assert.equal(parseSpecimen(new URLSearchParams('ring=unknown&species=0')), undefined);
});

test('real catalog IDs survive compact batches and changing rings releases both GPU buffers', () => {
  let live = 0;
  const device = {
    createBuffer() {
      live++;
      return {
        destroy() {
          live--;
        },
      };
    },
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
  const atlas = new ModularFaunaAtlas(device);
  const [first, second, third] = specimens;
  assert.ok(first && second && third);
  assert.equal(first.spec.id, second.spec.id);
  assert.notEqual(first.spec.morphology?.genomeHash, second.spec.morphology?.genomeHash);
  assert.notEqual(third.spec.id, 0);
  for (let i = 0; i < 36; i++) {
    const entry: Specimen = i % 2 ? second : first;
    const batch = specimenBatch(entry, 1, false);
    atlas.syncRingSpecies(batch.ringKey, batch.species);
    assert.equal(atlas.stats().activeSlots, 1);
    assert.equal(live, 2);
    assert.equal(atlas.resolveSlot(entry.spec.id)?.genomeHash, entry.spec.morphology?.genomeHash);
    assert.equal(meshStatus(batch, atlas.stats()), 'Modular');
  }
  const batch = specimenBatch(third, 0, false);
  assert.equal(batch.speciesId[0], 0);
  assert.equal(batch.species[0]?.id, third.spec.id);
  assert.equal(batch.speedMps?.[0], 0);
  atlas.syncRingSpecies(batch.ringKey, batch.species);
  assert.ok(atlas.resolveSlot(third.spec.id));
  const missing = specimenBatch(third, 1, true);
  atlas.syncRingSpecies(missing.ringKey, missing.species);
  assert.equal(live, 0);
  assert.equal(meshStatus(missing, atlas.stats()), 'Legacy · no genome');
  atlas.setDisabledByFlag(true);
  assert.equal(meshStatus(batch, atlas.stats()), 'Legacy · disabled');
  atlas.destroy();
  assert.equal(live, 0);
});
