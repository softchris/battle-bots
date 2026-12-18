// n8n Battle Bots: game engine.
// Pure and deterministic: the same seed and the same actions always produce the same match.
// Nothing in here knows about n8n, HTTP or rendering.

export const RULES = Object.freeze({
  laneLength: 10, // positions 0..9
  startPositions: [1, 8], // player starts left, enemy right
  maxHp: 100,
  maxEnergy: 100,
  startEnergy: 50,
  regenPerTurn: 5,
  maxTurns: 40,
  historyLength: 10,
  actions: {
    idle: { cost: 0 },
    advance: { cost: 5 },
    retreat: { cost: 5 },
    laser: { cost: 15, range: 5, damage: [13, 17], blockedByShield: true },
    heavy: { cost: 30, range: 1, damage: [27, 33], blockedByShield: false },
    shield: { cost: 10 },
    recharge: { cost: 0, restores: 25 },
  },
});

export const ACTIONS = Object.keys(RULES.actions);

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
      lastAction: null,
      history: [],
    })),
  };
}

export const distanceOf = (match) => Math.abs(match.bots[1].position - match.bots[0].position);

// The game state one bot sees. Index 0 = you, 1 = enemy, from that bot's point of view.
export function viewFor(match, i) {
  const you = match.bots[i];
  const enemy = match.bots[1 - i];
  return {
    turn: match.turn + 1,
    maxTurns: RULES.maxTurns,
    distance: distanceOf(match),
    you: { hp: you.hp, maxHp: you.maxHp, energy: you.energy, position: you.position, lastAction: you.lastAction, history: [...you.history] },
    enemy: {
      hp: enemy.hp,
      maxHp: enemy.maxHp,
      energy: enemy.energy,
      position: enemy.position,
      lastAction: enemy.lastAction,
      history: [...enemy.history],
    },
    rules: {
      laneLength: RULES.laneLength,
      laserRange: RULES.actions.laser.range,
      heavyRange: RULES.actions.heavy.range,
      costs: Object.fromEntries(ACTIONS.map((a) => [a, RULES.actions[a].cost])),
    },
  };
}

// Turn whatever a bot sent back into a legal action, and explain any substitution.
export function normaliseAction(raw, energy) {
  const requested = typeof raw === 'string' ? raw.trim().toLowerCase() : null;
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
  const before = bots.map((b) => ({ hp: b.hp, energy: b.energy, position: b.position }));
  const chosen = bots.map((b, i) => normaliseAction(rawActions[i], b.energy));

  // 1. Pay energy.
  chosen.forEach((c, i) => (bots[i].energy -= RULES.actions[c.action].cost));

  // 2. Movement first. The player (0) is always on the left, the enemy (1) on the right.
  const dir = [1, -1]; // "advance" direction for each bot
  const candidate = bots.map((b, i) => {
    const a = chosen[i].action;
    let p = b.position;
    if (a === 'advance') p += dir[i];
    if (a === 'retreat') p -= dir[i];
    return Math.max(0, Math.min(RULES.laneLength - 1, p));
  });
  const blocked = [false, false];
  if (candidate[0] >= candidate[1]) {
    // Bots can't share or pass through a cell: cancel advances.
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
  });
  const distance = distanceOf(match);

  // 3. Attacks, checked against the new distance, resolved simultaneously.
  const shielded = chosen.map((c) => c.action === 'shield');
  const results = chosen.map((c, i) => {
    const spec = RULES.actions[c.action];
    if (!spec.damage) return { hit: false };
    if (distance > spec.range) return { hit: false, outcome: 'out-of-range' };
    if (spec.blockedByShield && shielded[1 - i]) return { hit: false, outcome: 'blocked' };
    const damage = rng.int(spec.damage[0], spec.damage[1]);
    const shieldBroken = !spec.blockedByShield && shielded[1 - i];
    return { hit: true, damage, outcome: shieldBroken ? 'shield-broken' : 'hit' };
  });
  results.forEach((r, i) => {
    if (r.hit) bots[1 - i].hp = Math.max(0, bots[1 - i].hp - r.damage);
  });

  // 4. Recharge, then passive regen.
  chosen.forEach((c, i) => {
    if (c.action === 'recharge') bots[i].energy += RULES.actions.recharge.restores;
    bots[i].energy = Math.min(RULES.maxEnergy, bots[i].energy + bots[i].regen);
  });

  // 5. Bookkeeping.
  match.turn += 1;
  chosen.forEach((c, i) => {
    bots[i].lastAction = c.action;
    bots[i].history = [...bots[i].history, c.action].slice(-RULES.historyLength);
  });

  // 6. End conditions.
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
      attack: results[i].outcome ?? null,
      damageDealt: results[i].damage ?? 0,
      before: before[i],
      after: { hp: b.hp, energy: b.energy, position: b.position },
    })),
    over: match.over,
    winner: match.winner,
    endReason: match.endReason,
  };
}
