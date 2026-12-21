// n8n Battle Bots: runs a bot built on the in-game canvas.
// A bot is stored as real n8n workflow JSON (Webhook, IF, Switch, Edit Fields, Respond to Webhook), in the same
// shapes n8n writes, so it imports into n8n as is. This module evaluates that JSON against one turn's game state.
// It runs in the browser (the "Try a turn" preview) and on the server (real matches), so it has no dependencies.

const T = (t) => `n8n-nodes-base.${t}`;
export const TYPES = { trigger: T('webhook'), if: T('if'), switch: T('switch'), set: T('set'), respond: T('respondToWebhook'), code: T('code') };
export const kindOf = (node) => Object.keys(TYPES).find((k) => TYPES[k] === node?.type) ?? 'other';

// The fields a condition can check, as paths into the state the arena sends ($json.body in n8n).
export const FIELDS = [
  { path: 'distance', type: 'number' },
  { path: 'you.hp', type: 'number' }, { path: 'you.energy', type: 'number' },
  { path: 'you.frozen', type: 'boolean' }, { path: 'you.burning', type: 'number' }, { path: 'you.position', type: 'number' },
  { path: 'enemy.hp', type: 'number' }, { path: 'enemy.energy', type: 'number' },
  { path: 'enemy.frozen', type: 'boolean' }, { path: 'enemy.burning', type: 'number' },
  { path: 'enemy.lastAction', type: 'string' },
  { path: 'turn', type: 'number' },
];
export const OPERATORS = {
  number: [['lte', '≤'], ['lt', '<'], ['gte', '≥'], ['gt', '>'], ['equals', '='], ['notEquals', '≠']],
  boolean: [['true', 'is true'], ['false', 'is false']],
  string: [['equals', 'is'], ['notEquals', 'is not']],
};
export const ACTIONS = ['advance', 'retreat', 'recharge', 'axe', 'flame', 'frost', 'laser', 'rocket', 'energy-shield', 'heat-shield', 'kinetic-shield'];

