// Copies terrain tiles into one level of the height stack (heightfield.ts).
//
// One instanced quad per tile. `rect` is where the tile lands in the level, in level
// texels: xy is the texel of the tile's corner sample, z how many texels a side of the
// tile covers. `src` is x: the tile's layer in the terrain height array, y: tile samples
// per level texel (2, 1, 0.5, ...). Texel k of a level stands for the ground point
// (k - TEXELS / 2) texels from the level's centre, the same grid the tile samples sit
// on, so a tile of the matching level copies across exactly.

const HF_TEXELS: f32 = 256.0;
// A tile's height texture has one border sample all round: sample 1 is the tile corner.
const TILE_SAMPLES: i32 = 67;

@group(0) @binding(0) var tileHeights: texture_2d_array<f32>;

struct BlitOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) @interpolate(flat, either) rect: vec4<f32>,
  @location(1) @interpolate(flat, either) src: vec4<f32>,
};

@vertex
fn vsBlit(
  @builtin(vertex_index) vi: u32,
  @location(0) rect: vec4<f32>,
  @location(1) src: vec4<f32>,
) -> BlitOut {
  let corner = vec2<f32>(f32(vi & 1u), f32((vi >> 1u) & 1u));
  let texel = rect.xy + corner * rect.z;
  var o: BlitOut;
  // Texel row 0 is the top row of the target.
  o.pos = vec4<f32>(texel.x / HF_TEXELS * 2.0 - 1.0, 1.0 - texel.y / HF_TEXELS * 2.0, 0.0, 1.0);
  o.rect = rect;
  o.src = src;
  return o;
}

fn tileSample(i: vec2<i32>, layer: i32) -> f32 {
  let c = clamp(i, vec2<i32>(0), vec2<i32>(TILE_SAMPLES - 1));
  return textureLoad(tileHeights, c, layer, 0).r;
}

@fragment
fn fsBlit(in: BlitOut) -> @location(0) vec4<f32> {
  let dst = floor(in.pos.xy) - in.rect.xy;
  let at = dst * in.src.y + 1.0;
  let base = floor(at);
  let f = at - base;
  let i = vec2<i32>(base);
  let layer = i32(in.src.x);
  let h00 = tileSample(i, layer);
  let h10 = tileSample(i + vec2<i32>(1, 0), layer);
  let h01 = tileSample(i + vec2<i32>(0, 1), layer);
  let h11 = tileSample(i + vec2<i32>(1, 1), layer);
  let h = mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
  return vec4<f32>(h, 0.0, 0.0, 1.0);
}
