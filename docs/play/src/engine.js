// n8n Battle Bots: game engine.
// Pure and deterministic: the same seed and the same actions always produce the same match.
// Nothing in here knows about n8n, HTTP or rendering.

// Weapons have a damage type. Each shield stops or softens some types, and none stops them all:
//
//              axe (melee)  flame (fire)  frost (ice)  laser (energy)  rocket (explosive)
//   energy        -             -            -          blocked          blocked
//   heat          -           blocked      blocked         -                -
//   kinetic     halved          -            -             -             halved
//
// Flame also sets the target burning for 2 turns (6 damage a turn). A heat shield that turn puts it out.
// Frost freezes the target: its next advance or retreat fails.
export const RULES = Object.freeze({
  laneLength: 10, // positions 0..9
  startPositions: [1, 8], // player starts left, enemy right
  maxHp: 100,
  maxEnergy: 100,
  startEnergy: 50,
  regenPerTurn: 5,
  maxTurns: 200, // a safety net only: sudden death ends every fight long before this
  // fights go on until someone falls: from turn 30 the ring is live and shocks both bots, harder each turn
  suddenDeath: { after: 30, step: 3 },
  historyLength: 10,
  burn: { turns: 2, damage: 6 },
  actions: {
    idle: { cost: 0 },
    advance: { cost: 5 },
    retreat: { cost: 5 },
    recharge: { cost: 0, restores: 25 },
    axe: { cost: 25, weapon: 'melee', minRange: 0, range: 1, damage: [26, 32] },
    flame: { cost: 18, weapon: 'fire', minRange: 0, range: 2, damage: [9, 13], burns: true },
    frost: { cost: 15, weapon: 'ice', minRange: 0, range: 4, damage: [8, 12], freezes: true },
    laser: { cost: 15, weapon: 'energy', minRange: 0, range: 5, damage: [13, 17] },
    rocket: { cost: 30, weapon: 'explosive', minRange: 3, range: 8, damage: [22, 28] },
    'energy-shield': { cost: 10, shield: { energy: 'blocked', explosive: 'blocked' } },
    'heat-shield': { cost: 8, shield: { fire: 'blocked', ice: 'blocked' }, putsOutFire: true },
    'kinetic-shield': { cost: 10, shield: { melee: 'halved', explosive: 'halved' } },
  },
  // Older names still work, so existing workflows keep running.
  aliases: { heavy: 'axe', shield: 'energy-shield', flamethrower: 'flame', missile: 'rocket', energy: 'energy-shield', heat: 'heat-shield', kinetic: 'kinetic-shield', ice: 'frost', freeze: 'frost' },
});

export const ACTIONS = Object.keys(RULES.actions);
export const WEAPONS = ACTIONS.filter((a) => RULES.actions[a].weapon);
export const SHIELDS = ACTIONS.filter((a) => RULES.actions[a].shield);

// Small, fast, seedable PRNG (mulberry32).
export function createRng(seed) {
  let a = hashSeed(seed) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.int = (min, max) => min + Math.floor(next() * (max - min + 1));
  return next;
}

function hashSeed(seed) {
  if (typeof seed === 'number') return seed;
  let h = 2166136261;
  for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h;
}

// stats: optional per-bot overrides, e.g. [{}, { maxHp: 140, regen: 8 }] for a tougher enemy.
export function createMatch({ seed = Date.now(), names = ['Player', 'Enemy'], stats = [{}, {}] } = {}) {
  return {
    seed,
    turn: 0,
    over: false,
    winner: null, // 0, 1 or 'draw'
    endReason: null,
    bots: [0, 1].map((i) => ({
      name: names[i],
      maxHp: stats[i]?.maxHp ?? RULES.maxHp,
      regen: stats[i]?.regen ?? RULES.regenPerTurn,
      hp: stats[i]?.maxHp ?? RULES.maxHp,
      energy: stats[i]?.startEnergy ?? RULES.startEnergy,
      position: RULES.startPositions[i],
      burn: 0, // turns of burning left
      frozen: 0, // 1 while frozen: the next move fails
      lastAction: null,
      history: [],
    })),
  };
}

export const distanceOf = (match) => Math.abs(match.bots[1].position - match.bots[0].position);

