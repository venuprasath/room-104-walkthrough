// One small physically based shader for the whole room:
//   colour (texture or constant) x baked Cycles light (RGBM light map)  + emission
//   + gloss from the environment picture (box projected, blurred by roughness, specular occlusion from the light map)
//   + planar reflections for the dressing mirror and the polished floor
//   -> Blender's own view transform through a 3D LUT (or an AgX fit when the LUT is missing)
import * as THREE from 'three';

export const U = {                                    // shared by every material (same objects, so one update is enough)
  uLut: { value: null }, uLutOn: { value: 0 }, uLutLo: { value: -11 }, uLutHi: { value: 7 }, uLutN: { value: 33 },
  uExposure: { value: 1 }, uToneMap: { value: 1 }, uReflPass: { value: 0 },
  uLightMap: { value: null }, uLmRange: { value: 1 }, uLmEnc: { value: 0 },     // 0 RGBM-sqrt, 1 ymax-xz
  uEnvMap: { value: null }, uEnvOn: { value: 0 }, uBoxMin: { value: new THREE.Vector3() }, uBoxMax: { value: new THREE.Vector3() },
  uProbe: { value: new THREE.Vector3() },
  uFloorTex: { value: null }, uFloorMat: { value: new THREE.Matrix4() }, uFloorOn: { value: 0 }, uFloorGain: { value: 1.6 },
  uMirrorTex: { value: null }, uMirrorMat: { value: new THREE.Matrix4() }, uMirrorOn: { value: 0 },
  uReflHDR: { value: 1 },
  uClip: { value: new THREE.Vector4(0, 0, 0, 1) },     // reflection passes: drop what lies behind the mirror / floor plane
  // floor reflection pass (17.12.2026): what the mirrored camera sees through a point of the floor plane where there is
  // no floor (inside a wall, under a skirting: the garden card behind the culled wall) never shows itself, but the blur
  // carried it into the floor beside the skirting as a bright line. Such pixels are written with alpha 0 and the blur
  // and the floor lookup leave them out. uMask: floor plan seen from above (1 = floor), uMaskBox: x0, z0, 1/w, 1/d
  uMask: { value: null }, uMaskOn: { value: 0 }, uMaskBox: { value: new THREE.Vector4(0, 0, 1, 1) }, uMaskY: { value: 0 },
  // the worker's post.py (look.json "post"): white balance gains, exposure, shoulder, sRGB, S-curve
  uPostWb: { value: new THREE.Vector3(1, 1, 1) }, uPostExp: { value: 1 }, uPostSh: { value: 0.72 }, uPostCon: { value: 0.12 },
  uPostOvr: { value: 3 }, uPostOvw: { value: 0.6 },
};

