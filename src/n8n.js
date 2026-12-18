// Turns executionIds returned by a bot into "which nodes ran on each turn",
// plus the workflow graph for the mini-map. Uses the n8n public API.

export function n8nConfig(env = process.env) {
  const url = env.N8N_API_URL?.replace(/\/+$/, '');
  const key = env.N8N_API_KEY;
  return url && key ? { url, key } : null;
}

async function api(cfg, path, { method = 'GET', body } = {}) {
  const res = await fetch(`${cfg.url}/api/v1${path}`, {
    method,
    headers: { 'X-N8N-API-KEY': cfg.key, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`n8n API ${method} ${path} -> ${res.status}${res.status === 401 ? ' (check N8N_API_KEY)' : ''}`);
  return res.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchExecution(cfg, id) {
  // Respond to Webhook answers before n8n finishes saving the run, so allow a moment.
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const ex = await api(cfg, `/executions/${encodeURIComponent(id)}?includeData=true`);
      const runData = ex?.data?.resultData?.runData;
      if (runData && ex.finished !== false) {
        return { workflowId: String(ex.workflowId), nodesRun: Object.keys(runData) };
      }
    } catch (err) {
      if (attempt === 3) throw err;
    }
    await sleep(250 * (attempt + 1));
  }
  return null;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]).catch(() => null);
      }
    }),
  );
  return out;
}

// Adds replay.workflow (graph) and turns[n].bots[0].nodesRun. Never throws: highlights are a bonus.
export async function attachTrace(replay, cfg, botIndex = 0) {
  if (!cfg) return { ok: false, reason: 'n8n API not configured (set N8N_API_URL and N8N_API_KEY)' };
  const ids = [...new Set(replay.turns.map((t) => t.bots[botIndex].executionId).filter(Boolean))];
  if (!ids.length) return { ok: false, reason: 'Bot did not return executionId' };

  const executions = await mapLimit(ids, 6, (id) => fetchExecution(cfg, id));
  const byId = new Map(ids.map((id, i) => [id, executions[i]]));
  for (const t of replay.turns) {
    const ex = byId.get(t.bots[botIndex].executionId);
    if (ex) t.bots[botIndex].nodesRun = ex.nodesRun;
  }

  const workflowId = executions.find(Boolean)?.workflowId;
  if (!workflowId) return { ok: false, reason: 'Could not read executions from n8n (is the API key right, and are successful executions saved?)' };
  try {
    replay.workflow = graphOf(await api(cfg, `/workflows/${encodeURIComponent(workflowId)}`), cfg);
  } catch (err) {
    return { ok: false, reason: err.message };
  }
  return { ok: true };
}

// The parts of a workflow the arena shows: the graph, where to edit it, and which actions it can return.
export function graphOf(wf, cfg) {
  return {
    id: String(wf.id),
    name: wf.name,
    active: !!wf.active,
    updatedAt: wf.updatedAt ?? null,
    nodes: wf.nodes
      .filter((n) => !n.type.endsWith('.stickyNote'))
      .map((n) => ({ name: n.name, type: n.type.split('.').pop(), position: n.position, disabled: !!n.disabled })),
    connections: Object.entries(wf.connections ?? {}).flatMap(([from, c]) =>
      (c.main ?? []).flatMap((outs, output) => (outs ?? []).map((o) => ({ from, to: o.node, output }))),
    ),
    actions: actionsIn(wf),
    editorUrl: `${cfg.publicUrl ?? cfg.url}/workflow/${wf.id}`,
  };
}

