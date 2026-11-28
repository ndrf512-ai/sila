// Игра «Силовой отряд»: связывает симуляцию, рендер, звук, голос и интерфейс.

import * as THREE from 'three';
import { Sim } from './sim/sim';
import { City } from './render/city';
import { Actors, LOD } from './render/actors';
import { ViewModel } from './render/viewmodel';
import { Sound } from './audio/sound';
import { Voices, Listener2, native, onNative } from './audio/voice';
import { gazeInfo, quickOrders, type GazeInfo } from './ui/quick';
import type { Msg } from './sim/comms';
import type { Member } from './sim/squad/member';
import type { Civilian } from './sim/crowd/crowd';
import { BUILDINGS, LOW_OBSTACLES } from './sim/world/layout';
import { describePost } from './sim/squad/dialogue';

type Quality = 'low' | 'mid' | 'high';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const store = {
  get(k: string, d: string) { try { return localStorage.getItem('sila.' + k) ?? d; } catch { return d; } },
  set(k: string, v: string) { try { localStorage.setItem('sila.' + k, v); } catch { /* приватный режим */ } },
};

const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

/** Прошлый запуск оборвался посреди игры (сбой видеодрайвера / белый экран) — включаем щадящий режим. */
const crashedLastTime = store.get('running', '0') === '1';
if (crashedLastTime) {
  if (store.get('quality', 'auto') !== 'low') store.set('quality', 'low');
  store.set('scale', String(Math.min(parseFloat(store.get('scale', '1')), 0.7)));
}

function detectQuality(): Quality {
  const s = store.get('quality', 'auto');
  if (s === 'low' || s === 'mid' || s === 'high') return s;
  // на телефонах по умолчанию — щадящая графика: видеочип не перегревается и не сбрасывает контекст
  return isTouch ? 'low' : 'high';
}

/** Предел пикселей кадра для качества: на телефоне — не больше ~HD. */
const PIXEL_BUDGET: Record<Quality, number> = { low: 650_000, mid: 1_150_000, high: 3_000_000 };

