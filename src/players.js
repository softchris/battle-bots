import { lookaheadDecide } from './lookahead.js';

// Example player strategies, written the way a learner would build them in n8n.
// Used by the balance test, and as built-in opponents for trying the arena without n8n.

const inLaser = (v) => v.distance <= v.rules.laserRange;
const inHeavy = (v) => v.distance <= v.rules.heavyRange;
const can = (v, a) => v.you.energy >= v.rules.costs[a];

export const PLAYERS = {
  // Exactly what the starter n8n workflow does: one IF node.
  starter: (v) => (inLaser(v) ? 'laser' : 'advance'),

  // Two IFs: recharge when low, otherwise starter logic.
  starterPlusEnergy: (v) => (v.you.energy < 15 ? 'recharge' : inLaser(v) ? 'laser' : 'advance'),

  // Gets in close and hits hard.
  brawler: (v) => {
    if (inHeavy(v)) return can(v, 'heavy') ? 'heavy' : 'recharge';
    return v.you.energy < 35 ? 'recharge' : 'advance';
  },

  // Switch on distance: keep away, laser from range.
  kiter: (v) => {
    if (v.distance <= 2 && v.you.position > 0 && can(v, 'retreat')) return 'retreat';
    if (inLaser(v) && can(v, 'laser')) return 'laser';
    if (!inLaser(v)) return v.you.energy < 40 ? 'recharge' : 'advance';
    return 'recharge';
  },

  // What a learner might have after finishing the campaign: a Switch plus several IFs.
  tactician: (v) => {
    const e = v.enemy;
    if (inHeavy(v) && can(v, 'heavy') && e.lastAction !== 'retreat') return 'heavy';
    if (inHeavy(v) && e.energy >= 30 && v.you.position > 0) return 'retreat';
    if (inLaser(v) && e.lastAction === 'recharge' && can(v, 'laser')) return 'laser';
    if (inLaser(v) && e.lastAction === 'shield' && e.history.slice(-2).every((a) => a === 'shield')) return 'advance';
    if (inLaser(v) && e.energy >= 15 && e.lastAction === 'laser' && can(v, 'shield')) return 'shield';
    if (v.you.energy < 25) return 'recharge';
    if (inLaser(v)) return 'laser';
    return 'advance';
  },

  // Tactician with a coin flip: roughly what a Code node or an AI agent adds.
  unpredictable: (v, rng) => {
    const base = PLAYERS.tactician(v);
    if (rng() < 0.3) {
      const options = ['laser', 'shield', 'advance', 'retreat', 'heavy', 'recharge'].filter(
        (a) => can(v, a) && (a !== 'heavy' || inHeavy(v)) && (a !== 'laser' || inLaser(v)),
      );
      return options[Math.floor(rng() * options.length)] ?? base;
    }
    return base;
  },

  // Reads the enemy's history and plays the best counter: the intended way to beat the Mimic.
  historian: (v, rng) => lookaheadDecide(v, rng),

  random: (v, rng) => {
    const all = ['advance', 'retreat', 'laser', 'heavy', 'shield', 'recharge'];
    return all[Math.floor(rng() * all.length)];
  },
};
