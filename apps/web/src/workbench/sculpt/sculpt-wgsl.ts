// WebGPU WGSL shaders for `/wb/sculpt/`: PBR mesh pass (lit, smooth/flat normals, UV, AO,
// edge-wear + relief normal mapping), crisp wireframe overlay, ground grid, and 3D blueprint planes (#5860).

export const SCULPT_MESH_WGSL = /* wgsl */ `
struct SculptUniforms {
  viewProj: mat4x4<f32>,
  eyeAndMode: vec4<f32>,      // xyz = eye, w = mode (0 lit, 1 smooth nrm, 2 flat nrm, 3 uv, 4 ao, 5 wear)
  sunDirAndWear: vec4<f32>,   // xyz = sun dir, w = condition wear
  sunColorAndRelief: vec4<f32>, // rgb = star rgb, w = relief strength
  dustAndAmt: vec4<f32>,      // rgb = dust, w = dust amount
  coverAndPeak: vec4<f32>,    // rgb = cover, w = cover peak
  palette: array<vec4<f32>, 8>,
};

@group(0) @binding(0) var<uniform> u: SculptUniforms;
@group(0) @binding(1) var reliefSampler: sampler;
@group(0) @binding(2) var reliefTex: texture_2d<f32>;

struct VsIn {
  @location(0) pos: vec3<f32>,
  @location(1) normalOct: vec2<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) masks: vec4<f32>,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) masks: vec4<f32>,
};

fn decodeOctSnorm(e: vec2<f32>) -> vec3<f32> {
  var nx = e.x;
  var ny = e.y;
  let nz = 1.0 - abs(nx) - abs(ny);
  let fold = max(-nz, 0.0);
  nx += select(fold, -fold, nx >= 0.0);
  ny += select(fold, -fold, ny >= 0.0);
  return normalize(vec3<f32>(nx, ny, nz));
}

@vertex
fn vsMain(vin: VsIn) -> VsOut {
  var out: VsOut;
  out.clipPos = u.viewProj * vec4<f32>(vin.pos, 1.0);
  out.worldPos = vin.pos;
  out.worldNormal = decodeOctSnorm(vin.normalOct);
  out.uv = vin.uv;
  out.masks = vin.masks;
  return out;
}

@fragment
fn fsMain(fin: VsOut) -> @location(0) vec4<f32> {
  // Derivatives computed strictly in uniform control flow before inspection branching.
  let dpdxPos = dpdx(fin.worldPos);
  let dpdyPos = dpdy(fin.worldPos);
  let flatCross = cross(dpdxPos, dpdyPos);
  let flatLen2 = dot(flatCross, flatCross);
  let flatN = select(
    normalize(fin.worldNormal),
    flatCross * inverseSqrt(max(flatLen2, 1e-10)),
    flatLen2 > 1e-10,
  );
  let vertN = normalize(fin.worldNormal);

  let mode = i32(round(u.eyeAndMode.w));
  let reliefSample = textureSample(reliefTex, reliefSampler, fin.uv);
  let reliefTang = reliefSample.xyz * 2.0 - 1.0;

  if (mode == 1) {
    return vec4<f32>(vertN * 0.5 + 0.5, 1.0);
  }
  if (mode == 2) {
    return vec4<f32>(flatN * 0.5 + 0.5, 1.0);
  }
  if (mode == 3) {
    let cx = floor(fin.uv.x * 16.0);
    let cy = floor(fin.uv.y * 16.0);
    let checker = ((i32(cx) + i32(cy)) & 1) == 0;
    let tint = select(vec3<f32>(0.18, 0.24, 0.32), vec3<f32>(fin.uv.x, fin.uv.y, 0.72), checker);
    return vec4<f32>(tint, 1.0);
  }
  if (mode == 4) {
    let ao = clamp(fin.masks.y * reliefSample.w, 0.0, 1.0);
    return vec4<f32>(vec3<f32>(ao), 1.0);
  }
  if (mode == 5) {
    let wearVal = clamp(fin.masks.z, 0.0, 1.0);
    return vec4<f32>(mix(vec3<f32>(0.08, 0.1, 0.14), vec3<f32>(1.0, 0.76, 0.34), wearVal), 1.0);
  }

  // Build world-space perturbed normal for live Nano Banana PBR relief skin preview.
  let upVec = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(vertN.y) > 0.96);
  let tangX = normalize(cross(upVec, vertN));
  let tangY = cross(vertN, tangX);
  let reliefAmt = u.sunColorAndRelief.w;
  let perturbed = normalize(
    vertN * (1.0 - reliefAmt * 0.35 + reliefTang.z * reliefAmt * 0.35) +
    (tangX * reliefTang.x + tangY * reliefTang.y) * (reliefAmt * 0.85),
  );

  let matSlot = min(7u, u32(round(fin.masks.x * 255.0)));
  let slotPacked = u.palette[matSlot];
  let packedFin = slotPacked.w;
  let metallic = select(0.0, 1.0, packedFin >= 9.5);
  let rough = clamp(select(packedFin, packedFin - 10.0, packedFin >= 9.5), 0.04, 1.0);

  let ao = clamp(fin.masks.y * mix(1.0, reliefSample.w, reliefAmt * 0.65), 0.05, 1.0);
  let wear = clamp(fin.masks.z * (0.35 + u.sunDirAndWear.w * 0.9), 0.0, 1.0);
  var albedo = slotPacked.rgb;
  albedo = mix(albedo, vec3<f32>(0.78, 0.75, 0.7), wear * 0.32);
  albedo = mix(albedo, u.dustAndAmt.rgb, (1.0 - ao) * u.dustAndAmt.w);

  let upCover = smoothstep(0.35, 0.85, perturbed.y) * u.coverAndPeak.w * u.sunDirAndWear.w;
  albedo = mix(albedo, u.coverAndPeak.rgb, clamp(upCover, 0.0, 0.75));

  let lightDir = normalize(u.sunDirAndWear.xyz);
  let viewDir = normalize(u.eyeAndMode.xyz - fin.worldPos);
  let halfVec = normalize(lightDir + viewDir);

  let ndotl = max(dot(perturbed, lightDir), 0.0);
  let ndoth = max(dot(perturbed, halfVec), 0.0);
  let fres = pow(clamp(1.0 - max(dot(perturbed, viewDir), 0.0), 0.0, 1.0), 4.0);

  let hemi = mix(vec3<f32>(0.11, 0.14, 0.2), vec3<f32>(0.34, 0.42, 0.56), perturbed.y * 0.5 + 0.5);
  let specExp = mix(12.0, 96.0, 1.0 - rough);
  let specPow = pow(ndoth, specExp) * (0.04 + metallic * 0.65) * (1.0 - rough * 0.65);

  let lit =
    albedo * (1.0 - metallic * 0.65) * (hemi * ao + u.sunColorAndRelief.rgb * ndotl) +
    mix(vec3<f32>(1.0), albedo, metallic) * (u.sunColorAndRelief.rgb * specPow + hemi * fres * 0.45 * ao);

  let tone = lit / (lit + vec3<f32>(0.75));
  return vec4<f32>(pow(max(tone, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)), 1.0);
}
`;

