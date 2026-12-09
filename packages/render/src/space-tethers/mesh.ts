// Static procedural instanced mesh for Orbital Space-Elevator Tethers, Highland Anchor
// Stations, and Ascending/Descending Cargo Climber Light-Pods (`?flags=space-tethers`).
// Packed into one compact vertex + uint16 index buffer so all tethers draw in 1 instanced call.
//
// Vertex layout (4 floats = 16 bytes):
//   @location(0) local0: vec4<f32>
//     x: side / quadX in [-1, 1]
//     y: height fraction v in [0, 1] (ribbon) or quadY in [-1, 1] (anchor / climber pod)
//     z: partId (0 = nanotube ribbon, 1 = anchor station beacon, 2 = climbing cargo light-pod)
//     w: podSlotIndex (0..3 for partId == 2; 0 otherwise)

export const SPACE_TETHER_RIBBON_SEGMENTS = 16;
export const SPACE_TETHER_PODS_PER_TETHER = 4;
export const SPACE_TETHER_VERTEX_FLOATS = 4;
export const SPACE_TETHER_VERTEX_STRIDE = SPACE_TETHER_VERTEX_FLOATS * 4;

export interface SpaceTetherMeshData {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly vertexCount: number;
  readonly indexCount: number;
}

/** Builds the deterministic static mesh for one space-elevator tether + anchor + 4 climber pods. */
export function buildSpaceTetherMeshData(): SpaceTetherMeshData {
  const ribbonVerts = (SPACE_TETHER_RIBBON_SEGMENTS + 1) * 2;
  const anchorVerts = 4;
  const podVerts = SPACE_TETHER_PODS_PER_TETHER * 4;
  const vertexCount = ribbonVerts + anchorVerts + podVerts;

  const ribbonIndices = SPACE_TETHER_RIBBON_SEGMENTS * 6;
  const anchorIndices = 6;
  const podIndices = SPACE_TETHER_PODS_PER_TETHER * 6;
  const indexCount = ribbonIndices + anchorIndices + podIndices;

  const vertices = new Float32Array(vertexCount * SPACE_TETHER_VERTEX_FLOATS);
  const indices = new Uint16Array(indexCount);

  let vOff = 0;
  let iOff = 0;
  let baseVert = 0;

  // Part 0: 16-segment curved carbon-nanotube elevator ribbon (v from 0 at ground to 1 at top).
  for (let s = 0; s <= SPACE_TETHER_RIBBON_SEGMENTS; s++) {
    // Non-linear distribution puts slightly higher density near ground & top hub.
    const tLin = s / SPACE_TETHER_RIBBON_SEGMENTS;
    const v = tLin * tLin * (3 - 2 * tLin) * 0.25 + tLin * 0.75;
    vertices[vOff++] = -1;
    vertices[vOff++] = v;
    vertices[vOff++] = 0;
    vertices[vOff++] = 0;

    vertices[vOff++] = 1;
    vertices[vOff++] = v;
    vertices[vOff++] = 0;
    vertices[vOff++] = 0;
  }
  for (let s = 0; s < SPACE_TETHER_RIBBON_SEGMENTS; s++) {
    const a = baseVert + s * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices[iOff++] = a;
    indices[iOff++] = c;
    indices[iOff++] = b;
    indices[iOff++] = b;
    indices[iOff++] = c;
    indices[iOff++] = d;
  }
  baseVert += ribbonVerts;

  // Part 1: Highland anchor station docking beacon quad at baseH.
  const quadCorners: readonly (readonly [number, number])[] = [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ];
  for (const [qx, qy] of quadCorners) {
    vertices[vOff++] = qx;
    vertices[vOff++] = qy;
    vertices[vOff++] = 1;
    vertices[vOff++] = 0;
  }
  indices[iOff++] = baseVert;
  indices[iOff++] = baseVert + 2;
  indices[iOff++] = baseVert + 1;
  indices[iOff++] = baseVert + 1;
  indices[iOff++] = baseVert + 2;
  indices[iOff++] = baseVert + 3;
  baseVert += anchorVerts;

  // Part 2: 4 ascending/descending cargo climber light-pod quads per tether.
  for (let pod = 0; pod < SPACE_TETHER_PODS_PER_TETHER; pod++) {
    for (const [qx, qy] of quadCorners) {
      vertices[vOff++] = qx;
      vertices[vOff++] = qy;
      vertices[vOff++] = 2;
      vertices[vOff++] = pod;
    }
    indices[iOff++] = baseVert;
    indices[iOff++] = baseVert + 2;
    indices[iOff++] = baseVert + 1;
    indices[iOff++] = baseVert + 1;
    indices[iOff++] = baseVert + 2;
    indices[iOff++] = baseVert + 3;
    baseVert += 4;
  }

  return { vertices, indices, vertexCount, indexCount };
}
