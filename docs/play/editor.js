// n8n Battle Bots: the canvas where you build your bot as a plan of moves and checks.
// It draws and edits n8n workflow JSON (see bot-engine.js) as an SVG graph. The fight screen uses the same
// drawing, read-only, to light up the nodes each turn runs.

import { kindOf, outputsOf, FIELDS, OPERATORS, fieldOf, connect, links, moveOf, newNode, setMove, uniqueName, removeNode, condition } from './bot-engine.js';

export const MOVES = {
  advance: { label: 'Advance', group: 'step' }, retreat: { label: 'Retreat', group: 'step' }, recharge: { label: 'Recharge', group: 'charge' },
  axe: { label: 'Axe', group: 'weapon' }, flame: { label: 'Flame', group: 'weapon' }, frost: { label: 'Frost', group: 'weapon' },
  laser: { label: 'Laser', group: 'weapon' }, rocket: { label: 'Rocket', group: 'weapon' },
  'energy-shield': { label: 'Energy shield', group: 'shield' }, 'heat-shield': { label: 'Heat shield', group: 'shield' }, 'kinetic-shield': { label: 'Kinetic shield', group: 'shield' },
};
export const GROUP_COLOR = { step: '#8a8494', charge: '#7f8dff', weapon: '#fd8925', shield: '#4c9dff', check: '#ffb552', other: '#b6b5b9' };
const opSymbol = (type, op) => (OPERATORS[type] ?? OPERATORS.string).find(([k]) => k === op)?.[1] ?? op;
export function conditionText(c) {
  if (!c) return '';
  const f = fieldOf(c.leftValue) ?? String(c.leftValue ?? '').replace(/^=\{\{\s*|\s*\}\}$/g, '');
  const t = c.operator?.type ?? 'string';
  if (t === 'boolean') return `${f} ${opSymbol(t, c.operator.operation)}`;
  return `${f} ${opSymbol(t, c.operator?.operation)} ${c.rightValue}`;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NS = 'http://www.w3.org/2000/svg';
const GRID = 10, snap = (v) => Math.round(v / GRID) * GRID;

// Size and output ports of a node on the canvas. Nodes are drawn the way n8n draws them: a square with an icon,
// the name underneath, inputs on the left and outputs on the right (an IF has true and false).
export const BOX = 88;
export function geometry(node) {
  const k = kindOf(node);
  if (k === 'if') return { w: BOX, h: BOX, ports: [{ x: BOX, y: 28, label: 'true' }, { x: BOX, y: 60, label: 'false' }] };
  if (k === 'switch') {
    const outs = node._outputs ?? outputsOf(node), h = Math.max(BOX, outs.length * 30 + 14);
    return { w: BOX, h, ports: outs.map((label, i) => ({ x: BOX, y: (h - (outs.length - 1) * 30) / 2 + i * 30, label })) };
  }
  if (k === 'respond') return { w: BOX, h: BOX, ports: [] };
  return { w: BOX, h: BOX, ports: [{ x: BOX, y: BOX / 2, label: '' }] };
}

// Simple line icons, 40×40, drawn in the node's colour.
const ICON = {
  trigger: '<path d="M23 3 L9 23 H19 L16 37 L31 15 H21 Z" fill="currentColor" stroke="none"/>',
  if: '<path d="M6 20 H17 M17 20 L30 8 M17 20 L30 32"/><path d="M25 6 L31 8 L29 14 M25 34 L31 32 L29 26"/>',
  switch: '<path d="M5 20 H15 M15 20 L31 7 M15 20 H31 M15 20 L31 33"/><circle cx="33" cy="7" r="2.5"/><circle cx="33" cy="20" r="2.5"/><circle cx="33" cy="33" r="2.5"/>',
  respond: '<path d="M30 10 V22 H10 M16 16 L10 22 L16 28"/>',
  code: '<path d="M14 10 L6 20 L14 30 M26 10 L34 20 L26 30"/>',
  other: '<circle cx="20" cy="20" r="8"/>',
  advance: '<path d="M6 20 H32 M23 11 L32 20 L23 29"/>',
  retreat: '<path d="M34 20 H8 M17 11 L8 20 L17 29"/>',
  recharge: '<rect x="7" y="12" width="24" height="16" rx="3"/><path d="M33 17 V23"/><path d="M20 14 L15 21 H21 L18 27" />',
  axe: '<path d="M13 35 L27 9"/><path d="M22 8 C28 4 35 8 35 15 C31 13 27 14 24 17 Z" fill="currentColor"/>',
  flame: '<path d="M20 35 C11 35 8 28 11 21 C13 17 15 16 15 11 C19 14 20 18 19 22 C22 20 23 16 23 13 C29 19 32 25 29 30 C27 33 24 35 20 35 Z"/>',
  frost: '<path d="M20 5 V35 M7 12.5 L33 27.5 M7 27.5 L33 12.5 M16 8 L20 12 L24 8 M16 32 L20 28 L24 32"/>',
  laser: '<path d="M5 20 H35" stroke-width="4"/><circle cx="7" cy="20" r="4" fill="currentColor"/>',
  rocket: '<path d="M8 32 L14 26 M26 6 C33 6 34 7 34 14 L22 28 L12 18 Z"/><path d="M12 18 L7 18 L12 13 M22 28 L22 33 L27 28"/>',
  'energy-shield': '<path d="M20 5 L33 10 V19 C33 27 27 33 20 36 C13 33 7 27 7 19 V10 Z"/><path d="M21 12 L16 21 H22 L19 29"/>',
  'heat-shield': '<path d="M20 5 L33 10 V19 C33 27 27 33 20 36 C13 33 7 27 7 19 V10 Z"/><path d="M20 28 C16 28 15 24 17 21 C18 19 19 18 19 15 C22 18 24 22 23 25 C22 27 21 28 20 28 Z"/>',
  'kinetic-shield': '<path d="M20 5 L33 10 V19 C33 27 27 33 20 36 C13 33 7 27 7 19 V10 Z"/><path d="M14 20 H26 M20 14 V26"/>',
};

export class PlanEditor {
  constructor(el, { readonly = false, onChange = () => {}, onSelect = () => {}, onTap = () => {}, onConnect = () => {}, costOf = () => null } = {}) {
    this.el = el; this.readonly = readonly; this.onChange = onChange; this.onSelect = onSelect; this.onTap = onTap; this.onConnect = onConnect; this.costOf = costOf;
    this.wf = null; this.sel = null; this.lit = null; this.view = { x: 40, y: 40, k: 1 };
    el.classList.add('plan-editor'); if (readonly) el.classList.add('readonly');
    el.innerHTML = `<svg tabindex="0"><defs>
        <pattern id="dots-${uid8}" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="rgba(255,255,255,0.08)"/></pattern>
        <marker id="ah-${uid8}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="context-stroke"/></marker>
      </defs><g class="vp"><rect class="bg" x="-5000" y="-5000" width="10000" height="10000" fill="url(#dots-${uid8})"/><g class="edges"></g><g class="nodes"></g><g class="temp"></g></g></svg>`;
    this.svg = el.querySelector('svg'); this.vp = el.querySelector('.vp');
    this.marker = `url(#ah-${uid8})`; uid8++;
    if (!readonly) this.bind();
    new ResizeObserver(() => this.readonly && this.wf && this.fit()).observe(el);
  }

  setWorkflow(wf, { fit = false } = {}) {
    this.wf = wf;
    if (this.sel?.node && !wf.nodes.some((n) => n.name === this.sel.node)) this.sel = null;
    this.render();
    if (fit) this.fit();
  }
  node(name) { return this.wf.nodes.find((n) => n.name === name); }
  changed() { this.render(); this.onChange(this.wf); }

  // ---- drawing ----
  render() {
    if (!this.wf) return;
    const nodes = this.wf.nodes.filter((n) => !n.type.endsWith('.stickyNote'));
    const byName = new Map(nodes.map((n) => [n.name, n]));
    // arrows back to an earlier node run along a lane under the whole plan
    const lane = Math.max(0, ...nodes.map((n) => n.position[1] + geometry(n).h)) + 62;
    const litPairs = new Set();
    const path = this.lit?.path ?? [];
    for (let i = 0; i + 1 < path.length; i++) litPairs.add(path[i] + '\u0000' + path[i + 1]);

    this.vp.querySelector('.edges').innerHTML = links(this.wf).filter((l) => byName.has(l.from) && byName.has(l.to)).map((l) => {
      const a = byName.get(l.from), b = byName.get(l.to), ga = geometry(a), gb = geometry(b);
      const p = ga.ports[l.output] ?? ga.ports[0];
      if (!p) return '';
      const x1 = a.position[0] + p.x, y1 = a.position[1] + p.y, x2 = b.position[0], y2 = b.position[1] + gb.h / 2;
      let d, back = false;
      if (x2 > x1 + 30) {
        const dx = Math.max(40, (x2 - x1) / 2);
        d = `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
      } else {
        back = true;
        d = `M${x1},${y1} L${x1 + 22},${y1} Q${x1 + 34},${y1} ${x1 + 34},${y1 + 12} L${x1 + 34},${lane - 12} Q${x1 + 34},${lane} ${x1 + 22},${lane} L${x2 - 40},${lane} Q${x2 - 52},${lane} ${x2 - 52},${lane - 12} L${x2 - 52},${y2 + 12} Q${x2 - 52},${y2} ${x2 - 40},${y2} L${x2},${y2}`;
      }
      const on = litPairs.has(l.from + '\u0000' + l.to);
      const sel = this.sel?.edge && this.sel.edge.from === l.from && this.sel.edge.output === l.output;
      return `<g class="edge ${back ? 'back' : ''} ${on ? 'on' : ''} ${sel ? 'sel' : ''}" data-from="${esc(l.from)}" data-output="${l.output}"><path class="hit" d="${d}"/><path class="line" d="${d}" marker-end="${this.marker}"/></g>`;
    }).join('');
    const repeatTargets = new Set(links(this.wf).filter((l) => byName.has(l.from) && byName.has(l.to) && byName.get(l.to).position[0] < byName.get(l.from).position[0] + 30).map((l) => l.to));
    this.vp.querySelector('.nodes').innerHTML = nodes.map((n) => this.nodeSvg(n, repeatTargets.has(n.name))).join('');
  }

  nodeSvg(n, repeatTarget) {
    const k = kindOf(n), g = geometry(n), [x, y] = n.position;
    const path = this.lit?.path ?? [];
    const on = path.includes(n.name), isMove = this.lit?.move === n.name, isNext = this.lit?.next === n.name && !isMove;
    const sel = this.sel?.node === n.name;
    const cls = `node k-${k} ${on ? 'on' : ''} ${isMove ? 'move' : ''} ${sel ? 'sel' : ''} ${this.lit?.error && isMove ? 'bad' : ''}`;
    const a = k === 'set' ? moveOf(n) : null, m = MOVES[a];
    const color = k === 'set' ? GROUP_COLOR[m?.group ?? 'other'] : k === 'if' || k === 'switch' ? '#35a670' : k === 'trigger' ? '#fd8925' : '#b6b5b9';
    const icon = ICON[k === 'set' ? (m ? a : 'other') : k] ?? ICON.other;
    const shape = k === 'trigger'
      ? `<path class="shape" d="M${g.h / 2},0 H${g.w - 10} Q${g.w},0 ${g.w},10 V${g.h - 10} Q${g.w},${g.h} ${g.w - 10},${g.h} H${g.h / 2} A${g.h / 2},${g.h / 2} 0 0 1 ${g.h / 2},0 Z"/>`
      : `<rect class="shape ${k === 'code' || k === 'other' ? 'other' : ''}" width="${g.w}" height="${g.h}" rx="10"/>`;
    const ic = `<g class="icon" style="color:${color}" transform="translate(${g.w / 2 - 20},${g.h / 2 - 20})">${icon}</g>`;
    // the name and a short detail under the node, like n8n's label and subtitle
    let sub = '';
    if (k === 'set') sub = m ? `${this.costOf(a) ?? 0} energy` : 'pick a move';
    if (k === 'if') {
      const conds = n.parameters?.conditions?.conditions ?? [];
      sub = conds.length ? conditionText(conds[0]) + (conds.length > 1 ? ` +${conds.length - 1}` : '') : '';
    }
    if (k === 'switch') sub = 'by rules';
    if (k === 'code') sub = 'runs in n8n';
    const label = `<text class="name" x="${g.w / 2}" y="${g.h + 20}" text-anchor="middle">${esc(trim(k === 'trigger' ? 'Start' : n.name, 20))}</text>${sub ? `<text class="sub" x="${g.w / 2}" y="${g.h + 36}" text-anchor="middle">${esc(trim(sub, 24))}</text>` : ''}`;
    const portLabels = (k === 'if' || k === 'switch') ? g.ports.map((p) => `<text class="plabel ${p.label}" x="${p.x + 10}" y="${p.y - 6}">${esc(trim(p.label, 12))}</text>`).join('') : '';
    const input = `<rect class="inport" x="-4" y="${g.h / 2 - 7}" width="8" height="14" rx="2"/>`;
    // on touch screens each dot gets a bigger invisible target round it, so a finger can grab it
    const ports = g.ports.map((p, i) => `<circle class="port" data-port="${i}" cx="${p.x}" cy="${p.y}" r="${this.readonly ? 4 : 7}">${this.readonly ? '' : '<title>Drag from here onto another node to connect them</title>'}</circle>${!this.readonly && COARSE ? `<circle class="port port-hit" data-port="${i}" cx="${p.x}" cy="${p.y}" r="18"/>` : ''}`).join('');
    const tag = isMove ? (this.lit.error ? '' : `<text class="tag" x="${g.w / 2}" y="-10" text-anchor="middle">this turn</text>`) : isNext ? `<text class="tag next" x="${g.w / 2}" y="-10" text-anchor="middle">next turn</text>` : repeatTarget ? `<text class="tag rep" x="${g.w / 2}" y="-10" text-anchor="middle">repeats from here</text>` : '';
    return `<g class="${cls}" data-node="${esc(n.name)}" transform="translate(${x},${y})">${shape}${ic}${input}${ports}${portLabels}${label}${tag}</g>`;
  }

  highlight(lit) { this.lit = lit; this.render(); }

  // ---- view ----
  applyView() { this.vp.setAttribute('transform', `translate(${this.view.x},${this.view.y}) scale(${this.view.k})`); }
  bounds() {
    const ns = this.wf.nodes.filter((n) => !n.type.endsWith('.stickyNote'));
    if (!ns.length) return { x: 0, y: 0, w: 100, h: 100 };
    const xs = ns.map((n) => n.position[0]), ys = ns.map((n) => n.position[1]);
    const x2 = Math.max(...ns.map((n) => n.position[0] + geometry(n).w)) + 70, y2 = Math.max(...ns.map((n) => n.position[1] + geometry(n).h)) + 72;
    return { x: Math.min(...xs) - 60, y: Math.min(...ys) - 30, w: x2 - Math.min(...xs) + 60, h: y2 - Math.min(...ys) + 30 };
  }
  fit(max = 1.15) {
    const r = this.el.getBoundingClientRect(); if (!r.width || !this.wf) return;
    const b = this.bounds(), pad = 28;
    // big plans keep a readable size: they start at Start, and you drag to see the rest
    const k = Math.max(this.readonly ? 0.3 : 0.62, Math.min(max, (r.width - pad * 2) / b.w, (r.height - pad * 2) / b.h));
    const x = b.w * k > r.width - pad * 2 ? pad - b.x * k : (r.width - b.w * k) / 2 - b.x * k;
    const y = b.h * k > r.height - pad * 2 ? pad - b.y * k : (r.height - b.h * k) / 2 - b.y * k;
    this.view = { k, x, y };
    this.applyView();
  }
  toCanvas(cx, cy) {
    const r = this.svg.getBoundingClientRect();
    return [(cx - r.left - this.view.x) / this.view.k, (cy - r.top - this.view.y) / this.view.k];
  }

  // ---- editing ----
  select(sel) { this.sel = sel; this.render(); this.onSelect(sel); }
  addNode(kind, action, at) {
    const base = kind === 'set' ? MOVES[action].label : kind === 'if' ? 'Check' : 'Pick one';
    const n = newNode(kind, uniqueName(this.wf, base), [0, 0]);
    if (kind === 'set') setMove(n, action);
    if (kind === 'if') n.parameters.conditions.conditions = [condition('distance', 'lte', 1)];
    if (kind === 'switch') {
      n.parameters.rules.values[0].conditions.conditions = [condition('distance', 'lte', 1)];
      n.parameters.rules.values[0].outputKey = 'Close';
    }
    const from = !at && this.sel?.node ? this.node(this.sel.node) : null;
    if (at) n.position = [snap(at[0] - geometry(n).w / 2), snap(at[1] - geometry(n).h / 2)];
    else if (from) {
      // after the selected node: on its first free output, else its first output
      const g = geometry(from), outs = g.ports.map((_, i) => i);
      const free = outs.find((i) => !links(this.wf).some((l) => l.from === from.name && l.output === i)) ?? 0;
      const p = g.ports[free];
      n.position = [snap(from.position[0] + 200), snap(from.position[1] + (p ? p.y - g.h / 2 : 0) * (g.ports.length > 1 ? 4 : 1))];
      this.wf.nodes.push(n);
      this.nudge(n);
      if (p) connect(this.wf, from.name, free, n.name);
      this.sel = { node: n.name }; this.changed(); this.onSelect(this.sel); return n;
    } else {
      const b = this.bounds();
      n.position = [snap(b.x + 20), snap(b.y + b.h + 30)];
    }
    this.wf.nodes.push(n);
    this.nudge(n);
    this.sel = { node: n.name }; this.changed(); this.onSelect(this.sel);
    return n;
  }
  // move a new node down until it doesn't sit on another one
  nudge(n) {
    const g = geometry(n);
    const hits = () => this.wf.nodes.some((o) => o !== n && !o.type.endsWith('.stickyNote') && n.position[0] < o.position[0] + geometry(o).w + 40 && o.position[0] < n.position[0] + g.w + 40 && n.position[1] < o.position[1] + geometry(o).h + 50 && o.position[1] < n.position[1] + g.h + 50);
    for (let i = 0; i < 40 && hits(); i++) n.position[1] += 40;
  }
  // The node at a canvas point: its box, its label underneath, and a margin around both, so drops don't have to be exact.
  nodeAt(x, y, except = null) {
    let best = null, bestD = Infinity;
    for (const n of this.wf.nodes) {
      if (n.name === except || n.type.endsWith('.stickyNote')) continue;
      const g = geometry(n), [nx, ny] = n.position, m = 24;
      if (x < nx - m || x > nx + g.w + m || y < ny - m || y > ny + g.h + 44) continue;
      const d = Math.hypot(x - (nx + g.w / 2), y - (ny + g.h / 2));
      if (d < bestD) { best = n; bestD = d; }
    }
    return best;
  }
  deleteSelection() {
    if (!this.sel) return;
    if (this.sel.edge) connect(this.wf, this.sel.edge.from, this.sel.edge.output, null);
    else if (this.sel.node) { const n = this.node(this.sel.node); if (!n || kindOf(n) === 'trigger') return; removeNode(this.wf, n.name); }
    this.sel = null; this.changed(); this.onSelect(null);
  }

  bind() {
    const svg = this.svg;
    let drag = null;
    // two fingers: pinch to zoom (and pan), whatever the first finger was doing
    const touches = new Map(); let pinch = null;
    const two = () => [...touches.values()].slice(0, 2);
    svg.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        if (drag?.type === 'node' && drag.moved) this.changed();
        drag = null; this.el.classList.remove('wiring'); this.vp.querySelector('.temp').innerHTML = '';
        const [a, b] = two(), r = svg.getBoundingClientRect();
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top, k: this.view.k, x: this.view.x, y: this.view.y };
        return;
      }
      if (e.button !== 0) return;
      svg.focus({ preventScroll: true });
      const port = e.target.closest('.port'), nodeEl = e.target.closest('[data-node]'), edgeEl = e.target.closest('.edge');
      const [cx, cy] = this.toCanvas(e.clientX, e.clientY);
      if (port && nodeEl) {
        const n = this.node(nodeEl.dataset.node), p = geometry(n).ports[+port.dataset.port];
        drag = { type: 'wire', from: n.name, output: +port.dataset.port, x1: n.position[0] + p.x, y1: n.position[1] + p.y, moved: false };
        this.el.classList.add('wiring');
      } else if (nodeEl) {
        const n = this.node(nodeEl.dataset.node);
        drag = { type: 'node', n, dx: cx - n.position[0], dy: cy - n.position[1], moved: false };
        if (this.sel?.node !== n.name) this.select({ node: n.name });
      } else if (edgeEl) {
        this.select({ edge: { from: edgeEl.dataset.from, output: +edgeEl.dataset.output } });
        return;
      } else {
        drag = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y, moved: false };
      }
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener('pointermove', (e) => {
      if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && touches.size >= 2) {
        const [a, b] = two(), r = svg.getBoundingClientRect(), mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
        const k = Math.min(2, Math.max(0.3, pinch.k * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
        this.view.k = k;
        this.view.x = mx - (pinch.mx - pinch.x) * (k / pinch.k); this.view.y = my - (pinch.my - pinch.y) * (k / pinch.k);
        this.applyView(); return;
      }
      if (!drag) return;
      const [cx, cy] = this.toCanvas(e.clientX, e.clientY);
      if (drag.type === 'pan') {
        const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
        this.view.x = drag.vx + dx; this.view.y = drag.vy + dy; this.applyView();
      } else if (drag.type === 'node') {
        const x = snap(cx - drag.dx), y = snap(cy - drag.dy);
        if (x !== drag.n.position[0] || y !== drag.n.position[1]) { drag.n.position = [x, y]; drag.moved = true; this.render(); }
      } else if (drag.type === 'wire') {
        drag.moved = true;
        this.vp.querySelector('.temp').innerHTML = `<path class="wire" d="M${drag.x1},${drag.y1} L${cx},${cy}" marker-end="${this.marker}"/>`;
        const over = this.nodeAt(cx, cy, drag.from);
        this.vp.querySelectorAll('.node.drop').forEach((g) => g.classList.remove('drop'));
        if (over) this.vp.querySelector(`[data-node="${CSS.escape(over.name)}"]`)?.classList.add('drop');
      }
    });
    const end = (e) => {
      touches.delete(e.pointerId);
      if (pinch) { if (touches.size < 2) pinch = null; return; }
      if (!drag) return;
      const d = drag; drag = null;
      this.el.classList.remove('wiring');
      this.vp.querySelector('.temp').innerHTML = '';
      if (d.type === 'pan' && !d.moved) this.select(null);
      if (d.type === 'node' && d.moved) this.changed();
      if (d.type === 'node' && !d.moved) this.onTap(d.n.name);
      if (d.type === 'wire' && d.moved) {
        // dropped on a node (or near it, its label included): connect. Dropped anywhere else: keep what was there.
        const [ex, ey] = this.toCanvas(e.clientX, e.clientY);
        const to = this.nodeAt(ex, ey, d.from);
        if (to) { connect(this.wf, d.from, d.output, to.name); this.changed(); this.onConnect(); } // a line to Start: next turn starts over
        else this.render();
      }
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = svg.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > Math.abs(e.deltaX) * 2 && !e.shiftKey && e.deltaMode === 0 && Math.abs(e.deltaY) >= 40) {
        const k = Math.min(2, Math.max(0.35, this.view.k * Math.exp(-e.deltaY * 0.0015)));
        this.view.x = mx - (mx - this.view.x) * (k / this.view.k); this.view.y = my - (my - this.view.y) * (k / this.view.k); this.view.k = k;
      } else { this.view.x -= e.deltaX; this.view.y -= e.deltaY; }
      this.applyView();
    }, { passive: false });
    svg.addEventListener('keydown', (e) => {
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.deleteSelection(); }
      if (e.key === 'Escape') this.select(null);
    });
    // drop a move or check from the palette
    this.el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-bb-node')) e.preventDefault(); });
    this.el.addEventListener('drop', (e) => {
      const raw = e.dataTransfer.getData('text/x-bb-node'); if (!raw) return;
      e.preventDefault();
      const { kind, action } = JSON.parse(raw);
      this.addNode(kind, action, this.toCanvas(e.clientX, e.clientY));
    });
  }
}
let uid8 = 0;
const COARSE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
const trim = (s, n) => (s.length > n ? s.slice(0, n - 1) + '\u2026' : s);

// A replay's graph ({ nodes: [{ name, type, position }], connections: [{ from, to, output }] }) as workflow JSON,
// so a replay of any bot can be drawn on the fight screen.
export function graphToWorkflow(graph) {
  const wf = { name: graph.name, nodes: graph.nodes.map((n) => ({ name: n.name, type: n.type.includes('.') ? n.type : `n8n-nodes-base.${n.type}`, position: n.position, parameters: {}, disabled: n.disabled, ...(n.outputs ? { _outputs: n.outputs } : {}) })), connections: {} };
  for (const c of graph.connections ?? []) connect(wf, c.from, c.output ?? 0, c.to);
  return wf;
}
