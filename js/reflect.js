// Planar reflection (mirror and polished floor): the room is drawn again from the camera mirrored in the plane,
// with an oblique near plane so nothing behind the plane shows. Optional blur for the soft floor reflection.
import * as THREE from 'three';

const BLUR_V = 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const BLUR_F = `uniform sampler2D t; uniform vec2 d; varying vec2 v;
void main(){
  vec4 c = texture2D(t, v) * 0.2270270270;           // alpha carried along: pixels left out of the floor reflection
  c += (texture2D(t, v + d * 1.3846153846) + texture2D(t, v - d * 1.3846153846)) * 0.3162162162;   // (alpha 0, black)
  c += (texture2D(t, v + d * 3.2307692308) + texture2D(t, v - d * 3.2307692308)) * 0.0702702703;   // do not spread
  gl_FragColor = c;
}`;

export class Planar {
  constructor({ point, normal, scale = 0.5, blur = 0, hdr = true, clip = null, clipOffset = 0.01, mask = null }) {
    this.mask = mask;                              // uniform {value}: 1 while this pass runs (materials.js uMaskOn)
    this.clip = clip;                              // uniform {value: Vector4}: the materials discard what is behind the plane
    this.clipOffset = clipOffset;                  // ... and what is closer than this in front of it (a mirror's backing
                                                   // board, slightly tilted against the glass, showed as a black wedge)
    this.n = normal.clone().normalize();
    this.p = point.clone();
    this.scale = scale; this.blur = blur;
    this.cam = new THREE.PerspectiveCamera();
    this.cam.matrixAutoUpdate = true;
    const opt = { type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: true, generateMipmaps: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.rt = new THREE.WebGLRenderTarget(4, 4, opt);
    if (blur > 0) {
      this.rt2 = new THREE.WebGLRenderTarget(4, 4, { ...opt, depthBuffer: false });
      this.bm = new THREE.ShaderMaterial({ uniforms: { t: { value: null }, d: { value: new THREE.Vector2() } },
        vertexShader: BLUR_V, fragmentShader: BLUR_F, depthTest: false, depthWrite: false });
      this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.bm);
      this.qs = new THREE.Scene(); this.qs.add(this.quad); this.qc = new THREE.Camera();
    }
    this.texMatrix = new THREE.Matrix4();
    this._v = { mw: new THREE.Vector3(), cw: new THREE.Vector3(), rot: new THREE.Matrix4(), look: new THREE.Vector3(),
      target: new THREE.Vector3(), view: new THREE.Vector3(), plane: new THREE.Plane(), clip: new THREE.Vector4(), q: new THREE.Vector4() };
  }
  get texture() { return this.rt.texture; }
  setSize(w, h) {
    const W = Math.max(4, Math.round(w * this.scale)), H = Math.max(4, Math.round(h * this.scale));
    this.rt.setSize(W, H);
    if (this.rt2) this.rt2.setSize(W, H);
  }
  // true when the plane can be seen by the camera (front side, inside the view)
  facing(camera) {
    const v = this._v;
    camera.getWorldPosition(v.cw);
    return v.view.subVectors(this.p, v.cw).dot(this.n) < 0;
  }
  update(renderer, scene, camera, hide) {
    const v = this._v, n = this.n, cam = this.cam;
    v.mw.copy(this.p);
    camera.getWorldPosition(v.cw);
    v.view.subVectors(v.mw, v.cw);
    if (v.view.dot(n) > 0) return false;
    v.view.reflect(n).negate().add(v.mw);
    v.rot.extractRotation(camera.matrixWorld);
    v.look.set(0, 0, -1).applyMatrix4(v.rot).add(v.cw);
    v.target.subVectors(v.mw, v.look).reflect(n).negate().add(v.mw);
    cam.position.copy(v.view);
    cam.up.set(0, 1, 0).applyMatrix4(v.rot).reflect(n);
    cam.lookAt(v.target);
    cam.updateMatrixWorld();
    cam.fov = camera.fov; cam.aspect = camera.aspect; cam.zoom = camera.zoom;
    cam.near = camera.near; cam.far = camera.far;
    cam.updateProjectionMatrix();
    this.texMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.texMatrix.multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
    // what lies behind the reflecting plane is dropped per pixel (uClip) instead of an oblique near plane
    if (this.clip) this.clip.value.set(n.x, n.y, n.z, -n.dot(this.p) - this.clipOffset);

    const vis = hide.map(o => o.visible);
    hide.forEach(o => { o.visible = false; });
    const old = renderer.getRenderTarget();
    let bg = null, cc = null, ca = 1;
    if (this.mask) {                               // empty pixels: alpha 0 too
      bg = scene.background; scene.background = null;
      cc = renderer.getClearColor(new THREE.Color()); ca = renderer.getClearAlpha(); renderer.setClearColor(0x000000, 0);
      this.mask.value = 1;
    }
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(scene, cam);
    if (this.mask) { this.mask.value = 0; scene.background = bg; renderer.setClearColor(cc, ca); }
    if (this.blur > 0) {
      const W = this.rt.width, H = this.rt.height;
      for (let i = 0; i < this.blur; i++) {
        this.bm.uniforms.t.value = this.rt.texture; this.bm.uniforms.d.value.set(1 / W, 0);
        renderer.setRenderTarget(this.rt2); renderer.render(this.qs, this.qc);
        this.bm.uniforms.t.value = this.rt2.texture; this.bm.uniforms.d.value.set(0, 1 / H);
        renderer.setRenderTarget(this.rt); renderer.render(this.qs, this.qc);
      }
    }
    renderer.setRenderTarget(old);
    if (this.clip) this.clip.value.set(0, 0, 0, 1);
    hide.forEach((o, i) => { o.visible = vis[i]; });
    return true;
  }
}
