// Room walkthrough: loads data/<room>/ written by tools/export_bake.py, walks it with baked Cycles light,
// switches to the 360 pictures. URL options: ?room=104  ?q=light|full  ?view=<name or number>  ?shot=<name or number>
// (still picture for screenshots, no interface)  ?stats=1 (frame rate, draw calls)
import * as THREE from 'three';
import { U, makeMaterial, setEnvDefines, setLut, setPost, setCoat, rgbmToLinear } from './materials.js?v=7';
import { Planar } from './reflect.js?v=7';
import { Walker } from './walk.js';
import { PanoViewer } from './pano.js';

// the web host sometimes answers 'busy' for a single file: try each file up to 4 times before giving up
const again = async f => { for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= 3) throw e; await new Promise(r => setTimeout(r, 500 * 2 ** i)); } } };
const load0 = THREE.Loader.prototype.loadAsync;
THREE.Loader.prototype.loadAsync = function (url, onProgress) { return again(() => load0.call(this, url, onProgress)); };
const fetch = (url, opt) => again(async () => { const r = await window.fetch(url, opt); if (r.status >= 500 || r.status === 429) throw new Error(url + ' ' + r.status); return r; });

const Q = new URLSearchParams(location.search);
const ROOM = window.ROOM_NOW;                  // set in index.html from ?room=
const BASE = `data/${ROOM}/`;
const SHOT = Q.get('shot');
const isTouch = matchMedia('(pointer:coarse)').matches || ('ontouchstart' in window && navigator.maxTouchPoints > 0);
const weak = (navigator.deviceMemory && navigator.deviceMemory <= 3) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 3);
const LIGHT = Q.get('q') ? Q.get('q') === 'light' : weak;
const $ = id => document.getElementById(id);
if (SHOT !== null) document.body.classList.add('shot');
if (isTouch) document.body.classList.add('touch');
document.body.classList.add('walk');

const loadFill = $('loadfill'), loadMsg = $('loadmsg'), loadPct = $('loadpct');
let loadDone = 0, loadTotal = 1;
const step = (n = 1) => { loadDone += n; const p = Math.min(100, Math.round(100 * loadDone / loadTotal)); loadFill.style.width = p + '%'; loadPct.textContent = p + ' %'; };
function fail(msg) { loadMsg.textContent = msg; loadFill.style.background = '#b33'; throw new Error(msg); }

// ------------------------------------------------------------------ renderer
const renderer = new THREE.WebGLRenderer({ antialias: !LIGHT || SHOT !== null, powerPreference: 'high-performance', preserveDrawingBuffer: SHOT !== null });
if (!renderer.capabilities.isWebGL2) fail('This browser has no WebGL 2.');
const DPR = SHOT !== null ? 1 : Math.min(devicePixelRatio || 1, LIGHT ? 1 : (isTouch ? 1.5 : 2));
renderer.setPixelRatio(DPR);
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.info.autoReset = false;
document.body.prepend(renderer.domElement);
const gl = renderer.getContext();
const HDR_RT = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
U.uReflHDR.value = HDR_RT ? 1 : 0;

// ------------------------------------------------------------------ loading
const worker = new Worker(new URL('./pngworker.js', import.meta.url));
let wid = 0; const waiting = new Map();
worker.onmessage = e => { const w = waiting.get(e.data.id); waiting.delete(e.data.id); e.data.error ? w.rej(new Error(e.data.error)) : w.res(e.data); };
const decodePNG = url => again(() => new Promise((res, rej) => { const id = ++wid; waiting.set(id, { res, rej }); worker.postMessage({ id, url: new URL(url, location.href).href }); }));

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000);
const camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.03, 80);
const S = await fetch(BASE + 'scene.json').then(r => r.ok ? r.json() : fail(`No data for room ${ROOM} (${BASE}scene.json).`));
document.title = 'Mathura Residency | ' + window.ROOMS[ROOM][0];
const texList = [...new Set(S.materials.filter(m => m.tex).map(m => LIGHT ? m.tex_s : m.tex))];
const detList = [...new Set(S.materials.filter(m => m.detail).map(m => m.detail.file))];
loadTotal = 4 + texList.length + detList.length + S.backdrops.length;

const geoP = fetch(BASE + S.geo).then(r => r.arrayBuffer()).then(b => { step(); return b; });
// phones get the half-size light map (a 4096 map needs ~85 MB of GPU memory); ?q=full forces the big one
const phone = isTouch && Math.min(screen.width, screen.height) < 600 && Q.get('q') !== 'full';
const lmP = decodePNG(BASE + (LIGHT || phone ? S.lightmap.file_s : S.lightmap.file)).then(d => { step(); return d; });
const envP = decodePNG(BASE + S.env.file).then(d => { step(); return d; });
const lutP = S.post ? Promise.resolve(step()).then(() => null)          // post.py tone step in the shader: no LUT needed
  : fetch(BASE + S.lut.file).then(r => r.ok ? r.arrayBuffer() : null).then(b => { step(); return b; }).catch(() => null);