export const SCULPT_LINE_WGSL = /* wgsl */ `
struct LineUniforms {
  viewProj: mat4x4<f32>,
  color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uLine: LineUniforms;

struct LineVsIn {
  @location(0) pos: vec3<f32>,
};

@vertex
fn vsLine(vin: LineVsIn) -> @builtin(position) vec4<f32> {
  return uLine.viewProj * vec4<f32>(vin.pos, 1.0);
}

@fragment
fn fsLine() -> @location(0) vec4<f32> {
  return uLine.color;
}
`;

export const SCULPT_PLANE_WGSL = /* wgsl */ `
struct PlaneUniforms {
  viewProj: mat4x4<f32>,
  opacity: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uPlane: PlaneUniforms;
@group(0) @binding(1) var planeSampler: sampler;
@group(0) @binding(2) var planeTex: texture_2d<f32>;

struct PlaneVsIn {
  @location(0) pos: vec3<f32>,
  @location(1) uv: vec2<f32>,
};

struct PlaneVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsPlane(vin: PlaneVsIn) -> PlaneVsOut {
  var out: PlaneVsOut;
  out.clipPos = uPlane.viewProj * vec4<f32>(vin.pos, 1.0);
  out.uv = vin.uv;
  return out;
}

@fragment
fn fsPlane(fin: PlaneVsOut) -> @location(0) vec4<f32> {
  let tex = textureSample(planeTex, planeSampler, fin.uv);
  return vec4<f32>(tex.rgb, tex.a * uPlane.opacity.x);
}
`;