// ---- expressions: just enough of n8n's {{ }} syntax for $json.body paths and literals ----------------
const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
function evalExpr(src, body) {
  const s = src.trim();
  const m = s.match(/^\$json\.body\.([\w.]+)$/) ?? s.match(/^\$json\.([\w.]+)$/);
  if (m) return s.startsWith('$json.body.') ? get(body, m[1]) : get({ body }, m[1]);
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s === 'true' || s === 'false') return s === 'true';
  const q = s.match(/^(['"])(.*)\1$/);
  if (q) return q[2];
  throw new Error(`Expression not supported in the game: {{ ${s} }}`);
}
export function resolve(value, body) {
  if (typeof value !== 'string' || !value.startsWith('=')) return value;
  const tpl = value.slice(1);
  const whole = tpl.trim().match(/^\{\{([\s\S]*)\}\}$/);
  if (whole) return evalExpr(whole[1], body);
  return tpl.replace(/\{\{([\s\S]*?)\}\}/g, (_, e) => String(evalExpr(e, body) ?? ''));
}
export const fieldExpr = (path) => `={{ $json.body.${path} }}`;
export const fieldOf = (leftValue) => (typeof leftValue === 'string' ? leftValue.match(/\$json\.body\.([\w.]+)/)?.[1] ?? null : null);

// ---- conditions, in n8n's filter format (IF v2, Switch v3) ---------------------------------------
function test(cond, body) {
  const left = resolve(cond.leftValue, body), right = resolve(cond.rightValue, body);
  const { type = 'string', operation } = cond.operator ?? {};
  if (type === 'number') {
    const a = Number(left), b = Number(right);
    return { equals: a === b, notEquals: a !== b, gt: a > b, gte: a >= b, lt: a < b, lte: a <= b }[operation] ?? false;
  }
  if (type === 'boolean') {
    const a = left === true || left === 'true' || (typeof left === 'number' && left > 0);
    if (operation === 'true') return a;
    if (operation === 'false') return !a;
    return a === (right === true || right === 'true');
  }
  const a = String(left ?? ''), b = String(right ?? '');
  return { equals: a === b, notEquals: a !== b, contains: a.includes(b), notContains: !a.includes(b) }[operation] ?? false;
}
export function matches(group, body) {
  const list = group?.conditions ?? [];
  if (!list.length) return false;
  return (group.combinator ?? 'and') === 'or' ? list.some((c) => test(c, body)) : list.every((c) => test(c, body));
}

// ---- running the graph ----------------------------------------------------------------------------
const next = (wf, name, output) => wf.connections?.[name]?.main?.[output]?.[0]?.node ?? null;

// Which output a node sends the turn down, or null to stop there.
function route(node, body) {
  const k = kindOf(node), p = node.parameters ?? {};
  if (k === 'if') return matches(p.conditions, body) ? 0 : 1;
  if (k === 'switch') {
    const rules = p.rules?.values ?? [];
    const hit = rules.findIndex((r) => matches(r.conditions, body));
    if (hit >= 0) return hit;
    const fb = p.options?.fallbackOutput ?? 'none';
    return fb === 'extra' ? rules.length : typeof fb === 'number' ? fb : null;
  }
  return 0;
}

// One turn of the bot. A bot is a plan: each Set action node is one move and takes one turn; IF and Switch
// nodes take no turn, they look at the state and pick a path. The turn starts at `from` (where the last
// turn's move pointed), or at the Arena Trigger. It walks through checks until it reaches a move, which is
// this turn's action. Where that move's arrow points is where the next turn starts; a move with no arrow
// out, or one that leads to Respond to Webhook, starts the next turn from the beginning.
// Returns { action, path, next, error }: path is the node names this turn passed through.
export function evaluate(wf, body, from = null) {
  const nodes = new Map((wf.nodes ?? []).filter((n) => !n.disabled).map((n) => [n.name, n]));
  const start = [...nodes.values()].find((n) => kindOf(n) === 'trigger');
  if (!start) return { action: null, path: [], next: null, error: 'Your bot has no Arena Trigger.' };
  const path = [];
  let node = (from && nodes.get(from)) || start, restarts = node === start ? 1 : 0;
  let via = null; // the last check the turn went through, and which way, to explain a turn with no move
  try {
    for (let step = 0; step < 60; step++) {
      if (!node || kindOf(node) === 'respond' || (kindOf(node) === 'trigger' && path.length)) {
        // the end of a path (nothing, Respond, or a line back to Start): go round again from the start, once per turn
        if (node && kindOf(node) === 'respond') path.push(node.name);
        if (via && node && kindOf(node) === 'trigger') via.toStart = true;
        if (++restarts > 1 || !path.length) break;
        node = start;
        continue;
      }
      path.push(node.name);
      const k = kindOf(node);
      if (k === 'code') throw new Error(`"${node.name}" is a Code node: those run in n8n. Export your bot to use it.`);
      if (k === 'set') {
        const a = (node.parameters?.assignments?.assignments ?? []).find((x) => x.name === 'action');
        const action = a ? resolve(a.value, body) : null;
        const after = next(wf, node.name, 0);
        const nextNode = after && nodes.get(after);
        // a move that leads to Respond to Webhook or nowhere ends the plan: next turn starts over
        const nextName = nextNode && kindOf(nextNode) !== 'respond' && kindOf(nextNode) !== 'trigger' ? nextNode.name : null;
        if (nextNode && kindOf(nextNode) === 'respond') path.push(nextNode.name);
        return action ? { action, path, next: nextName } : { action: null, path, next: nextName, error: `"${node.name}" has no move set.` };
      }
      const out = route(node, body);
      if (out == null) { node = null; continue; }
      if (k === 'if' || k === 'switch') via = { name: node.name, label: k === 'if' ? (out === 0 ? 'true' : 'false') : outputsOf(node)[out] ?? `output ${out + 1}` };
      node = nodes.get(next(wf, node.name, out));
    }
  } catch (err) {
    return { action: null, path, next: null, error: err.message };
  }
  const why = via ? `"${via.name}" → ${via.label} ${via.toStart ? 'goes back to Start' : 'has no line'} without reaching a move.` : 'The turn went round your bot without reaching a move.';
  return { action: null, path, next: null, error: why, stuckAt: via?.name ?? null };
}

// Is this bot a plan (a move leads to another move or check), or does every turn start from the top?
export function isPlan(wf) {
  const byName = new Map((wf.nodes ?? []).map((n) => [n.name, n]));
  return (wf.nodes ?? []).some((n) => {
    if (kindOf(n) !== 'set') return false;
    const to = byName.get(next(wf, n.name, 0));
    return to && kindOf(to) !== 'respond';
  });
}

// A match controller, as src/arena.js expects: async (view) => ({ action, nodesRun, error }).
// It remembers where the plan is between turns, so each match needs its own controller.
export function controllerFrom(wf) {
  let at = null;
  return async (view) => {
    const r = evaluate(wf, view, at);
    at = r.next;
    return { action: r.action, nodesRun: r.path, error: r.error ?? null, ms: 0 };
  };
}

// ---- building blocks for the editor ---------------------------------------------------------------
let seq = 0;
export const uid = () => `${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
export const condition = (path = 'distance', operation = 'lte', right = 2) => {
  const f = FIELDS.find((x) => x.path === path) ?? FIELDS[0];
  return { id: uid(), leftValue: fieldExpr(f.path), rightValue: f.type === 'boolean' ? '' : right, operator: { type: f.type, operation, ...(f.type === 'boolean' ? { singleValue: true } : {}) } };
};
const filter = (conds) => ({ options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: conds, combinator: 'and' });

export function newNode(kind, name, position) {
  const base = { id: uid(), name, position };
  if (kind === 'if') return { ...base, type: TYPES.if, typeVersion: 2, parameters: { conditions: filter([condition()]), options: {} } };
  if (kind === 'switch') return { ...base, type: TYPES.switch, typeVersion: 3, parameters: { mode: 'rules', rules: { values: [{ conditions: filter([condition()]), renameOutput: true, outputKey: 'Rule 1' }] }, options: { fallbackOutput: 'extra', renameFallbackOutput: 'Otherwise' } } };
  if (kind === 'set') return { ...base, type: TYPES.set, typeVersion: 3.4, parameters: { assignments: { assignments: [{ id: uid(), name: 'action', value: 'advance', type: 'string' }] }, options: {} } };
  if (kind === 'trigger') return { ...base, type: TYPES.trigger, typeVersion: 2, webhookId: uid(), parameters: { httpMethod: 'POST', path: 'battle-bot', responseMode: 'responseNode', options: {} } };
  if (kind === 'respond') return { ...base, type: TYPES.respond, typeVersion: 1.1, parameters: { respondWith: 'json', responseBody: '={\n  "action": "{{ $json.action }}",\n  "executionId": "{{ $execution.id }}"\n}', options: {} } };
  throw new Error('Unknown node kind ' + kind);
}
export const switchRule = (n) => ({ conditions: filter([condition()]), renameOutput: true, outputKey: `Rule ${n}` });

// The output labels a node shows on its right edge.
export function outputsOf(node) {
  const k = kindOf(node), p = node.parameters ?? {};
  if (k === 'if') return ['true', 'false'];
  if (k === 'switch') {
    const outs = (p.rules?.values ?? []).map((r, i) => r.outputKey || `Rule ${i + 1}`);
    if ((p.options?.fallbackOutput ?? 'none') === 'extra') outs.push(p.options?.renameFallbackOutput || 'Otherwise');
    return outs;
  }
  if (k === 'respond') return [];
  return [''];
}

// A ready-made bot: Arena Trigger → a Switch on distance → moves → Send action. Used for "Blank" and new players.
export function blankBot(name = 'My battle bot') {
  const trig = newNode('trigger', 'Arena Trigger', [0, 0]);
  const sw = newNode('switch', 'Pick a move', [260, 0]);
  sw.parameters.rules.values = [
    { conditions: filter([condition('distance', 'lte', 5)]), renameOutput: true, outputKey: 'In laser range' },
  ];
  const laser = newNode('set', 'Laser', [520, -80]); laser.parameters.assignments.assignments[0].value = 'laser';
  const adv = newNode('set', 'Advance', [520, 80]);
  const resp = newNode('respond', 'Send action', [780, 0]);
  const link = (to) => ({ main: [[{ node: to, type: 'main', index: 0 }]] });
  return {
    name, nodes: [trig, sw, laser, adv, resp],
    connections: {
      'Arena Trigger': link('Pick a move'),
      'Pick a move': { main: [[{ node: 'Laser', type: 'main', index: 0 }], [{ node: 'Advance', type: 'main', index: 0 }]] },
      Laser: link('Send action'), Advance: link('Send action'),
    },
    settings: { executionOrder: 'v1' },
  };
}

// ---- editing a bot: small, pure helpers the canvas editor uses ---------------------------------------
// Point output `output` of node `from` at node `to` (or nowhere, with to = null).
export function connect(wf, from, output, to) {
  wf.connections ??= {};
  const c = (wf.connections[from] ??= { main: [] });
  while (c.main.length <= output) c.main.push([]);
  c.main[output] = to ? [{ node: to, type: 'main', index: 0 }] : [];
  if (!c.main.some((o) => o?.length)) delete wf.connections[from];
}
export const targetOf = (wf, from, output = 0) => next(wf, from, output);
export function links(wf) {
  return Object.entries(wf.connections ?? {}).flatMap(([from, c]) => (c.main ?? []).flatMap((outs, output) => (outs ?? []).map((o) => ({ from, output, to: o.node }))));
}
export function uniqueName(wf, base) {
  const names = new Set((wf.nodes ?? []).map((n) => n.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}
export function renameNode(wf, from, to) {
  to = String(to).trim();
  if (!to || to === from || wf.nodes.some((n) => n.name === to)) return false;
  wf.nodes.find((n) => n.name === from).name = to;
  if (wf.connections?.[from]) { wf.connections[to] = wf.connections[from]; delete wf.connections[from]; }
  for (const c of Object.values(wf.connections ?? {})) for (const outs of c.main ?? []) for (const o of outs ?? []) if (o.node === from) o.node = to;
  return true;
}
export function removeNode(wf, name) {
  wf.nodes = wf.nodes.filter((n) => n.name !== name);
  delete wf.connections?.[name];
  for (const [from, c] of Object.entries(wf.connections ?? {})) {
    c.main = (c.main ?? []).map((outs) => (outs ?? []).filter((o) => o.node !== name));
    if (!c.main.some((o) => o.length)) delete wf.connections[from];
  }
}
export const moveOf = (node) => (node.parameters?.assignments?.assignments ?? []).find((x) => x.name === 'action')?.value ?? null;
export function setMove(node, action) {
  const list = (node.parameters ??= {}).assignments ??= { assignments: [] };
  const a = list.assignments.find((x) => x.name === 'action');
  if (a) a.value = action; else list.assignments.push({ id: uid(), name: 'action', value: action, type: 'string' });
}

// The plan from the design sketch: open with two advances, then each turn check energy, distance and fire.
export function examplePlan(name = 'My battle bot') {
  const wf = { name, nodes: [], connections: {}, settings: { executionOrder: 'v1' } };
  const add = (n) => (wf.nodes.push(n), n);
  const move = (nm, action, pos) => { const n = add(newNode('set', nm, pos)); setMove(n, action); return n; };
  const check = (nm, path, op, right, pos) => { const n = add(newNode('if', nm, pos)); n.parameters.conditions.conditions = [condition(path, op, right)]; return n; };
  add(newNode('trigger', 'Start', [0, 0]));
  move('Advance', 'advance', [200, 0]);
  move('Advance again', 'advance', [400, 0]);
  check('Out of energy?', 'you.energy', 'lt', 15, [600, 0]);
  move('Kinetic shield', 'kinetic-shield', [800, -150]);
  check('Close?', 'distance', 'lte', 1, [800, 150]);
  move('Axe', 'axe', [1000, 0]);
  check('Far away?', 'distance', 'gte', 3, [1000, 300]);
  move('Rocket', 'rocket', [1200, 150]);
  check('Burning?', 'enemy.burning', 'gt', 0, [1200, 450]);
  move('Frost', 'frost', [1400, 300]);
  move('Flame', 'flame', [1400, 560]);
  connect(wf, 'Start', 0, 'Advance');
  connect(wf, 'Advance', 0, 'Advance again');
  connect(wf, 'Advance again', 0, 'Out of energy?');
  connect(wf, 'Out of energy?', 0, 'Kinetic shield'); connect(wf, 'Out of energy?', 1, 'Close?');
  connect(wf, 'Close?', 0, 'Axe'); connect(wf, 'Close?', 1, 'Far away?');
  connect(wf, 'Far away?', 0, 'Rocket'); connect(wf, 'Far away?', 1, 'Burning?');
  connect(wf, 'Burning?', 0, 'Frost'); connect(wf, 'Burning?', 1, 'Flame');
  for (const m of ['Kinetic shield', 'Axe', 'Rocket', 'Frost', 'Flame']) connect(wf, m, 0, 'Out of energy?');
  return wf;
}
// Where everyone starts: one check and two moves, small enough to read at a glance and change.
// In laser range? yes → Laser, no → Advance. Neither move has an arrow out, so every turn starts at the check.
export function startPlan(name = 'My battle bot') {
  const wf = { name, nodes: [newNode('trigger', 'Start', [0, 0])], connections: {}, settings: { executionOrder: 'v1' } };
  const check = newNode('if', 'In laser range?', [200, 0]); check.parameters.conditions.conditions = [condition('distance', 'lte', 5)];
  const laser = newNode('set', 'Laser', [400, -90]); setMove(laser, 'laser');
  const adv = newNode('set', 'Advance', [400, 90]); setMove(adv, 'advance');
  wf.nodes.push(check, laser, adv);
  connect(wf, 'Start', 0, 'In laser range?');
  connect(wf, 'In laser range?', 0, 'Laser');
  connect(wf, 'In laser range?', 1, 'Advance');
  return wf;
}

// ---- export: the same plan, run by n8n -------------------------------------------------------------
// In n8n every webhook call runs a workflow from the top, so a plan that remembers where it is between turns
// runs in a Code node: it carries the plan and this file's evaluator, and keeps its place in the workflow's
// static data (saved for production executions of an active workflow, which is what the arena calls).
export function exportForN8n(wf) {
  const keep = (wf.nodes ?? []).filter((n) => ['trigger', 'if', 'switch', 'set'].includes(kindOf(n)));
  const plan = { nodes: keep.map(({ name, type, parameters, disabled }) => ({ name, type, parameters, disabled })), connections: wf.connections ?? {} };
  const engine = [
    `const TYPES = ${JSON.stringify(TYPES)};`, `const kindOf = ${kindOf};`, `const get = ${get};`,
    evalExpr, resolve, test, matches, `const next = ${next};`, route, evaluate,
  ].map(String).join('\n');
  const words = keep.filter((n) => kindOf(n) !== 'trigger').map((n) => (kindOf(n) === 'set' ? `- ${n.name}: ${moveOf(n)}` : `- ${n.name}: a check`)).join('\n');
  const jsCode = `// Your Battle Bots plan, built in the game. Each turn runs one move; checks pick the path.
// The plan remembers where it is in this workflow's static data, so the workflow must be active.
const PLAN = ${JSON.stringify(plan)};

${engine}

const state = $input.first().json.body ?? {};
const memory = $getWorkflowStaticData('global');
if (state.probe) return [{ json: { action: evaluate(PLAN, state, null).action ?? 'idle' } }];
if ((state.turn ?? 1) <= 1) memory.at = null; // a new match starts the plan from the top
const turn = evaluate(PLAN, state, memory.at ?? null);
memory.at = turn.next;
return [{ json: { action: turn.action ?? 'idle', nodesRun: turn.path, error: turn.error ?? null } }];`;
  const path = 'battle-bot-' + uid().split('-').pop();
  return {
    name: `${wf.name || 'My battle bot'} (from the game)`,
    nodes: [
      { id: uid(), name: 'About this bot', type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [-80, -260], parameters: { width: 520, height: 220, content: `## ${wf.name || 'My battle bot'}\nBuilt in n8n Battle Bots and exported as one Code node.\n\nThe plan:\n${words}\n\nActivate the workflow, then paste its production webhook URL into the game.` } },
      { id: uid(), name: 'Arena Trigger', type: TYPES.trigger, typeVersion: 2, webhookId: uid(), position: [0, 0], parameters: { httpMethod: 'POST', path, responseMode: 'responseNode', options: {} } },
      { id: uid(), name: 'Run my plan', type: TYPES.code, typeVersion: 2, position: [240, 0], parameters: { jsCode } },
      { id: uid(), name: 'Send action', type: TYPES.respond, typeVersion: 1.1, position: [480, 0], parameters: { respondWith: 'json', responseBody: '={{ JSON.stringify({ action: $json.action, executionId: $execution.id, nodesRun: $json.nodesRun }) }}', options: {} } },
    ],
    connections: {
      'Arena Trigger': { main: [[{ node: 'Run my plan', type: 'main', index: 0 }]] },
      'Run my plan': { main: [[{ node: 'Send action', type: 'main', index: 0 }]] },
    },
    settings: { executionOrder: 'v1', saveDataSuccessExecution: 'all' },
  };
}

