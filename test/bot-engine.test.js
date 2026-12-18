import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluate, blankBot, newNode, condition, outputsOf, controllerFrom } from '../public/bot-engine.js';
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
  assert.match(evaluate(bot, view(3)).error, /without choosing an action/);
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
