---
schema: 1
id: keeper.citations
kind: behavior
status: draft
title: Renewing stale citations
paths:
  - src/pipeline/renew.ts
  - src/model/renew.ts
  - src/cli/renew.ts
links:
  - {rel: depends_on, target: keeper.requirements}
  - {rel: depends_on, target: keeper.privacy}
  - {rel: related_to, target: keeper.git}
  - {rel: related_to, target: keeper.upkeep}
rule_tags:
  RENEW-01: { feature: renewal }
  RENEW-02: { feature: renewal }
  RENEW-03: { feature: renewal }
  RENEW-04: { feature: renewal }
  RENEW-05: { feature: renewal }
  RENEW-06: { feature: renewal }
  RENEW-07: { feature: [renewal, upkeep] }
---

## Intent
Ordinary refactoring edits quoted code without changing what it does. Those citations are renewed by a small unattended job, so that a stale rule left on the list means something a person or a sync has to look at.

## Requirements
- [RENEW-01] `speckeeper renew` finds the confirmed and observed rules whose citation is stale without a model, looks at those or at the ones a person names, and sends nothing when there are none.
- [RENEW-02] For each stale rule a model reads the rule, its examples, the old citation and the present code, and answers that the code still does what the rule says, with the lines that show it, that it no longer does, or that it cannot tell.
- [RENEW-03] A renewed citation is recorded only when its file, lines and quote are verified against the code, and changes only the rule's evidence, never its text, examples, label or origin.
- [RENEW-04] A rule whose code no longer does what it says, or that the model cannot judge, stays stale and is reported with the reason.
- [RENEW-05] Renewal uses the model Sonnet unless the person names another for the run, whatever model the project uses for its other requests.
- [RENEW-06] Renewal shows what it will send and follows the same exclusions, redaction and consent as other model requests, and it is recorded as a run with its cost.
- [RENEW-07] Upkeep renews the citations that are stale after its audit, unattended and within the same daily spend limit.

## Examples
- [RENEW-01] With no stale rule it says so and starts no model. With LASER-01 stale and AUTOCANNON-01 not, only LASER-01 is looked at. A disputed rule is left to the person.
- [RENEW-02] A variable in the quoted line was renamed: the answer is that the code still does it, with the renamed line. The damage was changed from 10 to 12: the answer is that it no longer does.
- [RENEW-03] An answer quoting a line that is not in the file is dropped and the rule stays stale. After a renewal observed AUTOCANNON-01 is still observed and its document is unchanged byte for byte.
- [RENEW-04] After the damage became 12, LASER-01 stays stale and the report says the code now deals 12.
- [RENEW-05] In a project whose settings name opus, a renewal runs on sonnet, and with `--model opus` it runs on opus.
- [RENEW-06] `speckeeper renew --offline` lists the stale rules and what would be sent, and sends nothing. A cited file that is excluded is not read, and its rule is reported as not looked at.
- [RENEW-07] A teammate merges a refactor that renames a variable in two quoted lines: the next upkeep run renews both citations and pushes them without asking anyone.

## Boundaries

Renewal looks only at rules whose citation is already stale. Code that changed behavior while the quoted text stayed the same is found by sync. Renewal never rewrites, retires or disputes a rule.