/** Проверка WebGL до запуска: что доступно и какой видеочип. */
function probeGL(): { webgl2: boolean; webgl1: boolean; gpu: string } {
  const out = { webgl2: false, webgl1: false, gpu: '' };
  try {
    const c = document.createElement('canvas');
    const g2 = c.getContext('webgl2', { failIfMajorPerformanceCaveat: false });
    out.webgl2 = !!g2;
    (g2 as any)?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { /* нет */ }
  try {
    const c = document.createElement('canvas');
    const g1 = (c.getContext('webgl') || c.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    out.webgl1 = !!g1;
    if (g1) {
      const ext = g1.getExtension('WEBGL_debug_renderer_info');
      out.gpu = ext ? String(g1.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(g1.getParameter(g1.RENDERER));
      g1.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch { /* нет */ }
  return out;
}

/** Создание рендера: несколько попыток с более щадящими параметрами, каждый раз на новом холсте. */
function createRenderer(q: Quality): THREE.WebGLRenderer {
  const tries: THREE.WebGLRendererParameters[] = [
    { antialias: q === 'high', powerPreference: 'high-performance' },
    { antialias: false, powerPreference: 'default' },
    { antialias: false, powerPreference: 'low-power', precision: 'mediump' },
  ];
  let last: unknown = null;
  for (const t of tries) {
    const old = $('gl') as HTMLCanvasElement;
    const canvas = document.createElement('canvas');
    canvas.id = 'gl';
    old.replaceWith(canvas);
    try {
      return new THREE.WebGLRenderer({ canvas, stencil: false, failIfMajorPerformanceCaveat: false, ...t });
    } catch (e) { last = e; }
  }
  throw last ?? new Error('WebGL недоступен');
}

class Game {
  readonly quality = detectQuality();
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(72, 1, 0.08, 400);
  readonly sim = new Sim();
  city!: City;
  actors!: Actors;
  readonly vm = new ViewModel();
  readonly sound = new Sound();
  readonly voices = new Voices();
  readonly listener = new Listener2();
  private sun!: THREE.DirectionalLight;
  private yaw = 1.75;
  private pitch = -0.05;
  private keys = new Set<string>();
  private move = { x: 0, y: 0 };
  private running = false;
  private sens = parseFloat(store.get('sens', '1'));
  private last = performance.now();
  private started = false;
  private paused = false;
  private introT = 0;
  private thirdPerson = false;
  private cmdOpen = false;
  private gazeFrozen: GazeInfo = { point: null, label: null };
  private gaze: GazeInfo = { point: null, label: null };
  private bobPhase = 0;
  private lastOdo = 0;
  private subs: { el: HTMLElement; until: number }[] = [];
  private chipsT = 0;
  private objT = 0;
  private lastObjective = '';
  private ptt = false;
  private eventsT = 0;
  private nextDistantSiren = 40;
  private frameMs = 16;
  private lookTarget: Member | Civilian | null = null;
  /** Динамическое разрешение: доля от бюджета пикселей. */
  private scale = Math.max(0.5, Math.min(1, parseFloat(store.get('scale', '1')) || 1));
  private slowT = 0;
  private fastT = 0;
  private lostOnPurpose = false;
  private contextLost = false;

  constructor() {
    this.renderer = createRenderer(this.quality);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.shadowMap.enabled = this.quality !== 'low';
    this.renderer.shadowMap.type = this.quality === 'high' ? THREE.PCFSoftShadowMap : THREE.BasicShadowMap;
    this.renderer.autoClear = false;
    window.addEventListener('resize', () => this.resize());
    this.resize();
    const canvas = this.renderer.domElement;
    canvas.addEventListener('webglcontextlost', () => this.onContextLost());
    canvas.addEventListener('webglcontextrestored', () => this.onContextRestored());
  }

  /** Видеочип не справился и сбросил контекст: снижаем нагрузку, ждём восстановления. */
  private onContextLost() {
    if (this.lostOnPurpose) return;
    this.contextLost = true;
    store.set('quality', 'low');
    store.set('scale', String(Math.max(0.5, this.scale * 0.7)));
    showFatal('Видеочип не справился с нагрузкой. Включаю щадящую графику…', false);
    // если контекст не вернётся — нужен полный перезапуск приложения
    setTimeout(() => { if (this.contextLost) showFatal('Графика остановилась из-за перегрузки видеочипа. Щадящий режим уже включён — перезапустите игру.', true); }, 5000);
  }
  private onContextRestored() {
    this.contextLost = false;
    hideFatal();
    this.scale = Math.max(0.5, this.scale * 0.7);
    this.resize();
  }

  /** Сменить качество: аккуратно освобождаем контекст до перезагрузки, иначе WebView может не дать новый. */
  changeQuality(q: string) {
    store.set('quality', q);
    store.set('scale', '1');
    store.set('running', '0');
    this.lostOnPurpose = true;
    try { this.renderer.dispose(); this.renderer.forceContextLoss(); } catch { /* уже потерян */ }
    setTimeout(() => location.reload(), 350);
  }

  async load(progress: (f: number) => void) {
    const step = () => new Promise((r) => setTimeout(r, 16));
    this.setupSky(); progress(0.15); await step();
    LOD.near = this.quality === 'low' ? 15 : this.quality === 'mid' ? 22 : 28;
    this.city = new City(this.quality); this.scene.add(this.city.root); progress(0.55); await step();
    this.actors = new Actors(this.sim); this.scene.add(this.actors.group);
    this.actors.onStep = (p, s, kind) => {
      const d = Math.hypot(p.x - this.sim.player.pos.x, p.z - this.sim.player.pos.z);
      if (d < 22 && kind !== 'player') this.sound.footstep(p, s * (kind === 'squad' ? 1.1 : 0.7));
    };
    for (let i = 0; i < 4; i++) { this.actors.sync(8); progress(0.6 + i * 0.08); await step(); }
    this.renderer.compile(this.scene, this.camera);
    progress(1);
    this.wire();
    this.sim.comms.on((m) => this.onMsg(m));
    this.sim.comms.onEnd((m) => { if (m.channel === 'radio' && !(m as any)._tts) this.sound.radioClose(); });
    this.sim.paused = true;
    this.loop();
  }

  private resize() {
    const w = window.innerWidth, h = window.innerHeight;
    const maxDpr = this.quality === 'high' ? 2 : this.quality === 'mid' ? 1.25 : 1;
    const budgetDpr = Math.sqrt(PIXEL_BUDGET[this.quality] / Math.max(1, w * h));
    this.renderer.setPixelRatio(Math.max(0.35, Math.min(window.devicePixelRatio, maxDpr, budgetDpr) * this.scale));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.fov = w < h ? 82 : 72;
    this.camera.updateProjectionMatrix();
    this.vm.resize(w / h);
  }

  // ------------------------------------------------------------------ небо и свет

  private setupSky() {
    const sunDir = new THREE.Vector3(-0.82, 0.16, 0.42).normalize();
    const horizon = new THREE.Color(0x9c9aa4), top = new THREE.Color(0x2a3a52), sunCol = new THREE.Color(0xffa070);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: top }, horizon: { value: horizon }, sunCol: { value: sunCol }, sunDir: { value: sunDir } },
      vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position.z = gl_Position.w; }',
      fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 sunCol; uniform vec3 sunDir; varying vec3 vDir;
        float h3(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
        float n2(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h3(i),h3(i+vec2(1,0)),f.x), mix(h3(i+vec2(0,1)),h3(i+vec2(1,1)),f.x), f.y); }
        void main(){ vec3 d = normalize(vDir); float h = clamp(d.y, 0.0, 1.0);
          vec3 c = mix(horizon, top, pow(h, 0.5));
          float s = max(dot(d, sunDir), 0.0);
          c += sunCol * (pow(s, 6.0) * 0.55 + pow(s, 90.0) * 1.2) * (1.0 - h * 0.6);
          vec2 uv = d.xz / (d.y + 0.25) * 2.2; float cl = n2(uv) * 0.6 + n2(uv * 2.3) * 0.3 + n2(uv * 5.1) * 0.1;
          float cm = smoothstep(0.45, 0.85, cl) * smoothstep(0.0, 0.25, d.y);
          vec3 cc = mix(vec3(0.16,0.17,0.2), sunCol * 0.55 + vec3(0.12), pow(s, 3.0));
          c = mix(c, cc, cm * 0.7);
          c = mix(c, horizon * 1.05, exp(-max(d.y,0.0) * 14.0) * 0.6);
          gl_FragColor = vec4(c, 1.0); }`,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(350, 32, 16), skyMat);
    sky.frustumCulled = false;
    sky.renderOrder = -10;
    this.scene.add(sky);
    this.scene.fog = new THREE.FogExp2(0x7c818c, this.quality === 'low' ? 0.0115 : 0.0095);
    this.scene.background = new THREE.Color(0x3a3f4a);
    // окружение для отражений из неба
    if (this.quality !== 'low') {
      const pm = new THREE.PMREMGenerator(this.renderer);
      const envScene = new THREE.Scene();
      envScene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), skyMat.clone()));
      this.scene.environment = pm.fromScene(envScene, 0.04).texture;
      this.scene.environmentIntensity = 0.7;
      pm.dispose();
    }
    const hemi = new THREE.HemisphereLight(0xa8b8cc, 0x3a342e, this.quality === 'low' ? 1.85 : 1.55);
    this.scene.add(hemi);
    this.sun = new THREE.DirectionalLight(0xffc49a, 1.6);
    this.sun.position.copy(sunDir).multiplyScalar(80);
    this.sun.castShadow = this.quality !== 'low';
    const sm = this.quality === 'high' ? 2048 : 1024;
    this.sun.shadow.mapSize.set(sm, sm);
    const sc = this.sun.shadow.camera as THREE.OrthographicCamera;
    sc.left = -38; sc.right = 38; sc.top = 38; sc.bottom = -38; sc.near = 1; sc.far = 220;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.03;
    this.scene.add(this.sun, this.sun.target);
    // мягкая заливка со стороны взгляда — люди читаются в сумерках
    const fill = new THREE.DirectionalLight(0xa6b6cc, 0.7);
    fill.position.set(0.3, 0.6, 1);
    fill.target.position.set(0, 0, -1);
    this.camera.add(fill, fill.target);
    this.scene.add(this.camera);
  }

  // ------------------------------------------------------------------ интерфейс

  private wire() {
    $('startBtn').addEventListener('click', () => this.start());
    $('pYes').addEventListener('click', () => this.answer(true));
    $('pNo').addEventListener('click', () => this.answer(false));
    $('cmdSend').addEventListener('click', () => this.send());
    $('cmdClose').addEventListener('click', () => this.closeCmd());
    $('resumeBtn').addEventListener('click', () => this.setPaused(false));
    $('exitBtn').addEventListener('click', () => { const n = native(); if (n) n.exitGame(); else location.reload(); });
    const inp = $<HTMLInputElement>('cmdinput');
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') this.send();
      if (e.key === 'Escape') this.closeCmd();
    });
    $<HTMLInputElement>('setVoice').checked = store.get('voice', '1') === '1';
    this.voices.enabled = store.get('voice', '1') === '1';
    $<HTMLInputElement>('setVoice').addEventListener('change', (e) => { this.voices.enabled = (e.target as HTMLInputElement).checked; store.set('voice', this.voices.enabled ? '1' : '0'); if (!this.voices.enabled) this.voices.stop(); });
    $<HTMLInputElement>('setVol').value = store.get('vol', '0.9');
    $<HTMLInputElement>('setVol').addEventListener('input', (e) => { const v = parseFloat((e.target as HTMLInputElement).value); this.sound.setVolume(v); store.set('vol', String(v)); });
    $<HTMLInputElement>('setSens').value = String(this.sens);
    $<HTMLInputElement>('setSens').addEventListener('input', (e) => { this.sens = parseFloat((e.target as HTMLInputElement).value); store.set('sens', String(this.sens)); });
    $<HTMLSelectElement>('setQ').value = store.get('quality', 'auto');
    $<HTMLSelectElement>('setQ').addEventListener('change', (e) => this.changeQuality((e.target as HTMLSelectElement).value));
    $('cmdMic').addEventListener('pointerdown', (e) => { e.preventDefault(); this.startPTT(); });
    $('cmdMic').addEventListener('pointerup', () => this.stopPTT());
    if (!this.listener.available) $('cmdMic').style.display = 'none';

    // клавиатура и мышь
    window.addEventListener('keydown', (e) => {
      if (!this.started || this.cmdOpen) return;
      this.keys.add(e.code);
      if (e.code === 'KeyT' || e.code === 'Enter') { e.preventDefault(); this.openCmd(); }
      if (e.code === 'KeyR' && !e.repeat) this.startPTT();
      if (e.code === 'Tab' || e.code === 'KeyM') { e.preventDefault(); this.toggleTablet(); }
      if (e.code === 'KeyY') this.answer(true);
      if (e.code === 'KeyN') this.answer(false);
      if (e.code === 'KeyV') this.thirdPerson = !this.thirdPerson;
      if (e.code === 'KeyE') this.interact();
      if (e.code === 'Escape') this.setPaused(!this.paused);
    });
    window.addEventListener('keyup', (e) => { this.keys.delete(e.code); if (e.code === 'KeyR') this.stopPTT(); });
    const canvas = this.renderer.domElement;
    canvas.addEventListener('click', () => { if (this.started && !this.cmdOpen && !isTouch && !this.paused) canvas.requestPointerLock?.(); });
    document.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== canvas) return;
      this.yaw += e.movementX * 0.0022 * this.sens;
      this.pitch = Math.max(-1.35, Math.min(1.25, this.pitch - e.movementY * 0.0022 * this.sens));
    });
    if (isTouch) this.wireTouch();

    // голос: распознанное — в приказ
    this.listener.onPartial = (t) => { $<HTMLInputElement>('cmdinput').value = t; };
    this.listener.onFinal = (t) => { $<HTMLInputElement>('cmdinput').value = t; this.send(); };
    this.listener.onError = (m) => this.systemSub(`Рация: ${m === 'unavailable' ? 'распознавание речи недоступно' : 'не расслышал'}`);

    // Android: «назад» и пауза
    window.__silaBack = () => {
      if (this.cmdOpen) { this.closeCmd(); return true; }
      if (this.vm.tabletOpen) { this.toggleTablet(); return true; }
      if (this.started && !this.paused) { this.setPaused(true); return true; }
      if (this.paused) { this.setPaused(false); return true; }
      return false;
    };
    window.__silaNativePause = (p) => { this.sound.suspend(p); if (p && this.started) this.setPaused(true); };
    onNative(() => { /* события обрабатывают voice/listener */ });
  }

  private wireTouch() {
    $('touch').classList.add('show');
    const base = $('joyBase'), knob = $('joyKnob');
    let joyId = -1, lookId = -1, jx = 0, jy = 0, lx = 0, ly = 0;
    const canvas = this.renderer.domElement;
    canvas.addEventListener('touchstart', (e) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.clientX < window.innerWidth * 0.42 && joyId < 0) {
          joyId = t.identifier; jx = t.clientX; jy = t.clientY;
          base.style.display = knob.style.display = 'block';
          base.style.left = jx - 60 + 'px'; base.style.top = jy - 60 + 'px';
          knob.style.left = jx - 26 + 'px'; knob.style.top = jy - 26 + 'px';
        } else if (lookId < 0) { lookId = t.identifier; lx = t.clientX; ly = t.clientY; }
      }
      e.preventDefault();
    }, { passive: false });
    canvas.addEventListener('touchmove', (e) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === joyId) {
          let dx = t.clientX - jx, dy = t.clientY - jy;
          const l = Math.hypot(dx, dy), m = 55;
          if (l > m) { dx *= m / l; dy *= m / l; }
          knob.style.left = jx + dx - 26 + 'px'; knob.style.top = jy + dy - 26 + 'px';
          this.move.x = dx / m; this.move.y = -dy / m;
        } else if (t.identifier === lookId) {
          this.yaw += (t.clientX - lx) * 0.0055 * this.sens;
          this.pitch = Math.max(-1.35, Math.min(1.25, this.pitch - (t.clientY - ly) * 0.0055 * this.sens));
          lx = t.clientX; ly = t.clientY;
        }
      }
      e.preventDefault();
    }, { passive: false });
    const end = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === joyId) { joyId = -1; this.move.x = this.move.y = 0; base.style.display = knob.style.display = 'none'; }
        if (t.identifier === lookId) {
          // короткий тап по экрану — действие (поговорить с тем, на кого смотрим)
          lookId = -1;
        }
      }
    };
    canvas.addEventListener('touchend', end);
    canvas.addEventListener('touchcancel', end);
    // рация: тап — открыть связь, удержание — говорить голосом
    const r = $('bRadio');
    let holdT = 0, held = false;
    r.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      held = false;
      holdT = window.setTimeout(() => { held = true; this.startPTT(); }, 320);
    });
    r.addEventListener('pointerup', () => {
      clearTimeout(holdT);
      if (held) this.stopPTT();
      else if (this.cmdOpen) this.closeCmd(); else this.openCmd();
    });
    $('bTablet').addEventListener('pointerdown', (e) => { e.preventDefault(); this.toggleTablet(); });
    $('bRun').addEventListener('pointerdown', (e) => { e.preventDefault(); this.running = !this.running; $('bRun').classList.toggle('on', this.running); });
    $('bView').addEventListener('pointerdown', (e) => { e.preventDefault(); this.thirdPerson = !this.thirdPerson; });
    $('bMenu').addEventListener('pointerdown', (e) => { e.preventDefault(); this.setPaused(true); });
    $('lookTag').addEventListener('pointerdown', () => this.interact());
  }

  private async start() {
    $('title').classList.remove('show');
    this.sound.start();
    this.sound.setVolume(parseFloat(store.get('vol', '0.9')));
    this.sound.bus({ x: 61.5, z: 32.6 });
    if (isTouch && !native()) { try { await document.documentElement.requestFullscreen?.(); await (screen.orientation as any)?.lock?.('landscape'); } catch { /* не поддерживается */ } }
    this.started = true;
    store.set('running', '1');
    this.introT = 0;
    this.sim.paused = false;
    this.sim.player.yaw = this.yaw;
    $('fade').style.opacity = '0';
  }

  private setPaused(p: boolean) {
    if (!this.started) return;
    this.paused = p;
    this.sim.paused = p;
    $('menu').classList.toggle('show', p);
    if (p) { document.exitPointerLock?.(); this.voices.stop(); }
    this.sound.suspend(p);
  }

  private openCmd() {
    if (this.cmdOpen) return;
    this.cmdOpen = true;
    this.gazeFrozen = { ...this.gaze };
    this.sim.gaze = this.gazeFrozen.point;
    $('cmdbar').classList.add('open');
    document.body.classList.add('cmd');
    document.exitPointerLock?.();
    this.vm.setMode('radio');
    this.refreshChips();
    const near = this.nearDeputy();
    $('cmdch').textContent = near ? 'ГОЛОСОМ' : 'РАЦИЯ';
    if (!near) this.sound.ptt(true);
    if (!isTouch) setTimeout(() => $<HTMLInputElement>('cmdinput').focus(), 10);
  }
  private closeCmd() {
    this.cmdOpen = false;
    $('cmdbar').classList.remove('open');
    document.body.classList.remove('cmd');
    $<HTMLInputElement>('cmdinput').blur();
    this.vm.setMode(this.vm.tabletOpen ? 'tablet' : 'none');
  }
  private nearDeputy() {
    const d = this.sim.squad.byId.get('deputy')!;
    return Math.hypot(d.pos.x - this.sim.player.pos.x, d.pos.z - this.sim.player.pos.z) < 11 && this.sim.world.los(d.pos, this.sim.player.pos);
  }
  private refreshChips() {
    const box = $('chips');
    box.innerHTML = '';
    for (const q of quickOrders(this.sim, this.gazeFrozen)) {
      const c = document.createElement('button');
      c.className = 'chip on';
      c.textContent = q;
      c.addEventListener('click', () => { $<HTMLInputElement>('cmdinput').value = q; this.send(); });
      box.appendChild(c);
    }
  }

  private send() {
    const inp = $<HTMLInputElement>('cmdinput');
    const text = inp.value.trim();
    if (!text) { this.closeCmd(); return; }
    inp.value = '';
    this.sim.gaze = this.gazeFrozen.point;
    const { order, via } = this.sim.issueOrder(text);
    this.playerSub(text, via);
    if (via === 'radio') { this.sound.ptt(false); native()?.vibrate(18); }
    if (order.parts.some((p) => p.tasks.some((t) => t.place && ((t.place as any).how === 'gaze')))) this.vm.setMode('point');
    this.closeCmd();
    this.vm.transmitting = via === 'radio';
    setTimeout(() => (this.vm.transmitting = false), 900 + text.length * 30);
  }

  private startPTT() {
    if (!this.started || this.ptt) return;
    if (!this.listener.available) { this.openCmd(); return; }
    this.ptt = true;
    if (!this.cmdOpen) this.openCmd();
    $('bRadio').classList.add('live');
    $<HTMLInputElement>('cmdinput').placeholder = 'Говорите…';
    this.vm.transmitting = true;
    this.sound.ptt(true);
    native()?.vibrate(25);
    this.voices.stop();
    this.listener.start();
  }
  private stopPTT() {
    if (!this.ptt) return;
    this.ptt = false;
    $('bRadio').classList.remove('live');
    $<HTMLInputElement>('cmdinput').placeholder = 'Приказ своими словами…';
    this.listener.stop();
  }

  private answer(yes: boolean) {
    const p = this.sim.squad.command.pendingProposal();
    if (!p) return;
    const txt = yes ? (p.yesLabel === 'Да' ? 'Да, выполняй.' : p.yesLabel + '.') : (p.noLabel === 'Нет' ? 'Нет.' : p.noLabel + '.');
    const { via } = this.sim.issueOrder(yes ? 'да' : 'нет');
    this.playerSub(txt, via);
  }

  private toggleTablet() {
    const open = !this.vm.tabletOpen;
    this.vm.setMode(open ? 'tablet' : 'none');
  }

  /** Поговорить с тем, на кого смотрим. */
  private interact() {
    const t = this.lookTarget;
    if (!t) return;
    const sim = this.sim;
    if (t.faction === 'squad' || t.faction === 'ally') {
      const m = t as Member;
      if (m.def.role === 'deputy') { this.sim.issueOrder('Доложите обстановку'); this.playerSub('Волков, что у нас?', 'voice'); return; }
      this.playerSub(`${m.def.surname}, как вы?`, 'voice');
      const line = m.injury > 0.2 ? 'Задело немного, работать могу.' : m.fatigue > 0.6 ? 'Устал, командир, но держусь.' : m.stress > 0.6 ? 'Нормально… Жарко тут.' : m.def.p.loyalty < 0.5 ? 'Нормально. Стоим.' : 'Всё в порядке, командир.';
      setTimeout(() => { sim.comms.voice(m.speaker, line, sim.t, m.pos, { kind: 'chatter' }); m.turnTo(sim.player.pos, sim.t); m.gesture('nod', sim.t, 1.2); }, 700);
    } else {
      const c = t as Civilian;
      this.playerSub('Гражданин, проходите. Здесь опасно.', 'voice');
      if (c.state === 'walk' || c.state === 'watch') { c.state = 'leave'; c.gesture('shrug', sim.t, 1.5); }
      else if (c.state === 'crowd') c.gesture('shake', sim.t, 1.5);
    }
  }

  // ------------------------------------------------------------------ сообщения

  private colorOf(m: Msg): string {
    const id = m.from.id;
    if (id === 'hq') return 'var(--hq)';
    if (id === 'deputy') return '#f2efe6';
    const mem = this.sim.squad.byId.get(id);
    if (!mem) return 'var(--dim)';
    return mem.def.unit === 'g1' ? 'var(--g1)' : mem.def.unit === 'g2' ? 'var(--g2)' : mem.def.unit === 'ally' ? 'var(--ally)' : '#c8d0d4';
  }

  private onMsg(m: Msg) {
    if (!m.heard && m.channel === 'voice') return;
    const garbled = m.garble > 0.05;
    const text = garbled ? m.text.split(' ').map((w) => (Math.random() < m.garble ? '…' : w)).join(' ') : m.text;
    const el = document.createElement('div');
    el.className = `sub ${m.channel}${m.kind === 'chatter' ? ' chatter' : ''}${m.from.id === 'hq' ? ' hq' : ''}${garbled ? ' garbled' : ''}`;
    el.innerHTML = `<span class="who" style="color:${this.colorOf(m)}">${m.from.label}:</span>${escape(text)}`;
    $('subs').appendChild(el);
    this.subs.push({ el, until: performance.now() / 1000 + m.dur + 5 });
    while (this.subs.length > 4) { const s = this.subs.shift()!; s.el.remove(); }
    // звук и голос
    if (m.channel === 'radio') {
      this.sound.radioOpen();
      if (garbled) this.sound.radioGarble();
      const important = m.kind === 'ack' || m.kind === 'proposal' || m.kind === 'hq' || m.kind === 'warning' || m.kind === 'question' || m.prio >= 3;
      if (important || this.voices.backlog() < 2) {
        (m as any)._tts = true;
        this.voices.say({ text, voice: m.from.voice, radio: true, onEnd: () => this.sound.radioClose() });
      }
    } else {
      const d = m.pos ? Math.hypot(m.pos.x - this.sim.player.pos.x, m.pos.z - this.sim.player.pos.z) : 99;
      if (d < 9 || m.kind !== 'chatter') this.voices.say({ text, voice: m.from.voice, radio: false });
    }
    if (m.kind === 'proposal') this.showProposal();
  }

  private playerSub(text: string, via: 'radio' | 'voice') {
    const el = document.createElement('div');
    el.className = `sub player ${via}`;
    el.innerHTML = `<span class="who" style="color:var(--gold)">Вы${via === 'radio' ? ' (рация)' : ''}:</span>${escape(text)}`;
    $('subs').appendChild(el);
    this.subs.push({ el, until: performance.now() / 1000 + 6 });
    while (this.subs.length > 4) { const s = this.subs.shift()!; s.el.remove(); }
  }
  private systemSub(text: string) {
    const el = document.createElement('div');
    el.className = 'sub chatter';
    el.textContent = text;
    $('subs').appendChild(el);
    this.subs.push({ el, until: performance.now() / 1000 + 4 });
  }

  private showProposal() {
    const p = this.sim.squad.command.pendingProposal();
    const box = $('proposal');
    if (!p) { box.style.display = 'none'; return; }
    box.style.display = 'flex';
    (box.querySelector('.txt') as HTMLElement).textContent = p.short;
    $('pYes').textContent = `${p.yesLabel}${isTouch ? '' : ' (Y)'}`;
    $('pNo').textContent = `${p.noLabel}${isTouch ? '' : ' (N)'}`;
  }

  // ------------------------------------------------------------------ цикл

  private loop = () => {
    requestAnimationFrame(this.loop);
    if (this.contextLost) return;
    const now = performance.now();
    const raw = now - this.last;
    const dt = Math.min(0.1, raw / 1000);
    this.frameMs = this.frameMs * 0.95 + Math.min(raw, 200) * 0.05;
    this.last = now;
    const t = now / 1000;
    try {
      if (this.started && !this.paused) this.tick(dt, t);
      else this.idleCam(t);
      this.render(dt, t);
    } catch (e) {
      console.error(e);
    }
    this.adaptResolution(dt);
  };

  /** Динамическое разрешение: тяжело — снижаем, легко — возвращаем (не выше бюджета качества). */
  private adaptResolution(dt: number) {
    if (!this.started || this.paused || document.hidden) return;
    if (this.frameMs > 40) { this.slowT += dt; this.fastT = 0; }
    else if (this.frameMs < 22) { this.fastT += dt; this.slowT = 0; }
    else { this.slowT = 0; this.fastT = 0; }
    if (this.slowT > 2 && this.scale > 0.5) { this.scale = Math.max(0.5, this.scale * 0.85); this.slowT = 0; this.resize(); store.set('scale', this.scale.toFixed(2)); }
    if (this.fastT > 6 && this.scale < 1) { this.scale = Math.min(1, this.scale * 1.1); this.fastT = 0; this.resize(); store.set('scale', this.scale.toFixed(2)); }
  }

  private idleCam(t: number) {
    // фон за титульным экраном: медленный облёт площади
    const a = t * 0.04;
    this.camera.position.set(Math.cos(a) * 60, 22, 10 + Math.sin(a) * 40);
    this.camera.lookAt(0, 6, -20);
    if (this.actors) {
      this.actors.sync(4);
      this.actors.update(this.camera, 1, 0.016, t, false);
    }
  }

  private tick(dt: number, t: number) {
    const sim = this.sim;
    const p = sim.player;
    this.introT += dt;
    const intro = this.introT < 7.5;
    // движение командира
    let mx = this.move.x, my = this.move.y;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) my += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) my -= 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) mx -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) mx += 1;
    const ml = Math.hypot(mx, my);
    if (ml > 1) { mx /= ml; my /= ml; }
    if (intro || this.cmdOpen && !isTouch) { mx = 0; my = 0; }
    const run = this.running || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || (isTouch && ml > 0.96);
    const sp = run ? 4.3 : 1.75;
    const fx = Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    p.want.x = (fx * my + -fz * mx) * sp;
    p.want.z = (fz * my + fx * mx) * sp;
    p.yaw = this.yaw;
    p.faceYaw = this.yaw;
    sim.advance(dt);
    // события мира → звук
    for (const e of sim.drainEvents()) this.onEvent(e);
    // толпа — звук групп
    const alive = new Set<number>();
    for (const g of sim.crowd.groups) {
      const act = g.active();
      if (!act.length) continue;
      alive.add(g.id);
      this.sound.crowd(g.id, g.gc ?? g.centroid(), act.length, g.agit, sim.t);
    }
    this.sound.crowdGone(alive);
    if (sim.t > this.nextDistantSiren) { this.nextDistantSiren = sim.t + 50 + Math.random() * 70; this.sound.distantSiren(); }
    // свои шаги
    const step = 0.75;
    if (p.odo - this.lastOdo > step) { this.lastOdo = p.odo; this.sound.footstep(null, run ? 0.9 : 0.55, true); }
    this.bobPhase = (p.odo / step) * Math.PI;
    this.sound.setListener(p.pos.x, p.pos.z, this.yaw);
    // интерфейс
    this.updateHud(t);
    if (sim.director.ended && !$('debrief').classList.contains('show')) this.debrief();
  }

  private onEvent(e: { kind: string; pos: { x: number; z: number }; data?: any }) {
    const s = this.sound;
    switch (e.kind) {
      case 'throw': s.whoosh(e.pos); break;
      case 'impact': s.impact(e.pos, !!e.data?.shield, !!e.data?.ground); break;
      case 'lock': s.clank(e.pos); break;
      case 'whistle': s.whistle(e.pos); break;
      case 'siren': s.siren(e.pos, 8); break;
      case 'megaphone': s.megaphone(e.pos); break;
      case 'door': s.door(e.pos); break;
      case 'smoke': this.city.startSmoke(); break;
      case 'alarm': s.fireAlarm(e.pos, true); setTimeout(() => s.fireAlarm(e.pos, false), 200000); break;
      case 'force': s.impact(e.pos, true, false); break;
      case 'detain': s.whistle(e.pos); break;
      case 'march': s.bang({ x: e.pos.x + 20, z: e.pos.z + 10 }); break;
    }
  }

  private updateHud(t: number) {
    const sim = this.sim;
    // задача штаба
    const obj = sim.director.objectiveText;
    if (obj !== this.lastObjective) { this.lastObjective = obj; this.objT = t; $('objective').innerHTML = `<b>Задача</b>${escape(obj)}`; }
    $('objective').style.opacity = t - this.objT < 12 || this.cmdOpen || this.vm.tabletOpen ? '1' : '0.25';
    const mins = 18 * 60 + 40 + Math.floor(sim.t / 60);
    $('clock').textContent = `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
    // субтитры
    const nowS = performance.now() / 1000;
    for (const s of this.subs) if (nowS > s.until) s.el.classList.add('fade');
    this.subs = this.subs.filter((s) => { if (nowS > s.until + 1) { s.el.remove(); return false; } return true; });
    // предложение
    this.showProposal();
    if (this.cmdOpen && t - this.chipsT > 1.5) { this.chipsT = t; this.refreshChips(); }
    // метка взгляда
    $('gazeTag').textContent = this.cmdOpen ? (this.gazeFrozen.label ? `↳ ${this.gazeFrozen.label}` : '') : '';
    // на кого смотрим
    const tag = $('lookTag');
    if (this.lookTarget && !this.cmdOpen) {
      const lt = this.lookTarget;
      if (lt.faction === 'squad' || lt.faction === 'ally') {
        const m = lt as Member;
        const st: string[] = [m.post ? describePost(m.post, m.obj) : 'ждёт'];
        if (m.fatigue > 0.55) st.push('устал'); if (m.injury > 0.2) st.push('ранен'); if (m.stress > 0.7) st.push('на нервах');
        tag.innerHTML = `${m.def.rankShort} ${m.def.surname} «${m.def.radioName}»<small>${st.filter(Boolean).join(' • ')}${isTouch ? '' : ' • E — поговорить'}</small>`;
      } else tag.innerHTML = `гражданский<small>${isTouch ? 'тап — «проходите»' : 'E — «проходите»'}</small>`;
      tag.classList.add('on');
    } else { tag.textContent = ''; tag.classList.remove('on'); }
  }

  private render(dt: number, t: number) {
    const sim = this.sim;
    const p = sim.player;
    const alpha = sim.alpha();
    if (this.started) {
      const px = p.prev.x + (p.pos.x - p.prev.x) * alpha, pz = p.prev.z + (p.pos.z - p.prev.z) * alpha;
      const spd = Math.hypot(p.vel.x, p.vel.z);
      const bobA = Math.min(1, spd / 2) * 0.028;
      const eye = 1.68 + Math.sin(this.bobPhase * 2) * bobA;
      const fp = new THREE.Vector3(px + Math.cos(this.bobPhase) * bobA * 0.4, eye, pz);
      const dir = new THREE.Vector3(Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
      if (this.introT < 7.5) {
        // вступление: облёт командира и отряда, затем — в глаза
        const k = this.introT / 7.5;
        const ang = this.yaw + Math.PI * (1.15 - k * 1.0);
        const r = 4.2 - k * 1.5;
        const ip = new THREE.Vector3(px + Math.sin(ang) * r, 1.55 + Math.sin(k * Math.PI) * 0.5, pz - Math.cos(ang) * r);
        const s = k < 0.75 ? 0 : (k - 0.75) / 0.25;
        const e2 = s * s * (3 - 2 * s);
        this.camera.position.lerpVectors(ip, fp, e2);
        const look = new THREE.Vector3(px, 1.45, pz).lerp(fp.clone().add(dir), e2);
        this.camera.lookAt(look);
      } else if (this.thirdPerson) {
        const back = new THREE.Vector3(px - Math.sin(this.yaw) * 3.2, 2.3, pz + Math.cos(this.yaw) * 3.2);
        if (!sim.world.free(back.x, back.z)) back.set(px - Math.sin(this.yaw) * 1.2, 2.1, pz + Math.cos(this.yaw) * 1.2);
        this.camera.position.copy(back);
        this.camera.lookAt(px + dir.x * 4, 1.4 + dir.y * 4, pz + dir.z * 4);
      } else {
        this.camera.position.copy(fp);
        this.camera.lookAt(fp.clone().add(dir));
      }
      this.computeGaze();
      // тень следует за командиром
      this.sun.target.position.set(px, 0, pz);
      this.sun.position.set(px - 0.82 * 80, 0.16 * 80 + 5, pz + 0.42 * 80);
      const fpView = this.introT >= 7.5 && !this.thirdPerson;
      this.actors.sync(6);
      this.actors.update(this.camera, alpha, dt, t, fpView);
      this.city.update(t, dt, sim, this.camera.position);
      this.vm.update(t, dt, this.bobPhase, 0, sim, this.pitch);
    }
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    if (this.started && this.introT >= 7.5 && !this.thirdPerson) {
      this.renderer.clearDepth();
      this.renderer.render(this.vm.scene, this.vm.camera);
    }
  }

  /** Точка на земле, куда смотрит командир (с учётом стен). */
  private computeGaze() {
    const sim = this.sim;
    const o = this.camera.position;
    const d = new THREE.Vector3();
    this.camera.getWorldDirection(d);
    let hit: { x: number; z: number } | null = null;
    for (let s = 0.5; s < 160; s += 0.5) {
      const x = o.x + d.x * s, y = o.y + d.y * s, z = o.z + d.z * s;
      if (y <= 0) { hit = { x, z }; break; }
      const k = sim.world.idx(x, z);
      if (sim.world.solid[k] === 1 && y < sim.world.height[k]) { hit = { x: x - d.x * 0.6, z: z - d.z * 0.6 }; break; }
    }
    this.gaze = gazeInfo(sim, hit);
    // на кого смотрим вблизи
    let best: Member | Civilian | null = null, bd = 0.12;
    for (const a of sim.agents) {
      if (a === sim.player || a.ghost) continue;
      const dx = a.pos.x - o.x, dz = a.pos.z - o.z;
      const dd = Math.hypot(dx, dz);
      if (dd > 6 || dd < 0.4) continue;
      const ang = Math.abs(Math.atan2(dx * d.z - dz * d.x, dx * d.x + dz * d.z));
      const score = ang;
      if (score < bd) { bd = score; best = a as any; }
    }
    this.lookTarget = best;
  }

  private debrief() {
    const s = this.sim.stats, c = this.sim.squad.command, cr = this.sim.crowd;
    this.sim.paused = true;
    document.exitPointerLock?.();
    const evac = cr.residentsOut, trapped = s.residentsTrapped;
    let score = 0;
    if (s.reachedAdmin === 0) score += 3; else if (s.reachedAdmin < 6) score += 1;
    if (s.breaches < 5) score += 1;
    if (trapped === 0 && evac > 0) score += 2; else if (trapped < 5) score += 1;
    if (s.squadInjuries === 0) score += 1;
    if (s.forceIncidents === 0) score += 1;
    if (s.detained > 0) score += 1;
    const grade = score >= 8 ? 'ОТЛИЧНО' : score >= 6 ? 'ХОРОШО' : score >= 4 ? 'УДОВЛЕТВОРИТЕЛЬНО' : 'НЕУДОВЛЕТВОРИТЕЛЬНО';
    const style = s.orders <= 6 ? 'Командовали намерением: коротко и по делу, отряд работал сам.' : s.orders <= 14 ? 'Управление плотное, но отряд сохранял самостоятельность.' : 'Много приказов: возможно, вы управляли там, где отряд справился бы сам.';
    $('debriefCard').innerHTML = `
      <h2>Итоги смены • отряд «Гранит»</h2>
      <div class="grade">${grade}</div>
      <p>${style}</p>
      <table>
        <tr><td>Дом Администрации</td><td>${s.reachedAdmin === 0 ? 'удержан' : `прорвались к входу: ${s.reachedAdmin}`}</td></tr>
        <tr><td>Прорывов через заслоны</td><td>${s.breaches}</td></tr>
        <tr><td>Эвакуировано жильцов дома №12</td><td>${evac}${trapped ? ` (остались внутри: ${trapped})` : ''}</td></tr>
        <tr><td>Задержано организаторов</td><td>${s.detained}</td></tr>
        <tr><td>Пострадавших в отряде</td><td>${s.squadInjuries}</td></tr>
        <tr><td>Срывов с применением силы</td><td>${s.forceIncidents}</td></tr>
        <tr><td>Ваших приказов</td><td>${s.orders}</td></tr>
        <tr><td>Самостоятельных решений заместителя</td><td>${c.initiativeActs}</td></tr>
        <tr><td>Предложений принято / отклонено</td><td>${c.proposalsAccepted} / ${c.proposalsRejected}</td></tr>
      </table>
      <div class="row"><button class="btn gold on" id="againBtn">Новая смена</button><button class="btn on" id="contBtn">Остаться на площади</button></div>`;
    $('debrief').classList.add('show');
    $('againBtn').addEventListener('click', () => location.reload());
    $('contBtn').addEventListener('click', () => { $('debrief').classList.remove('show'); this.sim.paused = false; this.sim.director.ended = false; this.sim.director.phase = 'calming'; });
  }
}

function escape(s: string) { return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!)); }

