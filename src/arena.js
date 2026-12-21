// Runs a whole match between two controllers and returns a replay.
// A controller is async (view, rng) => ({ action, executionId?, ms?, error? }).
// Matches are simulated first and animated afterwards, so slow webhooks never affect play.

import { createMatch, createRng, resolveTurn, viewFor, RULES } from './engine.js';
import { enemyById } from './enemies.js';
import { PLAYERS } from './players.js';

export const REPLAY_VERSION = 1;

export async function runMatch({ controllers, names, seed = Date.now(), stats = [{}, {}], meta = {} }) {
  const match = createMatch({ seed, names, stats });
  const rng = createRng(seed);
  // Bots get their own random streams so their choices never shift the engine's damage rolls.
  const botRngs = [createRng(`${seed}:0`), createRng(`${seed}:1`)];
  const turns = [];

  while (!match.over) {
    const views = [viewFor(match, 0), viewFor(match, 1)];
    const replies = await Promise.all(controllers.map((c, i) => callSafely(c, views[i], botRngs[i])));
    const event = resolveTurn(match, replies.map((r) => r.action), rng);
    event.bots.forEach((b, i) => {
      b.executionId = replies[i].executionId ?? null;
      if (replies[i].nodesRun) b.nodesRun = replies[i].nodesRun;
      b.ms = replies[i].ms ?? null;
      if (replies[i].error) b.error = replies[i].error;
      // a canvas bot that answered but couldn't pick a move: say so, rather than "no reply"
      if (b.note === 'no-response' && replies[i].error && replies[i].nodesRun?.length) b.note = 'no-move';
    });
    turns.push(event);
  }

  return {
    version: REPLAY_VERSION,
    seed,
    createdAt: new Date().toISOString(),
    rules: RULES,
    names,
    meta,
    start: createMatch({ seed, names, stats }).bots.map(({ hp, maxHp, energy, position }) => ({ hp, maxHp, energy, position })),
    turns,
    winner: match.winner,
    endReason: match.endReason,
    final: match.bots.map(({ hp, energy, position }) => ({ hp, energy, position })),
  };
}

async function callSafely(controller, view, rng) {
  const t0 = performance.now();
  try {
    const reply = await controller(view, rng);
    return { ms: Math.round(performance.now() - t0), ...normaliseReply(reply) };
  } catch (err) {
    return { action: null, ms: Math.round(performance.now() - t0), error: err.message };
  }
}

function normaliseReply(reply) {
  if (typeof reply === 'string') return { action: reply };
  if (Array.isArray(reply)) reply = reply[0]; // n8n sometimes wraps items in an array
  if (reply && typeof reply === 'object') {
    const body = reply.json ?? reply;
    return {
      action: body.action ?? null,
      executionId: body.executionId != null ? String(body.executionId) : null,
      ...(Array.isArray(body.nodesRun) ? { nodesRun: body.nodesRun } : {}),
      ...(body.error ? { error: body.error } : {}),
    };
  }
  return { action: null, error: 'Empty reply' };
}

// --- Controllers ---------------------------------------------------------

export const enemyController = (id) => {
  const enemy = enemyById(id);
  if (!enemy) throw new Error(`Unknown enemy: ${id}`);
  return async (view, rng) => ({ action: enemy.decide(view, rng) });
};

export const builtinController = (name) => {
  const fn = PLAYERS[name];
  if (!fn) throw new Error(`Unknown built-in player: ${name}`);
  return async (view, rng) => ({ action: fn(view, rng) });
};

export const webhookController = (url, { timeoutMs = 2000 } = {}) => async (view) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(view),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Webhook replied ${res.status}: ${text.slice(0, 200)}`);
  try {
    return JSON.parse(text);
  } catch {
    return { action: text.trim() }; // a bare "laser" is fine too
  }
};
