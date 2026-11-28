// Связь симуляции и рендера: на каждого агента — человек с экипировкой, анимацией и реквизитом.
// LOD по дистанции, отсечение за зданиями по сетке видимости, разная частота обновления
// анимации для дальних. Командир (игрок) — тот же человек, видимый в заставке и от третьего лица.

import * as THREE from 'three';
import { createCharacter, makePalette, B, type Character, type Outfit, type Palette } from './humanoid';
import { AnimController } from './anim';
import type { Agent } from '../sim/agents';
import type { Sim } from '../sim/sim';
import type { Member } from '../sim/squad/member';
import type { Civilian } from '../sim/crowd/crowd';
import { Rng } from '../sim/types';
import * as T from './textures';

const rng = new Rng(99);

/** Дистанция подробной модели (на телефоне меньше). */
export const LOD = { near: 26 };

// ------------------------------------------------------------------ палитры

const UNIFORM = { top: 0x5b6878, bottom: 0x4c5866, armor: 0x444d57, helmet: 0x4a535d, boots: 0x1f2023, gloves: 0x242527, dark: 0x1a1b1d };
const SKIN = [0xd6bcae, 0xc8aa98, 0xb89884, 0xa0826e, 0x86685a, 0x6a5044];
const HAIR = [0x1d1814, 0x2e221a, 0x4a3524, 0x6b4e33, 0x8a7a6a, 0xb89a6a];

function squadPalette(m: Member): { outfit: Outfit; pal: Palette } {
  const d = m.def;
  const skin = SKIN[Math.min(5, Math.floor(d.look.skin * 5))];
  const hair = HAIR[Math.min(5, Math.floor(d.look.hair * 5))];
  const wear = d.look.wear * 0.08;
  const fade = (c: number) => new THREE.Color(c).offsetHSL(0, -wear * 0.5, wear * 0.4).getHex();
  const baseP = { skin, hair, top: fade(UNIFORM.top), bottom: fade(UNIFORM.bottom), armor: UNIFORM.armor, helmet: UNIFORM.helmet, boots: UNIFORM.boots, gloves: UNIFORM.gloves, dark: UNIFORM.dark };
  const visor: [number, number] = [0.12, 0.55];
  if (d.unit === 'ally') {
    const pal = makePalette({ ...baseP, top: 0x4a5244, bottom: 0x40473b, armor: 0x353b31, helmet: 0x3b4235, accent: 0xd8d6cc, accent2: 0x1a2124 }, { accent2: visor });
    return { outfit: d.role === 'leader' ? 'ally_lead' : 'ally', pal };
  }
  switch (d.role) {
    case 'deputy': return { outfit: 'deputy', pal: makePalette({ ...baseP, armor: 0x2e353c, accent: 0xdcdcd2, accent2: 0xc9a95c }, { accent2: [0.3, 0.8] }) };
    case 'leader': return { outfit: 'leader', pal: makePalette({ ...baseP, accent: 0xdcdcd2, accent2: 0x1b232b }, { accent2: visor }) };
    case 'operator': return { outfit: 'operator', pal: makePalette({ ...baseP, accent2: 0x1b232b }, { accent2: visor }) };
    case 'observer': return { outfit: 'observer', pal: makePalette({ ...baseP, armor: 0x3a4148, helmet: 0x2f3740 }) };
    case 'medic': return { outfit: 'medic', pal: makePalette({ ...baseP, armor: 0x3a4148, helmet: 0x2f3740, accent: 0x2f7a45, accent2: 0xe6e6df }, { accent2: [0.8, 0] }) };
    case 'driver': return { outfit: 'driver', pal: makePalette({ ...baseP, top: 0x3c4350, bottom: 0x30353c, helmet: 0x262b31 }) };
    default: return { outfit: 'operator', pal: makePalette(baseP) };
  }
}

/** Форма командира: темнее, плотнее ткань, золото знаков, красная повязка, берет. */
export function commanderPalette(): Palette {
  return makePalette(
    { skin: 0xcaa28c, hair: 0x2e221a, top: 0x343a42, bottom: 0x30353c, armor: 0x262a30, helmet: 0x18191c, boots: 0x0e0e10, gloves: 0x6e4a30, accent: 0x9a231c, accent2: 0xd6b468, dark: 0x141518, metal: 0xc0a878 },
    { top: [0.62, 0.02], bottom: [0.7, 0], armor: [0.5, 0.12], helmet: [0.92, 0], boots: [0.22, 0.15], gloves: [0.48, 0], accent: [0.75, 0], accent2: [0.28, 0.85] },
  );
}

