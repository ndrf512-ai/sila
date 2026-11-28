// Статичный город и «живые» детали окружения: фасады, площадь, Дом Администрации, ограды
// и калитки, памятник, фонари со световыми пятнами, деревья, машины, автобус с мигалками, дым.
// Геометрия сливается по материалам — мало вызовов отрисовки (важно для Android).

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BUILDINGS, LAMPS, LOCKABLE, LOW_OBSTACLES, TREES, type BuildingDef } from '../sim/world/layout';
import * as T from './textures';
import type { Sim } from '../sim/sim';
import { Rng } from '../sim/types';

const rng = new Rng(77);

class Batch {
  geos: THREE.BufferGeometry[] = [];
  add(g: THREE.BufferGeometry, m: THREE.Matrix4, color?: THREE.ColorRepresentation) {
    g.applyMatrix4(m);
    if (color !== undefined) {
      const c = new THREE.Color(color).convertSRGBToLinear();
      const n = g.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    }
    if (g.index) g = g.toNonIndexed();
    this.geos.push(g);
  }
  box(w: number, h: number, d: number, x: number, y: number, z: number, color: THREE.ColorRepresentation, ry = 0, rx = 0, rz = 0) {
    this.add(new THREE.BoxGeometry(w, h, d), mat(x, y, z, rx, ry, rz), color);
  }
  cyl(r0: number, r1: number, h: number, x: number, y: number, z: number, color: THREE.ColorRepresentation, seg = 10, rx = 0, rz = 0) {
    this.add(new THREE.CylinderGeometry(r0, r1, h, seg), mat(x, y, z, rx, 0, rz), color);
  }
  mesh(material: THREE.Material, shadow = true): THREE.Mesh | null {
    if (!this.geos.length) return null;
    for (const g of this.geos) for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) g.deleteAttribute(k);
    const merged = mergeGeometries(this.geos, false);
    if (!merged) return null;
    const m = new THREE.Mesh(merged, material);
    m.castShadow = shadow; m.receiveShadow = true;
    return m;
  }
}

const mat = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, s = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(s, s, s));

/** Плоскость на земле с UV в метрах / масштаб. */
function groundPlane(x0: number, z0: number, x1: number, z1: number, y: number, uvScale: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
  g.rotateX(-Math.PI / 2);
  g.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
  const uv = g.attributes.uv, p = g.attributes.position;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) / uvScale, p.getZ(i) / uvScale);
  return g;
}

/** Стены здания с UV в метрах: фасад 12×12 м на повтор. */
function wallBox(r: { x0: number; z0: number; x1: number; z1: number }, y0: number, y1: number, rep = 12, vOff = 0): THREE.BufferGeometry {
  const geos: THREE.BufferGeometry[] = [];
  const faces: [number, number, number, number, number][] = [
    // x0,z0 -> x1,z1, нормаль
    [r.x0, r.z1, r.x1, r.z1, 0], [r.x1, r.z0, r.x0, r.z0, 0], [r.x1, r.z1, r.x1, r.z0, 0], [r.x0, r.z0, r.x0, r.z1, 0],
  ];
  for (const [ax, az, bx, bz] of faces) {
    const len = Math.hypot(bx - ax, bz - az);
    const g = new THREE.PlaneGeometry(len, y1 - y0);
    const ang = Math.atan2(bx - ax, bz - az);
    g.rotateY(ang - Math.PI / 2);
    g.translate((ax + bx) / 2, (y0 + y1) / 2, (az + bz) / 2);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (len / rep), (uv.getY(i) * (y1 - y0) + y0 - vOff) / rep);
    geos.push(g);
  }
  return mergeGeometries(geos)!;
}

export class City {
  root = new THREE.Group();
  private beacons: { mesh: THREE.Mesh; phase: number; color: 'b' | 'r' }[] = [];
  private beaconLights: THREE.PointLight[] = [];
  private gates = new Map<string, { pivot: THREE.Object3D; open: number }>();
  private smoke: THREE.Points | null = null;
  private smokeData: { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number }[] = [];
  private smokeOn = false;
  private flags: THREE.Mesh[] = [];
  lampLights: THREE.PointLight[] = [];
  readonly lamps = LAMPS;
  private windowsMats: THREE.MeshStandardMaterial[] = [];

  constructor(private quality: 'low' | 'mid' | 'high') {
    this.buildGround();
    this.buildBuildings();
    this.buildAdmin();
    this.buildObstacles();
    this.buildLamps();
    this.buildTrees();
    this.buildVehicles();
    this.buildSmoke();
  }

  // ------------------------------------------------------------------ земля

