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


### Fuses
A fuse decides when a bomb goes off. <!-- kept: no blank line around this prose -->
- [FUSE-01] A short fuse halves the delay.

## Examples
- [BOMB-01] A bomb placed at 0:10 explodes at 0:13.
- [FUSE-01] A short-fuse bomb placed at 0:10 explodes at 0:11.5.

## Notes
<!-- Keep this hand-written note. -->
Shapes were added one at a time.
