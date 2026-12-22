// n8n Battle Bots: the 3D arena.
// A boxing-style ring under a lighting truss, a crowd on four sides, and two robots that act out each turn
// of a replay. It reads the same replay JSON as the 2D view and never changes the game: it only shows it.
//
// API (used by index.html):
//   const arena = new Arena3D(container)
//   arena.setNames([player, enemy])
//   arena.setState(state)            // snap to a state: [{ hp, maxHp, energy, position, burn, frozen }, ...]
//   arena.playTurn(event, speed)     // animate one turn event from the replay
//   arena.setActive(bool)            // pause rendering (and sound) while the 3D view is hidden
//   arena.setSound(bool)             // sound on or off; arena.sfx.unlock() after a click or key press
//   arena.playIntro(state, speed)    // ring walk: both bots come out, hop the ropes, play to the crowd, shadow-box; returns ms
//   Arena3D.TURN_MS                  // how long a turn takes at 1x

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Sfx } from './sfx.js';

const TAU = Math.PI * 2;
const RING = 7; // half-size of the ring, ropes at the edge
const laneX = (pos) => (pos - 4.5) * 1.5;
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const seg = (t, a, b) => clamp01((t - a) / (b - a));
const eo = (x) => 1 - (1 - x) ** 3;
const eio = (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
const rand = (a, b) => a + Math.random() * (b - a);
const COLORS = {
  you: { body: 0x2a2730, accent: 0xfd8925, glow: 0xffb552 },
  enemy: { body: 0x2b2838, accent: 0xa06ff6, glow: 0xeb4b72 },
};
// every opponent has its own build on the same skeleton, so all the moves still fit: a head, a chest,
// shoulders, something on top (it flies off first when damaged), something on the back, and a size
const LOOKS = {
  you: { ...COLORS.you },
  enemy: { ...COLORS.enemy },
  dummy: { body: 0xc9a227, accent: 0x2a2730, glow: 0xff5a3c, head: 'bucket', chest: 'barrel', shoulders: 'round', top: 'none', back: 'pack', scale: 0.96, rough: 0.7, metalness: 0.25 },
  plinker: { body: 0x1f5f66, accent: 0x4fd1c5, glow: 0xb6fff4, head: 'cyclops', chest: 'slim', shoulders: 'pads', top: 'dish', back: 'pack', scale: 1.0 },
  turtle: { body: 0x35652e, accent: 0x4f9a35, glow: 0xa8e070, head: 'dome', chest: 'wide', shoulders: 'big', top: 'none', back: 'shell', scale: 1.0 },
  berserker: { body: 0x7c2419, accent: 0xff3b2f, glow: 0xffc04a, head: 'horned', chest: 'hulk', shoulders: 'spikes', top: 'horns', back: 'pack', scale: 1.12 },
  accountant: { body: 0x2c3654, accent: 0xc9a24b, glow: 0xfff0b0, head: 'monocle', chest: 'vest', shoulders: 'epaulettes', top: 'tophat', back: 'stacks', scale: 1.02 },
  mimic: { body: 0x9a9eab, accent: 0x7d55c7, glow: 0xff4fd8, head: 'smooth', chest: 'box', shoulders: 'pads', top: 'none', back: 'pack', scale: 1.0, rough: 0.2, metalness: 1 },
};
export const lookFor = (id) => LOOKS[id] ?? LOOKS.enemy;
export const FINISHERS = ['axe', 'laser', 'rocket', 'frost']; // the four endings
const WEAPON_OF = { axe: 'axe', flame: 'flame', frost: 'frost', laser: 'laser', rocket: 'rocket' };
const LABELS = {
  advance: 'ADVANCE', retreat: 'RETREAT', recharge: 'RECHARGE', idle: '\u2026',
  axe: 'AXE', flame: 'FLAMETHROWER', frost: 'FROST CANNON', laser: 'LASER', rocket: 'ROCKET',
  'energy-shield': 'ENERGY SHIELD', 'heat-shield': 'HEAT SHIELD', 'kinetic-shield': 'KINETIC SHIELD',
};
const NOTES = { 'not-enough-energy': 'NO ENERGY', 'invalid-action': 'INVALID', 'no-response': 'NO REPLY', 'no-move': 'NO MOVE' };

// ---------------------------------------------------------------------------------------------
// Particles: one additive system for fire, ice, sparks and energy, one normal-blended for smoke.
// ---------------------------------------------------------------------------------------------
const RAMPS = {
  fire: [[0, 1, 0.97, 0.8, 1], [0.15, 1, 0.72, 0.25, 1], [0.45, 1, 0.32, 0.05, 0.9], [0.8, 0.55, 0.08, 0.03, 0.45], [1, 0.2, 0.04, 0.02, 0]],
  ember: [[0, 1, 0.85, 0.4, 1], [0.6, 1, 0.4, 0.08, 0.8], [1, 0.6, 0.1, 0.02, 0]],
  ice: [[0, 0.95, 1, 1, 1], [0.3, 0.6, 0.88, 1, 0.9], [0.75, 0.3, 0.6, 1, 0.5], [1, 0.2, 0.4, 0.9, 0]],
  fwGold: [[0, 1, 1, 0.9, 1], [0.15, 1, 0.82, 0.35, 1], [0.7, 1, 0.55, 0.1, 0.8], [1, 0.8, 0.25, 0.05, 0]],
  fwRed: [[0, 1, 0.95, 0.9, 1], [0.12, 1, 0.25, 0.3, 1], [0.75, 0.9, 0.1, 0.2, 0.7], [1, 0.5, 0.05, 0.1, 0]],
  fwGreen: [[0, 0.95, 1, 0.9, 1], [0.12, 0.3, 1, 0.45, 1], [0.75, 0.15, 0.85, 0.35, 0.7], [1, 0.05, 0.4, 0.15, 0]],
  fwBlue: [[0, 0.9, 0.95, 1, 1], [0.12, 0.35, 0.6, 1, 1], [0.75, 0.25, 0.4, 1, 0.7], [1, 0.1, 0.15, 0.6, 0]],
  fwPink: [[0, 1, 0.95, 1, 1], [0.12, 1, 0.4, 0.75, 1], [0.75, 0.9, 0.25, 0.65, 0.7], [1, 0.5, 0.1, 0.4, 0]],
  twinkle: [[0, 1, 1, 1, 1], [0.15, 1, 1, 0.9, 0.1], [0.3, 1, 1, 0.9, 1], [0.45, 1, 0.95, 0.8, 0.1], [0.6, 1, 0.95, 0.8, 1], [0.75, 1, 0.9, 0.7, 0.1], [0.9, 1, 0.9, 0.7, 0.9], [1, 1, 0.85, 0.6, 0]],
  spark: [[0, 1, 1, 0.9, 1], [0.3, 1, 0.75, 0.3, 1], [1, 1, 0.3, 0.05, 0]],
  energy: [[0, 0.85, 0.97, 1, 1], [0.5, 0.35, 0.75, 1, 0.7], [1, 0.2, 0.4, 1, 0]],
  charge: [[0, 0.5, 0.8, 1, 0], [0.2, 0.55, 0.85, 1, 0.9], [1, 0.9, 0.97, 1, 0]],
  smoke: [[0, 0.35, 0.33, 0.33, 0], [0.12, 0.3, 0.28, 0.28, 0.55], [1, 0.12, 0.11, 0.12, 0]],
  steam: [[0, 0.9, 0.92, 0.95, 0], [0.15, 0.85, 0.88, 0.92, 0.45], [1, 0.7, 0.72, 0.75, 0]],
  soot: [[0, 0.04, 0.035, 0.035, 0], [0.06, 0.04, 0.035, 0.035, 0.92], [0.55, 0.07, 0.065, 0.065, 0.7], [1, 0.13, 0.12, 0.12, 0]],
  dust: [[0, 0.55, 0.5, 0.45, 0], [0.1, 0.5, 0.46, 0.42, 0.55], [1, 0.35, 0.33, 0.31, 0]],
  confettiA: [[0, 0.99, 0.54, 0.15, 1], [0.9, 1, 0.71, 0.32, 1], [1, 1, 0.71, 0.32, 0]],
  confettiB: [[0, 0.63, 0.44, 0.96, 1], [0.9, 0.92, 0.29, 0.45, 1], [1, 0.92, 0.29, 0.45, 0]],
  confettiW: [[0, 1, 1, 1, 1], [0.9, 1, 0.85, 0.9, 1], [1, 1, 0.85, 0.9, 0]],
};
const RAMP_IDS = Object.keys(RAMPS);

class Particles {
  constructor(scene, capacity, blending) {
    this.n = capacity;
    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.life = new Float32Array(capacity);
    this.max = new Float32Array(capacity);
    this.s0 = new Float32Array(capacity);
    this.s1 = new Float32Array(capacity);
    this.ramp = new Uint8Array(capacity);
    this.grav = new Float32Array(capacity);
    this.drag = new Float32Array(capacity);
    this.size = new Float32Array(capacity);
    this.col = new Float32Array(capacity * 4);
    this.next = 0;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('pcolor', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    const additive = blending === THREE.AdditiveBlending;
    const m = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 300 } },
      vertexShader: `attribute float size; attribute vec4 pcolor; varying vec4 vColor; uniform float uScale;
        void main(){ vColor = pcolor; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = size * uScale / -mv.z; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying vec4 vColor;
        void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d); a *= a; a *= vColor.a;
          if (a < 0.003) discard; ${additive ? 'gl_FragColor = vec4(vColor.rgb * a * 2.4, a);' : 'gl_FragColor = vec4(vColor.rgb, a);'} }`,
      transparent: true, depthWrite: false, blending,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 20 : 19;
    scene.add(this.points);
  }
  emit(count, o) {
    for (let k = 0; k < count; k++) {
      const i = this.next; this.next = (this.next + 1) % this.n;
      const j = o.posJitter ?? 0.05;
      const p = o.pos;
      this.pos[i * 3] = p.x + rand(-j, j); this.pos[i * 3 + 1] = p.y + rand(-j, j); this.pos[i * 3 + 2] = p.z + rand(-j, j);
      const d = o.dir || new THREE.Vector3(0, 1, 0), sp = o.spread ?? 0.3, v = rand(o.speed?.[0] ?? 1, o.speed?.[1] ?? 2);
      const vx = d.x + rand(-sp, sp), vy = d.y + rand(-sp, sp), vz = d.z + rand(-sp, sp), len = Math.hypot(vx, vy, vz) || 1;
      this.vel[i * 3] = (vx / len) * v; this.vel[i * 3 + 1] = (vy / len) * v; this.vel[i * 3 + 2] = (vz / len) * v;
      this.max[i] = this.life[i] = rand(o.life?.[0] ?? 0.4, o.life?.[1] ?? 0.8);
      this.s0[i] = rand(o.size?.[0] ?? 0.2, o.size?.[1] ?? 0.4); this.s1[i] = this.s0[i] * (o.grow ?? 1.5);
      this.ramp[i] = RAMP_IDS.indexOf(o.ramp || 'fire');
      this.grav[i] = o.gravity ?? 0; this.drag[i] = o.drag ?? 0.5;
    }
  }
  update(dt) {
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) { this.size[i] = 0; this.col[i * 4 + 3] = 0; continue; }
      this.life[i] -= dt;
      const k = Math.exp(-this.drag[i] * dt);
      this.vel[i * 3] *= k; this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * k + this.grav[i] * dt; this.vel[i * 3 + 2] *= k;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const t = 1 - clamp01(this.life[i] / this.max[i]);
      this.size[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
      const r = RAMPS[RAMP_IDS[this.ramp[i]]];
      let a = r[0], b = r[r.length - 1];
      for (let q = 0; q < r.length - 1; q++) if (t >= r[q][0] && t <= r[q + 1][0]) { a = r[q]; b = r[q + 1]; break; }
      const u = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
      for (let c = 0; c < 4; c++) this.col[i * 4 + c] = a[c + 1] + (b[c + 1] - a[c + 1]) * u;
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = g.attributes.size.needsUpdate = g.attributes.pcolor.needsUpdate = true;
  }
}

// ---------------------------------------------------------------------------------------------
// Materials and small builders
// ---------------------------------------------------------------------------------------------
let ENV = null;
const metal = (color, rough = 0.35, metalness = 0.75) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness, envMap: ENV, envMapIntensity: 0.45 });
// emissive parts are pushed well above the lit scene, so only they (and the effects) cross the bloom threshold
const glow = (color, intensity = 2.5) => new THREE.MeshStandardMaterial({ color: 0x000000, emissive: color, emissiveIntensity: intensity * 2.4, roughness: 0.4 });
const box = (w, h, d, mat, r = 0) => new THREE.Mesh(r ? new RoundedBoxGeometry(w, h, d, 3, r) : new THREE.BoxGeometry(w, h, d), mat);
const cyl = (r1, r2, h, mat, seg = 20) => new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, h, seg), mat);
const shadow = (o) => { o.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } }); return o; };

function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

// A fresnel bubble with a slowly scrolling hex pattern: the energy shield.
function bubbleMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uTime: { value: 0 }, uAlpha: { value: 0 }, uHit: { value: 0 } },
    vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main(){ vec4 wp = modelMatrix * vec4(position,1.0); vP = position; vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - wp.xyz); gl_Position = projectionMatrix * viewMatrix * wp; }`,
    fragmentShader: `uniform vec3 uColor; uniform float uTime; uniform float uAlpha; uniform float uHit; varying vec3 vN; varying vec3 vV; varying vec3 vP;
      float hex(vec2 p){ p *= vec2(1.0, 1.1547); p.x += mod(floor(p.y), 2.0) * 0.5; vec2 f = abs(fract(p) - 0.5); return smoothstep(0.42, 0.48, max(f.x * 1.5 + f.y, f.y * 2.0) * 0.5 + 0.25); }
      void main(){ float f = pow(1.0 - abs(dot(vN, vV)), 2.2); vec2 uv = vec2(atan(vP.z, vP.x) * 2.2, vP.y * 3.2 + uTime * 0.6);
        float h = hex(uv) * 0.6; float a = (f * 1.1 + h * 0.35 + 0.06) * uAlpha + uHit * 0.6 * uAlpha;
        a = min(a, 0.9); gl_FragColor = vec4(uColor * (0.55 + uHit * 0.9) * a, a); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
}

// ---------------------------------------------------------------------------------------------
// Battle damage that stays: soot from fire, scorch from blasts, parts knocked off.
// scarsFrom(turns) works it out from the replay, so scrubbing to any turn shows the same damage.
// ---------------------------------------------------------------------------------------------
export const NO_SCARS = () => [{ soot: 0, blast: 0, parts: 0, cuts: 0 }, { soot: 0, blast: 0, parts: 0, cuts: 0 }];
export function scarsAfterTurn(prev, ev) {
  const sc = prev.map((s) => ({ ...s }));
  ev.bots.forEach((b, i) => {
    const t = sc[1 - i], hit = b.attack === 'hit', halved = b.attack === 'halved';
    if (b.action === 'flame' && hit) t.soot += 0.3;
    if (b.action === 'rocket' && (hit || halved)) { t.blast += hit ? 0.4 : 0.2; t.soot += 0.08; if (hit) t.parts += 1; }
    if (b.action === 'axe' && (hit || halved)) { t.cuts += hit ? 1 : 0.5; }
    if (b.action === 'laser' && hit) t.blast += 0.06;
    if (b.burnTaken) sc[i].soot += 0.1;
  });
  for (const t of sc) { t.soot = Math.min(1, t.soot); t.blast = Math.min(1, t.blast); t.lost = Math.min(PART_COUNT, t.parts + Math.floor(t.cuts / 2)); }
  return sc;
}
export function scarsFrom(turns, k = turns.length) {
  let sc = NO_SCARS();
  for (let q = 0; q < k; q++) sc = scarsAfterTurn(sc, turns[q]);
  for (const t of sc) t.lost = Math.min(PART_COUNT, t.parts + Math.floor(t.cuts / 2));
  return sc;
}
const PART_COUNT = 6;

// Soot and scorch are painted in the shader with 3D noise, so they cover the robot in uneven patches.
function scarify(mat, U) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vScarP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvScarP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vScarP; uniform float uSoot; uniform float uBlast; uniform float uHeat;
      float sh3(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
      float vn(vec3 p){ vec3 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
        return mix(mix(mix(sh3(i), sh3(i+vec3(1,0,0)), f.x), mix(sh3(i+vec3(0,1,0)), sh3(i+vec3(1,1,0)), f.x), f.y),
                   mix(mix(sh3(i+vec3(0,0,1)), sh3(i+vec3(1,0,1)), f.x), mix(sh3(i+vec3(0,1,1)), sh3(i+vec3(1,1,1)), f.x), f.y), f.z); }
      float fbm(vec3 p){ return vn(p) * 0.55 + vn(p * 2.3) * 0.3 + vn(p * 5.1) * 0.15; }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      float nS = fbm(vScarP * 4.0), nB = fbm(vScarP * 2.2 + 7.0);
      float sootK = smoothstep(0.0, 0.22, uSoot * 1.25 - nS) * 0.95;
      float blastK = smoothstep(0.0, 0.12, uBlast * 0.85 - nB);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.03, 0.022, 0.018) * (0.7 + nS), blastK * 0.9);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.022, 0.019, 0.017), sootK);`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.95, max(sootK, blastK * 0.8));')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.15, sootK);')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      float rim = smoothstep(0.04, 0.0, abs(uBlast * 0.85 - nB - 0.03));
      totalEmissiveRadiance += vec3(1.0, 0.3, 0.04) * (blastK * 0.25 + rim * 1.6) * uHeat * 2.5;`);
  };
}

