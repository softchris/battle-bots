// n8n Battle Bots: the game page. Build your bot as a plan on the canvas, press Ready, watch the fight with your
// plan lighting up on the left, and land back on the canvas with a debrief and the next opponent's scouting report.

import { evaluate, kindOf, FIELDS, OPERATORS, ACTIONS, fieldOf, fieldExpr, condition, connect, targetOf, renameNode, moveOf, setMove, examplePlan, startPlan, exportForN8n, insertCheck, applyStep, hasStep, switchRule, uid } from './bot-engine.js';
import { PlanEditor, MOVES, GROUP_COLOR, conditionText, graphToWorkflow } from './editor.js';
import { unlockAudio } from './sfx.js';
import { MenuMusic } from './music.js';

// ---------- small helpers ----------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('bb:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('bb:' + k, JSON.stringify(v)); } catch {} },
};
const clone = (x) => JSON.parse(JSON.stringify(x));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

let CONFIG = null;
let enemy = null;
let beaten = new Set(store.get('beaten', []));
let unlockAll = store.get('unlockAll', false);
let source = store.get('source', 'canvas');
let wf = store.get('plan', null) ?? startPlan();
let undoStack = [];
let editor = null, fightGraph = null;
let tryState = { distance: 3, energy: 50, hp: 100, enemyHp: 100, enemyBurning: 0, youBurning: 0, enemyLast: '', youFrozen: false, turn: 1, at: null, more: false };
let lastFight = null; // { enemy, seed, replay } of the last fight you watched with this plan
let rerun = null; // { replay } of the same fight with your edits
let debrief = null; // { replay, findings, prev } shown on the right after a fight
let tab = 'node';
let flagged = null; // a node a finding points at

const cost = (a) => CONFIG?.rules.actions[a]?.cost ?? null;
// What you can use so far: each opponent unlocks a few moves and fields. Booth mode unlocks everything.
function unlocked() {
  const upto = CONFIG.enemies.slice(0, CONFIG.enemies.findIndex((e) => e.id === enemy?.id) + 1);
  const all = unlockAll || upto.some((e) => e.scout?.unlocks?.all);
  const u = (k) => new Set(upto.flatMap((e) => e.scout?.unlocks?.[k] ?? []));
  const here = enemy?.scout?.unlocks ?? {};
  return {
    move: (a) => all || u('moves').has(a), field: (f) => all || u('fields').has(f), check: (c) => c === 'if' || all || u('checks').has(c),
    isNew: (x) => !unlockAll && [...(here.moves ?? []), ...(here.fields ?? []), ...(here.checks ?? [])].includes(x) && CONFIG.enemies[0].id !== enemy.id,
  };
}
const moveLabel = (a) => MOVES[a]?.label ?? a;

// ---------- phones ----------
// in landscape on a phone the right panel is a drawer (scouting, the selected node, the last fight)
const phone = matchMedia('(max-height: 520px) and (orientation: landscape)');
const COARSE = matchMedia('(pointer: coarse)').matches; // a finger, not a mouse
const tap = (w) => (COARSE ? w.replace(/\bClick\b/g, 'Tap').replace(/\bclick\b/g, 'tap') : w);
const buzz = (p) => { if (COARSE) try { navigator.vibrate?.(p); } catch {} };
// at the booth: full screen and held sideways, where the phone allows it (Android does; iPhones keep the bars)
async function goFullscreen() {
  if (!phone.matches && !COARSE) return;
  try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }); await screen.orientation?.lock?.('landscape'); } catch {}
}
const readyLabel = () => (phone.matches ? 'Fight ▸' : `Ready: fight ${enemy?.name ?? ''} ▸`);
function drawer(open) { document.body.classList.toggle('drawer', !!open && phone.matches); }
function drawerLabel() {
  const sel = editor?.sel;
  $('drawerBtn').textContent = sel?.node ? `Edit ${sel.node.length > 12 ? sel.node.slice(0, 11) + '…' : sel.node}` : sel?.edge ? 'Line' : debrief ? 'Last fight' : 'Scout';
}
phone.addEventListener('change', () => { drawer(false); if (enemy) $('readyBtn').textContent = readyLabel(); });

// ---------- talking to the server (or not) ----------
// On GitHub Pages there's no server: the browser simulates the fights itself (local-api.js), and the parts
// that need the server (bots that run in n8n, saved replay links) are hidden. ?static tries that mode anywhere.
const STATIC = document.documentElement.hasAttribute('data-static') || new URLSearchParams(location.search).has('static');
const localApi = STATIC ? import('./local-api.js') : null;
const api = {
  async config() { return STATIC ? (await localApi).config() : (await fetch('api/config')).json(); },
  async match(body) {
    if (STATIC) return (await localApi).match(body);
    const res = await fetch('api/match', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'The fight could not start');
    return data;
  },
};
if (STATIC) document.documentElement.classList.add('static');

// ---------- start ----------
async function init() {
  CONFIG = await api.config();
  if (!$('menu').hidden && !$('menuMain').hidden) showMenu(); // now the menu can say how far you've got
  editor = new PlanEditor($('canvas'), { onChange: planChanged, onSelect: (sel) => { tab = 'node'; flagged = null; if (!sel) drawer(false); renderInspector(); }, onTap: () => drawer(true), onConnect: () => buzz(12), costOf: cost });
  fightGraph = new PlanEditor($('fightGraph'), { readonly: true, costOf: cost });
  editor.setWorkflow(wf);
  renderPalette();
  const firstOpen = CONFIG.enemies.find((e) => !beaten.has(e.id)) ?? CONFIG.enemies.at(-1);
  selectEnemy(store.get('enemy', firstOpen.id), { quiet: true });
  $('botName').value = wf.name ?? 'My battle bot';
  if (STATIC) { $('source').querySelector('[value=webhook]')?.remove(); if (source === 'webhook') source = 'canvas'; }
  $('source').value = source;
  setSource(source);
  requestAnimationFrame(() => editor.fit());
  renderTry(); renderRerun(); renderInspector();
  initArena2d();

  const m = !STATIC && location.pathname.match(/^\/r\/([a-z0-9-]+)/i);
  if (m) {
    const res = await fetch('api/replays/' + m[1]);
    if (res.ok) enterFight(await res.json(), { fromLink: true });
  }
}

// ---------- the plan ----------
function snapshot() { undoStack.push(JSON.stringify(wf)); if (undoStack.length > 60) undoStack.shift(); }
const save = debounce(() => store.set('plan', wf), 300);
let lastSnap = JSON.stringify(wf);
function planChanged() {
  const now = JSON.stringify(wf);
  if (now !== lastSnap) { undoStack.push(lastSnap); if (undoStack.length > 60) undoStack.shift(); lastSnap = now; }
  save(); renderTry(); renderInspector(); scheduleRerun();
}
function replacePlan(next) {
  wf = next; editor.setWorkflow(wf); planChanged(); requestAnimationFrame(() => editor.fit());
}
function undo() {
  const prev = undoStack.pop(); if (!prev) return;
  wf = JSON.parse(prev); lastSnap = prev; editor.setWorkflow(wf); save(); renderTry(); renderInspector(); scheduleRerun();
}

function renderPalette() {
  const u = unlocked();
  $('moves').innerHTML = Object.entries(MOVES).filter(([a]) => u.move(a)).map(([a, m]) => `<button class="pal" draggable="true" data-kind="set" data-action="${a}" style="--c:${GROUP_COLOR[m.group]}"><span>${m.label}${u.isNew(a) ? ' <i class="new">new</i>' : ''}</span><small>${cost(a)}</small></button>`).join('');
  const locked = Object.keys(MOVES).filter((a) => !u.move(a)).length;
  $('lockedNote').textContent = locked ? `${locked} more moves unlock as you beat opponents.` : '';
  document.querySelector('[data-kind="switch"]').hidden = !u.check('switch');
  $('exampleBtn').hidden = !unlockAll;
  document.querySelectorAll('.pal').forEach((b) => {
    b.onclick = () => { if (b.dragged) { b.dragged = false; return; } editor.addNode(b.dataset.kind, b.dataset.action); };
    b.ondragstart = (e) => { e.dataTransfer.setData('text/x-bb-node', JSON.stringify({ kind: b.dataset.kind, action: b.dataset.action })); e.dataTransfer.effectAllowed = 'copy'; };
    b.onpointerdown = (e) => { if (e.pointerType !== 'mouse') touchDrag(b, e); };
  });
}

// ---------- the ending picker ----------
// when your bot wins, the arena waits on FINAL BLOW for you to pick one of the four endings (or picks one after 9 s)
const FINISH_LABEL = { axe: ['Axe', 'uppercut'], laser: ['Laser', 'to the knees'], rocket: ['Rocket', 'over the crowd'], frost: ['Frost', 'shatter'] };
function wireFinisher(a) {
  const box = $('finisher'), hide = () => { box.hidden = true; $('finTimer').style.transition = 'none'; };
  a.onChoose = (moves, pick) => {
    $('finBtns').innerHTML = moves.map((m, k) => `<button data-move="${m}">${FINISH_LABEL[m][0]}<small>${COARSE ? '' : `${k + 1} · `}${FINISH_LABEL[m][1]}</small></button>`).join('');
    buzz([40, 60, 40]);
    $('finBtns').querySelectorAll('button').forEach((b) => (b.onclick = () => { hide(); pick(b.dataset.move); }));
    const bar = $('finTimer'); bar.style.transition = 'none'; bar.style.transform = 'scaleX(1)';
    box.hidden = false; requestAnimationFrame(() => { bar.style.transition = 'transform 9s linear'; bar.style.transform = 'scaleX(0)'; });
    $('finBtns').querySelector('button')?.focus({ preventScroll: true });
  };
  a.onChooseTimeout = hide; a.onChooseCancel = hide;
}
document.addEventListener('keydown', (e) => {
  if ($('finisher').hidden) return;
  const b = $('finBtns').querySelectorAll('button')[+e.key - 1];
  if (b) { e.preventDefault(); b.click(); }
});