const VERT = /* glsl */`
attribute vec4 nrm;
attribute vec2 lmuv;
#ifdef VCOLOR
attribute vec4 col;
varying vec4 vCol;
#endif
varying vec3 vW;
varying vec3 vN;
varying vec2 vUv0;
varying vec2 vUv1;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vN = mat3(modelMatrix) * nrm.xyz;
  vUv0 = uv;
  vUv1 = lmuv;
#ifdef VCOLOR
  vCol = col;
#endif
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

export const TONE = /* glsl */`
uniform highp sampler3D uLut;
uniform float uLutOn, uLutLo, uLutHi, uLutN, uExposure, uToneMap;
uniform vec3 uPostWb;
uniform float uPostExp, uPostSh, uPostCon, uPostOvr, uPostOvw;
vec3 postTone(vec3 lin) {                      // post.py process() for the room (same arithmetic, same order)
  lin = lin * uPostWb * uPostExp;
  float m = max(max(lin.r, lin.g), lin.b);
  float mm = m > uPostSh ? uPostSh + (1.0 - uPostSh) * (1.0 - exp(-(m - uPostSh) / (1.0 - uPostSh))) : m;
  vec3 o = lin * (mm / max(m, 1e-6));
  float over = clamp((m - 1.0) / uPostOvr, 0.0, 1.0);
  float l = dot(o, vec3(0.2126, 0.7152, 0.0722));
  o = o * (1.0 - over * uPostOvw) + vec3(max(l, max(max(o.r, o.g), o.b)) * over * uPostOvw);
  o = clamp(o, 0.0, 1.0);
  vec3 s = mix(12.92 * o, 1.055 * pow(max(o, vec3(1e-9)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), o));
  s = s - uPostCon * sin(6.283185307 * s) / 6.283185307;
  return clamp(s, 0.0, 1.0);
}
vec3 agxFit(vec3 color) {                      // three.js AgX fit (used only when there is no LUT)
  const mat3 inset = mat3(vec3(0.856627153315983, 0.137318972929847, 0.11189821299995),
    vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903), vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859));
  const mat3 outset = mat3(vec3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826),
    vec3(-0.11060664309660323, 1.157823702216272, -0.11060664309660294), vec3(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405));
  const mat3 toRec2020 = mat3(vec3(0.6274, 0.0691, 0.0164), vec3(0.3293, 0.9195, 0.0880), vec3(0.0433, 0.0113, 0.8956));
  const mat3 fromRec2020 = mat3(vec3(1.6605, -0.1246, -0.0182), vec3(-0.5876, 1.1329, -0.1006), vec3(-0.0728, -0.0083, 1.1187));
  color = inset * (toRec2020 * color);
  color = clamp((log2(max(color, 1e-10)) + 12.47393) / 16.500999, 0.0, 1.0);
  vec3 x2 = color * color, x4 = x2 * x2;
  color = 15.5 * x4 * x2 - 40.14 * x4 * color + 31.96 * x4 - 6.868 * x2 * color + 0.4298 * x2 + 0.1191 * color - 0.00232;
  color = fromRec2020 * pow(max(vec3(0.0), outset * color), vec3(2.2));
  return pow(clamp(color, 0.0, 1.0), vec3(1.0 / 2.2));
}
vec3 toDisplay(vec3 c) {
  c = max(c * uExposure, vec3(0.0));
#if defined(POST)
  return postTone(c);
#elif defined(HAS_LUT)
  vec3 t = clamp((log2(max(c, vec3(1e-9))) - uLutLo) / (uLutHi - uLutLo), 0.0, 1.0);
  return texture(uLut, t * ((uLutN - 1.0) / uLutN) + 0.5 / uLutN).rgb;
#else
  return agxFit(c);
#endif
}`;

const FRAG = /* glsl */`
#define ENVMAP_TYPE_CUBE_UV
#include <cube_uv_reflection_fragment>
${TONE}
uniform vec3 uColor;
uniform sampler2D uMap;
uniform sampler2D uLightMap;
uniform vec3 uBdRefl, uCoat, uGWb;
uniform float uGGain, uGKnee, uGMax;
uniform float uLmRange, uLmEnc, uRough, uMetal, uF0, uOpacity, uScale, uReflPass, uEnvOn, uFloorOn, uFloorGain, uMirrorOn, uReflHDR;
uniform vec4 uClip;
uniform sampler2D uMask;
uniform float uMaskOn, uMaskY;
uniform vec4 uMaskBox;
uniform vec3 uEmit;
uniform sampler2D uEnvMap;
uniform vec3 uBoxMin, uBoxMax, uProbe;
uniform sampler2D uFloorTex, uMirrorTex;
uniform sampler2D uDetail;
uniform float uDetailScale, uDetailK, uBumpH;
uniform mat4 uFloorMat, uMirrorMat;
varying vec3 vW;
varying vec3 vN;
varying vec2 vUv0;
varying vec2 vUv1;
#ifdef VCOLOR
varying vec4 vCol;
#endif

