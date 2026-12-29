---
schema: 1
id: combat.weapons
kind: behavior
status: accepted
title: Weapon resolution
---

## Intent
Make weapon timing predictable.

## Requirements
- [HIT-01] A missed shot deals no direct damage.
- [LASER-01] A valid laser hit applies damage on the firing tick.

## Examples
- [HIT-01] Given a miss, target health stays unchanged.
- [LASER-01] Given a valid laser hit on tick 42, target health decreases on tick 42.

## Rationale
<!-- Keep this hand-written note. -->
Timing should be clear to players.