const tl = new THREE.TextureLoader();
const maxAniso = renderer.capabilities.getMaxAnisotropy();
const texP = Object.fromEntries(texList.map(f => [f, tl.loadAsync(BASE + f).then(t => {
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = Math.min(LIGHT ? 2 : 8, maxAniso); t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; step(); return t; })]));
const detP = Object.fromEntries(detList.map(f => [f, tl.loadAsync(BASE + f).then(t => {      // fine relief tiles (repeat)
  t.colorSpace = THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = Math.min(LIGHT ? 2 : 8, maxAniso);
  step(); return t; }).catch(() => { step(); return null; })]));
const bdP = S.backdrops.map(b => tl.loadAsync(BASE + ((LIGHT || phone) && b.file_s ? b.file_s : b.file)).then(t => {
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 8; step(); return t; }));
const panoManP = fetch(BASE + 'pano/pano.json').then(r => r.ok ? r.json() : null).catch(() => null);

const [geo, lm, envImg, lutBuf] = await Promise.all([geoP, lmP, envP, lutP]).catch(e => fail('Loading failed: ' + e.message));

// light map
const lmTex = new THREE.DataTexture(lm.data, lm.width, lm.height, THREE.RGBAFormat, THREE.UnsignedByteType);
lmTex.generateMipmaps = true; lmTex.minFilter = THREE.LinearMipmapLinearFilter; lmTex.magFilter = THREE.LinearFilter;
lmTex.flipY = false; lmTex.needsUpdate = true;
U.uLightMap.value = lmTex; U.uLmRange.value = S.lightmap.range; U.uLmEnc.value = S.lightmap.encoding === 'ymax-xz' ? 1 : 0;

// environment: RGBM equirect -> linear -> PMREM (blur levels for rough surfaces)
const envTex = new THREE.DataTexture(envImg.data, envImg.width, envImg.height, THREE.RGBAFormat, THREE.UnsignedByteType);
envTex.magFilter = THREE.LinearFilter; envTex.minFilter = THREE.LinearFilter; envTex.needsUpdate = true;
const envLin = rgbmToLinear(renderer, envTex, S.env.range);
const pmrem = new THREE.PMREMGenerator(renderer);
const envRT = pmrem.fromEquirectangular(envLin.texture);
envLin.dispose(); envTex.dispose(); pmrem.dispose();
setEnvDefines(envRT.texture);
U.uEnvMap.value = envRT.texture; U.uEnvOn.value = 1;
U.uBoxMin.value.set(Math.min(S.env.box_min[0], S.env.box_max[0]), Math.min(S.env.box_min[1], S.env.box_max[1]), Math.min(S.env.box_min[2], S.env.box_max[2]));
U.uBoxMax.value.set(Math.max(S.env.box_min[0], S.env.box_max[0]), Math.max(S.env.box_min[1], S.env.box_max[1]), Math.max(S.env.box_min[2], S.env.box_max[2]));
U.uProbe.value.set(...S.env.probe);

// Blender view transform LUT
if (lutBuf) {
  const n = S.lut.size, src = new Uint16Array(lutBuf), d = new Uint16Array(n * n * n * 4);
  const one = THREE.DataUtils.toHalfFloat(1);
  for (let i = 0, j = 0; i < n * n * n; i++, j += 3) { d[i * 4] = src[j]; d[i * 4 + 1] = src[j + 1]; d[i * 4 + 2] = src[j + 2]; d[i * 4 + 3] = one; }
  const lt = new THREE.Data3DTexture(d, n, n, n);
  lt.format = THREE.RGBAFormat; lt.type = THREE.HalfFloatType; lt.minFilter = lt.magFilter = THREE.LinearFilter;
  lt.wrapS = lt.wrapT = lt.wrapR = THREE.ClampToEdgeWrapping; lt.unpackAlignment = 1; lt.needsUpdate = true;
  U.uLut.value = lt; U.uLutOn.value = 1; setLut(true); U.uLutLo.value = S.lut.log2_min; U.uLutHi.value = S.lut.log2_max; U.uLutN.value = n;
} else U.uExposure.value = Math.pow(2, S.lut.exposure || 0);
// from round 2 the final pictures come out of post.py: the same tone step here, exactly (see tools/tonecheck)
if (S.post) { setPost(S.post); U.uExposure.value = 1; }

