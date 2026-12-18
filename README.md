# n8n Battle Bots (MVP)

Build workflows. Fight robots. Win glory.

**Project page:** https://softchris.github.io/battle-bots/

[![Watch the 46 s explainer of n8n Battle Bots](docs/images/demo-poster-play.jpg)](https://softchris.github.io/battle-bots/#demo)

**▶ Watch the explainer (46 s):** [on the project page](https://softchris.github.io/battle-bots/#demo) or [open the MP4](docs/video/demo.mp4).

Your n8n workflow **is** your bot. Every turn, the arena sends your workflow the game state, and your workflow replies with one action. Fight your way through six enemy bots. Each one teaches a different piece of workflow logic. While the replay runs, the nodes that made each decision light up.

![A battle in progress: the starter bot advances while its IF branch lights up in the workflow mini-map](docs/images/arena-screenshot.png)

This is the single-player MVP. Multiplayer and a 3D arena come later, and both can reuse the engine and the replay format as they are.

## Quick start (no Docker)

Requires Node 20+ and an n8n instance (local, self-hosted or Cloud).

```bash
node server.js                      # arena on http://localhost:3000
```

1. In n8n, import `n8n/starter-bot.json`, then activate it (or **Publish** it, in n8n 2.x).
2. Open http://localhost:3000, paste the **production** webhook URL (`.../webhook/battle-bot`), and press **Battle**.

To turn on node highlighting, give the arena read access to your n8n:

```bash
N8N_API_URL=http://localhost:5678 N8N_API_KEY=<key from n8n > Settings > n8n API> node server.js
```

The key needs the `workflow:read` and `execution:read` scopes. n8n must save successful executions (that's the default).

No n8n available? Choose **Built-in bot** in the arena to watch the reference strategies fight.

## Quick start (Docker)

`docker compose up` runs n8n and the arena on one machine. See the comments in `docker-compose.yml`. Use this for booths: nothing depends on the venue Wi-Fi.

## The contract

The arena POSTs this to your webhook every turn:

```json
{
  "turn": 12, "maxTurns": 40, "distance": 3,
  "you":   { "hp": 64, "maxHp": 100, "energy": 35, "position": 3, "lastAction": "laser", "history": ["..."] },
  "enemy": { "hp": 40, "maxHp": 120, "energy": 50, "position": 6, "lastAction": "shield", "history": ["advance", "shield", "shield"] },
  "rules": { "laneLength": 10, "laserRange": 5, "heavyRange": 1, "costs": { "advance": 5, "laser": 15, "...": 0 } }
}
```

Your bot replies (via Respond to Webhook):

```json
{ "action": "laser", "executionId": "{{ $execution.id }}" }
```

`executionId` is optional. Without it, the arena can't show which nodes ran on each turn.

## Rules

- The arena is a 1D lane with positions 0 to 9. You start at 1 and the enemy starts at 8.
- Both bots choose one action at the same time. **Movement resolves first, then attacks** check their range.
- Each bot starts with 100 HP and 50 energy (max 100), and regains 5 energy every turn. Some enemies have tougher stats.
- An unaffordable, invalid or missing action counts as standing still.
- The match ends on a knockout, or after 40 turns. On time, the higher HP *percentage* wins.

| Action | Energy | Effect |
|---|---:|---|
| `advance` / `retreat` | 5 | Move 1 space. Bots can't pass each other. |
| `laser` | 15 | 13–17 damage, range ≤ 5, blocked by shield |
| `heavy` | 30 | 27–33 damage, range ≤ 1, breaks shield |
| `shield` | 10 | Blocks lasers this turn |
| `recharge` | 0 | +25 energy |

Damage rolls are seeded, so the same seed with the same bots always replays the same fight.

## The campaign

| # | Enemy | Lesson |
|---|---|---|
| 1 | Training Dummy | The webhook contract. The starter workflow already wins. |
| 2 | Plinker | Energy. Plinker runs the same logic as your starter bot, so you're beating yourself. |
| 3 | Turtle | Distance checks, and when a heavy attack is worth it |
| 4 | Berserker | Kiting with a Switch on distance |
| 5 | The Accountant | Combining conditions on your energy and the enemy's |
| 6 | The Mimic (boss) | Unpredictability: use history, a Code node or an AI agent |

## Balance testing

```bash
npm run balance      # every reference strategy vs every enemy, 300 seeded matches each
npm test             # engine rules
```

The balance script checks the campaign design goals:

- The starter bot beats the Dummy.
- A single-IF bot loses to the Mimic.
- Every enemy can be beaten.
- No single strategy beats everything.

Run it after any rules change.

Reference strategies live in `src/players.js`. Each is written the way a learner would build it in n8n. `historian` is roughly what a Code node that beats the boss looks like.

## Project layout

```
server.js            HTTP server: match API, replays, static viewer
src/engine.js        rules, pure and deterministic. Knows nothing about n8n or rendering.
src/enemies.js       the six campaign enemies
src/lookahead.js     the Mimic's brain: one-turn lookahead against a model of your habits
src/players.js       reference player strategies (balance test and built-in bots)
src/arena.js         runs a match between two controllers and produces a replay
src/n8n.js           reads executions from the n8n API to find which nodes ran
public/index.html    2D replay viewer
n8n/starter-bot.json starter workflow (one IF node)
scripts/balance.js   balance simulation
```

## Design decisions

- **Simulate, then replay.** The whole match runs first (about 40 webhook calls, a few seconds) and is animated afterwards. Webhook latency never affects play, and every match becomes a shareable replay at `/r/<id>`.
- **Renderer-agnostic replays.** Each turn records actions, outcomes, and the state before and after. A 3D viewer (Three.js, or anything else) can read the same JSON.
- **No custom nodes yet.** Webhook → logic → Respond to Webhook works on any n8n with nothing to install.

## Next steps

- **Multiplayer:** both controllers become webhooks. `runMatch` already takes two of them.
- **3D arena:** a new viewer that reads `/api/replays/:id`.
- **Enemy bots as n8n workflows,** so beating a boss unlocks "open its workflow".
- **Leaderboard and AI category.** Allow a longer `TURN_TIMEOUT_MS` for agent bots.

## Security note

The arena POSTs to whatever URL it's given. That's fine on a laptop or a booth network you control. Before hosting it publicly, add a URL allowlist.