vec3 boxDir(vec3 d, vec3 p) {                 // parallax-corrected reflection direction inside the room box
  vec3 a = (uBoxMax - p) / d, b = (uBoxMin - p) / d;
  vec3 f = max(a, b);
  float t = min(min(f.x, f.y), f.z);
  return t > 0.0 && all(greaterThan(p, uBoxMin - 0.5)) && all(lessThan(p, uBoxMax + 0.5)) ? p + d * t - uProbe : d;
}
vec3 env(vec3 d, float r) { return textureCubeUV(uEnvMap, d, r).rgb; }
vec2 envBRDF(float r, float nv) {             // Karis' mobile fit
  const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022), c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 q = r * c0 + c1;
  float a = min(q.x * q.x, exp2(-9.28 * nv)) * q.x + q.y;
  return vec2(-1.04, 1.04) * a + q.zw;
}
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float dither() {                              // +-1/2 level of noise against 8-bit banding in smooth light
  return (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
}
vec3 outColor(vec3 c) { return uToneMap > 0.5 ? toDisplay(c) + dither() : c; }

void main() {
  if (dot(vec4(vW, 1.0), uClip) < 0.0) discard;
  if (uMaskOn > 0.5) {                                // floor reflection pass: seen through floor plane without floor?
    vec3 dv = vW - cameraPosition;
    vec2 q = (cameraPosition.xz + dv.xz * ((uMaskY - cameraPosition.y) / max(dv.y, 1e-6)) - uMaskBox.xy) * uMaskBox.zw;
    if (dv.y <= 0.0 || any(lessThan(q, vec2(0.0))) || any(greaterThan(q, vec2(1.0))) || texture2D(uMask, q).r < 0.5) {
      gl_FragColor = vec4(0.0); return;
    }
  }
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(cameraPosition - vW);
  float nv = clamp(dot(N, V), 1e-3, 1.0);
#ifdef BACKDROP
  vec3 c = texture2D(uMap, vUv0).rgb * uScale;
  if (uReflPass > 0.5) c *= uBdRefl;                  // floor and mirror: the garden with the room grade only
  else {                                              // through the glass: post.py's garden level for this view
    c *= uGGain;                                      // (app.js gardenLevel) and its soft highlight limit
    if (uGKnee > 0.0) {
      float m = max(max(c.r * uGWb.r, c.g * uGWb.g), c.b * uGWb.b);
      if (m > uGKnee) c *= (uGKnee + (uGMax - uGKnee) * (1.0 - exp(-(m - uGKnee) / (uGMax - uGKnee)))) / m;
    }
  }
  gl_FragColor = vec4(outColor(c), 1.0);
  return;
#else
  vec3 albedo = uColor;
  float rough = uRough;
  #ifdef HAS_MAP
    albedo = texture2D(uMap, vUv0).rgb;
  #endif
  #ifdef VCOLOR
    albedo = mix(vCol.rgb / 12.92, pow((vCol.rgb + 0.055) / 1.055, vec3(2.4)), step(0.04045, vCol.rgb));
    rough = vCol.a;
  #endif
  vec4 lt = texture2D(uLightMap, vUv1);
  vec3 E;
  if (uLmEnc > 0.5) {                                 // ymax-xz: brightest channel + chromaticity (export_bake.py ymxz)
    float e2 = lt.r * lt.r;
    vec3 c = vec3(lt.g, max(1.0 - lt.g - lt.b, 0.0), lt.b);
    E = c / max(max(c.r, c.g), max(c.b, 1e-4)) * (e2 / max(1.0 - e2, 1e-4));
  } else { E = lt.rgb * lt.a; E = E * E * uLmRange; }
  #ifdef LMFULL
    albedo = vec3(1.0);                               // light map holds colour and the light shining through
  #endif
  #ifdef DETAIL
    {                                                 // fine relief tile (export_bake.py 5b), triplanar in world metres
      vec3 nw = abs(normalize(vN)); nw *= nw; nw *= nw; nw /= (nw.x + nw.y + nw.z);
      vec3 q = vW * uDetailScale;
      float dd = texture2D(uDetail, q.zy).r * nw.x + texture2D(uDetail, q.xz).r * nw.y + texture2D(uDetail, q.xy).r * nw.z;
      albedo *= max(1.0 + (dd * 2.0 - 1.0) * uDetailK, 0.0);
    }
  #endif
  vec3 col;
  float alpha = 1.0;
  #if defined(MIRROR)
    if (uMirrorOn > 0.5 && uReflPass < 0.5) {
      vec4 p = uMirrorMat * vec4(vW, 1.0);
      vec3 m = texture2D(uMirrorTex, p.xy / p.w).rgb;
      if (uReflHDR < 0.5) { gl_FragColor = vec4(m * uColor, 1.0); return; }
      col = m * uColor;
    } else {
      col = env(boxDir(reflect(-V, N), vW), 0.0) * uColor;
    }
  #elif defined(GLASS)
    vec2 ab = envBRDF(0.02, nv);
    float F = 0.04 * ab.x + ab.y;
    col = uEnvOn > 0.5 ? env(boxDir(reflect(-V, N), vW), 0.02) : vec3(0.0);
    // the box-projected room picture cannot show what a pane at a grazing angle really mirrors (the window lining
    // next to it); cap the mirror part so the lining behind the pane shows through instead of a grey sheet
    alpha = clamp(F + 0.02, 0.0, 0.35);
  #else
    col = albedo * E * (1.0 - uMetal) + uEmit;
    #if defined(COAT) && !defined(SPEC) && !defined(FLOOR)
    {                                                 // rough materials: Cycles' thin mirror layer and sheen on top of
      float a = clamp(uCoat.x + uCoat.y * pow(1.0 - nv, uCoat.z), 0.0, 0.6);   // the colour (export_bake.py 8b)
      vec3 li = E;
      if (uEnvOn > 0.5) {
        float so = clamp(lum(E) / max(lum(env(N, 1.0)), 1e-4), 0.0, 1.0);    // dark corners do not mirror the bright room
        li = env(boxDir(reflect(-V, N), vW), max(rough, 0.5)) * so;
      }
      col = albedo * E * (1.0 - a) + li * a + uEmit;
    }
    #endif
    #if defined(SPEC) || defined(FLOOR)
      #ifdef ALBEDO_BUMP
      {                                               // wood: grain from the colour picture as a height (metres) for the sheen
        float hh = lum(albedo) * uBumpH;              // (screen-space surface gradient, no tangents needed)
        vec3 dpx = dFdx(vW), dpy = dFdy(vW);
        float dhx = dFdx(hh), dhy = dFdy(hh);
        vec3 r1 = cross(dpy, N), r2 = cross(N, dpx);
        float det = dot(dpx, r1);
        vec3 g = sign(det) * (dhx * r1 + dhy * r2);
        N = normalize(abs(det) * N - g);
        nv = clamp(dot(N, V), 1e-3, 1.0);
      }
      #endif
      vec3 F0 = mix(vec3(uF0), albedo, uMetal);
      vec2 ab = envBRDF(rough, nv);
      vec3 Fs = F0 * ab.x + ab.y;
      vec3 R = reflect(-V, N);
      vec3 envAvg = uEnvOn > 0.5 ? env(N, 1.0) : vec3(1.0);
      float so = clamp(lum(E) / max(lum(envAvg), 1e-4), 0.0, 1.0);          // dark corners do not mirror the bright room
      #ifdef FLOOR
        if (uFloorOn > 0.5 && uReflPass < 0.5) {
          vec4 p = uFloorMat * vec4(vW, 1.0);
          vec4 rr = texture2D(uFloorTex, p.xy / p.w);      // alpha: share of real reflection in the blurred texel
          vec3 r = rr.rgb / max(rr.a, 1e-3);
          vec3 Ff = clamp(Fs * uFloorGain, 0.0, 1.0) * step(0.004, rr.a);
          if (uReflHDR < 0.5) { gl_FragColor = vec4(mix(toDisplay(col * (1.0 - Ff)), r, Ff), 1.0); return; }
          col = col * (1.0 - Ff) + r * Ff;
        } else if (uEnvOn > 0.5) {
          col += env(boxDir(R, vW), max(rough, 0.12)) * Fs * so * uFloorGain * 0.8;
        }
      #else
        if (uEnvOn > 0.5) col = col * (1.0 - Fs * (1.0 - uMetal)) + env(boxDir(R, vW), rough) * Fs * so;
      #endif
    #endif
    alpha = uOpacity;
  #endif
  gl_FragColor = vec4(outColor(col), alpha);
#endif
}`;

let cubeDefines = {};
export function setEnvDefines(pmremTexture) {           // the same numbers three.js derives for a PMREM texture
  const h = pmremTexture.image.height, maxMip = Math.log2(h) - 2;
  cubeDefines = {
    CUBEUV_TEXEL_WIDTH: 1.0 / (3 * Math.max(Math.pow(2, maxMip), 7 * 16)),
    CUBEUV_TEXEL_HEIGHT: 1.0 / h,
    CUBEUV_MAX_MIP: maxMip.toFixed(1),
  };
}

let hasLut = false, hasPost = false, coatOn = true;
export function setCoat(on) { coatOn = on; }
export function setLut(on) { hasLut = on; }
export function setPost(p) {                            // look.json "post" from scene.json, or null
  hasPost = !!p;
  if (!p) return;
  U.uPostWb.value.set(...(p.wb || [1, 1, 1])); U.uPostExp.value = Math.pow(2, p.exposure || 0);
  U.uPostSh.value = p.shoulder ?? 0.72; U.uPostCon.value = p.contrast ?? 0.12;
  U.uPostOvr.value = p.over_range ?? 3.0; U.uPostOvw.value = p.over_white ?? 0.6;
}

export function makeMaterial(m, { map = null, backdropScale = 1, detail = null } = {}) {
  const defines = { ...cubeDefines };
  if (hasLut) defines.HAS_LUT = '';
  if (hasPost) defines.POST = '';
  const role = m.role || 'diffuse';
  if (!defines.CUBEUV_MAX_MIP) Object.assign(defines, { CUBEUV_TEXEL_WIDTH: 1 / 768, CUBEUV_TEXEL_HEIGHT: 1 / 256, CUBEUV_MAX_MIP: '6.0' });
  if (map) defines.HAS_MAP = '';
  if (m.vcolor) defines.VCOLOR = '';
  if (m.lmfull) defines.LMFULL = '';
  if (detail) defines.DETAIL = '';
  if (map && m.bump) defines.ALBEDO_BUMP = '';
  if (role === 'backdrop') defines.BACKDROP = '';
  else if (role === 'mirror') defines.MIRROR = '';
  else if (role === 'glass') defines.GLASS = '';
  else if (role === 'floor') defines.FLOOR = '';
  else if (role === 'metal' || role === 'screen' || m.spec || (!m.vcolor && (m.rough ?? 1) < 0.5)) defines.SPEC = '';
  if (m.coat && role === 'diffuse' && !defines.SPEC && !m.lmfull && coatOn) defines.COAT = '';
  const mat = new THREE.ShaderMaterial({
    name: m.name || role,
    vertexShader: VERT, fragmentShader: FRAG, defines,
    uniforms: {
      ...U,
      uColor: { value: new THREE.Vector3(...(m.color || [0.8, 0.8, 0.8])) },
      uMap: { value: map },
      uBdRefl: { value: new THREE.Vector3(...(m.refl || [1, 1, 1])) },
      uCoat: { value: new THREE.Vector3(...(m.coat || [0, 0, 1])) },
      uGGain: { value: 1 }, uGKnee: { value: 0 }, uGMax: { value: 0.9 }, uGWb: { value: new THREE.Vector3(1, 1, 1) },
      uRough: { value: role === 'screen' ? Math.min(m.rough ?? 0.05, m.rough_max ?? 0.05) : (m.rough ?? 0.6) },
      uMetal: { value: role === 'mirror' ? 1 : (m.metal ?? 0) },
      uF0: { value: m.f0 ?? 0.04 },
      uEmit: { value: new THREE.Vector3(...(m.emit || [0, 0, 0])) },
      uOpacity: { value: m.opacity ?? 1 },
      uScale: { value: backdropScale },
      uDetail: { value: detail }, uDetailScale: { value: detail ? 1 / m.detail.size_m : 1 }, uDetailK: { value: detail ? m.detail.k : 0 },
      uBumpH: { value: m.bump || 0 },
    },
    side: THREE.DoubleSide,
    transparent: role === 'glass' || (m.opacity ?? 1) < 0.99,
    depthWrite: !(role === 'glass' || (m.opacity ?? 1) < 0.99),
  });
  mat.userData.role = role;
  return mat;
}

// equirect RGBM picture -> linear half-float equirect render target (for PMREM)
export function rgbmToLinear(renderer, tex, range) {
  const w = tex.image.width, h = tex.image.height;
  const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { t: { value: tex }, r: { value: range } },
    vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D t; uniform float r; varying vec2 v; void main(){ vec4 c = texture2D(t, v); vec3 x = c.rgb * c.a; gl_FragColor = vec4(x * x * r, 1.0); }',
    depthTest: false, depthWrite: false,
  }));
  const s = new THREE.Scene(); s.add(q);
  const cam = new THREE.Camera();
  const old = renderer.getRenderTarget();
  renderer.setRenderTarget(rt); renderer.render(s, cam); renderer.setRenderTarget(old);
  q.geometry.dispose(); q.material.dispose();
  rt.texture.mapping = THREE.EquirectangularReflectionMapping;
  return rt;
}
