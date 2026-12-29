---
schema: 1
id: combat.weapons
kind: behavior
status: draft
title: Weapon resolution
paths:
  - src/combat/**
---

## Intent
Resolve weapon fire into damage at a predictable tick.

## Requirements
- [HIT-01] {observed} A shot that misses deals no damage.
- [LASER-01] {observed} A laser hit applies its damage one tick after it is fired.
- [AUTOCANNON-01] {observed} An autocannon hit applies its damage three ticks after it is fired.

## Examples
- [HIT-01] Given a laser shot that misses, target health is unchanged.
- [LASER-01] Given a laser hit on tick 42, target health drops by 10 on tick 43.
- [AUTOCANNON-01] Given an autocannon hit on tick 42, target health drops by 4 on tick 45.
