---
schema: 1
id: speech.generation
kind: behavior
status: draft
title: Speech generation
paths:
  - "*.py"
---

## Intent
Turns text into speech.

## Requirements
- [SPEED-01] {observed} A requested speed outside the range 0.5 to 2.0 is moved to the nearest limit instead of being rejected.
- [LIBRARY-01] The library lists saved generations oldest first.

## Examples
- [SPEED-01] A request with speed 5 is generated at speed 2.0.
