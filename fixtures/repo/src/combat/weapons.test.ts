import assert from "node:assert/strict";
import { test } from "node:test";
import { fireAutocannon, fireLaser, step, type World } from "./weapons.ts";

const world = (): World => ({ tick: 42, pending: [] });

test("missed laser deals no damage", () => {
  const target = { health: 100 };
  fireLaser(world(), target, false);
  assert.equal(target.health, 100);
});

test("laser damages on the firing tick", () => {
  const w = world();
  const target = { health: 100 };
  fireLaser(w, target, true);
  assert.equal(w.tick, 42);
  assert.equal(target.health, 90);
});

test("autocannon damage arrives three ticks later", () => {
  const w = world();
  const target = { health: 100 };
  fireAutocannon(w, target, true);
  step(w);
  step(w);
  assert.equal(target.health, 100);
  step(w);
  assert.equal(w.tick, 45);
  assert.equal(target.health, 96);
});