// ---------------------------------------------------------------------------------------------
// Robot
// ---------------------------------------------------------------------------------------------
class Robot {
  constructor(scene, palette, facing) {
    this.facing = facing; // +1 faces +x, -1 faces -x
    this.palette = palette; this.look = palette;
    const L = { head: 'box', chest: 'box', shoulders: 'pads', top: 'antenna', back: 'pack', scale: 1, ...palette };
    const root = (this.root = new THREE.Group());
    const body = (this.body = new THREE.Group()); // everything above the feet, for leaning and recoil
    root.add(body);
    const plate = metal(palette.body, L.rough ?? 0.38, L.metalness ?? 0.8), dark = metal(0x141218, 0.55, 0.6), accentM = metal(palette.accent, 0.3, 0.5);
    this.flashMats = [plate];
    this.scarU = { uSoot: { value: 0 }, uBlast: { value: 0 }, uHeat: { value: 0 } };
    for (const m of [plate, dark, accentM]) scarify(m, this.scarU);
    this.scars = { soot: 0, blast: 0, lost: 0 }; this.scarShow = { soot: 0, blast: 0 }; this.heatT = -1e9;
    const accentGlow = glow(palette.accent, 2.2), eyeGlow = glow(palette.glow, 4);

    // legs
    this.legs = [-1, 1].map((side) => {
      const hip = new THREE.Group(); hip.position.set(side * 0.24, 1.12, 0); body.add(hip);
      const thigh = box(0.24, 0.52, 0.28, plate, 0.05); thigh.position.y = -0.26; hip.add(thigh);
      const knee = new THREE.Group(); knee.position.y = -0.52; hip.add(knee);
      const kneeCap = box(0.2, 0.12, 0.12, accentM, 0.04); kneeCap.position.set(0, 0, 0.14); knee.add(kneeCap);
      this.kneeCaps = (this.kneeCaps || []).concat(kneeCap);
      const shin = box(0.22, 0.5, 0.26, dark, 0.05); shin.position.y = -0.25; knee.add(shin);
      const foot = box(0.32, 0.12, 0.48, plate, 0.04); foot.position.set(0, -0.54, 0.06); knee.add(foot);
      return { hip, knee };
    });
    const pelvis = box(0.72, 0.28, 0.46, dark, 0.06); pelvis.position.y = 1.16; body.add(pelvis);

    // torso
    const torso = (this.torso = new THREE.Group()); torso.position.y = 1.3; body.add(torso);
    const CH = { box: [1.0, 0.86, 0.62, 0.62], barrel: [0.96, 0.86, 0.96, 0.64], slim: [0.82, 0.92, 0.52, 0.54], wide: [1.26, 0.8, 0.76, 0.76], hulk: [1.16, 0.96, 0.72, 0.7], vest: [1.0, 0.88, 0.62, 0.62] }[L.chest] ?? [1.0, 0.86, 0.62, 0.62];
    const [cw, chh, cd, sx] = CH, front = cd / 2;
    if (L.chest === 'barrel') {
      const barrel = cyl(0.48, 0.46, 0.86, plate, 28); barrel.position.y = 0.42; torso.add(barrel);
      for (const [r, m] of [[0.3, accentM], [0.2, glow(palette.glow, 1.2)]]) { const t = new THREE.Mesh(new THREE.TorusGeometry(r, 0.03, 8, 40), m); t.position.set(0, 0.46, 0.47); torso.add(t); }
      for (const y of [0.08, 0.78]) { const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.485, 0.025, 8, 40), dark); hoop.rotation.x = Math.PI / 2; hoop.position.y = y; torso.add(hoop); }
    } else {
      const chest = box(cw, chh, cd, plate, 0.12); chest.position.y = 0.42; torso.add(chest);
      if (L.chest === 'hulk') for (const sd of [-1, 1]) { const pec = box(cw * 0.44, 0.34, 0.12, accentM, 0.05); pec.position.set(sd * cw * 0.23, 0.6, front + 0.02); torso.add(pec); }
      if (L.chest === 'wide') { const plateF = box(cw * 0.8, 0.5, 0.08, accentM, 0.04); plateF.position.set(0, 0.42, front + 0.01); torso.add(plateF); }
      if (L.chest === 'vest') {
        const vest = box(0.62, 0.8, 0.06, metal(0x5a4632, 0.6, 0.3), 0.03); vest.position.set(0, 0.42, front + 0.005); torso.add(vest);
        const tie = box(0.1, 0.5, 0.04, glow(palette.accent, 0.6), 0.02); tie.position.set(0, 0.5, front + 0.04); torso.add(tie);
        for (const y of [0.2, 0.32]) { const b = new THREE.Mesh(new THREE.SphereGeometry(0.025, 8, 6), accentM); b.position.set(0.18, y, front + 0.04); torso.add(b); }
        const chain = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.012, 6, 20, Math.PI), accentM); chain.rotation.z = Math.PI; chain.position.set(0.12, 0.36, front + 0.04); torso.add(chain);
      }
    }
    if (L.chest !== 'barrel') {
      const stripe = box(cw + 0.02, 0.07, cd + 0.02, accentGlow, 0.03); stripe.position.y = 0.12; torso.add(stripe);
    }
    const core = new THREE.Mesh(new THREE.CircleGeometry(0.13, 32), (this.coreMat = glow(palette.glow, 3)));
    core.position.set(0, 0.46, (L.chest === 'barrel' ? 0.48 : front) + 0.005); if (L.chest === 'vest') core.position.set(-0.24, 0.6, front + 0.01), core.scale.setScalar(0.6);
    torso.add(core);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.025, 10, 32), accentM); ring.position.copy(core.position); ring.scale.copy(core.scale); if (L.chest !== 'barrel') torso.add(ring);
    // on the back: a backpack, a shell or a pair of smokestacks (it can come off when damaged)
    const pack = (this.pack = new THREE.Group()); torso.add(pack);
    if (L.back === 'shell') {
      const shell = new THREE.Mesh(new THREE.SphereGeometry(0.62, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), accentM); shell.rotation.x = -Math.PI / 2; shell.scale.set(1, 0.55, 1); shell.position.set(0, 0.45, -front + 0.02); pack.add(shell);
      for (const [x, y] of [[0, 0.45], [-0.3, 0.25], [0.3, 0.25], [-0.3, 0.65], [0.3, 0.65]]) { const hex = cyl(0.12, 0.12, 0.04, dark, 6); hex.rotation.x = Math.PI / 2; hex.position.set(x, y, -front - 0.28 + Math.abs(x) * 0.15); pack.add(hex); }
    } else if (L.back === 'stacks') {
      const brass = metal(0xb08d3c, 0.35, 0.9);
      for (const sd of [-1, 1]) { const st = cyl(0.09, 0.11, 0.9, brass, 16); st.position.set(sd * 0.22, 0.75, -front - 0.12); pack.add(st); const lip = cyl(0.13, 0.1, 0.08, brass, 16); lip.position.set(sd * 0.22, 1.22, -front - 0.12); pack.add(lip); }
      const boiler = box(0.62, 0.4, 0.2, dark, 0.06); boiler.position.set(0, 0.4, -front - 0.1); pack.add(boiler);
    } else { const bp = box(0.7, 0.6, 0.22, dark, 0.06); bp.position.set(0, 0.48, -front - 0.09); pack.add(bp); }
    // flamethrower fuel tanks on the back, shown with the flamethrower
    this.tanks = new THREE.Group();
    for (const s of [-1, 1]) { const t = cyl(0.11, 0.11, 0.62, metal(0x8a1d12, 0.35, 0.6)); t.position.set(s * 0.16, 0.48, -front - 0.29); this.tanks.add(t); }
    this.tanks.visible = false; torso.add(this.tanks);

    // head
    const neck = (this.neck = new THREE.Group()); neck.position.y = 0.88; torso.add(neck);
    const eye = (x, y, z, r) => { const e = new THREE.Mesh(new THREE.CircleGeometry(r, 24), eyeGlow); e.position.set(x, y, z); neck.add(e); return e; };
    let head;
    if (L.head === 'bucket') {
      head = cyl(0.3, 0.27, 0.48, plate, 24); head.position.y = 0.26; head.rotation.z = 0.06; neck.add(head);
      eye(-0.11, 0.3, 0.29, 0.055); eye(0.12, 0.28, 0.285, 0.045);
      const dent = box(0.12, 0.08, 0.04, dark, 0.02); dent.position.set(0.05, 0.12, 0.27); dent.rotation.z = 0.3; neck.add(dent);
    } else if (L.head === 'cyclops') {
      head = box(0.48, 0.46, 0.46, plate, 0.1); head.position.y = 0.26; neck.add(head);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.035, 10, 32), dark); rim.position.set(0, 0.28, 0.24); neck.add(rim);
      eye(0, 0.28, 0.235, 0.11);
      const barrel = cyl(0.09, 0.11, 0.12, dark, 20); barrel.rotation.x = Math.PI / 2; barrel.position.set(0, 0.28, 0.27); neck.add(barrel);
    } else if (L.head === 'dome') {
      head = new THREE.Mesh(new THREE.SphereGeometry(0.36, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2), plate); head.position.y = 0.06; neck.add(head);
      const jaw = box(0.6, 0.14, 0.52, dark, 0.05); jaw.position.y = 0.04; neck.add(jaw);
      const slit = box(0.5, 0.06, 0.05, eyeGlow, 0.02); slit.position.set(0, 0.2, 0.3); neck.add(slit);
    } else if (L.head === 'horned') {
      head = box(0.62, 0.38, 0.52, plate, 0.08); head.position.y = 0.22; neck.add(head);
      const brow = box(0.66, 0.1, 0.14, accentM, 0.03); brow.position.set(0, 0.38, 0.22); brow.rotation.x = 0.25; neck.add(brow);
      for (const sd of [-1, 1]) { const e = box(0.14, 0.05, 0.04, eyeGlow, 0.01); e.position.set(sd * 0.13, 0.28, 0.27); e.rotation.z = sd * -0.3; neck.add(e); }
      const grill = box(0.36, 0.1, 0.04, dark, 0.02); grill.position.set(0, 0.1, 0.27); neck.add(grill);
    } else if (L.head === 'monocle') {
      head = box(0.54, 0.46, 0.5, plate, 0.14); head.position.y = 0.26; neck.add(head);
      eye(0.13, 0.31, 0.255, 0.07); eye(-0.13, 0.31, 0.255, 0.04);
      const mono = new THREE.Mesh(new THREE.TorusGeometry(0.095, 0.018, 8, 28), accentM); mono.position.set(0.13, 0.31, 0.26); neck.add(mono);
      const cord = cyl(0.006, 0.006, 0.32, accentM, 6); cord.position.set(0.2, 0.15, 0.26); cord.rotation.z = 0.35; neck.add(cord);
      const tache = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.03, 8, 20, Math.PI), dark); tache.rotation.z = Math.PI; tache.scale.set(1.4, 0.6, 1); tache.position.set(0, 0.16, 0.26); neck.add(tache);
    } else if (L.head === 'smooth') {
      head = new THREE.Mesh(new THREE.SphereGeometry(0.3, 32, 20), plate); head.scale.set(1, 1.12, 1); head.position.y = 0.28; neck.add(head);
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.018, 8, 48, Math.PI * 0.9), eyeGlow); band.rotation.set(Math.PI / 2, 0, Math.PI * 0.05); band.position.y = 0.3; neck.add(band);
    } else {
      head = box(0.56, 0.44, 0.5, plate, 0.1); head.position.y = 0.26; neck.add(head);
      const visor = box(0.44, 0.12, 0.06, eyeGlow, 0.03); visor.position.set(0, 0.3, 0.25); neck.add(visor);
    }
    // on top: an antenna, a radar dish, horns or a top hat (the first thing to fly off when damaged)
    const antenna = (this.antenna = new THREE.Group()); neck.add(antenna);
    if (L.top === 'dish') {
      const pole = cyl(0.02, 0.02, 0.22, dark, 8); pole.position.set(-0.12, 0.6, -0.05); antenna.add(pole);
      const dish = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 10, 0, Math.PI * 2, 0, Math.PI / 3), accentM); dish.material.side = THREE.DoubleSide; dish.rotation.x = -1.1; dish.position.set(-0.12, 0.74, -0.05); antenna.add(dish);
      const tipD = new THREE.Mesh(new THREE.SphereGeometry(0.03, 10, 8), accentGlow); tipD.position.set(-0.12, 0.8, 0.04); antenna.add(tipD);
    } else if (L.top === 'horns') {
      for (const sd of [-1, 1]) { const h = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.42, 12), metal(0xe8dcc0, 0.5, 0.2)); h.position.set(sd * 0.36, 0.52, 0.02); h.rotation.z = -sd * 0.7; antenna.add(h); }
    } else if (L.top === 'tophat') {
      const hat = metal(0x111015, 0.6, 0.3);
      const brim = cyl(0.34, 0.34, 0.03, hat, 28); brim.position.y = 0.5; antenna.add(brim);
      const crown = cyl(0.22, 0.24, 0.42, hat, 28); crown.position.y = 0.72; antenna.add(crown);
      const bandH = cyl(0.245, 0.245, 0.07, accentM, 28); bandH.position.y = 0.55; antenna.add(bandH);
      antenna.rotation.z = -0.08;
    } else if (L.top === 'antenna') {
      const ant = cyl(0.018, 0.018, 0.3, dark, 8); ant.position.set(0.16, 0.6, -0.05); antenna.add(ant);
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 8), accentGlow); tip.position.set(0.16, 0.76, -0.05); antenna.add(tip);
    }
    this.headMesh = head;

    // arms: 0 = weapon arm (right, local -x), 1 = shield arm (left, local +x)
    this.arms = [-1, 1].map((side) => {
      const shoulder = new THREE.Group(); shoulder.position.set(side * sx, 0.72, 0); torso.add(shoulder);
      const pad = new THREE.Group(); shoulder.add(pad);
      if (L.shoulders === 'round') { const r = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 10), dark); pad.add(r); }
      else if (L.shoulders === 'big') { const b = box(0.44, 0.3, 0.5, accentM, 0.1); b.position.set(side * 0.08, 0.08, 0); pad.add(b); }
      else if (L.shoulders === 'spikes') {
        const b = box(0.36, 0.26, 0.4, accentM, 0.07); b.position.set(side * 0.05, 0.07, 0); pad.add(b);
        for (const z of [-0.12, 0, 0.12]) { const sp = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.2, 8), metal(0xd8d8de, 0.3, 0.9)); sp.position.set(side * 0.1, 0.27, z); sp.rotation.z = -side * 0.35; pad.add(sp); }
      } else if (L.shoulders === 'epaulettes') {
        const b = box(0.32, 0.08, 0.34, accentM, 0.03); b.position.set(side * 0.04, 0.14, 0); pad.add(b);
        for (const z of [-0.12, -0.04, 0.04, 0.12]) { const f = cyl(0.012, 0.012, 0.12, accentM, 6); f.position.set(side * 0.2, 0.06, z); pad.add(f); }
      } else { const b = box(0.3, 0.22, 0.34, accentM, 0.07); b.position.set(side * 0.04, 0.06, 0); pad.add(b); }
      const upper = box(0.18, 0.44, 0.2, dark, 0.05); upper.position.y = -0.24; shoulder.add(upper);
      const elbow = new THREE.Group(); elbow.position.y = -0.46; shoulder.add(elbow);
      const fore = box(0.2, 0.42, 0.22, plate, 0.05); fore.position.y = -0.21; elbow.add(fore);
      const hand = new THREE.Group(); hand.position.y = -0.46; elbow.add(hand);
      const fist = box(0.2, 0.17, 0.2, dark, 0.05); hand.add(fist);
      return { shoulder, elbow, hand, pad };
    });

    this.weapons = this.buildWeapons(dark, accentM, accentGlow);
    this.shields = this.buildShields(dark);
    this.iceShell = this.buildIce();
    root.add(this.iceShell);
    root.rotation.order = 'ZYX'; // facing first, then a world-z tumble when knocked out
    root.rotation.y = facing > 0 ? Math.PI / 2 : -Math.PI / 2;
    // parts that come off, in order: antenna, shield-arm pad, backpack, knee, weapon-arm pad, other knee
    this.parts = [this.antenna, this.arms[1].pad, this.pack, this.kneeCaps[0], this.arms[0].pad, this.kneeCaps[1]];
    root.scale.setScalar(1.28 * (L.scale ?? 1));
    shadow(root);
    // glowing and see-through things don't cast shadows
    this.shields.energy.castShadow = false; this.iceShell.traverse((m) => (m.castShadow = false));
    scene.add(root);

    this.x = 0; this.anim = null; this.ko = 0; this.weapon = null; this.weaponShow = 0;
  }

  buildWeapons(dark, accentM, accentGlow) {
    const hand = this.arms[0].hand, w = {};
    // Axe: long haft, curved double-bevel head with a hot edge.
    const axe = new THREE.Group();
    const haft = cyl(0.045, 0.05, 1.3, metal(0x3a2a20, 0.7, 0.1), 10); haft.position.y = 0.45; axe.add(haft);
    const grip = cyl(0.055, 0.055, 0.3, dark, 10); grip.position.y = -0.05; axe.add(grip);
    const s = new THREE.Shape(); s.moveTo(0, -0.28); s.quadraticCurveTo(0.22, -0.3, 0.46, -0.42); s.quadraticCurveTo(0.36, 0, 0.46, 0.42); s.quadraticCurveTo(0.22, 0.3, 0, 0.28); s.lineTo(0, -0.28);
    const blade = new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: 0.05, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 2 }), metal(0xc9ccd4, 0.22, 0.95));
    blade.position.set(0.03, 0.95, -0.035); axe.add(blade);
    const edge = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.012, 6, 24, 1.6), glow(this.palette.accent, 2.5)); edge.rotation.z = -0.8; edge.position.set(-0.04, 0.95, 0); axe.add(edge);
    axe.rotation.x = -Math.PI / 2; axe.position.z = 0.05; // points forward from the fist
    w.axe = axe;
    // Flamethrower: nozzle with a blue pilot light; tanks on the back.
    const fl = new THREE.Group();
    const tube = cyl(0.08, 0.1, 0.75, metal(0x55575e, 0.4, 0.8), 16); tube.rotation.x = Math.PI / 2; tube.position.z = 0.3; fl.add(tube);
    const bell = cyl(0.14, 0.09, 0.16, metal(0x2b2b2e, 0.45, 0.8), 16); bell.rotation.x = Math.PI / 2; bell.position.z = 0.72; fl.add(bell);
    const pilot = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), glow(0x4aa8ff, 6)); pilot.position.set(0, -0.11, 0.78); fl.add(pilot);
    w.flame = fl; this.muzzle = new THREE.Object3D(); this.muzzle.position.z = 0.85;
    // Frost cannon: chunky barrel with glowing cyan coils.
    const fr = new THREE.Group();
    const fb = box(0.2, 0.2, 0.8, metal(0xdfe8f2, 0.25, 0.6), 0.06); fb.position.z = 0.3; fr.add(fb);
    for (let k = 0; k < 3; k++) { const coil = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.025, 8, 24), glow(0x6fe3ff, 1.4)); coil.position.z = 0.15 + k * 0.2; fr.add(coil); }
    const fm = cyl(0.09, 0.12, 0.12, glow(0xbff6ff, 1.8), 16); fm.rotation.x = Math.PI / 2; fm.position.z = 0.74; fr.add(fm);
    w.frost = fr;
    // Laser: slim barrel, glowing tip.
    const la = new THREE.Group();
    const lb = cyl(0.06, 0.07, 0.85, metal(0x1b1b1f, 0.3, 0.9), 16); lb.rotation.x = Math.PI / 2; lb.position.z = 0.35; la.add(lb);
    const lt = cyl(0.05, 0.05, 0.08, glow(this.palette.glow, 5), 16); lt.rotation.x = Math.PI / 2; lt.position.z = 0.8; la.add(lt);
    const lfin = box(0.03, 0.14, 0.4, accentM); lfin.position.set(0, 0.08, 0.3); la.add(lfin);
    w.laser = la;
    for (const k of ['flame', 'frost', 'laser']) { w[k].rotation.x = -Math.PI / 2; }
    for (const k of Object.keys(w)) { w[k].visible = false; hand.add(w[k]); }
    // Rocket pod rides on the right shoulder, not in the hand.
    const rk = new THREE.Group();
    const pod = box(0.34, 0.34, 1.0, metal(0x2f3136, 0.4, 0.75), 0.06); rk.add(pod);
    for (const [x, y] of [[-0.08, -0.08], [0.08, -0.08], [-0.08, 0.08], [0.08, 0.08]]) { const m = cyl(0.055, 0.055, 0.04, glow(0xff5a2a, 2), 12); m.rotation.x = Math.PI / 2; m.position.set(x, y, 0.5); rk.add(m); }
    const band = box(0.36, 0.06, 0.6, accentM); band.position.y = 0.18; rk.add(band);
    rk.position.set(-0.62, 1.12, 0.05); rk.visible = false; this.torso.add(rk);
    w.rocket = rk;
    return w;
  }

  buildShields(dark) {
    const s = {};
    // Energy: a full-body bubble.
    s.energyMat = bubbleMaterial(0x58b6ff);
    s.energy = new THREE.Mesh(new THREE.SphereGeometry(1.45, 48, 32), s.energyMat);
    s.energy.position.y = 1.3; s.energy.scale.set(0.95, 1.15, 0.95); s.energy.visible = false; this.root.add(s.energy);
    // Heat: a hexagonal panel of glowing orange cells held in front.
    const heat = new THREE.Group();
    const hexShape = new THREE.Shape(); for (let k = 0; k < 6; k++) { const a = k / 6 * TAU + Math.PI / 6; (k ? hexShape.lineTo : hexShape.moveTo).call(hexShape, Math.cos(a) * 0.75, Math.sin(a) * 0.75); }
    const panel = new THREE.Mesh(new THREE.ExtrudeGeometry(hexShape, { depth: 0.06, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.02 }), metal(0x3a2418, 0.5, 0.6));
    heat.add(panel);
    s.heatGlow = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xff6a1a, emissiveIntensity: 1.6, transparent: true, opacity: 0.95 });
    const cellTex = canvasTexture(256, 256, (g, w, h) => {
      g.fillStyle = '#000'; g.fillRect(0, 0, w, h); g.strokeStyle = '#fff'; g.lineWidth = 5;
      for (let y = -1; y < 9; y++) for (let x = -1; x < 9; x++) { const cx = x * 34 + (y % 2) * 17, cy = y * 30; g.beginPath(); for (let k = 0; k < 6; k++) { const a = k / 6 * TAU; g.lineTo(cx + Math.cos(a) * 15, cy + Math.sin(a) * 15); } g.closePath(); g.stroke(); }
    });
    s.heatGlow.emissiveMap = cellTex;
    const face = new THREE.Mesh(new THREE.ShapeGeometry(hexShape), s.heatGlow); face.position.z = 0.1; heat.add(face);
    heat.position.set(0.05, 1.45, 0.75); heat.visible = false; this.root.add(heat); s.heat = heat;
    // Kinetic: a heavy riot plate with bolts, on the left forearm.
    const kin = new THREE.Group();
    const plate = box(0.9, 1.25, 0.08, metal(0x8f97a3, 0.28, 0.95), 0.05); kin.add(plate);
    const rim = box(0.96, 1.31, 0.05, dark, 0.05); rim.position.z = -0.03; kin.add(rim);
    const slot = box(0.5, 0.07, 0.1, glow(0x7cc4ff, 2)); slot.position.y = 0.4; kin.add(slot);
    for (const [x, y] of [[-0.35, -0.5], [0.35, -0.5], [-0.35, 0.5], [0.35, 0.5]]) { const b = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), dark); b.position.set(x, y, 0.06); kin.add(b); }
    kin.position.set(0.3, 1.35, 0.72); kin.visible = false; this.root.add(kin); s.kinetic = kin;
    return s;
  }

  buildIce() {
    const g = new THREE.Group();
    const mat = new THREE.MeshPhysicalMaterial({ color: 0xbfe9ff, roughness: 0.08, metalness: 0, transmission: 0.5, thickness: 0.6, transparent: true, opacity: 0.8, emissive: 0x3a8fc0, emissiveIntensity: 0.7 });
    for (let k = 0; k < 16; k++) {
      const c = new THREE.Mesh(new THREE.ConeGeometry(rand(0.08, 0.16), rand(0.5, 1.1), 5), mat);
      const a = (k / 16) * TAU + rand(-0.2, 0.2), r = rand(0.35, 0.55);
      c.position.set(Math.cos(a) * r, rand(0.2, 0.7), Math.sin(a) * r);
      c.rotation.set(rand(-0.5, 0.5), rand(0, TAU), rand(-0.5, 0.5));
      g.add(c);
    }
    const block = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.7, 0.9, 7), mat); block.position.y = 0.45; g.add(block);
    g.visible = false; g.scale.setScalar(0.001);
    return g;
  }

  // world-space points
  worldOf(obj, local = new THREE.Vector3()) { return obj.localToWorld(local.clone()); }
  muzzleWorld() {
    const w = this.weapon && this.weapons[this.weapon];
    if (this.weapon === 'rocket') return this.weapons.rocket.localToWorld(new THREE.Vector3(0, 0, 0.6));
    if (w) return w.localToWorld(new THREE.Vector3(0, this.weapon === 'axe' ? 0.95 : 0, this.weapon === 'axe' ? 0 : 0.85));
    return this.arms[0].hand.localToWorld(new THREE.Vector3());
  }
  chestWorld() { return this.torso.localToWorld(new THREE.Vector3(0, 0.45, 0.2)); }
  headWorld() { return this.neck.localToWorld(new THREE.Vector3(0, 0.95, 0)); }

  setScars(sc, instant) {
    this.scars = { soot: sc.soot, blast: sc.blast, parts: sc.parts ?? 0, cuts: sc.cuts ?? 0, lost: sc.lost ?? 0 };
    if (instant) { this.scarShow.soot = sc.soot; this.scarShow.blast = sc.blast; }
    this.parts.forEach((p, k) => (p.visible = k >= this.scars.lost));
  }
  // where a lost part used to be: sparks and smoke come out of these sockets
  sockets() { return this.parts.slice(0, this.scars.lost).map((p) => p.parent.localToWorld(p.position.clone())); }

  setWeapon(name) {
    if (this.weapon === name) return;
    for (const k of Object.keys(this.weapons)) this.weapons[k].visible = k === name;
    this.tanks.visible = name === 'flame';
    this.weapon = name; this.weaponShow = 0;
  }
}

// ---------------------------------------------------------------------------------------------
// The arena
// ---------------------------------------------------------------------------------------------
const INTRO = 8.4; // seconds
// the axe doesn't swing the same way twice in a row: a chop, a rising uppercut, and tennis-style forehand and backhand sweeps
const AXE_STYLES = ['overhead', 'forehand', 'uppercut', 'backhand'];
export class Arena3D {
  static TURN_MS = 1900;
  static INTRO_MS = INTRO * 1000;