const COATS = [0x6a5444, 0x76767a, 0x3e4a60, 0x62624a, 0x7a3a36, 0x3a3b3e, 0xa08262, 0x406262, 0xa8987c, 0x8a5236, 0x62728a, 0x96844e];
const PANTS = [0x3c3e44, 0x4c4c52, 0x3c4656, 0x5e5246, 0x323438, 0x726656];
const SCARF = [0x7a2a24, 0x2a4a6a, 0x8a7a3a, 0x5a3a5a, 0x3a5a3a, 0x9a9a92];

function civPalette(c: Civilian): { outfit: Outfit; pal: Palette } {
  const L = c.look;
  const r = new Rng(L.seed);
  const outfit: Outfit = L.female ? (r.chance(0.55) ? 'civ_f_coat' : 'civ_f_jacket') : L.hat ? 'civ_m_hood' : r.chance(0.5) ? 'civ_m_coat' : 'civ_m_jacket';
  const coat = COATS[L.coat % COATS.length];
  const pal = makePalette({
    skin: SKIN[Math.min(5, Math.floor(L.skin * 6))], hair: HAIR[L.hair % HAIR.length], top: coat, bottom: PANTS[L.pants % PANTS.length],
    boots: r.chance(0.5) ? 0x1c1a18 : 0x3a2a20, helmet: SCARF[(L.hat + 2) % SCARF.length],
    accent: c.role === 'organizer' ? 0xd9682a : L.scarf ? SCARF[L.scarf % SCARF.length] : coat,
    gloves: 0x2a2624,
  }, { top: [0.9, 0] });
  return { outfit, pal };
}

// ------------------------------------------------------------------ реквизит

interface Props { shield?: THREE.Object3D; right?: THREE.Object3D; left?: THREE.Object3D; binoc?: THREE.Object3D }

let SHARED: {
  shieldG: THREE.BufferGeometry; shieldM: THREE.Material; rimM: THREE.Material; darkM: THREE.Material; placardM: THREE.Material[];
  megaG: THREE.BufferGeometry; flagM: THREE.Material; phoneG: THREE.BufferGeometry; bagG: THREE.BufferGeometry; binG: THREE.BufferGeometry; poleG: THREE.BufferGeometry; signG: THREE.BufferGeometry[]; bagM: THREE.Material;
} | null = null;

function shared() {
  if (SHARED) return SHARED;
  const shieldG = new THREE.CylinderGeometry(1.6, 1.6, 0.98, 14, 1, true, -0.18, 0.36);
  shieldG.translate(0, 0, -1.6);
  const placardTex = T.placards();
  const placardM: THREE.Material[] = [];
  const signG: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 8; i++) {
    const g = new THREE.PlaneGeometry(0.55, 0.42);
    const uv = g.attributes.uv;
    const u0 = (i % 4) / 4, v0 = Math.floor(i / 4) / 2;
    for (let k = 0; k < uv.count; k++) uv.setXY(k, u0 + uv.getX(k) * 0.25, 1 - (v0 + (1 - uv.getY(k)) * 0.5));
    signG.push(g);
  }
  placardM.push(new THREE.MeshStandardMaterial({ map: placardTex, side: THREE.DoubleSide, roughness: 0.9 }));
  SHARED = {
    shieldG,
    shieldM: new THREE.MeshStandardMaterial({ color: 0x9fb4c0, transparent: true, opacity: 0.42, roughness: 0.08, metalness: 0.1, side: THREE.DoubleSide, depthWrite: false }),
    rimM: new THREE.MeshStandardMaterial({ color: 0x15181b, roughness: 0.5 }),
    darkM: new THREE.MeshStandardMaterial({ color: 0x1a1b1d, roughness: 0.5, metalness: 0.2 }),
    placardM,
    megaG: new THREE.CylinderGeometry(0.11, 0.035, 0.3, 10, 1, true).rotateX(Math.PI / 2),
    flagM: new THREE.MeshStandardMaterial({ color: 0xe6e2d6, side: THREE.DoubleSide, roughness: 0.9 }),
    phoneG: new THREE.BoxGeometry(0.07, 0.14, 0.012),
    bagG: new THREE.BoxGeometry(0.28, 0.24, 0.1),
    binG: new THREE.BoxGeometry(0.15, 0.06, 0.12),
    poleG: new THREE.CylinderGeometry(0.014, 0.014, 1.5, 5),
    signG,
    bagM: new THREE.MeshStandardMaterial({ color: 0x3a2e26, roughness: 0.8 }),
  };
  return SHARED;
}

function makeShield(): THREE.Object3D {
  const s = shared();
  const g = new THREE.Group();
  const face = new THREE.Mesh(s.shieldG, s.shieldM);
  face.renderOrder = 2;
  g.add(face);
  const rim = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.04, 0.04), s.rimM);
  rim.position.set(0, 0.49, 0.02); g.add(rim);
  const rim2 = rim.clone(); rim2.position.y = -0.49; g.add(rim2);
  const strip = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.06, 0.005), new THREE.MeshStandardMaterial({ color: 0xd6d2c6, roughness: 0.6 }));
  strip.position.set(0, 0.3, 0.035); g.add(strip);
  return g;
}

