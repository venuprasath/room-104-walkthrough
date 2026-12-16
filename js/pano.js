// 360 viewer: six cube faces made from each equirectangular picture (prep_panos.py), drag to look, wheel or pinch to zoom,
// optional phone tilt, round hotspots on the floor where the other positions really are.
import * as THREE from 'three';

// three.js axes: x north, y up, z east. c = centre, r = right, u = up as seen from inside (must match prep_panos.py)
export const FACES = {
  px: [[1, 0, 0], [0, 0, 1], [0, 1, 0]], nx: [[-1, 0, 0], [0, 0, -1], [0, 1, 0]],
  pz: [[0, 0, 1], [-1, 0, 0], [0, 1, 0]], nz: [[0, 0, -1], [1, 0, 0], [0, 1, 0]],
  py: [[0, 1, 0], [0, 0, 1], [-1, 0, 0]], ny: [[0, -1, 0], [0, 0, 1], [1, 0, 0]],
};
const label = n => { const s = n.replace(/^pano_\d+_/, '').replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); };

export class PanoViewer {
  constructor(renderer, { panos, manifest, base, light, floorY, hotEl, fadeEl, onChange }) {
    this.renderer = renderer; this.panos = panos; this.man = manifest; this.base = base; this.light = light;
    this.floorY = floorY; this.hotEl = hotEl; this.fadeEl = fadeEl; this.onChange = onChange;
    this.scene = new THREE.Scene();
    this.cam = new THREE.PerspectiveCamera(75, 1, 0.05, 100);
    this.yaw = 0; this.pitch = 0; this.fovMin = 30; this.fovMax = 100;
    this.cache = new Map(); this.cur = -1; this.dirty = true;
    this.tilt = false; this.devQ = new THREE.Quaternion(); this.tiltYaw = 0;
    this.loader = new THREE.TextureLoader();
    this.mats = {};
    for (const [k, [c, r, u]] of Object.entries(FACES)) {
      const C = new THREE.Vector3(...c), R = new THREE.Vector3(...r), Up = new THREE.Vector3(...u), S = 10;
      const g = new THREE.BufferGeometry();
      const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => C.clone().add(R.clone().multiplyScalar(x)).add(Up.clone().multiplyScalar(y)).multiplyScalar(S));
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts.flatMap(p => [p.x, p.y, p.z]), 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      const m = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, depthTest: false, depthWrite: false, toneMapped: false, color: 0x888888 });
      this.mats[k] = m;
      this.scene.add(new THREE.Mesh(g, m));
    }
    this.spots = panos.map((p, i) => {
      const b = document.createElement('button'); b.className = 'spot'; b.style.display = 'none';
      b.innerHTML = `<span>${label(p.name)}</span>`; b.title = 'Go to ' + label(p.name);
      b.addEventListener('click', e => { e.stopPropagation(); this.go(i, true); });
      hotEl.appendChild(b); return b;
    });
    this._bind();
  }
  label(i) { return label(this.panos[i].name); }
  async faces(i) {
    const key = i + (this.light ? 's' : '');
    if (this.cache.has(key)) return this.cache.get(key);
    const it = this.man.items.find(x => x.name === this.panos[i].name), suf = this.light ? '_s' : '';
    const p = Promise.all(Object.keys(FACES).map(k => this.loader.loadAsync(`${this.base}pano/${it.name}/${k}${suf}.jpg`).then(t => {
      t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.generateMipmaps = true;
      t.minFilter = THREE.LinearMipmapLinearFilter; t.anisotropy = 4; return [k, t];
    }))).then(Object.fromEntries);
    this.cache.set(key, p);
    if (this.cache.size > 3) {                    // keep memory small on phones
      for (const [k2, v] of this.cache) { if (k2 !== key && this.cache.size > 3) { v.then(o => Object.values(o).forEach(t => t.dispose())); this.cache.delete(k2); } }
    }
    return p;
  }
  async go(i, travel) {
    if (i === this.cur) return;
    const prev = this.cur;
    this.fadeEl.style.opacity = prev < 0 ? 0 : 0.85;
    const tex = await this.faces(i);
    const it = this.man.items.find(x => x.name === this.panos[i].name);
    if (prev < 0 && it && it.start) {             // first picture: towards the window (or the bed), prep_panos.py
      const d = it.start;
      this.yaw = Math.atan2(-d[0], -d[2]); this.pitch = THREE.MathUtils.clamp(Math.atan2(d[1], Math.hypot(d[0], d[2])), -0.35, 0.1);
    } else if (prev < 0 && this.panos.length > 1) {  // no start view given: look towards the next position
      const a = this.panos[i].pos, b = this.panos[(i + 1) % this.panos.length].pos;
      this.yaw = Math.atan2(-(b[0] - a[0]), -(b[2] - a[2])); this.pitch = -0.1;
    }
    if (travel && prev >= 0) {                     // face the way we walked
      const a = this.panos[prev].pos, b = this.panos[i].pos;
      const yaw = Math.atan2(-(b[0] - a[0]), -(b[2] - a[2]));
      this.yaw = yaw; this.pitch = Math.min(this.pitch, 0);
      if (this.tilt) this.tiltYaw += 0;
    }
    for (const [k, t] of Object.entries(tex)) { this.mats[k].map = t; this.mats[k].color.set(0xffffff); this.mats[k].needsUpdate = true; }
    this.cur = i; this.dirty = true;
    this.fadeEl.style.opacity = 0;
    if (this.onChange) this.onChange(i);
    // fetch the neighbours quietly
    for (let j = 0; j < this.panos.length; j++) if (j !== i && Math.abs(j - i) === 1) this.faces(j);
  }
  _bind() {
    const dom = this.renderer.domElement;
    this.active = false;
    const pts = new Map();
    let pinch = null;
    dom.addEventListener('pointerdown', e => {
      if (!this.active) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      dom.setPointerCapture(e.pointerId);
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), f: this.cam.fov }; }
    });
    dom.addEventListener('pointermove', e => {
      if (!this.active || !pts.has(e.pointerId)) return;
      const p = pts.get(e.pointerId);
      if (pts.size === 1) {
        const k = THREE.MathUtils.degToRad(this.cam.fov) / dom.clientHeight;
        if (this.tilt) this.tiltYaw += (e.clientX - p.x) * k;
        else {
          this.yaw += (e.clientX - p.x) * k;
          this.pitch = THREE.MathUtils.clamp(this.pitch + (e.clientY - p.y) * k, -1.5, 1.5);
        }
        this.dirty = true;
      }
      p.x = e.clientX; p.y = e.clientY;
      if (pts.size === 2 && pinch) {
        const [a, b] = [...pts.values()];
        this.setFov(pinch.f * pinch.d / Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)));
      }
    });
    const up = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; };
    dom.addEventListener('pointerup', up); dom.addEventListener('pointercancel', up);
    dom.addEventListener('wheel', e => {
      if (!this.active) return;
      e.preventDefault();
      const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
      this.setFov(this.cam.fov * Math.exp(THREE.MathUtils.clamp(px, -200, 200) * 0.0012));
    }, { passive: false });
    addEventListener('deviceorientation', e => {
      if (!this.tilt || e.alpha == null) return;
      const orient = THREE.MathUtils.degToRad((screen.orientation && screen.orientation.angle) || window.orientation || 0);
      const eu = new THREE.Euler(THREE.MathUtils.degToRad(e.beta), THREE.MathUtils.degToRad(e.alpha), -THREE.MathUtils.degToRad(e.gamma), 'YXZ');
      this.devQ.setFromEuler(eu);
      this.devQ.multiply(new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)));
      this.devQ.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -orient));
      if (this.tiltStart) {                         // keep the current view direction when tilt is switched on
        const f = new THREE.Vector3(0, 0, -1).applyQuaternion(this.devQ);
        this.tiltYaw = this.yaw - Math.atan2(-f.x, -f.z); this.tiltStart = false;
      }
      this.dirty = true;
    });
  }
  async setTilt(on) {
    if (on && typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) {
      try { if (await DeviceOrientationEvent.requestPermission() !== 'granted') return false; } catch (_) { return false; }
    }
    this.tilt = on; this.tiltStart = on; this.dirty = true;
    if (!on) { const f = new THREE.Vector3(0, 0, -1).applyQuaternion(this.cam.quaternion); this.yaw = Math.atan2(-f.x, -f.z); this.pitch = Math.asin(THREE.MathUtils.clamp(f.y, -1, 1)); }
    return on;
  }
  setFov(f) { this.cam.fov = THREE.MathUtils.clamp(f, this.fovMin, this.fovMax); this.cam.updateProjectionMatrix(); this.dirty = true; }
  resize(w, h) { this.cam.aspect = w / h; this.cam.updateProjectionMatrix(); this.dirty = true; }
  setActive(on) { this.active = on; this.spots.forEach(s => { s.style.display = 'none'; }); this.dirty = true; }
  render() {
    if (this.tilt && !this.tiltStart) {
      this.cam.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.tiltYaw).multiply(this.devQ);
    } else this.cam.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.cam.position.set(0, 0, 0);
    this.cam.updateMatrixWorld();
    this.renderer.render(this.scene, this.cam);
    // hotspots: on the floor where the other positions stand
    const me = this.panos[this.cur]; if (!me) return;
    const w = this.renderer.domElement.clientWidth, h = this.renderer.domElement.clientHeight;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.cam.quaternion);
    this.panos.forEach((p, i) => {
      const s = this.spots[i];
      if (i === this.cur) { s.style.display = 'none'; return; }
      const v = new THREE.Vector3(p.pos[0] - me.pos[0], this.floorY + 0.02 - me.pos[1], p.pos[2] - me.pos[2]);
      if (v.clone().normalize().dot(fwd) < 0.15) { s.style.display = 'none'; return; }
      v.project(this.cam);
      if (Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05) { s.style.display = 'none'; return; }
      s.style.display = 'block';
      s.style.left = ((v.x + 1) / 2 * w) + 'px'; s.style.top = ((1 - v.y) / 2 * h) + 'px';
      const dist = Math.hypot(p.pos[0] - me.pos[0], p.pos[2] - me.pos[2]);
      s.style.transform = `scale(${THREE.MathUtils.clamp(1.6 / dist, 0.55, 1.2)})`;
    });
    this.dirty = false;
  }
}
