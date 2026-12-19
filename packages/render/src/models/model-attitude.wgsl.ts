// 3D pitch, bank roll, and authored yawOffset orientation helpers for mounted craft in ModelPass (#7184).
export const MODEL_ATTITUDE_WGSL = /* wgsl */ `
const MODEL_CRAFT_ATT_SLOT_IDX: u32 = 257u;
const MODEL_CRAFT_ATT_PR_IDX: u32 = 258u;
const MODEL_CRAFT_ATT_YO_IDX: u32 = 259u;
const MODEL_ATT_PI: f32 = 3.14159265;

fn modelApplyAttitude(v: vec3<f32>, pitch: f32, roll: f32, yawOff: f32) -> vec3<f32> {
  let cyo = cos(yawOff);
  let syo = sin(yawOff);
  let v1 = vec3<f32>(v.z * syo + v.x * cyo, v.y, v.z * cyo - v.x * syo);
  let cr = cos(roll);
  let sr = sin(roll);
  let v2 = vec3<f32>(v1.x * cr + v1.y * sr, -v1.x * sr + v1.y * cr, v1.z);
  let cp = cos(pitch);
  let sp = sin(pitch);
  return vec3<f32>(v2.x, v2.y * cp + v2.z * sp, -v2.y * sp + v2.z * cp);
}

fn modelHasCraftAttitude(inst: ModelInstance) -> bool {
  if (arrayLength(&modelRoles) <= MODEL_CRAFT_ATT_YO_IDX) {
    return false;
  }
  let attSlot = modelRoles[MODEL_CRAFT_ATT_SLOT_IDX];
  if (attSlot == 0u) {
    return false;
  }
  let roleSlot = u32(max(floor(inst.tintSeed), 0.0));
  return roleSlot == attSlot;
}

// tools/models/generate/wing-suit.ts partitions solids at the two spar bearings.
// Transform normals by inverse scale then the same hinge/flare/bank rotations.
fn wingJoint(v: vec3<f32>, x: f32, isNormal: bool, pr: vec2<f32>, openness: f32) -> vec3<f32> {
  // Negative opening selects first person. The hinge cut never crosses a
  // triangle, so collapsing the pilot removes it in all passes, shadows too.
  if (openness < 0.0 && abs(x) <= 0.35) {
    return select(vec3<f32>(0.0), v, isNormal);
  }
  let t = min(abs(openness), 1.0);
  let root = select(vec3<f32>(0.0, 1.48, -0.28), vec3<f32>(0.0), isNormal);
  var p = v - root;
  if (abs(x) > 0.35) {
    let pivot = select(vec3<f32>(sign(x)*0.35, 0.0, 0.0), vec3<f32>(0.0), isNormal);
    let stretch = mix(vec3<f32>(0.21, 0.48, 0.12), vec3<f32>(1.0), t);
    let q = (p - pivot) * select(stretch, 1.0 / stretch, isNormal);
    let folded = modelApplyAttitude(q, pr.x*t, sign(x)*(1.0-t)*1.56, 0.0);
    p = pivot + folded;
  }
  let result = modelApplyAttitude(p, 0.0, pr.y*t, 0.0) + root;
  if (isNormal) { return normalize(result); }
  return result;
}

fn modelPlaceLocalPos(inst: ModelInstance, position: vec3<f32>) -> vec3<f32> {
  if (modelHasCraftAttitude(inst)) {
    let pr = unpack2x16snorm(modelRoles[MODEL_CRAFT_ATT_PR_IDX]) * MODEL_ATT_PI;
    let joint = unpack2x16snorm(modelRoles[MODEL_CRAFT_ATT_YO_IDX]) * MODEL_ATT_PI;
    if (joint.y > 0.5) {
      return modelToLocal(wingJoint(position, position.x, false, pr, joint.x), inst.yaw) * inst.scale;
    }
    return modelToLocal(modelApplyAttitude(position, pr.x, pr.y, joint.x), inst.yaw - joint.x) * inst.scale;
  }
  return modelToLocal(position, inst.yaw) * inst.scale;
}

fn modelPlaceLocalNormal(inst: ModelInstance, decodedN: vec3<f32>, x: f32) -> vec3<f32> {
  if (modelHasCraftAttitude(inst)) {
    let pr = unpack2x16snorm(modelRoles[MODEL_CRAFT_ATT_PR_IDX]) * MODEL_ATT_PI;
    let joint = unpack2x16snorm(modelRoles[MODEL_CRAFT_ATT_YO_IDX]) * MODEL_ATT_PI;
    if (joint.y > 0.5) {
      return modelToLocal(wingJoint(decodedN, x, true, pr, joint.x), inst.yaw);
    }
    return modelToLocal(modelApplyAttitude(decodedN, pr.x, pr.y, joint.x), inst.yaw - joint.x);
  }
  return modelToLocal(decodedN, inst.yaw);
}
`;