// "Try this" from a scouting report: put a new check at the top of the part of the plan that repeats,
// so it runs every turn first. Yes leads to the suggested move, which comes back to the check; no carries on
// to what was there before. Returns the new nodes' names, or null if the plan already has that check.
export function insertCheck(wf, { name, field, op, value, move, also = [] }) {
  const f = FIELDS.find((x) => x.path === field) ?? FIELDS[0];
  const want = [[field, op, value], ...also].map(([p2, o2, v2]) => `${p2} ${o2} ${v2}`).sort().join('|');
  const same = (n) => kindOf(n) === 'if' && (n.parameters?.conditions?.conditions ?? []).map((c) => `${fieldOf(c.leftValue)} ${c.operator?.operation} ${c.rightValue}`).sort().join('|') === want;
  const label = move.split('-').map((w, i) => (i ? w : w[0].toUpperCase() + w.slice(1))).join(' ');
  const had = wf.nodes.find(same);
  if (had) {
    // the plan already checks this: point its yes at the suggested move instead
    const yes = wf.nodes.find((n) => n.name === next(wf, had.name, 0));
    if (yes && kindOf(yes) === 'set' && moveOf(yes) === move) return null;
    if (yes && kindOf(yes) === 'set') {
      const old = moveOf(yes); setMove(yes, move);
      if (yes.name.toLowerCase().startsWith(String(old).split('-')[0])) renameNode(wf, yes.name, uniqueName(wf, label));
      return { check: had.name, move: wf.nodes.find((n) => n === yes).name, changed: true };
    }
    const m = newNode('set', uniqueName(wf, label), [had.position[0] + 200, had.position[1] - 170]);
    setMove(m, move); wf.nodes.push(m);
    connect(wf, had.name, 0, m.name); connect(wf, m.name, 0, had.name);
    return { check: had.name, move: m.name, changed: true };
  }
  const byName = new Map(wf.nodes.map((n) => [n.name, n]));
  const start = wf.nodes.find((n) => kindOf(n) === 'trigger');
  // the entry: the first check reached from Start, else the first move
  let entry = null, at = start && next(wf, start.name, 0);
  for (let i = 0, seen = new Set(); at && i < 30 && !seen.has(at); i++) {
    seen.add(at);
    const n = byName.get(at);
    if (!n) break;
    if (kindOf(n) === 'if' || kindOf(n) === 'switch') { entry = n; break; }
    entry ??= n;
    at = next(wf, n.name, 0);
  }
  if (entry && kindOf(entry) === 'set' && !wf.nodes.some((n) => kindOf(n) === 'if' || kindOf(n) === 'switch')) entry = byName.get(next(wf, start.name, 0));
  const pos = entry ? [...entry.position] : start ? [start.position[0] + 200, start.position[1]] : [200, 0];
  if (entry) for (const n of wf.nodes) if (n.position[0] >= pos[0] - 20) n.position = [n.position[0] + 180, n.position[1]];
  const check = newNode('if', uniqueName(wf, name), [pos[0], pos[1]]);
  check.parameters.conditions.conditions = [condition(f.path, op, value), ...also.map(([p2, o2, v2]) => condition(p2, o2, v2))];
  const m = newNode('set', uniqueName(wf, label), [pos[0] + 180, pos[1] - 170]);
  setMove(m, move);
  // keep the new move clear of anything already above
  const clash = () => wf.nodes.some((o) => o !== m && Math.abs(o.position[0] - m.position[0]) < 150 && Math.abs(o.position[1] - m.position[1]) < 150);
  for (let i = 0; i < 20 && clash(); i++) m.position = [m.position[0], m.position[1] - 160];
  wf.nodes.push(check, m);
  if (entry) {
    for (const c of Object.values(wf.connections ?? {})) for (const outs of c.main ?? []) for (const o of outs ?? []) if (o.node === entry.name) o.node = check.name;
    connect(wf, check.name, 1, entry.name);
  } else if (start) connect(wf, start.name, 0, check.name);
  connect(wf, check.name, 0, m.name);
  connect(wf, m.name, 0, check.name);
  return { check: check.name, move: m.name };
}

