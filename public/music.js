// n8n Battle Bots: background music for the menu and the build screen. A rock loop with a steampunk edge,
// made from the same instruments and riffs as the trailer score (tools/music/menu_loop.py builds it).
// It loops seamlessly, fades out when a fight starts and back in when you return.
//
//   const music = new MenuMusic();   music.play();   music.stop();   music.setEnabled(bool)

import { audioContext } from './sfx.js';

const SRC = '/audio/menu-loop.mp3';
// the file holds one 16-bar pass (25.6 s) with half a second either side; we loop the pass itself
const LOOP_START = 0.5, LOOP_END = 26.1;
const LEVEL = 0.42;

export class MenuMusic {
  constructor() {
    this.ctx = audioContext();
    this.ok = !!this.ctx;
    this.enabled = true; this.playing = false; this.src = null; this.buffer = null;
    if (!this.ok) return;
    this.out = this.ctx.createGain(); this.out.gain.value = 0;
    this.out.connect(this.ctx.destination);
    this.loading = fetch(SRC).then((r) => r.arrayBuffer()).then((a) => this.ctx.decodeAudioData(a))
      .then((b) => { this.buffer = b; if (this.playing) this.start(); })
      .catch(() => { this.ok = false; });
  }

  start() {
    if (this.src || !this.buffer) return;
    const s = this.ctx.createBufferSource();
    s.buffer = this.buffer; s.loop = true; s.loopStart = LOOP_START; s.loopEnd = Math.min(LOOP_END, this.buffer.duration);
    s.connect(this.out); s.start(this.ctx.currentTime + 0.05, LOOP_START);
    this.src = s;
  }
  fade(to, secs) {
    const t = this.ctx.currentTime, g = this.out.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(to, t + secs);
  }

  // ---- control ----
  play() {
    if (!this.ok || this.playing) return;
    this.playing = true;
    clearTimeout(this.stopTimer);
    this.start();
    this.fade(this.enabled ? LEVEL : 0, 1.5);
  }
  stop(fade = 0.8) {
    if (!this.ok || !this.playing) return;
    this.playing = false;
    this.fade(0, fade);
    // stop the source once it's silent; the next play() starts the loop from the top
    this.stopTimer = setTimeout(() => { if (!this.playing && this.src) { try { this.src.stop(); } catch {} this.src = null; } }, fade * 1000 + 100);
  }
  setEnabled(on) {
    this.enabled = on;
    if (!this.ok) return;
    this.out.gain.setTargetAtTime(on && this.playing ? LEVEL : 0, this.ctx.currentTime, 0.1);
  }
}
