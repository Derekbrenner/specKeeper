export interface Target {
  health: number;
}

export interface World {
  tick: number;
  pending: { tick: number; target: Target; damage: number }[];
}

export const LASER_DAMAGE = 10;
export const AUTOCANNON_DAMAGE = 4;
export const AUTOCANNON_TRAVEL_TICKS = 3;

export function fireLaser(world: World, target: Target, hit: boolean): void {
  if (!hit) return;
  target.health -= LASER_DAMAGE;
}

export function fireAutocannon(world: World, target: Target, hit: boolean): void {
  if (!hit) return;
  world.pending.push({ tick: world.tick + AUTOCANNON_TRAVEL_TICKS, target, damage: AUTOCANNON_DAMAGE });
}

export function step(world: World): void {
  world.tick += 1;
  const due = world.pending.filter((p) => p.tick <= world.tick);
  world.pending = world.pending.filter((p) => p.tick > world.tick);
  for (const p of due) p.target.health -= p.damage;
}