// geometry and materials
const texByFile = {};
for (const f of texList) texByFile[f] = await texP[f];
const detByFile = {};
for (const f of detList) detByFile[f] = await detP[f];
setCoat(Q.get('coat') !== '0');                 // ?coat=0: without the thin mirror layer of rough materials (to compare)
const mats = S.materials.map(m => makeMaterial(m, { map: m.tex ? texByFile[LIGHT ? m.tex_s : m.tex] : null,
  detail: m.detail && Q.get('detail') !== '0' ? detByFile[m.detail.file] : null }));
const floorMeshes = [], mirrorMeshes = [], meshes = [];
for (const g of S.groups) {
  const bg = new THREE.BufferGeometry();
  const view = (T, r) => new T(geo, r[0], r[1] / T.BYTES_PER_ELEMENT);
  bg.setAttribute('position', new THREE.BufferAttribute(view(Float32Array, g.pos), 3));
  bg.setAttribute('nrm', new THREE.BufferAttribute(view(Int8Array, g.nrm), 4, true));
  if (g.uv0) bg.setAttribute('uv', new THREE.BufferAttribute(view(Uint16Array, g.uv0), 2, true));
  bg.setAttribute('lmuv', new THREE.BufferAttribute(view(Uint16Array, g.uv1), 2, true));
  if (g.col) bg.setAttribute('col', new THREE.BufferAttribute(view(Uint8Array, g.col), 4, true));
  bg.setIndex(new THREE.BufferAttribute(view(g.itype === 2 ? Uint16Array : Uint32Array, g.idx), 1));
  bg.boundingSphere = new THREE.Sphere(new THREE.Vector3(g.bs[0], g.bs[1], g.bs[2]), g.bs[3]);
  const mesh = new THREE.Mesh(bg, mats[g.mat]);
  mesh.matrixAutoUpdate = false;
  const role = S.materials[g.mat].role;
  if (role === 'glass') mesh.renderOrder = 2;
  if (role === 'floor') floorMeshes.push(mesh);
  if (role === 'mirror') mirrorMeshes.push(mesh);
  scene.add(mesh); meshes.push(mesh);
}
// the view out of the windows: a card with the Cycles picture of the trees and sky
// post.py brings the garden seen through the glass to the same median leaf brightness in every picture (gain gmin..gmax
// on the leaf median). Here the same per frame: the leaf cells of the card that the camera sees through the glass,
// their median raw brightness, the gain from it (eased over about 0.3 s while walking), applied as gain ** contrast to
// the card, which export_bake.py stored at gain kref.
const gardens = [];
function gardenKnee(G, mat) { mat.uniforms.uGKnee.value = G.knee || 0; mat.uniforms.uGMax.value = G.kmax || 0.9; mat.uniforms.uGWb.value.set(...G.wbx); }
function gardenLevel(G, mat) {
  gardenKnee(G, mat);
  const b64 = t => Uint8Array.from(atob(t), c => c.charCodeAt(0));
  const code = b64(G.lum), cnt = b64(G.cnt), [gw, gh] = G.grid;
  const c = G.corners.map(p => new THREE.Vector3(...p)), gl = G.glass.map(p => new THREE.Vector3(...p));
  const ex = c[1].clone().sub(c[0]), ey = c[3].clone().sub(c[0]);
  const g0 = gl[0], e1 = gl[1].clone().sub(g0), e2 = gl[3].clone().sub(g0), gn = e1.clone().cross(e2).normalize();
  const l1 = e1.lengthSq(), l2 = e2.lengthSq();
  // the window reveal: the same opening at the room side of the wall (room bounds), so that oblique views lose the
  // edge of the garden the wall hides, as in the renders
  const ax = Math.abs(gn.x) > Math.abs(gn.z) ? 0 : 1, gc = gl.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(0.25);
  const bx = S.bounds, mid = (bx.min[ax] + bx.max[ax]) / 2, inner = (ax ? gc.z : gc.x) > mid ? bx.max[ax] : bx.min[ax];
  const o0 = g0.clone(); if (ax) o0.z = inner; else o0.x = inner;
  const od = gn.x * o0.x + gn.y * o0.y + gn.z * o0.z;
  const cells = [];
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const k = j * gw + i; if (!cnt[k] || !code[k]) continue;
    const p = c[0].clone().addScaledVector(ex, (i + 0.5) / gw).addScaledVector(ey, (j + 0.5) / gh);
    cells.push(p.x, p.y, p.z, code[k], cnt[k]);
  }
  const P = new Float32Array(cells), hist = new Float64Array(256), M = new THREE.Matrix4();
  let k = null, target = G.fixed || G.kref;
  function measure(cam) {
    M.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); const e = M.elements, C = cam.position;
    const gd = gn.x * (g0.x - C.x) + gn.y * (g0.y - C.y) + gn.z * (g0.z - C.z);
    const odc = od - (gn.x * C.x + gn.y * C.y + gn.z * C.z);
    hist.fill(0); let tot = 0;
    for (let q = 0; q < P.length; q += 5) {
      const x = P[q], y = P[q + 1], z = P[q + 2];
      const w = e[3] * x + e[7] * y + e[11] * z + e[15]; if (w <= 0) continue;
      const sx = (e[0] * x + e[4] * y + e[8] * z + e[12]) / w, sy = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w;
      if (sx < -1 || sx > 1 || sy < -1 || sy > 1) continue;
      const dx = x - C.x, dy = y - C.y, dz = z - C.z, den = gn.x * dx + gn.y * dy + gn.z * dz;
      if (Math.abs(den) < 1e-6) continue;
      const t = gd / den; if (t <= 0 || t >= 1) continue;                 // the glass lies between the eye and the card
      const qx = C.x + dx * t - g0.x, qy = C.y + dy * t - g0.y, qz = C.z + dz * t - g0.z;
      const a = (qx * e1.x + qy * e1.y + qz * e1.z) / l1, b = (qx * e2.x + qy * e2.y + qz * e2.z) / l2;
      if (a < 0 || a > 1 || b < 0 || b > 1) continue;
      const t2 = odc / den;                                               // and through the room-side opening
      if (t2 > 0 && t2 < 1) {
        const rx = C.x + dx * t2 - o0.x, ry = C.y + dy * t2 - o0.y, rz = C.z + dz * t2 - o0.z;
        const a2 = (rx * e1.x + ry * e1.y + rz * e1.z) / l1, b2 = (rx * e2.x + ry * e2.y + rz * e2.z) / l2;
        if (a2 < 0 || a2 > 1 || b2 < 0 || b2 > 1) continue;
      }
      hist[P[q + 3]] += P[q + 4]; tot += P[q + 4];
    }
    if (tot < 255 * 2) return null;                                       // (almost) no garden in view: keep the level
    let acc = 0, m = 1; for (; m < 256; m++) { acc += hist[m]; if (acc >= tot / 2) break; }
    return Math.pow(2, m / G.enc[1] - G.enc[0]);                         // median raw leaf brightness of the card
  }
  // calibration: what post.py measured (through the scene's glass) from each camera that sees the window, over what the
  // card gives there; between the cameras blended by position and direction
  const cal = [];
  for (const v of G.calib || []) {
    const cc = new THREE.PerspectiveCamera(v.fov, v.aspect, 0.05, 100);
    cc.position.set(...v.pos); cc.lookAt(cc.position.clone().add(new THREE.Vector3(...v.dir))); cc.updateMatrixWorld(); cc.updateProjectionMatrix();
    const mc = measure(cc);
    if (mc) cal.push({ p: new THREE.Vector3(...v.pos), d: new THREE.Vector3(...v.dir).normalize(), lc: Math.log(v.m / mc), name: v.name,
                       lb: Math.log(v.b || 1) });   // b = measured web/Blender garden correction at this camera (room 108); 1 in the other rooms
  }
  const lc0 = cal.length ? cal.reduce((s, c) => s + c.lc, 0) / cal.length : 0;
  const fwd = new THREE.Vector3();
  function corr(cam) {
    if (!cal.length) return 1;
    cam.getWorldDirection(fwd); let sw = 0, sl = 0;
    for (const c of cal) { const w = Math.exp(-cam.position.distanceToSquared(c.p) / 2) * Math.exp(-(1 - fwd.dot(c.d)) / 0.15) + 1e-4;
      sw += w; sl += w * c.lc; }
    return Math.exp(sw > 1e-3 ? sl / sw : lc0);
  }
  function bias(cam) {                             // room 108: the card's own median, as measured here, is off for some cameras
    if (!cal.length) return 1;
    cam.getWorldDirection(fwd); let sw = 0, sl = 0;
    for (const c of cal) { const w = Math.exp(-cam.position.distanceToSquared(c.p) / 2) * Math.exp(-(1 - fwd.dot(c.d)) / 0.15) + 1e-4;
      sw += w; sl += w * c.lb; }
    return Math.exp(sw > 1e-3 ? sl / sw : 0);
  }
  const TW = 0.94;                                 // the app's glass in front of the card lets through about this much
  return {
    update(cam, dt, now) {                         // true while the level is still moving
      const m = measure(cam);
      if (m !== null) { const c = corr(cam), mB = m * c;
        target = Math.min(Math.max(G.level / mB, G.gmin), G.gmax) * c * bias(cam); }   // post.py's gain on what its picture shows
      if (k === null || now) k = target; else k *= Math.pow(target / k, 1 - Math.exp(-dt / 0.3));
      mat.uniforms.uGGain.value = Math.pow(k / G.kref, G.contrast) / TW;
      return Math.abs(Math.log(target / k)) > 0.004;
    },
    get calibration() { return cal.map(c => [c.name, +Math.exp(c.lc).toFixed(3)]); },
    get gain() { return k; }, get target() { return target; },
  };
}
const bdTex = await Promise.all(bdP);
S.backdrops.forEach((b, i) => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(b.corners.flat(), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv ? b.uv.flat() : [0, 0, 1, 0, 1, 1, 0, 1], 2));   // beyond 0..1: border stretched
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const m = new THREE.Mesh(g, makeMaterial({ role: 'backdrop', name: 'backdrop', refl: b.refl }, { map: bdTex[i], backdropScale: b.scale }));
  m.matrixAutoUpdate = false; scene.add(m);
  if (b.garden && Q.get('garden') !== 'fixed') gardens.push(gardenLevel(b.garden, m.material));
  else if (b.garden) { m.material.uniforms.uGGain.value = Math.pow(b.garden.fixed / b.garden.kref, b.garden.contrast); gardenKnee(b.garden, m.material); }
});

