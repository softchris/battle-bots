// n8n Battle Bots arena server. No dependencies: `node server.js`.
//
// Env:
//   PORT              default 3000
//   N8N_API_URL       e.g. http://localhost:5678   (enables node highlighting)
//   N8N_API_KEY       n8n > Settings > n8n API
//   N8N_PUBLIC_URL    URL of n8n as the browser sees it, for "open in n8n" links (defaults to N8N_API_URL)
//   N8N_INTERNAL_URL  if the arena runs in Docker, rewrite localhost webhook URLs to this, e.g. http://n8n:5678
//   TURN_TIMEOUT_MS   default 3000

import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMatch, enemyController, builtinController, webhookController } from './src/arena.js';
import { ENEMIES, enemyById } from './src/enemies.js';
import { PLAYERS } from './src/players.js';
import { RULES, rulesView } from './src/engine.js';
import { attachTrace, n8nConfig, findWorkflow, createStarter, embedCheck } from './src/n8n.js';
import { controllerFrom, evaluate, outputsOf } from './public/bot-engine.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const REPLAYS = join(ROOT, 'replays');
const PORT = Number(process.env.PORT ?? 3000);
const TIMEOUT = Number(process.env.TURN_TIMEOUT_MS ?? 3000);
const n8n = n8nConfig();
if (n8n) n8n.publicUrl = process.env.N8N_PUBLIC_URL?.replace(/\/+$/, '') ?? n8n.url;

await mkdir(REPLAYS, { recursive: true });

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.mp3': 'audio/mpeg', '.jpg': 'image/jpeg' };

const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 5e5) throw new Error('Body too large');
  }
  return raw ? JSON.parse(raw) : {};
}

function rewriteWebhook(url) {
  const internal = process.env.N8N_INTERNAL_URL;
  if (!internal) return url;
  const u = new URL(url);
  if (['localhost', '127.0.0.1', '0.0.0.0'].includes(u.hostname)) {
    const target = new URL(internal);
    u.protocol = target.protocol;
    u.host = target.host;
  }
  return u.toString();
}

const publicEnemy = ({ decide, ...e }) => e;

function checkWebhookUrl(raw) {
  let url;
  try {
    url = new URL(raw);
    if (!/^https?:$/.test(url.protocol)) throw new Error();
  } catch {
    return { error: 'webhookUrl must be an http(s) URL' };
  }
  if (url.pathname.includes('/webhook-test/')) {
    return { error: 'That is the test URL, which only answers once. Publish/activate the workflow and use the production URL (/webhook/...).' };
  }
  return { url };
}

// Send the bot one sample turn and report what it answers, so setup can show "your bot answered ...".
async function handleTestBot(req, res) {
  const body = await readJson(req);
  const { url, error } = checkWebhookUrl(body.webhookUrl ?? '');
  if (error) return send(res, 400, { error });
  const bot = webhookController(rewriteWebhook(url.toString()), { timeoutMs: TIMEOUT });
  const view = probeView();
  const d = Math.max(1, Math.min(9, Number(body.distance) || 7));
  view.distance = d; view.enemy.position = Math.min(9, view.you.position + d);
  const t0 = Date.now();
  try {
    const reply = await bot({ ...view, probe: true });
    const action = typeof reply === 'string' ? reply : reply?.action;
    if (!action) throw new Error('reply has no "action" field: ' + JSON.stringify(reply).slice(0, 150));
    send(res, 200, { ok: true, action, distance: d, ms: Date.now() - t0 });
  } catch (err) {
    send(res, 200, { ok: false, error: err.message, ms: Date.now() - t0 });
  }
}

