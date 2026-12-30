---
schema: 1
id: combat.bombs
kind: behavior
status: draft
title: Bombs
---

## Intent
Say when a bomb goes off and what its blast reaches.

## Requirements
- [BOMB-01] A bomb explodes three seconds after it is placed.

### Blast shapes

Every shape starts at the bomb's tile and stops at the first wall. No shape reaches
further than the bomb's range.

- [SHAPE-01] A cross blast reaches the same distance in four directions.
- [SHAPE-02] A line blast reaches only along the way the player faced.
- [SHAPE-03] A square blast covers every tile within the range.
- [SHAPE-04] {observed} A ring blast leaves the bomb's own tile untouched.
- [SHAPE-05] {observed} A diagonal blast reaches along the four diagonals.

### Fuses
A fuse decides when a bomb goes off. <!-- kept: no blank line around this prose -->
- [FUSE-01] A short fuse halves the delay.

### Chain reactions

A blast that reaches another bomb sets it off.

- [CHAIN-01] A bomb hit by a blast explodes on the next tick.

## Examples
- [BOMB-01] A bomb placed at 0:10 explodes at 0:13.
- [SHAPE-01] With range 2, a cross blast reaches two tiles up, down, left and right.
- [SHAPE-02] A player facing east places a line bomb: only tiles to the east burn.
- [SHAPE-03] With range 1, a square blast covers nine tiles.
- [SHAPE-04] A crate on the bomb's own tile survives a ring blast.
- [SHAPE-05] With range 2, a diagonal blast reaches eight tiles.
- [FUSE-01] A short-fuse bomb placed at 0:10 explodes at 0:11.5.
- [CHAIN-01] Two bombs side by side explode one tick apart.

## Notes
<!-- Keep this hand-written note. -->
Shapes were added one at a time.
