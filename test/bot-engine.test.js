import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluate, blankBot, newNode, condition, outputsOf, controllerFrom, startPlan } from '../public/bot-engine.js';
import { runMatch, enemyController } from '../src/arena.js';
import { rulesView } from '../src/engine.js';

const starter = JSON.parse(readFileSync(new URL('../n8n/starter-bot.json', import.meta.url)));
const view = (distance, extra = {}) => ({ distance, you: { hp: 100, energy: 50, frozen: false, burning: 0 }, enemy: { hp: 100, energy: 50, frozen: false, burning: 0, lastAction: null }, rules: rulesView(), ...extra });

test('the n8n starter workflow runs unchanged on the canvas engine', () => {
  assert.equal(evaluate(starter, view(3)).action, 'laser');
  assert.equal(evaluate(starter, view(7)).action, 'advance');
  assert.deepEqual(evaluate(starter, view(3)).path, ['Arena Trigger', 'In laser range?', 'Fire laser', 'Send action']);
});

test('a Switch takes the first matching rule, then the fallback output', () => {
  const bot = blankBot();
  assert.equal(evaluate(bot, view(4)).action, 'laser');
  assert.equal(evaluate(bot, view(8)).action, 'advance');
  assert.deepEqual(outputsOf(bot.nodes[1]), ['In laser range', 'Otherwise']);
});

test('boolean and string conditions', () => {
  const bot = blankBot();
  const sw = bot.nodes[1];
  sw.parameters.rules.values.unshift({ conditions: { conditions: [condition('enemy.frozen', 'true')], combinator: 'and' }, outputKey: 'Frozen' });
  const flame = newNode('set', 'Flame', [520, -200]); flame.parameters.assignments.assignments[0].value = 'flame';
  bot.nodes.push(flame);
  bot.connections['Pick a move'].main.unshift([{ node: 'Flame', type: 'main', index: 0 }]);
  bot.connections.Flame = { main: [[{ node: 'Send action', type: 'main', index: 0 }]] };
  assert.equal(evaluate(bot, view(8, { enemy: { frozen: true } })).action, 'flame');
  assert.equal(evaluate(bot, view(8, { enemy: { frozen: false } })).action, 'advance');
});

test('a dead end and a Code node give clear errors', () => {
  const bot = blankBot();
  delete bot.connections['Pick a move'];
  assert.match(evaluate(bot, view(3)).error, /without reaching a move/);
  assert.deepEqual(evaluate(bot, view(3)).path, ['Arena Trigger', 'Pick a move']);
  const code = { ...blankBot(), nodes: [newNode('trigger', 'Arena Trigger', [0, 0]), { name: 'JS', type: 'n8n-nodes-base.code', parameters: {} }], connections: { 'Arena Trigger': { main: [[{ node: 'JS', type: 'main', index: 0 }]] } } };
  assert.match(evaluate(code, view(3)).error, /Code node/);
});

test('a canvas bot plays a full, deterministic match and records the nodes each turn ran', async () => {
  const play = () => runMatch({ controllers: [controllerFrom(starter), enemyController('dummy')], names: ['Starter', 'Dummy'], stats: [{}, {}], seed: 'canvas-1' });
  const a = await play(), b = await play();
  assert.equal(a.winner, 0);
  assert.deepEqual(a.turns.map((t) => t.bots[0].action), b.turns.map((t) => t.bots[0].action));
  assert.ok(a.turns[0].bots[0].nodesRun.includes('Arena Trigger'));
});

test('a plan plays its moves in order, one per turn, and loops back', async () => {
  const { newNode } = await import('../public/bot-engine.js');
  const t = newNode('trigger', 'Start', [0, 0]);
  const moves = ['advance', 'advance', 'heat-shield', 'flame'].map((m, i) => { const n = newNode('set', `M${i}`, [200 * (i + 1), 0]); n.parameters.assignments.assignments[0].value = m; return n; });
  const conn = { main: [[{ node: 'M0', type: 'main', index: 0 }]] };
  const wf = { nodes: [t, ...moves], connections: { Start: conn, M0: { main: [[{ node: 'M1', type: 'main', index: 0 }]] }, M1: { main: [[{ node: 'M2', type: 'main', index: 0 }]] }, M2: { main: [[{ node: 'M3', type: 'main', index: 0 }]] }, M3: { main: [[{ node: 'M0', type: 'main', index: 0 }]] } } };
  const bot = controllerFrom(wf), v = view(5);
  const seen = [];
  for (let i = 0; i < 6; i++) seen.push((await bot(v)).action);
  assert.deepEqual(seen, ['advance', 'advance', 'heat-shield', 'flame', 'advance', 'advance']);
});

