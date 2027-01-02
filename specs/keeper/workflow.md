---
schema: 1
id: keeper.workflow
kind: behavior
status: draft
title: From spec to plan to code
paths: [".claude/skills/**", "src/guide/**", "src/plans/**", "src/web/src/plans/**"]
links:
  - {rel: depends_on, target: keeper.requirements}
  - {rel: depends_on, target: keeper.agents}
  - {rel: related_to, target: keeper.authoring}
rule_tags:
  SKILL-01: { feature: workflow }
  SKILL-02: { feature: workflow }
  DRAFT-01: { feature: workflow }
  DRAFT-02: { feature: workflow }
  DRAFT-03: { feature: workflow }
  BUILD-01: { feature: workflow }
  BUILD-02: { feature: workflow }
  BUILD-03: { feature: workflow }
  BUILD-04: { feature: workflow }
  BUILD-05: { feature: workflow }
  BUILD-06: { feature: workflow }
  VIEW-01: { feature: plan-view }
  VIEW-02: { feature: plan-view }
  VIEW-03: { feature: plan-view }
  VIEW-04: { feature: plan-view }
  VIEW-05: { feature: plan-view }
  ONT-01: { feature: ontology }
  SKILL-03: { feature: ontology }
  BUILD-07: { feature: workflow }
  BUILD-08: { feature: workflow }
  BUILD-09: { feature: workflow }
  BUILD-10: { feature: workflow }
  BUILD-11: { feature: workflow }
  BUILD-12: { feature: workflow }
  VIEW-06: { feature: plan-view }
---

## Intent
A coding agent can take a request to agreed rules, a reviewed plan and finished code, and the spec is true at every step along the way. The spec says what must hold, the work list says what is left, and a plan says how and in what order it will be built.

## Requirements
- [SKILL-01] Two agent skills carry the flow, one that goes from a request to agreed rules and a written plan and one that builds a plan, and each can be used in a session that has not seen the other.
- [SKILL-02] The text of both skills ships with SpecKeeper, and an agent with its tools or a person on the command line gets the same text word for word in any project.
- [SKILL-03] A third skill, `spec-read`, tells an agent how to read a specification for a task: start at the domain model, load the part of it the task touches, and open single rules and whole documents only as the task needs them; it ships and is served word for word like the planning and building skills, and those two point to it for their reading step.
- [DRAFT-01] Planning records in the spec only rules the person asked for or agreed to, each with an example, keeps guesses as open questions, and stops for the person to review the plan before anything is built.
- [DRAFT-02] A plan is a dated Markdown file in a plans folder outside the specification, is never served as a rule, and is never read as source by a documentation or sync run.
- [DRAFT-03] A plan names its rules by address without repeating their text or their status, and gives the goal, the ordered slices with the files and tests of each, the risks and what is out of scope.
- [BUILD-01] Each planned rule is cited as its slice lands and its tests pass, never all together at the end.
- [BUILD-02] Large slices go to subagents that share one branch and one checkout, run at the same time only when they edit different files, never commit or switch branches, and cite only the rules of their own slice.
- [BUILD-03] The main agent reads the change of every slice, runs the tests again and corrects a wrong citation before it accepts the slice.
- [BUILD-04] When building shows that a rule is wrong, the agent building it changes the spec before the code, records the choice and its reason as a decision, and reports the change to the person at the end; nobody is waited for.
- [BUILD-05] After each slice the rules it made stale are found, and each is cited again only once the agent has checked that the code still does what the rule says.
- [BUILD-06] A plan is closed only when none of its rules is unimplemented or stale and its lasting choices are recorded as decisions; it is then marked done with the date and not maintained any more.
- [BUILD-07] When the last open rule of a plan's slice is cited, the result of that call says that the slice is fully cited and asks for two answers: the decisions made while building it, or that there were none, and the changes to the domain model, or that there were none.
- [BUILD-08] That result names the concepts and transitions of the domain model that cite code in the files the slice's rules cite, and the slice's rules that name no concept.
- [BUILD-09] An agent answers for a slice in one call, saying for decisions and for the domain model whether they were recorded or there were none; the answer is kept with the project, the list of plans and the check show a fully cited slice as unanswered until then, and nothing is refused meanwhile.
- [BUILD-10] A subagent may record decisions and may add or reword rules in the documents its slice covers when building forces the choice, reports each one, and never changes a rule outside its slice; the main agent reads each such change in its review and keeps, rewords or reverts it.
- [BUILD-11] The domain model is updated in the review of each slice by the main agent alone, itself or through one subagent at a time.
- [BUILD-12] Unless the person said otherwise, the main agent commits each accepted slice's code together with its spec and evidence files, and nothing that is not the slice's.
- [VIEW-01] The workspace has a Plans section that lists the project's plans, newest first, with the title, date and status of each and how many of its rules are implemented.
- [VIEW-02] Opening a plan shows its text and its slices in order, each with the rules it names, their wording and their present status, and each rule leads to its own page.
- [VIEW-03] The progress of a plan is worked out from the rules it names each time it is shown and is never written in the plan, and the page follows changes while it is open.
- [VIEW-04] A plan that names a rule which no longer exists, or that cannot be read as a plan, is still listed and shown as text with what is wrong.
- [VIEW-05] The same list of plans and their progress is available on the command line and to agents, and showing plans changes no file.
- [VIEW-06] The check advises when a plan that is not marked done names only rules that are implemented, and the list of plans shows for each slice how many of its rules are implemented.
- [ONT-01] The `spec-plan` and `spec-build` skills call `list_domain` and `check_impact` first, maintain concepts, actors, transitions and `invariants` links in the `domain` document via `record_domain` without human-only gates while keeping feature rules in their owning documents, check referenced invariants when reviewing each slice, and keep both skill texts identical across the CLI and MCP.