// fingers: drag a move off the palette onto the canvas (the mouse uses the browser's own drag and drop).
// A sideways drag picks it up; up and down still scrolls the palette; a tap adds it after the selected node.
function touchDrag(b, e0) {
  const x0 = e0.clientX, y0 = e0.clientY;
  let ghost = null;
  const move = (e) => {
    if (!ghost) {
      const dx = e.clientX - x0, dy = e.clientY - y0;
      if (Math.hypot(dx, dy) < 10 || Math.abs(dx) < Math.abs(dy) * 0.8) return;
      ghost = b.cloneNode(true); ghost.classList.add('pal-ghost');
      const r = b.getBoundingClientRect(); ghost.style.width = r.width + 'px';
      document.body.appendChild(ghost); b.setPointerCapture?.(e.pointerId);
    }
    ghost.style.transform = `translate(${e.clientX - 40}px, ${e.clientY - 22}px)`;
    $('canvas').closest('.canvas-wrap').classList.toggle('drop-here', !!document.elementFromPoint(e.clientX, e.clientY)?.closest('#canvas'));
  };
  const up = (e) => {
    b.removeEventListener('pointermove', move); b.removeEventListener('pointerup', up); b.removeEventListener('pointercancel', up);
    $('canvas').closest('.canvas-wrap').classList.remove('drop-here');
    if (!ghost) return;
    ghost.remove(); b.dragged = true; setTimeout(() => (b.dragged = false), 400);
    if (e.type === 'pointerup' && document.elementFromPoint(e.clientX, e.clientY)?.closest('#canvas')) editor.addNode(b.dataset.kind, b.dataset.action, editor.toCanvas(e.clientX, e.clientY));
  };
  b.addEventListener('pointermove', move); b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
}

// ---------- try a turn ----------
function tryBody() {
  const t = tryState, v = CONFIG.rulesView;
  return {
    turn: t.turn, maxTurns: CONFIG.rules.maxTurns, distance: t.distance,
    you: { hp: t.hp, maxHp: 100, energy: t.energy, position: 1, burning: t.youBurning, frozen: t.youFrozen, lastAction: null, history: [] },
    enemy: { hp: t.enemyHp, maxHp: enemy?.stats?.maxHp ?? 100, energy: 50, position: Math.min(9, 1 + t.distance), burning: t.enemyBurning, frozen: false, lastAction: t.enemyLast || null, history: [] },
    rules: v,
  };
}
function renderTry() {
  if (!CONFIG) return;
  const t = tryState, r = evaluate(wf, tryBody(), t.at);
  const broke = r.action && cost(r.action) > t.energy;
  const lastOptions = ['', 'idle', ...ACTIONS].map((a) => `<option value="${a}" ${a === t.enemyLast ? 'selected' : ''}>${a || 'nothing yet'}</option>`).join('');
  $('try').innerHTML = `
    <span class="lbl">TRY A TURN</span>
    <label>distance <input type="range" min="1" max="9" value="${t.distance}" data-k="distance"> <b>${t.distance}</b></label>
    <label>energy <input type="range" min="0" max="100" step="5" value="${t.energy}" data-k="energy"> <b>${t.energy}</b></label>
    <span class="muted">turn ${t.turn}</span>
    <button class="link" data-act="more">${t.more ? 'fewer' : 'more'}</button>
    <span class="out">this turn ${r.action ? `<span class="chip ${broke ? 'bad' : ''}">${esc(r.action)}${broke ? ': not enough energy' : ''}</span>` : `<span class="chip bad">${esc(r.error ?? 'no move')}</span>`}
      <button class="ghost" data-act="next" ${r.action ? '' : 'disabled'} title="Play this move and go to the next turn">Next turn</button>
      <button class="ghost" data-act="reset" title="Back to turn 1">↺</button></span>
    ${t.more ? `<div class="more">
      <label>your HP <input type="number" min="1" max="100" value="${t.hp}" data-k="hp"></label>
      <label>you burning <input type="number" min="0" max="2" value="${t.youBurning}" data-k="youBurning"></label>
      <label>you frozen <input type="checkbox" ${t.youFrozen ? 'checked' : ''} data-k="youFrozen"></label>
      <label>their HP <input type="number" min="1" max="140" value="${t.enemyHp}" data-k="enemyHp"></label>
      <label>they're burning <input type="number" min="0" max="2" value="${t.enemyBurning}" data-k="enemyBurning"></label>
      <label>their last move <select data-k="enemyLast">${lastOptions}</select></label>
    </div>` : ''}`;
  $('try').querySelectorAll('[data-k]').forEach((el) => {
    el.oninput = el.onchange = () => {
      const k = el.dataset.k;
      tryState[k] = el.type === 'checkbox' ? el.checked : el.tagName === 'SELECT' ? el.value : Number(el.value);
      if (el.type === 'range') { el.nextElementSibling.textContent = el.value; showTryLit(); updateTryOut(); }
      else renderTry();
    };
    if (el.type === 'range') el.onchange = () => renderTry();
  });
  $('try').querySelector('[data-act=more]').onclick = () => { tryState.more = !tryState.more; renderTry(); };
  $('try').querySelector('[data-act=reset]').onclick = () => { Object.assign(tryState, { turn: 1, at: null, distance: 7, energy: 50 }); renderTry(); };
  $('try').querySelector('[data-act=next]').onclick = () => {
    const a = r.action, c = cost(a) ?? 0;
    if (c <= t.energy) {
      t.energy -= c;
      if (a === 'advance') t.distance = Math.max(1, t.distance - 1);
      if (a === 'retreat') t.distance = Math.min(9, t.distance + 1);
      if (a === 'recharge') t.energy += CONFIG.rules.actions.recharge.restores;
    }
    t.energy = Math.max(0, Math.min(100, t.energy + CONFIG.rules.regenPerTurn));
    t.at = r.next; t.turn++;
    renderTry();
  };
  showTryLit(r);
}
function updateTryOut() {
  // while a slider is dragged, only the result and the canvas change
  const r = evaluate(wf, tryBody(), tryState.at), out = $('try').querySelector('.out .chip');
  if (out) { const broke = r.action && cost(r.action) > tryState.energy; out.className = `chip ${!r.action || broke ? 'bad' : ''}`; out.textContent = r.action ? r.action + (broke ? ': not enough energy' : '') : r.error ?? 'no move'; }
}
function showTryLit(r = evaluate(wf, tryBody(), tryState.at)) {
  if (flagged) return;
  const moveName = r.action || r.error ? r.path.filter((n) => kindOf(editor.node(n) ?? {}) === 'set').at(-1) : null;
  editor.highlight({ path: r.path, move: moveName, next: r.next, error: !!r.error && !r.action });
}

// ---------- the same fight again, with your changes ----------
const scheduleRerun = debounce(async () => {
  if (source !== 'canvas' || !lastFight || lastFight.enemy !== enemy.id) return;
  rerun = { pending: true }; renderRerun();
  try {
    rerun = { replay: await api.match({ enemy: enemy.id, workflow: wf, seed: lastFight.seed, save: false }) };
  } catch (e) { rerun = { error: e.message }; }
  renderRerun();
}, 600);
const outcome = (r) => r.winner === 'draw' ? ['draw', `Draw after ${r.turns.length} turns`] : r.winner === 0 ? ['won', `Won on turn ${r.turns.length}`] : ['lost', `Lost on turn ${r.turns.length}`];
function renderRerun() {
  const el = $('rerun');
  if (!lastFight || lastFight.enemy !== enemy?.id) {
    el.innerHTML = `<span class="lbl">SAME FIGHT, YOUR CHANGES</span><span class="muted">Fight ${esc(enemy?.name ?? '')} once. After that, every change you make re-runs that exact fight here, so you see what it changed.</span>`;
    return;
  }
  const [bc, bt] = outcome(lastFight.replay);
  const now = rerun?.pending ? '<span class="pill wait">Re-running…</span>' : rerun?.error ? `<span class="pill lost">${esc(rerun.error)}</span>` : rerun?.replay ? (() => { const [c, t] = outcome(rerun.replay); return `<span class="pill ${c}">Now: ${t.toLowerCase()}</span>`; })() : '<span class="muted">Change your plan to see what happens</span>';
  el.innerHTML = `<span class="lbl">SAME FIGHT, YOUR CHANGES</span>
    <span class="pill ${bc}">Before: ${bt.toLowerCase()}</span><span class="muted">→</span>${now}<span class="grow"></span>
    ${rerun?.replay ? '<button class="ghost" id="watchRerun">Watch it</button>' : ''}`;
  if ($('watchRerun')) $('watchRerun').onclick = () => enterFight({ ...rerun.replay, unsaved: true });
}

