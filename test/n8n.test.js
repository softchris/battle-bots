import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionsIn } from '../src/n8n.js';

const node = (type, parameters) => ({ type: `n8n-nodes-base.${type}`, parameters });

test('actionsIn finds actions in Edit Fields values, Switch outputs and Code nodes', () => {
  const wf = { nodes: [
    node('set', { assignments: { assignments: [{ name: 'action', value: 'laser' }] } }),
    node('switch', { rules: { values: [{ outputKey: 'frost' }] } }),
    node('code', { jsCode: "return [{ json: { action: 'rocket' } }];" }),
  ] };
  assert.deepEqual(actionsIn(wf).sort(), ['frost', 'laser', 'rocket']);
});

test('actionsIn maps old names and skips sticky notes and disabled nodes', () => {
  const wf = { nodes: [
    node('set', { value: 'heavy' }),
    node('set', { value: 'shield' }),
    node('stickyNote', { content: "try 'flame'" }),
    { ...node('set', { value: 'axe' }), disabled: true },
  ] };
  assert.deepEqual(actionsIn(wf).sort(), ['axe', 'energy-shield']);
});

test('actionsIn ignores words that only appear inside other text', () => {
  const wf = { nodes: [node('set', { note: 'advance carefully' })] };
  assert.deepEqual(actionsIn(wf), []);
});