// planar reflections
// the floor plan from above (floor-role triangles at floor height) as a mask texture for the floor reflection pass
function floorMask(list, fy) {
  const tris = [], lo = [1e9, 1e9], hi = [-1e9, -1e9];
  for (const m of list) {
    const P = m.geometry.attributes.position.array, I = m.geometry.index.array;
    for (let i = 0; i < I.length; i += 3) {
      const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
      if (Math.abs(P[a + 1] - fy) > 0.003 || Math.abs(P[b + 1] - fy) > 0.003 || Math.abs(P[c + 1] - fy) > 0.003) continue;
      const t = [P[a], P[a + 2], P[b], P[b + 2], P[c], P[c + 2]];
      if ((t[2] - t[0]) * (t[5] - t[1]) - (t[3] - t[1]) * (t[4] - t[0]) < 0) t.push(...t.splice(2, 2));   // all one way round
      tris.push(t);
      for (const k of [0, 2, 4]) { lo[0] = Math.min(lo[0], tris.at(-1)[k]); hi[0] = Math.max(hi[0], tris.at(-1)[k]);
        lo[1] = Math.min(lo[1], tris.at(-1)[k + 1]); hi[1] = Math.max(hi[1], tris.at(-1)[k + 1]); }
    }
  }
  if (!tris.length) return false;
  lo[0] -= 0.05; lo[1] -= 0.05; hi[0] += 0.05; hi[1] += 0.05;
  const px = Math.max((hi[0] - lo[0]) / 2048, (hi[1] - lo[1]) / 2048, 0.0025);      // 2.5 mm a pixel, at most 2048
  const W = Math.ceil((hi[0] - lo[0]) / px), H = Math.ceil((hi[1] - lo[1]) / px);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.beginPath();
  for (const t of tris) {
    g.moveTo((t[0] - lo[0]) / px, (t[1] - lo[1]) / px); g.lineTo((t[2] - lo[0]) / px, (t[3] - lo[1]) / px);
    g.lineTo((t[4] - lo[0]) / px, (t[5] - lo[1]) / px); g.closePath();
  }
  g.fill('nonzero');
  const tex = new THREE.CanvasTexture(cv);
  tex.flipY = false; tex.generateMipmaps = false; tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  U.uMask.value = tex; U.uMaskY.value = fy;
  U.uMaskBox.value.set(lo[0], lo[1], 1 / (W * px), 1 / (H * px));
  return true;
}
let floorRefl = null, mirrorRefl = null;
const reflOn = !LIGHT;
if (S.floor && floorMeshes.length && reflOn) {
  floorRefl = new Planar({ point: new THREE.Vector3(0, S.floor.y, 0), normal: new THREE.Vector3(0, 1, 0), scale: 0.5, blur: 2, hdr: HDR_RT, clip: U.uClip,
    clipOffset: 0.0006, mask: floorMask(floorMeshes, S.floor.y) ? U.uMaskOn : null });   // 17.12.2026: clipOffset was 0.004
                                                 // (the lowest 4 mm of skirtings and door bottoms were missing in the reflection)
  U.uFloorTex.value = floorRefl.texture; U.uFloorOn.value = 1;
}
if (S.mirror && mirrorMeshes.length) {
  mirrorRefl = new Planar({ point: new THREE.Vector3(...S.mirror.point), normal: new THREE.Vector3(...S.mirror.normal), scale: LIGHT ? 0.4 : 0.75, hdr: HDR_RT, clip: U.uClip, clipOffset: 0.02 });
  U.uMirrorTex.value = mirrorRefl.texture; U.uMirrorOn.value = 1;
}
const mirrorBox = new THREE.Box3();
mirrorMeshes.forEach(m => { m.geometry.computeBoundingBox(); mirrorBox.union(m.geometry.boundingBox); });

