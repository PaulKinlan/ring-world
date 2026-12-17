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

fn modelPlaceLocalPos(inst: ModelInstance, position: vec3<f32>) -> vec3<f32> {
  if (modelHasCraftAttitude(inst)) {
    let pr = unpack2x16snorm(modelRoles[MODEL_CRAFT_ATT_PR_IDX]) * MODEL_ATT_PI;
    let yo = unpack2x16snorm(modelRoles[MODEL_CRAFT_ATT_YO_IDX]).x * MODEL_ATT_PI;
    return modelToLocal(modelApplyAttitude(position, pr.x, pr.y, yo), inst.yaw - yo) * inst.scale;
  }
  return modelToLocal(position, inst.yaw) * inst.scale;
}

fn modelPlaceLocalNormal(inst: ModelInstance, decodedN: vec3<f32>) -> vec3<f32> {
  if (modelHasCraftAttitude(inst)) {
    let pr = unpack2x16snorm(modelRoles[MODEL_CRAFT_ATT_PR_IDX]) * MODEL_ATT_PI;
    let yo = unpack2x16snorm(modelRoles[MODEL_CRAFT_ATT_YO_IDX]).x * MODEL_ATT_PI;
    return modelToLocal(modelApplyAttitude(decodedN, pr.x, pr.y, yo), inst.yaw - yo);
  }
  return modelToLocal(decodedN, inst.yaw);
}
`;