export function rulesView() {
  const a = RULES.actions;
  return {
    laneLength: RULES.laneLength,
    laserRange: a.laser.range, // kept for older workflows
    heavyRange: a.axe.range, // kept for older workflows
    costs: Object.fromEntries(ACTIONS.map((k) => [k, a[k].cost])),
    weapons: Object.fromEntries(WEAPONS.map((k) => [k, { type: a[k].weapon, minRange: a[k].minRange, range: a[k].range, damage: a[k].damage }])),
    shields: Object.fromEntries(SHIELDS.map((k) => [k, a[k].shield])),
    burn: RULES.burn,
    suddenDeath: RULES.suddenDeath,
  };
}

// The game state one bot sees. "you" is that bot, "enemy" the other.
export function viewFor(match, i) {
  const you = match.bots[i];
  const enemy = match.bots[1 - i];
  return {
    turn: match.turn + 1,
    maxTurns: RULES.maxTurns,
    distance: distanceOf(match),
    you: { hp: you.hp, maxHp: you.maxHp, energy: you.energy, position: you.position, burning: you.burn, frozen: you.frozen > 0, lastAction: you.lastAction, history: [...you.history] },
    enemy: {
      hp: enemy.hp,
      maxHp: enemy.maxHp,
      energy: enemy.energy,
      position: enemy.position,
      burning: enemy.burn,
      frozen: enemy.frozen > 0,
      lastAction: enemy.lastAction,
      history: [...enemy.history],
    },
    rules: rulesView(),
  };
}

// Turn whatever a bot sent back into a legal action, and explain any substitution.
export function normaliseAction(raw, energy) {
  let requested = typeof raw === 'string' ? raw.trim().toLowerCase().replace(/[\s_]+/g, '-') : null;
  if (requested && RULES.aliases[requested]) requested = RULES.aliases[requested];
  if (!requested || !ACTIONS.includes(requested)) {
    return { action: 'idle', requested: raw ?? null, note: raw == null ? 'no-response' : 'invalid-action' };
  }
  if (RULES.actions[requested].cost > energy) {
    return { action: 'idle', requested, note: 'not-enough-energy' };
  }
  return { action: requested, requested, note: null };
}