  private buildGround() {
    const asph = T.asphalt();
    const asphMat = new THREE.MeshStandardMaterial({ map: asph, roughness: 0.82, metalness: 0.0, color: 0xd0d0d0 });
    // мокрые пятна: карта шероховатости
    const rough = T.asphalt();
    asphMat.roughnessMap = rough;
    const g = groundPlane(-140, -130, 140, 140, 0, 8);
    const m = new THREE.Mesh(g, asphMat);
    m.receiveShadow = true;
    this.root.add(m);

    const sq = new THREE.Mesh(groundPlane(-32, -22, 32, 26, 0.012, 8), new THREE.MeshStandardMaterial({ map: T.paving([118, 114, 108], 4), roughness: 0.75 }));
    sq.receiveShadow = true; this.root.add(sq);
    const fc = new THREE.Mesh(groundPlane(-32, -34, 32, -22, 0.014, 6), new THREE.MeshStandardMaterial({ map: T.paving([146, 140, 128], 4, false), roughness: 0.6 }));
    fc.receiveShadow = true; this.root.add(fc);

    // тротуары вдоль зданий
    const sw = new Batch();
    const swMat = new THREE.MeshStandardMaterial({ map: T.paving([96, 94, 90], 8), roughness: 0.85 });
    for (const b of BUILDINGS) {
      const r = b.rect, w = 3.2;
      sw.add(groundPlane(r.x0 - w, r.z0 - w, r.x1 + w, r.z0, 0.01, 4), new THREE.Matrix4());
      sw.add(groundPlane(r.x0 - w, r.z1, r.x1 + w, r.z1 + w, 0.01, 4), new THREE.Matrix4());
      sw.add(groundPlane(r.x0 - w, r.z0, r.x0, r.z1, 0.01, 4), new THREE.Matrix4());
      sw.add(groundPlane(r.x1, r.z0, r.x1 + w, r.z1, 0.01, 4), new THREE.Matrix4());
    }
    const swm = sw.mesh(swMat, false);
    if (swm) this.root.add(swm);

    // бордюры, разметка, зебры
    const det = new Batch();
    for (const b of BUILDINGS) {
      const r = b.rect, w = 3.2;
      det.box(r.x1 - r.x0 + w * 2, 0.1, 0.18, (r.x0 + r.x1) / 2, 0.05, r.z0 - w, 0x8c8a85);
      det.box(r.x1 - r.x0 + w * 2, 0.1, 0.18, (r.x0 + r.x1) / 2, 0.05, r.z1 + w, 0x8c8a85);
      det.box(0.18, 0.1, r.z1 - r.z0 + w * 2, r.x0 - w, 0.05, (r.z0 + r.z1) / 2, 0x8c8a85);
      det.box(0.18, 0.1, r.z1 - r.z0 + w * 2, r.x1 + w, 0.05, (r.z0 + r.z1) / 2, 0x8c8a85);
    }
    // осевая проспекта
    for (let x = -96; x < 96; x += 6) if (Math.abs(x) > 10) det.box(3, 0.005, 0.14, x, 0.015, 33, 0xd8d4c6);
    // зебра у площади
    for (let k = -4; k <= 4; k++) det.box(0.5, 0.006, 6, k * 1.1, 0.016, 33, 0xe2ded0);
    for (const x of [37, -37]) for (let z = -86; z < 40; z += 6) if (z < 22 || z > 42) det.box(0.12, 0.005, 3, x, 0.015, z, 0xd8d4c6);
    // ступени администрации
    for (let i = 0; i < 3; i++) det.box(22 - i * 1.2, 0.11, 0.35, 0, 0.055 + i * 0.11, -33.25 - i * 0.3, 0xb8ad97);
    const detm = det.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }), false);
    if (detm) this.root.add(detm);
  }

  // ------------------------------------------------------------------ здания

  private buildBuildings() {
    const roof = new Batch();
    const details = new Batch();
    const byKind = new Map<string, THREE.BufferGeometry[]>();
    const shopGeos: THREE.BufferGeometry[] = [];
    for (const b of BUILDINGS) {
      if (b.kind === 'admin') continue;
      const style = b.kind === 'shops' ? 'shops' : b.kind;
      const y0 = b.shopFront ? 4 : 0;
      const arr = byKind.get(style) ?? [];
      arr.push(wallBox(b.rect, y0, b.height, 12, y0));
      byKind.set(style, arr);
      if (b.shopFront) shopGeos.push(wallBox({ x0: b.rect.x0 - 0.12, z0: b.rect.z0 - 0.12, x1: b.rect.x1 + 0.12, z1: b.rect.z1 + 0.12 }, 0, 4, 24, 0));
      // крыша, парапет, надстройки
      const r = b.rect, cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2, w = r.x1 - r.x0, d = r.z1 - r.z0;
      roof.box(w, 0.2, d, cx, b.height + 0.1, cz, 0x3b3c3e);
      details.box(w + 0.3, 0.7, 0.3, cx, b.height + 0.35, r.z0, 0x6c6a66);
      details.box(w + 0.3, 0.7, 0.3, cx, b.height + 0.35, r.z1, 0x6c6a66);
      details.box(0.3, 0.7, d, r.x0, b.height + 0.35, cz, 0x6c6a66);
      details.box(0.3, 0.7, d, r.x1, b.height + 0.35, cz, 0x6c6a66);
      for (let i = 0; i < 4; i++) {
        details.box(rng.range(2, 5), rng.range(1.5, 3), rng.range(2, 4), rng.range(r.x0 + 4, r.x1 - 4), b.height + 1, rng.range(r.z0 + 4, r.z1 - 4), 0x55575a);
      }
      // межэтажные пояса и козырьки подъездов
      if (b.kind === 'residential') {
        const fz = b.front === 'n' ? r.z0 : r.z1;
        for (let x = r.x0 + 6; x < r.x1 - 4; x += 14) {
          details.box(2.6, 0.15, 1.4, x, 3.1, fz - 0.7, 0x5b5d60);
          details.box(1.6, 2.4, 0.15, x, 1.2, fz - 0.02, 0x2a2622);
        }
      }
      // водосточные трубы
      for (const [x, z] of [[r.x0 + 0.2, r.z0 - 0.15], [r.x1 - 0.2, r.z0 - 0.15], [r.x0 + 0.2, r.z1 + 0.15], [r.x1 - 0.2, r.z1 + 0.15]]) details.cyl(0.08, 0.08, b.height, x, b.height / 2, z, 0x4a4b4d, 6);
    }
    for (const [style, geos] of byKind) {
      const f = T.facades(style);
      const m = new THREE.MeshStandardMaterial({ map: f.map, emissiveMap: f.emissive, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.86 });
      this.windowsMats.push(m);
      const mesh = new THREE.Mesh(mergeGeometries(geos)!, m);
      mesh.castShadow = true; mesh.receiveShadow = true;
      this.root.add(mesh);
    }
    if (shopGeos.length) {
      const s = T.shopBand();
      const m = new THREE.MeshStandardMaterial({ map: s.map, emissiveMap: s.emissive, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.5 });
      this.windowsMats.push(m);
      const mesh = new THREE.Mesh(mergeGeometries(shopGeos)!, m);
      mesh.receiveShadow = true;
      this.root.add(mesh);
    }
    const rm = roof.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
    if (rm) this.root.add(rm);
    const dm = details.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));
    if (dm) this.root.add(dm);
  }

  private buildAdmin() {
    const b = BUILDINGS.find((q) => q.id === 'admin')! as BuildingDef;
    const r = b.rect;
    const f = T.facades('admin');
    const wallMat = new THREE.MeshStandardMaterial({ map: f.map, emissiveMap: f.emissive, emissive: 0xffffff, emissiveIntensity: 1.0, roughness: 0.7 });
    this.windowsMats.push(wallMat);
    // основной объём с цоколем
    const main = new THREE.Mesh(wallBox({ x0: r.x0, z0: r.z0, x1: r.x1, z1: r.z1 }, 2.4, b.height, 12, 0), wallMat);
    main.castShadow = main.receiveShadow = true;
    this.root.add(main);
    const stone = new Batch();
    const S = 0xa89b81, S2 = 0x968a72;
    // цоколь
    stone.box(r.x1 - r.x0 + 0.6, 2.4, r.z1 - r.z0 + 0.6, 0, 1.2, (r.z0 + r.z1) / 2, 0x7c7262);
    // центральный ризалит
    stone.box(22, 28, 1.6, 0, 14, r.z1 - 0.2, S);
    // колонны портика
    for (let i = 0; i < 8; i++) {
      const x = -9.1 + i * 2.6;
      stone.cyl(0.42, 0.48, 11, x, 2.4 + 5.5, r.z1 + 0.95, 0xd8cfbc, 14);
      stone.box(1.1, 0.4, 1.1, x, 2.6, r.z1 + 0.95, S2);
      stone.box(1.1, 0.45, 1.1, x, 13.6, r.z1 + 0.95, S2);
    }
    // антаблемент и фронтон
    stone.box(22, 1.6, 2.4, 0, 14.6, r.z1 + 0.9, 0xcfc4ae);
    const ped = new THREE.CylinderGeometry(1, 1, 2.2, 3);
    ped.rotateZ(Math.PI / 2); ped.rotateY(Math.PI / 2);
    stone.add(ped, new THREE.Matrix4().compose(new THREE.Vector3(0, 16.4, r.z1 + 0.9), new THREE.Quaternion(), new THREE.Vector3(1, 2.2, 11)), 0xcfc4ae);
    // карниз и аттик
    stone.box(r.x1 - r.x0 + 1.2, 0.8, r.z1 - r.z0 + 1.2, 0, b.height + 0.4, (r.z0 + r.z1) / 2, 0xbcb19a);
    stone.box(22, 3, 1.8, 0, 29.5, r.z1 - 0.2, 0xbcb19a);
    // двери
    stone.box(3.2, 4.6, 0.3, 0, 2.3, r.z1 + 0.05, 0x3a2c22);
    stone.box(3.6, 0.4, 0.4, 0, 4.8, r.z1 + 0.1, S2);
    // флагштоки
    for (const x of [-6, 0, 6]) stone.cyl(0.07, 0.09, 9, x, 29 + 4.5, r.z1 - 0.4, 0x8a8a86, 6);
    const sm = stone.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65 }));
    if (sm) this.root.add(sm);
    const roofM = new THREE.Mesh(new THREE.BoxGeometry(r.x1 - r.x0, 0.3, r.z1 - r.z0), new THREE.MeshStandardMaterial({ color: 0x40433f, roughness: 0.9 }));
    roofM.position.set(0, b.height + 0.85, (r.z0 + r.z1) / 2);
    this.root.add(roofM);
    // знамёна, лозунг, табличка, флаги
    const bannerMat = new THREE.MeshStandardMaterial({ map: T.banner('ЕДИНСТВО ПОРЯДОК ТРУД'), roughness: 0.85, side: THREE.DoubleSide });
    for (const x of [-18, 18]) {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 13), bannerMat);
      p.position.set(x, 13, r.z1 + 0.08);
      this.root.add(p);
    }
    const sl = new THREE.Mesh(new THREE.PlaneGeometry(16, 2), new THREE.MeshStandardMaterial({ map: T.slogan('ПОРЯДОК — ОСНОВА ЕДИНСТВА'), roughness: 0.8 }));
    sl.position.set(0, 18.9, r.z1 + 0.62);
    this.root.add(sl);
    const pl = new THREE.Mesh(new THREE.PlaneGeometry(9, 0.85), new THREE.MeshStandardMaterial({ map: T.plaque('ДОМ АДМИНИСТРАЦИИ'), roughness: 0.4, metalness: 0.4 }));
    pl.position.set(0, 5.6, r.z1 + 0.32);
    this.root.add(pl);
    const flagMat = new THREE.MeshStandardMaterial({ map: T.flag(), side: THREE.DoubleSide, roughness: 0.8 });
    for (const x of [-6, 0, 6]) {
      const g = new THREE.PlaneGeometry(3.2, 2, 8, 2);
      const fl = new THREE.Mesh(g, flagMat);
      fl.position.set(x + 1.65, 36.6, r.z1 - 0.4);
      this.root.add(fl);
      this.flags.push(fl);
    }
    // эмблема над входом
    const embC = document.createElement('canvas'); embC.width = embC.height = 256;
    T.drawEmblem(embC.getContext('2d')!, 128, 128, 230);
    const embT = new THREE.CanvasTexture(embC); embT.colorSpace = THREE.SRGBColorSpace;
    const emb = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshStandardMaterial({ map: embT, transparent: true, roughness: 0.4, metalness: 0.5 }));
    emb.position.set(0, 21.5, r.z1 + 0.62);
    this.root.add(emb);
  }

  // ------------------------------------------------------------------ ограды, памятник, мелочи

  private buildObstacles() {
    const metal = new Batch();
    const misc = new Batch();
    const bars: THREE.Matrix4[] = [];
    for (const o of LOW_OBSTACLES) {
      const r = o.rect, cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2, w = r.x1 - r.x0, d = r.z1 - r.z0;
      switch (o.kind) {
        case 'fence': {
          const along = w > d ? 'x' : 'z';
          const len = Math.max(w, d);
          metal.box(along === 'x' ? len : 0.06, 0.06, along === 'x' ? 0.06 : len, cx, 1.55, cz, 0x26292c);
          metal.box(along === 'x' ? len : 0.06, 0.05, along === 'x' ? 0.06 : len, cx, 0.12, cz, 0x26292c);
          metal.box(along === 'x' ? len : 0.4, 0.3, along === 'x' ? 0.4 : len, cx, 0.15, cz, 0x6d675d);
          for (let t = 0.1; t < len; t += 0.16) {
            const x = along === 'x' ? r.x0 + t : cx, z = along === 'x' ? cz : r.z0 + t;
            bars.push(mat(x, 0.85, z));
          }
          for (let t = 0; t <= len; t += 3) {
            const x = along === 'x' ? r.x0 + t : cx, z = along === 'x' ? cz : r.z0 + t;
            misc.box(0.36, 1.9, 0.36, x, 0.95, z, 0x8d8371);
          }
          break;
        }
        case 'garden':
          misc.box(w, 0.4, d, cx, 0.2, cz, 0x5c564c);
          misc.add(groundPlane(r.x0 + 0.2, r.z0 + 0.2, r.x1 - 0.2, r.z1 - 0.2, 0.41, 2), new THREE.Matrix4(), 0x2e3a26);
          break;
        case 'wall':
          misc.box(w, 2.5, d, cx, 1.25, cz, 0x6e665a);
          break;
        case 'monument': {
          misc.box(7, 0.5, 7, cx, 0.25, cz, 0x6f6a62);
          misc.box(5.6, 0.5, 5.6, cx, 0.75, cz, 0x7a756c);
          misc.box(3.2, 3.4, 3.2, cx, 2.7, cz, 0x5c5852);
          misc.box(3.6, 0.3, 3.6, cx, 4.5, cz, 0x6f6a62);
          break;
        }
        case 'kiosk':
          misc.box(w, 2.4, d, cx, 1.2, cz, 0x4d6a73);
          misc.box(w + 0.4, 0.15, d + 0.4, cx, 2.5, cz, 0x2d3438);
          misc.box(w * 0.8, 0.9, 0.05, cx, 1.5, r.z0 - 0.01, 0xd8c890);
          break;
        case 'busstop':
          misc.box(w, 0.1, d, cx, 2.5, cz, 0x2d3438);
          for (const x of [r.x0 + 0.1, r.x1 - 0.1]) misc.box(0.1, 2.5, 0.1, x, 1.25, r.z1 - 0.1, 0x2d3438);
          misc.box(w - 0.4, 0.06, 0.4, cx, 0.5, r.z1 - 0.3, 0x5a4a3a);
          misc.box(w, 1.8, 0.04, cx, 1.4, r.z1 - 0.02, 0x8fa4ad);
          break;
        default: break;
      }
    }
    // памятник: фигура с поднятой рукой (бронза)
    const bronze = new Batch();
    const mz = -2;
    bronze.cyl(0.55, 0.7, 2.4, 0, 6.0, mz, 0x4a5340, 10);
    bronze.cyl(0.4, 0.5, 1.4, 0, 7.8, mz, 0x4a5340, 10);
    bronze.add(new THREE.SphereGeometry(0.42, 12, 10), mat(0, 8.9, mz), 0x4a5340);
    bronze.cyl(0.14, 0.18, 1.8, 0.62, 8.9, mz, 0x4a5340, 8, 0, -0.5);
    bronze.cyl(0.12, 0.16, 1.4, -0.55, 7.2, mz + 0.2, 0x4a5340, 8, 0.2, 0.3);
    bronze.cyl(0.05, 0.05, 2.4, 1.15, 10.4, mz, 0x4a5340, 6);
    bronze.box(1.4, 0.9, 0.03, 1.85, 11.1, mz, 0x6b3a2a);
    const bm = bronze.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.75 }));
    if (bm) this.root.add(bm);
    const mm = metal.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.6 }));
    if (mm) this.root.add(mm);
    const xm = misc.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
    if (xm) this.root.add(xm);
    // прутья ограды — инстансами
    const barG = new THREE.BoxGeometry(0.03, 1.4, 0.03);
    const barM = new THREE.InstancedMesh(barG, new THREE.MeshStandardMaterial({ color: 0x1e2124, roughness: 0.45, metalness: 0.7 }), bars.length);
    bars.forEach((m, i) => barM.setMatrixAt(i, m));
    barM.castShadow = true;
    this.root.add(barM);
    // калитки: створки, которые закрываются
    for (const l of LOCKABLE) {
      const r = l.rect;
      const pivot = new THREE.Object3D();
      pivot.position.set((r.x0 + r.x1) / 2, 0, r.z0);
      const leaf = new THREE.Group();
      const frame = new Batch();
      frame.box(0.05, 1.5, 3, 0, 0.85, 1.5, 0x1e2124);
      for (let z = 0.1; z < 3; z += 0.16) frame.box(0.03, 1.4, 0.03, 0, 0.85, z, 0x1e2124);
      const fm = frame.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.7 }));
      if (fm) leaf.add(fm);
      pivot.add(leaf);
      this.root.add(pivot);
      this.gates.set(l.id, { pivot, open: 1 });
    }
  }

  // ------------------------------------------------------------------ фонари

  private buildLamps() {
    const n = LAMPS.length;
    const poleG = mergeGeometries([
      new THREE.CylinderGeometry(0.07, 0.11, 6.5, 8).translate(0, 3.25, 0),
      new THREE.BoxGeometry(0.08, 0.08, 1.3).translate(0, 6.4, 0.6),
    ])!;
    const headG = new THREE.BoxGeometry(0.35, 0.16, 0.6);
    const bulbG = new THREE.BoxGeometry(0.26, 0.04, 0.46);
    const poles = new THREE.InstancedMesh(poleG, new THREE.MeshStandardMaterial({ color: 0x2c3033, roughness: 0.5, metalness: 0.6 }), n);
    const heads = new THREE.InstancedMesh(headG, new THREE.MeshStandardMaterial({ color: 0x2c3033, roughness: 0.5, metalness: 0.6 }), n);
    const bulbs = new THREE.InstancedMesh(bulbG, new THREE.MeshBasicMaterial({ color: 0xffc58a }), n);
    const pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: T.radialGlow('rgba(255,170,90,0.55)'), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }), n);
    LAMPS.forEach((p, i) => {
      // фонарь развёрнут к ближайшей проезжей части
      const ry = Math.abs(p.z - 26.8) < 1 ? 0 : Math.abs(p.z - 39.2) < 1 ? Math.PI : p.x > 0 ? -Math.PI / 2 : Math.PI / 2;
      const m = mat(p.x, 0, p.z, 0, ry);
      poles.setMatrixAt(i, m);
      const off = new THREE.Vector3(0, 0, 1.2).applyAxisAngle(new THREE.Vector3(0, 1, 0), ry);
      heads.setMatrixAt(i, mat(p.x + off.x, 6.32, p.z + off.z, 0, ry));
      bulbs.setMatrixAt(i, mat(p.x + off.x, 6.23, p.z + off.z, 0, ry));
      pools.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(p.x + off.x, 0.03, p.z + off.z), new THREE.Quaternion(), new THREE.Vector3(11, 1, 11)));
    });
    poles.castShadow = true;
    this.root.add(poles, heads, bulbs, pools);
    pools.renderOrder = 1;
    // пул реальных источников света — ставим у ближайших к игроку фонарей
    // каждый точечный свет удорожает все материалы — на телефоне их нет вовсе
    const count = this.quality === 'low' ? 0 : this.quality === 'mid' ? 2 : 5;
    for (let i = 0; i < count; i++) {
      const l = new THREE.PointLight(0xffa255, 14, 20, 1.6);
      l.castShadow = false;
      this.root.add(l);
      this.lampLights.push(l);
    }
  }

  private buildTrees() {
    const n = TREES.length;
    const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.16, 3.2, 6).translate(0, 1.6, 0), new THREE.MeshStandardMaterial({ color: 0x3a2e24, roughness: 0.9 }), n);
    const crownG = new THREE.IcosahedronGeometry(1.6, 1);
    const p = crownG.attributes.position;
    for (let i = 0; i < p.count; i++) { const s = 0.8 + rng.next() * 0.4; p.setXYZ(i, p.getX(i) * s, p.getY(i) * s * 0.9, p.getZ(i) * s); }
    crownG.computeVertexNormals();
    const crown = new THREE.InstancedMesh(crownG, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true }), n * 2);
    const col = new THREE.Color();
    TREES.forEach((t, i) => {
      trunk.setMatrixAt(i, mat(t.x, 0, t.z, 0, rng.next() * 6));
      for (let k = 0; k < 2; k++) {
        crown.setMatrixAt(i * 2 + k, new THREE.Matrix4().compose(new THREE.Vector3(t.x + (k ? 0.6 : -0.4), 3.8 + k * 0.9, t.z + (k ? -0.3 : 0.4)), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rng.next() * 6, 0)), new THREE.Vector3(1, 1, 1).multiplyScalar(0.85 + rng.next() * 0.35)));
        col.setHSL(0.12 + rng.next() * 0.12, 0.45, 0.22 + rng.next() * 0.1).convertSRGBToLinear();
        crown.setColorAt(i * 2 + k, col);
      }
    });
    trunk.castShadow = true; crown.castShadow = true; crown.receiveShadow = true;
    this.root.add(trunk, crown);
  }

  // ------------------------------------------------------------------ транспорт

  private carGeometry(): THREE.BufferGeometry {
    const b = new Batch();
    b.box(4.3, 0.75, 1.75, 0, 0.62, 0, 0xffffff);
    b.box(2.4, 0.62, 1.6, -0.25, 1.28, 0, 0xffffff);
    b.box(2.3, 0.5, 1.62, -0.25, 1.28, 0, 0x1a2026);
    for (const [x, z] of [[1.35, 0.82], [-1.35, 0.82], [1.35, -0.82], [-1.35, -0.82]]) b.add(new THREE.CylinderGeometry(0.32, 0.32, 0.22, 10).rotateX(Math.PI / 2), mat(x, 0.32, z), 0x111111);
    b.box(0.05, 0.14, 0.32, 2.16, 0.7, 0.6, 0xfff2d0); b.box(0.05, 0.14, 0.32, 2.16, 0.7, -0.6, 0xfff2d0);
    b.box(0.05, 0.12, 0.3, -2.16, 0.75, 0.6, 0x8a1a14); b.box(0.05, 0.12, 0.3, -2.16, 0.75, -0.6, 0x8a1a14);
    for (const g of b.geos) for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'color'].includes(k)) g.deleteAttribute(k);
    return mergeGeometries(b.geos)!;
  }

  private buildVehicles() {
    const cars = LOW_OBSTACLES.filter((o) => o.kind === 'car' && o.id !== 'patrolcar');
    const g = this.carGeometry();
    const carMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.45 });
    const im = new THREE.InstancedMesh(g, carMat, cars.length);
    const palette = [0x6b2a24, 0x2f3a46, 0x7d7a6e, 0x253228, 0x9a8f7a, 0x3c3f44, 0x4d5b66];
    const c = new THREE.Color();
    cars.forEach((o, i) => {
      const r = o.rect;
      const along = r.x1 - r.x0 > r.z1 - r.z0;
      im.setMatrixAt(i, mat((r.x0 + r.x1) / 2, 0, (r.z0 + r.z1) / 2, 0, along ? 0 : Math.PI / 2));
      im.setColorAt(i, c.set(palette[i % palette.length]).convertSRGBToLinear());
    });
    im.castShadow = true; im.receiveShadow = true;
    this.root.add(im);
    // автобус отряда
    const bus = new Batch();
    const bo = LOW_OBSTACLES.find((o) => o.id === 'bus')!.rect;
    const bx = (bo.x0 + bo.x1) / 2, bz = (bo.z0 + bo.z1) / 2;
    bus.box(11.4, 2.5, 2.6, bx, 1.65, bz, 0x4e5e70);
    bus.box(11.42, 0.35, 2.62, bx, 1.2, bz, 0xd8d4c6);
    bus.box(11.43, 0.12, 2.63, bx, 0.98, bz, 0xb8402f);
    bus.box(10.4, 0.9, 2.64, bx + 0.2, 2.25, bz, 0x14191e);
    bus.box(0.06, 1.2, 2.2, bo.x0 - 0.01, 2.1, bz, 0x1b232a);
    bus.box(0.5, 0.25, 1.6, bx - 3, 3.05, bz, 0x1d2228);
    bus.box(1.0, 2.0, 0.06, bo.x0 + 1.4, 1.5, bo.z1 + 0.01, 0x22282e);
    for (const x of [bo.x0 + 2, bo.x1 - 2.4]) for (const z of [bo.z0 + 0.1, bo.z1 - 0.1]) bus.add(new THREE.CylinderGeometry(0.5, 0.5, 0.35, 12).rotateX(Math.PI / 2), mat(x, 0.5, z), 0x111111);
    const pc = LOW_OBSTACLES.find((o) => o.id === 'patrolcar')!.rect;
    const pcg = this.carGeometry();
    const pcm = new THREE.Mesh(pcg, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.4, color: 0x3a4a5e }));
    pcm.position.set((pc.x0 + pc.x1) / 2, 0, (pc.z0 + pc.z1) / 2);
    pcm.castShadow = true;
    this.root.add(pcm);
    const busM = bus.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.35 }));
    if (busM) this.root.add(busM);
    // мигалки
    const glow = T.lightBarGlow();
    const mk = (x: number, y: number, z: number, color: 'b' | 'r', phase: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.12, 0.36), new THREE.MeshBasicMaterial({ color: color === 'b' ? 0x2a5cff : 0xff2a2a }));
      m.position.set(x, y, z);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: color === 'b' ? 0x4a7cff : 0xff4a3a, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
      sprite.scale.set(1.6, 1.6, 1);
      m.add(sprite);
      this.root.add(m);
      this.beacons.push({ mesh: m, phase, color });
    };
    mk(bx - 3, 3.24, bz - 0.5, 'b', 0); mk(bx - 3, 3.24, bz + 0.5, 'r', 0.5);
    mk(pcm.position.x - 0.2, 1.72, pcm.position.z - 0.45, 'b', 0.25); mk(pcm.position.x - 0.2, 1.72, pcm.position.z + 0.45, 'r', 0.75);
    if (this.quality === 'high') {
      for (const c2 of [0x3060ff, 0xff3030]) {
        const l = new THREE.PointLight(c2, 0, 14, 2);
        l.position.set(bx - 3, 3.6, bz);
        this.root.add(l);
        this.beaconLights.push(l);
      }
    }
  }

  private buildSmoke() {
    const N = this.quality === 'low' ? 40 : 80;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(N * 3), 3));
    const m = new THREE.PointsMaterial({ map: T.smokeSprite(), size: 7, transparent: true, depthWrite: false, color: 0x6a6660, opacity: 0.85, sizeAttenuation: true });
    this.smoke = new THREE.Points(g, m);
    this.smoke.frustumCulled = false;
    this.smoke.visible = false;
    for (let i = 0; i < N; i++) this.smokeData.push({ x: 0, y: -100, z: 0, vx: 0, vy: 0, vz: 0, life: -1 });
    this.root.add(this.smoke);
  }

  startSmoke() { this.smokeOn = true; if (this.smoke) this.smoke.visible = true; }

  // ------------------------------------------------------------------ обновление

  update(t: number, dt: number, sim: Sim, cam: THREE.Vector3) {
    // мигалки
    for (const b of this.beacons) {
      const on = Math.sin((t * 2.2 + b.phase) * Math.PI * 2) > 0.2;
      b.mesh.visible = true;
      (b.mesh.material as THREE.MeshBasicMaterial).color.setHex(on ? (b.color === 'b' ? 0x6a9cff : 0xff5a4a) : 0x111111);
      (b.mesh.children[0] as THREE.Sprite).visible = on;
    }
    if (this.beaconLights.length === 2) {
      const ph = Math.sin(t * 2.2 * Math.PI * 2);
      this.beaconLights[0].intensity = ph > 0.2 ? 18 : 0;
      this.beaconLights[1].intensity = ph < -0.2 ? 18 : 0;
    }
    // калитки
    for (const [id, gte] of this.gates) {
      const target = sim.world.isLocked(id) ? 0 : 1;
      gte.open += (target - gte.open) * Math.min(1, dt * 2.5);
      gte.pivot.rotation.y = gte.open * (id === 'lock_e' ? -1.4 : 1.4);
    }
    // флаги
    for (const f of this.flags) {
      const p = (f.geometry as THREE.BufferGeometry).attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i) + 1.6;
        p.setZ(i, Math.sin(x * 2.2 - t * 3.1) * 0.12 * x);
      }
      p.needsUpdate = true;
    }
    // ближайшие фонари — реальный свет
    const lamps = this.lamps.map((l, i) => ({ i, d: (l.x - cam.x) ** 2 + (l.z - cam.z) ** 2 })).sort((a, b) => a.d - b.d);
    this.lampLights.forEach((l, k) => {
      const lp = this.lamps[lamps[k].i];
      const ry = Math.abs(lp.z - 26.8) < 1 ? 0 : Math.abs(lp.z - 39.2) < 1 ? Math.PI : lp.x > 0 ? -Math.PI / 2 : Math.PI / 2;
      l.position.set(lp.x + Math.sin(ry) * 1.2, 6.0, lp.z + Math.cos(ry) * 1.2);
    });
    // дым из подъезда и окон
    if (this.smokeOn && this.smoke) {
      const pos = (this.smoke.geometry as THREE.BufferGeometry).attributes.position as THREE.BufferAttribute;
      const fire = sim.director.fireDeadline > 0 && sim.t < sim.director.fireDeadline + 40;
      this.smokeData.forEach((s, i) => {
        s.life -= dt;
        if (s.life < 0 && fire) {
          const src = rng.chance(0.6) ? { x: -9 + rng.range(-1, 1), y: 3, z: 39.6 } : { x: -14 + rng.range(-4, 8), y: 9 + rng.int(0, 2) * 3, z: 39.8 };
          s.x = src.x; s.y = src.y; s.z = src.z; s.vx = rng.range(-0.3, 0.6); s.vy = rng.range(0.8, 1.6); s.vz = rng.range(-0.6, -0.1); s.life = rng.range(5, 9);
        }
        if (s.life > 0) { s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt; s.vx += 0.05 * dt; }
        pos.setXYZ(i, s.x, s.life > 0 ? s.y : -100, s.z);
      });
      pos.needsUpdate = true;
    }
    // ночью окон горит больше
    void this.windowsMats;
  }
}