// A good guess at which actions a workflow can return: every action name written as a quoted string
// in its nodes' settings (Edit Fields values, Switch outputs, Code nodes). Old names map to new ones.
const ACTION_WORDS = ['advance', 'retreat', 'recharge', 'idle', 'axe', 'heavy', 'flame', 'frost', 'laser', 'rocket', 'energy-shield', 'heat-shield', 'kinetic-shield', 'shield'];
const ALIAS = { heavy: 'axe', shield: 'energy-shield' };
export function actionsIn(wf) {
  const text = JSON.stringify((wf.nodes ?? []).filter((n) => !n.type.endsWith('.stickyNote') && !n.disabled).map((n) => n.parameters ?? {}));
  const found = new Set();
  const re = new RegExp(`(?:\\\\?["'\`])(${ACTION_WORDS.join('|')})(?:\\\\?["'\`])`, 'g');
  for (const m of text.matchAll(re)) found.add(ALIAS[m[1]] ?? m[1]);
  return [...found];
}

const webhookPath = (url) => {
  const m = new URL(url).pathname.match(/\/webhook(?:-test)?\/(.+?)\/?$/);
  return m ? decodeURIComponent(m[1]) : null;
};

// Find the workflow behind a production webhook URL, by the path of its Webhook node.
export async function findWorkflow(cfg, webhookUrl) {
  if (!cfg) return { ok: false, reason: 'The arena isn\u2019t connected to the n8n API (set N8N_API_URL and N8N_API_KEY).' };
  const path = webhookPath(webhookUrl);
  if (!path) return { ok: false, reason: 'That doesn\u2019t look like an n8n webhook URL (\u2026/webhook/<path>).' };
  let cursor = null;
  for (let page = 0; page < 20; page++) {
    const res = await api(cfg, `/workflows?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    for (const wf of res.data ?? []) {
      const hook = (wf.nodes ?? []).find((n) => n.type.endsWith('.webhook') && !n.disabled && String(n.parameters?.path ?? '').replace(/^\/+|\/+$/g, '') === path);
      if (hook) return { ok: true, workflow: graphOf(wf, cfg) };
    }
    if (!res.nextCursor) break;
    cursor = res.nextCursor;
  }
  return { ok: false, reason: `No workflow in your n8n has a Webhook node with the path "${path}".` };
}

// Copy the starter workflow into n8n with its own webhook path, activate it, and return where it answers.
export async function createStarter(cfg, starter) {
  if (!cfg) throw new Error('The arena isn\u2019t connected to the n8n API (set N8N_API_URL and N8N_API_KEY).');
  const suffix = Math.random().toString(36).slice(2, 7);
  const path = `battle-bot-${suffix}`;
  const nodes = starter.nodes.map((n) => n.type.endsWith('.webhook')
    ? { ...n, webhookId: crypto.randomUUID(), parameters: { ...n.parameters, path } }
    : n);
  const created = await api(cfg, '/workflows', { method: 'POST', body: { name: `My battle bot (${suffix})`, nodes, connections: starter.connections, settings: { executionOrder: 'v1', saveDataSuccessExecution: 'all' } } });
  await api(cfg, `/workflows/${created.id}/activate`, { method: 'POST' }).catch(() => null);
  const wf = await api(cfg, `/workflows/${created.id}`);
  return { workflow: graphOf(wf, cfg), webhookUrl: `${cfg.publicUrl ?? cfg.url}/webhook/${path}` };
}

// Can the arena show the n8n editor in an iframe? n8n must name the arena in its frame-ancestors policy.
export async function embedCheck(cfg, origin) {
  if (!cfg) return { embeddable: false, reason: 'not-connected' };
  try {
    const res = await fetch(`${cfg.url}/signin`, { signal: AbortSignal.timeout(4000) });
    const csp = res.headers.get('content-security-policy') ?? '';
    const fa = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('frame-ancestors'));
    if (fa) {
      const sources = fa.split(/\s+/).slice(1);
      const ok = sources.includes('*') || sources.some((s) => s.replace(/\/+$/, '') === origin);
      return ok ? { embeddable: true } : { embeddable: false, reason: 'origin-not-allowed', allowed: sources };
    }
    const xfo = res.headers.get('x-frame-options');
    return xfo ? { embeddable: false, reason: 'x-frame-options', xfo } : { embeddable: true };
  } catch (err) {
    return { embeddable: false, reason: 'unreachable', detail: err.message };
  }
}