  constructor(container) {
    this.el = container;
    this.active = true;
    this.lite = /[?&]lite\b/.test(location.search) || window.__noBloom === true;
    const w = container.clientWidth || 960, h = container.clientHeight || 540;
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.setSize(w, h);
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 0.95;
    container.appendChild(r.domElement);
    r.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';

    const scene = (this.scene = new THREE.Scene());
    scene.background = new THREE.Color(0x050409);
    scene.fog = new THREE.FogExp2(0x060409, 0.009);
    // reflections only on metal parts, so the canvas and crowd stay lit by the rig alone
    ENV = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment(), 0.04).texture;
    const cam = (this.camera = new THREE.PerspectiveCamera(34, w / h, 0.1, 200));
    this.camHome = new THREE.Vector3(0, 6.4, 16.5);
    cam.position.copy(this.camHome);
    this.controls = new OrbitControls(cam, r.domElement);
    this.controls.target.set(0, 1.9, 0); this.controls.enableDamping = true; this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 8; this.controls.maxDistance = 40; this.controls.maxPolarAngle = Math.PI * 0.47;
    this.userMoved = 0;
    this.controls.addEventListener('start', () => (this.userMoved = performance.now()));
    this.now = 0; // the arena's own clock in ms: effects and turns share it, so a slow frame rate slows everything together

    this.buildRing(); this.buildLights(); this.buildCrowd();
    this.fx = new Particles(scene, 5000, THREE.AdditiveBlending);
    this.smoke = new Particles(scene, 3500, THREE.NormalBlending);
    this.sky = new Particles(scene, 6000, THREE.AdditiveBlending); // fireworks
    this.confetti = this.buildConfetti();
    this.robots = [new Robot(scene, LOOKS.you, 1), new Robot(scene, LOOKS.enemy, -1)];
    this.transients = []; // meshes that live for a moment: beams, rockets, flashes, rings
    this.lightPool = Array.from({ length: 6 }, () => { const L = new THREE.PointLight(0xffffff, 0, 9, 2); scene.add(L); return L; });
    this.followSpot = new THREE.SpotLight(0xfff1dc, 0, 30, 0.32, 0.6, 1.2); scene.add(this.followSpot, this.followSpot.target);
    this.events = []; // timed callbacks for the turn being played
    this.shake = 0; this.cheer = 0; this.hype = 0; this.focus = 0; this.attacking = false;
    this.timeScale = 1; this.slowmo = null; this.cine = null; this.debris = []; this.realT = 0; this.winner = null;
    this.sfx = new Sfx(); this.soundOn = true;