test('a check inside a plan picks the path without using a turn', async () => {
  const { newNode, condition } = await import('../public/bot-engine.js');
  const t = newNode('trigger', 'Start', [0, 0]);
  const iff = newNode('if', 'Close?', [200, 0]); iff.parameters.conditions.conditions = [condition('distance', 'lte', 1)];
  const axe = newNode('set', 'Axe', [400, -80]); axe.parameters.assignments.assignments[0].value = 'axe';
  const adv = newNode('set', 'Advance', [400, 80]);
  const wf = { nodes: [t, iff, axe, adv], connections: { Start: { main: [[{ node: 'Close?', type: 'main', index: 0 }]] }, 'Close?': { main: [[{ node: 'Axe', type: 'main', index: 0 }], [{ node: 'Advance', type: 'main', index: 0 }]] } } };
  assert.equal(evaluate(wf, view(1)).action, 'axe');
  assert.deepEqual(evaluate(wf, view(4)).path, ['Start', 'Close?', 'Advance']);
});

// The campaign grows your plan one step per opponent. Check that the starter plan plus each scouting
// step so far beats the opponent it was written for (the Mimic, the boss, has no ready-made answer).
import { applyStep, hasStep, startPlan as starterPlan, insertCheck as addCheck, controllerFrom as runPlan } from '../public/bot-engine.js';
import { ENEMIES as FOES } from '../src/enemies.js';
import { runMatch as fight, enemyController as foe } from '../src/arena.js';
const MIN_WINS = { dummy: 10, plinker: 10, turtle: 10, berserker: 9, accountant: 7 }; // over 30 seeds: 30, 30, 30, 30, 26
FOES.forEach((e, i) => {
  if (!(e.id in MIN_WINS)) return;
  test(`the campaign plan so far beats ${e.name}`, async () => {
    let wins = 0;
    for (let s = 0; s < 10; s++) {
      const wf = starterPlan();
      for (const f of FOES.slice(0, i + 1)) applyStep(wf, f.scout.step);
      const r = await fight({ controllers: [runPlan(wf), foe(e.id)], names: ['me', e.name], stats: [{}, e.stats ?? {}], seed: `s${s}` });
      if (r.winner === 0) wins++;
    }
    assert.ok(wins >= MIN_WINS[e.id], `${wins}/10 against ${e.name}`);
  });
});
test('every step is one small change, and applying it twice changes nothing', () => {
  const wf = starterPlan();
  for (const e of FOES) {
    const before = wf.nodes.length;
    applyStep(wf, e.scout.step);
    assert.ok(wf.nodes.length - before <= 2, `${e.name} adds at most a check and a move`);
    assert.ok(hasStep(wf, e.scout.step));
    const again = JSON.stringify(wf);
    assert.equal(applyStep(wf, e.scout.step), null);
    assert.equal(JSON.stringify(wf), again);
  }
});
test('adding the same check twice changes nothing', () => {
  const wf = starterPlan();
  const step = { name: 'Low on energy?', field: 'you.energy', op: 'lt', value: 15, move: 'recharge' };
  assert.ok(addCheck(wf, step));
  const before = JSON.stringify(wf);
  assert.equal(addCheck(wf, step), null);
  assert.equal(JSON.stringify(wf), before);
});

test('a check line that goes back to Start ends with a clear no-move message', () => {
  const w = startPlan();
  w.connections['In laser range?'].main[1] = [{ node: 'Start', type: 'main', index: 0 }];
  const r = evaluate(w, { distance: 7, self: { hp: 100, energy: 10, position: 2 }, enemy: { hp: 100, energy: 10, position: 9 }, turn: 1 });
  assert.equal(r.action, null);
  assert.equal(r.stuckAt, 'In laser range?');
  assert.match(r.error, /In laser range\?.*false.*Start/);
});
