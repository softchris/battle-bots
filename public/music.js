// n8n Battle Bots: background music for the menu (the build screen). No audio files: a small synthesised loop,
// a driving but laid-back groove in A minor (kick, snare, hats, bass, a pad and a plucked hook), scheduled a
// little ahead of time with Web Audio. It fades out when a fight starts and back in when you return.
//
//   const music = new MenuMusic();   music.play();   music.stop();   music.setEnabled(bool)

import { audioContext } from './sfx.js';

const BPM = 104, BEAT = 60 / BPM, STEP = BEAT / 4;              // sixteenth notes
const A = (n) => 440 * 2 ** ((n - 69) / 12);                     // MIDI note to Hz
// four bars: Am, F, C, G
const CHORDS = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];
const BASS = [45, 41, 36, 43];
// the hook, one note per eighth (null = rest), over the four bars
const HOOK = [76, null, 72, 74, null, 76, 79, null, 77, null, 72, 74, null, 72, 69, null, 72, null, 67, 69, null, 72, 76, null, 74, null, 71, 72, null, 74, 79, null];

export class MenuMusic {
  constructor() {
    this.ctx = audioContext();
    this.ok = !!this.ctx;
    this.enabled = true; this.playing = false; this.step = 0; this.next = 0; this.timer = null;
    if (!this.ok) return;
    const c = this.ctx;
    this.out = c.createGain(); this.out.gain.value = 0;
    const top = c.sampleRate / 2 * 0.95; // half the sample rate: 8 kHz on a headset in call mode
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.min(9000, top); this.top = top;
    this.out.connect(lp).connect(c.destination);
    // a little room, from a short burst of decaying noise
    const n = Math.floor(c.sampleRate * 1.2), ir = c.createBuffer(2, n, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 3; }
    this.verb = c.createConvolver(); this.verb.buffer = ir;
    const wet = c.createGain(); wet.gain.value = 0.22; this.verb.connect(wet).connect(this.out);
    const nb = c.createBuffer(1, c.sampleRate, c.sampleRate), nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.noiseBuf = nb;
  }

  // ---- control ----
  play() {
    if (!this.ok || this.playing) return;
    this.playing = true;
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t); this.out.gain.setValueAtTime(this.out.gain.value, t);
    this.out.gain.linearRampToValueAtTime(this.enabled ? 0.55 : 0, t + 1.5);
    this.next = t + 0.1; this.step = 0;
    this.timer = setInterval(() => this.schedule(), 50);
  }
  stop(fade = 0.8) {
    if (!this.ok || !this.playing) return;
    this.playing = false;
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t); this.out.gain.setValueAtTime(this.out.gain.value, t);
    this.out.gain.linearRampToValueAtTime(0, t + fade);
    setTimeout(() => { if (!this.playing) clearInterval(this.timer); }, fade * 1000 + 100);
  }
  setEnabled(on) {
    this.enabled = on;
    if (!this.ok) return;
    const t = this.ctx.currentTime;
    this.out.gain.setTargetAtTime(on && this.playing ? 0.55 : 0, t, 0.1);
  }

  // ---- the sequencer: schedule everything due in the next 0.2 s ----
  schedule() {
    if (this.ctx.state !== 'running') { this.next = this.ctx.currentTime + 0.1; return; }
    while (this.next < this.ctx.currentTime + 0.2) { this.note(this.step, this.next); this.step = (this.step + 1) % 64; this.next += STEP; }
  }
  note(s, t) {
    const bar = Math.floor(s / 16), i = s % 16;
    // drums: kick on 1 and the "and" of 3, snare on 2 and 4, eighth-note hats
    if (i === 0 || i === 10) this.kick(t);
    if (i === 4 || i === 12) this.snare(t);
    if (i % 2 === 0) this.hat(t, i % 4 === 2 ? 0.07 : 0.045);
    // bass: root on the beat, octave on the offbeat
    if (i % 4 === 0) this.bass(A(BASS[bar]), t, BEAT * 0.45);
    if (i % 4 === 2) this.bass(A(BASS[bar] + 12), t, BEAT * 0.3);
    // a pad that swells over each bar
    if (i === 0) for (const n of CHORDS[bar]) this.pad(A(n), t, BEAT * 4);
    // the hook, on eighths
    if (i % 2 === 0) { const h = HOOK[bar * 8 + i / 2]; if (h) this.pluck(A(h), t); }
  }

  // ---- instruments ----
  env(g, t, a, peak, d) { g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); }
  kick(t) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    o.connect(g).connect(this.out); this.env(g, t, 0.003, 0.9, 0.28); o.start(t); o.stop(t + 0.35);
  }
  snare(t) {
    const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noiseBuf; f.type = 'bandpass'; f.frequency.value = 1900; f.Q.value = 0.7;
    s.connect(f).connect(g); g.connect(this.out); g.connect(this.verb); this.env(g, t, 0.002, 0.32, 0.16); s.start(t); s.stop(t + 0.25);
    const o = c.createOscillator(), og = c.createGain(); o.frequency.value = 190; o.connect(og).connect(this.out); this.env(og, t, 0.002, 0.18, 0.08); o.start(t); o.stop(t + 0.12);
  }
  hat(t, v) {
    const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noiseBuf; f.type = 'highpass'; f.frequency.value = Math.min(7000, this.top * 0.8);
    s.connect(f).connect(g).connect(this.out); this.env(g, t, 0.001, v, 0.04); s.start(t, Math.random()); s.stop(t + 0.06);
  }
  bass(f, t, d) {
    const c = this.ctx, o = c.createOscillator(), lp = c.createBiquadFilter(), g = c.createGain();
    o.type = 'sawtooth'; o.frequency.value = f; lp.type = 'lowpass'; lp.frequency.setValueAtTime(900, t); lp.frequency.exponentialRampToValueAtTime(220, t + d);
    o.connect(lp).connect(g).connect(this.out); this.env(g, t, 0.005, 0.32, d); o.start(t); o.stop(t + d + 0.05);
  }
  pad(f, t, d) {
    const c = this.ctx, g = c.createGain(), lp = c.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 1400; lp.connect(g); g.connect(this.out); g.connect(this.verb);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05, t + d * 0.35); g.gain.linearRampToValueAtTime(0, t + d);
    for (const det of [-7, 7]) { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det; o.connect(lp); o.start(t); o.stop(t + d + 0.05); }
  }
  pluck(f, t) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain(), lp = c.createBiquadFilter();
    o.type = 'square'; o.frequency.value = f; lp.type = 'lowpass'; lp.frequency.setValueAtTime(3200, t); lp.frequency.exponentialRampToValueAtTime(700, t + 0.25);
    o.connect(lp).connect(g); g.connect(this.out); g.connect(this.verb); this.env(g, t, 0.004, 0.09, 0.3); o.start(t); o.stop(t + 0.4);
  }
}