// ------------------------------------------------------------------ запуск

/** Экран ошибки графики с понятными шагами и кнопкой перезапуска. */
function showFatal(text: string, withButton: boolean, details = '') {
  const el = $('loading');
  el.style.display = 'flex';
  el.innerHTML = `<div style="color:#e9c7bf;max-width:min(640px,88vw);text-align:center;letter-spacing:.02em;line-height:1.5;font-size:15px">${text}${details ? `<div style="color:#8e9aa0;font-size:12px;margin-top:10px">${details}</div>` : ''}${withButton ? '<div style="margin-top:16px"><button class="btn gold on" id="restartBtn">Перезапустить игру</button></div>' : ''}</div>`;
  if (withButton) $('restartBtn').addEventListener('click', () => { store.set('running', '0'); const n = native() as any; if (n?.restartApp) n.restartApp(); else location.reload(); });
}
function hideFatal() { $('loading').style.display = 'none'; }

// отмечаем нормальный уход из игры (сворачивание, выход), чтобы отличать от сбоя
document.addEventListener('visibilitychange', () => { if (document.hidden) store.set('running', '0'); else if ((window as any).__game?.started) store.set('running', '1'); });
window.addEventListener('pagehide', () => store.set('running', '0'));

(async () => {
  const bar = $('loadbar');
  const probe = probeGL();
  if (crashedLastTime) store.set('running', '0');
  const attempt = async (n: number): Promise<void> => {
    try {
      const g = new Game();
      (window as any).__game = g;
      await g.load((f) => { bar.style.width = `${Math.round(f * 100)}%`; });
      $('loading').style.display = 'none';
      if (crashedLastTime) {
        const note = document.createElement('p');
        note.style.cssText = 'color:#e6c27a;font-size:13px';
        note.textContent = 'Прошлый запуск оборвался из-за перегрузки графики — включён щадящий режим. Качество можно поднять в меню.';
        document.querySelector('#title .card')?.appendChild(note);
      }
    } catch (e) {
      console.error(e);
      // старый контекст мог ещё не освободиться — пробуем ещё раз
      if (n < 2) { await new Promise((r) => setTimeout(r, 1200)); return attempt(n + 1); }
      const why = !probe.webgl2
        ? (probe.webgl1
          ? 'Ваш системный WebView не даёт WebGL2 (есть только WebGL1). Обновите «Android System WebView» и «Chrome» в Google Play.'
          : 'Системный WebView сейчас не даёт доступ к 3D-графике.')
        : 'Не удалось создать 3D-контекст.';
      showFatal(`${why}<br><br>Если до этого был белый экран или сбой графики — полностью закройте игру (смахните из списка недавних приложений) и откройте снова: Android блокирует 3D до перезапуска приложения. Щадящая графика уже включена.`, true,
        `${String((e as Error)?.message ?? e)} • WebGL2: ${probe.webgl2 ? 'да' : 'нет'} • WebGL1: ${probe.webgl1 ? 'да' : 'нет'}${probe.gpu ? ' • ' + probe.gpu : ''}`);
      store.set('quality', 'low');
    }
  };
  await attempt(0);
  void BUILDINGS; void LOW_OBSTACLES;
})();
