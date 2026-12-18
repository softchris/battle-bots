// Turns executionIds returned by a bot into "which nodes ran on each turn",
// plus the workflow graph for the mini-map. Uses the n8n public API.

export function n8nConfig(env = process.env) {
  const url = env.N8N_API_URL?.replace(/\/+$/, '');
  const key = env.N8N_API_KEY;
  return url && key ? { url, key } : null;
}

async function api(cfg, path) {
  const res = await fetch(`${cfg.url}/api/v1${path}`, {
    headers: { 'X-N8N-API-KEY': cfg.key, accept: 'application/json' },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`n8n API ${path} -> ${res.status}`);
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
    const wf = await api(cfg, `/workflows/${encodeURIComponent(workflowId)}`);
    replay.workflow = {
      id: workflowId,
      name: wf.name,
      nodes: wf.nodes
        .filter((n) => !n.type.endsWith('.stickyNote'))
        .map((n) => ({ name: n.name, type: n.type.split('.').pop(), position: n.position, disabled: !!n.disabled })),
      connections: Object.entries(wf.connections ?? {}).flatMap(([from, c]) =>
        (c.main ?? []).flatMap((outs, output) => (outs ?? []).map((o) => ({ from, to: o.node, output }))),
      ),
    };
    if (cfg.url && cfg.publicUrl !== false) replay.workflow.editorUrl = `${cfg.publicUrl ?? cfg.url}/workflow/${workflowId}`;
  } catch (err) {
    return { ok: false, reason: err.message };
  }
  return { ok: true };
}
