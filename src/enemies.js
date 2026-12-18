// The campaign: each enemy teaches one n8n concept.
// decide(view, rng) receives exactly the same game state an n8n bot receives.
// stats tweaks an enemy's body (maxHp, regen, startEnergy) without changing the rules.

import { lookaheadDecide } from './lookahead.js';

const can = (view, action) => view.you.energy >= view.rules.costs[action];
const inLaser = (view) => view.distance <= view.rules.laserRange;
const inHeavy = (view) => view.distance <= view.rules.heavyRange;

export const ENEMIES = [
  {
    id: 'dummy',
    name: 'Training Dummy',
    teaches: 'The webhook contract: receive the state, return any valid action.',
    hint: 'It just stands there. Return an action and you win. The starter workflow already does.',
    decide: () => 'idle',
  },
  {
    id: 'plinker',
    name: 'Plinker',
    teaches: 'Energy: an IF that recharges before you run dry.',
    hint: 'Plinker runs the exact same logic as your starter bot. Beat yourself: what happens when it runs out of energy?',
    decide: (v) => (inLaser(v) ? 'laser' : 'advance'), // fizzles when broke, just like the starter
  },
  {
    id: 'turtle',
    name: 'Turtle',
    stats: { maxHp: 120 },
    teaches: 'Distance checks, and when the heavy attack is worth it.',
    hint: 'Lasers bounce off its shield, and it fires back when you are out of energy. Heavy attacks break shields, but only at range 1.',
    decide: (v) => {
      const enemyThreat = v.enemy.energy >= v.rules.costs.laser && v.distance <= v.rules.laserRange;
      if (!enemyThreat && inLaser(v) && can(v, 'laser')) return 'laser';
      if (can(v, 'shield') && enemyThreat) return 'shield';
      return v.you.energy < 40 ? 'recharge' : 'shield';
    },
  },
  {
    id: 'berserker',
    name: 'Berserker',
    stats: { maxHp: 150, regen: 10 },
    teaches: 'Kiting: a Switch on distance to keep it at arm\u2019s length.',
    hint: 'Too tough to out-trade. Its heavy only reaches 1 space, and movement resolves before attacks.',
    decide: (v) => {
      if (inHeavy(v) && can(v, 'heavy')) return 'heavy';
      if (inHeavy(v)) return 'recharge';
      if (can(v, 'advance')) return 'advance';
      return 'recharge';
    },
  },
  {
    id: 'accountant',
    name: 'The Accountant',
    teaches: 'Energy management: combining conditions on your energy and theirs.',
    hint: 'It punishes careless recharging and never runs dry. Watch its energy bar as well as yours.',
    decide: (v, rng) => {
      const enemyCanLaser = v.enemy.energy >= v.rules.costs.laser && inLaser(v);
      if (inHeavy(v) && can(v, 'heavy') && v.enemy.lastAction === 'shield') return 'heavy';
      if (inLaser(v) && can(v, 'laser') && (v.enemy.lastAction === 'recharge' || v.enemy.energy < 15)) return 'laser';
      if (enemyCanLaser && can(v, 'shield') && rng() < 0.35) return 'shield';
      if (v.you.energy < 30) return 'recharge';
      if (inLaser(v) && can(v, 'laser')) return 'laser';
      if (can(v, 'advance')) return 'advance';
      return 'recharge';
    },
  },
  {
    id: 'mimic',
    name: 'The Mimic',
    boss: true,
    teaches: 'Unpredictability: use history, a Code node, or an AI agent.',
    hint: 'It learns your habits during the fight and plays the best counter to what you usually do. Predictable bots lose.',
    stats: { maxHp: 90 },
    decide: (v, rng) => lookaheadDecide(v, rng),
  },
];

export const enemyById = (id) => ENEMIES.find((e) => e.id === id);

