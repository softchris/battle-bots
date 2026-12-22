# n8n Battle Bots

Build workflows. Fight robots. Win glory.

**Project page:** https://softchris.github.io/battle-bots/
**Play it now, in your browser (phones too, in landscape):** https://softchris.github.io/battle-bots/play/

[![Watch the 40 s trailer of n8n Battle Bots](docs/images/battle-bots-trailer-poster-play.jpg)](https://softchris.github.io/battle-bots/#demo)

**▶ Watch the trailer (40 s, with sound):** [on the project page](https://softchris.github.io/battle-bots/#demo) or [open the MP4](docs/video/battle-bots-trailer.mp4).

Your n8n workflow **is** your bot. Every turn, the arena sends your workflow the game state, and your workflow replies with one action. Your robot then acts it out in a 3D boxing ring: it swings an axe, sprays fire, freezes its opponent or fires rockets, in front of a crowd that cheers it on. Fight your way through six enemy bots. Each one teaches a different piece of workflow logic. While the replay runs, the nodes that made each decision light up.

![The knockout: an uppercut from your bot sends the Mimic over the ropes](docs/images/arena-3d-knockout.jpg)

## How you play

1. **Build your bot.** The game opens on your bot: a small n8n-style workflow on a canvas, one IF and two moves to start. **Moves** (Advance, Axe, Flame, Frost, Laser, Rocket, shields, Recharge) each take one turn. **IF and Switch checks** look at the game (distance, your energy, whether they're frozen…) and pick the path without using a turn. Arrows decide what happens next turn; an arrow back up the plan repeats that part. Drag, connect and edit nodes, and use **Try a turn** to see which move your bot picks.
2. **Read the scouting report.** The panel on the right says how the next opponent fights and what it uses, and gives one change to make to your plan, which you can apply with one click or make yourself. The game gets harder a step at a time: you start with Advance, Laser and one IF, each opponent unlocks a few more moves and fields, and each lesson is one change (add a check, or change one), so your plan grows one idea per fight. **Unlock all (booth mode)** in the opponent menu opens everything.
3. **Ready: fight.** The fight fills the screen. Your plan rides along as a see-through minimap in the top left, lighting up the nodes each turn takes. On the final blow the minimap fades out for the knockout.
4. **Sound.** Music plays while you build. At the fight it gives way to the crowd, the bell (ding-ding-ding) and every robot sound: footsteps, weapons, shields, hits and groans. When someone goes down, the crowd roars and the winner plays to it, arms up. One switch, in the header or the playback bar, turns it all off. Everything is synthesised in the browser; there are no audio files.
5. **Back on your bot, with a debrief.** Win or lose, you land back on the canvas. The debrief points at the node to change ("Axe missed 6 times at distance 2 to 3: change the number in Close?"), and the next opponent is already picked (a menu at the top lets you choose another). Every change re-runs the same fight with the same seed, so you see straight away whether it helped: *Before: lost on turn 14 → Now: won on turn 12*.

Your bot is stored as real n8n workflow JSON. **Export to n8n** turns it into a workflow (Arena Trigger → a Code node that runs your plan → Respond to Webhook) that you can paste into n8n, publish, and keep building on, for example with an AI Agent. Bots that already live in n8n still work: choose **runs in n8n** next to the bot's name and paste the production webhook URL.

The game is single player for now. Multiplayer comes next, and can reuse the engine and the replay format as they are.

## The 3D arena

The viewer opens in 3D: a boxing ring under a lighting rig, a crowd on four sides, and two robots that act out each turn of the replay. The 3D view only shows the fight. The engine decides it, so 2D and 3D always show the same match.

![A rocket explodes against an energy shield in the 3D arena](docs/images/arena-3d.png)

- **Ring walk.** Before turn 1, both robots walk out along the ringside, hop the ropes, raise their arms to the crowd and shadow-box. Then the bell.
- **Weapons.** The axe swings a different way each time: an overhead chop, an uppercut, a forehand or a backhand. The flamethrower sprays fire and leaves the target burning, the frost cannon freezes it in a block of ice, the laser fires a beam, and rockets fly in an arc and explode.
- **Shields.** An energy bubble, a glowing heat panel or a riot plate, each flashing when it stops a hit.
- **Battle damage that stays.** Fire leaves soot and rockets leave charred scorch marks. Rocket hits and repeated axe hits knock parts off, and the parts stay on the canvas. A hurt robot limps, walks slower, smokes and spits sparks.
- **Knockouts.** The final blow plays in slow motion with a close-up camera. The loser is thrown to the canvas, or over the ropes when it stands near them, and lies there smoking while confetti fires.
- **The crowd.** It murmurs between turns, gets louder through a fight, jumps on big hits and goes wild on a win.
- **Sound.** Footsteps, weapons, hits, robot groans, the crowd and the bell, all synthesised in the browser with the Web Audio API, so there are no audio files. Toggle it with **Sound** in the playback bar.

Controls and fallbacks:

- Drag to orbit and scroll to zoom. After a few seconds the broadcast camera takes over again.
- **2D** in the playback bar switches to the flat lane, for slow laptops. Add `?lite` to the URL to keep 3D but turn off the glow.
- Three.js loads from jsDelivr, so 3D needs internet when the page loads. Without it, the viewer falls back to 2D.

![The 2D lane: the starter bot advances while its IF branch lights up in the workflow mini-map](docs/images/arena-screenshot.png)

## Play in the browser (GitHub Pages)

The game also runs with no server at all: https://softchris.github.io/battle-bots/play/. The browser simulates each fight itself, with the same engine. Bots that run in n8n (webhooks) and saved replay links need the server, so that version leaves them out.

It's built for a booth: put `https://softchris.github.io/battle-bots/play/qr.html` on a screen. People scan the code, turn their phone sideways and play. On a phone the game uses the whole screen: the moves sit in a strip on the left, you drag them onto the canvas with a finger, pinch to zoom, tap a node to change it, and pick your final blow with a tap.

After changing anything in `public/` or `src/`, rebuild the Pages copy and commit it:

```bash
node tools/build-pages.mjs     # writes docs/play/
```

## Quick start (no Docker)

Requires Node 20+ and an n8n instance (local, self-hosted or Cloud).

```bash
node server.js                      # arena on http://localhost:3000
```

Open http://localhost:3000, build your bot on the canvas and press **Ready**. No n8n is needed for that.

To fight with a bot that runs in n8n: import `n8n/starter-bot.json` (or a bot you exported from the game), activate it (**Publish** in n8n 2.x), choose **runs in n8n** next to the bot's name, and paste the **production** webhook URL (`.../webhook/battle-bot`).

To turn on node highlighting, give the arena read access to your n8n:

```bash
N8N_API_URL=http://localhost:5678 N8N_API_KEY=<key from n8n > Settings > n8n API> node server.js
```

The key needs the `workflow:read` and `execution:read` scopes. n8n must save successful executions (that's the default).

Choose **built-in bot** next to the bot's name to watch the reference strategies fight.

## Quick start (Docker)

`docker compose up -d` runs n8n and the arena on one machine. Use this for booths: nothing depends on the venue Wi-Fi.

```bash
docker compose up -d                                  # arena on http://localhost:3000, n8n on http://localhost:5678
ARENA_PORT=8080 docker compose up -d                  # the arena on another port
ARENA_PORT=8080 N8N_PORT=5679 docker compose up -d    # both on other ports
```

You can also set `ARENA_PORT` and `N8N_PORT` in a `.env` file next to `docker-compose.yml`, along with `N8N_API_KEY`. Values from the terminal win over `.env`. Paste your webhook URL with the n8n port you chose, for example `http://localhost:5679/webhook/battle-bot`. The arena rewrites it to reach the n8n container.

Setup steps are in the comments at the top of `docker-compose.yml`. `docker compose down` stops everything and keeps your n8n data. Add `-v` to delete it too.

## The contract

The arena POSTs this to your webhook every turn:

```json
{
  "turn": 12, "maxTurns": 200, "distance": 3,
  "you":   { "hp": 64, "maxHp": 100, "energy": 35, "position": 3, "burning": 0, "frozen": false, "lastAction": "laser", "history": ["..."] },
  "enemy": { "hp": 40, "maxHp": 120, "energy": 50, "position": 6, "burning": 2, "frozen": false, "lastAction": "energy-shield", "history": ["..."] },
  "rules": {
    "laneLength": 10, "laserRange": 5, "heavyRange": 1,
    "costs": { "advance": 5, "axe": 25, "flame": 18, "frost": 15, "laser": 15, "rocket": 30, "energy-shield": 10, "...": 0 },
    "weapons": { "rocket": { "type": "explosive", "minRange": 3, "range": 8, "damage": [22, 28] }, "...": {} },
    "shields": { "energy-shield": { "energy": "blocked", "explosive": "blocked" }, "...": {} },
    "burn": { "turns": 2, "damage": 6 }
  }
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
- Each weapon has a damage type. Each shield stops or halves some types, and none stops them all.
- The match goes on until someone falls. From turn 30 it's **sudden death**: the ropes go live and shock both bots every turn, 3 damage more each time, and shields don't help. If the shock would drop both at once, the one with the higher HP *percentage* hangs on with 1 HP.

| Action | Energy | Effect |
|---|---:|---|
| `advance` / `retreat` | 5 | Move 1 space. Bots can't pass each other. |
| `recharge` | 0 | +25 energy |
| `axe` | 25 | Melee: 26–32 damage at range ≤ 1 |
| `flame` | 18 | Fire: 9–13 damage at range ≤ 2, then the target burns for 2 turns (6 a turn) |
| `frost` | 15 | Ice: 8–12 damage at range ≤ 4, and the target is frozen: its next move fails |
| `laser` | 15 | Energy: 13–17 damage at range ≤ 5 |
| `rocket` | 30 | Explosive: 22–28 damage at range 3 to 8 (too close below 3) |
| `energy-shield` | 10 | Blocks lasers and rockets |
| `heat-shield` | 8 | Blocks flame and frost, and puts out a fire on you |
| `kinetic-shield` | 10 | Halves the axe and rockets |

Older names still work: `heavy` is the axe and `shield` is the energy shield, so existing workflows keep running.

Damage rolls are seeded, so the same seed with the same bots always replays the same fight.

## The campaign

| # | Enemy | Unlocks | The one change that beats it |
|---|---|---|---|
| 1 | Training Dummy | Advance, Laser, IF on `distance` | None: the starter plan wins |
| 2 | Plinker | Recharge, `you.energy` | Add *Low on energy? → Recharge* |
| 3 | Turtle | Flame, Axe | Change your laser check to *Flame range? (distance ≤ 2) → Flame* |
| 4 | Berserker | Frost, Retreat, `enemy.frozen` | Add *Frost range? (distance ≤ 4, energy ≥ 15) → Frost* |
| 5 | The Accountant | Rocket, Heat shield, `enemy.lastAction` | Add *Frozen? → Laser* |
| 6 | The Mimic (boss) | Switch, the other shields, every field | No fixed answer: use history, a Switch, or export and add a Code node or an AI Agent |

`npm test` checks that the plan you'd have after each lesson beats that opponent.

## Balance testing

```bash
npm run balance      # every reference strategy vs every enemy, 300 seeded matches each
npm test             # engine rules, canvas bots, and a check that every scouting recipe wins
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
public/index.html    the game page: build screen and fight screen
public/app.js        the game flow: try a turn, re-runs, fights, debrief and scouting
public/editor.js     the canvas editor (SVG), also used read-only on the fight screen
public/bot-engine.js runs a canvas bot (n8n workflow JSON) in the browser and on the server; export to n8n
public/arena3d.js    the 3D arena (Three.js from a CDN): ring, crowd, robots, weapons, shields, damage, knockouts
public/sfx.js        the arena's sound, synthesised with the Web Audio API
n8n/starter-bot.json starter workflow (one IF node)
scripts/balance.js   balance simulation
```

## Design decisions

- **Simulate, then replay.** The whole match runs first (about 40 webhook calls, a few seconds) and is animated afterwards. Webhook latency never affects play, and every match becomes a shareable replay at `/r/<id>`.
- **Renderer-agnostic replays.** Each turn records actions, outcomes, and the state before and after. The 2D lane and the 3D arena read the same JSON, and the 3D arena works out the battle damage from it, so scrubbing to any turn shows the same scars.
- **No custom nodes yet.** Webhook → logic → Respond to Webhook works on any n8n with nothing to install.

## Next steps

- **Multiplayer:** both controllers become webhooks. `runMatch` already takes two of them.
- **Enemy bots as n8n workflows,** so beating a boss unlocks "open its workflow".
- **Leaderboard and AI category.** Allow a longer `TURN_TIMEOUT_MS` for agent bots.

## Security note

The arena POSTs to whatever URL it's given. That's fine on a laptop or a booth network you control. Before hosting it publicly, add a URL allowlist.