// ------------------------------------------------------------------ walking
const walker = new Walker(camera, renderer.domElement, {
  colliders: S.colliders, exclude: S.exclude, bounds: S.bounds, floorY: S.floor_y, eye: S.eye_height,
});
walker.bindStick($('stick'), $('knob'));
function walkFov() {                                    // about 95 degrees across, within 55..80 degrees tall
  const a = innerWidth / innerHeight;
  return THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(95) / 2) / a)), 55, 80);
}
walker.fovWalk = walkFov();
const V3 = a => new THREE.Vector3(...a);
function viewFov(v) {                                   // keep the picture's width on narrow screens
  const a = innerWidth / innerHeight, va = v.size[0] / v.size[1];
  if (a >= va || SHOT !== null) return v.fov;
  const h = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(v.fov) / 2) * va);
  return Math.min(100, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(h / 2) / a)));
}
walker.setPose(V3(S.start.pos), V3(S.start.target), walker.fovWalk);
const findView = k => { if (k == null) return -1; const n = +k; if (Number.isInteger(n) && n >= 1 && n <= S.views.length) return n - 1; return S.views.findIndex(v => v.name === k || v.name.includes(k)); };
const viewLabel = v => { const s = v.name.replace(/^\d+_\d+_/, '').replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); };

