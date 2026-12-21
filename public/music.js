// n8n Battle Bots: background music for the menu and the build screen. Two rock loops with a steampunk edge,
// made from the same instruments and riffs as the trailer score (tools/music/menu_loop.py builds them).
// Each track plays twice through, then crossfades into the other, so it doesn't wear thin. Coming back from
// a fight starts the next track. It fades out when a fight starts.
//
//   const music = new MenuMusic();   music.play();   music.stop();   music.setEnabled(bool)

import { audioContext } from './sfx.js';

// each file holds one 16-bar pass with half a second either side; we loop the pass itself
const TRACKS = [
  { name: 'Iron Strut', src: '/audio/menu-iron.mp3', start: 0.5, end: 26.1 },
  { name: 'Boiler Room', src: '/audio/menu-boiler.mp3', start: 0.5, end: 29.5909 },
];
const LEVEL = 0.42, PASSES = 2, XFADE = 2.5;

export class MenuMusic {
  constructor() {
    this.ctx = audioContext();
    this.ok = !!this.ctx;
    this.enabled = true; this.playing = false; this.voice = null; this.track = 0; this.vol = 1;
    if (!this.ok) return;
    this.out = this.ctx.createGain(); this.out.gain.value = 0;
    this.out.connect(this.ctx.destination);
    this.buffers = TRACKS.map((t) => fetch(t.src).then((r) => r.arrayBuffer()).then((a) => this.ctx.decodeAudioData(a)).catch(() => null));
  }

  // start a track at full level (or fading in), and schedule the switch to the next one
  async startTrack(k, fadeIn = 0) {
    const buf = await this.buffers[k], T = TRACKS[k];
    if (!buf || !this.playing) return;
    const c = this.ctx, t = c.currentTime + 0.05, g = c.createGain(), s = c.createBufferSource();
    s.buffer = buf; s.loop = true; s.loopStart = T.start; s.loopEnd = Math.min(T.end, buf.duration);
    s.connect(g).connect(this.out);
    g.gain.setValueAtTime(fadeIn ? 0 : 1, t); if (fadeIn) g.gain.linearRampToValueAtTime(1, t + fadeIn);
    s.start(t, T.start);
    const voice = { s, g, k };
    this.voice = voice; this.track = k;
    const len = (T.end - T.start) * PASSES - XFADE;
    voice.timer = setTimeout(() => this.next(voice), len * 1000);
  }
  next(voice) {
    if (!this.playing || this.voice !== voice) return;
    this.release(voice, XFADE);
    this.startTrack((voice.k + 1) % TRACKS.length, XFADE);
  }
  release(voice, secs) {
    clearTimeout(voice.timer);
    const t = this.ctx.currentTime;
    voice.g.gain.cancelScheduledValues(t); voice.g.gain.setValueAtTime(voice.g.gain.value, t); voice.g.gain.linearRampToValueAtTime(0, t + secs);
    setTimeout(() => { try { voice.s.stop(); } catch {} }, secs * 1000 + 100);
  }
  fade(to, secs) {
    const t = this.ctx.currentTime, g = this.out.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(to, t + secs);
  }

  // ---- control ----
  play() {
    if (!this.ok || this.playing) return;
    this.playing = true;
    this.fade(this.enabled ? LEVEL * this.vol : 0, 1.5);
    if (!this.voice) this.startTrack(this.track);
  }
  stop(fade = 0.8) {
    if (!this.ok || !this.playing) return;
    this.playing = false;
    this.fade(0, fade);
    // let it go quiet, then stop; the next play() starts the other track from the top
    const v = this.voice; this.voice = null;
    if (v) { this.release(v, fade); this.track = (v.k + 1) % TRACKS.length; }
  }
  setEnabled(on) {
    this.enabled = on;
    if (!this.ok) return;
    this.out.gain.setTargetAtTime(on && this.playing ? LEVEL * this.vol : 0, this.ctx.currentTime, 0.1);
  }
  setVolume(v) {
    this.vol = v;
    if (this.ok) this.out.gain.setTargetAtTime(this.enabled && this.playing ? LEVEL * v : 0, this.ctx.currentTime, 0.1);
  }
}