    // bloom: glows, flames and beams bleed light
    this.composer = new EffectComposer(r);
    this.composer.addPass(new RenderPass(scene, cam));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w / 2, h / 2), 0.9, 0.5, 2.6);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    // HTML overlay: action chips and floating numbers
    this.overlay = document.createElement('div');
    this.overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;font-family:"JetBrains Mono",ui-monospace,monospace';
    container.appendChild(this.overlay);
    this.chips = [0, 1].map((i) => {
      const c = document.createElement('div');
      c.style.cssText = `position:absolute;transform:translate(-50%,-100%);padding:5px 12px;border-radius:99px;font-size:13px;font-weight:600;letter-spacing:.04em;white-space:nowrap;background:rgba(10,8,16,.8);border:1px solid ${i ? '#a06ff6' : '#fd8925'};color:${i ? '#c9a8ff' : '#ffb552'};opacity:0;transition:opacity .15s`;
      this.overlay.appendChild(c); return c;
    });

    // knockout: letterbox bars and a title
    this.bars = [0, 1].map((k) => { const b = document.createElement('div'); b.style.cssText = `position:absolute;left:0;right:0;${k ? 'bottom' : 'top'}:0;height:0;background:#000`; this.overlay.appendChild(b); return b; });
    this.koTitle = document.createElement('div');
    this.koTitle.style.cssText = 'position:absolute;left:50%;top:22%;transform:translate(-50%,-50%);font-family:"Zalando Sans",system-ui,sans-serif;font-weight:700;letter-spacing:.06em;color:#fff;opacity:0;white-space:nowrap;text-shadow:0 0 30px rgba(255,120,60,.7),0 4px 24px rgba(0,0,0,.9)';
    this.koTitle.textContent = 'KNOCKOUT'; this.overlay.appendChild(this.koTitle);
    this.finishTitle = this.koTitle.cloneNode(); this.finishTitle.style.top = '24%'; this.finishTitle.style.color = '#ffd9a8';
    this.finishTitle.style.textShadow = '0 0 40px rgba(255,40,20,.85),0 4px 24px rgba(0,0,0,.95)';
    this.finishTitle.textContent = 'FINAL BLOW'; this.overlay.appendChild(this.finishTitle);
    this.sdTitle = this.koTitle.cloneNode(); this.sdTitle.style.top = '30%'; this.sdTitle.style.color = '#cfeaff';
    this.sdTitle.style.textShadow = '0 0 40px rgba(80,170,255,.9),0 4px 24px rgba(0,0,0,.95)';
    this.sdTitle.textContent = 'SUDDEN DEATH'; this.overlay.appendChild(this.sdTitle); this.sdT = -1e9;
    for (const ps of [this.fx, this.smoke, this.flashes, this.confetti, this.sky]) ps.points.material.uniforms.uScale.value = h * 1.15;
    this.state = null;
    this.clock = new THREE.Clock();
    this.turnT = 0; this.turnSpeed = 1; this.playing = false;
    new ResizeObserver(() => this.resize()).observe(container);
    const loop = () => { requestAnimationFrame(loop); if (this.active && !this.manual) this.frame(); };
    loop();
  }

  // Run the arena forward by a number of seconds in fixed steps, then draw once.
  advance(seconds) { const n = Math.max(1, Math.round(seconds * 60)); for (let k = 0; k < n; k++) this.frame(1 / 60, k < n - 1); }

  // dress a corner in an opponent's build (by enemy id); the bot is rebuilt only when the look changes
  setLook(i, id) {
    const look = lookFor(id), old = this.robots[i];
    if (old.look === look) return;
    this.scene.remove(old.root);
    old.root.traverse((o) => { o.geometry?.dispose?.(); });
    this.robots[i] = new Robot(this.scene, look, i ? -1 : 1);
    this.robots[i].root.position.copy(old.root.position); this.robots[i].x = old.x;
  }
  setActive(on) { this.active = on; this.sfx.setEnabled(on && this.soundOn); if (on) { this.clock.getDelta(); this.resize(); } }
  setSound(on) { this.soundOn = on; this.sfx.setEnabled(on && this.active); }
  // a sound, panned to where it happens
  snd(name, o = {}, at) { const x = at?.x ?? at ?? 0; this.sfx.play(name, { pan: x / 9, ...o }); }
  voice(R) { return this.robots.indexOf(R); }
  setNames() {}

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h); this.composer.setSize(w, h);
    for (const ps of [this.fx, this.smoke, this.flashes, this.confetti, this.sky]) if (ps) ps.points.material.uniforms.uScale.value = h * 1.15;
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  // ---- the set -------------------------------------------------------------------------------
  buildRing() {
    const s = this.scene;
    // arena floor
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), new THREE.MeshStandardMaterial({ color: 0x0c0b10, roughness: 0.85 }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -1.3; floor.receiveShadow = true; s.add(floor);
    // the canvas: off-white, scuffed, with the event mark
    const mat = canvasTexture(1024, 1024, (g, w, h) => {
      g.fillStyle = '#a9a5a0'; g.fillRect(0, 0, w, h);
      for (let k = 0; k < 2600; k++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.035})`; g.fillRect(Math.random() * w, Math.random() * h, rand(1, 6), rand(1, 6)); }
      g.strokeStyle = 'rgba(25,25,25,.16)'; g.lineWidth = 6; g.strokeRect(40, 40, w - 80, h - 80);
      g.save(); g.translate(w / 2, h / 2);
      g.fillStyle = 'rgba(255,145,172,.85)'; g.beginPath(); g.arc(0, 0, 150, 0, TAU); g.fill();
      g.fillStyle = '#191919'; g.font = '600 64px "Zalando Sans", system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('BATTLE', 0, -30); g.fillText('BOTS', 0, 38);
      g.restore();
      // lane marks: ten spots the bots stand on
      g.fillStyle = 'rgba(25,25,25,.12)';
      for (let i = 0; i < 10; i++) { const x = w / 2 + laneX(i) / (RING * 2) * w; g.fillRect(x - 3, h / 2 + 200, 6, 40); g.fillRect(x - 3, h / 2 - 240, 6, 40); }
    });
    const canvas = new THREE.Mesh(new THREE.BoxGeometry(RING * 2 + 1, 1.3, RING * 2 + 1), [
      new THREE.MeshStandardMaterial({ color: 0x17151c, roughness: 0.7 }), new THREE.MeshStandardMaterial({ color: 0x17151c, roughness: 0.7 }),
      new THREE.MeshStandardMaterial({ map: mat, roughness: 0.95 }), new THREE.MeshStandardMaterial({ color: 0x17151c }),
      new THREE.MeshStandardMaterial({ color: 0x17151c, roughness: 0.7 }), new THREE.MeshStandardMaterial({ color: 0x17151c, roughness: 0.7 }),
    ]);
    canvas.position.y = -0.65; canvas.receiveShadow = true; s.add(canvas);
    // apron skirt with the two corner colors
    const skirt = canvasTexture(1024, 64, (g, w, h) => { g.fillStyle = '#121016'; g.fillRect(0, 0, w, h); g.fillStyle = '#fd8925'; g.fillRect(0, h - 10, w / 2, 10); g.fillStyle = '#a06ff6'; g.fillRect(w / 2, h - 10, w / 2, 10); });
    for (let k = 0; k < 4; k++) {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(RING * 2 + 1, 1.3), new THREE.MeshStandardMaterial({ map: skirt, roughness: 0.8 }));
      const a = (k / 4) * TAU; p.position.set(Math.sin(a) * (RING + 0.51), -0.65, Math.cos(a) * (RING + 0.51)); p.rotation.y = a; s.add(p);
    }
    // posts, turnbuckle pads and ropes
    const postMat = metal(0xb9bec8, 0.25, 0.9);
    const corners = [[-1, 1, 0xfd8925], [1, -1, 0xa06ff6], [1, 1, 0xf3f1ee], [-1, -1, 0xf3f1ee]];
    for (const [sx, sz, c] of corners) {
      const post = cyl(0.12, 0.12, 2.6, postMat); post.position.set(sx * RING, 1.3, sz * RING); s.add(shadow(post));
      const pad = box(0.5, 1.9, 0.5, new THREE.MeshStandardMaterial({ color: c, roughness: 0.6 }), 0.1); pad.position.set(sx * (RING - 0.25), 1.15, sz * (RING - 0.25)); s.add(shadow(pad));
    }
    const ropeMat = new THREE.MeshStandardMaterial({ color: 0xf4f2ef, roughness: 0.5 });
    const ropeRed = new THREE.MeshStandardMaterial({ color: 0xd8344a, roughness: 0.5 });
    this.ropeMats = [ropeMat, ropeRed]; // they crackle blue in sudden death
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * TAU;
      for (let level = 0; level < 3; level++) {
        const y = 0.55 + level * 0.62, pts = [];
        for (let q = 0; q <= 12; q++) { const u = q / 12 * 2 - 1; pts.push(new THREE.Vector3(u * RING, y - (1 - u * u) * 0.07, RING)); }
        const rope = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.05, 8), level === 1 ? ropeRed : ropeMat);
        const g = new THREE.Group(); g.add(rope); g.rotation.y = a; s.add(shadow(g));
      }
    }
    // steps of the stands base
    const base = new THREE.Mesh(new THREE.BoxGeometry(70, 0.1, 70), new THREE.MeshStandardMaterial({ color: 0x0f0d13, roughness: 0.9 }));
    base.position.y = -1.25; s.add(base);
  }

  buildLights() {
    const s = this.scene;
    s.add(new THREE.AmbientLight(0x3a3550, 0.35));
    s.add(new THREE.HemisphereLight(0x8890b0, 0x100c08, 0.25));
    // the lighting rig over the ring
    const truss = new THREE.Group(), tm = metal(0x24242a, 0.5, 0.8);
    for (let k = 0; k < 4; k++) { const a = (k / 4) * TAU, bar = box(RING * 2 + 3, 0.35, 0.35, tm); bar.position.set(Math.sin(a) * (RING + 1.5), 13, Math.cos(a) * (RING + 1.5)); bar.rotation.y = a; truss.add(bar); }
    s.add(truss);
    const key = (x, z, color, intensity, cast) => {
      const L = new THREE.SpotLight(color, intensity, 60, 0.42, 0.5, 1.4);
      L.position.set(x, 13, z); L.target.position.set(x * 0.15, 0, z * 0.15);
      if (cast) { L.castShadow = true; L.shadow.mapSize.set(1024, 1024); L.shadow.bias = -0.0004; L.shadow.radius = 4; }
      s.add(L, L.target);
      // the fixture and a soft beam of light through the haze
      const can = cyl(0.3, 0.42, 0.6, metal(0x111114, 0.6, 0.7), 14); can.position.set(x, 12.6, z); s.add(can);
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.36, 20), glow(color, 6)); lens.position.set(x, 12.28, z); lens.rotation.x = Math.PI / 2; s.add(lens);
      const beam = new THREE.Mesh(new THREE.ConeGeometry(4.2, 13, 32, 1, true), new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color(color) } },
        vertexShader: 'varying float vY; varying vec3 vN; varying vec3 vV; void main(){ vY = position.y; vec4 wp = modelMatrix*vec4(position,1.0); vN = normalize(mat3(modelMatrix)*normal); vV = normalize(cameraPosition-wp.xyz); gl_Position = projectionMatrix*viewMatrix*wp; }',
        fragmentShader: 'uniform vec3 uColor; varying float vY; varying vec3 vN; varying vec3 vV; void main(){ float h = clamp((vY+6.5)/13.0,0.0,1.0); float f = pow(abs(dot(vN,vV)),1.5); float a = 0.02*h*h*f; gl_FragColor = vec4(uColor*a, a); }',
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      }));
      const from = new THREE.Vector3(x, 12.3, z), to = new THREE.Vector3(x * 0.15, 0, z * 0.15);
      beam.position.copy(from).add(to).multiplyScalar(0.5);
      beam.lookAt(to); beam.rotateX(-Math.PI / 2);
      s.add(beam);
      return L;
    };
    key(-6, 6, 0xfff1dc, 210, true); key(6, -6, 0xfff1dc, 210, true);
    key(6, 6, 0xffe6c8, 150, false); key(-6, -6, 0xffe6c8, 150, false);
    // corner color washes: orange behind the player, purple behind the enemy
    const wash = (x, color) => { const L = new THREE.PointLight(color, 14, 18, 1.6); L.position.set(x, 3.5, 0); s.add(L); };
    wash(-RING - 1, 0xfd8925); wash(RING + 1, 0xa06ff6);
    // a soft fill from the broadcast camera side so the robots' fronts read
    const fill = new THREE.DirectionalLight(0xdfe6ff, 0.9); fill.position.set(0, 6, 16); s.add(fill);
    // a dim spill over the crowd
    const spill = new THREE.PointLight(0x6a64a0, 40, 60, 1.4); spill.position.set(0, 16, 0); s.add(spill);
  }

  buildCrowd() {
    const s = this.scene, rows = 9, seats = [];
    const standMat = new THREE.MeshStandardMaterial({ color: 0x15131a, roughness: 0.9 });
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * TAU, rot = new THREE.Matrix4().makeRotationY(a);
      for (let r = 0; r < rows; r++) {
        const d = RING + 4 + r * 1.15, y = -1.2 + r * 0.62, half = d + 0.5;
        const step = new THREE.Mesh(new THREE.BoxGeometry(half * 2, 0.62 * (r + 1), 1.15), standMat);
        step.position.set(0, -1.2 + 0.31 * (r + 1) - 0.01, d).applyMatrix4(rot); step.rotation.y = a; step.receiveShadow = true; s.add(step);
        for (let x = -half + 0.55; x < half - 0.4; x += 0.72) {
          if (Math.abs(x) < 1.6 && r < 2 && k % 2 === 0) continue; // an aisle
          if (Math.random() < 0.08) continue; // empty seats
          seats.push({ p: new THREE.Vector3(x + rand(-0.08, 0.08), y + 0.62 * 0 + 0.0, d - 0.1).applyMatrix4(rot), a, phase: rand(0, TAU), amp: rand(0.5, 1.2), row: r });
        }
      }
    }
    const n = seats.length;
    const bodyG = new THREE.CapsuleGeometry(0.2, 0.42, 4, 8); bodyG.translate(0, 0.42, 0);
    const headG = new THREE.SphereGeometry(0.15, 10, 8); headG.translate(0, 0.98, 0);
    const bodies = new THREE.InstancedMesh(bodyG, new THREE.MeshStandardMaterial({ roughness: 0.85 }), n);
    const heads = new THREE.InstancedMesh(headG, new THREE.MeshStandardMaterial({ roughness: 0.7 }), n);
    const shirts = [0x2d4b8f, 0x8f2d3c, 0x2f7a5a, 0xd0c9be, 0x3b3b40, 0xfd8925, 0xa06ff6, 0x1f1f24, 0x6b4a2f, 0xff91ac, 0x4d6e8a];
    const skins = [0xf1c8a8, 0xd9a47e, 0xb57b55, 0x8d5a3b, 0x5e3a26, 0xe8b890];
    const c = new THREE.Color();
    seats.forEach((st, i) => {
      bodies.setColorAt(i, c.setHex(shirts[(Math.random() * shirts.length) | 0]).multiplyScalar(rand(0.55, 1)));
      heads.setColorAt(i, c.setHex(skins[(Math.random() * skins.length) | 0]));
    });
    // arms: two thin capsules per person, raised as the crowd gets louder
    const armG = new THREE.CapsuleGeometry(0.06, 0.42, 3, 6); armG.translate(0, 0.27, 0);
    const arms = new THREE.InstancedMesh(armG, new THREE.MeshStandardMaterial({ roughness: 0.8 }), n * 2);
    seats.forEach((st, i) => { bodies.getColorAt(i, c); arms.setColorAt(i * 2, c); arms.setColorAt(i * 2 + 1, c); st.fan = Math.random(); st.side = Math.random() < 0.5 ? 0 : 1; });
    for (const im of [bodies, heads, arms]) im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    s.add(bodies, heads, arms);
    this.crowd = { seats, bodies, heads, arms, m: new THREE.Matrix4(), q: new THREE.Quaternion(), q2: new THREE.Quaternion(), sc: new THREE.Vector3(1, 1, 1), e: new THREE.Euler() };
    // phone and camera flashes
    this.flashes = new Particles(s, 200, THREE.AdditiveBlending);
  }

  // cheer: short bursts on big moments; hype: the level of the room (buzzing in a fight, wild after a knockout)
  updateCrowd(t, dt) {
    const C = this.crowd;
    const want = this.winner != null ? 1 : this.intro ? 0.5 : this.playing || this.fightOn ? 0.38 : 0.1;
    this.hype += (want - this.hype) * Math.min(1, dt * (want > this.hype ? 3 : 0.6));
    const cheer = Math.min(1, Math.max(this.cheer, this.hype));
    const up = new THREE.Vector3(0, 1, 0), side = new THREE.Vector3(), out = new THREE.Vector3();
    for (let i = 0; i < C.seats.length; i++) {
      const st = C.seats[i];
      // the more excited they are, the more of them are on their feet and jumping
      const excited = clamp01((cheer - st.fan * 0.6) * 2.2);
      const speed = 2.4 + excited * 5.5;
      const bob = Math.max(0, Math.sin(t * speed + st.phase)) * (0.04 + excited * 0.38) * st.amp;
      C.q.setFromAxisAngle(up, st.a + Math.PI);
      const p = st.p.clone(); p.y += bob + excited * 0.12;
      C.m.compose(p, C.q, C.sc);
      C.bodies.setMatrixAt(i, C.m); C.heads.setMatrixAt(i, C.m);
      // arms: down at the sides when calm, pumping overhead when excited
      side.set(Math.cos(st.a), 0, -Math.sin(st.a));
      for (let k = 0; k < 2; k++) {
        const sgn = k ? 1 : -1;
        const pump = excited > 0.05 ? Math.sin(t * speed * (k === st.side ? 1 : 1.07) + st.phase + k) * 0.35 : 0;
        const raise = (st.fan < 0.15 && excited < 0.2 ? 0 : excited) * (2.7 + pump) ; // radians from hanging down
        const sp = p.clone().addScaledVector(side, sgn * 0.24); sp.y += 0.72;
        C.e.set(0, st.a + Math.PI, Math.PI + sgn * (raise > 0.1 ? Math.min(Math.PI - 0.25, raise) : 0.12), 'YXZ');
        C.q2.setFromEuler(C.e);
        C.m.compose(sp, C.q2, C.sc);
        C.arms.setMatrixAt(i * 2 + k, C.m);
      }
    }
    C.bodies.instanceMatrix.needsUpdate = C.heads.instanceMatrix.needsUpdate = C.arms.instanceMatrix.needsUpdate = true;
    // phone and camera flashes, a storm of them after a knockout
    const nFlash = dt * (1.5 + cheer * 25 + (this.winner != null ? 40 : 0));
    for (let q = Math.floor(nFlash) + (Math.random() < nFlash % 1 ? 1 : 0); q > 0; q--) {
      const st = C.seats[(Math.random() * C.seats.length) | 0];
      this.flashes.emit(1, { pos: st.p.clone().add(new THREE.Vector3(0, 1.1, 0)), speed: [0, 0], life: [0.08, 0.14], size: [0.9, 1.3], grow: 0.5, ramp: 'spark' });
    }
    this.flashes.update(dt);
    this.cheer = Math.max(0, this.cheer - dt * 0.7);
  }

  buildConfetti() {
    const P = new Particles(this.scene, 2500, THREE.NormalBlending);
    P.points.material.fragmentShader = P.points.material.fragmentShader.replace('float a = smoothstep(0.5, 0.0, d); a *= a;', 'float a = step(abs(gl_PointCoord.x - 0.5), 0.5) * step(abs(gl_PointCoord.y - 0.5), 0.22);');
    P.points.material.depthWrite = true;
    return P;
  }
  confettiBurst(colorIdx) {
    // cannons on the four corner posts fire over the ring in the winner's colors
    for (const [sx, sz] of [[-1, 1], [1, -1], [1, 1], [-1, -1]]) {
      const pos = new THREE.Vector3(sx * RING, 2.8, sz * RING), dir = new THREE.Vector3(-sx * 0.45, 1, -sz * 0.45);
      this.confetti.emit(220, { pos, dir, spread: 0.45, speed: [7, 13], life: [3.5, 5.5], size: [0.045, 0.07], grow: 1, ramp: colorIdx ? 'confettiB' : 'confettiA', gravity: -3.2, drag: 1.6, posJitter: 0.2 });
      this.confetti.emit(70, { pos, dir, spread: 0.45, speed: [7, 13], life: [3.5, 5.5], size: [0.045, 0.07], grow: 1, ramp: 'confettiW', gravity: -3.2, drag: 1.6, posJitter: 0.2 });
      this.burst(pos, 'spark', 30, 6, { dir, spread: 0.4 });
    }
  }

  // ---- state -------------------------------------------------------------------------------
  // scars (optional): the damage each bot carries into this state, from scarsFrom(turns, k).
  // Pass them whenever you jump to a state; playTurn keeps the damage it builds up as it goes.
  setState(st, scars) {
    this.state = st;
    this.events = []; this.playing = false;
    for (const tr of this.transients) { if (tr.pooled) tr.mesh.intensity = 0; else if (tr.mesh) this.scene.remove(tr.mesh); if (tr.html) tr.html.remove(); } this.transients = [];
    if (scars) {
      for (const d of this.debris) this.scene.remove(d.mesh);
      this.debris = []; this.winner = null; this.fightOn = false; this.confetti.life.fill(0); this.sky.life.fill(0);
    }
    this.intro = null;
    this.slowmo = null; this.cine = null; this.koT = null; this.finishing = null; this.choosing = null; this.onChooseCancel?.(); this.sdT = -1e9; this.suddenDeath = false; this.finishTitle.style.opacity = 0; this.timeScale = 1; if (this.followSpot) this.followSpot.intensity = 0; this.koTitle.style.opacity = 0; this.bars.forEach((b) => (b.style.height = 0));
    st.forEach((b, i) => {
      const R = this.robots[i];
      if (b.maxHp) R.maxHp = b.maxHp;
      R.maxHp = Math.max(R.maxHp ?? 100, b.hp); R.hp = b.hp;
      if (R.fall?.rocket) { R.fall.rocket.removeFromParent(); R.fall.rocket = null; }
      R.root.visible = true; R.body.rotation.set(0, 0, 0); R.body.position.y = 0; R.dazed = null; R.ent = null; R.frozenSolid = false; R.antenna.position.y = 0; R.antenna.rotation.x = 0;
      R.x = laneX(b.position); R.root.position.set(R.x, 0, 0); R.root.rotation.z = 0;
      R.ko = 0; R.fall = null; R.anim = null; R.setWeapon(null); R.shield = null; R.flaming = null; R.hurtT = 0;
      R.burning = b.burn > 0; R.frozen = b.frozen > 0; R.iceT = R.frozen ? 1 : 0;
      for (const k of ['energy', 'heat', 'kinetic']) R.shields[k].visible = false;
      if (scars) R.setScars(scars[i], true);
    });
    // a knocked-out bot lies where the knockout would have thrown it
    st.forEach((b, i) => {
      if (b.hp > 0) return;
      const R = this.robots[i], other = this.robots[1 - i];
      this.startFall(R, Math.sign(R.x - other.x) || -R.facing, true);
      for (let k = 0; k < 400 && !R.fall.settled; k++) this.stepFall(R, 1 / 60, true);
      R.ko = 1; R.scars.lost = Math.min(R.parts.length, R.scars.lost + 2); R.parts.forEach((p, k) => (p.visible = k >= R.scars.lost));
    });
    const dead = st.map((b) => b.hp <= 0);
    if (scars && dead.some(Boolean)) { this.winner = dead[0] && dead[1] ? 'draw' : dead[0] ? 1 : 0; this.hype = 1; }
    this.chips.forEach((c) => (c.style.opacity = 0));
  }

  // ---- the ring walk ------------------------------------------------------------------------
  playIntro(st, speed = 1) {
    this.setState(st, NO_SCARS());
    this.intro = { t: 0, speed, landed: [false, false] };
    this.hype = 0.15; this.robots.forEach((R) => (R.introStep = -1));
    return INTRO * 1000 / speed;
  }

  poseIntro(R, i, T, dt) {
    const t = this.intro.t - i * 0.35; // the enemy comes out a beat later
    const s = -R.facing, home = R.x, L = R.legs, Ar = R.arms;
    const face = R.facing > 0 ? Math.PI / 2 : -Math.PI / 2;
    let x = s * 9.3, y = -1.3, z = 5, rotY = Math.PI, walk = 0, bob = 0, crouch = 0, lean = 0, roll = 0;
    let sh0 = -0.25, el0 = -0.4, sh1 = -0.25, el1 = -0.4, z0 = -0.15, z1 = 0.15, spine = 0.04;
    // 1. out of the tunnel and along the ringside
    const uw = seg(t, 0, 2.0);
    z = 5 - 4.6 * eio(uw); walk = uw < 1 && t > 0 ? Math.sin(uw * Math.PI * 5) : 0; bob = Math.abs(walk) * 0.07;
    const sn = uw < 1 && t > 0 ? Math.floor(uw * 5) : -1; if (sn >= 0 && sn !== R.introStep) { R.introStep = sn; this.snd('step', { gap: 0.05 }, x); }
    sh0 = -0.25 - walk * 0.4; sh1 = -0.25 + walk * 0.4;
    // 2. turn to the ring
    const ut = seg(t, 2.0, 2.35);
    rotY = Math.PI + (face + (R.facing > 0 ? 0 : TAU) - Math.PI) * eio(ut);
    // 3. hop the ropes
    const uc = seg(t, 2.35, 2.55), uh = seg(t, 2.55, 3.45);
    crouch = Math.sin(uc * Math.PI * 0.5) * (1 - uh) * 0.35;
    if (uh > 0) {
      x = s * 9.3 + (home - s * 9.3) * uh; z = 0.4 * (1 - uh);
      y = -1.3 + 1.3 * uh + Math.sin(uh * Math.PI) * 3.3; crouch = 0;
      sh0 = sh1 = -2.6 * Math.sin(uh * Math.PI); el0 = el1 = -0.3;
      L[0].hip.rotation.x = -0.9 * Math.sin(uh * Math.PI); L[1].hip.rotation.x = -0.9 * Math.sin(uh * Math.PI);
    }
    if (uh >= 1 && !this.intro.landed[i]) {
      this.intro.landed[i] = true; this.cheer = Math.max(this.cheer, 0.85); this.shake = Math.max(this.shake, 0.18);
      this.snd('thud', { big: 0.7, gap: 0 }, home); if (i === 1) this.sfx.play('roar', { big: 0.7 });
      this.smoke.emit(30, { pos: new THREE.Vector3(home, 0.1, 0), posJitter: 0.6, dir: new THREE.Vector3(0, 0.3, 0), spread: 1, speed: [0.8, 2.2], life: [0.8, 1.4], size: [0.4, 0.7], grow: 2.5, drag: 2.5, gravity: 0.2, ramp: 'dust' });
    }
    const land = uh >= 1 ? Math.max(0, 1 - (t - 3.45) / 0.25) : 0;
    crouch += land * 0.3;
    // 4-5. the opponents each have their own routine (see entrance); everyone else plays to the crowd and shadow-boxes
    const kind = i === 1 ? R.look.head : null;
    const custom = ['bucket', 'cyclops', 'dome', 'horned', 'monocle', 'smooth'].includes(kind);
    let kneel = 0, neckX = null, neckZ = 0;
    if (custom && t >= 3.6) {
      const P = { sh0, el0, sh1, el1, z0, z1, spine, lean, roll, bob, crouch, x: home, rotY: face + (R.facing > 0 ? 0 : TAU), kneel: 0, neckX: null, neckZ: 0 };
      this.entrance(R, kind, t - 3.6, P, face);
      ({ sh0, el0, sh1, el1, z0, z1, spine, lean, roll, bob, crouch, x, rotY, kneel, neckX, neckZ } = P);
    }
    // 4. arms up to the crowd, turned toward the cameras
    const ua = custom ? 0 : seg(t, 3.6, 5.0);
    if (ua > 0 && ua < 1) {
      const k = Math.sin(ua * Math.PI);
      sh0 = sh1 = -2.9 * Math.min(1, k * 2) + Math.sin(t * 9) * 0.25 * k; el0 = el1 = -0.2;
      z0 = -0.45 * k; z1 = 0.45 * k; bob = Math.abs(Math.sin(t * 9)) * 0.08 * k;
      rotY = face - R.facing * 0.55 * k + (R.facing > 0 ? 0 : TAU);
    }
    // 5. shadow-boxing: jabs, a hook, bobbing and weaving, light on its feet
    const ub = custom ? 0 : seg(t, 5.0, 7.9);
    if (ub > 0 && ub < 1) {
      const fade = Math.min(1, ub * 6, (1 - ub) * 6), tb = t - 5.0;
      const jab = (ph) => Math.max(0, Math.sin(tb * 7.5 + ph)) ** 3;
      const j0 = jab(0), j1 = jab(Math.PI * 0.85 + i);
      sh0 = -0.9 - j0 * 0.75 * fade; el0 = -1.3 + j0 * 1.25 * fade;
      sh1 = -0.8 - j1 * 0.8 * fade; el1 = -1.4 + j1 * 1.3 * fade;
      roll = Math.sin(tb * 3.1 + i) * 0.12 * fade; lean = 0.08 + Math.sin(tb * 2.3) * 0.05 * fade;
      bob = Math.abs(Math.sin(tb * 7.5)) * 0.06 * fade; crouch = (0.08 + Math.max(0, Math.sin(tb * 1.7 + i)) * 0.15) * fade;
      x = home + Math.sin(tb * 2.1 + i * 2) * 0.28 * fade * R.facing;
      z0 = z1 = 0; spine = 0.06 + (j0 + j1) * 0.06;
    } else if (t >= 7.9 && !custom) { sh0 = -0.9; el0 = -1.3; sh1 = -0.8; el1 = -1.4; z0 = z1 = 0; spine = 0.06; x = home; }
    R.root.position.set(x, y, z); R.root.rotation.set(0, rotY, 0);
    R.body.position.y = bob - crouch * 0.5; R.body.rotation.set(lean, 0, roll);
    R.torso.rotation.x = spine;
    if (kneel > 0) {
      // down on one knee: the front leg bent at a right angle, the back knee on the canvas
      L[0].hip.rotation.x = -1.5 * kneel - 0.15 * (1 - kneel); L[0].knee.rotation.x = 1.5 * kneel + 0.3 * (1 - kneel);
      L[1].hip.rotation.x = 0.1 * kneel - 0.15 * (1 - kneel); L[1].knee.rotation.x = 1.55 * kneel + 0.3 * (1 - kneel);
      R.body.position.y -= 0.5 * kneel;
    } else if (uh <= 0 || uh >= 1) {
      L[0].hip.rotation.x = walk * 0.6 - 0.15 - crouch * 1.1; L[1].hip.rotation.x = -walk * 0.6 - 0.15 - crouch * 1.1;
      L[0].knee.rotation.x = 0.3 + Math.max(0, walk) * 0.6 + crouch * 2; L[1].knee.rotation.x = 0.3 + Math.max(0, -walk) * 0.6 + crouch * 2;
    } else { L[0].knee.rotation.x = L[1].knee.rotation.x = 1.2 * Math.sin(uh * Math.PI); }
    Ar[0].shoulder.rotation.set(sh0, 0, z0); Ar[0].elbow.rotation.x = el0;
    Ar[1].shoulder.rotation.set(sh1, 0, z1); Ar[1].elbow.rotation.x = el1;
    R.neck.rotation.set(neckX ?? -spine * 0.5, 0, neckZ);
    for (const m of R.flashMats) m.emissive.setRGB(0, 0, 0);
    R.iceShell.visible = false;
    R.coreMat.emissiveIntensity = (2.5 + Math.sin(T * 3) * 0.5) * 2.4;
    R.root.updateMatrixWorld(true);
    this.damageFx(R, dt, this.now, 0);
  }

  // each opponent's entrance, after it lands in the ring (u: seconds since, about 4.3 in all).
  // P holds the pose to fill in; anything left alone stays as the ring-walk left it.
  entrance(R, kind, u, P, face) {
    const toCrowd = (k) => { P.rotY = face - R.facing * 0.6 * k + (R.facing > 0 ? 0 : TAU); };
    const guard = () => { P.sh0 = -0.9; P.el0 = -1.3; P.sh1 = -0.8; P.el1 = -1.4; P.z0 = P.z1 = 0; P.spine = 0.06; };
    const once = (key, fn) => { R.ent ??= {}; if (!R.ent[key]) { R.ent[key] = true; fn(); } };
    const env = (a, b) => { const k = seg(u, a, b); return k > 0 && k < 1 ? Math.min(1, k * 5, (1 - k) * 5) : 0; };
    const head = () => R.headWorld(), chest = () => R.chestWorld(), feet = () => new THREE.Vector3(R.root.position.x, 0.1, R.root.position.z);
    const dust = (n = 30) => this.smoke.emit(n, { pos: feet(), posJitter: 0.6, dir: new THREE.Vector3(0, 0.3, 0), spread: 1, speed: [0.8, 2.4], life: [0.7, 1.3], size: [0.4, 0.7], grow: 2.5, drag: 2.5, gravity: 0.2, ramp: 'dust' });
    guard();
    if (kind === 'bucket') {
      // waves to the crowd, knocks on its own target, then wobbles and nearly goes over
      const w = env(0, 1.4); toCrowd(w);
      P.sh1 = -0.8 + (-2.0 - Math.sin(u * 14) * 0.3 + 0.8) * w; P.el1 = -1.4 + 1.1 * w; P.z1 = 0.4 * w;
      const k = env(1.5, 2.5), knock = Math.max(0, Math.sin((u - 1.5) * 18)) * k;
      P.sh0 = -0.9 - 0.4 * k; P.el0 = -1.3 - 0.6 * k - knock * 0.25; P.z0 = 0.5 * k; P.neckX = 0.45 * k;
      if (k > 0.5) for (const [key, at] of [['k1', 1.7], ['k2', 1.95], ['k3', 2.2]]) if (u > at) once(key, () => this.snd('clang', { gain: 0.5, soft: 1 }, R.x));
      const wb = env(2.6, 3.9), ph = (u - 2.6) * 6;
      P.lean = -0.35 * Math.sin(ph) * wb; P.roll = 0.2 * Math.sin(ph * 1.3) * wb;
      P.sh0 += -1.8 * wb * Math.abs(Math.sin(ph * 2)); P.sh1 += -1.8 * wb * Math.abs(Math.cos(ph * 2)); P.z0 -= 0.7 * wb; P.z1 += 0.7 * wb;
      if (u > 3.0) once('wob', () => this.snd('step', { heavy: 1.4, gap: 0 }, R.x));
    } else if (kind === 'cyclops') {
      // down on one knee, a laser shot into the rafters, then blows the smoke off its barrel
      const k = env(0.1, 2.6); P.kneel = k;
      const aim = eo(clamp01((u - 0.5) / 0.4)) * k; P.sh0 = -0.9 + (-1.75 + 0.9) * aim; P.el0 = -1.3 + 1.25 * aim; P.spine = 0.06 - 0.25 * aim; P.neckX = -0.3 * aim;
      if (u > 1.25) once('shot', () => {
        R.setWeapon('laser'); R.weaponShow = 1;
        const from = R.muzzleWorld(), to = from.clone().add(new THREE.Vector3(R.facing * 3, 14, 0));
        const m = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, from.distanceTo(to), 8, 1, true), new THREE.MeshBasicMaterial({ color: 0x9ffff0, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
        m.position.copy(from).lerp(to, 0.5); m.lookAt(to); m.rotateX(Math.PI / 2); this.scene.add(m); this.transients.push({ mesh: m, t0: this.now, life: 220, fade: true, thin: true });
        this.snd('laser', { gap: 0 }, R.x); this.light(from, 0x8ffff0, 40, 200); this.burst(from, 'spark', 20, 3);
      });
      if (u > 2.6) once('away', () => R.setWeapon(null));
      const blow = env(2.8, 3.8); P.sh0 = P.sh0 * (1 - blow) + -1.4 * blow; P.el0 = P.el0 * (1 - blow) + -2.0 * blow; P.neckX = (P.neckX ?? 0) * (1 - blow) + 0.25 * blow;
      if (blow > 0.6) once('puff', () => this.smoke.emit(8, { pos: R.arms[0].hand.localToWorld(new THREE.Vector3()), posJitter: 0.05, dir: new THREE.Vector3(0, 1, 0), spread: 0.3, speed: [0.3, 0.7], life: [0.8, 1.4], size: [0.12, 0.2], grow: 2.5, ramp: 'smoke' }));
    } else if (kind === 'dome') {
      // into the shell, out flexing, then two big stomps
      const tuck = env(0, 1.2); P.crouch = 0.55 * tuck; P.neckX = 0.6 * tuck; P.sh0 = -0.9 + 0.5 * tuck; P.sh1 = -0.8 + 0.4 * tuck; P.el0 = -1.3 - 0.5 * tuck; P.el1 = -1.4 - 0.4 * tuck; P.spine = 0.06 + 0.4 * tuck;
      const flex = env(1.2, 2.3); toCrowd(flex * 0.6);
      P.sh0 += (-1.6 + 0.9) * flex; P.sh1 += (-1.6 + 0.8) * flex; P.el0 += (-1.6 + 1.3) * flex; P.el1 += (-1.6 + 1.4) * flex; P.z0 -= 0.9 * flex; P.z1 += 0.9 * flex; P.spine -= 0.2 * flex;
      if (u > 1.3) once('pop', () => { this.snd('clang', { gain: 0.8 }, R.x); this.cheer = Math.max(this.cheer, 0.8); });
      for (const [key, a] of [['s1', 2.5], ['s2', 3.2]]) {
        const st = env(a, a + 0.55); P.crouch = Math.max(P.crouch, 0.35 * st); P.roll = (key === 's1' ? 1 : -1) * 0.12 * st; P.bob = 0.12 * Math.sin(seg(u, a, a + 0.55) * Math.PI) * st;
        if (u > a + 0.3) once(key, () => { this.snd('thud', { big: 0.9, gap: 0 }, R.x); dust(36); this.shake = Math.max(this.shake, 0.3); });
      }
    } else if (kind === 'horned') {
      // pounds its chest, throws its arms back and roars, then slams both fists into the canvas
      const pound = env(0, 1.6), a = Math.sin(u * 16), b = Math.sin(u * 16 + Math.PI);
      P.sh0 = -0.9 + (-1.2 + 0.9 - Math.max(0, a) * 0.5) * pound; P.el0 = -1.3 + (-1.7 + 1.3) * pound; P.z0 = 0.6 * pound;
      P.sh1 = -0.8 + (-1.2 + 0.8 - Math.max(0, b) * 0.5) * pound; P.el1 = -1.4 + (-1.7 + 1.4) * pound; P.z1 = -0.6 * pound;
      if (pound > 0.5 && Math.floor(u * 16 / Math.PI) !== R.ent?.beat) { (R.ent ??= {}).beat = Math.floor(u * 16 / Math.PI); this.snd('thud', { big: 0.45, gap: 0.05 }, R.x); }
      const roar = env(1.7, 2.8); toCrowd(roar * 0.4);
      P.sh0 += (-1.9 + 0.9) * roar; P.sh1 += (-1.9 + 0.8) * roar; P.el0 += 1.1 * roar; P.el1 += 1.2 * roar; P.z0 -= 1.0 * roar; P.z1 += 1.0 * roar; P.lean = -0.3 * roar; P.neckX = -0.5 * roar;
      if (u > 1.8) once('roar', () => { this.sfx.play('roar', { big: 1.1 }); this.snd('groan', { voice: 1, hard: 2, gap: 0 }, R.x); this.shake = Math.max(this.shake, 0.2); this.cheer = 1; });
      const up = env(2.9, 3.4), slam = env(3.35, 4.2);
      P.sh0 += -2.4 * up + 0.4 * slam; P.sh1 += -2.4 * up + 0.4 * slam; P.el0 += 1.0 * up; P.el1 += 1.1 * up; P.crouch = Math.max(P.crouch, 0.55 * slam); P.spine += 0.5 * slam; P.lean = (P.lean ?? 0) + 0.25 * slam;
      if (u > 3.45) once('slam', () => { this.snd('boom', { big: 0.6, gap: 0 }, R.x); this.snd('thud', { big: 1.3, gap: 0 }, R.x); dust(70); this.shake = Math.max(this.shake, 0.7); this.burst(feet(), 'spark', 40, 6, { gravity: -9 }); });
    } else if (kind === 'monocle') {
      // tips the hat and bows, adjusts the monocle as the stacks puff, then checks a pocket watch
      const tip = env(0, 1.7); toCrowd(tip * 0.8);
      P.sh0 = -0.9 + (-2.75 + 0.9) * tip; P.el0 = -1.3 + (-1.9 + 1.3) * tip; P.z0 = 0.2 * tip;
      P.lean = 0.45 * env(0.5, 1.6); P.neckX = 0.3 * env(0.5, 1.6);
      R.antenna.position.y = 0.18 * env(0.3, 1.4); R.antenna.rotation.x = -0.4 * env(0.3, 1.4);
      const mono = env(1.9, 2.8); P.sh1 = -0.8 + (-2.4 + 0.8) * mono; P.el1 = -1.4 + (-2.2 + 1.4) * mono; P.z1 = -0.3 * mono;
      for (const [key, at] of [['p1', 2.0], ['p2', 2.45]]) if (u > at) once(key, () => {
        for (const sd of [-1, 1]) this.smoke.emit(14, { pos: R.pack.localToWorld(new THREE.Vector3(sd * 0.22, 1.3, -0.43)), posJitter: 0.05, dir: new THREE.Vector3(0, 1, 0), spread: 0.25, speed: [1.5, 3], life: [0.9, 1.6], size: [0.2, 0.35], grow: 3, ramp: 'steam', drag: 1.5 });
        this.snd('sizzle', {}, R.x);
      });
      const watch = env(2.95, 4.1); P.sh0 = P.sh0 * (1 - watch) + -1.0 * watch; P.el0 = P.el0 * (1 - watch) + -1.6 * watch; P.neckX = (P.neckX ?? 0) * (1 - watch) + 0.45 * watch;
      if (u > 3.3) once('tick', () => this.snd('clang', { gain: 0.25, soft: 1 }, R.x));
    } else if (kind === 'smooth') {
      // copies your bot move for move, mirrored, then glitches
      const O = this.robots[0], cp = env(0, 2.8);
      if (cp > 0) {
        P.sh0 = O.arms[0].shoulder.rotation.x; P.el0 = O.arms[0].elbow.rotation.x; P.sh1 = O.arms[1].shoulder.rotation.x; P.el1 = O.arms[1].elbow.rotation.x;
        P.z0 = O.arms[0].shoulder.rotation.z; P.z1 = O.arms[1].shoulder.rotation.z; P.lean = O.body.rotation.x; P.roll = -O.body.rotation.z; P.spine = O.torso.rotation.x;
        P.crouch = Math.max(0, -O.body.position.y * 2); P.bob = 0; P.x = R.x + (O.root.position.x - O.x) * -1;
      }
      const gl = env(2.9, 3.7);
      if (gl > 0) {
        P.x += (Math.random() - 0.5) * 0.25 * gl; P.roll = (Math.random() - 0.5) * 0.3 * gl; P.neckZ = (Math.random() - 0.5) * 0.8 * gl;
        if (Math.random() < 0.3) for (const m of R.flashMats) m.emissive.setRGB(0.4 * gl, 0.1 * gl, 0.5 * gl);
        if (u > 3.0) once('glitch', () => { this.snd('zap', { gap: 0 }, R.x); this.burst(head(), 'charge', 30, 3); });
      }
    }
    if (u > 4.25) { guard(); P.x = R.x; }
  }

  // ---- sudden death ----------------------------------------------------------------------------
  // lightning from the nearest corner post into the bot
  shock(R, dmg) {
    const c = R.chestWorld(), post = new THREE.Vector3(Math.sign(R.x || 1) * RING, 2.9, (Math.random() < 0.5 ? -1 : 1) * RING);
    const pts = [], n = 14;
    for (let k = 0; k <= n; k++) { const u = k / n, p = post.clone().lerp(c, u); if (k && k < n) p.add(new THREE.Vector3(rand(-0.35, 0.35), rand(-0.35, 0.35), rand(-0.35, 0.35))); pts.push(p); }
    for (const [w, op] of [[0.05, 0.9], [0.14, 0.3]]) {
      const m = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0), 60, w, 5), new THREE.MeshBasicMaterial({ color: 0x9fd4ff, transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false }));
      this.scene.add(m); this.transients.push({ mesh: m, t0: this.now, life: 260 / this.turnSpeed, fade: true });
    }
    this.burst(c, 'spark', 50, 7, { gravity: -9, drag: 0.6, size: [0.03, 0.06] });
    this.fx.emit(30, { pos: c, posJitter: 0.5, dir: new THREE.Vector3(0, 1, 0), spread: 1, speed: [1, 3], life: [0.2, 0.5], size: [0.1, 0.2], ramp: 'charge', drag: 1 });
    this.light(c, 0x8fc8ff, 60, 260);
    this.snd('zap', { gap: 0 }, R.x); this.snd('sizzle', {}, R.x);
    this.float(R.headWorld(), `-${dmg} SHOCK`, '#9fd4ff');
    this.hurt(R, 0.6); this.shake = Math.max(this.shake, 0.25);
  }

  // ---- one turn ----------------------------------------------------------------------------
  playTurn(ev, speed = 1) {
    // the first turn can cut the ring walk short (a slow machine, a skip): the fight still starts on the bell
    if (this.intro && this.intro.t < INTRO - 0.6) this.sfx.play('bell');
    const wasLive = this.suddenDeath;
    this.setState(ev.bots.map((b) => ({ ...b.before, hp: b.before.hp })));
    // sudden death: a title on the first live turn, and the ropes crackle blue from then on
    const sd = ev.bots.some((b) => b.shockTaken > 0);
    if (sd && !wasLive) { this.sdT = this.realT; this.sfx.play('finish', {}); this.cheer = 1; }
    this.suddenDeath = sd;
    this.turnT = 0; this.turnSpeed = speed; this.playing = true; this.fightOn = true;
    const scarsNow = this.robots.map((R) => ({ soot: R.scars.soot, blast: R.scars.blast, parts: R.scars.parts ?? 0, cuts: R.scars.cuts ?? 0 }));
    const scarsNext = scarsAfterTurn(scarsNow, ev);
    const koSide = ev.bots.map((b) => b.after.hp <= 0);
    this.attacking = ev.bots.some((b) => WEAPON_OF[b.action]);
    const at = (t, fn) => this.events.push({ t, fn });
    const R = this.robots;
    ev.bots.forEach((b, i) => {
      const me = R[i], them = R[1 - i], other = ev.bots[1 - i];
      // the chip says what it chose
      at(0, () => this.chip(i, b.note ? `${NOTES[b.note] ?? b.note}${b.note === 'not-enough-energy' && b.requested ? ' \u00b7 ' + (LABELS[b.requested] ?? b.requested) : ''}` : LABELS[b.action] ?? b.action, !!b.note));
      // movement
      if (b.action === 'advance' || b.action === 'retreat') {
        if (b.frozen) at(0.3, () => { me.anim = { kind: 'struggle', t0: this.turnT }; this.float(me.headWorld(), 'FROZEN', '#8fdcff', true); });
        else if (b.before.position !== b.after.position) at(0.3, () => (me.anim = { kind: 'walk', t0: this.turnT, from: laneX(b.before.position), to: laneX(b.after.position) }));
        else at(0.3, () => (me.anim = { kind: 'bump', t0: this.turnT }));
      }
      // shields go up early and stay through the attacks
      const sh = { 'energy-shield': 'energy', 'heat-shield': 'heat', 'kinetic-shield': 'kinetic' }[b.action];
      if (sh) at(0.35, () => { me.shield = { kind: sh, t0: this.turnT, until: 1.55 }; this.snd('shield', { kind: sh }, me.x); });
      if (b.action === 'recharge') at(0.45, () => this.recharge(me));
      // attacks
      const wpn = WEAPON_OF[b.action];
      if (wpn) {
        at(0.25, () => me.setWeapon(wpn));
        const style = wpn !== 'axe' ? null : koSide[1 - i] ? 'uppercut' : AXE_STYLES[(ev.turn * 3 + i) % AXE_STYLES.length];
        at(0.6, () => { me.axeStyle = style; me.anim = { kind: 'attack', weapon: wpn, style, t0: this.turnT, reach: b.attack !== 'out-of-range' && wpn === 'axe' }; });
        const outcome = b.attack, dmg = b.damageDealt, shieldKind = { 'energy-shield': 'energy', 'heat-shield': 'heat', 'kinetic-shield': 'kinetic' }[other.action];
        const land = () => {
          this.impact(i, wpn, outcome, dmg, shieldKind);
          them.hp = other.after.hp + (other.burnTaken || 0);
          this.scarUp(them, scarsNext[1 - i], wpn);
          if (koSide[1 - i] && them.hp <= 0 && !them.fall && !them.dazed) this.finishHim(them, me, wpn);
        };
        if (wpn === 'axe') at(0.92, land);
        if (wpn === 'laser') { at(0.85, () => this.laser(me, them, outcome)); at(0.88, land); }
        if (wpn === 'frost') { at(0.82, () => this.frostBeam(me, them, outcome)); at(1.02, land); }
        if (wpn === 'flame') { at(0.8, () => { me.flaming = { until: 1.4, outcome }; this.snd('flame', { dur: 0.6 / speed }, me.x); }); at(0.98, land); }
        if (wpn === 'rocket') { at(0.8, () => this.rocket(me, them, outcome)); if (outcome !== 'too-close') at(1.22, land); else at(0.95, () => this.float(me.headWorld(), 'TOO CLOSE', '#ffffff', true)); }
        if (outcome === 'out-of-range') at(1.0, () => this.float(me.headWorld(), 'MISS', 'rgba(255,255,255,.75)', true));
      }
      // statuses at the end of the turn
      if (b.burnTaken) at(1.38, () => {
        me.burning = true; this.snd('sizzle', {}, me.x); this.burst(me.chestWorld(), 'fire', 40, 3); this.float(me.headWorld(), `-${b.burnTaken} BURN`, '#ffb070'); this.hurt(me, 0.4);
        me.hp = b.after.hp; this.scarUp(me, scarsNext[i], 'burn');
        if (koSide[i] && !me.fall && !me.dazed) { if (this.koOverride) this.finishHim(me, them, 'burn'); else this.knockout(me, them, 'burn'); }
      });
      // sudden death: the live ring shocks it
      if (b.shockTaken) at(1.25, () => {
        this.shock(me, b.shockTaken);
        me.hp = b.after.hp; this.scarUp(me, scarsNext[i], 'burn');
        if (koSide[i] && !me.fall && !me.dazed) { if (this.koOverride) this.finishHim(me, them, 'burn'); else this.finishHim(me, them, 'axe'); }
      });
      if (b.burnOut) at(1.0, () => { me.burning = false; this.puff(me.chestWorld(), 'steam', 40); this.float(me.headWorld(), 'FIRE OUT', '#9fdcff', true); });
      at(1.45, () => { me.burning = b.after.burn > 0 && !me.fall; me.frozen = b.after.frozen > 0 && !me.fall; me.hp = b.after.hp; this.scarUp(me, scarsNext[i]); });
      // a knockout nobody saw land (a draw on time, a no-reply): still put it on the canvas
      if (b.after.hp <= 0) at(1.5, () => { if (!me.fall && !me.dazed) this.knockout(me, them, 'none'); });
    });
  }

  // move a bot's damage up to the next scars; a part that comes off flies away as debris
  scarUp(R, next, cause) {
    const lostBefore = R.scars.lost;
    R.scars = { ...next, lost: Math.max(next.lost, R.fall ? lostBefore : 0) };
    if (cause === 'rocket' && next.blast > 0) R.heatT = this.now;
    for (let k = lostBefore; k < next.lost; k++) this.detach(R, k, cause === 'rocket' ? 1.4 : 0.8);
    R.parts.forEach((p, k) => (p.visible = k >= R.scars.lost));
  }

  detach(R, k, power) {
    const part = R.parts[k]; if (!part || !part.visible) return;
    const wp = new THREE.Vector3(), wq = new THREE.Quaternion(), ws = new THREE.Vector3();
    part.updateMatrixWorld(true); part.matrixWorld.decompose(wp, wq, ws);
    const piece = part.clone(true); piece.position.copy(wp); piece.quaternion.copy(wq); piece.scale.copy(ws);
    piece.traverse((m) => { if (m.isMesh) { m.castShadow = true; } });
    this.scene.add(piece);
    part.visible = false;
    const dir = -R.facing;
    this.debris.push({ mesh: piece, vel: new THREE.Vector3(dir * rand(1.5, 4) * power, rand(3, 6) * power, rand(-2, 2)), spin: new THREE.Vector3(rand(-12, 12), rand(-12, 12), rand(-12, 12)), rest: false });
    this.burst(wp, 'spark', 40, 7, { gravity: -9, drag: 0.6, size: [0.035, 0.07] });
    this.light(wp, 0xffc080, 30, 200);
    this.snd('clink', {}, wp.x);
  }

  // the final blow: slow motion, a cinematic camera, then the bot goes down (or over the ropes)
  knockout(R, A, cause) {
    this.buzz([90, 50, 180]);
    if (this.koOverride) cause = this.koOverride; // testing: the ending picked before the fight
    R.dazed = null; this.finishing = null;
    const dir = Math.sign(R.x - A.x) || -R.facing;
    R.burning = false; R.frozen = false; R.shield = null; R.anim = null;
    // axe: an uppercut over the ropes. laser: down on its knees, then face first into the mat.
    // rocket: the rocket carries it out of the ring, over the crowd, and goes up like fireworks.
    const style = cause === 'laser' ? 'kneel' : cause === 'rocket' ? 'rocket' : cause === 'frost' ? 'shatter' : 'flight';
    this.startFall(R, dir, false, cause === 'none' || cause === 'burn' ? 0.45 : 1, cause === 'axe' && (A.axeStyle === 'uppercut' || this.koOverride === 'axe'), cause === 'axe');
    if (style === 'shatter') this.shatter(R);
    else if (style !== 'flight') this.startScripted(R, style, A);
    this.slowmo = { t0: this.realT, R, style };
    this.snd('groan', { voice: this.voice(R), ko: true, gap: 0 }, R.x); this.sfx.play('roar', { big: 1 });
    this.cine = { R, A, t0: this.realT };
    this.shake = Math.max(this.shake, 0.6);
    this.cheer = 1;
    const c = R.chestWorld();
    this.burst(c, 'spark', 70, 10, { gravity: -9, drag: 0.5, size: [0.035, 0.07], life: [0.5, 1.1] });
    this.light(c, 0xffe0c0, 30, 180);
    // everything left on it comes off in the blast
    for (let k = R.scars.lost; k < Math.min(R.parts.length, R.scars.lost + 2); k++) this.detach(R, k, 1.2);
    R.scars.lost = Math.min(R.parts.length, R.scars.lost + 2);
    const winner = this.robots.indexOf(A);
    this.winner = this.robots.every((b) => b.fall) ? 'draw' : winner;
  }

  // the last hit leaves it out on its feet: FINAL BLOW, then the winner finishes it in its own move
  finishHim(R, A, cause) {
    R.dazed = { t0: this.realT }; R.anim = null; R.burning = false; R.frozen = false; R.shield = null;
    this.cine = { R, A, t0: this.realT };
    this.finishing = { t0: this.realT, R, A };
    this.cheer = 0.9; this.sfx.play('finish', {}); this.snd('groan', { voice: this.voice(R), gap: 0 }, R.x);
    // the test pick plays as set; your bot's win waits for you to pick an ending; the opponent picks at random
    if (this.koOverride) return this.finisher(R, A, this.koOverride, false);
    if (A === this.robots[0] && this.onChoose) {
      this.choosing = { R, A, t0: this.realT };
      this.onChoose(FINISHERS, (move) => this.choose(move));
      return;
    }
    const move = FINISHERS[Math.floor(Math.random() * FINISHERS.length)];
    this.onEnemyPick?.(move);
    this.finisher(R, A, move, false);
  }
  choose(move) {
    const c = this.choosing; if (!c) return;
    this.choosing = null;
    this.finisher(c.R, c.A, FINISHERS.includes(move) ? move : 'axe', true);
  }

  finisher(R, A, move, picked) {
    // picked: the FINAL BLOW title has already been up while you chose, so the blow comes sooner
    const t = this.turnT, shift = picked ? -1.2 : 0, at = (dt, fn) => this.events.push({ t: t + Math.max(0.02, dt + shift), fn });
    const go = 1.7; // turn-seconds of FINAL BLOW before the blow
    this.playing = true;
    if (move === 'axe') {
      // pull the axe off its back and raise it, sprint in if it's not close, then the uppercut
      const need = Math.abs(R.x - A.x) > 1.7, to = R.x - A.facing * 1.5, dist = Math.abs(to - A.x);
      const g2 = go + 0.75, run = need ? 0.3 + dist * 0.06 : 0, hit = g2 + run;
      at(1.1, () => { A.anim = { kind: 'draw', t0: this.turnT }; });
      // far away: one move, sprinting in and winding the uppercut up on the way; close: just the uppercut
      const strike = need ? g2 - 0.05 + run + 0.07 : hit + 0.34;
      if (need) at(g2 - 0.05, () => { A.axeStyle = 'uppercut'; A.anim = { kind: 'attack', weapon: 'axe', style: 'uppercut', t0: this.turnT, reach: false, run: { from: A.x, to, dur: run, steps: Math.max(1, Math.round(dist / 1.3)) } }; this.snd('whoosh', { big: 0.8 }, A.x); });
      else at(hit + 0.02, () => { A.axeStyle = 'uppercut'; A.anim = { kind: 'attack', weapon: 'axe', style: 'uppercut', t0: this.turnT, reach: true }; });
      at(strike, () => { this.snd('clang', { gain: 1.3 }, R.x); this.burst(R.chestWorld(), 'spark', 60, 8, { gravity: -9, drag: 0.6 }); this.knockout(R, A, 'axe'); });
    } else if (move === 'laser') {
      at(go - 0.4, () => A.setWeapon('laser'));
      at(go, () => { A.anim = { kind: 'attack', weapon: 'laser', t0: this.turnT, reach: false }; });
      at(go + 0.25, () => this.laser(A, R, 'hit'));
      at(go + 0.28, () => this.knockout(R, A, 'laser'));
    } else if (move === 'frost') {
      // a frost beam freezes it solid where it stands, it creaks, then bursts into shards
      at(go - 0.4, () => A.setWeapon('frost'));
      at(go, () => { A.anim = { kind: 'attack', weapon: 'frost', t0: this.turnT, reach: false }; });
      at(go + 0.22, () => this.frostBeam(A, R, 'hit'));
      at(go + 0.35, () => { R.frozen = true; R.frozenSolid = true; R.iceT = Math.max(R.iceT ?? 0, 0.3); this.snd('frost', {}, R.x); });
      at(go + 0.9, () => { this.snd('clink', {}, R.x); this.burst(R.chestWorld(), 'ice', 12, 1.5); });
      at(go + 1.25, () => { this.snd('clink', {}, R.x); this.shake = Math.max(this.shake, 0.15); });
      at(go + 1.6, () => this.knockout(R, A, 'frost'));
    } else {
      at(go - 0.4, () => A.setWeapon('rocket'));
      at(go, () => { A.anim = { kind: 'attack', weapon: 'rocket', t0: this.turnT, reach: false }; });
      at(go + 0.2, () => this.rocket(A, R, 'hit', true));
      at(go + 0.62, () => this.knockout(R, A, 'rocket'));
    }
  }

  // frost: the frozen bot bursts into ice and parts
  shatter(R) {
    const F = R.fall, c = R.chestWorld();
    F.style = 'shatter'; F.gone = true; F.landed = true; F.settled = true; F.p.copy(c);
    R.root.updateMatrixWorld(true);
    const shown = (o) => { let v = o.visible; o.traverseAncestors((p) => { if (p !== R.root && !p.visible) v = false; }); return v; };
    const meshes = []; R.root.traverse((o) => { if (o.isMesh && shown(o) && !R.iceShell.children.includes(o)) meshes.push(o); });
    for (const o of meshes.slice(0, 70)) {
      const wp = new THREE.Vector3(), wq = new THREE.Quaternion(), ws = new THREE.Vector3();
      o.matrixWorld.decompose(wp, wq, ws);
      const piece = o.clone(false); piece.position.copy(wp); piece.quaternion.copy(wq); piece.scale.copy(ws); piece.castShadow = true;
      this.scene.add(piece);
      const out = wp.clone().sub(c).setY(0).normalize();
      this.debris.push({ mesh: piece, vel: new THREE.Vector3(out.x * rand(2, 6) - R.facing * rand(0, 2), rand(2, 7), out.z * rand(2, 6) + rand(-1.5, 1.5)), spin: new THREE.Vector3(rand(-14, 14), rand(-14, 14), rand(-14, 14)), rest: false });
    }
    const ice = R.iceShell.children[0]?.material;
    for (let k = 0; k < 46; k++) {
      const sh = new THREE.Mesh(new THREE.ConeGeometry(rand(0.05, 0.13), rand(0.2, 0.6), 5), ice);
      sh.position.copy(c).add(new THREE.Vector3(rand(-0.6, 0.6), rand(-1.2, 0.8), rand(-0.6, 0.6)));
      this.scene.add(sh);
      this.debris.push({ mesh: sh, vel: new THREE.Vector3(rand(-6, 6), rand(2, 8), rand(-6, 6)), spin: new THREE.Vector3(rand(-16, 16), rand(-16, 16), rand(-16, 16)), rest: false });
    }
    R.root.visible = false; R.frozen = false; R.frozenSolid = false; R.iceT = 0;
    this.burst(c, 'ice', 160, 9, { gravity: -6, drag: 0.8, size: [0.05, 0.12], life: [0.6, 1.3] });
    this.smoke.emit(60, { pos: c, posJitter: 0.8, dir: new THREE.Vector3(0, 0.4, 0), spread: 1, speed: [1, 4], life: [1, 2], size: [0.5, 0.9], grow: 2.5, drag: 2, ramp: 'steam' });
    this.light(c, 0xbfe9ff, 90, 500);
    this.snd('boom', { big: 0.6, gap: 0 }, R.x); this.snd('clink', {}, R.x); this.snd('frost', {}, R.x);
    this.shake = Math.max(this.shake, 0.6);
    this.cheer = 1; this.koT = this.realT; this.sfx.play('roar', { big: 1.2 });
    if (this.winner != null && this.winner !== 'draw') this.confettiBurst(this.winner);
  }

  // for the app: true once the whole knockout (and its fireworks) has played
  finaleDone() {
    if (this.koT == null) return false;
    const R = this.cine?.R, hold = R?.fall?.style === 'rocket' ? 5.6 : 3.4;
    return this.realT - this.koT > hold;
  }

  startFall(R, dir, quiet, power = 1, launch = false, forceOff = false) {
    const C = 1.66; // centre of mass above the feet
    const off = forceOff || ((dir > 0 ? RING - R.x : R.x + RING) < 2.6 && power > 0.6); // close to the ropes (or an axe): over the top
    const p = new THREE.Vector3(R.x, C, 0);
    let v, w;
    if (off) {
      const T = launch ? 1.9 : 1.64, land = dir * 9.9;
      v = new THREE.Vector3((land - R.x) / T, launch ? 7.7 : 6.5, 0); w = -dir * (TAU + Math.PI / 2) / T;
    } else {
      v = new THREE.Vector3(dir * 3.4 * power, 3.2 + 1.2 * power, 0); w = -dir * (Math.PI / 2) / 1.0;
    }
    R.fall = { off, dir, p, v, th: 0, w, landed: false, bounces: 0, settled: false, quiet, flail: 0 }; R.landedAt = null;
    R.ko = 0; R.burning = false; R.frozen = false; R.iceT = 0;
  }

  stepFall(R, dt, quiet) {
    const F = R.fall, C = 1.66, REST = 0.5;
    if (!F.landed) {
      F.v.y -= 9.8 * dt; F.p.addScaledVector(F.v, dt); F.th += F.w * dt; F.flail += dt;
      const ground = Math.abs(F.p.x) < RING + 0.5 ? 0 : -1.3;
      if (F.p.y <= ground + REST && F.v.y < 0) {
        F.p.y = ground + REST;
        if (F.bounces < 1 && F.v.y < -3.5) {
          F.v.y *= -0.28; F.v.x *= 0.5; F.w *= 0.35; F.bounces++;
          if (!quiet) this.landFx(R, ground, false);
        } else {
          F.landed = true; F.v.y = 0;
          if (!quiet) this.landFx(R, ground, true);
        }
      }
    } else {
      F.p.x += F.v.x * dt; F.v.x *= Math.exp(-dt * 5);
      const target = Math.round((F.th - -F.dir * Math.PI / 2) / TAU) * TAU + -F.dir * Math.PI / 2;
      F.th += (target - F.th) * Math.min(1, dt * 7);
      if (Math.abs(target - F.th) < 0.002 && Math.abs(F.v.x) < 0.01) { F.th = target; F.settled = true; }
    }
    R.root.position.set(F.p.x + C * Math.sin(F.th), F.p.y - C * Math.cos(F.th), 0);
    R.root.rotation.z = F.th;
  }

  landFx(R, ground, final) {
    const at = new THREE.Vector3(R.fall.p.x, ground + 0.1, 0);
    this.smoke.emit(final ? 90 : 50, { pos: at, posJitter: 1.0, dir: new THREE.Vector3(0, 0.4, 0), spread: 1, speed: [1, 3.5], life: [1, 2], size: [0.5, 0.9], grow: 3, drag: 2.2, gravity: 0.3, ramp: 'dust' });
    this.burst(at, 'spark', final ? 80 : 40, 7, { gravity: -9, drag: 0.6, size: [0.035, 0.07] });
    const wave = new THREE.Mesh(new THREE.RingGeometry(0.4, 0.6, 48), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }));
    wave.rotation.x = -Math.PI / 2; wave.position.copy(at); this.scene.add(wave); this.transients.push({ mesh: wave, t0: this.now, life: 600, grow: 6, fade: true });
    this.shake = Math.max(this.shake, final ? 0.8 : 0.5);
    this.snd('thud', { big: final ? 1.2 : 0.8, gap: 0.1 }, R.fall.p.x);
    if (final) this.sfx.play('roar', { big: 1.2 });
    if (final) { this.cheer = 1; this.koT = this.realT; if (this.winner != null && this.winner !== 'draw') this.confettiBurst(this.winner); }
  }

  chip(i, text, warn) {
    const c = this.chips[i]; c.textContent = text; c.style.opacity = 1;
    c.style.borderColor = warn ? '#ff91ac' : i ? '#a06ff6' : '#fd8925'; c.style.color = warn ? '#ff91ac' : i ? '#c9a8ff' : '#ffb552';
  }

  float(world, text, color, small) {
    const el = document.createElement('div');
    el.textContent = text;
    el.style.cssText = `position:absolute;opacity:0;transform:translate(-50%,-50%);font-weight:700;font-size:${small ? 14 : 26}px;color:${color};text-shadow:0 2px 12px rgba(0,0,0,.8);white-space:nowrap`;
    this.overlay.appendChild(el);
    this.transients.push({ html: el, world: world.clone(), t0: this.now, life: 1100 / this.turnSpeed });
  }

  // ---- effects -----------------------------------------------------------------------------
  burst(pos, ramp, n, speed = 4, o = {}) { this.fx.emit(n, { pos, ramp, speed: [speed * 0.3, speed], spread: 1, life: [0.25, 0.7], size: ramp === 'spark' ? [0.04, 0.09] : [0.1, 0.22], drag: 2.5, ...o }); }
  puff(pos, ramp, n) { this.smoke.emit(n, { pos, ramp, speed: [0.4, 1.4], spread: 1, dir: new THREE.Vector3(0, 1, 0), life: [0.8, 1.6], size: [0.5, 0.9], grow: 3, drag: 1.2, gravity: 0.6, posJitter: 0.3 }); }
  // flash lights come from a fixed pool: adding or removing a light makes three.js rebuild every lit shader, which stalls a frame
  light(pos, color, intensity, life) {
    const busy = new Set(this.transients.filter((t) => t.pooled).map((t) => t.mesh));
    let L = this.lightPool.find((l) => !busy.has(l));
    if (!L) { const t = this.transients.find((t) => t.pooled); L = t.mesh; this.transients.splice(this.transients.indexOf(t), 1); }
    L.color.set(color); L.intensity = intensity * 0.6; L.position.copy(pos);
    this.transients.push({ mesh: L, t0: this.now, life: life / this.turnSpeed, light: intensity, pooled: true });
  }

  // a phone buzzes on the big moments (the app turns this on for touch screens)
  buzz(p) { if (this.haptics) try { navigator.vibrate?.(p); } catch {} }

  hurt(R, k) {
    if (k >= 0.6) this.buzz(Math.round(18 + k * 20));
    R.hurtT = this.now; R.hurtK = k; if (!k || k < 0.6) R.hitStyle = null;
    this.snd('groan', { voice: this.voice(R), hard: k, gap: 0.25 }, R.x);
  }

  recharge(R) {
    this.snd('recharge', {}, R.x);
    for (let k = 0; k < 3; k++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.035, 8, 48), new THREE.MeshBasicMaterial({ color: 0x5fb0ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      ring.rotation.x = Math.PI / 2; ring.position.set(R.x, 0.1, 0); this.scene.add(ring);
      this.transients.push({ mesh: ring, t0: this.now + k * 160 / this.turnSpeed, life: 800 / this.turnSpeed, rise: 2.6, fade: true });
    }
    for (let k = 0; k < 6; k++) this.events.push({ t: this.turnT + 0.05 + k * 0.1, fn: () => this.fx.emit(14, { pos: new THREE.Vector3(R.x, 0.2, 0), posJitter: 0.7, dir: new THREE.Vector3(0, 1, 0), spread: 0.1, speed: [1.5, 3.5], life: [0.4, 0.8], size: [0.08, 0.16], ramp: 'charge', drag: 0.5 }) });
    R.chargeT = this.now;
  }

  laser(A, B, outcome) {
    this.snd('laser', {}, A.x);
    const from = A.muzzleWorld(), to = B.chestWorld();
    if (outcome === 'out-of-range') to.copy(from).add(new THREE.Vector3(A.facing * 7.5, -0.2, 0));
    if (outcome === 'blocked') to.x -= A.facing * 1.1;
    const len = from.distanceTo(to), mid = from.clone().add(to).multiplyScalar(0.5);
    const mk = (r, color, op) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 12, 1, true), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false }));
      m.position.copy(mid); m.lookAt(to); m.rotateX(Math.PI / 2); this.scene.add(m);
      this.transients.push({ mesh: m, t0: this.now, life: 260 / this.turnSpeed, fade: true, thin: true });
    };
    mk(0.035, 0xffffff, 1); mk(0.11, A.palette.accent, 0.55); mk(0.25, A.palette.glow, 0.18);
    this.light(from, A.palette.accent, 40, 250);
    this.burst(from, 'spark', 14, 3, { dir: new THREE.Vector3(A.facing, 0, 0), spread: 0.6 });
  }

  frostBeam(A, B, outcome) {
    this.snd('frost', {}, A.x);
    const from = A.muzzleWorld(), to = B.chestWorld();
    if (outcome === 'out-of-range') to.copy(from).add(new THREE.Vector3(A.facing * 5.5, -0.3, 0));
    if (outcome === 'blocked') to.x -= A.facing * 1.0;
    const dir = to.clone().sub(from).normalize(), len = from.distanceTo(to);
    for (let k = 0; k < 8; k++) {
      this.events.push({ t: this.turnT + k * 0.025, fn: () => {
        this.fx.emit(45, { pos: from, dir, spread: 0.08, speed: [len * 3.2, len * 4.2], life: [0.22, 0.32], size: [0.18, 0.36], grow: 2.2, ramp: 'ice', drag: 0.2 });
        this.fx.emit(6, { pos: from, dir, spread: 0.25, speed: [len * 2, len * 3], life: [0.3, 0.5], size: [0.05, 0.1], ramp: 'spark', drag: 0.4 });
      } });
    }
    // a spiral of frost around the beam
    const curve = new THREE.CatmullRomCurve3(Array.from({ length: 24 }, (_, q) => { const u = q / 23, a = u * 14; return from.clone().lerp(to, u).add(new THREE.Vector3(0, Math.sin(a) * 0.16, Math.cos(a) * 0.16)); }));
    const sp = new THREE.Mesh(new THREE.TubeGeometry(curve, 80, 0.025, 6), new THREE.MeshBasicMaterial({ color: 0x9ae8ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.scene.add(sp); this.transients.push({ mesh: sp, t0: this.now, life: 380 / this.turnSpeed, fade: true });
    this.light(from, 0x7fdcff, 30, 400);
  }

  rocketMesh() {
    const m = new THREE.Group();
    const body = cyl(0.07, 0.07, 0.5, metal(0xd9dde3, 0.3, 0.8), 12); body.rotation.z = Math.PI / 2; m.add(body);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.18, 12), metal(0xff4a2a, 0.4, 0.5)); nose.rotation.z = -Math.PI / 2; nose.position.x = 0.34; m.add(nose);
    for (let k = 0; k < 4; k++) { const f = box(0.14, 0.02, 0.12, metal(0x2a2a2e)); f.position.x = -0.2; f.rotation.x = k * Math.PI / 2; f.translateZ(0.08); m.add(f); }
    const flameCone = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.35, 10), new THREE.MeshBasicMaterial({ color: 0xffa040, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); flameCone.rotation.z = Math.PI / 2; flameCone.position.x = -0.42; m.add(flameCone);
    m.flame = flameCone;
    return m;
  }

  rocket(A, B, outcome, carry = false) {
    const from = A.muzzleWorld(), to = B.chestWorld();
    if (outcome === 'blocked') to.x -= A.facing * 1.2;
    if (outcome === 'out-of-range') to.set(from.x + A.facing * 12, -1, 0);
    if (outcome === 'too-close') { this.puff(from, 'smoke', 30); this.burst(from, 'spark', 20, 3); this.snd('zap', {}, A.x); return; }
    this.snd('launch', {}, A.x);
    const m = this.rocketMesh();
    this.scene.add(m);
    const peak = Math.max(1.4, from.distanceTo(to) * 0.22);
    this.transients.push({ mesh: m, t0: this.now, life: 420 / this.turnSpeed, rocket: { from, to, peak: carry ? 0.6 : peak, facing: A.facing, carry } });
    this.puff(from, 'smoke', 25); this.burst(from, 'fire', 25, 3, { dir: new THREE.Vector3(-A.facing, 0.3, 0) });
    this.light(from, 0xff8a3a, 60, 200);
  }

  explode(pos, big) {
    this.snd('boom', { big: big ? 1 : 0.6, gap: 0.05 }, pos.x);
    this.burst(pos, 'fire', big ? 150 : 80, big ? 6 : 4.5, { size: [0.25, 0.55], grow: 2.4, life: [0.3, 0.75], drag: 3 });
    this.burst(pos, 'spark', big ? 70 : 30, 9, { size: [0.035, 0.08], life: [0.3, 0.7], gravity: -9, drag: 0.8 });
    this.puff(pos, 'smoke', big ? 80 : 40);
    const flash = new THREE.Mesh(new THREE.SphereGeometry(0.5, 24, 16), new THREE.MeshBasicMaterial({ color: 0xffb060, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
    flash.position.copy(pos); this.scene.add(flash); this.transients.push({ mesh: flash, t0: this.now, life: 240 / this.turnSpeed, grow: 2.5, fade: true });
    const wave = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.7, 48), new THREE.MeshBasicMaterial({ color: 0xffc080, transparent: true, opacity: 0.5, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
    wave.rotation.x = -Math.PI / 2; wave.position.set(pos.x, 0.05, pos.z); this.scene.add(wave); this.transients.push({ mesh: wave, t0: this.now, life: 500 / this.turnSpeed, grow: 7, fade: true });
    this.light(pos, 0xff8a3a, big ? 70 : 40, 450);
    this.shake = Math.max(this.shake, big ? 0.45 : 0.25);
  }

  // what happens where an attack lands
  impact(i, wpn, outcome, dmg, shieldKind) {
    const A = this.robots[i], B = this.robots[1 - i], hit = B.chestWorld();
    if (outcome === 'out-of-range' || outcome === 'too-close') { if (wpn === 'rocket' && outcome === 'out-of-range') this.events.push({ t: this.turnT + 0.3, fn: () => this.explode(new THREE.Vector3(A.x + A.facing * 12, -1, 0), false) }); return; }
    const shieldAt = hit.clone(); shieldAt.x -= A.facing * (shieldKind === 'energy' ? 1.25 : 0.75);
    if (outcome === 'blocked') {
      if (B.shield) B.shield.hitT = this.now;
      const col = shieldKind === 'heat' ? 'fire' : 'energy';
      this.burst(shieldAt, 'spark', 30, 6, { dir: new THREE.Vector3(-A.facing, 0.4, 0), spread: 0.9 });
      this.burst(shieldAt, col, 30, 3, { size: [0.08, 0.16] });
      if (wpn === 'rocket') this.explode(shieldAt.clone().add(new THREE.Vector3(-A.facing * 0.4, 0, 0)), false);
      if (wpn === 'frost' && shieldKind === 'heat') this.puff(shieldAt, 'steam', 30);
      this.light(shieldAt, shieldKind === 'heat' ? 0xff8a3a : 0x6ab8ff, 40, 300);
      this.snd('block', { kind: shieldKind }, B.x);
      this.float(B.headWorld(), 'BLOCKED', shieldKind === 'heat' ? '#ffb070' : '#8fd0ff', true);
      this.shake = Math.max(this.shake, 0.08);
      return;
    }
    const halved = outcome === 'halved';
    if (halved) { this.snd('block', { kind: 'kinetic' }, B.x); if (B.shield) B.shield.hitT = this.now; this.burst(shieldAt, 'spark', 45, 8, { dir: new THREE.Vector3(-A.facing, 0.5, 0), spread: 0.8, gravity: -9, drag: 0.6 }); this.light(shieldAt, 0xdfe8ff, 30, 220); }
    B.hitStyle = null;
    // the hit itself, by weapon
    if (wpn === 'axe') {
      const st = A.axeStyle, d = st === 'uppercut' ? new THREE.Vector3(A.facing * 0.5, 1.3, 0) : st === 'forehand' ? new THREE.Vector3(A.facing * 0.7, 0.3, -1) : st === 'backhand' ? new THREE.Vector3(A.facing * 0.7, 0.3, 1) : new THREE.Vector3(A.facing, 0.6, 0);
      this.snd('clang', { gain: halved ? 0.6 : 1 }, B.x);
      this.burst(hit, 'spark', 60, 9, { dir: d, spread: 0.8, gravity: -9, drag: 0.6, size: [0.035, 0.08] }); this.light(hit, 0xffd8a0, 45, 220); this.shake = Math.max(this.shake, halved ? 0.2 : 0.35);
      B.hitStyle = st;
    }
    if (wpn === 'laser') { this.snd('zap', {}, B.x); this.burst(hit, 'spark', 45, 6); this.burst(hit, 'energy', 30, 3); this.light(hit, A.palette.accent, 70, 220); this.shake = Math.max(this.shake, 0.1); }
    if (wpn === 'frost') { this.iceBurst(hit, A.facing); }
    if (wpn === 'flame') { B.burning = true; this.snd('sizzle', {}, B.x); }
    if (wpn === 'rocket') { this.explode(hit, true); }
    this.hurt(B, halved ? 0.5 : 1);
    this.float(B.headWorld(), `-${dmg}${halved ? ' HALVED' : ''}`, '#ff5f7e');
    if (dmg >= 20) this.cheer = Math.max(this.cheer, 0.8);
  }

  iceBurst(pos, facing) {
    this.snd('shatter', {}, pos.x);
    const mat = new THREE.MeshPhysicalMaterial({ color: 0xc7f0ff, roughness: 0.05, transmission: 0.5, thickness: 0.4, transparent: true, emissive: 0x3aa0d0, emissiveIntensity: 0.6 });
    for (let k = 0; k < 14; k++) {
      const shard = new THREE.Mesh(new THREE.OctahedronGeometry(rand(0.06, 0.16), 0), mat);
      shard.position.copy(pos); shard.scale.y = rand(1.5, 3);
      this.scene.add(shard);
      const v = new THREE.Vector3(facing * rand(1, 4), rand(1, 5), rand(-2.5, 2.5));
      this.transients.push({ mesh: shard, t0: this.now, life: 900 / this.turnSpeed, vel: v, spin: new THREE.Vector3(rand(-8, 8), rand(-8, 8), rand(-8, 8)), fade: true });
    }
    this.burst(pos, 'ice', 120, 5, { size: [0.12, 0.3], grow: 2.5 });
    this.puff(pos, 'steam', 30);
    this.light(pos, 0x7fdcff, 40, 350);
    this.shake = Math.max(this.shake, 0.12);
  }

  // ---- per frame ---------------------------------------------------------------------------
  frame(fixedDt, skipRender) {
    const realDt = fixedDt ?? Math.min(0.1, this.clock.getDelta()); // keeps time down to 10 fps, so slow laptops still hear every turn
    this.realT += realDt;
    // slow motion on the knockout: a hard drop at the hit, slow through the flight, back to speed after the landing
    if (this.slowmo) {
      const u = this.realT - this.slowmo.t0, F = this.slowmo.R.fall;
      let k = u < 0.12 ? 1 - (u / 0.12) * 0.9 : u < 1.1 ? 0.1 : Math.min(0.4, 0.1 + (u - 1.1) * 0.6);
      if (this.slowmo.style === 'kneel') { k = u < 0.12 ? 1 - (u / 0.12) * 0.75 : u < 0.6 ? 0.25 : Math.min(1, 0.25 + (u - 0.6) * 1.2); if (k >= 1 && F?.landed) this.slowmo = null; }
      else if (this.slowmo.style === 'rocket') { k = u < 0.1 ? 1 - (u / 0.1) * 0.88 : u < 0.5 ? 0.12 : Math.min(1, 0.12 + (u - 0.5) * 1.6); if (k >= 1 && F?.landed) this.slowmo = null; }
      else if (F?.landed) { this.slowmo.landT ??= this.realT; k = Math.min(1, 0.4 + (this.realT - this.slowmo.landT) * 0.9); if (k >= 1) this.slowmo = null; }
      this.timeScale = k;
    } else this.timeScale = 1;
    const dt = realDt * this.timeScale;
    this.now += dt * 1000;
    const now = this.now, T = now / 1000;
    if (this.choosing && this.realT - this.choosing.t0 > 9) { this.onChooseTimeout?.(); this.choose(FINISHERS[Math.floor(Math.random() * FINISHERS.length)]); }
    if (this.playing && !this.choosing) {
      this.turnT += dt * this.turnSpeed;
      this.events.sort((a, b) => a.t - b.t);
      while (this.events.length && this.events[0].t <= this.turnT) this.events.shift().fn();
      if (this.turnT > Arena3D.TURN_MS / 1000 && !this.events.length) this.playing = false;
      if (this.turnT > 1.6) this.chips.forEach((c) => (c.style.opacity = 0));
    }
    if (this.intro) {
      const was = this.intro.t; this.intro.t += dt * this.intro.speed;
      if (was < INTRO - 0.6 && this.intro.t >= INTRO - 0.6) this.sfx.play('bell');
      if (this.intro.t >= INTRO) { this.intro = null; for (const R of this.robots) { R.root.position.set(R.x, 0, 0); R.root.rotation.set(0, R.facing > 0 ? Math.PI / 2 : -Math.PI / 2, 0); } }
    }
    if (this.intro) this.robots.forEach((R, i) => this.poseIntro(R, i, T, dt));
    else for (const R of this.robots) this.poseRobot(R, T, dt, now);
    this.updateTransients(now, dt);
    this.updateDebris(dt);
    this.updateCrowd(this.realT, realDt);
    this.fx.update(dt); this.smoke.update(dt); this.sky.update(realDt); this.confetti.update(realDt);
    if (!skipRender) { this.sfx.crowd(Math.min(1, Math.max(this.cheer, this.hype))); this.sfx.setSlow(this.timeScale < 1 ? 1 - this.timeScale : 0); }
    // letterbox and title while the knockout plays
    const cineK = this.cine ? clamp01((this.realT - this.cine.t0) / 0.35) * (this.koT ? 1 - clamp01((this.realT - this.koT - 2.2) / 0.8) : 1) : 0;
    for (const b of this.bars) b.style.height = (cineK * 9).toFixed(2) + '%';
    if (this.cine && this.koT) {
      const u = this.realT - this.koT, h = this.el.clientHeight;
      this.koTitle.style.fontSize = Math.round(h * 0.11) + 'px';
      this.koTitle.style.opacity = clamp01(u / 0.15) * (1 - clamp01((u - 2.6) / 0.6));
      this.koTitle.style.transform = `translate(-50%,-50%) scale(${1.6 - 0.6 * eo(clamp01(u / 0.25)) + u * 0.02})`;
    } else this.koTitle.style.opacity = 0;
    { const u = this.realT - this.sdT, h = this.el.clientHeight;
      this.sdTitle.style.fontSize = Math.round(h * 0.1) + 'px';
      this.sdTitle.style.opacity = clamp01(u / 0.12) * (1 - clamp01((u - 1.6) / 0.3));
      this.sdTitle.style.transform = `translate(-50%,-50%) scale(${1.6 - 0.6 * eo(clamp01(u / 0.2)) + Math.max(0, u) * 0.03})`;
      const live = this.suddenDeath ? 0.6 + Math.random() * 0.9 : 0;
      for (const m of this.ropeMats ?? []) m.emissive.setRGB(0.25 * live, 0.55 * live, 1.0 * live); }
    if (this.finishing) {
      const u = this.realT - this.finishing.t0, h = this.el.clientHeight;
      this.finishTitle.style.fontSize = Math.round(h * 0.12) + 'px';
      this.finishTitle.style.opacity = clamp01(u / 0.12) * (1 - clamp01((u - 1.35) / 0.25));
      this.finishTitle.style.transform = `translate(-50%,-50%) scale(${1.8 - 0.8 * eo(clamp01(u / 0.2)) + u * 0.04})`;
    } else this.finishTitle.style.opacity = 0;

    // camera: a slow broadcast drift unless the viewer has taken over, plus shake on big hits
    const idle = performance.now() - this.userMoved > 6000;
    if (this.cine) {
      // low and close on the falling bot, sliding round as it goes down, then a slow pull back
      const { R, A } = this.cine, F = R.fall, u = this.realT - this.cine.t0;
      const com = F ? F.p.clone() : this.finishing ? A.chestWorld().lerp(R.chestWorld(), 0.55) : R.chestWorld();
      const after = this.koT ? clamp01((this.realT - this.koT - 1.2) / 3) : 0;
      const side = Math.sign(A.x - R.x) || 1;
      const orbit = -0.5 + u * 0.12;
      const dist = 6.2 + eio(after) * 6 + (this.finishing && !F ? Math.abs(A.x - R.x) * 0.45 : 0);
      let want;
      if (F?.style === 'rocket') {
        // ride along beside it over the crowd, hold on the fireworks, then come back to the winner
        let target;
        if (!F.gone) { want = new THREE.Vector3(A.x * 0.3 + com.x * 0.7 - F.dir * 3, 2 + com.y * 0.55, 10 + Math.abs(com.x - A.x) * 0.55); target = com; }
        else {
          const k = eio(clamp01((this.realT - this.koT - 2.6) / 2.2));
          target = com.clone().lerp(A.chestWorld(), k);
          want = new THREE.Vector3(com.x * 0.5, 5, 26).lerp(new THREE.Vector3(A.x - F.dir * 2.5, 3.2, 10.5), k);
        }
        this.camera.position.lerp(want, u < 0.1 ? 0.25 : 0.06);
        this.controls.target.lerp(target, 0.1);
        this.followSpot.intensity *= 0.9;
      } else {
      if (F?.off) want = new THREE.Vector3(com.x - side * 0.6, 2.6 + eio(after) * 2.5, 4.6 + eio(after) * 3);
      else {
        want = new THREE.Vector3(com.x + side * Math.sin(orbit) * dist * 0.8, Math.max(1.4, com.y * 0.5 + 1.2) + eio(after) * 3.5, Math.cos(orbit) * dist);
        want.x = Math.max(-RING + 0.9, Math.min(RING - 0.9, want.x));
        if (Math.abs(want.z) > RING - 0.9) want.y = Math.max(want.y, 3.4);
        if (F?.style === 'kneel') { want.z = Math.max(-RING + 1.4, Math.min(RING - 1.4, want.z)); want.y = Math.max(want.y, 2.2); }
      }
      this.camera.position.lerp(want, u < 0.1 ? 0.25 : 0.07);
      this.controls.target.lerp(com.clone().setY(Math.max(0.4, com.y)), 0.12);
      const fs = this.followSpot; fs.position.set(com.x * 0.6, 12, 3); fs.target.position.copy(com); fs.intensity += ((F?.off ? (F.landed ? 230 : 80) : 0) - fs.intensity) * 0.05;
      }
    } else if (this.intro && idle) {
      // wide on the walk-out, in close for the warm-up, back to the fight framing at the bell
      const t = this.intro.t, a = -0.28 + 0.28 * eio(clamp01(t / 5));
      const pushIn = eio(seg(t, 4.6, 6.0)) * (1 - eio(seg(t, 7.4, INTRO)));
      const rad = 19.5 - 3 * eio(clamp01(t / 4.5)) - 4.6 * pushIn;
      this.camera.position.lerp(new THREE.Vector3(Math.sin(a) * rad, 8 - 1.6 * eio(clamp01(t / 4.5)) - 2.4 * pushIn, Math.cos(a) * rad), 0.05);
      this.controls.target.lerp(new THREE.Vector3(0, 1.2 + 0.7 * clamp01(t / 4), t < 2 ? 1.5 : 0), 0.05);
    } else if (idle) {
      const a = Math.sin(T * 0.12) * 0.22;
      const mid = (this.robots[0].x + this.robots[1].x) / 2;
      // push in while the weapons fire, ease back out after
      const want = this.attacking && this.playing && this.turnT > 0.4 && this.turnT < 1.7 ? 1 : 0;
      this.focus += (want - this.focus) * Math.min(1, dt * 2.2);
      const rad = 16.5 - 5.2 * this.focus;
      const pos = new THREE.Vector3(Math.sin(a) * rad + mid * (0.6 + 0.3 * this.focus), 6.4 - 1.6 * this.focus + Math.sin(T * 0.21) * 0.5, Math.cos(a) * rad);
      this.camera.position.lerp(pos, 0.03 + this.focus * 0.03);
      this.controls.target.lerp(new THREE.Vector3(mid * 0.9, 1.9 + 0.2 * this.focus, 0), 0.06);
    }
    // a director (the trailer) can place the camera itself: director(camera, target, dt)
    if (this.director) this.director(this.camera, this.controls.target, dt);
    this.controls.update();
    if (this.shake > 0.001) {
      const s = this.shake;
      this.camera.position.add(new THREE.Vector3(rand(-s, s), rand(-s, s), rand(-s, s)).multiplyScalar(0.35));
      this.shake *= Math.exp(-dt * 7);
    }
    if (skipRender) return;
    if (this.lite) this.renderer.render(this.scene, this.camera); else this.composer.render();
    this.placeChips();
  }

  poseRobot(R, T, dt, now) {
    const tt = this.turnT, a = R.anim;
    let x = R.x, lean = 0, bob = Math.sin(T * 2.2 + R.facing) * 0.025, walk = 0;
    const L = R.legs, Ar = R.arms;
    // guard stance by default
    let sh0 = -0.9, el0 = -1.3, sh1 = -0.8, el1 = -1.4, spine = 0.06, armTwist = 0, twist = 0, crouchA = 0, rise = 0;
    // damage: hurt bots limp, walk slower and sag
    const hpFrac = clamp01((R.hp ?? 100) / (R.maxHp ?? 100));
    const inj = clamp01((0.65 - hpFrac) / 0.65);
    const limp = clamp01(R.scars.blast * 0.9 + inj * 0.45);
    if (a?.kind === 'walk') {
      const n = a.steps ?? 1, u = seg(tt, a.t0, a.t0 + (a.dur ?? 0.4 * (1 + limp * 1.1))); x = a.from + (a.to - a.from) * (a.sprint ? u * u * (3 - 2 * u) * 0.3 + u * 0.7 : eio(u)); if (u >= 1) { R.x = a.to; R.anim = null; }
      walk = Math.sin(u * Math.PI * 2 * n) * (u < 1 ? 1 : 0) * (a.sprint ? 1.5 : 1); bob += Math.abs(walk) * 0.06 - Math.max(0, -walk) * limp * 0.12;
      if (a.sprint && u < 1) { lean += 0.28 * Math.sin(Math.min(1, u * 4) * Math.PI / 2); sh1 = -0.8 - walk * 0.5; el1 = -1.6; }
      const stepN = Math.floor(u * 2 * n + 0.25); if (u < 1 && stepN !== a.stepN) { a.stepN = stepN; this.snd('step', { heavy: 1 + limp * 0.4, gap: 0.08 }, x); }
    }
    if (a?.kind === 'draw') {
      const u = tt - a.t0, reach = eio(seg(u, 0, 0.3)), pull = eio(seg(u, 0.36, 0.62)), down = eio(seg(u, 1.05, 1.3));
      if (u >= 0.33 && !a.drawn) { a.drawn = true; R.setWeapon('axe'); R.weaponShow = 1; this.snd('shing', {}, R.x); }
      if (u >= 0.62 && !a.glint) { a.glint = true; const p = R.muzzleWorld(); this.burst(p, 'spark', 26, 3, { size: [0.03, 0.06] }); this.light(p, 0xfff2d0, 35, 260); }
      // behind the head (-3.1), then up high with the blade to the sky (-2.6, straight elbow), then back to guard
      sh0 = -0.9 + (-2.2 * reach) + (0.5 * pull) + (1.7 * down); el0 = -1.3 + (-0.6 * reach) + (1.75 * pull) + (-1.15 * down);
      spine = 0.06 - 0.18 * reach * (1 - down); twist = 0.25 * reach * (1 - pull);
      if (u > 1.35) R.anim = null;
    }
    if (a?.kind === 'bump') { const u = seg(tt, a.t0, a.t0 + 0.35); x = R.x + Math.sin(u * Math.PI) * 0.2 * R.facing; if (u >= 1) R.anim = null; }
    if (a?.kind === 'struggle' && !a.heard) { a.heard = true; this.snd('creak', {}, R.x); }
    if (a?.kind === 'struggle') { const u = seg(tt, a.t0, a.t0 + 0.6); x = R.x + Math.sin(u * 40) * 0.05 * (1 - u); if (u >= 1) R.anim = null; }
    if (a?.kind === 'attack') {
      let u = tt - a.t0;
      // an attack on the run (the axe finisher): sprint in, winding up on the way, so the blow lands as it arrives
      if (a.run) {
        const r = a.run, ur = seg(tt, a.t0, a.t0 + r.dur);
        x = r.from + (r.to - r.from) * (ur * ur * (3 - 2 * ur) * 0.3 + ur * 0.7);
        if (ur < 1) {
          walk = Math.sin(ur * Math.PI * 2 * r.steps) * 1.5; bob += Math.abs(walk) * 0.06; lean += 0.28 * Math.sin(Math.min(1, ur * 4) * Math.PI / 2);
          sh1 = -0.8 - walk * 0.5; el1 = -1.6;
          const stepN = Math.floor(ur * 2 * r.steps + 0.25); if (stepN !== a.stepN) { a.stepN = stepN; this.snd('step', { heavy: 1.2, gap: 0.06 }, x); }
        } else { R.x = r.to; x = r.to; }
        u = tt - a.t0 - (r.dur - 0.25);
      }
      if (a.weapon === 'axe') {
        const wind = eo(seg(u, a.run ? -0.4 : 0, 0.22)), chop = eio(seg(u, 0.22, 0.34)), back = seg(u, 0.55, 0.85), rel = 1 - eio(back);
        if (a.style === 'uppercut') {
          // drop low with the blade down and back, then drive up through the target, rising onto the toes
          sh0 = -0.9 + wind * 1.5 - chop * 3.9 * rel + (1 - rel) * 0; el0 = -1.3 + wind * 1.0 + chop * 0.3;
          spine = 0.06 + wind * 0.45 - chop * 0.55; crouchA = wind * (1 - chop) * 0.45; rise = chop * rel * 0.18;
          lean = -chop * 0.18 * rel;
        } else if (a.style === 'forehand' || a.style === 'backhand') {
          // a flat swing: the torso coils away, then uncoils through the hit like a tennis stroke
          const sgn = a.style === 'forehand' ? 1 : -1;
          twist = sgn * (0.95 * wind - 1.75 * chop) * rel;
          sh0 = -1.35 * Math.max(wind, chop) * rel - 0.9 * (1 - Math.max(wind, chop) * rel); el0 = -1.3 + 1.05 * Math.max(wind, chop) * rel;
          armTwist = sgn * (-0.9 * wind + 1.1 * chop) * rel; spine = 0.1; crouchA = 0.18 * Math.max(wind, chop) * rel;
          lean = chop * 0.1 * rel;
        } else {
          sh0 = -0.9 - wind * 2.3 + chop * 3.4 - back * 0.2; el0 = -1.3 + wind * 1.1 - chop * 0.9; spine = 0.06 - wind * 0.25 + chop * 0.45;
          lean = chop * 0.2 * (1 - back);
        }
        if (a.reach) x = R.x + R.facing * 0.35 * Math.sin(seg(u, 0.1, 0.7) * Math.PI);
        // a bright arc where the blade passes
        if (u > 0.22 && u < 0.36 && !a.trail) { a.trail = true; this.axeTrail(R, a.style); }
      } else if (a.weapon === 'rocket') {
        spine = -0.08 * Math.sin(seg(u, 0.18, 0.6) * Math.PI); sh0 = -0.4; el0 = -0.6;
      } else {
        const aim = eo(seg(u, 0, 0.18)), recoil = Math.sin(seg(u, 0.2, 0.5) * Math.PI) * (a.weapon === 'laser' ? 0.25 : 0.1);
        sh0 = -0.9 + aim * (-0.7 + 0.25 * recoil); el0 = -1.3 + aim * 1.25; spine = 0.06 - recoil * 0.4;
        armTwist = 0;
      }
      if (u > 1.1) R.anim = null;
    }
    if (R.fall) return this.poseFallen(R, T, dt, now);
    // the shield arm comes up with a held shield
    if (R.shield && (R.shield.kind === 'heat' || R.shield.kind === 'kinetic')) { sh1 = -1.35; el1 = -0.25; }
    // hurt: knocked back and flash
    let hurt = 0;
    if (R.hurtT) { const u = (now - R.hurtT) / (300 / this.turnSpeed); hurt = u < 1 ? Math.sin(Math.min(1, u * 3) * Math.PI) * (1 - u) * R.hurtK : 0; }
    lean -= hurt * 0.35; x -= R.facing * hurt * 0.25;
    if (hurt && R.hitStyle === 'uppercut') rise += hurt * 0.25;
    if (hurt && (R.hitStyle === 'forehand' || R.hitStyle === 'backhand')) twist += hurt * 0.5 * (R.hitStyle === 'forehand' ? -1 : 1);
    for (const m of R.flashMats) m.emissive.setRGB(hurt * 0.9, hurt * 0.18, hurt * 0.08);
    // frozen: everything slows, ice grows
    R.iceT += ((R.frozen ? (R.frozenSolid ? 2.05 : 1) : 0) - R.iceT) * Math.min(1, dt * (R.frozenSolid ? 3 : 8));
    R.iceShell.visible = R.iceT > 0.02; R.iceShell.scale.setScalar(Math.max(0.001, R.iceT));
    if (R.frozen) { bob *= 0.1; walk = 0; }

    // the winner, once the loser has landed: turns to the crowd, arms up and pumping, like a boxer
    const vic = this.winner === this.robots.indexOf(R) && this.koT != null ? eio(clamp01((this.realT - this.koT - 0.9) / 0.7)) : 0;
    if (vic > 0) {
      const tv = this.realT - this.koT, pump = Math.sin(tv * 6.5) * 0.24, mix = (a0, b0) => a0 + (b0 - a0) * vic;
      sh0 = mix(sh0, -2.9 + pump); el0 = mix(el0, -0.2); sh1 = mix(sh1, -2.9 - pump); el1 = mix(el1, -0.2);
      spine = mix(spine, -0.14); lean = mix(lean, -0.08); armTwist = mix(armTwist, 0);
      bob += Math.abs(Math.sin(tv * 6.5)) * 0.08 * vic; crouchA = mix(crouchA, 0); rise = mix(rise, 0.04);
    }

    // a damaged bot's idle wobbles and its head hangs to one side; now and then it twitches
    if (!R.frozen && inj > 0.3 && Math.random() < dt * inj * 1.5) R.twitchT = now;
    const twitch = R.twitchT ? Math.max(0, 1 - (now - R.twitchT) / 160) : 0;
    R.root.position.x = x;
    R.root.rotation.z = 0;
    R.body.position.y = bob - limp * 0.06 - crouchA * 0.45 + rise;
    R.body.rotation.x = lean + limp * 0.08;
    R.body.rotation.z = limp * 0.09 + twitch * 0.05 * Math.sin(now * 0.08);
    R.torso.rotation.x = spine + inj * 0.12; R.torso.rotation.y = twist;
    L[0].hip.rotation.x = walk * 0.6 - 0.15; L[1].hip.rotation.x = -walk * 0.6 * (1 - limp * 0.6) - 0.15;
    L[0].knee.rotation.x = 0.3 + Math.max(0, walk) * 0.6 + crouchA * 1.6; L[1].knee.rotation.x = 0.3 + Math.max(0, -walk) * 0.6 * (1 - limp * 0.8) + crouchA * 1.6;
    if (crouchA) { L[0].hip.rotation.x -= crouchA * 0.8; L[1].hip.rotation.x -= crouchA * 0.8; }
    Ar[0].shoulder.rotation.x = sh0; Ar[0].elbow.rotation.x = el0; Ar[0].shoulder.rotation.z = armTwist;
    Ar[1].shoulder.rotation.x = sh1; Ar[1].elbow.rotation.x = el1;
    if (vic > 0) {
      // face out over the crowd, arms spread into a V
      R.root.rotation.y = (R.facing > 0 ? Math.PI / 2 : -Math.PI / 2) - R.facing * 1.3 * vic;
      Ar[0].shoulder.rotation.z = -0.42 * vic; Ar[1].shoulder.rotation.z = 0.42 * vic;
    }
    R.neck.rotation.x = -spine * 0.5 + inj * 0.15 - vic * 0.25;
    R.neck.rotation.z = inj * 0.28 * R.facing + twitch * 0.3;
    if (R.dazed) {
      const d = eo(clamp01((this.realT - R.dazed.t0) / 0.35)) * (R.frozen ? 0.15 : 1), w = this.realT;
      R.body.rotation.z += Math.sin(w * 3.1) * 0.14 * d; R.body.rotation.x += (0.1 + Math.sin(w * 1.7) * 0.06) * d;
      R.body.position.y -= 0.12 * d;
      for (const l of L) l.knee.rotation.x += 0.35 * d;
      Ar[0].shoulder.rotation.x += (-0.15 - sh0) * d; Ar[1].shoulder.rotation.x += (-0.1 - sh1) * d;
      Ar[0].elbow.rotation.x += (-0.25 - el0) * d; Ar[1].elbow.rotation.x += (-0.3 - el1) * d;
      Ar[0].shoulder.rotation.z = -0.15 * d + Math.sin(w * 3.1) * 0.1 * d; Ar[1].shoulder.rotation.z = 0.15 * d + Math.sin(w * 3.1) * 0.1 * d;
      R.neck.rotation.x += 0.5 * d; R.neck.rotation.z += Math.sin(w * 2.3) * 0.4 * d;
      R.coreMat.emissiveIntensity = Math.random() < 0.15 ? 3 : 0.3;
      if (Math.random() < dt * 4) this.burst(R.headWorld(), 'spark', 6, 2.5, { gravity: -6, size: [0.025, 0.05] });
    }
    R.root.position.y = 0; R.root.updateMatrixWorld(true);
    this.damageFx(R, dt, now, inj);

    // weapons pop in
    if (R.weapon) { R.weaponShow = Math.min(1, R.weaponShow + dt * 6 * this.turnSpeed); const w = R.weapons[R.weapon]; w.scale.setScalar(0.4 + 0.6 * eo(R.weaponShow)); }
    // chest core breathes; it flares while recharging
    const charge = R.chargeT ? Math.max(0, 1 - (now - R.chargeT) / (1100 / this.turnSpeed)) : 0;
    const flicker = inj > 0.45 && Math.random() < inj * 0.25 ? 0.15 : 1;
    R.coreMat.emissiveIntensity = (2.5 + Math.sin(T * 3) * 0.5 + charge * 8) * 2.4 * flicker;

    // shields
    const S = R.shields, sh = R.shield;
    for (const k of ['energy', 'heat', 'kinetic']) S[k].visible = false;
    if (sh) {
      const up = eo(seg(tt, sh.t0, sh.t0 + 0.18)), down = this.playing ? seg(tt, sh.until, sh.until + 0.25) : 0, v = up * (1 - down);
      const hitK = sh.hitT ? Math.max(0, 1 - (now - sh.hitT) / 350) : 0;
      if (v > 0.01) {
        const s = S[sh.kind]; s.visible = true;
        if (sh.kind === 'energy') { S.energyMat.uniforms.uAlpha.value = v; S.energyMat.uniforms.uTime.value = T; S.energyMat.uniforms.uHit.value = hitK; s.scale.set(0.95 * (0.6 + 0.4 * v), 1.15 * (0.6 + 0.4 * v), 0.95 * (0.6 + 0.4 * v)); }
        if (sh.kind === 'heat') { s.scale.setScalar(0.3 + 0.7 * v); S.heatGlow.emissiveIntensity = (1.4 + Math.sin(T * 14) * 0.25 + hitK * 5) * 2.4; }
        if (sh.kind === 'kinetic') { s.scale.setScalar(0.3 + 0.7 * v); s.position.x = 0.3 - hitK * 0.08; }
      }
      if (down >= 1) R.shield = null;
    }

    // flamethrower stream, burning bodies
    if (R.flaming && tt < R.flaming.until && tt > 0.78) {
      const from = R.muzzleWorld(), other = this.robots[this.robots[0] === R ? 1 : 0];
      const reach = R.flaming.outcome === 'out-of-range' ? 3.2 : Math.min(3.4, Math.abs(other.x - R.x) - (R.flaming.outcome === 'blocked' ? 0.9 : 0.2));
      const dir = new THREE.Vector3(R.facing, -0.05, 0);
      const n = Math.round(dt * 650 * Math.max(0.3, Math.min(1, reach / 3.2)));
      this.fx.emit(n, { pos: from, dir, spread: 0.13, speed: [reach * 3, reach * 4.2], life: [0.24, 0.36], size: [0.16, 0.3], grow: 3.4, ramp: 'fire', drag: 1.8, gravity: 1.2 });
      this.fx.emit(Math.round(n / 5), { pos: from, dir, spread: 0.25, speed: [reach * 2.5, reach * 3.5], life: [0.3, 0.6], size: [0.04, 0.08], grow: 0.5, ramp: 'ember', drag: 0.8, gravity: 2 });
      if (Math.random() < 0.5) this.smoke.emit(2, { pos: from.clone().add(new THREE.Vector3(R.facing * reach * 0.8, 0.3, 0)), speed: [0.3, 1], dir: new THREE.Vector3(0, 1, 0), life: [0.6, 1.2], size: [0.5, 0.8], grow: 3, ramp: 'smoke', posJitter: 0.4 });
      if (!R.flameLight) { R.flameLight = new THREE.PointLight(0xff7a2a, 0, 10, 1.5); this.scene.add(R.flameLight); }
      R.flameLight.position.copy(from).add(new THREE.Vector3(R.facing * reach * 0.6, 0, 0)); R.flameLight.intensity = 22 + Math.random() * 16;
    } else if (R.flameLight) { R.flameLight.intensity *= 0.8; }
    if (R.flaming && tt >= R.flaming.until) R.flaming = null;
    if (R.burning && !R.ko) {
      const c = R.chestWorld();
      this.fx.emit(Math.round(dt * 120), { pos: c, posJitter: 0.45, dir: new THREE.Vector3(0, 1, 0), spread: 0.15, speed: [0.8, 1.8], life: [0.25, 0.5], size: [0.15, 0.3], grow: 1.8, ramp: 'fire', drag: 0.8, gravity: 1.5 });
      if (Math.random() < dt * 8) this.smoke.emit(1, { pos: c.clone().add(new THREE.Vector3(0, 0.6, 0)), speed: [0.3, 0.8], life: [0.8, 1.4], size: [0.3, 0.5], grow: 3, ramp: 'smoke', posJitter: 0.3 });
    }
    if (R.frozen && Math.random() < dt * 10) this.fx.emit(1, { pos: new THREE.Vector3(R.x, 0.6, 0), posJitter: 0.6, speed: [0.1, 0.4], life: [0.6, 1.2], size: [0.06, 0.12], ramp: 'ice', drag: 0.5 });
  }

  poseFallen(R, T, dt, now) {
    const F = R.fall;
    if (F.style === 'shatter') return;
    if (F.style === 'kneel') return this.poseKneel(R, dt, now);
    if (F.style === 'rocket') return this.poseRocket(R, dt, now);
    if (!F.settled) this.stepFall(R, dt, false);
    const L = R.legs, Ar = R.arms, flying = !F.landed;
    // limbs flail while it's in the air, then go limp
    if (!flying && R.landedAt == null) R.landedAt = now;
    const f = flying ? 1 : F.settled && F.quiet ? 0 : Math.max(0, 1 - (now - R.landedAt) / 400);
    const fl = F.flail * 9;
    Ar[0].shoulder.rotation.x = -2.6 * f + Math.sin(fl) * 0.6 * f - 0.3 * (1 - f); Ar[0].elbow.rotation.x = -0.4 - Math.sin(fl * 1.3) * 0.4 * f;
    Ar[1].shoulder.rotation.x = -2.3 * f + Math.sin(fl + 1.7) * 0.6 * f - 0.5 * (1 - f); Ar[1].elbow.rotation.x = -0.6;
    Ar[0].shoulder.rotation.z = -0.5 * f - 0.25; Ar[1].shoulder.rotation.z = 0.5 * f + 0.25;
    L[0].hip.rotation.x = -0.9 * f + Math.sin(fl * 0.8) * 0.4 * f - 0.25; L[1].hip.rotation.x = -0.3 * f - Math.sin(fl * 0.8) * 0.4 * f + 0.1;
    L[0].knee.rotation.x = 1.1 * f + 0.25; L[1].knee.rotation.x = 0.5 * f + 0.15;
    R.body.position.y = 0; R.body.rotation.set(0, 0, 0); R.torso.rotation.x = 0.15;
    R.neck.rotation.x = flying ? Math.sin(fl * 0.7) * 0.4 : -0.35; R.neck.rotation.z = 0.35;
    for (const m of R.flashMats) m.emissive.setRGB(0, 0, 0);
    for (const k of ['energy', 'heat', 'kinetic']) R.shields[k].visible = false;
    R.iceShell.visible = false; R.setWeapon(null);
    R.coreMat.emissiveIntensity = Math.random() < 0.08 ? 3 : 0.2;
    R.root.updateMatrixWorld(true);
    this.damageFx(R, dt, now, 1);
  }

  // ---- scripted knockouts: kneel (laser) and rocket ----------------------------------------
  startScripted(R, style, A) {
    const F = R.fall;
    F.style = style; F.t = 0; F.off = false; F.x0 = R.x; F.f = R.facing; F.A = A;
    if (style === 'rocket') {
      const rk = (F.rocket = this.rocketMesh());
      rk.rotation.y = Math.PI / 2; rk.position.set(0, 0.42, 0.62); // nose buried in the chest, tail out the front
      R.torso.add(rk);
      F.end = new THREE.Vector3(F.dir * 30, 15, -2); F.start = new THREE.Vector3(R.x, 1.66, 0); F.T = 2.0; F.lightT = 0; F.shells = null;
      this.snd('launch', { gap: 0 }, R.x); this.snd('whoosh', { big: 1.4 }, R.x);
    }
  }

  // laser: it reels, drops to its knees, wobbles, then goes face first into the mat
  poseKneel(R, dt, now) {
    const F = R.fall, f = F.f, L = R.legs, Ar = R.arms;
    F.t += dt; const t = F.t;
    const recoil = Math.sin(Math.PI * clamp01(t / 0.32)), drop = clamp01((t - 0.28) / 0.28), dropE = drop * drop;
    const T0 = 1.45, D = 0.42, AF = 1.45, KH = 0.08;
    const tipU = clamp01((t - T0) / D), a = t < T0 + D ? AF * tipU * tipU : AF - 0.07 * Math.sin(Math.min(Math.PI, (t - T0 - D) * 14)) * Math.exp(-(t - T0 - D) * 6);
    if (!F.landed && t >= T0 + D) { F.landed = true; this.landFx(R, 0, true); }
    if (!F.kneeThud && drop >= 1) { F.kneeThud = true; this.snd('thud', { big: 0.55, gap: 0 }, R.x); this.shake = Math.max(this.shake, 0.25); this.smoke.emit(24, { pos: new THREE.Vector3(R.x, 0.1, 0), posJitter: 0.4, dir: new THREE.Vector3(0, 0.3, 0), spread: 1, speed: [0.6, 1.6], life: [0.6, 1.1], size: [0.3, 0.5], grow: 2.5, drag: 2.5, ramp: 'dust' }); }
    if (t > T0 + D + 0.5) F.settled = true;
    const x = F.x0 - f * 0.28 * clamp01(t / 0.32);
    const kh = KH + 0.12 * clamp01((a - 0.9) / 0.55); // the knees slide and lift a little as it lies down
    const th = -f * a, rootY0 = -0.52 * dropE;
    if (a > 0) R.root.position.set(x + 0.6 * Math.sin(th), kh - 0.6 * Math.cos(th), 0);
    else R.root.position.set(x, rootY0, 0);
    R.root.rotation.z = th;
    // legs: knees bend as it drops; the shins stay flat on the mat as it tips
    const knee = drop * Math.PI / 2 - a;
    for (const l of L) { l.hip.rotation.x = 0; l.knee.rotation.x = Math.max(0, knee); }
    // reel back from the beam, slump forward on the knees, wobble
    const hold = clamp01((t - 0.56) / 0.3) * (1 - clamp01((t - T0) / 0.2));
    R.body.position.y = 0; R.body.rotation.set(-0.38 * recoil, 0, Math.sin(t * 7) * 0.05 * hold);
    R.torso.rotation.x = 0.32 * drop + 0.06 * Math.sin(t * 5) * hold; R.torso.rotation.y = 0;
    R.neck.rotation.x = -0.6 * recoil + 0.55 * drop; R.neck.rotation.z = F.landed ? 0.5 : 0; R.neck.rotation.y = 0;
    const sw = Math.sin(t * 6) * 0.12 * hold, flop = clamp01((t - T0) / 0.25);
    Ar[0].shoulder.rotation.x = -1.0 * recoil + sw - 0.4 * flop; Ar[1].shoulder.rotation.x = -0.8 * recoil - sw - 0.4 * flop;
    Ar[0].shoulder.rotation.z = -0.12 - 0.5 * flop; Ar[1].shoulder.rotation.z = 0.12 + 0.5 * flop;
    Ar[0].elbow.rotation.x = -0.2; Ar[1].elbow.rotation.x = -0.25;
    for (const m of R.flashMats) m.emissive.setRGB(0, 0, 0);
    for (const k of ['energy', 'heat', 'kinetic']) R.shields[k].visible = false;
    R.iceShell.visible = false; R.setWeapon(null);
    R.coreMat.emissiveIntensity = t < T0 ? (Math.random() < 0.3 ? 4 : 0.3) : Math.random() < 0.08 ? 3 : 0.2;
    R.root.updateMatrixWorld(true);
    F.p.copy(R.chestWorld());
    if (t > 0.5 && t < T0 && Math.random() < dt * 9) { const c = R.chestWorld(); this.burst(c, 'spark', 10, 4, { gravity: -9, size: [0.03, 0.06] }); this.snd('zap', { gap: 0.12 }, R.x); }
    this.damageFx(R, dt, now, 1);
  }

  // rocket: pinned to the rocket's nose, out of the ring, over the crowd, then fireworks
  poseRocket(R, dt, now) {
    const F = R.fall, L = R.legs, Ar = R.arms, d = F.dir;
    F.t += dt; F.flail += dt;
    if (F.gone) { if (F.shells) this.fireworkShells(F, dt); return; }
    const u = clamp01(F.t / F.T), s = 0.3 * u + 0.7 * u * u, rise = 0.55 * s + 0.45 * Math.pow(s, 0.6);
    const px = F.start.x + (F.end.x - F.start.x) * s, py = F.start.y + (F.end.y - F.start.y) * rise, pz = F.end.z * s;
    // which way it's heading: the bot rides back first, folded round the rocket
    const vx = px - (F.px ?? F.start.x), vy = py - (F.py ?? F.start.y); F.px = px; F.py = py;
    if (Math.abs(vx) + Math.abs(vy) > 1e-5) F.phi = (F.phi ?? 0.5) + (Math.atan2(vy, Math.abs(vx)) - (F.phi ?? 0.5)) * Math.min(1, dt * 12);
    const phi = F.phi ?? 0.5;
    const jolt = clamp01(F.t / 0.12);
    const th = d * phi * jolt + Math.sin(F.flail * 5) * 0.08;
    F.p.set(px, py, pz);
    R.root.position.set(px + 1.66 * Math.sin(th), py - 1.66 * Math.cos(th), pz);
    R.root.rotation.z = th;
    const fl = F.flail * 11;
    R.body.position.y = 0; R.body.rotation.set(0, 0, 0);
    R.torso.rotation.x = 0.45 * jolt; R.neck.rotation.x = 0.5 * jolt + Math.sin(fl * 0.7) * 0.2; R.neck.rotation.z = 0.2;
    Ar[0].shoulder.rotation.x = -1.3 * jolt + Math.sin(fl) * 0.5; Ar[1].shoulder.rotation.x = -1.1 * jolt + Math.sin(fl + 1.9) * 0.5;
    Ar[0].shoulder.rotation.z = -0.5; Ar[1].shoulder.rotation.z = 0.5; Ar[0].elbow.rotation.x = -0.5; Ar[1].elbow.rotation.x = -0.6;
    L[0].hip.rotation.x = -1.2 * jolt + Math.sin(fl * 0.8) * 0.35; L[1].hip.rotation.x = -0.9 * jolt - Math.sin(fl * 0.8) * 0.35;
    L[0].knee.rotation.x = 0.7 + Math.sin(fl) * 0.2; L[1].knee.rotation.x = 0.5;
    for (const m of R.flashMats) m.emissive.setRGB(0, 0, 0);
    for (const k of ['energy', 'heat', 'kinetic']) R.shields[k].visible = false;
    R.iceShell.visible = false; R.setWeapon(null);
    R.coreMat.emissiveIntensity = Math.random() < 0.3 ? 4 : 0.4;
    R.root.updateMatrixWorld(true);
    // exhaust: fire, a smoke trail that hangs in the air, a flickering light
    const tail = F.rocket.localToWorld(new THREE.Vector3(-0.55, 0, 0)), back = tail.clone().sub(F.rocket.localToWorld(new THREE.Vector3(0.3, 0, 0))).normalize();
    F.rocket.flame.scale.set(1, 1.6 + Math.random() * 1.2, 1);
    this.fx.emit(Math.max(1, Math.round(dt * 260)), { pos: tail, posJitter: 0.08, dir: back, spread: 0.25, speed: [3, 6], life: [0.12, 0.3], size: [0.25, 0.45], grow: 1.6, ramp: 'fire', drag: 2 });
    this.smoke.emit(Math.max(1, Math.round(dt * 90)), { pos: tail, posJitter: 0.15, dir: back, spread: 0.4, speed: [0.5, 1.5], life: [1.6, 2.6], size: [0.35, 0.6], grow: 3.2, ramp: 'smoke', drag: 1.5, gravity: 0.25 });
    F.lightT -= dt; if (F.lightT <= 0) { F.lightT = 0.1; this.light(tail, 0xff8a3a, 45, 160); }
    if (u >= 1) this.rocketPop(R);
  }

  rocketPop(R) {
    const F = R.fall, at = F.p.clone();
    F.gone = true; F.landed = true; F.settled = true;
    F.rocket.removeFromParent(); R.root.visible = false;
    this.snd('boom', { big: 1, gap: 0 }, at.x);
    const flash = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshBasicMaterial({ color: 0xfff0d0, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false }));
    flash.position.copy(at); this.scene.add(flash); this.transients.push({ mesh: flash, t0: this.now, life: 260, grow: 2, fade: true });
    this.burst(at, 'fire', 90, 6, { size: [0.4, 0.8], grow: 2, life: [0.3, 0.6], drag: 3 });
    // the shells: one big gold burst, then colours around it, then a crackle of twinkles
    const o = (x, y, z) => at.clone().add(new THREE.Vector3(x, y, z));
    F.shells = [
      { t: 0, at, ramp: 'fwGold', n: 600, sp: [8.5, 10], size: [0.42, 0.58] },
      { t: 0.35, at: o(-F.dir * 5, 2.5, -3), ramp: 'fwRed', n: 360, sp: [6, 7] },
      { t: 0.6, at: o(F.dir * 4, 4, 2), ramp: 'fwGreen', n: 360, sp: [6, 7] },
      { t: 0.85, at: o(-F.dir * 1.5, 6.5, -1), ramp: 'fwBlue', n: 380, sp: [6.5, 7.5] },
      { t: 1.1, at: o(F.dir * 6, 1, -4), ramp: 'fwPink', n: 320, sp: [5.5, 6.5] },
      { t: 1.5, at: o(0, 2, 0), ramp: 'twinkle', n: 500, sp: [2, 9], small: true },
    ];
    F.st = 0;
    this.fireworkShells(F, 0);
    this.cheer = 1; this.koT = this.realT; this.sfx.play('roar', { big: 1.3 });
    if (this.winner != null && this.winner !== 'draw') this.confettiBurst(this.winner);
  }

  fireworkShells(F, dt) {
    F.st += dt;
    for (const sh of F.shells) {
      if (sh.done || F.st < sh.t) continue;
      sh.done = true;
      const big = !sh.small;
      this.sky.emit(sh.n, { pos: sh.at, posJitter: 0.1, dir: new THREE.Vector3(0, 0, 0), spread: 1, speed: sh.sp, life: big ? [1.5, 2.3] : [0.8, 1.6], size: sh.size ?? (big ? [0.33, 0.45] : [0.2, 0.27]), grow: 0.35, ramp: sh.ramp, drag: 1.3, gravity: -2.2, posJitter: big ? 0.1 : 3 });
      if (big) this.sky.emit(Math.round(sh.n * 0.4), { pos: sh.at, dir: new THREE.Vector3(0, 0, 0), spread: 1, speed: [sh.sp[0] * 0.45, sh.sp[1] * 0.6], life: [1.8, 2.8], size: [0.21, 0.29], grow: 0.3, ramp: sh.ramp, drag: 1.1, gravity: -1.6 });
      this.light(sh.at, 0xffe6b0, 80, 500);
      this.snd(big ? 'firework' : 'sizzle', { gap: 0 }, sh.at.x * 0.3);
    }
    if (F.shells.every((sh) => sh.done)) F.shells = null;
  }

  // smoke from a hurt bot (a black column once it's down), sparks from torn-off sockets, scars easing in
  damageFx(R, dt, now, inj) {
    const ko = !!R.fall;
    R.scarShow.soot += (R.scars.soot - R.scarShow.soot) * Math.min(1, dt * 2.5);
    R.scarShow.blast += (R.scars.blast - R.scarShow.blast) * Math.min(1, dt * 6);
    R.scarU.uSoot.value = R.scarShow.soot; R.scarU.uBlast.value = R.scarShow.blast;
    R.scarU.uHeat.value = Math.max(0, 1 - (now - R.heatT) / 1800) ** 1.5;
    const sockets = R.sockets();
    const from = (k) => (k < sockets.length && Math.random() < 0.6 ? sockets[k] : ko ? R.chestWorld() : R.headWorld().add(new THREE.Vector3(-R.facing * 0.15, -0.35, 0)));
    const rate = ko ? 80 : inj * 18;
    let n = rate * dt; n = Math.floor(n) + (Math.random() < n % 1 ? 1 : 0);
    for (let q = 0; q < n; q++) {
      const p = from((Math.random() * Math.max(1, sockets.length)) | 0);
      this.smoke.emit(1, { pos: p, posJitter: ko ? 0.35 : 0.12, dir: new THREE.Vector3(0.12, 1, 0.06), spread: 0.15, speed: [0.6, ko ? 2.2 : 1.4], life: ko ? [2, 3.4] : [1.2, 2.2], size: ko ? [0.55, 0.95] : [0.3, 0.5], grow: ko ? 4.5 : 3.5, drag: 0.5, gravity: ko ? 0.9 : 0.5, ramp: 'soot' });
    }
    // a downed bot still burns a little
    if (ko && Math.random() < dt * 30) this.fx.emit(2, { pos: R.chestWorld(), posJitter: 0.35, dir: new THREE.Vector3(0, 1, 0), spread: 0.2, speed: [0.5, 1.4], life: [0.25, 0.5], size: [0.14, 0.26], grow: 1.6, ramp: 'fire', drag: 0.8, gravity: 1.5 });
    // exposed wiring spits sparks
    const sp = dt * (sockets.length * 0.7 + inj * 1.5 + (ko ? 3 : 0));
    if (Math.random() < sp) {
      const p = sockets.length ? sockets[(Math.random() * sockets.length) | 0] : R.chestWorld();
      this.burst(p, 'spark', 14, 4, { gravity: -9, drag: 0.6, size: [0.03, 0.06], life: [0.2, 0.5] });
      this.light(p, 0x9fd0ff, 18, 120);
    }
  }

  updateDebris(dt) {
    for (const d of this.debris) {
      if (d.rest) continue;
      const m = d.mesh;
      d.vel.y -= 9.8 * dt; m.position.addScaledVector(d.vel, dt);
      m.rotation.x += d.spin.x * dt; m.rotation.y += d.spin.y * dt; m.rotation.z += d.spin.z * dt;
      const ground = Math.abs(m.position.x) < RING + 0.5 && Math.abs(m.position.z) < RING + 0.5 ? 0.06 : -1.24;
      if (m.position.y < ground) {
        m.position.y = ground;
        if (d.vel.y < -2) { d.vel.y *= -0.35; d.vel.x *= 0.6; d.vel.z *= 0.6; d.spin.multiplyScalar(0.5); this.burst(m.position, 'spark', 6, 3, { gravity: -9, size: [0.03, 0.05] }); }
        else { d.rest = true; }
      }
    }
  }

  axeTrail(R, style) {
    this.snd('whoosh', { big: style === 'uppercut' ? 1.3 : 1 }, R.x);
    const pts = [];
    for (let k = 0; k <= 16; k++) {
      const u = k / 16;
      if (style === 'uppercut') { const a = Math.PI * 1.05 - u * 2.3; pts.push(new THREE.Vector3(R.x + R.facing * (0.5 + Math.sin(a) * 1.3), 1.45 + Math.cos(a) * 1.3, 0.2)); }
      else if (style === 'forehand' || style === 'backhand') { const sg = style === 'forehand' ? 1 : -1, a = -1.4 + u * 2.6; pts.push(new THREE.Vector3(R.x + R.facing * (0.35 + Math.cos(a) * 1.4), 1.55 + u * 0.15, sg * Math.sin(a) * 1.4)); }
      else { const a = -0.6 + u * 2.6; pts.push(new THREE.Vector3(R.x + R.facing * (0.55 + Math.sin(a) * 1.35), 1.65 + Math.cos(a) * 1.35, 0.2)); }
    }
    const m = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.06, 6), new THREE.MeshBasicMaterial({ color: R.palette.glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.scene.add(m); this.transients.push({ mesh: m, t0: this.now, life: 260 / this.turnSpeed, fade: true, thin: true });
  }

  updateTransients(now, dt) {
    const keep = [];
    for (const tr of this.transients) {
      const u = (now - tr.t0) / tr.life;
      if (u < 0) { if (tr.mesh) tr.mesh.visible = false; keep.push(tr); continue; }
      if (u >= 1) {
        if (tr.pooled) tr.mesh.intensity = 0;
        else if (tr.mesh) { this.scene.remove(tr.mesh); tr.mesh.traverse?.((o) => { o.geometry?.dispose?.(); if (o.material && !o.material.envMap) [].concat(o.material).forEach((m) => m.dispose()); }); }
        if (tr.html) tr.html.remove();
        if (tr.rocket && !tr.rocket.carry) this.explode(tr.rocket.to, false);
        continue;
      }
      keep.push(tr);
      if (tr.html) {
        const p = tr.world.clone(); p.y += u * 0.9; const s = this.toScreen(p);
        tr.html.style.left = s.x + 'px'; tr.html.style.top = s.y + 'px'; tr.html.style.opacity = u < 0.15 ? u / 0.15 : 1 - Math.max(0, (u - 0.6) / 0.4);
        continue;
      }
      const m = tr.mesh; m.visible = true;
      if (tr.light != null) { m.intensity = tr.light * (1 - u) ** 2; continue; }
      if (tr.rocket) {
        const { from, to, peak, facing, carry } = tr.rocket, k = carry ? u : eio(u);
        // the finisher's rocket rises a little off the shoulder, then levels out to hit the chest square on
        const at = (q) => { const p = from.clone().lerp(to, q); if (carry) p.y = to.y + (from.y - to.y) * (1 - q) ** 2 + peak * 4 * q * (1 - q) ** 2; else p.y += Math.sin(q * Math.PI) * peak; return p; };
        const p = at(k), ahead = at(Math.min(1, k + 0.02)); if (k >= 0.98) ahead.copy(p).x += facing * 0.1;
        m.position.copy(p); m.lookAt(ahead); m.rotateY(-Math.PI / 2);
        this.fx.emit(10, { pos: p, dir: new THREE.Vector3(-facing, 0, 0), spread: 0.2, speed: [1, 3], life: [0.12, 0.25], size: [0.12, 0.22], grow: 1.5, ramp: 'fire', drag: 2 });
        this.smoke.emit(4, { pos: p, speed: [0.1, 0.5], life: [0.7, 1.3], size: [0.25, 0.4], grow: 3, ramp: 'smoke', posJitter: 0.05 });
        continue;
      }
      if (tr.vel) { tr.vel.y -= 9.8 * dt; m.position.addScaledVector(tr.vel, dt); m.rotation.x += tr.spin.x * dt; m.rotation.y += tr.spin.y * dt; if (m.position.y < 0.05) { m.position.y = 0.05; tr.vel.multiplyScalar(0.4); tr.vel.y = Math.abs(tr.vel.y) * 0.3; } }
      if (tr.rise) m.position.y = 0.1 + u * tr.rise;
      if (tr.grow) m.scale.setScalar(1 + u * tr.grow);
      if (tr.thin) m.scale.x = m.scale.z = 1 - u * 0.7;
      if (tr.fade && m.material) m.material.opacity = (tr.mesh.material.userData.base ?? (tr.mesh.material.userData.base = m.material.opacity)) * (1 - u);
    }
    this.transients = keep;
  }

  toScreen(p) {
    const v = p.clone().project(this.camera);
    return { x: (v.x * 0.5 + 0.5) * this.el.clientWidth, y: (-v.y * 0.5 + 0.5) * this.el.clientHeight };
  }

  placeChips() {
    this.robots.forEach((R, i) => { const s = this.toScreen(R.headWorld().add(new THREE.Vector3(0, 0.35, 0))); this.chips[i].style.left = s.x + 'px'; this.chips[i].style.top = s.y + 'px'; });
  }
}