// ------------------------------------------------------------------ 360 pictures
const panoMan = await panoManP;
let pano = null;
if (panoMan && panoMan.items && panoMan.items.length) {
  pano = new PanoViewer(renderer, { panos: S.panos.filter(p => panoMan.items.some(it => it.name === p.name)), manifest: panoMan, base: BASE,
    light: LIGHT, floorY: S.floor_y, hotEl: $('hot'), fadeEl: $('fade'), onChange: i => {
      if (panoNow >= 0 && panoNow !== i && !panoGoingBack) { backPano.push(panoNow); if (backPano.length > 30) backPano.shift(); }
      panoGoingBack = false; panoNow = i; drawChips(); } });
} else {
  $('mPano').disabled = true; $('mPano').title = 'The 360 pictures are not ready yet';
}

// ------------------------------------------------------------------ interface
let mode = 'walk', dirty = true, stats = Q.get('stats') === '1';
const chips = $('chips');
// Back: where you were before each jump (walk: the place and view direction; 360: the previous position)
const backWalk = [], backPano = [];
let panoNow = -1, panoGoingBack = false;
function jump(pos, target, fov) {
  const d = new THREE.Vector3(); camera.getWorldDirection(d);
  backWalk.push({ pos: camera.position.clone(), target: camera.position.clone().addScaledVector(d, 3), fov: camera.fov });
  if (backWalk.length > 30) backWalk.shift();
  walker.flyTo(pos, target, fov); dirty = true; drawChips();
}
function chip(text, title, fn) {
  const c = document.createElement('button'); c.textContent = text; if (title) c.title = title; c.onclick = fn; chips.appendChild(c); return c;
}
function drawChips() {
  chips.innerHTML = '';
  if (mode === 'walk') {
    if (backWalk.length) chip('\u2190 Back', 'Back to where you were', () => { const b = backWalk.pop(); walker.flyTo(b.pos, b.target, b.fov); dirty = true; drawChips(); }).id = 'back';
    chip('Start', 'Back to the room door', () => jump(V3(S.start.pos), V3(S.start.target), walker.fovWalk)).id = 'start';
    S.views.forEach(v => chip(viewLabel(v), '', () => jump(V3(v.pos), V3(v.target), viewFov(v))));
  } else if (pano) {
    if (backPano.length) chip('\u2190 Back', 'Back to the previous 360 view', () => { panoGoingBack = true; pano.go(backPano.pop(), true); }).id = 'back';
    pano.panos.forEach((p, i) => {
      const c = document.createElement('button'); c.textContent = pano.label(i);
      if (i === pano.cur) c.classList.add('on');
      c.onclick = () => pano.go(i, true);
      chips.appendChild(c);
    });
  }
}
function setMode(m) {
  if (m === mode || (m === 'pano' && !pano)) return;
  mode = m;
  $('mWalk').classList.toggle('on', m === 'walk'); $('mPano').classList.toggle('on', m === 'pano');
  document.body.classList.toggle('walk', m === 'walk');
  walker.enabled = m === 'walk';
  if (pano) { pano.setActive(m === 'pano'); if (m === 'pano' && pano.cur < 0) pano.go(0); }
  $('tilt').style.display = m === 'pano' && isTouch && 'DeviceOrientationEvent' in window ? '' : 'none';
  hint(m === 'walk' ? (isTouch ? 'Drag to look around. Use the round stick to walk.' : 'Drag to look around. W A S D or the arrow keys to walk.')
    : (isTouch ? 'Drag to look around, pinch to zoom. Tap a white ring to move.' : 'Drag to look around, wheel to zoom. Click a white ring to move.'));
  drawChips(); dirty = true;
}
// other rooms: a fresh page load, so the memory of this room is freed first (phones). Walk or 360 and the quality stay as chosen
for (const [no, [name, short]] of Object.entries(window.ROOMS)) {
  const b = document.createElement('button'); b.textContent = short; b.title = name;
  if (no === ROOM) { b.className = 'on'; b.setAttribute('aria-current', 'true'); }
  b.onclick = () => { if (no === ROOM) return; const p = new URLSearchParams(location.search); p.set('room', no); p.delete('view');
    if (mode === 'pano') p.set('mode', 'pano'); else p.delete('mode'); location.search = p.toString(); };
  $('rooms').appendChild(b);
}
$('mWalk').onclick = () => setMode('walk');
$('mPano').onclick = () => setMode('pano');
$('tilt').onclick = async () => { const on = await pano.setTilt(!pano.tilt); $('tilt').classList.toggle('on', on); };
$('quality').textContent = LIGHT ? 'Sharper' : 'Lighter';
$('quality').onclick = () => { const p = new URLSearchParams(location.search); p.set('q', LIGHT ? 'full' : 'light'); location.search = p.toString(); };
let hintT = 0;
function hint(t, secs = 5) { const h = $('hint'); h.textContent = t; h.classList.toggle('long', secs > 5); h.style.opacity = 1; clearTimeout(hintT); hintT = setTimeout(() => { h.style.opacity = 0; }, secs * 1000); }
$('help').onclick = () => hint(mode === 'walk'
  ? (isTouch ? 'Drag on the picture to look around. Push the round stick to walk; walls and furniture stop you. ' : 'Drag with the mouse to look around. W A S D or the arrow keys to walk; walls and furniture stop you. ')
    + 'Start takes you back to the room door, the buttons below jump to the pictures of the room, Back returns to where you were. 360 views: the full pictures.'
  : (isTouch ? 'Drag to look around, pinch to zoom. Tap a white ring to move there. ' : 'Drag to look around, mouse wheel to zoom. Click a white ring to move there. ')
    + 'The buttons below change the position, Back returns to the previous one. Walk: back to walking.', 10);