// ---------- opponents ----------
const isUnlocked = (i) => unlockAll || i === 0 || beaten.has(CONFIG.enemies[i - 1].id) || beaten.has(CONFIG.enemies[i].id);
function selectEnemy(id, { quiet = false } = {}) {
  const idx = CONFIG.enemies.findIndex((e) => e.id === id);
  if (idx < 0 || !isUnlocked(idx)) id = CONFIG.enemies.find((e, i) => isUnlocked(i) && !beaten.has(e.id))?.id ?? CONFIG.enemies[0].id;
  enemy = CONFIG.enemies.find((e) => e.id === id);
  store.set('enemy', id);
  $('oppName').textContent = enemy.name;
  $('readyBtn').textContent = readyLabel();
  renderOppMenu();
  if (editor) renderPalette();
  if (!quiet) { rerun = null; renderRerun(); renderInspector(); renderTry(); }
}
function renderOppMenu() {
  $('oppMenu').innerHTML = CONFIG.enemies.map((e, i) => `
    <button class="opp-item ${e.id === enemy?.id ? 'sel' : ''} ${beaten.has(e.id) ? 'beaten' : ''}" data-id="${e.id}" ${isUnlocked(i) ? '' : 'disabled'}>
      <span class="num">${beaten.has(e.id) ? '&#10003;' : i + 1}</span>
      <span><div class="nm">${esc(e.name)}${e.boss ? '<span class="boss">BOSS</span>' : ''}</div><div class="t">${isUnlocked(i) ? esc(e.scout?.style ?? e.teaches) : 'Beat the one before to unlock'}</div></span>
    </button>`).join('') + `<div class="foot"><span class="muted small">${beaten.size} of ${CONFIG.enemies.length} beaten</span><button class="link" id="unlockAll">${unlockAll ? 'Lock progress again' : 'Unlock all (booth mode)'}</button></div>`;
  $('oppMenu').querySelectorAll('.opp-item').forEach((b) => b.onclick = () => { selectEnemy(b.dataset.id); $('oppMenu').hidden = true; });
  $('unlockAll').onclick = (e) => { e.stopPropagation(); unlockAll = !unlockAll; store.set('unlockAll', unlockAll); renderOppMenu(); renderPalette(); renderInspector(); };
}
$('oppBtn').onclick = (e) => { e.stopPropagation(); $('oppMenu').hidden = !$('oppMenu').hidden; };
document.addEventListener('click', (e) => { if (!e.target.closest('.opp-wrap')) $('oppMenu').hidden = true; });
const nextEnemyAfter = (id) => CONFIG.enemies[CONFIG.enemies.findIndex((e) => e.id === id) + 1] ?? null;

// ---------- inspector: the selected node, or the debrief and scouting report ----------
function renderInspector() {
  if ($('drawerBtn')) drawerLabel();
  const el = $('inspector');
  if (source !== 'canvas') { el.innerHTML = scoutHtml(enemy) + (debrief ? debriefHtml() : ''); wireScout(el); wireDebrief(el); return; }
  const sel = editor?.sel;
  const tabs = debrief ? `<div class="tabs"><button class="ghost ${tab === 'debrief' || !sel ? 'on' : ''}" data-tab="debrief">Last fight</button><button class="ghost ${tab === 'node' && sel ? 'on' : ''}" data-tab="node" ${sel ? '' : 'disabled'}>${sel?.node ? esc(sel.node) : 'Selected node'}</button></div>` : '';
  if (!sel || (debrief && tab === 'debrief')) {
    el.innerHTML = tabs + (debrief ? debriefHtml() : '') + scoutHtml(enemy) + (debrief ? '' : howHtml());
    wireDebrief(el); wireScout(el);
  } else if (sel.edge) {
    const from = editor.node(sel.edge.from), to = targetOf(wf, sel.edge.from, sel.edge.output);
    const label = kindOf(from) === 'if' ? (sel.edge.output ? ' (false)' : ' (true)') : '';
    el.innerHTML = tabs + `<h2>Connection</h2><p>From <b>${esc(sel.edge.from)}</b>${label} to <b>${esc(to)}</b>.</p><button class="ghost danger" data-del>Delete connection</button><p class="muted small" style="margin-top:12px">${COARSE ? '' : 'Or select it and press Delete. '}A move with no arrow out starts again from Start next turn.</p>`;
    el.querySelector('[data-del]').onclick = () => editor.deleteSelection();
  } else {
    const n = editor.node(sel.node);
    el.innerHTML = tabs + nodeHtml(n);
    wireNode(el, n);
  }
  el.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => { tab = b.dataset.tab; if (tab === 'debrief') { editor.sel = null; editor.render(); } renderInspector(); });
}

function howHtml() {
  return `<div class="sec"><div class="label">How your bot runs</div>
    <p>Each turn the arena asks your bot for one move. Moves play one per turn, following the arrows. Checks look at the game and pick the path; they don't use a turn.</p>
    <p>An arrow back up the plan repeats that part. A move with no line out goes back to Start, the same as drawing a line to Start.</p>
    <p class="muted small">${phone.matches ? 'Tap a node to change it. Drag a move from the left onto the canvas, and drag from a node\'s dot to another node to connect them. Pinch to zoom.' : 'Click a node to change it. Use <b>Try a turn</b> above to see which move your bot picks.'}</p></div>`;
}

const stepText = (st) => [[st.field, st.op, st.value], ...(st.also ?? [])].map(([f, o, v]) => conditionText(condition(f, o, v))).join(' and ');
function stepLabel(st) {
  if (st.type === 'edit') return `Change your laser check to “${st.name}” (${conditionText(condition(st.field, st.op, st.value))}) → ${moveLabel(st.move)}`;
  return `Add “${st.name}” (${stepText(st)}) → ${moveLabel(st.move)}`;
}
function scoutHtml(e) {
  if (!e) return '';
  const s = e.scout ?? {}, stats = e.stats ?? {}, u = unlocked();
  const uses = (s.uses ?? []).map((a) => `<span style="--c:${GROUP_COLOR[MOVES[a]?.group ?? 'other']}">${esc(moveLabel(a))}</span>`).join('');
  const fresh = [...(s.unlocks?.moves ?? []).map(moveLabel), ...(s.unlocks?.fields ?? []), ...(s.unlocks?.checks ?? []).map((c) => (c === 'switch' ? 'Switch' : c))];
  const step = s.step, done = step && source === 'canvas' && hasStep(wf, step);
  return `<div class="sec scout"><div class="label">Scouting report · ${esc(e.name)}</div>
    <p>${esc(s.style ?? e.teaches)}</p>
    ${uses ? `<div class="uses">${uses}</div>` : ''}
    <div class="facts">HP <b>${stats.maxHp ?? CONFIG.rules.maxHp}</b> · energy back <b>${stats.regen ?? CONFIG.rules.regenPerTurn}</b> a turn</div>
    ${fresh.length && CONFIG.enemies[0].id !== e.id && !unlockAll ? `<div class="unlocks"><span class="label">New for this fight</span>${fresh.map((f) => `<code>${esc(f)}</code>`).join(' ')}</div>` : ''}
    <div class="tip" style="margin-top:10px"><b>How to beat it:</b> ${esc(s.tip ?? e.hint)}
      ${step && source === 'canvas' ? (done ? '<div class="muted small" style="margin-top:6px">Your plan already does this. Press Ready.</div>' : `<div class="try-this"><button class="ghost on" data-suggest>${esc(stepLabel(step))}</button><div class="muted small" style="margin-top:6px">Or make the change yourself on the canvas.</div></div>`) : ''}
    </div></div>`;
}
function wireScout(el) {
  const b = el.querySelector('[data-suggest]');
  if (b) b.onclick = () => {
    const r = applyStep(wf, enemy.scout.step);
    if (!r) return;
    editor.setWorkflow(wf); planChanged(); requestAnimationFrame(() => editor.fit());
    flagged = null; editor.highlight({ path: [r.check, r.move], move: null });
    editor.select({ node: r.check });
  };
}

