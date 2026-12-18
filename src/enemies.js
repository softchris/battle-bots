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
      tip: 'Any plan that attacks wins. The starter plan already does.',
      recipe: [{ name: 'In laser range?', field: 'distance', op: 'lte', value: 5, move: 'laser' }],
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
      tip: 'Don\u2019t run dry like it does: check your energy first and recharge when you\u2019re low.',
      recipe: [{ name: 'Low on energy?', field: 'you.energy', op: 'lt', value: 15, move: 'recharge' }],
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
      tip: 'Its energy shield stops lasers and rockets, nothing else. Walk in to 2 and use the flame.',
      recipe: [
        { name: 'Low on energy?', field: 'you.energy', op: 'lt', value: 15, move: 'recharge' },
        { name: 'Flame range?', field: 'distance', op: 'lte', value: 2, move: 'flame' },
        { name: 'Too far for flame?', field: 'distance', op: 'gte', value: 3, move: 'advance' },
      ],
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
      style: 'Charges straight at you and swings its axe at 1. 140 HP, and it gets 8 energy back a turn.',
      tip: 'Don\u2019t trade blows with it. Freeze it when it gets close, burn it while it\u2019s stuck, step back while you have room, and rocket it from a distance.',
      recipe: [
        { name: 'Frozen and close?', field: 'enemy.frozen', op: 'true', value: '', also: [['distance', 'lte', 2], ['you.energy', 'gte', 18]], move: 'flame' },
        { name: 'Too close?', field: 'distance', op: 'lte', value: 2, also: [['you.energy', 'gte', 15], ['enemy.frozen', 'false', '']], move: 'frost' },
        { name: 'Room to back off?', field: 'distance', op: 'lte', value: 2, also: [['you.position', 'gte', 1]], move: 'retreat' },
        { name: 'Rocket range?', field: 'distance', op: 'gte', value: 3, also: [['you.energy', 'gte', 30]], move: 'rocket' },
        { name: 'Low on energy?', field: 'you.energy', op: 'lt', value: 40, move: 'recharge' },
      ],
    },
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
    scout: {
      uses: ['energy-shield', 'heat-shield', 'kinetic-shield', 'flame', 'laser', 'rocket'],
      style: 'Raises the shield that stops the weapon you used last, sets you on fire, and fires hard when you recharge.',
      tip: 'Keep it at arm\u2019s length: frost when it\u2019s close, rockets from 3 or more, and recharge before you run low.',
      recipe: [
        { name: 'Too close?', field: 'distance', op: 'lte', value: 2, move: 'frost' },
        { name: 'Rocket range?', field: 'distance', op: 'gte', value: 3, also: [['you.energy', 'gte', 30]], move: 'rocket' },
        { name: 'Low on energy?', field: 'you.energy', op: 'lt', value: 40, move: 'recharge' },
      ],
    },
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
    scout: {
      uses: ['axe', 'flame', 'frost', 'laser', 'rocket', 'energy-shield', 'heat-shield', 'kinetic-shield'],
      style: 'Watches what you do most and plays the counter. 90 HP, but it learns fast.',
      tip: 'It counters your habits, so keep the plan short and mixed: frost up close, rockets from afar, and recharge in between.',
      recipe: [
        { name: 'Too close?', field: 'distance', op: 'lte', value: 2, move: 'frost' },
        { name: 'Rocket range?', field: 'distance', op: 'gte', value: 3, also: [['you.energy', 'gte', 30]], move: 'rocket' },
        { name: 'Low on energy?', field: 'you.energy', op: 'lt', value: 40, move: 'recharge' },
      ],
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
