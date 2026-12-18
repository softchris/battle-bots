import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, createRng, resolveTurn, normaliseAction, viewFor, RULES } from '../src/engine.js';
import { runMatch, builtinController, enemyController } from '../src/arena.js';

const rng = () => createRng('test');
const place = (m, a, b) => { m.bots[0].position = a; m.bots[1].position = b; return m; };

test('movement resolves before attacks: retreating dodges a heavy', () => {
  const m = place(createMatch({ seed: 1 }), 4, 5);
  const e = resolveTurn(m, ['retreat', 'heavy'], rng());
  assert.equal(e.distance, 2);
  assert.equal(e.bots[1].attack, 'out-of-range');
  assert.equal(m.bots[0].hp, 100);
});

test('shield blocks laser but heavy breaks shield', () => {
  const m = place(createMatch({ seed: 1 }), 4, 5);
  let e = resolveTurn(m, ['shield', 'laser'], rng());
  assert.equal(e.bots[1].attack, 'blocked');
  assert.equal(m.bots[0].hp, 100);
  e = resolveTurn(m, ['shield', 'heavy'], rng());
  assert.equal(e.bots[1].attack, 'shield-broken');
  assert.ok(m.bots[0].hp <= 100 - RULES.actions.heavy.damage[0]);
});

test('bots cannot pass through each other', () => {
  const m = place(createMatch({ seed: 1 }), 4, 5);
  const e = resolveTurn(m, ['advance', 'advance'], rng());
  assert.deepEqual([m.bots[0].position, m.bots[1].position], [4, 5]);
  assert.ok(e.bots[0].blocked && e.bots[1].blocked);
});

test('unaffordable, invalid or missing actions become idle with a reason', () => {
  assert.deepEqual(normaliseAction('heavy', 10), { action: 'idle', requested: 'heavy', note: 'not-enough-energy' });
  assert.equal(normaliseAction('dance', 50).note, 'invalid-action');
  assert.equal(normaliseAction(undefined, 50).note, 'no-response');
  assert.equal(normaliseAction(' LASER ', 50).action, 'laser');
});

test('energy: cost, recharge and regen, capped at max', () => {
  const m = createMatch({ seed: 1 });
  resolveTurn(m, ['recharge', 'laser'], rng());
  assert.equal(m.bots[0].energy, 50 + 25 + 5);
  assert.equal(m.bots[1].energy, 50 - 15 + 5);
  m.bots[0].energy = 98;
  resolveTurn(m, ['recharge', 'idle'], rng());
  assert.equal(m.bots[0].energy, RULES.maxEnergy);
});

test('time limit decides by HP percentage, so tougher enemies are fair', () => {
  const m = createMatch({ seed: 1, stats: [{}, { maxHp: 200 }] });
  m.bots[0].hp = 60; // 60%
  m.bots[1].hp = 110; // 55%
  m.turn = RULES.maxTurns - 1;
  const e = resolveTurn(m, ['idle', 'idle'], rng());
  assert.equal(e.endReason, 'time');
  assert.equal(e.winner, 0);
});

test('views are mirrored: each bot sees itself as "you"', () => {
  const m = createMatch({ seed: 1 });
  resolveTurn(m, ['laser', 'shield'], rng());
  assert.equal(viewFor(m, 0).you.lastAction, 'laser'); // out of range at distance 7, but it was still the action taken
  assert.equal(viewFor(m, 1).enemy.history.at(-1), viewFor(m, 0).you.lastAction);
});

test('same seed and same bots give an identical replay', async () => {
  const run = () => runMatch({ controllers: [builtinController('unpredictable'), enemyController('mimic')], names: ['a', 'b'], seed: 'replay' });
  const [a, b] = [await run(), await run()];
  const strip = (r) => r.turns.map((t) => ({ ...t, bots: t.bots.map(({ ms, ...rest }) => rest) }));
  assert.deepEqual(strip(a), strip(b));
});

test('a throwing controller loses its turn instead of crashing the match', async () => {
  const broken = async () => { throw new Error('boom'); };
  const r = await runMatch({ controllers: [broken, enemyController('plinker')], names: ['a', 'b'], seed: 1 });
  assert.equal(r.winner, 1);
  assert.equal(r.turns[0].bots[0].note, 'no-response');
  assert.equal(r.turns[0].bots[0].error, 'boom');
});
