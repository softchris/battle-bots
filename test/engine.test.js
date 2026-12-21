import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, createRng, resolveTurn, normaliseAction, viewFor, RULES } from '../src/engine.js';
import { runMatch, builtinController, enemyController } from '../src/arena.js';

const rng = () => createRng('test');
const place = (m, a, b) => { m.bots[0].position = a; m.bots[1].position = b; return m; };

test('movement resolves before attacks: retreating dodges the axe', () => {
  const m = place(createMatch({ seed: 1 }), 4, 5);
  const e = resolveTurn(m, ['retreat', 'axe'], rng());
  assert.equal(e.distance, 2);
  assert.equal(e.bots[1].attack, 'out-of-range');
  assert.equal(m.bots[0].hp, 100);
});

test('energy shield blocks laser, but the axe (old name heavy) goes through', () => {
  const m = place(createMatch({ seed: 1 }), 4, 5);
  let e = resolveTurn(m, ['shield', 'laser'], rng());
  assert.equal(e.bots[0].action, 'energy-shield');
  assert.equal(e.bots[1].attack, 'blocked');
  assert.equal(m.bots[0].hp, 100);
  e = resolveTurn(m, ['shield', 'heavy'], rng());
  assert.equal(e.bots[1].action, 'axe');
  assert.equal(e.bots[1].attack, 'hit');
  assert.ok(m.bots[0].hp <= 100 - RULES.actions.axe.damage[0]);
});

test('kinetic shield halves the axe', () => {
  const m = place(createMatch({ seed: 1 }), 4, 5);
  const e = resolveTurn(m, ['kinetic-shield', 'axe'], rng());
  assert.equal(e.bots[1].attack, 'halved');
  assert.ok(e.bots[1].damageDealt <= Math.ceil(RULES.actions.axe.damage[1] / 2));
});

test('rockets need room: too close at distance 2, fine at 3', () => {
  const m = place(createMatch({ seed: 1 }), 3, 5);
  let e = resolveTurn(m, ['idle', 'rocket'], rng());
  assert.equal(e.bots[1].attack, 'too-close');
  m.bots[1].energy = 100; place(m, 2, 5);
  e = resolveTurn(m, ['idle', 'rocket'], rng());
  assert.equal(e.bots[1].attack, 'hit');
});

test('flame burns for two turns; a heat shield puts it out', () => {
  const m = place(createMatch({ seed: 1 }), 4, 6);
  resolveTurn(m, ['idle', 'flame'], rng());
  assert.equal(m.bots[0].burn, 2);
  const hp = m.bots[0].hp;
  let e = resolveTurn(m, ['idle', 'idle'], rng());
  assert.equal(e.bots[0].burnTaken, RULES.burn.damage);
  assert.equal(m.bots[0].hp, hp - RULES.burn.damage);
  e = resolveTurn(m, ['heat-shield', 'idle'], rng());
  assert.equal(e.bots[0].burnOut, true);
  assert.equal(m.bots[0].burn, 0);
});

test('frost freezes: the next move fails, then it thaws; heat shield blocks frost', () => {
  const m = place(createMatch({ seed: 1 }), 4, 7);
  resolveTurn(m, ['idle', 'frost'], rng());
  let e = resolveTurn(m, ['advance', 'idle'], rng());
  assert.equal(e.bots[0].frozen, true);
  assert.equal(m.bots[0].position, 4);
  e = resolveTurn(m, ['advance', 'idle'], rng());
  assert.equal(m.bots[0].position, 5);
  m.bots[1].energy = 100;
  e = resolveTurn(m, ['heat-shield', 'frost'], rng());
  assert.equal(e.bots[1].attack, 'blocked');
});

test('bots cannot pass through each other', () => {
  const m = place(createMatch({ seed: 1 }), 4, 5);
  const e = resolveTurn(m, ['advance', 'advance'], rng());
  assert.deepEqual([m.bots[0].position, m.bots[1].position], [4, 5]);
  assert.ok(e.bots[0].blocked && e.bots[1].blocked);
});

test('unaffordable, invalid or missing actions become idle with a reason', () => {
  assert.deepEqual(normaliseAction('heavy', 10), { action: 'idle', requested: 'axe', note: 'not-enough-energy' });
  assert.equal(normaliseAction('Flamethrower', 50).action, 'flame');
  assert.equal(normaliseAction('heat shield', 50).action, 'heat-shield');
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

test('fights go on until someone falls: sudden death shocks both bots, harder each turn', () => {
  const m = createMatch({ seed: 1 });
  let e;
  for (let k = 0; k < 200 && !m.over; k++) e = resolveTurn(m, ['idle', 'idle'], rng());
  assert.equal(e.endReason, 'knockout');
  assert.notEqual(e.winner, 'draw');
  assert.ok(m.turn > RULES.suddenDeath.after && m.turn < RULES.suddenDeath.after + 15);
  assert.ok(e.bots.some((b) => b.shockTaken > 0));
});

test('sudden death never drops both at once: the healthier bot hangs on', () => {
  const m = createMatch({ seed: 1, stats: [{}, { maxHp: 200 }] });
  m.bots[0].hp = 3; m.bots[1].hp = 4; // 3% vs 2%
  m.turn = RULES.suddenDeath.after + 1;
  const e = resolveTurn(m, ['idle', 'idle'], rng());
  assert.equal(e.endReason, 'knockout');
  assert.equal(e.winner, 0);
  assert.equal(e.bots[0].after.hp, 1);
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
