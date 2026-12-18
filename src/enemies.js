// The campaign: each enemy teaches one n8n concept, and now one piece of the weapon kit.
// decide(view, rng) receives exactly the same game state an n8n bot receives.
// stats tweaks an enemy's body (maxHp, regen, startEnergy) without changing the rules.

import { lookaheadDecide } from './lookahead.js';
import { can, inRange, usable, SHIELD_FOR, typeOf } from './helpers.js';

export const ENEMIES = [
  {
    id: 'dummy',
    scout: {
      uses: [],
      style: 'Stands still and never attacks.',
      tip: 'It just stands there. Your starter plan already wins: press Ready to see it fight.',
      unlocks: { moves: ['advance', 'laser'], fields: ['distance'] },
      step: null,
    },
    name: 'Training Dummy',
    teaches: 'The webhook contract: receive the state, return any valid action.',
    hint: 'It just stands there. Return an action and you win. The starter workflow already does.',
    decide: () => 'idle',
  },
  {
    id: 'plinker',
    scout: {
      uses: ['laser', 'advance'],
      style: 'Walks up and fires its laser as soon as you are 5 or closer. It never recharges, so it runs dry.',
      tip: 'It never recharges, so it runs dry. Your bot does too: add a check on your energy, and recharge when it\u2019s low.',
      unlocks: { moves: ['recharge'], fields: ['you.energy'] },
      step: { type: 'add', name: 'Low on energy?', field: 'you.energy', op: 'lt', value: 15, move: 'recharge' },
    },
    name: 'Plinker',
    teaches: 'Energy: an IF that recharges before you run dry.',
    hint: 'Plinker runs the exact same logic as your starter bot. Beat yourself: what happens when it runs out of energy?',
    decide: (v) => (inRange(v, 'laser') ? 'laser' : 'advance'), // fizzles when broke, just like the starter
  },
  {
    id: 'turtle',
    scout: {
      uses: ['energy-shield', 'laser'],
      style: 'Raises an energy shield whenever you are armed and in laser range, and lasers you otherwise. 120 HP.',
      tip: 'Its shield stops lasers, so change your weapon: make your laser check a flame check, at distance 2.',
      unlocks: { moves: ['flame', 'axe'], fields: [] },
      step: { type: 'edit', field: 'distance', op: 'lte', value: 2, name: 'Flame range?', from: 'laser', move: 'flame', moveName: 'Flame' },
    },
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
    scout: {
      uses: ['axe', 'advance'],
      style: 'Charges straight at you and swings its axe at 1. 140 HP. Frozen, it spends the turn breaking out of the ice.',
      tip: 'A frozen Berserker spends its turn breaking out of the ice. Freeze it before it reaches you, and keep it frozen.',
      unlocks: { moves: ['frost', 'retreat'], fields: ['enemy.frozen'] },
      step: { type: 'add', name: 'Frost range?', field: 'distance', op: 'lte', value: 4, also: [['you.energy', 'gte', 15]], move: 'frost' },
    },
    name: 'Berserker',
    stats: { maxHp: 140, regen: 8 },
    teaches: 'Frost: freeze it before it reaches you, and it loses its turn.',
    hint: 'Too tough to trade axe blows with. A frozen bot can\u2019t move, and a kinetic shield halves the axe.',
    decide: (v) => {
      if (v.you.frozen) return 'recharge'; // frozen: it spends the turn breaking out of the ice
      if (usable(v, 'axe')) return 'axe';
      if (inRange(v, 'axe')) return 'recharge';
      if (can(v, 'advance')) return 'advance';
      return 'recharge';
    },
  },
  {
    id: 'accountant',
    scout: {
      uses: ['energy-shield', 'heat-shield', 'kinetic-shield', 'flame', 'laser', 'rocket'],
      style: 'Raises the shield that stops the weapon you used last, sets you on fire, and fires hard when you recharge.',
      tip: 'After your frost it raises a heat shield, which stops ice. Switch weapons: once it\u2019s frozen, hit it with the laser.',
      unlocks: { moves: ['rocket', 'energy-shield', 'heat-shield', 'kinetic-shield'], fields: ['enemy.lastAction', 'you.burning', 'enemy.burning', 'you.hp', 'enemy.hp'] },
      step: { type: 'add', name: 'Frozen?', field: 'enemy.frozen', op: 'true', value: '', move: 'laser' },
    },
    name: 'The Accountant',
    stats: { maxHp: 80 },
    teaches: 'Switching weapons: check its state, then hit it with what its shield doesn\u2019t stop.',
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
    scout: {
      uses: ['axe', 'flame', 'frost', 'laser', 'rocket', 'energy-shield', 'heat-shield', 'kinetic-shield'],
      style: 'Watches what you do most and plays the counter. 90 HP, but it learns fast.',
      tip: 'It learns your habits, so no fixed plan wins every time. Use a Switch on enemy.lastAction to answer what it just did, or export your bot to n8n and add a Code node or an AI Agent.',
      unlocks: { moves: [], fields: ['enemy.energy', 'you.frozen', 'you.position', 'turn'], checks: ['switch'], all: true },
      step: null,
    },
    name: 'The Mimic',
    boss: true,
    stats: { maxHp: 90 },
    teaches: 'Unpredictability: use history, a Code node, or an AI agent.',
    hint: 'It learns your habits during the fight and plays the best counter to what you usually do. Predictable bots lose.',
    decide: (v, rng) => lookaheadDecide(v, rng),
  },
];

export const enemyById = (id) => ENEMIES.find((e) => e.id === id);
