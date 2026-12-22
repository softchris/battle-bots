import { lookaheadDecide } from './lookahead.js';
import { can, inRange, usable, theyGuard, SHIELD_FOR, typeOf } from './helpers.js';

// Example player strategies, written the way a learner would build them in n8n.
// Used by the balance test, and as built-in opponents for trying the arena without n8n.

export const PLAYERS = {
  // Exactly what the starter n8n workflow does: one IF node.
  starter: (v) => (v.distance <= v.rules.laserRange ? 'laser' : 'advance'),

  // Two IFs: recharge when low, otherwise starter logic.
  starterPlusEnergy: (v) => (v.you.energy < 15 ? 'recharge' : v.distance <= v.rules.laserRange ? 'laser' : 'advance'),

  // Gets in close and swings the axe.
  brawler: (v) => {
    if (inRange(v, 'axe')) return can(v, 'axe') ? 'axe' : 'recharge';
    if (usable(v, 'flame') && v.you.energy >= 45) return 'flame';
    return v.you.energy < 35 ? 'recharge' : 'advance';
  },

  // A Switch on distance: keep away, freeze what chases, fire rockets from range.
  kiter: (v) => {
    if (v.enemy.frozen) {   // it can't close in this turn: hit it hard
      if (usable(v, 'flame') && !v.enemy.burning) return 'flame';
      if (usable(v, 'rocket')) return 'rocket';
      if (usable(v, 'laser')) return 'laser';
    }
    if (v.distance <= 2 && usable(v, 'frost')) return 'frost';
    if (v.distance <= 2 && v.you.position > 0 && can(v, 'retreat')) return 'retreat';
    if (usable(v, 'rocket')) return 'rocket';
    if (usable(v, 'laser')) return 'laser';
    if (v.distance > 5) return v.you.energy < 40 ? 'recharge' : 'advance';
    return 'recharge';
  },

  // What a learner might have after the campaign: a Switch on distance plus IFs on energy and the enemy's last move.
  tactician: (v) => {
    const e = v.enemy, last = typeOf(v, e.lastAction);
    if (v.you.burning && can(v, 'heat-shield') && e.energy >= 15) return 'heat-shield';
    if (last && e.energy >= 15 && e.lastAction === e.history.at(-2) && can(v, SHIELD_FOR[last])) return SHIELD_FOR[last];
    if (v.you.energy < 20) return 'recharge';
    if (usable(v, 'axe') && !theyGuard(v, 'axe')) return 'axe';
    if (usable(v, 'flame') && !e.burning && !theyGuard(v, 'flame')) return 'flame';
    if (usable(v, 'rocket') && !theyGuard(v, 'rocket')) return 'rocket';
    if (usable(v, 'laser') && !theyGuard(v, 'laser')) return 'laser';
    if (usable(v, 'frost')) return 'frost';
    if (v.distance > 2 && can(v, 'advance')) return 'advance';
    return 'recharge';
  },

  // Tactician with a coin flip: roughly what a Code node or an AI agent adds.
  unpredictable: (v, rng) => {
    const base = PLAYERS.tactician(v);
    if (rng() < 0.3) {
      const options = ['axe', 'flame', 'frost', 'laser', 'rocket', 'energy-shield', 'heat-shield', 'kinetic-shield', 'advance', 'retreat', 'recharge']
        .filter((a) => can(v, a) && (!v.rules.weapons[a] || inRange(v, a)));
      return options[Math.floor(rng() * options.length)] ?? base;
    }
    return base;
  },

  // Reads the enemy's history and plays the best counter: the intended way to beat the Mimic.
  historian: (v, rng) => lookaheadDecide(v, rng),

  random: (v, rng) => {
    const all = ['advance', 'retreat', 'axe', 'flame', 'frost', 'laser', 'rocket', 'energy-shield', 'heat-shield', 'kinetic-shield', 'recharge'];
    return all[Math.floor(rng() * all.length)];
  },
};