// ---------- node editing ----------
function nodeHtml(n) {
  const k = kindOf(n);
  const targets = (except) => wf.nodes.filter((x) => x.name !== except && kindOf(x) !== 'trigger' && !x.type.endsWith('.stickyNote'));
  const startNode = wf.nodes.find((x) => kindOf(x) === 'trigger');
  const targetSelect = (from, output, none = 'back to Start') => {
    const cur = targetOf(wf, from, output);
    // no line and a line back to Start do the same thing: next turn starts over
    const toStart = !cur || cur === startNode?.name;
    return `<select data-out="${output}"><option value="" ${toStart ? 'selected' : ''}>${none}</option>${targets(from).map((x) => `<option ${x.name === cur ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
  };
  if (k === 'trigger') {
    const b = tryBody();
    return `<h2>Start</h2><p>Every turn, the arena sends your bot the game. Checks can look at any of this:</p>
      <div class="sec facts">${FIELDS.map((f) => `<div>${f.path} <b>${esc(f.path.split('.').reduce((o, p) => o?.[p], b) ?? '–')}</b></div>`).join('')}</div>
      <p class="muted small" style="margin-top:10px">Values shown are from Try a turn. Start always leads to your first move or check.</p>`;
  }
  if (k === 'set') {
    const a = moveOf(n), r = CONFIG.rules.actions[a] ?? {};
    const info = [`${r.cost ?? 0} energy`, r.range != null ? (r.minRange ? `hits ${r.minRange} to ${r.range} away` : `hits up to ${r.range} away`) : '', r.weapon ? r.weapon.replace('melee', 'melee') : '', r.shield ? 'stops: ' + Object.entries(r.shield).map(([t, v]) => `${t}${v === 'halved' ? ' (half)' : ''}`).join(', ') : '', a === 'recharge' ? `+${r.restores} energy` : ''].filter(Boolean).join(' · ');
    return `<input class="nm" type="text" value="${esc(n.name)}" data-name><div class="label" style="margin-top:12px">Move node · one turn</div>
      <div class="row"><select data-move style="flex:1">${Object.entries(MOVES).map(([x, m]) => `<option value="${x}" ${x === a ? 'selected' : ''}>${m.label}</option>`).join('')}</select></div>
      <div class="facts">${esc(info)}</div>
      <div class="sec"><div class="label">After this move, the next turn starts at</div>${targetSelect(n.name, 0, 'Start')}<p class="muted small" style="margin:8px 0 0">Or drag from the dot on the right of the node onto another node, or onto Start.</p></div>
      <button class="ghost danger" data-del style="margin-top:14px">Delete move</button>`;
  }
  if (k === 'if') {
    const g = n.parameters.conditions;
    return `<input class="nm" type="text" value="${esc(n.name)}" data-name><div class="label" style="margin-top:10px">IF node · a check, no turn</div><p class="muted small">Looks at the game and sends the turn down true or false. It doesn't use up the turn.</p>
      <div class="sec"><div class="label">True when ${g.conditions.length > 1 ? `<select data-comb><option value="and" ${g.combinator !== 'or' ? 'selected' : ''}>all of these</option><option value="or" ${g.combinator === 'or' ? 'selected' : ''}>any of these</option></select>` : ''}</div>
        ${g.conditions.map((c, i) => condRow(c, i, g.conditions.length > 1)).join('')}
        <button class="add" data-addcond>+ and another condition</button></div>
      <div class="sec route"><span class="yes">true →</span>${targetSelect(n.name, 0)}<span class="no">false →</span>${targetSelect(n.name, 1)}</div>
      <button class="ghost danger" data-del style="margin-top:14px">Delete check</button>`;
  }
  if (k === 'switch') {
    const rules = n.parameters.rules.values;
    return `<input class="nm" type="text" value="${esc(n.name)}" data-name><p class="muted small" style="margin-top:6px">Takes the first case that matches. Doesn't use up the turn.</p>
      ${rules.map((r, i) => `<div class="sec"><div class="row"><input type="text" value="${esc(r.outputKey ?? `Case ${i + 1}`)}" data-key="${i}" style="flex:1">${rules.length > 1 ? `<button class="x" data-delrule="${i}" title="Remove this case">×</button>` : ''}</div>
        ${condRow(r.conditions.conditions[0], 0, false, i)}<div class="route"><span>then →</span>${targetSelect(n.name, i)}</div></div>`).join('')}
      <button class="add" data-addrule style="margin-top:10px">+ add a case</button>
      <div class="sec route"><span>otherwise →</span>${targetSelect(n.name, rules.length)}</div>
      <button class="ghost danger" data-del style="margin-top:14px">Delete check</button>`;
  }
  return `<input class="nm" type="text" value="${esc(n.name)}" data-name><p style="margin-top:8px">This node runs in n8n, not in the game. Export your bot to n8n to use it, or delete it here.</p><button class="ghost danger" data-del>Delete node</button>`;
}
function condRow(c, i, removable, rule = null) {
  const path = fieldOf(c.leftValue) ?? 'distance', f = FIELDS.find((x) => x.path === path) ?? FIELDS[0];
  const ops = OPERATORS[f.type].map(([k, s]) => `<option value="${k}" ${k === c.operator?.operation ? 'selected' : ''}>${s}</option>`).join('');
  const val = f.type === 'boolean' ? '' : f.type === 'string'
    ? `<select class="val" data-val>${['idle', ...ACTIONS].map((a) => `<option ${a === c.rightValue ? 'selected' : ''}>${a}</option>`).join('')}</select>`
    : `<input class="val" type="number" value="${esc(c.rightValue)}" data-val>`;
  return `<div class="row" data-cond="${i}" ${rule != null ? `data-rule="${rule}"` : ''}><select class="field" data-field>${FIELDS.filter((x) => x.path === path || unlocked().field(x.path)).map((x) => `<option ${x.path === path ? 'selected' : ''}>${x.path}</option>`).join('')}</select><select class="op" data-op>${ops}</select>${val}${removable ? `<button class="x" data-delcond title="Remove">×</button>` : ''}</div>`;
}
function wireNode(el, n) {
  const k = kindOf(n), commit = () => { editor.render(); planChanged(); };
  const nm = el.querySelector('[data-name]');
  if (nm) nm.onchange = () => { const old = n.name; if (renameNode(wf, old, nm.value)) { editor.sel = { node: n.name }; commit(); } else nm.value = old; };
  el.querySelector('[data-del]')?.addEventListener('click', () => editor.deleteSelection());
  el.querySelector('[data-move]')?.addEventListener('change', (e) => {
    const old = moveOf(n); setMove(n, e.target.value);
    if (n.name.replace(/\s+\d+$/, '') === moveLabel(old)) { const want = moveLabel(e.target.value); if (!wf.nodes.some((x) => x.name === want)) { renameNode(wf, n.name, want); editor.sel = { node: n.name }; } }
    commit();
  });
  el.querySelectorAll('[data-out]').forEach((s) => s.onchange = () => { connect(wf, n.name, +s.dataset.out, s.value || null); commit(); });
  const condsOf = (row) => (row.dataset.rule != null ? n.parameters.rules.values[+row.dataset.rule].conditions.conditions : n.parameters.conditions.conditions);
  el.querySelectorAll('[data-cond]').forEach((row) => {
    const list = condsOf(row), i = +row.dataset.cond, c = list[i];
    row.querySelector('[data-field]').onchange = (e) => { const f = FIELDS.find((x) => x.path === e.target.value); const d = { number: ['lte', 1], boolean: ['true', ''], string: ['equals', 'energy-shield'] }[f.type]; list[i] = { ...condition(f.path, d[0], d[1]), id: c.id }; commit(); };
    row.querySelector('[data-op]').onchange = (e) => { c.operator.operation = e.target.value; commit(); };
    const v = row.querySelector('[data-val]');
    if (v) v.onchange = () => { c.rightValue = v.type === 'number' ? Number(v.value) : v.value; commit(); };
    row.querySelector('[data-delcond]')?.addEventListener('click', () => { list.splice(i, 1); commit(); });
  });
  el.querySelector('[data-comb]')?.addEventListener('change', (e) => { n.parameters.conditions.combinator = e.target.value; commit(); });
  el.querySelector('[data-addcond]')?.addEventListener('click', () => { n.parameters.conditions.conditions.push(condition('you.energy', 'gte', 25)); commit(); });
  if (k === 'switch') {
    const rules = n.parameters.rules.values;
    el.querySelectorAll('[data-key]').forEach((inp) => inp.onchange = () => { rules[+inp.dataset.key].outputKey = inp.value; commit(); });
    el.querySelector('[data-addrule]').onclick = () => {
      // the new case goes before "otherwise", so the otherwise arrow moves along one
      const c = wf.connections[n.name]; rules.push({ ...switchRule(rules.length + 1), outputKey: `Case ${rules.length + 1}` });
      if (c?.main) c.main.splice(rules.length - 1, 0, []);
      commit();
    };
    el.querySelectorAll('[data-delrule]').forEach((b) => b.onclick = () => { const i = +b.dataset.delrule; rules.splice(i, 1); wf.connections[n.name]?.main?.splice(i, 1); commit(); });
  }
}

// ---------- after a fight: what happened, pointed at your plan ----------
function findingsFor(r) {
  const out = [];
  const mine = r.turns.map((t) => t.bots[0]);
  const moveNodeOf = (b) => (b.nodesRun ?? []).filter((nm) => kindOf(wf.nodes.find((x) => x.name === nm) ?? {}) === 'set').at(-1) ?? null;
  const checkBefore = (b, nm) => { const p = b.nodesRun ?? [], i = p.lastIndexOf(nm); return i > 0 && ['if', 'switch'].includes(kindOf(wf.nodes.find((x) => x.name === p[i - 1]) ?? {})) ? p[i - 1] : null; };
  const group = (pred) => {
    const m = new Map();
    r.turns.forEach((t, k) => { const b = t.bots[0]; if (!pred(b)) return; const nm = moveNodeOf(b) ?? b.requested ?? b.action; const e = m.get(nm) ?? { n: 0, dist: [], b, turns: [] }; e.n++; const st = k === 0 ? r.start : r.turns[k - 1].bots.map((x) => x.after); e.dist.push(Math.abs(st[0].position - st[1].position)); e.turns.push(t.turn); m.set(nm, e); });
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n);
  };
  const range = (d) => { const lo = Math.min(...d), hi = Math.max(...d); return lo === hi ? `${lo}` : `${lo} to ${hi}`; };
  for (const [nm, e] of group((b) => b.note === 'not-enough-energy')) {
    out.push({ n: e.n, node: wf.nodes.some((x) => x.name === nm) ? nm : null, text: `<b>${esc(nm)}</b> needed ${cost(moveOf(wf.nodes.find((x) => x.name === nm) ?? {}) ?? e.b.requested) ?? 'more'} energy ${plural(e.n, 'time')} when you didn't have it, so your bot stood still.`, fix: { name: 'Low on energy?', field: 'you.energy', op: 'lt', value: cost(e.b.requested) ?? 15, move: 'recharge' }, go: 'Add a check on your energy before it' });
  }
  for (const [nm, e] of group((b) => b.attack === 'out-of-range' || b.attack === 'too-close')) {
    const chk = checkBefore(e.b, nm), a = e.b.action, rr = CONFIG.rules.actions[a] ?? {};
    out.push({ n: e.n, node: chk ?? nm, text: `<b>${esc(nm)}</b> missed ${plural(e.n, 'time')}, at distance ${range(e.dist)}. ${esc(moveLabel(a))} only hits ${rr.minRange ? `${rr.minRange} to ${rr.range}` : `up to ${rr.range}`} away.`, go: chk ? `Change the number in ${chk}` : `Put a distance check before ${nm}` });
  }
  for (const [nm, e] of group((b) => b.attack === 'blocked')) {
    out.push({ n: e.n, node: nm, text: `<b>${esc(nm)}</b> hit a shield ${plural(e.n, 'time')} and did nothing. ${esc(enemy.name === r.names[1] ? enemy.name : 'They')} had a shield up that stops ${esc(CONFIG.rules.actions[e.b.action]?.weapon ?? 'it')}.`, go: `Swap ${nm} for another weapon` });
  }
  const noMove = new Map();
  for (const b of mine) if (b.note === 'no-move') { const chk = (b.nodesRun ?? []).filter((nm) => ['if', 'switch'].includes(kindOf(wf.nodes.find((x) => x.name === nm) ?? {}))).at(-1) ?? null; const e = noMove.get(chk) ?? { n: 0, why: b.error }; e.n++; noMove.set(chk, e); }
  for (const [chk, e] of noMove) out.push({ n: e.n + 1000, node: chk, text: `Your bot had no move on ${plural(e.n, 'turn')}: ${esc(e.why)}`, go: chk ? `Connect ${chk} to a move` : 'Connect every path to a move' });
  const burned = mine.reduce((s, b) => s + (b.burnTaken || 0), 0);
  if (burned >= 12) out.push({ n: burned / 6, text: `You burned for <b>${burned}</b> damage. A heat shield puts the fire out.`, fix: { name: 'Am I burning?', field: 'you.burning', op: 'gt', value: 0, move: 'heat-shield' }, go: 'Add “Am I burning? → Heat shield”' });
  const stuck = mine.filter((b) => b.frozen && (b.action === 'advance' || b.action === 'retreat')).length;
  if (stuck >= 2) out.push({ n: stuck, text: `You tried to move while frozen ${plural(stuck, 'time')}. Frozen bots can still attack.`, fix: { name: 'Frozen?', field: 'you.frozen', op: 'true', value: '', move: 'laser' }, go: 'Add “Frozen? → Laser”' });
  const axeIn = r.turns.filter((t) => t.bots[1].action === 'axe' && t.bots[1].attack === 'hit').length;
  if (axeIn >= 3 && r.winner !== 0) out.push({ n: axeIn, text: `Their axe hit you ${plural(axeIn, 'time')} for ${r.turns.filter((t) => t.bots[1].action === 'axe').reduce((s2, t) => s2 + t.bots[1].damageDealt, 0)} damage. Keep out of reach: the scouting report below has a plan for that.`, go: null });
  if (!r.turns.some((t) => t.bots[0].damageDealt > 0)) out.push({ n: 99, text: 'Your bot never landed a hit. Does your plan reach a weapon?', go: null });
  const u = unlocked();
  for (const f of out) if (f.fix && !(u.move(f.fix.move) && u.field(f.fix.field))) { delete f.fix; f.go = null; }
  return out.sort((a, b) => b.n - a.n).slice(0, 3);
}
function debriefHtml() {
  const r = debrief.replay, won = r.winner === 0, draw = r.winner === 'draw';
  const mine = r.turns.map((t) => t.bots[0]), theirs = r.turns.map((t) => t.bots[1]);
  const dealt = mine.reduce((s, b) => s + b.damageDealt, 0), taken = theirs.reduce((s, b) => s + b.damageDealt, 0) + mine.reduce((s, b) => s + (b.burnTaken || 0), 0);
  const prevName = debrief.opponent.name;
  const next = debrief.next;
  const list = debrief.findings.length ? debrief.findings.map((f, i) => `<button class="finding" data-f="${i}">${f.text}${f.go ? `<span class="go">${f.fix ? '+ ' : '→ '}${esc(f.go)}</span>` : ''}</button>`).join('') : `<div class="finding good">${won ? 'Clean fight: no wasted turns.' : 'No obvious mistakes. Try the scouting tip below.'}</div>`;
  return `<div class="result-head"><h2 class="${won ? 'win' : ''}">${draw ? 'Draw' : won ? 'You won' : 'You lost'}</h2>
    <div class="muted small">${draw ? 'Nobody came out ahead' : won ? `You beat ${esc(prevName)}` : `${esc(prevName)} beat you`} ${r.endReason === 'knockout' ? 'by knockout' : 'on HP'} on turn ${r.turns.length}</div></div>
    <div class="stats"><div><b>${dealt}</b><span>damage dealt</span></div><div><b>${taken}</b><span>damage taken</span></div><div><b>${mine.filter((b) => b.note).length}</b><span>wasted turns</span></div></div>
    <div class="sec"><div class="label">${source === 'canvas' ? 'What to change in your plan' : 'What happened'}</div>${list}</div>
    <div class="btn-row">
      <button class="btn" data-ready>${won && next ? `Ready: fight ${esc(next.name)} ▸` : `Fight ${esc(prevName)} again ▸`}</button>
      <button class="ghost" data-replay>Watch replay</button>
    </div>
    ${won && next ? `<div class="muted small" style="margin-top:8px">${esc(next.name)} is up next. <button class="link" data-again>Fight ${esc(prevName)} again</button> or pick from the menu at the top.</div>` : ''}`;
}
function wireDebrief(el) {
  if (!debrief) return;
  el.querySelectorAll('[data-f]').forEach((b) => b.onclick = () => {
    const f = debrief.findings[+b.dataset.f];
    if (f.fix && source === 'canvas') {
      const r = insertCheck(wf, f.fix);
      if (r) { editor.setWorkflow(wf); planChanged(); requestAnimationFrame(() => editor.fit()); flagged = r.check; editor.highlight({ path: [r.check, r.move] }); b.disabled = true; b.querySelector('.go').textContent = `Added ${r.check} → ${r.move}. Try a turn to see it.`; return; }
    }
    if (f.node && editor.node(f.node)) {
      flagged = f.node;
      editor.highlight({ path: [f.node], move: null });
      editor.el.querySelector(`[data-node="${CSS.escape(f.node)}"]`)?.classList.add('flag');
      editor.sel = { node: f.node }; tab = 'node'; editor.render(); editor.el.querySelector(`[data-node="${CSS.escape(f.node)}"]`)?.classList.add('flag');
      renderInspector();
    }
  });
  el.querySelector('[data-ready]')?.addEventListener('click', ready);
  el.querySelector('[data-replay]')?.addEventListener('click', () => enterFight(debrief.replay));
  el.querySelector('[data-again]')?.addEventListener('click', () => { selectEnemy(debrief.opponent.id); ready(); });
}