// A scouting report's step: one change to your plan, the lesson for that opponent.
//   { type: 'add', name, field, op, value, also?, move }   a new check at the top, with its move
//   { type: 'edit', field, op, value, name, from, move, moveName }   change an existing check and swap its move,
//     e.g. "In laser range? (distance ≤ 5) → Laser" becomes "Flame range? (distance ≤ 2) → Flame"
// Returns { check, move } with the names of the nodes that changed, or null if there was nothing to do.
export function applyStep(wf, step) {
  if (!step) return null;
  if (step.type === 'edit') {
    const check = wf.nodes.find((n) => kindOf(n) === 'if' && (n.parameters?.conditions?.conditions ?? []).some((c) => fieldOf(c.leftValue) === step.field && c.operator?.operation === step.op)
      && moveOf(wf.nodes.find((x) => x.name === next(wf, n.name, 0)) ?? {}) === step.from);
    if (!check) return hasStep(wf, step) ? null : insertCheck(wf, { name: step.name, field: step.field, op: step.op, value: step.value, move: step.move });
    const c = check.parameters.conditions.conditions.find((x) => fieldOf(x.leftValue) === step.field && x.operator?.operation === step.op);
    c.rightValue = step.value;
    const mv = wf.nodes.find((x) => x.name === next(wf, check.name, 0));
    setMove(mv, step.move);
    if (mv.name.toLowerCase().startsWith(step.from)) renameNode(wf, mv.name, uniqueName(wf, step.moveName));
    if (/laser range/i.test(check.name)) renameNode(wf, check.name, uniqueName(wf, step.name));
    return { check: check.name, move: mv.name };
  }
  return insertCheck(wf, step);
}
// Does the plan already do what the step asks?
export function hasStep(wf, step) {
  if (!step) return true;
  const want = [[step.field, step.op, step.value], ...(step.type === 'edit' ? [] : step.also ?? [])].map(([f, o, v]) => `${f} ${o} ${v}`).sort().join('|');
  return wf.nodes.some((n) => {
    if (kindOf(n) !== 'if') return false;
    const conds = (n.parameters?.conditions?.conditions ?? []).map((c) => `${fieldOf(c.leftValue)} ${c.operator?.operation} ${c.rightValue}`);
    const ok = step.type === 'edit' ? conds.includes(want) : conds.sort().join('|') === want;
    return ok && moveOf(wf.nodes.find((x) => x.name === next(wf, n.name, 0)) ?? {}) === step.move;
  });
}
