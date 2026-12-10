import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { makeRock, makeTree } from './meshes.js';
import { QUALITY, Renderer, resolveQualityPreset } from './renderer.js';

function assertValidMesh(mesh, label) {
  assert.ok(mesh.vertices instanceof Float32Array, `${label}: vertices must be Float32Array`);
  assert.ok(mesh.indices instanceof Uint32Array, `${label}: indices must be Uint32Array`);
  assert.equal(mesh.vertices.length % 8, 0, `${label}: stride must be 8 floats`);
  assert.equal(mesh.indices.length % 3, 0, `${label}: indices must be triangles`);
  const vertCount = mesh.vertices.length / 8;
  assert.ok(vertCount > 0, `${label}: must have vertices`);
  assert.ok(mesh.indices.length > 0, `${label}: must have indices`);

  for (let i = 0; i < vertCount; i++) {
    const base = i * 8;
    for (let k = 0; k < 8; k++) {
      assert.ok(Number.isFinite(mesh.vertices[base + k]), `${label}: vertex ${i}[${k}] not finite`);
    }
    const nx = mesh.vertices[base + 3];
    const ny = mesh.vertices[base + 4];
    const nz = mesh.vertices[base + 5];
    const len = Math.hypot(nx, ny, nz);
    assert.ok(Math.abs(len - 1) < 1e-4, `${label}: vertex ${i} normal length ${len} != 1`);
  }
  for (let i = 0; i < mesh.indices.length; i++) {
    assert.ok(mesh.indices[i] < vertCount, `${label}: index ${i} out of bounds`);
  }
}

describe('demos/proof-of-look procedural meshes & renderer preset guards', () => {
  it('generates finite, unit-normal, deterministic Redwold tree & rock meshes including under NaN seeds', () => {
    const hi = makeTree(0, 7);
    const lo = makeTree(1, 7);
    const rock = makeRock(3);
    assertValidMesh(hi, 'tree-lod0');
    assertValidMesh(lo, 'tree-lod1');
    assertValidMesh(rock, 'rock');

    // Deterministic repeatability
    const hi2 = makeTree(0, 7);
    assert.deepEqual(hi.vertices, hi2.vertices);
    assert.deepEqual(hi.indices, hi2.indices);

    // Non-finite seeds fall back safely instead of emitting NaN vertex positions
    const nanTree = makeTree(0, Number.NaN);
    const nanRock = makeRock(Number.NaN);
    assertValidMesh(nanTree, 'tree-nan-seed');
    assertValidMesh(nanRock, 'rock-nan-seed');
    assert.deepEqual(nanTree.vertices, hi.vertices);
    assert.deepEqual(nanRock.vertices, rock.vertices);
  });

  it('resolves Renderer quality presets safely against prototype keys and nullish options', () => {
    assert.equal(resolveQualityPreset('laptop').key, 'laptop');
    assert.equal(resolveQualityPreset('hero').key, 'hero');
    assert.equal(resolveQualityPreset('toString').key, 'hero');
    assert.equal(resolveQualityPreset('constructor').key, 'hero');
    assert.equal(resolveQualityPreset(null).key, 'hero');

    const r = new Renderer({}, 'toString', null);
    assert.equal(r.qualityName, 'hero');
    assert.equal(r.q, QUALITY.hero);
    assert.equal(r.offscreen, false);

    const rOff = new Renderer({}, 'laptop', { offscreen: true });
    assert.equal(rOff.qualityName, 'laptop');
    assert.equal(rOff.q, QUALITY.laptop);
    assert.equal(rOff.offscreen, true);
  });
});
