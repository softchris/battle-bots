// Balance test: every player strategy against every enemy, many seeds.
// Usage: node scripts/balance.js [matchesPerPairing]

import { runMatch, enemyController, builtinController } from '../src/arena.js';
import { ENEMIES } from '../src/enemies.js';
import { PLAYERS } from '../src/players.js';

const N = Number(process.argv[2] ?? 300);
const players = Object.keys(PLAYERS);

const pad = (s, n) => String(s).padEnd(n);
console.log(`Player win rate vs each enemy (${N} seeded matches per pairing; draws in brackets)\n`);
console.log(pad('', 20) + ENEMIES.map((e) => pad(e.id, 14)).join(''));

const table = {};
for (const p of players) {
  let line = pad(p, 20);
  table[p] = {};
  for (const e of ENEMIES) {
    let wins = 0, draws = 0, turns = 0;
    for (let s = 0; s < N; s++) {
      const r = await runMatch({
        controllers: [builtinController(p), enemyController(e.id)],
        names: [p, e.name],
        stats: [{}, e.stats ?? {}],
        seed: `${p}-${e.id}-${s}`,
      });
      if (r.winner === 0) wins++;
      if (r.winner === 'draw') draws++;
      turns += r.turns.length;
    }
    table[p][e.id] = wins / N;
    line += pad(`${Math.round((wins / N) * 100)}%${draws ? ` (${Math.round((draws / N) * 100)})` : ''} ~${Math.round(turns / N)}t`, 14);
  }
  console.log(line);
}

// Enemy vs enemy round robin, to spot a dominant behaviour.
console.log(`\nEnemy vs enemy (row win rate)\n`);
console.log(pad('', 14) + ENEMIES.map((e) => pad(e.id, 12)).join(''));
for (const a of ENEMIES) {
  let line = pad(a.id, 14);
  for (const b of ENEMIES) {
    let wins = 0;
    for (let s = 0; s < N; s++) {
      const r = await runMatch({ controllers: [enemyController(a.id), enemyController(b.id)], names: [a.id, b.id], stats: [a.stats ?? {}, b.stats ?? {}], seed: `${a.id}-${b.id}-${s}` });
      if (r.winner === 0) wins++;
    }
    line += pad(`${Math.round((wins / N) * 100)}%`, 12);
  }
  console.log(line);
}

// Campaign checks from the MVP success criteria.
const checks = [
  ['Starter workflow beats the Dummy', table.starter.dummy > 0.95],
  ['Starter (single IF) loses to the Mimic', table.starter.mimic < 0.3],
  ['Campaign gets harder: tactician win rate falls from plinker to mimic', table.tactician.plinker >= table.tactician.mimic],
  ['Each enemy is beatable by some strategy (>60%)', ENEMIES.every((e) => players.some((p) => table[p][e.id] > 0.6))],
  ['No single strategy beats every enemy above 90%', !players.some((p) => ENEMIES.every((e) => table[p][e.id] > 0.9))],
];
console.log('\nChecks');
for (const [label, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
