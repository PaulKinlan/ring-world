// Shared WGSL shading and complementary screen-space dither snippets for instanced tree meshes
// and far impostor billboards. Lighting matches terrain.wgsl (same sunDir/sunVis plate shadow
// dimming, sunColor radiance, hemisphere sky/ground fill, and > 500 m chroma calming).

export const TREE_LIGHTING_WGSL = /* wgsl */ `
// Interleaved Gradient Noise (Jimenez 2014) in [0, 1).
fn treeDitherNoise(fragXY: vec2<f32>) -> f32 {
  let magic = vec3<f32>(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(floor(fragXY), magic.xy)));
}

// Signed fadeCode:
//   +weight in (0, 1] -> outgoing fade (keeps noise < weight)
//   -weight in [-1, 0) -> incoming fade complementary to outgoing (keeps noise >= 1.0 - weight)
fn treeDitherKeep(fragXY: vec2<f32>, fadeCode: f32) -> bool {
  if (fadeCode >= 0.999 || fadeCode <= -0.999) {
    return true;
  }
  let n = treeDitherNoise(fragXY);
  if (fadeCode > 0.0) {
    return n < fadeCode;
  }
  return n >= (1.0 + fadeCode);
}

// Matches terrain.wgsl direct + hemisphere fill and plate shadow dimming (frame.sunDir.w).
fn shadeTreeLit(
  shadedAlbedo: vec3<f32>,
  worldN: vec3<f32>,
  isLeaf: f32,
  backScatter: f32,
) -> vec3<f32> {
  let N = normalize(worldN);
  let L = normalize(frame.sunDir.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;

  let rawNdotL = dot(N, L);
  // Subtle wrap diffuse and warm backlit transmission for foliage clusters.
  let ndotl = max(rawNdotL, 0.0);
  let wrapLeaf = clamp((rawNdotL + 0.35) * (1.0 / 1.35), 0.0, 1.0);
  let litTerm = mix(ndotl, wrapLeaf, isLeaf * 0.55);

  let skyOcc = 0.52 + 0.48 * litTerm;
  let skyFill = vec3<f32>(0.15, 0.22, 0.34) * (0.12 + 0.88 * sunVis) * skyOcc;
  let groundFill = vec3<f32>(0.04, 0.035, 0.03) * (0.15 + 0.85 * sunVis);
  let hemi = mix(groundFill, skyFill, 0.5 + 0.5 * N.z);

  let direct = shadedAlbedo * sunCol * ((litTerm + backScatter) * sunVis * 2.2);
  return shadedAlbedo * hemi + direct;
}

fn shadeTreeSurface(
  albedo: vec3<f32>,
  worldN: vec3<f32>,
  viewDir: vec3<f32>,
  distM: f32,
  isLeaf: f32,
) -> vec3<f32> {
  let L = normalize(frame.sunDir.xyz);
  let bs = clamp(dot(viewDir, -L), 0.0, 1.0);
  let backScatter = (bs * bs * bs) * isLeaf * 0.28;

  let rawLuma = dot(albedo, vec3<f32>(0.2126, 0.7152, 0.0722));
  let distCalm = clamp((distM - 500.0) / 3500.0, 0.0, 0.22);
  let calmedAlbedo = mix(albedo, vec3<f32>(rawLuma), distCalm);
  let brightTrim = mix(1.0, 0.72, smoothstep(0.28, 0.52, rawLuma));
  return shadeTreeLit(calmedAlbedo * brightTrim, worldN, isLeaf, backScatter);
}
`;