// ---------- where the bot comes from ----------
function setSource(s) {
  source = s; store.set('source', s);
  document.body.classList.remove('src-canvas', 'src-webhook', 'src-builtin');
  document.body.classList.add('src-' + s);
  renderAlt(); renderInspector();
  if (s === 'canvas' && editor) requestAnimationFrame(() => editor.fit());
}
let altGraph = null;
async function renderAlt() {
  const el = $('alt');
  if (source === 'builtin') {
    const cur = store.get('builtin', 'brawler');
    el.innerHTML = `<h2>A built-in bot</h2><p>Watch a ready-made strategy fight, to see what's possible. These are written in JavaScript, the way you'd write them in an n8n Code node.</p>
      <div class="row"><select id="builtinSel">${CONFIG.builtins.map((b) => `<option ${b === cur ? 'selected' : ''}>${b}</option>`).join('')}</select></div>`;
    $('builtinSel').onchange = (e) => store.set('builtin', e.target.value);
    return;
  }
  if (source !== 'webhook') return;
  const url = store.get('webhook', '');
  el.innerHTML = `<h2>Your bot runs in n8n</h2>
    <p>Your bot is an n8n workflow: an Arena Trigger webhook that answers with a move. Each turn the arena sends it the game and fights with whatever it answers. Paste the <b>production</b> webhook URL of an active workflow.</p>
    <div class="row"><input id="hookUrl" placeholder="http://localhost:5678/webhook/battle-bot" value="${esc(url)}" spellcheck="false"><button class="ghost" id="testHook">Test</button>
      ${CONFIG.n8n.highlighting ? '<button class="ghost" id="starterHook">Create a starter bot in n8n</button>' : ''}</div>
    <div class="status" id="hookStatus"></div>
    <div class="frame" id="hookFrame"><div class="muted small" style="padding:16px">${CONFIG.n8n.highlighting ? 'Your workflow shows here once the URL is set.' : 'Connect the arena to the n8n API (N8N_API_URL and N8N_API_KEY) to see and edit your workflow here.'}</div></div>`;
  $('hookUrl').onchange = () => { store.set('webhook', $('hookUrl').value.trim()); showHook(); };
  $('testHook').onclick = testHook;
  if ($('starterHook')) $('starterHook').onclick = async () => {
    $('hookStatus').innerHTML = 'Creating the starter workflow in n8n…';
    const res = await fetch('api/bot/starter', { method: 'POST' }); const d = await res.json();
    if (!res.ok) { $('hookStatus').innerHTML = `<span class="bad">${esc(d.error)}</span>`; return; }
    $('hookUrl').value = d.webhookUrl; store.set('webhook', d.webhookUrl); showHook(); testHook();
  };
  if (url) showHook();
}
async function testHook() {
  const url = $('hookUrl').value.trim(); store.set('webhook', url);
  $('hookStatus').innerHTML = 'Sending your bot a test turn…';
  const res = await fetch('api/bot/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ webhookUrl: url, distance: 3 }) });
  const d = await res.json();
  $('hookStatus').innerHTML = d.ok ? `<span class="ok">Your bot answered <code>${esc(d.action)}</code> at distance ${d.distance}, in ${d.ms} ms.</span>` : `<span class="bad">${esc(d.error)}</span>`;
}
async function showHook() {
  const url = store.get('webhook', ''); if (!url || !CONFIG.n8n.highlighting) return;
  const [bot, embed] = await Promise.all([fetch('api/bot?webhookUrl=' + encodeURIComponent(url)).then((r) => r.json()), fetch('api/n8n/embed?origin=' + encodeURIComponent(location.origin)).then((r) => r.json())]);
  const box = $('hookFrame'); if (!box) return;
  if (!bot.ok) { box.innerHTML = `<div class="muted small" style="padding:16px">${esc(bot.reason)}</div>`; return; }
  if (embed.embeddable) { box.innerHTML = `<iframe src="${esc(bot.workflow.editorUrl)}" title="Your workflow in n8n"></iframe>`; return; }
  box.innerHTML = `<div class="canvas" id="hookGraph"></div><a class="ghost" style="position:absolute;right:10px;bottom:10px;text-decoration:none" href="${esc(bot.workflow.editorUrl)}" target="_blank" rel="noopener">Open in n8n ↗</a>`;
  altGraph = new PlanEditor($('hookGraph'), { readonly: true });
  altGraph.setWorkflow(graphToWorkflow(bot.workflow), { fit: true });
}

// ---------- export ----------
function showExport() {
  const json = JSON.stringify(exportForN8n(wf), null, 2);
  $('modalCard').innerHTML = `<h2>Take your bot to n8n</h2>
    <p>Your plan becomes an n8n workflow: Arena Trigger → <b>Run my plan</b> (a Code node that carries your plan and remembers where it is between turns) → Send action. From there you can add anything n8n can do, like an AI Agent.</p>
    <ol><li>Copy the workflow, then paste it onto an empty n8n canvas (Ctrl+V).</li><li>Publish it (make it active).</li><li>Back here, choose <b>runs in n8n</b> next to the bot's name and paste its production webhook URL.</li></ol>
    <div class="btn-row"><button class="btn" id="copyJson">Copy workflow</button><button class="ghost" id="dlJson">Download .json</button><button class="ghost" id="closeModal">Close</button></div>`;
  $('modal').hidden = false;
  $('copyJson').onclick = async () => { try { await navigator.clipboard.writeText(json); $('copyJson').textContent = 'Copied'; } catch { $('copyJson').textContent = 'Copy failed: use Download'; } };
  $('dlJson').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' })); a.download = `${(wf.name || 'battle-bot').replace(/[^\w -]/g, '').trim() || 'battle-bot'}.json`; a.click(); };
  $('closeModal').onclick = () => ($('modal').hidden = true);
}
$('modal').onclick = (e) => { if (e.target === $('modal')) $('modal').hidden = true; };

// ---------- ready: run the match ----------
async function ready() {
  const body = { enemy: enemy.id };
  if (source === 'canvas') body.workflow = wf;
  else if (source === 'webhook') { const url = store.get('webhook', ''); if (!url) { renderAlt(); $('hookStatus') && ($('hookStatus').innerHTML = '<span class="bad">Paste your workflow\u2019s production webhook URL first.</span>'); return; } body.webhookUrl = url; body.playerName = wf.name; }
  else body.builtin = store.get('builtin', 'brawler');
  const btn = $('readyBtn'); btn.disabled = true; btn.textContent = 'Simulating the fight…';
  try {
    const data = await api.match(body);
    if (source === 'canvas') { lastFight = { enemy: enemy.id, seed: data.seed, replay: data }; rerun = null; }
    enterFight(data);
  } catch (e) {
    flagged = null; debrief = null;
    $('inspector').insertAdjacentHTML('afterbegin', `<div class="finding" style="cursor:default">${esc(e.message)}</div>`);
  } finally { btn.disabled = false; btn.textContent = readyLabel(); }
}

// =====================================================================================================
// The fight screen
// =====================================================================================================
const LANE = 10;
let replay = null, frame = 0, playing = false, timer = null, speed = store.get('speed', 1), fightWf = null, finished = false;
let view = store.get('view', '3d'), arena = null, arenaLoading = null, arenaMod = null, soundOn = store.get('sound', true);
const scarsAt = (k) => (arenaMod && replay ? arenaMod.scarsFrom(replay.turns, k) : undefined);
const is3d = () => view === '3d' && arena;
const LABEL = { advance: 'ADVANCE', retreat: 'RETREAT', recharge: 'RECHARGE', idle: '\u2026', axe: 'AXE', flame: 'FLAMETHROWER', frost: 'FROST', laser: 'LASER', rocket: 'ROCKET', 'energy-shield': 'ENERGY SHIELD', 'heat-shield': 'HEAT SHIELD', 'kinetic-shield': 'KINETIC SHIELD' };
const NOTE = { 'not-enough-energy': 'NO ENERGY', 'invalid-action': 'INVALID', 'no-response': 'NO REPLY', 'no-move': 'NO MOVE' };
const TURN_MS = () => (is3d() ? 1900 : 1250);

function enterFight(r, { fromLink = false } = {}) {
  replay = r; frame = 0; finished = false;
  music?.stop(0.7); // the menu music gives way to the crowd and the bell
  document.body.classList.remove('is-build', 'finale'); document.body.classList.add('is-fight');
  if (r.id && !r.unsaved) history.replaceState(null, '', new URL('r/' + r.id, document.baseURI).pathname);
  $('share').hidden = !r.id || !!r.unsaved;
  const opp = CONFIG.enemies.find((e) => e.id === r.meta?.enemy);
  $('fightTitle').innerHTML = `<b style="color:var(--p1);font-weight:500">${esc(r.names[0])}</b> <span class="muted">vs</span> <b style="color:var(--p2);font-weight:500">${esc(r.names[1])}</b>`;
  // the plan on the left: your canvas plan as you built it, or the graph the replay carries
  fightWf = r.meta?.mode === 'canvas' && !fromLink ? clone(wf) : r.workflow ? graphToWorkflow(r.workflow) : null;
  $('fightGraph').hidden = !fightWf;
  if (fightWf) fightGraph.setWorkflow(fightWf, { fit: true });
  $('scrub').max = r.turns.length; $('scrub').value = 0;
  renderLog();
  setView(view);
  // wait for the 3D arena (loaded on the first fight) so the ring walk always plays
  Promise.resolve(view === '3d' ? ensureArena() : null).then(() => requestAnimationFrame(() => { arena?.setLook(1, r.meta?.enemy); setView(view); fightWf && fightGraph.fit(); showFrame(0, false); play(); }));
}

function exitFight({ result = false } = {}) {
  pause();
  document.body.classList.remove('is-fight', 'finale'); document.body.classList.add('is-build');
  history.replaceState(null, '', new URL('./', document.baseURI).pathname);
  if (arena) arena.setActive(false);
  music?.play();
  if (result && replay) { afterFight(replay); drawer(true); } // on a phone the debrief opens in the drawer
  requestAnimationFrame(() => editor.fit());
}

function afterFight(r) {
  const opp = CONFIG.enemies.find((e) => e.id === r.meta?.enemy) ?? enemy;
  const won = r.winner === 0;
  if (won) { beaten.add(opp.id); store.set('beaten', [...beaten]); }
  const next = won ? nextEnemyAfter(opp.id) : null;
  debrief = { replay: r, findings: r.meta?.mode === 'canvas' ? findingsFor(r) : textFindings(r), opponent: opp, next };
  // the next opponent is chosen for you; the menu at the top lets you pick another
  if (next) selectEnemy(next.id, { quiet: true }); else selectEnemy(opp.id, { quiet: true });
  tab = 'debrief'; editor.sel = null; flagged = null;
  renderOppMenu(); renderRerun(); renderInspector(); renderTry();
  if (!store.get('coached', false)) {
    $('coach').hidden = false;
    $('coach').innerHTML = phone.matches ? `<span>Tap a node to change it. The tips are under <b>Last fight</b>. Then <b>Fight</b>.</span><button class="link" id="coachOk">Got it</button>` : `<span>This is your bot. Click any node to change it, or use the tips on the right. Then press <b>Ready</b>.</span><button class="link" id="coachOk">Got it</button>`;
    $('coachOk').onclick = () => { $('coach').hidden = true; store.set('coached', true); };
  }
}
function textFindings(r) {
  const mine = r.turns.map((t) => t.bots[0]), out = [];
  const broke = mine.filter((b) => b.note === 'not-enough-energy').length;
  if (broke) out.push({ n: broke, text: `${plural(broke, 'time')} your bot asked for a move it couldn't afford and stood still. Check <code>you.energy</code> first.` });
  const silent = mine.filter((b) => b.note === 'no-response' || b.note === 'invalid-action').length;
  if (silent) out.push({ n: silent, text: `Your webhook didn't answer with a valid move on ${plural(silent, 'turn')}.` });
  const missed = mine.filter((b) => b.attack === 'out-of-range').length;
  if (missed >= 2) out.push({ n: missed, text: `${missed} attacks were out of range. Check <code>distance</code> before you fire.` });
  const blocked = mine.filter((b) => b.attack === 'blocked').length;
  if (blocked >= 2) out.push({ n: blocked, text: `${blocked} attacks hit a shield that stops them. Check <code>enemy.lastAction</code> and switch weapons.` });
  return out.slice(0, 3);
}

// ---------- playback ----------
function stateAt(k) { return k === 0 ? replay.start : replay.turns[k - 1].bots.map((b) => b.after); }
function play() {
  if (!replay) return;
  if (frame >= replay.turns.length) showFrame(0, false);
  playing = true; $('play').textContent = 'Pause';
  if (frame === 0 && is3d()) { renderHud(replay.start); timer = setTimeout(tick, arena.playIntro(replay.start, speed)); return; }
  tick();
}
function pause() { playing = false; clearTimeout(timer); $('play').textContent = 'Play'; }
function tick() {
  if (!playing) return;
  if (frame >= replay.turns.length) { pause(); return; }
  showFrame(frame + 1, true);
  timer = setTimeout(tick, TURN_MS() / speed);
}
function showFrame(k, animate) {
  frame = k; $('scrub').value = k; $('turnN').textContent = k; $('wfTurn').textContent = `turn ${k}`;
  if (!replay) return;
  const st = stateAt(k), ev = k > 0 ? replay.turns[k - 1] : null, last = k === replay.turns.length;
  const ko = last && ev && ev.bots.some((b) => b.after.hp <= 0);
  // the final blow: the plan slides away and the knockout gets the whole screen
  document.body.classList.toggle('finale', !!(ko && animate));
  if (is3d()) {
    if (animate && ev) { arena.playTurn(ev, speed); setTimeout(() => renderHud(st), 1300 / speed); }
    else { if (k === 0) arena.setState(replay.start); arena.setState(st, scarsAt(k)); renderHud(st); }
  } else if (animate && ev) animateTurn(ev, st);
  else {
    renderHud(st); placeBots(st);
    [0, 1].forEach((i) => { $('call' + i).classList.remove('show'); $('bot' + i).classList.remove('ko'); });
    if (ev) showCallouts(ev);
    if (last) markKo(st);
  }
  highlightPlan(ev, k);
  highlightLog(k);
  if (last && animate && !finished) {
    finished = true;
    const done = () => { if (document.body.classList.contains('is-fight')) exitFight({ result: true }); };
    // a 3D knockout plays FINAL BLOW and its own ending: wait for the arena to say it's over (at most 20 s)
    if (is3d() && ko) { const t0 = performance.now(); const wait = () => { if (!document.body.classList.contains('is-fight')) return; if (arena.finaleDone() || performance.now() - t0 > 45000) setTimeout(done, 600); else setTimeout(wait, 200); }; setTimeout(wait, 1500); }
    else setTimeout(done, (is3d() ? 2600 : 2200) / speed);
  }
}
function highlightPlan(ev, k) {
  const b = ev?.bots[0];
  if (fightWf) {
    const path = b?.nodesRun ?? [];
    const move = path.filter((n) => kindOf(fightWf.nodes.find((x) => x.name === n) ?? {}) === 'set').at(-1) ?? null;
    fightGraph.highlight({ path, move, error: !!b?.note });
  }
  if (!b) { $('thisTurn').innerHTML = `<div class="k">Each turn</div>The arena sends your bot the game, and your bot answers with one move. Watch your plan light up here.`; return; }
  const st = k === 1 ? replay.start : replay.turns[k - 2].bots.map((x) => x.after);
  const d = Math.abs(st[0].position - st[1].position);
  const route = (b.nodesRun ?? []).filter((n) => !/^(start|arena trigger|send action)$/i.test(n));
  const res = b.note ? `<span class="note">${NOTE[b.note]}${b.note === 'not-enough-energy' ? `: needed ${cost(b.requested)}, had ${st[0].energy}` : b.note === 'no-move' && b.error ? `: ${esc(b.error)}` : ''}</span>`
    : b.attack === 'hit' ? `hit for ${b.damageDealt}` : b.attack === 'halved' ? `hit for ${b.damageDealt} (halved)` : b.attack === 'blocked' ? '<span class="note">blocked by a shield</span>' : b.attack === 'out-of-range' ? '<span class="note">missed: out of range</span>' : b.attack === 'too-close' ? '<span class="note">too close to fire</span>' : '';
  $('thisTurn').innerHTML = `<div class="k">Arena sent</div><code>distance ${d}</code> · <code>you.energy ${st[0].energy}</code> · <code>enemy.hp ${st[1].hp}</code>
    <div class="k" style="margin-top:6px">Your bot answered</div>${route.length ? esc(route.join(' → ')) + ' → ' : ''}<span class="ans">${esc(b.requested ?? 'no move')}</span> ${res ? '· ' + res : ''}`;
}
function renderHud(st) {
  st.forEach((s, i) => {
    const max = s.maxHp ?? replay?.start[i].maxHp ?? 100, hp = Math.max(0, s.hp / max * 100);
    $('hud' + i).innerHTML = `<div class="name">${i === 1 ? `<small>${s.hp}/${max} HP</small>` : ''}<span style="color:${i ? 'var(--p2)' : 'var(--p1)'}">${esc(replay?.names[i] ?? '')}</span>${i === 0 ? `<small>${s.hp}/${max} HP</small>` : ''}</div>
      <div class="bar hp"><div class="fill ${hp < 30 ? 'low' : ''}" style="width:${hp}%"></div></div><div class="bar en"><div class="fill" style="width:${s.energy}%"></div></div><div class="bar-label">${s.energy} energy</div>`;
  });
}
function describe(b) {
  let s = b.note ? `<span class="note">${b.requested ?? '?'}: ${NOTE[b.note]}</span>` : b.action;
  if (b.attack === 'hit' || b.attack === 'halved') s += ` <span class="ok">-${b.damageDealt}</span>`;
  if (b.attack === 'blocked') s += ' <span class="dim">blocked</span>';
  if (b.attack === 'out-of-range') s += ' <span class="dim">miss</span>';
  if (b.burnTaken) s += ` <span class="note">burn -${b.burnTaken}</span>`;
  return s;
}
function renderLog() {
  $('log').innerHTML = replay.turns.map((t) => `<div class="ln" data-k="${t.turn}"><span class="t">T${t.turn}</span><span class="a1">${describe(t.bots[0])}</span><span class="a2">${describe(t.bots[1])}</span></div>`).join('');
  $('log').querySelectorAll('.ln').forEach((l) => l.onclick = () => { pause(); showFrame(+l.dataset.k, false); });
}
function highlightLog(k) {
  $('log').querySelectorAll('.ln').forEach((l) => l.classList.toggle('cur', +l.dataset.k === k));
  $('log').querySelector('.ln.cur')?.scrollIntoView({ block: 'nearest' });
}

// ---------- 3D arena, loaded on demand ----------
function ensureArena() {
  if (arena || arenaLoading) return arenaLoading;
  arenaLoading = import('./arena3d.js').then((m) => {
    $('stage3d').innerHTML = '';
    window.__noBloom = store.get('lite', false);
    arenaMod = m; arena = new m.Arena3D($('stage3d')); wireFinisher(arena); arena.haptics = COARSE; arena.setSound(soundOn); arena.koOverride = store.get('koTest', ''); arena.sfx.setVolume(store.get('sfxVol', 100) / 100);
    arena.setActive(document.body.classList.contains('is-fight') && view === '3d');
    if (replay) { arena.setState(replay.start); arena.setState(stateAt(frame), scarsAt(frame)); }
    return arena;
  }).catch((err) => { console.error(err); $('stage3d').innerHTML = '<div class="loading">The 3D arena couldn\u2019t load (it needs WebGL and the Three.js CDN). Showing 2D.</div>'; setView('2d'); });
  return arenaLoading;
}
function setView(v) {
  view = v; store.set('view', v);
  $('arena').classList.toggle('mode3d', v === '3d');
  $('view').textContent = v === '3d' ? '2D' : '3D';
  if (v === '3d') ensureArena();
  if (arena) arena.setActive(v === '3d' && document.body.classList.contains('is-fight'));
}

// ---------- 2D lane ----------
function robotSvg(color, accent) {
  return `<svg viewBox="0 0 92 120"><ellipse cx="46" cy="116" rx="30" ry="4" fill="rgba(0,0,0,0.45)"/><rect x="22" y="92" width="16" height="22" rx="4" fill="#2a2638" stroke="${color}" stroke-width="2"/><rect x="54" y="92" width="16" height="22" rx="4" fill="#2a2638" stroke="${color}" stroke-width="2"/><rect x="14" y="48" width="64" height="48" rx="12" fill="#231f31" stroke="${color}" stroke-width="2.5"/><circle cx="46" cy="72" r="8" fill="none" stroke="${accent}" stroke-width="2.5"/><circle cx="46" cy="72" r="3" fill="${accent}"/><rect x="72" y="58" width="22" height="10" rx="4" fill="${color}"/><rect x="88" y="60" width="8" height="6" rx="2" fill="${accent}"/><rect x="24" y="12" width="44" height="34" rx="10" fill="#231f31" stroke="${color}" stroke-width="2.5"/><rect x="34" y="22" width="30" height="12" rx="6" fill="${accent}" opacity="0.9"/><circle cx="56" cy="28" r="3" fill="#fff"/><line x1="46" y1="12" x2="46" y2="2" stroke="${color}" stroke-width="2.5"/><circle cx="46" cy="2" r="3.5" fill="${accent}"/></svg>`;
}
function initArena2d() {
  $('bot0').innerHTML = robotSvg('#fd8925', '#ffb552'); $('bot1').innerHTML = robotSvg('#a06ff6', '#eb4b72');
  $('lane').innerHTML = Array.from({ length: LANE }, (_, i) => `<div data-i="${i}"></div>`).join('');
}
const xPct = (pos) => `calc(22px + (100% - 44px) * ${(pos + 0.5) / LANE})`;
function placeBots(st) { st.forEach((s, i) => { $('bot' + i).style.left = xPct(s.position); $('call' + i).style.left = xPct(s.position); }); }
function showCallouts(ev) { ev.bots.forEach((b, i) => { const c = $('call' + i); c.textContent = b.note ? NOTE[b.note] ?? b.note : LABEL[b.action]; c.className = `callout p${i + 1} show ${b.note ? 'warn' : ''}`; }); }
function markKo(st) { st.forEach((s, i) => $('bot' + i).classList.toggle('ko', s.hp <= 0)); }
function animateTurn(ev, st) {
  const D = (ms) => ms / speed;
  showCallouts(ev);
  setTimeout(() => placeBots(st), D(250));
  setTimeout(() => ev.bots.forEach((b, i) => fx(b, i, st)), D(620));
  setTimeout(() => { renderHud(st); markKo(st); }, D(900));
}
function fx(b, i, st) {
  const svg = $('fx'), W = svg.clientWidth, H = svg.clientHeight; svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const px = (pos) => 22 + (W - 44) * (pos + 0.5) / LANE, me = st[i].position, them = st[1 - i].position, dir = them > me ? 1 : -1;
  const color = i ? '#a06ff6' : '#fd8925', y = H - 114;
  const add = (html, ms = 600) => { const g = document.createElementNS('http://www.w3.org/2000/svg', 'g'); g.innerHTML = html; svg.appendChild(g); setTimeout(() => g.remove(), ms / speed); };
  const SH = { 'energy-shield': ['rgba(7,122,199,0.14)', '#4c9dff'], 'heat-shield': ['rgba(255,106,26,0.14)', '#ff8a3a'], 'kinetic-shield': ['rgba(200,210,225,0.18)', '#c9d2e0'] }[b.action];
  if (SH) add(`<ellipse cx="${px(me)}" cy="${H - 110}" rx="58" ry="72" fill="${SH[0]}" stroke="${SH[1]}" stroke-width="3"/>`, 900);
  const x2 = b.attack === 'out-of-range' ? px(me) + dir * 140 : b.attack === 'blocked' ? px(them) - dir * 56 : px(them);
  if (['laser', 'frost', 'flame', 'rocket', 'axe'].includes(b.action) && b.attack !== 'too-close') {
    const c = { laser: color, frost: '#9fe6ff', flame: '#ff7a2a', rocket: '#ffb070', axe: color }[b.action];
    add(`<line x1="${px(me) + dir * 46}" y1="${y}" x2="${x2}" y2="${y}" stroke="${c}" stroke-width="${b.action === 'flame' ? 14 : 5}" stroke-linecap="round" style="filter:drop-shadow(0 0 8px ${c})"/>`, 500);
  }
  if (b.attack === 'hit' || b.attack === 'halved') { const bot = $('bot' + (1 - i)); bot.classList.remove('hit'); void bot.offsetWidth; bot.classList.add('hit'); floatText(px(them), `-${b.damageDealt}`, '#ff5873'); }
  if (b.attack === 'blocked') floatText(px(them), 'BLOCKED', '#4c9dff', true);
  if (b.attack === 'out-of-range') floatText(px(me) + dir * 60, 'MISS', 'rgba(255,255,255,0.6)', true);
}
function floatText(x, text, color, small) {
  const el = document.createElement('div'); el.className = 'float' + (small ? ' small' : '');
  el.style.cssText = `left:${x}px; bottom:180px; color:${color}; animation-duration:${1.1 / speed}s`; el.textContent = text;
  $('stage').appendChild(el); setTimeout(() => el.remove(), 1100 / speed);
}

// ---------- wire up ----------
$('readyBtn').onclick = ready;
$('exportBtn').onclick = showExport;
$('drawerBtn').onclick = () => drawer(!document.body.classList.contains('drawer'));
$('drawerClose').onclick = () => drawer(false);
$('source').onchange = (e) => setSource(e.target.value);
$('botName').onchange = () => { wf.name = $('botName').value.trim() || 'My battle bot'; planChanged(); };
$('exampleBtn').onclick = () => replacePlan(examplePlan(wf.name));
$('clearBtn').onclick = () => replacePlan(startPlan(wf.name));
$('fitBtn').onclick = () => editor.fit();
$('undoBtn').onclick = undo;
$('backBtn').onclick = () => exitFight({ result: finished });
$('skipBtn').onclick = () => { pause(); finished = true; showFrame(replay.turns.length, false); exitFight({ result: true }); };
$('play').onclick = () => (playing ? pause() : play());
$('prev').onclick = () => { pause(); showFrame(Math.max(0, frame - 1), false); };
$('next').onclick = () => { pause(); if (frame < replay.turns.length) showFrame(frame + 1, true); };
$('scrub').oninput = (e) => { pause(); showFrame(+e.target.value, false); };
$('speed').onclick = () => { speed = speed === 1 ? 2 : speed === 2 ? 4 : 1; $('speed').textContent = speed + 'x'; };
$('speed').textContent = speed + 'x';
$('view').onclick = () => { setView(view === '3d' ? '2d' : '3d'); showFrame(frame, false); };
$('share').onclick = async () => { const url = new URL('r/' + replay.id, document.baseURI).href; try { await navigator.clipboard.writeText(url); $('share').textContent = 'Copied'; } catch { $('share').textContent = url; } setTimeout(() => ($('share').textContent = 'Share'), 2000); };
// sound: the arena's effects and crowd, and the menu music, behind one switch (in the header and the playback bar)
let music = null;
const showSound = () => { for (const id of ['sound', 'soundTop']) $(id).textContent = soundOn ? 'Sound on' : 'Sound off'; };
showSound();
// testing: pick which knockout plays, whatever weapon lands it
// testing: always play one ending (Settings); normally you pick it on screen when you win
const setKoTest = (v) => { store.set('koTest', v); $('koTest').value = v; if (arena) arena.koOverride = v; };
setKoTest(store.get('koTest', ''));
$('koTest').onchange = (e) => setKoTest(e.target.value);
const toggleSound = () => { soundOn = !soundOn; store.set('sound', soundOn); showSound(); if (arena) { arena.setSound(soundOn); arena.sfx.unlock(); } music?.setEnabled(soundOn); renderSettings(); };
$('sound').onclick = toggleSound; $('soundTop').onclick = toggleSound;
// browsers only allow sound after a click or key press: the first one unlocks it and starts the menu music
for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, () => {
  unlockAudio(); arena?.sfx.unlock();
  if (!music) { music = new MenuMusic(); music.setEnabled(soundOn); music.setVolume(store.get('musicVol', 100) / 100); if (document.body.classList.contains('is-build')) music.play(); }
});
document.addEventListener('keydown', (e) => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
  if (document.body.classList.contains('is-fight')) {
    if (e.code === 'Space') { e.preventDefault(); $('play').click(); }
    if (e.code === 'ArrowRight') $('next').click();
    if (e.code === 'ArrowLeft') $('prev').click();
    if (e.code === 'Escape') $('backBtn').click();
  } else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); }
});
// ---------- the start menu ----------
// main (1 Player / Continue, New game, Settings, 2 Players soon), a New game confirmation, and Settings
const menuPanel = (which) => {
  for (const [id, k] of [['menuMain', 'main'], ['menuConfirm', 'confirm'], ['menuSettings', 'settings']]) $(id).hidden = which !== k;
  $('menuFoot').hidden = which !== 'main';
  if (which === 'settings') renderSettings();
  ($(which === 'main' ? 'onePlayer' : which === 'confirm' ? 'cancelNew' : 'settingsBack')).focus();
};
const hasProgress = () => beaten.size > 0 || store.get('plan', null) != null;
function showMenu() {
  $('menu').hidden = false;
  const n = beaten.size;
  const total = CONFIG?.enemies?.length;
  $('onePlayer').innerHTML = hasProgress() ? `Continue${n ? `<small>${total ? `${n} of ${total}` : n} opponents beaten</small>` : ''}` : '1 Player';
  menuPanel('main');
}
function startOnePlayer() {
  $('menu').hidden = true; goFullscreen();
  unlockAudio(); // this click is the one browsers want before any sound
  if (!music) { music = new MenuMusic(); music.setEnabled(soundOn); music.setVolume(store.get('musicVol', 100) / 100); }
  if (document.body.classList.contains('is-build')) music.play();
}
// New game: wipe progress (plan, beaten opponents, coaching) but keep settings and the webhook, then start fresh
function newGame() {
  for (const k of ['beaten', 'plan', 'enemy', 'coached', 'source', 'builtin']) { try { localStorage.removeItem('bb:' + k); } catch {} }
  try { sessionStorage.setItem('bb:fresh', '1'); } catch {}
  location.reload();
}
$('onePlayer').onclick = startOnePlayer;
$('newGame').onclick = () => (hasProgress() ? menuPanel('confirm') : startOnePlayer());
$('confirmNew').onclick = newGame;
$('cancelNew').onclick = () => menuPanel('main');
$('settingsBtn').onclick = () => menuPanel('settings');
$('settingsBack').onclick = () => menuPanel('main');
// settings: each one saves at once and applies straight away
function renderSettings() {
  const cur = { sound: soundOn ? 'on' : 'off', view, lite: store.get('lite', false) ? 'lite' : 'full', speed: String(speed), unlock: unlockAll ? 'all' : 'order' };
  document.querySelectorAll('#menuSettings .seg').forEach((g) => g.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === cur[g.dataset.set])));
  $('setMusic').value = store.get('musicVol', 100); $('setSfx').value = store.get('sfxVol', 100);
  $('koTest').value = store.get('koTest', '');
}
document.querySelectorAll('#menuSettings .seg').forEach((g) => g.addEventListener('click', (e) => {
  const v = e.target.closest('button')?.dataset.v; if (!v) return;
  const k = g.dataset.set;
  if (k === 'sound' && (v === 'on') !== soundOn) toggleSound();
  if (k === 'view') { setView(v); if (v === '3d') ensureArena(); }
  if (k === 'lite') { store.set('lite', v === 'lite'); if (arena) arena.lite = v === 'lite'; }
  if (k === 'speed') { speed = +v; store.set('speed', speed); $('speed').textContent = speed + 'x'; }
  if (k === 'unlock') { unlockAll = v === 'all'; store.set('unlockAll', unlockAll); renderOppMenu(); renderPalette(); renderInspector(); }
  renderSettings();
}));
$('setMusic').oninput = (e) => { store.set('musicVol', +e.target.value); music?.setVolume(+e.target.value / 100); };
$('setSfx').oninput = (e) => { store.set('sfxVol', +e.target.value); arena?.sfx.setVolume(+e.target.value / 100); };
$('logoBtn').onclick = () => { if (document.body.classList.contains('is-fight')) exitFight(); showMenu(); };
document.addEventListener('keydown', (e) => {
  if ($('menu').hidden) return;
  if (e.key === 'Escape') { e.preventDefault(); menuPanel('main'); return; }
  // up and down move between the menu's buttons, like a fighting game
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const items = [...$('menu').querySelectorAll('.menu-panel:not([hidden]) button, .menu-panel:not([hidden]) select, .menu-panel:not([hidden]) input, #menuMain:not([hidden]) button:not([disabled])')];
    const i = items.indexOf(document.activeElement);
    if (e.target.tagName === 'INPUT' && e.target.type === 'range') return;
    e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  }
  if (e.key === 'Enter' && !['BUTTON', 'SELECT', 'INPUT'].includes(e.target.tagName) && !$('menuMain').hidden) { e.preventDefault(); startOnePlayer(); }
});
// a shared replay link goes straight to the fight; a fresh New game goes straight to the bot; everything else starts at the menu
let freshStart = false; try { freshStart = sessionStorage.getItem('bb:fresh') === '1'; sessionStorage.removeItem('bb:fresh'); } catch {}
if (/^\/r\//.test(location.pathname) || freshStart) $('menu').hidden = true; else showMenu();
init();
