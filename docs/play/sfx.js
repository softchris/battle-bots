// n8n Battle Bots: sound for the 3D arena.
// Every sound is synthesised with the Web Audio API (oscillators, filtered noise, envelopes), so there are
// no audio files to load or license. Browsers only allow sound after a click or key press: call unlock() then.
//
//   const sfx = new Sfx();  sfx.unlock();  sfx.setEnabled(true)
//   sfx.play('clang', { pan: -0.4 })   // one-shot sounds, see the methods below
//   sfx.crowd(level)                    // the crowd bed, 0 (murmur) to 1 (on its feet); call every frame

// One audio context for the whole game: browsers only let it play after a click or key press, so the page
// unlocks it on the first one (unlockAudio), and everything made later (the 3D arena, the menu music) shares it.
let shared = null;
export function audioContext() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!shared && AC) shared = new AC();
  return shared;
}
export function unlockAudio() { const c = audioContext(); if (c && c.state !== 'running') c.resume().catch(() => {}); return c; }

export class Sfx {
  // pass an OfflineAudioContext to render sound to a buffer instead of the speakers (set .when before each call)
  constructor(ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ok = !!(ctx || AC);
    this.offline = !!ctx;
    this.enabled = true;
    this.muffle = 0;
    if (!this.ok) return;
    const c = (this.ctx = ctx || audioContext());
    this.master = c.createGain(); this.master.gain.value = 1.3;
    // slow motion muffles everything through this filter
    // the highest frequency this device can play: half its sample rate (only 8 kHz on a Bluetooth headset in call mode)
    this.top = c.sampleRate / 2 * 0.95;
    this.tone = c.createBiquadFilter(); this.tone.type = 'lowpass'; this.tone.frequency.value = this.top;
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -16; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
    this.master.connect(this.tone).connect(comp).connect(c.destination);
    // two seconds of white noise, reused by every noisy sound
    const n = c.sampleRate * 2, buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;
    this.last = {};
  }

  unlock() { if (this.ok && this.ctx.state !== 'running') this.ctx.resume().then(() => this.startCrowd()).catch(() => {}); else this.startCrowd(); }
  setEnabled(on) { this.enabled = on; if (this.ok) this.master.gain.setTargetAtTime(on ? 1.3 * (this.vol ?? 1) : 0, this.now(), 0.05); }
  setVolume(v) { this.vol = v; if (this.ok && this.enabled) this.master.gain.setTargetAtTime(1.3 * v, this.now(), 0.05); }
  get live() { return this.ok && this.enabled && (this.offline || this.ctx.state === 'running'); }
  now() { return this.when ?? this.ctx.currentTime; }

  // slow motion: 0 = normal, 1 = deep and muffled
  setSlow(k) {
    if (!this.ok) return;
    if (Math.abs(k - this.muffle) < 0.01) return; // called every frame: only touch the filter when slow motion changes
    this.muffle = k;
    this.tone.frequency.setTargetAtTime(Math.min(this.top, 18000 - k * 16800), this.now(), 0.08);
  }

  play(name, o = {}) {
    if (!this.live || !this[name]) return;
    // don't stack the same sound many times in the same instant
    const now = this.now(), gap = o.gap ?? 0.03;
    if (this.last[name] && now - this.last[name] < gap) return;
    this.last[name] = now;
    try { this[name](o); } catch (e) { /* a sound must never break the game */ }
  }