// Resolve one simultaneous turn. Mutates and returns the match plus a turn event for the replay.
export function resolveTurn(match, rawActions, rng) {
  if (match.over) throw new Error('Match is already over');
  const bots = match.bots;
  const before = bots.map((b) => ({ hp: b.hp, energy: b.energy, position: b.position, burn: b.burn, frozen: b.frozen }));
  const chosen = bots.map((b, i) => normaliseAction(rawActions[i], b.energy));
  const spec = chosen.map((c) => RULES.actions[c.action]);

  // 1. Pay energy.
  chosen.forEach((c, i) => (bots[i].energy -= spec[i].cost));

  // 2. Movement first. Bot 0 is always on the left, bot 1 on the right.
  const dir = [1, -1];
  const frozenNow = bots.map((b) => b.frozen > 0);
  const candidate = bots.map((b, i) => {
    let p = b.position;
    if (frozenNow[i]) return p; // frozen in place
    if (chosen[i].action === 'advance') p += dir[i];
    if (chosen[i].action === 'retreat') p -= dir[i];
    return Math.max(0, Math.min(RULES.laneLength - 1, p));
  });
  const blocked = [false, false];
  if (candidate[0] >= candidate[1]) {
    chosen.forEach((c, i) => {
      if (c.action === 'advance') {
        candidate[i] = bots[i].position;
        blocked[i] = true;
      }
    });
  }
  chosen.forEach((c, i) => {
    if ((c.action === 'advance' || c.action === 'retreat') && candidate[i] === bots[i].position) blocked[i] = true;
    bots[i].position = candidate[i];
    bots[i].frozen = 0;
  });
  const distance = distanceOf(match);

  // 3. Attacks, checked against the new distance, resolved simultaneously.
  const results = chosen.map((c, i) => {
    const w = spec[i];
    if (!w.weapon) return { hit: false };
    if (distance > w.range) return { hit: false, outcome: 'out-of-range' };
    if (distance < w.minRange) return { hit: false, outcome: 'too-close' };
    const guard = spec[1 - i].shield?.[w.weapon];
    if (guard === 'blocked') return { hit: false, outcome: 'blocked', shield: chosen[1 - i].action };
    let damage = rng.int(w.damage[0], w.damage[1]);
    if (guard === 'halved') damage = Math.round(damage / 2);
    return { hit: true, damage, outcome: guard === 'halved' ? 'halved' : 'hit', shield: guard ? chosen[1 - i].action : null, ignites: !!w.burns, freezes: !!w.freezes };
  });
  results.forEach((r, i) => {
    if (r.hit) bots[1 - i].hp = Math.max(0, bots[1 - i].hp - r.damage);
  });

  // 4. Burning: fires already going tick now (a heat shield puts them out), then new fires catch.
  const burnTaken = [0, 0];
  const burnOut = [false, false];
  bots.forEach((b, i) => {
    if (b.burn > 0) {
      if (spec[i].putsOutFire) {
        b.burn = 0;
        burnOut[i] = true;
      } else {
        burnTaken[i] = RULES.burn.damage;
        b.hp = Math.max(0, b.hp - burnTaken[i]);
        b.burn -= 1;
      }
    }
  });
  // sudden death: the ring shocks both bots, a little harder every turn. Shields don't help.
  // If it would drop both at once, the one with more HP left (as a share of its max) hangs on with 1.
  const shockTaken = [0, 0];
  const over = match.turn + 1 - RULES.suddenDeath.after;
  if (over > 0) {
    const dmg = over * RULES.suddenDeath.step;
    const pre = bots.map((b) => b.hp);
    bots.forEach((b, i) => { shockTaken[i] = Math.min(b.hp, dmg); b.hp -= shockTaken[i]; });
    if (bots[0].hp <= 0 && bots[1].hp <= 0 && pre[0] > 0 && pre[1] > 0) {
      const pct = pre.map((h, i) => h / bots[i].maxHp);
      const keep = pct[0] === pct[1] ? (rng() < 0.5 ? 0 : 1) : pct[0] > pct[1] ? 0 : 1;
      bots[keep].hp = 1; shockTaken[keep] = pre[keep] - 1;
    }
  }
  results.forEach((r, i) => {
    if (r.hit && r.ignites) bots[1 - i].burn = RULES.burn.turns;
    if (r.hit && r.freezes) bots[1 - i].frozen = 1;
  });

  // 5. Recharge, then passive regen.
  chosen.forEach((c, i) => {
    if (c.action === 'recharge') bots[i].energy += RULES.actions.recharge.restores;
    bots[i].energy = Math.min(RULES.maxEnergy, bots[i].energy + bots[i].regen);
  });

  // 6. Bookkeeping.
  match.turn += 1;
  chosen.forEach((c, i) => {
    bots[i].lastAction = c.action;
    bots[i].history = [...bots[i].history, c.action].slice(-RULES.historyLength);
  });

  // 7. End conditions.
  const ko = bots.map((b) => b.hp <= 0);
  if (ko[0] || ko[1]) {
    match.over = true;
    match.winner = ko[0] && ko[1] ? 'draw' : ko[0] ? 1 : 0;
    match.endReason = 'knockout';
  } else if (match.turn >= RULES.maxTurns) {
    match.over = true;
    match.endReason = 'time';
    const pct = bots.map((b) => b.hp / b.maxHp);
    match.winner = pct[0] === pct[1] ? 'draw' : pct[0] > pct[1] ? 0 : 1;
  }

  return {
    turn: match.turn,
    distance,
    bots: bots.map((b, i) => ({
      action: chosen[i].action,
      requested: chosen[i].requested,
      note: chosen[i].note,
      blocked: blocked[i],
      frozen: frozenNow[i] && (chosen[i].action === 'advance' || chosen[i].action === 'retreat'),
      attack: results[i].outcome ?? null,
      damageDealt: results[i].damage ?? 0,
      shieldHit: results[1 - i].shield ?? null, // which of this bot's shields met the other's attack
      burnTaken: burnTaken[i],
      burnOut: burnOut[i],
      shockTaken: shockTaken[i],
      before: before[i],
      after: { hp: b.hp, energy: b.energy, position: b.position, burn: b.burn, frozen: b.frozen },
    })),
    over: match.over,
    winner: match.winner,
    endReason: match.endReason,
  };
}