// full screen (where the browser allows it; iPhone Safari does not, so the button is hidden there)
const fsEl = document.documentElement, canFs = !!(fsEl.requestFullscreen || fsEl.webkitRequestFullscreen);
if (!canFs || SHOT !== null) $('fs').style.display = 'none';
$('fs').onclick = () => {
  const on = document.fullscreenElement || document.webkitFullscreenElement;
  if (on) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else { const r = (fsEl.requestFullscreen || fsEl.webkitRequestFullscreen).call(fsEl); if (r && r.catch) r.catch(() => {}); }
};
const fsChange = () => { const on = !!(document.fullscreenElement || document.webkitFullscreenElement); $('fs').classList.toggle('on', on); $('fs').title = on ? 'Leave full screen' : 'Full screen'; };
document.addEventListener('fullscreenchange', fsChange); document.addEventListener('webkitfullscreenchange', fsChange);
addEventListener('keydown', e => { if (e.code === 'KeyF' && !e.ctrlKey) { stats = !stats; $('stats').style.display = stats ? 'block' : 'none'; } });
if (stats) $('stats').style.display = 'block';

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  walker.fovWalk = walkFov();
  const W = w * DPR, H = h * DPR;
  if (floorRefl) floorRefl.setSize(W, H);
  if (mirrorRefl) mirrorRefl.setSize(W, H);
  if (pano) pano.resize(w, h);
  dirty = true;
}
addEventListener('resize', resize);
addEventListener('orientationchange', () => setTimeout(resize, 150));     // portrait <-> landscape on phones
if (window.visualViewport) visualViewport.addEventListener('resize', resize);
resize();

