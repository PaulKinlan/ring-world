struct Scene {
  eye: vec4f, // w = aspect
  forward: vec4f, // w = diagnostic mode
  sun: vec4f, // w = sample spacing
  star: vec4f,
  sky: vec4f,
}
@group(0) @binding(0) var<uniform> scene: Scene;
@group(0) @binding(1) var shade: texture_depth_2d;

struct Hit {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) n: vec3f,
  @location(2) uv: vec2f,
}
fn right(f: vec3f) -> vec3f { return normalize(cross(vec3f(0,0,1), f)); }
fn project(p: vec3f) -> vec4f {
  let f = scene.forward.xyz;
  let r = right(f);
  let d = p - scene.eye.xyz;
  return vec4f(2.2 * dot(d,r) / scene.eye.w, 2.2 * dot(d,cross(f,r)), 0.2, dot(d,f));
}
fn shadow(p: vec3f) -> vec4f {
  let d = p - vec3f(16,16,12);
  let f = -scene.sun.xyz;
  let r = right(f);
  return vec4f(dot(d,r)/26, dot(d,cross(f,r))/26, 0.5-dot(d,f)/60, 1);
}
// The projected tangent square is a tight bound. Perspective interpolation on
// its plane gives the exact ray-plane hit (including hardware fragment depth).
fn hit(p: vec3f, n: vec3f, i: u32, disc: bool, caster: bool) -> Hit {
  var uv = vec2f(0);
  var q = p;
  if disc {
    uv = vec2f(f32(i & 1u),f32((i >> 1u) & 1u))*2-1;
    let referenceAxis = select(vec3f(0,0,1),vec3f(1,0,0),abs(n.z)>0.93);
    let t = normalize(cross(n,referenceAxis));
    q += (uv.x*t+uv.y*cross(n,t))*scene.sun.w*0.96;
  }
  return Hit(select(project(q),shadow(q),caster),q,n,uv);
}
@vertex fn mesh(@location(0) p: vec3f,@location(1) n: vec4f) -> Hit { return hit(p,n.xyz,0,false,false); }
@vertex fn meshCaster(@location(0) p: vec3f,@location(1) n: vec4f) -> Hit { return hit(p,n.xyz,0,false,true); }
@vertex fn splat(@location(0) p: vec3f,@location(1) n: vec3f,@builtin(vertex_index) i: u32) -> Hit { return hit(p,n,i,true,false); }
@vertex fn splatCaster(@location(0) p: vec3f,@location(1) n: vec3f,@builtin(vertex_index) i: u32) -> Hit { return hit(p,n,i,true,true); }

// Truncate an isotropic tangent Gaussian at two sigma. Opaque winner, not alpha blending.
fn coverage(uv:vec2f) {
  if exp(-2*dot(uv,uv)) < exp(-2.0) { discard; }
}
@fragment fn depth(h: Hit) { coverage(h.uv); }
@fragment fn colour(h: Hit) -> @location(0) vec4f {
  coverage(h.uv);
  let n = normalize(h.n);
  let sp = shadow(h.p + n*0.09);
  let texel = vec2i((sp.xy*vec2f(0.5,-0.5)+0.5)*vec2f(textureDimensions(shade)));
  let visible = select(0.0,1.0,sp.z+0.0015>=textureLoad(shade,texel,0));
  if scene.forward.w == 1 { return vec4f(vec3f(1/(1+0.008/h.clip.z)),1); }
  if scene.forward.w == 2 { return vec4f(vec3f(visible),1); }
  let diffuse = visible*max(0,dot(n,scene.sun.xyz));
  let light = scene.star.rgb*diffuse + scene.sky.rgb*(0.14+0.24*max(0,n.z));
  let band = 0.85+0.15*sin(h.p.z*4.2+sin(h.p.y*0.8));
  let rock = mix(vec3f(0.5,0.27,0.14)*band,vec3f(0.26,0.36,0.12),smoothstep(0.8,0.96,n.z));
  return vec4f(sqrt(light*rock),1);
}
