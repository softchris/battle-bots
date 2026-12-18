// One-turn lookahead against a model of the opponent's habits.
// Used by the Mimic (boss), and by the 'historian' reference player that shows how to beat it.
// It's also roughly what you'd write in an n8n Code node to beat the boss.

import { ACTIONS, RULES, resolveTurn } from './engine.js';

const can = (view, action) => view.you.energy >= view.rules.costs[action];

// It commits hard to its prediction, which is what makes predictable bots lose
// and unpredictable ones able to bait it.
const SHARPNESS = { memory: 5, smoothing: 0.05, chaos: 0.12 };

export function lookaheadDecide(v, rng, sharpness = SHARPNESS) {
  const model = predictOpponent(v, sharpness);
  const scored = ACTIONS.filter((a) => a !== 'idle' && can(v, a)).map((a) => {
    let score = 0;
    for (const [theirs, p] of model) score += p * evaluate(v, a, theirs);
    return { a, score };
  });
  if (rng() < sharpness.chaos) return scored[Math.floor(rng() * scored.length)].a; // a little chaos
  scored.sort((x, y) => y.score - x.score);
  const best = scored.filter((s) => s.score >= scored[0].score - 0.01);
  return best[Math.floor(rng() * best.length)].a;
}

// Your recent moves, weighted towards the latest, smoothed so it never rules anything out.
function predictOpponent(v, SHARPNESS) {
  const recent = v.enemy.history.slice(-SHARPNESS.memory);
  const weights = Object.fromEntries(ACTIONS.map((a) => [a, SHARPNESS.smoothing]));
  recent.forEach((a, i) => (weights[a] += 1 + i * 0.25));
  const total = Object.values(weights).reduce((s, w) => s + w, 0);
  return Object.entries(weights).map(([a, w]) => [a, w / total]);
}

const midRng = Object.assign(() => 0.5, { int: (min, max) => (min + max) / 2 });

function evaluate(v, mine, theirs) {
  // Rebuild the match. The engine keeps the left-hand bot at index 0, so place both bots by position.
  const meBot = { ...v.you, burn: v.you.burning ?? 0, frozen: v.you.frozen ? 1 : 0, regen: RULES.regenPerTurn, history: [...v.you.history] };
  const themBot = { ...v.enemy, burn: v.enemy.burning ?? 0, frozen: v.enemy.frozen ? 1 : 0, regen: RULES.regenPerTurn, history: [...v.enemy.history] };
  const iAmLeft = v.you.position < v.enemy.position;
  const match = { turn: v.turn - 1, over: false, bots: iAmLeft ? [meBot, themBot] : [themBot, meBot] };
  const e = resolveTurn(match, iAmLeft ? [mine, theirs] : [theirs, mine], midRng);
  const [me, them] = iAmLeft ? e.bots : [e.bots[1], e.bots[0]];
  const dealt = me.damageDealt;
  const taken = them.damageDealt;
  // Energy matters until you have enough for an axe plus a shield; beyond that, hoarding is pointless.
  const useful = (x) => Math.min(x, 45);
  const energyEdge = (useful(me.after.energy) - useful(them.after.energy)) * 0.12;
  const outOfRange = Math.max(0, e.distance - v.rules.laserRange) * 4;
  const killBonus = them.after.hp <= 0 ? 50 : 0;
  const deathPenalty = me.after.hp <= 0 ? 50 : 0;
  return dealt - taken * 1.1 + energyEdge - outOfRange + killBonus - deathPenalty;
}