  // ---- building blocks ----------------------------------------------------------------------
  out(pan = 0, gain = 1) {
    const c = this.ctx, g = c.createGain(); g.gain.value = gain;
    if (c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan)); g.connect(p).connect(this.master); }
    else g.connect(this.master);
    return g;
  }
  env(node, t, a, peak, d, sustain = 0, r = 0) {
    const g = node.gain; g.cancelScheduledValues(t); g.setValueAtTime(0.0001, t);
    g.linearRampToValueAtTime(peak, t + a);
    if (r) { g.setTargetAtTime(sustain * peak, t + a, d / 3); g.setTargetAtTime(0.0001, t + a + d, r / 4); }
    else g.exponentialRampToValueAtTime(0.0001, t + a + d);
  }
  noise(t, dur, dest, rate = 1) {
    const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true; s.playbackRate.value = rate;
    s.connect(dest); s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.05); return s;
  }
  filt(type, f, q = 1) { const b = this.ctx.createBiquadFilter(); b.type = type; b.frequency.value = Math.min(f, this.top); b.Q.value = q; return b; }
  osc(type, f, t, dur, dest) { const o = this.ctx.createOscillator(); o.type = type; o.frequency.value = Math.min(f, this.top); o.connect(dest); o.start(t); o.stop(t + dur + 0.05); return o; }
  shaper(amount = 20) {
    const s = this.ctx.createWaveShaper(), n = 1024, curve = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(x * amount) / Math.tanh(amount); }
    s.curve = curve; return s;
  }
  thump(t, f0, f1, dur, gain, pan) {
    const g = this.ctx.createGain(); g.connect(this.out(pan, gain));
    const o = this.osc('sine', f0, t, dur, g); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    this.env(g, t, 0.003, 1, dur);
  }

  // ---- movement ------------------------------------------------------------------------------
  // one heavy metal footstep with a servo whine
  step({ pan = 0, heavy = 1 } = {}) {
    const c = this.ctx, t = this.now();
    this.thump(t, 95, 38, 0.16, 0.55 * heavy, pan);
    const g = c.createGain(), bp = this.filt('bandpass', 1200, 6); g.connect(this.out(pan, 0.05)); bp.connect(g);
    this.noise(t, 0.06, bp); this.env(g, t, 0.002, 1, 0.06);
    const w = c.createGain(), lp = this.filt('lowpass', 2200); w.connect(this.out(pan, 0.05)); lp.connect(w);
    const o = this.osc('sawtooth', 320, t, 0.22, lp); o.frequency.linearRampToValueAtTime(460, t + 0.18);
    this.env(w, t, 0.02, 1, 0.2);
  }
  // a frozen bot strains against the ice
  creak({ pan = 0 } = {}) {
    const c = this.ctx, t = this.now(), g = c.createGain(), bp = this.filt('bandpass', 700, 8);
    g.connect(this.out(pan, 0.25)); bp.connect(g);
    const o = this.osc('sawtooth', 70, t, 0.6, bp); o.frequency.linearRampToValueAtTime(55, t + 0.6);
    this.env(g, t, 0.05, 1, 0.55);
    this.crackle(t, 0.5, pan, 0.12, 4000);
  }
  crackle(t, dur, pan, gain, f = 3000) {
    const c = this.ctx;
    for (let k = 0; k < Math.round(dur * 30); k++) {
      const tt = t + Math.random() * dur, g = c.createGain(), hp = this.filt('bandpass', f * (0.6 + Math.random()), 3);
      g.connect(this.out(pan, gain * Math.random())); hp.connect(g); this.noise(tt, 0.02, hp); this.env(g, tt, 0.001, 1, 0.02);
    }
  }

  // ---- weapons -------------------------------------------------------------------------------
  whoosh({ pan = 0, big = 1 } = {}) {
    const c = this.ctx, t = this.now(), g = c.createGain(), bp = this.filt('bandpass', 400, 2.5);
    g.connect(this.out(pan, 0.55 * big)); bp.connect(g); this.noise(t, 0.32, bp);
    bp.frequency.exponentialRampToValueAtTime(2600, t + 0.16); bp.frequency.exponentialRampToValueAtTime(700, t + 0.3);
    this.env(g, t, 0.06, 1, 0.26);
  }
  // metal on metal: inharmonic partials and a crunch
  clang({ pan = 0, gain = 1, soft = 0 } = {}) {
    const c = this.ctx, t = this.now();
    for (const [f, a, d] of [[523, 1, 0.9], [1372, 0.6, 0.55], [2461, 0.4, 0.35], [3907, 0.25, 0.22], [187, 0.5, 0.3]]) {
      const g = c.createGain(); g.connect(this.out(pan, 0.12 * a * gain * (1 - soft * 0.5)));
      this.osc('sine', f * (0.97 + Math.random() * 0.06), t, d, g); this.env(g, t, 0.001, 1, d * (1 - soft * 0.5));
    }
    const g = c.createGain(), hp = this.filt('highpass', 1800); g.connect(this.out(pan, 0.35 * gain)); hp.connect(g);
    this.noise(t, 0.12, hp); this.env(g, t, 0.001, 1, 0.12);
    this.thump(t, 140, 50, 0.2, 0.5 * gain, pan);
  }
  flame({ pan = 0, dur = 0.65 } = {}) {
    const c = this.ctx, t = this.now();
    const g = c.createGain(), lp = this.filt('lowpass', 900, 0.7), sh = this.shaper(3);
    g.connect(this.out(pan, 0.5)); sh.connect(g); lp.connect(sh);
    this.noise(t, dur + 0.3, lp, 0.6);
    lp.frequency.setValueAtTime(400, t); lp.frequency.linearRampToValueAtTime(1500, t + 0.1); lp.frequency.linearRampToValueAtTime(700, t + dur + 0.25);
    this.env(g, t, 0.05, 1, dur, 0.8, 0.3);
    this.crackle(t + 0.05, dur, pan, 0.18, 2200);
  }
  sizzle({ pan = 0 } = {}) { this.crackle(this.now(), 0.4, pan, 0.16, 3500); }
  frost({ pan = 0 } = {}) {
    const c = this.ctx, t = this.now(), g = c.createGain(), hp = this.filt('highpass', 3500);
    g.connect(this.out(pan, 0.3)); hp.connect(g); this.noise(t, 0.45, hp);
    hp.frequency.linearRampToValueAtTime(6000, t + 0.4); this.env(g, t, 0.03, 1, 0.42);
    for (let k = 0; k < 8; k++) { const tt = t + k * 0.045, s = c.createGain(); s.connect(this.out(pan, 0.05)); this.osc('sine', 2800 + Math.random() * 3000, tt, 0.12, s); this.env(s, tt, 0.002, 1, 0.12); }
  }
  shatter({ pan = 0 } = {}) {
    const c = this.ctx, t = this.now();
    this.crackle(t, 0.25, pan, 0.35, 5000);
    for (let k = 0; k < 10; k++) { const tt = t + Math.random() * 0.2, s = c.createGain(); s.connect(this.out(pan, 0.06)); this.osc('triangle', 2000 + Math.random() * 4000, tt, 0.3, s); this.env(s, tt, 0.002, 1, 0.3); }
    this.thump(t, 200, 80, 0.15, 0.3, pan);
  }
  laser({ pan = 0 } = {}) {
    const c = this.ctx, t = this.now(), g = c.createGain(), lp = this.filt('lowpass', 5000);
    g.connect(this.out(pan, 0.22)); lp.connect(g);
    const o = this.osc('square', 1900, t, 0.24, lp); o.frequency.exponentialRampToValueAtTime(240, t + 0.22);
    const m = this.osc('sawtooth', 2400, t, 0.24, lp); m.frequency.exponentialRampToValueAtTime(300, t + 0.22);
    this.env(g, t, 0.002, 1, 0.24);
  }
  zap({ pan = 0 } = {}) {
    const c = this.ctx, t = this.now(), g = c.createGain(), bp = this.filt('bandpass', 2500, 2);
    g.connect(this.out(pan, 0.3)); bp.connect(g); this.noise(t, 0.15, bp); this.env(g, t, 0.001, 1, 0.15);
    this.osc('square', 90, t, 0.12, g);
  }
  launch({ pan = 0 } = {}) {
    const c = this.ctx, t = this.now(), g = c.createGain(), bp = this.filt('bandpass', 500, 1.2);
    g.connect(this.out(pan, 0.5)); bp.connect(g); this.noise(t, 0.6, bp);
    bp.frequency.exponentialRampToValueAtTime(3200, t + 0.45); this.env(g, t, 0.02, 1, 0.55);
    this.thump(t, 120, 45, 0.25, 0.45, pan);
  }
  boom({ pan = 0, big = 1 } = {}) {
    const c = this.ctx, t = this.now();
    const g = c.createGain(), lp = this.filt('lowpass', 1400), sh = this.shaper(4);
    g.connect(this.out(pan, 0.7 * big)); sh.connect(g); lp.connect(sh); this.noise(t, 1.4, lp, 0.5);
    lp.frequency.exponentialRampToValueAtTime(180, t + 1.2); this.env(g, t, 0.004, 1, 1.3);
    this.thump(t, 110, 28, 1.0, 0.9 * big, pan);
    this.crackle(t + 0.1, 0.8, pan, 0.12, 1500);
  }

  // a blade drawn: a rising metallic ring
  shing({ pan = 0 } = {}) {
    const c = this.ctx, t = this.now();
    const g = c.createGain(), hp = this.filt('bandpass', 3000, 4); g.connect(this.out(pan, 0.25)); hp.connect(g);
    this.noise(t, 0.35, hp); hp.frequency.exponentialRampToValueAtTime(Math.min(this.top, 7000), t + 0.3); this.env(g, t, 0.01, 1, 0.33);
    for (const [f, a] of [[2100, 1], [3170, 0.6], [4630, 0.35]]) { const s = c.createGain(); s.connect(this.out(pan, 0.06 * a)); this.osc('sine', Math.min(this.top, f), t + 0.12, 0.7, s); this.env(s, t + 0.12, 0.005, 1, 0.7); }
  }
  // FINAL BLOW: a big drum hit under a low gong
  finish({ pan = 0 } = {}) {
    const c = this.ctx, t = this.now();
    this.thump(t, 90, 32, 0.9, 1.0, pan);
    for (const [f, a, d] of [[98, 1, 2.2], [147, 0.6, 1.8], [196, 0.45, 1.4], [262, 0.3, 1.0], [311, 0.2, 0.8]]) {
      const g = c.createGain(); g.connect(this.out(pan, 0.16 * a)); this.osc('sine', f, t, d, g); this.env(g, t, 0.004, 1, d);
    }
    const g = c.createGain(), lp = this.filt('lowpass', 1200); g.connect(this.out(pan, 0.3)); lp.connect(g); this.noise(t, 0.3, lp); this.env(g, t, 0.002, 1, 0.3);
  }

  // a firework shell: a sharp crack, a low boom far away, then a long crackle
  firework({ pan = 0 } = {}) {
    const c = this.ctx, t = this.now();
    const g = c.createGain(), hp = this.filt('highpass', 900); g.connect(this.out(pan, 0.5)); hp.connect(g);
    this.noise(t, 0.08, hp); this.env(g, t, 0.001, 1, 0.08);
    this.thump(t + 0.02, 70, 30, 0.7, 0.5, pan);
    this.crackle(t + 0.25, 1.4, pan, 0.22, 4500);
  }

  // ---- shields, energy -------------------------------------------------------------------------
  shield({ pan = 0, kind = 'energy' } = {}) {
    const c = this.ctx, t = this.now();
    if (kind === 'kinetic') { this.clang({ pan, gain: 0.45, soft: 1 }); return; }
    const g = c.createGain(); g.connect(this.out(pan, kind === 'heat' ? 0.15 : 0.18));
    const o = this.osc(kind === 'heat' ? 'sawtooth' : 'sine', kind === 'heat' ? 90 : 180, t, 0.5, kind === 'heat' ? (() => { const lp = this.filt('lowpass', 900); lp.connect(g); return lp; })() : g);
    o.frequency.exponentialRampToValueAtTime(kind === 'heat' ? 160 : 720, t + 0.3);
    const lfo = this.osc('sine', 18, t, 0.5, (() => { const d = c.createGain(); d.gain.value = 40; d.connect(o.frequency); return d; })());
    this.env(g, t, 0.03, 1, 0.45);
  }
  block({ pan = 0, kind = 'energy' } = {}) {
    const c = this.ctx, t = this.now();
    if (kind === 'kinetic') { this.clang({ pan, gain: 0.8 }); return; }
    for (const [f, a] of [[220, 1], [331, 0.6], [880, 0.3]]) { const g = c.createGain(); g.connect(this.out(pan, 0.16 * a)); const o = this.osc('sine', kind === 'heat' ? f * 0.7 : f, t, 0.6, g); o.frequency.exponentialRampToValueAtTime(f * 0.8, t + 0.5); this.env(g, t, 0.002, 1, 0.55); }
    const g = c.createGain(), hp = this.filt('highpass', 2500); g.connect(this.out(pan, 0.2)); hp.connect(g); this.noise(t, 0.08, hp); this.env(g, t, 0.001, 1, 0.08);
  }
  recharge({ pan = 0 } = {}) {
    const c = this.ctx, t = this.now(), g = c.createGain(), lp = this.filt('lowpass', 300, 6);
    g.connect(this.out(pan, 0.22)); lp.connect(g);
    const o = this.osc('sawtooth', 110, t, 0.9, lp); o.frequency.exponentialRampToValueAtTime(330, t + 0.8);
    lp.frequency.exponentialRampToValueAtTime(3000, t + 0.8);
    this.env(g, t, 0.08, 1, 0.8);
    for (let k = 0; k < 6; k++) { const tt = t + 0.15 + k * 0.11, s = c.createGain(); s.connect(this.out(pan, 0.05)); this.osc('sine', 1200 + k * 260, tt, 0.1, s); this.env(s, tt, 0.002, 1, 0.1); }
  }

  // ---- robots --------------------------------------------------------------------------------
  // a robot groan: a buzzy voice through two moving formants, pitch falling. voice: 0 = you, 1 = the enemy
  groan({ pan = 0, voice = 0, hard = 1, ko = false } = {}) {
    const c = this.ctx, t = this.now(), dur = ko ? 1.6 : 0.32 + hard * 0.18;
    const f0 = (voice ? 92 : 128) * (0.95 + Math.random() * 0.1);
    const src = c.createGain(), sh = this.shaper(6); src.connect(sh);
    const o = this.osc('sawtooth', f0 * 1.25, t, dur, src);
    o.frequency.setValueAtTime(f0 * (ko ? 1.5 : 1.35), t); o.frequency.exponentialRampToValueAtTime(f0 * (ko ? 0.25 : 0.72), t + dur);
    const vib = c.createGain(); vib.gain.value = f0 * 0.04; vib.connect(o.frequency); this.osc('sine', 7, t, dur, vib);
    const g = c.createGain(); g.connect(this.out(pan, 0.38 * Math.min(1.2, 0.6 + hard * 0.5)));
    for (const [f1, f2, q, a] of [[720, 430, 6, 1], [1250, 900, 8, 0.6], [2600, 2300, 10, 0.25]]) {
      const bp = this.filt('bandpass', f1, q), ga = c.createGain(); ga.gain.value = a;
      bp.frequency.setValueAtTime(f1, t); bp.frequency.linearRampToValueAtTime(f2, t + dur);
      sh.connect(bp).connect(ga).connect(g);
    }
    this.env(g, t, 0.02, 1, dur * 0.85, 0.8, dur * 0.4);
    if (ko) { // and it powers down
      const d = c.createGain(); d.connect(this.out(pan, 0.12));
      const p = this.osc('square', 440, t + 0.4, 1.4, d); p.frequency.exponentialRampToValueAtTime(30, t + 1.8); this.env(d, t + 0.4, 0.02, 1, 1.4);
    }
  }
  thud({ pan = 0, big = 1 } = {}) {
    const c = this.ctx, t = this.now();
    this.thump(t, 80, 30, 0.5, 0.9 * big, pan);
    const g = c.createGain(), lp = this.filt('lowpass', 700); g.connect(this.out(pan, 0.5 * big)); lp.connect(g); this.noise(t, 0.4, lp); this.env(g, t, 0.003, 1, 0.4);
    this.clang({ pan, gain: 0.35 * big, soft: 1 });
  }
  clink({ pan = 0 } = {}) {
    const c = this.ctx, t = this.now();
    for (const f of [1800, 2900, 4300]) { const g = c.createGain(); g.connect(this.out(pan, 0.05)); this.osc('sine', f * (0.9 + Math.random() * 0.2), t, 0.25, g); this.env(g, t, 0.001, 1, 0.22); }
  }
  bell() {
    const c = this.ctx;
    for (let k = 0; k < 3; k++) {
      const t = this.now() + k * 0.22;
      for (const [r, a, d] of [[1, 1, 1.6], [2.76, 0.55, 1.1], [5.4, 0.3, 0.7], [8.93, 0.15, 0.4]]) { const g = c.createGain(); g.connect(this.out(0.15, 0.1 * a * (1 - k * 0.15))); this.osc('sine', 760 * r, t, d, g); this.env(g, t, 0.002, 1, d); }
    }
  }

  // ---- the crowd -------------------------------------------------------------------------------
  // a bed of filtered noise that swells with the room, with a cheer layer on top
  startCrowd() {
    if (!this.ok || this.crowdBed) return;
    const c = this.ctx, t = this.now();
    const mk = (f, q, pan) => { const g = c.createGain(); g.gain.value = 0; const bp = this.filt('bandpass', f, q); bp.connect(g).connect(this.out(pan, 1)); const s = c.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true; s.playbackRate.value = 0.9 + Math.random() * 0.2; s.connect(bp); s.start(t); return { g, bp }; };
    this.crowdBed = [mk(500, 0.8, -0.6), mk(700, 0.8, 0.6)];
    this.crowdCheer = [mk(1300, 1.4, -0.4), mk(1700, 1.4, 0.4)];
    // the murmur breathes on a slow wobble
    for (const v of this.crowdBed) { const l = c.createOscillator(), d = c.createGain(); l.frequency.value = 0.15 + Math.random() * 0.2; d.gain.value = 0.006; l.connect(d).connect(v.g.gain); l.start(); }
  }
  crowd(level) {
    if (!this.live) return;
    if (!this.crowdBed) this.startCrowd(); // the room is there from the first frame of a fight, no extra click needed
    const t = this.now();
    for (const v of this.crowdBed) v.g.gain.setTargetAtTime(0.025 + level * 0.06, t, 0.25);
    for (const v of this.crowdCheer) { v.g.gain.setTargetAtTime(Math.max(0, level - 0.25) * 0.11, t, 0.2); v.bp.frequency.setTargetAtTime(1100 + level * 900, t, 0.3); }
    // whistles when they're really going
    if (level > 0.7 && Math.random() < 0.02) this.whistle();
  }
  whistle() {
    const c = this.ctx, t = this.now(), g = c.createGain(); g.connect(this.out(Math.random() * 1.6 - 0.8, 0.035));
    const f = 1800 + Math.random() * 900, o = this.osc('sine', f, t, 0.7, g);
    o.frequency.linearRampToValueAtTime(f * 1.25, t + 0.25); o.frequency.linearRampToValueAtTime(f * 0.95, t + 0.6);
    this.env(g, t, 0.04, 1, 0.6);
  }
  // a big swell for a big moment
  roar({ big = 1 } = {}) {
    const c = this.ctx, t = this.now();
    for (const pan of [-0.7, 0, 0.7]) {
      const g = c.createGain(), bp = this.filt('bandpass', 900 + Math.random() * 600, 0.9);
      g.connect(this.out(pan, 0.12 * big)); bp.connect(g); this.noise(t, 3.2, bp, 0.8 + Math.random() * 0.3);
      this.env(g, t, 0.25, 1, 1.2, 0.6, 1.8);
    }
    const w = this.when;
    for (let k = 0; k < 4 * big; k++) { this.when = t + Math.random() * 1.5; this.whistle(); }
    this.when = w;
  }
}
