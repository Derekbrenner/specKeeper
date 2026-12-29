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
- [AUTOCANNON-01] {observed} An autocannon hit applies its damage three ticks after it is fired.
- [LASER-02] A laser hit applies its damage one tick after it is fired.

## Examples
- [HIT-01] Given a laser shot that misses, target health is unchanged.
- [AUTOCANNON-01] Given an autocannon hit on tick 42, target health drops by 4 on tick 45.
- [LASER-02] Given a laser hit on tick 42, target health drops by 10 on tick 43.

## History
- [LASER-01] {superseded LASER-02} A laser hit applies its damage on the tick it is fired.
- [LASER-01] Given a laser hit on tick 42, target health drops by 10 on tick 42.