function makeRightProp(kind: string, seed: number): THREE.Object3D | undefined {
  const s = shared();
  switch (kind) {
    case 'megaphone': { const g = new THREE.Group(); const m = new THREE.Mesh(s.megaG, s.darkM); m.position.z = 0.15; g.add(m); return g; }
    case 'sign': {
      const g = new THREE.Group();
      const pole = new THREE.Mesh(s.poleG, s.bagM); pole.position.y = 0.45; g.add(pole);
      const sign = new THREE.Mesh(s.signG[seed % 8], s.placardM[0]); sign.position.y = 1.15; g.add(sign);
      return g;
    }
    case 'flag': {
      const g = new THREE.Group();
      const pole = new THREE.Mesh(s.poleG, s.bagM); pole.position.y = 0.55; pole.scale.y = 1.3; g.add(pole);
      const cloth = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.45), s.flagM); cloth.position.set(0.36, 1.3, 0); g.add(cloth);
      return g;
    }
    case 'phone': { const m = new THREE.Mesh(s.phoneG, s.darkM); return m; }
    default: return undefined;
  }
}

// ------------------------------------------------------------------ актёр

export class Actor {
  char: Character;
  anim = new AnimController();
  props: Props = {};
  lodAcc = 0;
  frame = Math.floor(Math.random() * 4);
  visible = true;
  occluded = false;
  lastYaw = 0;
  yawRate = 0;
  isPlayer: boolean;
  private tmp = new THREE.Vector3();
  constructor(readonly agent: Agent, readonly outfit: Outfit, pal: Palette, height: number, build: number, readonly kind: 'squad' | 'civ' | 'player', propKind: string, seed: number) {
    this.isPlayer = kind === 'player';
    this.char = createCharacter(outfit, pal, height, build);
    if (propKind === 'shield') { this.props.shield = makeShield(); this.char.root.add(this.props.shield); }
    else {
      const rp = makeRightProp(propKind, seed);
      if (rp) { this.props.right = rp; this.char.bones[B.hR].add(rp); rp.position.set(0, -0.08, 0.04); }
      if (propKind === 'bag') { const b = new THREE.Mesh(shared().bagG, shared().bagM); b.position.set(0, -0.2, 0); this.props.left = b; this.char.bones[B.hL].add(b); }
    }
    if (outfit === 'observer') {
      const b = new THREE.Mesh(shared().binG, shared().darkM);
      b.position.set(-0.05, -0.05, 0.08);
      this.props.binoc = b;
      this.char.bones[B.hL].add(b);
    }
    this.lastYaw = agent.yaw;
  }

  update(sim: Sim, alpha: number, dt: number, t: number, cam: THREE.Vector3, frustum: THREE.Frustum, frame: number, firstPerson: boolean) {
    const a = this.agent;
    const root = this.char.root;
    const x = a.prev.x + (a.pos.x - a.prev.x) * alpha;
    const z = a.prev.z + (a.pos.z - a.prev.z) * alpha;
    let dy = a.yaw - a.prevYaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    const yaw = a.prevYaw + dy * alpha;
    const dx = x - cam.x, dz = z - cam.z;
    const d = Math.hypot(dx, dz);
    // видимость: скрытые, первое лицо, туман, кадр, стены
    let vis = !a.anim.hidden && !a.ghost && !(this.isPlayer && firstPerson) && d < 125;
    if (vis) {
      this.tmp.set(x, 1, z);
      if (!frustum.containsPoint(this.tmp) && d > 3) {
        const sphere = new THREE.Sphere(this.tmp, 1.2);
        vis = frustum.intersectsSphere(sphere);
      }
    }
    if (vis && d > 14 && (frame + this.frame) % 6 === 0) this.occluded = !sim.world.los({ x: cam.x, z: cam.z }, { x, z });
    if (vis && d > 14 && this.occluded) vis = false;
    root.visible = vis;
    this.visible = vis;
    // поворот считаем всегда (для скорости поворота)
    const yr = (dy / Math.max(sim.dt, 1e-3));
    this.yawRate += (yr - this.yawRate) * 0.2;
    if (!vis) return;
    root.position.set(x, 0, z);
    root.rotation.y = Math.PI - yaw;
    const near = d < LOD.near;
    this.char.mesh0.visible = near;
    this.char.mesh1.visible = !near;
    this.char.mesh0.castShadow = d < 30;
    this.char.mesh1.castShadow = false;
    // частота анимации по дистанции
    const every = d < 20 ? 1 : d < 50 ? 2 : 4;
    this.lodAcc += dt;
    if ((frame + this.frame) % every !== 0) return;
    const adt = this.lodAcc;
    this.lodAcc = 0;
    const f = { x: Math.sin(yaw), z: -Math.cos(yaw) };
    const r = { x: -f.z, z: f.x };
    const vx = a.vel.x, vz = a.vel.z;
    this.anim.update(this.char, {
      t, dt: adt, fwd: vx * f.x + vz * f.z, side: vx * r.x + vz * r.z, yawRate: this.yawRate, anim: a.anim,
      pos: { x, z }, yaw, height: this.char.height, shield: !!this.props.shield, odo: a.odo,
    });
    this.updateProps(t, near);
  }

