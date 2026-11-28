// Вид от первого лица: руки командира (рукава формы, красная повязка с золотым кантом,
// кожаные перчатки, часы). Рация — к лицу при передаче; планшет — карта обстановки по
// докладам отряда (не «всевидящая» карта, а то, что знает подразделение); жест «указать».

import * as THREE from 'three';
import type { Sim } from '../sim/sim';
import { BUILDINGS, LOW_OBSTACLES, ZONES } from '../sim/world/layout';

type Mode = 'none' | 'radio' | 'tablet' | 'point';

export class ViewModel {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.01, 10);
  private left = new THREE.Group();
  private right = new THREE.Group();
  private radio = new THREE.Group();
  private tablet = new THREE.Group();
  private mapCanvas = document.createElement('canvas');
  private mapTex: THREE.CanvasTexture;
  private mode: Mode = 'none';
  private pointUntil = 0;
  private w = { left: 0, right: 0, tablet: 0, point: 0 };
  private lastMap = 0;
  transmitting = false;

  constructor() {
    const sleeve = new THREE.MeshStandardMaterial({ color: 0x23272d, roughness: 0.62, metalness: 0.02 });
    const glove = new THREE.MeshStandardMaterial({ color: 0x5e4029, roughness: 0.48 });
    const band = new THREE.MeshStandardMaterial({ color: 0x7a1d18, roughness: 0.75 });
    const gold = new THREE.MeshStandardMaterial({ color: 0xc9a95c, roughness: 0.28, metalness: 0.85 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.45, metalness: 0.3 });
    const mkArm = (side: 1 | -1, withBand: boolean) => {
      const g = new THREE.Group();
      const fore = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.05, 0.36, 12), sleeve);
      fore.rotation.x = Math.PI / 2; fore.position.z = 0.18;
      g.add(fore);
      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.04, 12), dark);
      cuff.rotation.x = Math.PI / 2; cuff.position.z = 0.0;
      g.add(cuff);
      if (withBand) {
        const b = new THREE.Mesh(new THREE.CylinderGeometry(0.053, 0.053, 0.07, 14, 1, true), band);
        b.rotation.x = Math.PI / 2; b.position.z = 0.33; g.add(b);
        const s = new THREE.Mesh(new THREE.CylinderGeometry(0.0535, 0.0535, 0.01, 14, 1, true), gold);
        s.rotation.x = Math.PI / 2; s.position.z = 0.33; g.add(s);
      } else {
        // часы на правой руке — нет, часы на левой; на правой — шеврон рукава не виден
      }
      const hand = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.04, 0.1), glove);
      hand.position.set(0, 0, -0.055); g.add(hand);
      const fingers = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.035, 0.07), glove);
      fingers.position.set(0, -0.012, -0.12); fingers.rotation.x = 0.5; g.add(fingers);
      const thumb = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.026, 0.06), glove);
      thumb.position.set(side * -0.045, 0.004, -0.07); thumb.rotation.y = side * 0.5; g.add(thumb);
      if (withBand) {
        const watch = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.012, 14), dark);
        watch.position.set(0, 0.045, 0.03); g.add(watch);
        const wf = new THREE.Mesh(new THREE.CircleGeometry(0.016, 14), new THREE.MeshStandardMaterial({ color: 0xc8c2ae, roughness: 0.2, metalness: 0.3 }));
        wf.rotation.x = -Math.PI / 2; wf.position.set(0, 0.052, 0.03); g.add(wf);
      }
      return g;
    };
    this.left = mkArm(1, true);
    this.right = mkArm(-1, false);
    // тангента рации в левой руке
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.11, 0.035), dark);
    body.position.set(0, 0.03, -0.1); body.rotation.x = -0.4;
    const grill = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.05, 0.004), new THREE.MeshStandardMaterial({ color: 0x2a2c2e, roughness: 0.8 }));
    grill.position.set(0, 0.05, -0.12); grill.rotation.x = -0.4;
    const led = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.008, 0.008), new THREE.MeshBasicMaterial({ color: 0x40ff60 }));
    led.position.set(0.02, 0.09, -0.112);
    led.name = 'led';
    const cable = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.004, 4, 16, Math.PI * 1.4), dark);
    cable.position.set(0, -0.03, -0.05);
    this.radio.add(body, grill, led, cable);
    this.left.add(this.radio);
    // планшет
    this.mapCanvas.width = 512; this.mapCanvas.height = 384;
    this.mapTex = new THREE.CanvasTexture(this.mapCanvas);
    this.mapTex.colorSpace = THREE.SRGBColorSpace;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.22, 0.015), dark);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.2), new THREE.MeshBasicMaterial({ map: this.mapTex, toneMapped: false }));
    screen.position.z = 0.0085;
    this.tablet.add(frame, screen);
    this.scene.add(this.left, this.right, this.tablet, this.camera);
    this.scene.add(new THREE.HemisphereLight(0xb8c4d8, 0x3a3028, 1.6));
    const key = new THREE.DirectionalLight(0xffc89a, 1.4);
    key.position.set(-1, 1.5, 0.5);
    this.scene.add(key);
  }

  setMode(m: Mode) { if (m === 'point') { this.pointUntil = performance.now() / 1000 + 1.6; return; } this.mode = m; }
  get tabletOpen() { return this.mode === 'tablet'; }

  resize(aspect: number) { this.camera.aspect = aspect; this.camera.updateProjectionMatrix(); }

  update(t: number, dt: number, bob: number, sway: number, sim: Sim, lookPitch: number) {
    const k = 1 - Math.exp(-dt * 9);
    const pointing = performance.now() / 1000 < this.pointUntil;
    this.w.left += ((this.mode === 'radio' || this.transmitting ? 1 : this.mode === 'tablet' ? 0.95 : 0) - this.w.left) * k;
    this.w.tablet += ((this.mode === 'tablet' ? 1 : 0) - this.w.tablet) * k;
    this.w.point += ((pointing ? 1 : 0) - this.w.point) * k;
    this.w.right += ((this.mode === 'tablet' ? 0.95 : 0) - this.w.right) * k;
    const by = Math.sin(bob * 2) * 0.006, bx = Math.cos(bob) * 0.008;
    // левая рука: рация у лица / планшет
    const lr = this.w.left * (1 - this.w.tablet);
    this.left.visible = this.w.left > 0.02;
    this.left.position.set(0.22 - lr * 0.08 + bx, -0.42 + this.w.left * 0.25 + by - this.w.tablet * 0.04, -0.42 + lr * 0.06);
    this.left.rotation.set(-0.2 + lr * 0.9 - this.w.tablet * 0.25, 0.25 - lr * 0.5, -0.15 + lr * 0.1);
    this.radio.visible = this.w.tablet < 0.5;
    (this.radio.getObjectByName('led') as THREE.Mesh).visible = this.transmitting && Math.sin(t * 12) > -0.3;
    // правая рука: указывает / держит планшет
    this.right.visible = this.w.right > 0.02 || this.w.point > 0.02;
    const pw = this.w.point;
    this.right.position.set(-0.2 + pw * 0.05 + bx, -0.4 + this.w.right * 0.17 + pw * 0.24 + by, -0.4 - pw * 0.16);
    this.right.rotation.set(-0.15 + pw * 0.55 - this.w.right * 0.2, -0.2 + pw * 0.15, 0.15);
    // планшет
    this.tablet.visible = this.w.tablet > 0.02;
    this.tablet.position.set(0, -0.36 + this.w.tablet * 0.27 + by, -0.36);
    this.tablet.rotation.set(-0.5 + this.w.tablet * 0.18, 0, 0);
    this.left.position.x += sway * 0.02; this.right.position.x += sway * 0.02;
    if (this.w.tablet > 0.3 && t - this.lastMap > 0.25) { this.lastMap = t; this.drawMap(sim); }
  }

  /** Карта обстановки: только известное отряду. */
  private drawMap(sim: Sim) {
    const c = this.mapCanvas, g = c.getContext('2d')!;
    const W = c.width, H = c.height;
    g.fillStyle = '#0d1418'; g.fillRect(0, 0, W, H);
    const s = 2.0;
    const cx = W / 2 - 0 * s, cz = H / 2 + 15 * s;
    const P = (x: number, z: number): [number, number] => [cx + x * s, cz + z * s];
    // зоны
    g.fillStyle = '#16242a';
    for (const z of ZONES) for (const r of z.rects) { const [x0, y0] = P(r.x0, r.z0); g.fillRect(x0, y0, (r.x1 - r.x0) * s, (r.z1 - r.z0) * s); }
    g.fillStyle = '#2a3a40';
    for (const b of BUILDINGS) { const [x0, y0] = P(b.rect.x0, b.rect.z0); g.fillRect(x0, y0, (b.rect.x1 - b.rect.x0) * s, (b.rect.z1 - b.rect.z0) * s); }
    g.fillStyle = '#3b4f58';
    const adm = BUILDINGS.find((b) => b.id === 'admin')!;
    { const [x0, y0] = P(adm.rect.x0, adm.rect.z0); g.fillRect(x0, y0, (adm.rect.x1 - adm.rect.x0) * s, (adm.rect.z1 - adm.rect.z0) * s); }
    g.strokeStyle = '#5a6a70'; g.lineWidth = 1;
    for (const o of LOW_OBSTACLES) if (o.kind === 'fence') { const [x0, y0] = P(o.rect.x0, o.rect.z0); g.strokeRect(x0, y0, Math.max(1, (o.rect.x1 - o.rect.x0) * s), Math.max(1, (o.rect.z1 - o.rect.z0) * s)); }
    // подписи
    g.fillStyle = '#7f969e'; g.font = '11px sans-serif';
    const lbl = (t: string, x: number, z: number) => { const [a, b] = P(x, z); g.fillText(t, a, b); };
    lbl('ПЛОЩАДЬ', -16, 12); lbl('АДМИНИСТРАЦИЯ', -26, -55); lbl('ЛИТЕЙНАЯ', 33, -45); lbl('ЗАВОДСКАЯ', -45, -45); lbl('ПР. ТРУДА', 40, 34); lbl('ДОМ 12', -18, 54);
    // наши линии
    const cmd = sim.squad.command;
    for (const o of cmd.objectives) for (const l of o.lines) {
      const [ax, ay] = P(l.a.x, l.a.z), [bx2, by2] = P(l.b.x, l.b.z);
      const locked = l.lockable && sim.world.isLocked(l.lockable);
      g.strokeStyle = locked ? '#c9a95c' : '#4aa3ff'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx2, by2); g.stroke();
    }
    // толпа по докладам
    for (const tr of cmd.picture.sources(sim.t, 120)) {
      const [x, y] = P(tr.pos.x, tr.pos.z);
      const age = sim.t - tr.seen;
      const r = Math.sqrt(tr.est) * 1.6 + 3;
      g.fillStyle = `rgba(230,70,50,${Math.max(0.15, 0.55 - age / 120)})`;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#ffb0a0'; g.font = '10px sans-serif';
      g.fillText(`~${tr.est}${age > 20 ? ` (${Math.round(age)}с)` : ''}`, x + r + 2, y + 3);
      if (Math.hypot(tr.vel.x, tr.vel.z) > 0.3) {
        g.strokeStyle = '#ff8a70'; g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + tr.vel.x * 8 * s, y + tr.vel.z * 8 * s); g.stroke();
      }
    }
    for (const o of cmd.picture.orgs.values()) {
      if (o.detained) continue;
      const [x, y] = P(o.pos.x, o.pos.z);
      g.fillStyle = '#ffd040'; g.fillRect(x - 3, y - 3, 6, 6);
    }
    // отряд
    for (const m of sim.squad.all()) {
      if (m.ghost && m.busy?.kind !== 'inside') continue;
      const [x, y] = P(m.pos.x, m.pos.z);
      g.fillStyle = m.def.unit === 'ally' ? '#9adf7a' : m.def.role === 'deputy' ? '#ffffff' : m.def.unit === 'g1' ? '#5ab4ff' : m.def.unit === 'g2' ? '#7ad0ff' : '#b0d8ff';
      g.beginPath(); g.arc(x, y, m.def.role === 'leader' || m.def.role === 'deputy' ? 3.4 : 2.4, 0, Math.PI * 2); g.fill();
    }
    // командир
    const [px, py] = P(sim.player.pos.x, sim.player.pos.z);
    g.save(); g.translate(px, py); g.rotate(sim.player.yaw);
    g.fillStyle = '#c9a95c'; g.beginPath(); g.moveTo(0, -7); g.lineTo(5, 5); g.lineTo(-5, 5); g.closePath(); g.fill();
    g.restore();
    // шапка
    g.fillStyle = 'rgba(0,0,0,0.5)'; g.fillRect(0, 0, W, 22);
    g.fillStyle = '#c9d6da'; g.font = 'bold 12px sans-serif';
    const est = cmd.picture.totalEst(sim.t);
    g.fillText(`ГРАНИТ • обстановка по докладам • толпа ~${est} • задержано ${sim.stats.detained}`, 8, 15);
    this.mapTex.needsUpdate = true;
  }
}
