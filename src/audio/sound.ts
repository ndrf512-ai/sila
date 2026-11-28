// Процедурный звук на Web Audio: эфир рации, шаги, город, толпа (гул и скандирование),
// сирены, удары о щиты, мегафон, свисток, тревога, двигатель автобуса.
// Никаких файлов: всё синтезируется — APK лёгкий, звук живой и разный.

type V3 = { x: number; z: number };

export class Sound {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private amb!: GainNode;
  private noiseBuf!: AudioBuffer;
  private brownBuf!: AudioBuffer;
  private crowdVoices = new Map<number, { src: AudioBufferSourceNode; g: GainNode; chant: GainNode; pan: PannerNode; f1: BiquadFilterNode; phase: number }>();
  private radioHiss: GainNode | null = null;
  private listener = { x: 0, z: 0, yaw: 0 };
  private busEngine: { g: GainNode; pan: PannerNode } | null = null;
  private alarm: { g: GainNode; pan: PannerNode; osc: OscillatorNode } | null = null;
  enabled = true;
  volume = 0.9;

  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = (window.AudioContext || (window as any).webkitAudioContext) as typeof AudioContext;
    const ctx = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 4;
    this.master = ctx.createGain(); this.master.gain.value = this.volume;
    this.master.connect(comp).connect(ctx.destination);
    this.sfx = ctx.createGain(); this.sfx.connect(this.master);
    this.amb = ctx.createGain(); this.amb.gain.value = 0.9; this.amb.connect(this.master);
    // буферы шума
    const n = ctx.sampleRate * 2;
    this.noiseBuf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    this.brownBuf = ctx.createBuffer(1, n, ctx.sampleRate);
    const b = this.brownBuf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < n; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; b[i] = last * 3.5; }
    this.city();
  }

  suspend(on: boolean) { if (!this.ctx) return; if (on) this.ctx.suspend(); else this.ctx.resume(); }
  setVolume(v: number) { this.volume = v; if (this.master) this.master.gain.value = v; }

  private noise(loop = true, brown = false) {
    const s = this.ctx!.createBufferSource();
    s.buffer = brown ? this.brownBuf : this.noiseBuf;
    s.loop = loop;
    return s;
  }

  private panner(p: V3, ref = 4, max = 120) {
    const pn = this.ctx!.createPanner();
    pn.panningModel = 'equalpower';
    pn.distanceModel = 'inverse';
    pn.refDistance = ref;
    pn.maxDistance = max;
    pn.rolloffFactor = 1.1;
    this.setPos(pn, p);
    return pn;
  }
  private setPos(pn: PannerNode, p: V3) {
    const t = this.ctx!.currentTime;
    if (pn.positionX) { pn.positionX.setTargetAtTime(p.x, t, 0.05); pn.positionY.setTargetAtTime(1.5, t, 0.05); pn.positionZ.setTargetAtTime(p.z, t, 0.05); }
    else (pn as any).setPosition(p.x, 1.5, p.z);
  }

  setListener(x: number, z: number, yaw: number) {
    if (!this.ctx) return;
    this.listener = { x, z, yaw };
    const L = this.ctx.listener;
    const fx = Math.sin(yaw), fz = -Math.cos(yaw);
    const t = this.ctx.currentTime;
    if (L.positionX) {
      L.positionX.setTargetAtTime(x, t, 0.02); L.positionY.setTargetAtTime(1.7, t, 0.02); L.positionZ.setTargetAtTime(z, t, 0.02);
      L.forwardX.setTargetAtTime(fx, t, 0.02); L.forwardY.setTargetAtTime(0, t, 0.02); L.forwardZ.setTargetAtTime(fz, t, 0.02);
      L.upX.value = 0; L.upY.value = 1; L.upZ.value = 0;
    } else {
      (L as any).setPosition(x, 1.7, z);
      (L as any).setOrientation(fx, 0, fz, 0, 1, 0);
    }
  }

  // ------------------------------------------------------------------ фон города

  private city() {
    const ctx = this.ctx!;
    // низкий гул
    const s = this.noise(true, true);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 320;
    const g = ctx.createGain(); g.gain.value = 0.11;
    s.connect(lp).connect(g).connect(this.amb); s.start();
    // ветер с порывами
    const w = this.noise();
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 500; bp.Q.value = 0.6;
    const wg = ctx.createGain(); wg.gain.value = 0.015;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
    const lfoG = ctx.createGain(); lfoG.gain.value = 0.012;
    lfo.connect(lfoG).connect(wg.gain);
    const lfo2 = ctx.createOscillator(); lfo2.frequency.value = 0.11;
    const lfo2G = ctx.createGain(); lfo2G.gain.value = 250;
    lfo2.connect(lfo2G).connect(bp.frequency);
    w.connect(bp).connect(wg).connect(this.amb); w.start(); lfo.start(); lfo2.start();
    // далёкий транспорт: накаты
    const tr = this.noise(true, true);
    const tlp = ctx.createBiquadFilter(); tlp.type = 'lowpass'; tlp.frequency.value = 700;
    const tg = ctx.createGain(); tg.gain.value = 0.0;
    const tl = ctx.createOscillator(); tl.frequency.value = 0.045;
    const tlg = ctx.createGain(); tlg.gain.value = 0.05;
    const off = ctx.createConstantSource(); off.offset.value = 0.045;
    tl.connect(tlg).connect(tg.gain); off.connect(tg.gain);
    tr.connect(tlp).connect(tg).connect(this.amb); tr.start(); tl.start(); off.start();
  }

  /** Двигатель автобуса на холостых. */
  bus(p: V3) {
    if (!this.ctx || this.busEngine) return;
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 34;
    const o2 = ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = 68.5;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 180;
    const g = ctx.createGain(); g.gain.value = 0.16;
    const g2 = ctx.createGain(); g2.gain.value = 0.05;
    const pan = this.panner(p, 3, 60);
    o.connect(lp); o2.connect(g2).connect(lp); lp.connect(g).connect(pan).connect(this.amb);
    o.start(); o2.start();
    this.busEngine = { g, pan };
  }

  // ------------------------------------------------------------------ толпа

  crowd(id: number, p: V3, size: number, agit: number, t: number) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    let v = this.crowdVoices.get(id);
    if (!v) {
      const src = this.noise();
      const f1 = ctx.createBiquadFilter(); f1.type = 'bandpass'; f1.frequency.value = 520; f1.Q.value = 1.4;
      const f2 = ctx.createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = 1500; f2.Q.value = 2.2;
      const g = ctx.createGain(); g.gain.value = 0;
      const chant = ctx.createGain(); chant.gain.value = 0;
      const pan = this.panner(p, 6, 160);
      const mix = ctx.createGain(); mix.gain.value = 1;
      src.connect(f1).connect(g); src.connect(f2).connect(chant);
      g.connect(mix); chant.connect(mix); mix.connect(pan).connect(this.amb);
      src.start();
      v = { src, g, chant, pan, f1, phase: Math.random() };
      this.crowdVoices.set(id, v);
    }
    this.setPos(v.pan, p);
    const now = ctx.currentTime;
    const base = Math.min(0.55, 0.05 + Math.sqrt(size) * 0.045) * (0.5 + agit * 0.8);
    v.g.gain.setTargetAtTime(size > 0 ? base : 0, now, 0.3);
    // скандирование: 4 слога и пауза; громче, когда заведены
    const bpm = 1.9 + agit * 0.6;
    const ph = (t * bpm / 4 + v.phase) % 1;
    const syl = ph < 0.64 ? Math.max(0, Math.sin(((ph % 0.16) / 0.16) * Math.PI)) : 0;
    v.chant.gain.setTargetAtTime(size > 6 && agit > 0.3 ? syl * base * 1.6 : 0, now, 0.025);
    v.f1.frequency.setTargetAtTime(480 + syl * 180, now, 0.03);
  }
  crowdGone(alive: Set<number>) {
    for (const [id, v] of this.crowdVoices) if (!alive.has(id)) { v.g.gain.setTargetAtTime(0, this.ctx!.currentTime, 0.5); v.chant.gain.setTargetAtTime(0, this.ctx!.currentTime, 0.5); if ((v as any).dead === undefined) (v as any).dead = this.ctx!.currentTime; else if (this.ctx!.currentTime - (v as any).dead > 3) { v.src.stop(); this.crowdVoices.delete(id); } }
  }

  // ------------------------------------------------------------------ эффекты

  private burst(p: V3 | null, dur: number, f: number, q: number, gain: number, type: BiquadFilterType = 'bandpass', ref = 3) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const s = this.noise(false);
    const flt = ctx.createBiquadFilter(); flt.type = type; flt.frequency.value = f; flt.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    s.connect(flt).connect(g);
    if (p) g.connect(this.panner(p, ref)).connect(this.sfx); else g.connect(this.sfx);
    s.start(t, Math.random()); s.stop(t + dur + 0.05);
  }
  private tone(p: V3 | null, freq: number, dur: number, gain: number, type: OscillatorType = 'sine', slide = 0) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    o.connect(g);
    if (p) g.connect(this.panner(p)).connect(this.sfx); else g.connect(this.sfx);
    o.start(t); o.stop(t + dur + 0.05);
  }

  footstep(p: V3 | null, strength: number, own = false) {
    if (!this.ctx) return;
    const g = own ? 0.18 * strength : 0.22 * strength;
    this.burst(p, 0.09 + strength * 0.05, 300 + Math.random() * 160, 1.1, g, 'lowpass', 2);
    this.burst(p, 0.03, 2400 + Math.random() * 1500, 2, g * 0.25, 'bandpass', 2);
  }

  radioOpen() {
    if (!this.ctx) return;
    this.burst(null, 0.11, 2400, 1.2, 0.22, 'bandpass');
    this.tone(null, 1450, 0.03, 0.05, 'square');
    if (!this.radioHiss) {
      const ctx = this.ctx;
      const s = this.noise();
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2800; bp.Q.value = 0.7;
      const g = ctx.createGain(); g.gain.value = 0;
      s.connect(bp).connect(g).connect(this.sfx); s.start();
      this.radioHiss = g;
    }
    this.radioHiss.gain.setTargetAtTime(0.018, this.ctx.currentTime, 0.02);
  }
  radioClose() {
    if (!this.ctx) return;
    this.burst(null, 0.16, 2000, 0.8, 0.2, 'bandpass');
    this.tone(null, 1180, 0.05, 0.03, 'square');
    this.radioHiss?.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
  }
  radioGarble() { this.burst(null, 0.35, 1800, 0.5, 0.12, 'bandpass'); }
  ptt(on: boolean) { this.tone(null, on ? 900 : 700, 0.04, 0.06, 'square'); this.burst(null, 0.05, 3000, 2, 0.06); }

  impact(p: V3, shield: boolean, ground: boolean) {
    if (shield) { this.burst(p, 0.12, 900, 1.5, 0.6, 'bandpass', 4); this.tone(p, 220, 0.12, 0.25, 'triangle', 0.7); }
    else if (ground) { for (let i = 0; i < 4; i++) setTimeout(() => this.burst(p, 0.08, 4200 + Math.random() * 2500, 3, 0.25, 'bandpass', 4), i * 22); }
    else this.burst(p, 0.1, 600, 1, 0.4, 'lowpass', 4);
  }
  whoosh(p: V3) { this.burst(p, 0.25, 1200, 0.7, 0.07, 'bandpass', 3); }
  clank(p: V3) { this.tone(p, 340, 0.4, 0.3, 'square', 0.6); this.burst(p, 0.15, 2600, 3, 0.3, 'bandpass'); }
  whistle(p: V3) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); o.frequency.value = 2950;
    const tr = ctx.createOscillator(); tr.frequency.value = 28;
    const trg = ctx.createGain(); trg.gain.value = 120;
    tr.connect(trg).connect(o.frequency);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.18, t + 0.03); g.gain.setValueAtTime(0.18, t + 0.5); g.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
    o.connect(g).connect(this.panner(p, 6)).connect(this.sfx);
    o.start(t); tr.start(t); o.stop(t + 0.75); tr.stop(t + 0.75);
  }
  siren(p: V3, dur = 6) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.5;
    const lg = ctx.createGain(); lg.gain.value = 380;
    lfo.connect(lg).connect(o.frequency); o.frequency.value = 950;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.09, t + 1); g.gain.setValueAtTime(0.09, t + dur - 1.5); g.gain.linearRampToValueAtTime(0.0001, t + dur);
    o.connect(lp).connect(g).connect(this.panner(p, 20, 400)).connect(this.sfx);
    o.start(t); lfo.start(t); o.stop(t + dur); lfo.stop(t + dur);
  }
  distantSiren() {
    const a = Math.random() * Math.PI * 2;
    this.siren({ x: this.listener.x + Math.cos(a) * 260, z: this.listener.z + Math.sin(a) * 260 }, 7 + Math.random() * 5);
  }
  bang(p: V3) { this.burst(p, 0.4, 180, 0.7, 0.8, 'lowpass', 10); this.burst(p, 0.12, 1800, 0.6, 0.4, 'bandpass', 10); }
  /** Мегафон: «речь» из пилы через форманты, слоговой ритм. */
  megaphone(p: V3, dur = 2.6) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 150 + Math.random() * 40;
    const f1 = ctx.createBiquadFilter(); f1.type = 'bandpass'; f1.frequency.value = 700; f1.Q.value = 4;
    const f2 = ctx.createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = 1700; f2.Q.value = 5;
    const dist = ctx.createWaveShaper();
    const curve = new Float32Array(256); for (let i = 0; i < 256; i++) { const x = i / 128 - 1; curve[i] = Math.tanh(x * 4); }
    dist.curve = curve;
    const g = ctx.createGain(); g.gain.value = 0;
    const out = ctx.createGain(); out.gain.value = 0.22;
    o.connect(f1); o.connect(f2); f1.connect(g); f2.connect(g); g.connect(dist).connect(out).connect(this.panner(p, 8)).connect(this.sfx);
    for (let s = 0; s < dur; s += 0.18) {
      const on = Math.random() < 0.82;
      g.gain.setTargetAtTime(on ? 0.9 : 0.0, t + s, 0.02);
      f1.frequency.setTargetAtTime(500 + Math.random() * 500, t + s, 0.03);
      o.frequency.setTargetAtTime(140 + Math.random() * 70, t + s, 0.05);
    }
    g.gain.setTargetAtTime(0, t + dur, 0.05);
    o.start(t); o.stop(t + dur + 0.3);
  }
  door(p: V3) { this.tone(p, 120, 0.25, 0.2, 'triangle', 0.8); this.burst(p, 0.2, 400, 1, 0.2, 'lowpass'); }
  fireAlarm(p: V3, on: boolean) {
    if (!this.ctx) return;
    if (on && !this.alarm) {
      const ctx = this.ctx;
      const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = 880;
      const g = ctx.createGain(); g.gain.value = 0;
      const pan = this.panner(p, 5, 120);
      const lfo = ctx.createOscillator(); lfo.type = 'square'; lfo.frequency.value = 1.6;
      const lg = ctx.createGain(); lg.gain.value = 0.05;
      lfo.connect(lg).connect(g.gain);
      o.connect(g).connect(pan).connect(this.sfx);
      o.start(); lfo.start();
      this.alarm = { g, pan, osc: o };
    } else if (!on && this.alarm) { this.alarm.osc.stop(); this.alarm = null; }
  }
}
