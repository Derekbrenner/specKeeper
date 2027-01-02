---
schema: 1
id: keeper.citations
kind: behavior
status: draft
title: Renewing stale citations
paths:
  - src/pipeline/renew.ts
  - src/requirements/repair.ts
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
  CITE-01: { feature: citation-repair }
  CITE-02: { feature: citation-repair }
  CITE-03: { feature: citation-repair }
  CITE-04: { feature: citation-repair }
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
- [CITE-01] When a cited quote is no longer inside its cited lines but is elsewhere in the same file, the citation's line range is rewritten to where the quote is now, without a model.
- [CITE-02] When a cited quote is gone from its file and exactly one other file that Git reports as added, changed or renamed since the citation was recorded holds it, spec documents and files under `.speckeeper/` aside, the citation's path and lines are rewritten to that file; when several such files hold it the citation stays stale and the files are named.
- [CITE-03] Citations are repaired whenever code is cited for a rule, whenever spec edits are adopted, before a renewal asks a model, and by `speckeeper check --fix`; each repair is listed in the result with the place before and after, and only evidence files are written.
- [CITE-04] For a stale citation, the full view of its rule shows the change that removed the quote, as the lines Git has before and after it, when the commit the citation was recorded at is known.

## Examples
- [RENEW-01] With no stale rule it says so and starts no model. With LASER-01 stale and AUTOCANNON-01 not, only LASER-01 is looked at. A disputed rule is left to the person.
- [RENEW-02] A variable in the quoted line was renamed: the answer is that the code still does it, with the renamed line. The damage was changed from 10 to 12: the answer is that it no longer does.
- [RENEW-03] An answer quoting a line that is not in the file is dropped and the rule stays stale. After a renewal observed AUTOCANNON-01 is still observed and its document is unchanged byte for byte.
- [RENEW-04] After the damage became 12, LASER-01 stays stale and the report says the code now deals 12.
- [RENEW-05] In a project whose settings name opus, a renewal runs on sonnet, and with `--model opus` it runs on opus.
- [RENEW-06] `speckeeper renew --offline` lists the stale rules and what would be sent, and sends nothing. A cited file that is excluded is not read, and its rule is reported as not looked at.
- [RENEW-07] A teammate merges a refactor that renames a variable in two quoted lines: the next upkeep run renews both citations and pushes them without asking anyone.
- [CITE-01] LASER-01 cites `shots >= OVERHEAT_SHOTS` at src/combat/weapons.ts lines 20 to 21. Forty lines are added above it: after the next repair the evidence says lines 60 to 61 and the rule no longer carries a note that the quote moved.
- [CITE-02] src/combat/weapons.ts is split and the overheat check moves unchanged to src/combat/overheat.ts: LASER-01 now cites src/combat/overheat.ts lines 8 to 9 and is implemented, not stale. Had the same line also been in src/combat/legacy.ts, it would stay stale with both files named.
- [CITE-03] An agent cites code for OVERHEAT-02: the result also lists LASER-01 as repaired from src/combat/weapons.ts:20-21 to src/combat/weapons.ts:60-61, and no spec file changed.
- [CITE-04] `>=` was changed to `>` in the cited line: the rule's full view shows the line with `>=` as removed and the line with `>` as added, so the agent reads the change instead of searching for it.

## Boundaries

Renewal looks only at rules whose citation is already stale. Code that changed behavior while the quoted text stayed the same is found by sync. Renewal never rewrites, retires or disputes a rule.
