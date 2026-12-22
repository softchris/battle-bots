// n8n Battle Bots: the game's server calls, done in the browser. Used by the GitHub Pages build (and by
// ?static on any server), where there is no Node server: the fight engine is plain JavaScript, so the
// browser simulates the fight itself. Bots that run in n8n (webhooks) and saved replay links need the
// server, so the game hides those in this mode.

import { RULES, rulesView } from './src/engine.js';
import { ENEMIES, enemyById } from './src/enemies.js';
import { PLAYERS } from './src/players.js';
import { runMatch, enemyController, builtinController } from './src/arena.js';
import { controllerFrom, evaluate, outputsOf } from './bot-engine.js';

const publicEnemy = ({ decide, ...e }) => e;

export function config() {
  return { enemies: ENEMIES.map(publicEnemy), builtins: Object.keys(PLAYERS), rules: RULES, rulesView: rulesView(), n8n: { highlighting: false, publicUrl: null }, static: true };
}

// the same reply as POST /api/match on the server, for a canvas bot or a built-in one
export async function match(body) {
  const enemy = enemyById(body.enemy);
  if (!enemy) throw new Error(`Unknown enemy "${body.enemy}"`);
  let player, playerName;
  if (body.workflow && Array.isArray(body.workflow.nodes)) {
    const check = evaluate(body.workflow, probeView());
    if (check.error && !check.path.length) throw new Error(check.error);
    player = controllerFrom(body.workflow);
    playerName = String(body.workflow.name || 'Your bot').slice(0, 40);
  } else if (body.builtin && PLAYERS[body.builtin]) {
    player = builtinController(body.builtin);
    playerName = `${body.builtin} (built-in)`;
  } else throw new Error('This version of the game runs bots built on the canvas. Bots that run in n8n need the server.');
  const id = Math.random().toString(36).slice(2, 10);
  const replay = await runMatch({
    controllers: [player, enemyController(enemy.id)],
    names: [playerName, enemy.name],
    stats: [{}, enemy.stats ?? {}],
    seed: body.seed ?? id,
    meta: { enemy: enemy.id, mode: body.workflow ? 'canvas' : 'builtin' },
  });
  replay.id = id; replay.unsaved = true; // no server to keep it, so no share link
  if (body.workflow) { replay.workflow = canvasGraph(body.workflow); replay.trace = { ok: true }; }
  else replay.trace = { ok: false, reason: 'Built-in bot' };
  return replay;
}

function canvasGraph(wf) {
  return {
    name: wf.name,
    nodes: wf.nodes.filter((n) => !n.type.endsWith('.stickyNote')).map((n) => ({ name: n.name, type: n.type.split('.').pop(), position: n.position, disabled: !!n.disabled, outputs: outputsOf(n) })),
    connections: Object.entries(wf.connections ?? {}).flatMap(([from, c]) => (c.main ?? []).flatMap((outs, output) => (outs ?? []).map((o) => ({ from, to: o.node, output })))),
  };
}

function probeView() {
  return {
    turn: 0, maxTurns: RULES.maxTurns, distance: 7,
    you: { hp: 100, maxHp: 100, energy: 50, position: 1, burning: 0, frozen: false, lastAction: null, history: [] },
    enemy: { hp: 100, maxHp: 100, energy: 50, position: 8, burning: 0, frozen: false, lastAction: null, history: [] },
    rules: rulesView(),
  };
}
