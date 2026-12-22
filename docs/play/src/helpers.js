// Small helpers shared by the enemy bots and the reference players.
// Each reads only the game state a bot receives, so the same logic fits in an n8n IF, Switch or Code node.

export const can = (v, a) => v.you.energy >= v.rules.costs[a];
export const inRange = (v, w) => v.distance >= v.rules.weapons[w].minRange && v.distance <= v.rules.weapons[w].range;
export const usable = (v, w) => inRange(v, w) && can(v, w);
// Would the enemy's last shield stop (or halve) this weapon if they raise it again?
export const theyGuard = (v, w) => !!v.rules.shields[v.enemy.lastAction]?.[v.rules.weapons[w].type];
// The shield that best answers a weapon type.
export const SHIELD_FOR = { energy: 'energy-shield', explosive: 'energy-shield', fire: 'heat-shield', ice: 'heat-shield', melee: 'kinetic-shield' };
export const typeOf = (v, action) => v.rules.weapons[action]?.type ?? null;