// ------------------------------------------------------------------ frame loop
const frustum = new THREE.Frustum(), pv = new THREE.Matrix4();
let fpsN = 0, fpsT = performance.now(), fps = 0, frameMs = 0, lastCalls = 0, lastTris = 0, frames = 0, busy = 0, slowSecs = 0, slowHint = false;
let gardenDt = 0, gardenNow = true, gardenMoving = false;
function renderWalk() {
  renderer.info.reset();
  camera.updateMatrixWorld();
  if (gardens.length) { camera.updateProjectionMatrix(); gardenMoving = false;
    for (const g of gardens) gardenMoving = g.update(camera, gardenDt, gardenNow || SHOT !== null) || gardenMoving;
    gardenNow = false; gardenDt = 0; }
  U.uReflPass.value = 1; U.uToneMap.value = HDR_RT ? 0 : 1;
  if (floorRefl && floorRefl.facing(camera)) {
    floorRefl.update(renderer, scene, camera, floorMeshes);
    U.uFloorMat.value.copy(floorRefl.texMatrix); U.uFloorOn.value = 1;
  } else U.uFloorOn.value = 0;
  pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); frustum.setFromProjectionMatrix(pv);
  if (mirrorRefl && mirrorRefl.facing(camera) && frustum.intersectsBox(mirrorBox)) {
    mirrorRefl.update(renderer, scene, camera, mirrorMeshes);
    U.uMirrorMat.value.copy(mirrorRefl.texMatrix); U.uMirrorOn.value = 1;
  } else U.uMirrorOn.value = 0;
  U.uReflPass.value = 0; U.uToneMap.value = 1;
  renderer.render(scene, camera);
}
const clock = new THREE.Clock();
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(clock.getDelta(), 0.1);
  const t0 = performance.now();
  let draw = dirty || stats || gardenMoving;
  gardenDt += dt;
  if (mode === 'walk') { if (walker.update(dt)) draw = true; if (draw) renderWalk(); }
  else if (pano) { if (pano.dirty || pano.tilt || draw) { renderer.info.reset(); pano.render(); } }
  dirty = false;
  frames++;
  if (draw) { lastCalls = renderer.info.render.calls; lastTris = renderer.info.render.triangles; }
  frameMs = frameMs * 0.9 + (performance.now() - t0) * 0.1;
  fpsN++;
  const now = performance.now();
  if (draw) busy++;
  if (now - fpsT > 1000) {
    fps = fpsN * 1000 / (now - fpsT); fpsN = 0; fpsT = now;
    // slow device while walking: suggest the lighter version once
    if (!LIGHT && SHOT === null && busy > fps * 0.8) { slowSecs = fps < 24 ? slowSecs + 1 : 0;
      if (slowSecs >= 4 && !slowHint) { slowHint = true; $('quality').classList.add('on'); hint('This device is slow here: tap Lighter for a smoother walk.'); } }
    busy = 0;
    if (stats) $('stats').textContent = `${fps.toFixed(0)} fps  cpu ${frameMs.toFixed(1)} ms\n${lastCalls} draw calls  ${(lastTris / 1000).toFixed(0)}k triangles\n${LIGHT ? 'light' : 'full'}  ${renderer.domElement.width}x${renderer.domElement.height}`;
  }
}

// ------------------------------------------------------------------ start
mode = '';                      // so that setMode sets everything up (and shows the hint for the controls)
setMode('walk');
const startView = findView(SHOT ?? Q.get('view'));
if (startView >= 0) { const v = S.views[startView]; walker.setPose(V3(v.pos), V3(v.target), SHOT !== null ? v.fov : viewFov(v)); }
renderWalk(); renderWalk();
if (SHOT !== null) $('load').remove();                     // screenshots: no fading cover
else { $('load').classList.add('gone'); setTimeout(() => $('load').remove(), 600); }
loop();
if (Q.get('mode') === 'pano' && pano) setMode('pano');
// for the screenshot and test scripts
window.__app = {
  S, U, renderer, camera, walker, scene, LIGHT, HDR_RT, gardens,
  setView: k => { const i = findView(k); if (i < 0) return false; const v = S.views[i]; walker.setPose(V3(v.pos), V3(v.target), v.fov); renderWalk(); return true; },
  info: () => ({ calls: lastCalls, triangles: lastTris, fps, frameMs, frames, textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries }),
  render: renderWalk, setMode, pano,
};
requestAnimationFrame(() => requestAnimationFrame(() => { window.__readyAt = performance.now(); window.__ready = true; }));
