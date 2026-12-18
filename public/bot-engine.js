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
  { path: 'you.frozen', type: 'boolean' }, { path: 'you.burning', type: 'number' },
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

// Evaluate one turn. Returns { action, path, error }: path is the node names the turn passed through.
export function evaluate(wf, body) {
  const nodes = new Map((wf.nodes ?? []).filter((n) => !n.disabled).map((n) => [n.name, n]));
  const start = [...nodes.values()].find((n) => kindOf(n) === 'trigger');
  if (!start) return { action: null, path: [], error: 'Your bot has no Arena Trigger.' };
  const path = [];
  let node = start, action = null;
  try {
    for (let step = 0; node && step < 60; step++) {
      path.push(node.name);
      const k = kindOf(node);
      if (k === 'code') throw new Error(`"${node.name}" is a Code node: those run in n8n. Export your bot to use it.`);
      if (k === 'set') {
        const a = (node.parameters?.assignments?.assignments ?? []).find((x) => x.name === 'action');
        if (a) action = resolve(a.value, body);
      }
      if (k === 'respond') break;
      const out = route(node, body);
      if (out == null) break;
      node = nodes.get(next(wf, node.name, out));
    }
  } catch (err) {
    return { action: null, path, error: err.message };
  }
  return action ? { action, path } : { action: null, path, error: 'The turn reached the end of your bot without choosing an action.' };
}

// A match controller, as src/arena.js expects: async (view) => ({ action, nodesRun, error }).
export function controllerFrom(wf) {
  return async (view) => {
    const r = evaluate(wf, view);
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
