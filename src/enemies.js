// The campaign: each enemy teaches one n8n concept, and now one piece of the weapon kit.
// decide(view, rng) receives exactly the same game state an n8n bot receives.
// stats tweaks an enemy's body (maxHp, regen, startEnergy) without changing the rules.

import { lookaheadDecide } from './lookahead.js';
import { can, inRange, usable, SHIELD_FOR, typeOf } from './helpers.js';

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
    decide: (v) => (inRange(v, 'laser') ? 'laser' : 'advance'), // fizzles when broke, just like the starter
  },
  {
    id: 'turtle',
    name: 'Turtle',
    stats: { maxHp: 120 },
    teaches: 'Picking the right weapon: its energy shield stops lasers and rockets, nothing else.',
    hint: 'Lasers bounce off its bubble. An axe, flame or frost gets through, but you have to get close.',
    decide: (v) => {
      const threat = v.enemy.energy >= 15 && v.distance <= 5;
      if (!threat && usable(v, 'laser')) return 'laser';
      if (threat && can(v, 'energy-shield')) return 'energy-shield';
      return v.you.energy < 40 ? 'recharge' : 'energy-shield';
    },
  },
  {
    id: 'berserker',
    name: 'Berserker',
    stats: { maxHp: 140, regen: 8 },
    teaches: 'Keeping your distance: a Switch on distance, retreat, and frost to stop it advancing.',
    hint: 'Too tough to trade axe blows with. A frozen bot can\u2019t move, and a kinetic shield halves the axe.',
    decide: (v) => {
      if (usable(v, 'axe')) return 'axe';
      if (inRange(v, 'axe')) return 'recharge';
      if (can(v, 'advance')) return 'advance';
      return 'recharge';
    },
  },
  {
    id: 'accountant',
    name: 'The Accountant',
    teaches: 'Combining conditions: your energy, theirs, and the weapon they used last.',
    hint: 'It raises the shield that matches your last attack and punishes careless recharging. Switch weapons.',
    decide: (v, rng) => {
      const last = typeOf(v, v.enemy.lastAction);
      const enemyArmed = v.enemy.energy >= 15;
      if (last && enemyArmed && rng() < 0.55 && can(v, SHIELD_FOR[last])) return SHIELD_FOR[last];
      if (v.you.burning && can(v, 'heat-shield') && rng() < 0.5) return 'heat-shield';
      if (v.enemy.lastAction === 'recharge' || v.enemy.energy < 15) {
        if (usable(v, 'rocket')) return 'rocket';
        if (usable(v, 'flame')) return 'flame';
        if (usable(v, 'laser')) return 'laser';
      }
      if (v.you.energy < 30) return 'recharge';
      if (usable(v, 'flame') && !v.enemy.burning) return 'flame';
      if (usable(v, 'laser')) return 'laser';
      if (can(v, 'advance')) return 'advance';
      return 'recharge';
    },
  },
  {
    id: 'mimic',
    name: 'The Mimic',
    boss: true,
    stats: { maxHp: 90 },
    teaches: 'Unpredictability: use history, a Code node, or an AI agent.',
    hint: 'It learns your habits during the fight and plays the best counter to what you usually do. Predictable bots lose.',
    decide: (v, rng) => lookaheadDecide(v, rng),
  },
];

export const enemyById = (id) => ENEMIES.find((e) => e.id === id);