async function handleMatch(req, res) {
  const body = await readJson(req);
  const enemy = enemyById(body.enemy);
  if (!enemy) return send(res, 400, { error: `Unknown enemy "${body.enemy}"` });

  let player, playerName;
  if (body.webhookUrl) {
    const { url, error } = checkWebhookUrl(body.webhookUrl);
    if (error) return send(res, 400, { error });
    player = webhookController(rewriteWebhook(url.toString()), { timeoutMs: TIMEOUT });
    playerName = body.playerName?.slice(0, 40) || 'Your bot';
  } else if (body.workflow && Array.isArray(body.workflow.nodes)) {
    // a bot built on the in-game canvas: n8n workflow JSON, run by the same engine as the canvas preview
    const check = evaluate(body.workflow, probeView());
    if (check.error && !check.path.length) return send(res, 400, { error: check.error });
    player = controllerFrom(body.workflow);
    playerName = String(body.workflow.name || 'Your bot').slice(0, 40);
  } else if (body.builtin && PLAYERS[body.builtin]) {
    player = builtinController(body.builtin);
    playerName = `${body.builtin} (built-in)`;
  } else {
    return send(res, 400, { error: 'Send webhookUrl, or builtin (one of: ' + Object.keys(PLAYERS).join(', ') + ')' });
  }

  // A quick probe so a wrong URL fails fast with a clear message instead of 40 timeouts.
  if (body.webhookUrl) {
    try {
      const probe = await player({ ...probeView(), probe: true });
      if (!probe?.action && typeof probe !== 'string') throw new Error('reply has no "action" field: ' + JSON.stringify(probe).slice(0, 150));
    } catch (err) {
      return send(res, 502, { error: `Could not get an action from your webhook: ${err.message}` });
    }
  }

  const id = randomUUID().slice(0, 8);
  const seed = body.seed ?? `${id}`;
  const replay = await runMatch({
    controllers: [player, enemyController(enemy.id)],
    names: [playerName, enemy.name],
    stats: [{}, enemy.stats ?? {}],
    seed,
    meta: { enemy: enemy.id, mode: body.webhookUrl ? 'webhook' : body.workflow ? 'canvas' : 'builtin' },
  });
  replay.id = id;
  if (body.workflow) { replay.workflow = canvasGraph(body.workflow); replay.trace = { ok: true }; }
  else replay.trace = body.webhookUrl ? await attachTrace(replay, n8n).catch((e) => ({ ok: false, reason: e.message })) : { ok: false, reason: 'Built-in bot' };
  if (body.save !== false) await writeFile(join(REPLAYS, `${id}.json`), JSON.stringify(replay));
  send(res, 200, replay);
}

// The same graph shape the n8n trace gives, so the replay viewer draws canvas bots and n8n bots alike.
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

const server = createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://x');
    if (req.method === 'GET' && pathname === '/api/config') {
      return send(res, 200, {
        enemies: ENEMIES.map(publicEnemy),
        builtins: Object.keys(PLAYERS),
        rules: RULES,
        rulesView: rulesView(),
        n8n: { highlighting: !!n8n, publicUrl: n8n?.publicUrl ?? null },
      });
    }
    const q = new URL(req.url, 'http://x').searchParams;
    if (req.method === 'GET' && pathname === '/api/bot') {
      const { url, error } = checkWebhookUrl(q.get('webhookUrl') ?? '');
      if (error) return send(res, 400, { error });
      return send(res, 200, await findWorkflow(n8n, url.toString()).catch((e) => ({ ok: false, reason: e.message })));
    }
    if (req.method === 'POST' && pathname === '/api/bot/test') return await handleTestBot(req, res);
    if (req.method === 'POST' && pathname === '/api/bot/starter') {
      try {
        const starter = JSON.parse(await readFile(join(ROOT, 'n8n', 'starter-bot.json'), 'utf8'));
        return send(res, 200, await createStarter(n8n, starter));
      } catch (e) {
        return send(res, 502, { error: e.message });
      }
    }
    if (req.method === 'GET' && pathname === '/api/n8n/embed') {
      return send(res, 200, await embedCheck(n8n, (q.get('origin') ?? '').replace(/\/+$/, '')));
    }
    if (req.method === 'POST' && pathname === '/api/match') return await handleMatch(req, res);
    if (req.method === 'GET' && pathname === '/starter-bot.json') return send(res, 200, await readFile(join(ROOT, 'n8n', 'starter-bot.json')), 'application/json; charset=utf-8');
    const replayMatch = pathname.match(/^\/api\/replays\/([a-z0-9-]{1,40})$/i);
    if (req.method === 'GET' && replayMatch) {
      try {
        return send(res, 200, JSON.parse(await readFile(join(REPLAYS, `${replayMatch[1]}.json`), 'utf8')));
      } catch {
        return send(res, 404, { error: 'Replay not found' });
      }
    }
    if (req.method === 'GET') {
      // /src/ is the fight engine, served too so the browser can run fights itself (the GitHub Pages build does)
      const SRC = join(ROOT, 'src');
      const file = pathname.startsWith('/src/') ? normalize(join(ROOT, pathname)) : normalize(join(PUBLIC, pathname === '/' || pathname.startsWith('/r/') ? 'index.html' : pathname));
      if (!file.startsWith(PUBLIC) && !(file.startsWith(SRC) && file.endsWith('.js'))) return send(res, 403, 'Forbidden', 'text/plain');
      try {
        return send(res, 200, await readFile(file), TYPES[extname(file)] ?? 'application/octet-stream');
      } catch {
        return send(res, 404, 'Not found', 'text/plain');
      }
    }
    send(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    console.error(err);
    send(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`n8n Battle Bots arena on http://localhost:${PORT}`);
  console.log(n8n ? `Node highlighting on (n8n API: ${n8n.url})` : 'Node highlighting off: set N8N_API_URL and N8N_API_KEY to turn it on');
});