  private updateProps(t: number, near: boolean) {
    const p = this.props;
    const a = this.agent.anim;
    if (p.right) p.right.visible = !a.restrained;
    if (p.binoc) p.binoc.visible = a.gesture === 'binoculars' && t < a.gestureStart + a.gestureDur;
    if (p.shield) {
      // щит держится вертикально перед левой рукой
      const hand = this.char.bones[B.hL];
      const root = this.char.root;
      hand.updateWorldMatrix(true, false);
      const hw = new THREE.Vector3().setFromMatrixPosition(hand.matrixWorld);
      root.worldToLocal(hw);
      const st = a.stance;
      const up = st === 'shield' || st === 'brace';
      const ready = st === 'ready';
      // по стойке: у бедра ребром вперёд / наискось у плеча / перед корпусом
      if (up) { p.shield.position.set(0.06, 1.02 - (st === 'brace' ? 0.08 : 0), 0.42); p.shield.rotation.set(-0.06, 0.06, 0); }
      else if (ready) { p.shield.position.set(hw.x + 0.06, 0.98, Math.max(0.22, hw.z + 0.16)); p.shield.rotation.set(0.02, 0.55, 0); }
      else { p.shield.position.set(hw.x + 0.1, 0.6, hw.z + 0.02); p.shield.rotation.set(0.04, 1.5, 0.03); }
      p.shield.visible = near || up;
    }
  }
}

export class Actors {
  readonly group = new THREE.Group();
  private map = new Map<number, Actor>();
  private frame = 0;
  private frustum = new THREE.Frustum();
  private pm = new THREE.Matrix4();
  playerActor: Actor | null = null;
  onStep: ((pos: { x: number; z: number }, strength: number, kind: string) => void) | null = null;

  constructor(private sim: Sim) {}

  private create(a: Agent): Actor {
    let actor: Actor;
    if (a === this.sim.player) {
      actor = new Actor(a, 'commander', commanderPalette(), 1.02, 0.6, 'player', 'none', 0);
      this.playerActor = actor;
    } else if (a.faction === 'squad' || a.faction === 'ally') {
      const m = a as Member;
      const { outfit, pal } = squadPalette(m);
      actor = new Actor(a, outfit, pal, m.def.look.height, m.def.look.build, 'squad', m.hasShield ? 'shield' : 'none', 0);
    } else {
      const c = a as Civilian;
      const { outfit, pal } = civPalette(c);
      actor = new Actor(a, outfit, pal, c.look.height, c.look.build, 'civ', c.anim.prop, c.look.seed);
    }
    actor.anim.onStep = (foot, s) => this.onStep?.(a.pos, s, actor.kind);
    this.group.add(actor.char.root);
    this.map.set(a.id, actor);
    return actor;
  }

  /** Новые персонажи создаём понемногу, чтобы не было рывков кадров. */
  sync(budget = 6) {
    const alive = new Set<number>();
    let made = 0;
    for (const a of this.sim.agents) {
      alive.add(a.id);
      if (!this.map.has(a.id) && made < budget) { this.create(a); made++; }
    }
    for (const [id, act] of this.map) {
      if (!alive.has(id)) {
        this.group.remove(act.char.root);
        act.char.mesh0.material instanceof THREE.Material && act.char.mesh0.material.dispose();
        act.char.mesh1.material instanceof THREE.Material && act.char.mesh1.material.dispose();
        this.map.delete(id);
      }
    }
  }

  update(cam: THREE.Camera, alpha: number, dt: number, t: number, firstPerson: boolean) {
    this.frame++;
    this.pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pm);
    const cp = cam.position;
    for (const act of this.map.values()) act.update(this.sim, alpha, dt, t, cp, this.frustum, this.frame, firstPerson);
  }

  get(a: Agent) { return this.map.get(a.id); }
  count() { return this.map.size; }
  visibleCount() { let n = 0; for (const a of this.map.values()) if (a.visible) n++; return n; }
  rngSeed() { return rng.next(); }
}