## Examples
- [SKILL-01] A plan written on Monday is built on Tuesday in a new session that is given only the plan's file name.
- [SKILL-02] In a project that has no skill files, an agent asks SpecKeeper how to build a plan and receives the same text the command line prints.
- [DRAFT-01] The person asks for a laser overheat and the agent thinks shields should overheat too: the laser rule is recorded, the shield idea becomes an open question, and no code is written until the plan is approved.
- [DRAFT-02] plans/2026-12-29-overheat.md appears in no list of documents and in no combined view, and a sync of the commit that adds it sends none of it to a model.
- [DRAFT-03] A slice reads "combat.weapons#OVERHEAT-01, in the weapons module, with a new test". When the rule is reworded later, the plan contradicts nothing.
- [BUILD-01] After the first of three slices, its two rules show as implemented and the other five are still on the work list.
- [BUILD-02] Two slices that both edit the settings file run one after the other. Two that touch no common file run together, and each marks its own rules.
- [BUILD-03] A subagent cites a line that logs the overheat instead of the line that stops the shot: the main agent cites the right line before going on.
- [BUILD-04] A subagent finds that a limit of 5 shots cannot work with burst fire. It rewords the rule to 6, records why as a decision, then writes the code, and the person reads the change in the final report.
- [BUILD-05] Renaming a variable makes LASER-01 stale: the agent reads the code, sees the same damage and cites the new line. Had the damage changed, it would report that instead.
- [BUILD-06] With one planned rule still unimplemented, the agent reports the plan as open and names the rule.
- [VIEW-01] Two plans show: one approved with 4 of 12 rules implemented, and an older one marked done with 7 of 7.
- [VIEW-02] The second slice shows OVERHEAT-01 as not implemented and OVERHEAT-02 as implemented with a test created, and choosing OVERHEAT-01 opens that rule.
- [VIEW-03] A subagent marks OVERHEAT-01 implemented: the open page goes from 4 of 12 to 5 of 12 and the plan's file is unchanged.
- [VIEW-04] A plan names OVERHEAT-01, which was superseded by OVERHEAT-03: the slice says that the rule was replaced and by which. A file without a status is listed with that note.
- [VIEW-05] `speckeeper plans` lists both plans with their counts, and `speckeeper plans 2026-12-29-overheat` shows its slices.
- [ONT-01] When planning a new command, `spec-plan` calls `list_domain` and `check_impact`, adds the transition to `app.domain` pointing to the new rule in its owning feature document, and writes the plan slices.
- [SKILL-03] Asked what happens when gravel lands on a player in bomberman, an agent with `spec-read` loads the outline of the world, then `player` and `block` with their neighbours, then opens `game.arena#GRAVEL-02`, and reads no other document; in a project without skill files `speckeeper guide read` prints the same text.
- [BUILD-07] Slice 3 names four rules and three are cited. Citing the fourth returns, beside the citation, that slice 3 of plans/2026-12-29-overheat.md is fully cited and that its decisions and domain model answers are open.
- [BUILD-08] The slice's rules cite src/combat/weapons.ts, which the concept weapon and the transition overheat also cite: both are named, and OVERHEAT-03, which mentions no concept, is listed as naming none.
- [BUILD-09] The agent answers slice 3 with decisions recorded and domain model unchanged: the plan no longer shows slice 3 as unanswered. Before the answer, citing rules of slice 4 worked as usual.
- [BUILD-10] A subagent finds that the overheat limit must count a burst as one shot. It rewords OVERHEAT-01, records the decision with its reason, builds and cites the new wording, and lists the change in its report; the main agent reads it and keeps it.
- [BUILD-11] Two slices ran side by side and both changed what a weapon stores: neither subagent touched the domain model, and the main agent records both changes after reviewing them.
- [BUILD-12] Slice 2 is accepted while another session's edit to README.md is uncommitted: the commit holds the slice's three source files, its test and the evidence file, and README.md stays uncommitted.
- [VIEW-06] plans/2026-12-29-overheat.md is still a draft and all 7 of its rules are implemented: the check advises that the plan can be closed. Its detail shows slice 1 with 3 of 3 and slice 2 with 4 of 4.

## Flow

1. The agent agrees the rules with the person and records them: confirmed and unimplemented.
2. It reads the work list and the code, writes a plan and stops for the person to review it.
3. It builds the plan slice by slice, itself or through subagents, and each rule is cited as its code lands.
4. It reviews each slice, repairs citations the slice broke, answers for the slice's decisions and domain model, and reports any rule that proved wrong and was changed.
5. It closes the plan: nothing planned is left unimplemented or stale, lasting choices are recorded as decisions, and the plan is marked done.

## Boundaries

SpecKeeper does not run the agents and does not edit plans. It reads a plan only to show it: a plan is never part of the specification, and its progress is nothing more than the implementation status of the rules it names.
