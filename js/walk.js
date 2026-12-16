// First-person walking: drag to look (the room follows the finger or the mouse), W A S D / arrow keys or a thumb stick
// to walk, smooth speed changes, a 0.2 m body that slides along walls and furniture and never leaves the room.
import * as THREE from 'three';

const KEYS = {
  KeyW: [1, 0, 0], ArrowUp: [1, 0, 0], KeyS: [-1, 0, 0], ArrowDown: [-1, 0, 0],
  KeyA: [0, -1, 0], KeyD: [0, 1, 0], ArrowLeft: [0, 0, 1], ArrowRight: [0, 0, -1], KeyQ: [0, 0, 1], KeyE: [0, 0, -1],
};
const ease = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export class Walker {
  constructor(camera, dom, o) {
    this.cam = camera; this.dom = dom;
    this.boxes = (o.colliders || []).concat(o.exclude || []);
    this.bounds = o.bounds;                       // {min:[x,z], max:[x,z]}
    this.floorY = o.floorY; this.eye = o.eye ?? 1.55;
    this.r = 0.2;
    this.speed = 1.3;
    this.vel = new THREE.Vector2();
    this.yaw = 0; this.pitch = 0;
    this.fovWalk = o.fov || 72;
    this.keys = new Set(); this.stick = { x: 0, y: 0 };
    this.anim = null; this.settle = 0;           // after a jump to a view: ease height and lens back when walking starts
    this.changed = true;
    this.enabled = true;
    this.lookK = 1;
    this._bind();
  }
  setPose(pos, target, fov) {
    const d = new THREE.Vector3().subVectors(target, pos).normalize();
    this.cam.position.copy(pos);
    this.yaw = Math.atan2(-d.x, -d.z); this.pitch = Math.asin(THREE.MathUtils.clamp(d.y, -1, 1));
    if (fov) { this.cam.fov = fov; this.cam.updateProjectionMatrix(); }
    this.vel.set(0, 0); this.anim = null; this.settle = 0;
    this._apply(); this.changed = true;
  }
  flyTo(pos, target, fov, secs = 0.9) {
    const d = new THREE.Vector3().subVectors(target, pos).normalize();
    let yaw = Math.atan2(-d.x, -d.z);
    while (yaw - this.yaw > Math.PI) yaw -= 2 * Math.PI;
    while (yaw - this.yaw < -Math.PI) yaw += 2 * Math.PI;
    this.anim = { t: 0, secs, p0: this.cam.position.clone(), p1: pos.clone(), y0: this.yaw, y1: yaw, q0: this.pitch,
      q1: Math.asin(THREE.MathUtils.clamp(d.y, -1, 1)), f0: this.cam.fov, f1: fov || this.cam.fov };
    this.vel.set(0, 0); this.settle = 0;
  }
  _apply() {
    this.cam.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.cam.updateMatrixWorld();
  }
  _bind() {
    const dom = this.dom;
    let drag = null;
    dom.addEventListener('pointerdown', e => {
      if (!this.enabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
      if (drag) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      dom.setPointerCapture(e.pointerId); dom.style.cursor = 'grabbing';
      this.anim = null;
    });
    dom.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const k = THREE.MathUtils.degToRad(this.cam.fov) / dom.clientHeight * this.lookK;
      this.yaw += (e.clientX - drag.x) * k;
      this.pitch = THREE.MathUtils.clamp(this.pitch + (e.clientY - drag.y) * k, -1.45, 1.45);
      drag.x = e.clientX; drag.y = e.clientY;
      this._apply(); this.changed = true;
    });
    const end = e => { if (drag && e.pointerId === drag.id) { drag = null; dom.style.cursor = ''; } };
    dom.addEventListener('pointerup', end); dom.addEventListener('pointercancel', end);
    addEventListener('keydown', e => {
      if (!this.enabled || e.ctrlKey || e.metaKey || e.altKey) return;
      if (KEYS[e.code]) { this.keys.add(e.code); e.preventDefault(); this.anim = null; }
      this.fast = e.shiftKey;
    });
    addEventListener('keyup', e => { this.keys.delete(e.code); this.fast = e.shiftKey; });
    addEventListener('blur', () => this.keys.clear());
  }
  bindStick(el, knob) {
    let id = null;
    const R = 45;
    const set = e => {
      const b = el.getBoundingClientRect();
      let dx = (e.clientX - b.left - b.width / 2) / R, dy = (e.clientY - b.top - b.height / 2) / R;
      const l = Math.hypot(dx, dy); if (l > 1) { dx /= l; dy /= l; }
      this.stick.x = dx; this.stick.y = dy;
      knob.style.transform = `translate(${dx * 37}px, ${dy * 37}px)`;
    };
    const end = () => { id = null; this.stick.x = this.stick.y = 0; knob.style.transform = ''; };
    el.addEventListener('pointerdown', e => { id = e.pointerId; el.setPointerCapture(id); set(e); this.anim = null; e.preventDefault(); e.stopPropagation(); });
    el.addEventListener('pointermove', e => { if (e.pointerId === id) set(e); });
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  }
  _blocked(x, z) {
    const r = this.r - 0.005;
    for (const b of this.boxes) {
      const cx = Math.min(Math.max(x, b[0]), b[2]), cz = Math.min(Math.max(z, b[1]), b[3]);
      if ((x - cx) ** 2 + (z - cz) ** 2 < r * r) return true;
    }
    return false;
  }
  _collide(p) {
    const r = this.r;
    for (let it = 0; it < 4; it++) {
      let hit = false;
      for (const b of this.boxes) {
        const cx = Math.min(Math.max(p.x, b[0]), b[2]), cz = Math.min(Math.max(p.y, b[1]), b[3]);
        let dx = p.x - cx, dz = p.y - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= r * r) continue;
        hit = true;
        if (d2 > 1e-10) {
          const d = Math.sqrt(d2), k = (r - d) / d;
          p.x += dx * k; p.y += dz * k;
        } else {                                       // centre inside the box: leave by the nearest side
          const m = [p.x - b[0], b[2] - p.x, p.y - b[1], b[3] - p.y], i = m.indexOf(Math.min(...m));
          if (i === 0) p.x = b[0] - r; else if (i === 1) p.x = b[2] + r; else if (i === 2) p.y = b[1] - r; else p.y = b[3] + r;
        }
      }
      if (!hit) break;
    }
    const B = this.bounds;
    p.x = Math.min(Math.max(p.x, B.min[0] + r), B.max[0] - r);
    p.y = Math.min(Math.max(p.y, B.min[1] + r), B.max[1] - r);
    // still inside furniture (a view can stand where the body does not fit, e.g. over the bed): nearest free spot
    if (this._blocked(p.x, p.y)) {
      for (let d = 0.05; d <= 2.5; d += 0.05) {
        let best = null;
        for (let k = 0; k < 32; k++) {
          const a = k * Math.PI / 16, x = p.x + d * Math.cos(a), z = p.y + d * Math.sin(a);
          if (x < B.min[0] + r || x > B.max[0] - r || z < B.min[1] + r || z > B.max[1] - r) continue;
          if (!this._blocked(x, z)) { best = [x, z]; break; }
        }
        if (best) { p.x = best[0]; p.y = best[1]; break; }
      }
    }
  }
  update(dt) {
    let moved = false;
    if (this.anim) {
      const a = this.anim; a.t = Math.min(1, a.t + dt / a.secs); const k = ease(a.t);
      this.cam.position.lerpVectors(a.p0, a.p1, k);
      this.yaw = a.y0 + (a.y1 - a.y0) * k; this.pitch = a.q0 + (a.q1 - a.q0) * k;
      this.cam.fov = a.f0 + (a.f1 - a.f0) * k; this.cam.updateProjectionMatrix();
      this._apply();
      if (a.t >= 1) this.anim = null;
      return true;
    }
    let f = -this.stick.y, s = this.stick.x, turn = 0;
    for (const c of this.keys) { const m = KEYS[c]; f += m[0]; s += m[1]; turn += m[2]; }
    if (turn) { this.yaw += turn * 1.6 * dt; moved = true; }
    const len = Math.hypot(f, s);
    if (len > 1) { f /= len; s /= len; }
    const sp = this.speed * (this.fast ? 1.9 : 1);
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    // forward = (-sin yaw, -cos yaw), right = (cos yaw, -sin yaw) in the x-z plane
    const wx = (-sy * f + cy * s) * sp, wz = (-cy * f - sy * s) * sp;
    const a = 1 - Math.exp(-dt * 9);
    this.vel.x += (wx - this.vel.x) * a; this.vel.y += (wz - this.vel.y) * a;
    if (Math.abs(this.vel.x) + Math.abs(this.vel.y) > 1e-3 || len > 0) {
      const p = new THREE.Vector2(this.cam.position.x + this.vel.x * dt, this.cam.position.z + this.vel.y * dt);
      this._collide(p);
      this.cam.position.x = p.x; this.cam.position.z = p.y;
      if (len > 0) this.settle = Math.min(1, this.settle + dt * 1.5);
      moved = true;
    } else this.vel.set(0, 0);
    if (moved && this.settle > 0) {                   // back to eye height and the walking lens
      const k = 1 - Math.exp(-dt * 4);
      const ty = this.floorY + this.eye;
      if (Math.abs(this.cam.position.y - ty) > 1e-3) this.cam.position.y += (ty - this.cam.position.y) * k;
      if (Math.abs(this.cam.fov - this.fovWalk) > 0.05) { this.cam.fov += (this.fovWalk - this.cam.fov) * k; this.cam.updateProjectionMatrix(); }
      if (this.cam.position.y > this.floorY + 2.3) this.cam.position.y = this.floorY + 2.3;
    }
    if (moved) this._apply();
    const c = this.changed; this.changed = false;
    return moved || c;
  }
}
