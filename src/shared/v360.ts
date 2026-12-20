// Réplica de la proyección del filtro v360 de FFmpeg (entrada equirectangular -> flat / estereográfica)
// para que la preview 360 coincida con el export. Validado con tests contra FFmpeg.
export type Vec3 = [number, number, number]

const R = Math.PI / 180

export function fovsFor(mode: 'flat' | 'tinyplanet' | 'tunnel', hfov: number, w: number, h: number) {
  if (mode === 'flat') {
    const hh = Math.min(hfov, 170)
    return { h: hh, v: (2 * Math.atan(Math.tan((hh * R) / 2) * (h / w))) / R }
  }
  const hh = Math.min(hfov, 359)
  return { h: hh, v: Math.min(359, hh * (h / w)) }
}

/** Dirección del rayo para el píxel normalizado X,Y en [-1,1] (Y hacia abajo). */
export function rayFor(X: number, Y: number, mode: 'flat' | 'tinyplanet' | 'tunnel', hfov: number, vfov: number): Vec3 {
  if (mode === 'flat') {
    const x = X * Math.tan((hfov * R) / 2)
    const y = Y * Math.tan((vfov * R) / 2)
    const l = Math.hypot(x, y, 1)
    return [x / l, y / l, 1 / l]
  }
  const x = X * Math.tan((Math.min(hfov, 359) * R) / 4)
  const y = Y * Math.tan((Math.min(vfov, 359) * R) / 4)
  const r = Math.hypot(x, y)
  if (r < 1e-9) return [0, 0, 1]
  const th = 2 * Math.atan(r)
  const s = Math.sin(th)
  return [(x / r) * s, (y / r) * s, Math.cos(th)]
}

/** Rotación: primero roll (eje Z), luego pitch (eje X), luego yaw (eje Y). */
export function rotate(v: Vec3, yaw: number, pitch: number, roll: number): Vec3 {
  let [x, y, z] = v
  const cr = Math.cos(roll * R), sr = Math.sin(roll * R)
  ;[x, y] = [x * cr - y * sr, x * sr + y * cr]
  const cp = Math.cos(pitch * R), sp = Math.sin(pitch * R)
  ;[y, z] = [y * cp - z * sp, y * sp + z * cp]
  const cy = Math.cos(yaw * R), sy = Math.sin(yaw * R)
  ;[x, z] = [x * cy + z * sy, -x * sy + z * cy]
  return [x, y, z]
}

/** Coordenadas UV (0..1) en la imagen equirectangular. */
export function toEquirect(v: Vec3): [number, number] {
  const phi = Math.atan2(v[0], v[2])
  const theta = Math.asin(Math.max(-1, Math.min(1, v[1])))
  return [(phi / Math.PI + 1) / 2, (theta / (Math.PI / 2) + 1) / 2]
}

/** Shader GLSL equivalente (WebGL2). */
export const V360_FRAG = `#version 300 es
precision highp float;
uniform sampler2D tex;
uniform vec2 res;
uniform float hfov;
uniform float vfov;
uniform vec3 ypr;
uniform int mode; // 0 flat, 1 estereográfica
out vec4 outColor;
const float D2R = 0.017453292519943295;
void main() {
  vec2 px = vec2(gl_FragCoord.x, res.y - gl_FragCoord.y);
  float X = (2.0 * px.x) / res.x - 1.0;
  float Y = (2.0 * px.y) / res.y - 1.0;
  vec3 v;
  if (mode == 0) {
    v = normalize(vec3(X * tan(hfov * D2R / 2.0), Y * tan(vfov * D2R / 2.0), 1.0));
  } else {
    float x = X * tan(min(hfov, 359.0) * D2R / 4.0);
    float y = Y * tan(min(vfov, 359.0) * D2R / 4.0);
    float r = length(vec2(x, y));
    if (r < 1e-9) { v = vec3(0.0, 0.0, 1.0); }
    else { float th = 2.0 * atan(r); float s = sin(th); v = vec3(x / r * s, y / r * s, cos(th)); }
  }
  float cr = cos(ypr.z * D2R), sr = sin(ypr.z * D2R);
  v.xy = vec2(v.x * cr - v.y * sr, v.x * sr + v.y * cr);
  float cp = cos(ypr.y * D2R), sp = sin(ypr.y * D2R);
  v.yz = vec2(v.y * cp - v.z * sp, v.y * sp + v.z * cp);
  float cy = cos(ypr.x * D2R), sy = sin(ypr.x * D2R);
  v.xz = vec2(v.x * cy + v.z * sy, -v.x * sy + v.z * cy);
  float phi = atan(v.x, v.z);
  float theta = asin(clamp(v.y, -1.0, 1.0));
  vec2 uv = vec2((phi / 3.141592653589793 + 1.0) / 2.0, (theta / 1.5707963267948966 + 1.0) / 2.0);
  outColor = texture(tex, uv);
}`
