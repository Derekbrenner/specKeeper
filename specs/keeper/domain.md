---
schema: 1
id: keeper.domain
kind: domain
status: draft
title: Domain model
links:
  - {rel: related_to, target: keeper.product}
---

## Intent
The words this specification is written in: the concepts the product is about, with their stored state and the rules that always hold for them, the actors, and the transitions between states with the rules that govern each. The rules themselves stay in the documents that own them; the model below points to them by address.

## Requirements

## Examples

## Model

```yaml
concepts:
  project:
    kind: entity
    name: project
    identity: Its project ID; among the tracked projects, its registry ID
    state:
      tracking: [untracked, tracked]
    relations:
      has:
        to: specification
        cardinality: one
      records:
        to: run
        cardinality: many
      has_plans:
        to: plan
        cardinality: many
    summary: A folder whose code is described by one specification and that SpecKeeper is set up in, with its own settings such as the spec root, exclusions and review mode. It can be on the user's list of tracked projects.
  specification:
    kind: entity
    name: specification
    aliases: [spec]
    identity: The project it belongs to
    relations:
      consists_of:
        to: document
        cardinality: many
    summary: All the documents of one project taken together, kept as Markdown files under the spec root. Its size is worked out in characters and estimated tokens.
  document:
    kind: entity
    name: document
    aliases: [spec document]
    identity: A document ID that is unique in the project and survives moving the file
    state:
      status: [draft, accepted, superseded, retired]
    relations:
      owns:
        to: rule
        cardinality: many
      divided_into:
        to: sub-section
        cardinality: many
      depends_on:
        to: document
        cardinality: many
      refines:
        to: document
        cardinality: many
      related_to:
        to: document
        cardinality: many
    invariants: [keeper.format#DOC-16]
    summary: One Markdown file of the specification with front matter, prose, rules, examples and history. Its kind is product, domain, behavior, architecture, implementation or decision, and it can name the code paths it covers.
  sub-section:
    kind: entity
    name: sub-section
    identity: Its name within its document
    relations:
      groups:
        to: rule
        cardinality: many
    summary: A named group of rules under a level 3 heading in a document's Requirements, with an optional description of what its rules have in common.
  rule:
    kind: entity
    name: rule
    identity: "Its address: the owning document's ID and a local ID whose number, when allocated, is unique in the project; a bare ID names it when no other document has a rule in force with that ID."
    state:
      label: [observed, confirmed, disputed, superseded, retired]
    derived:
      implementation_status: [unimplemented, implemented, test-named, stale]
      change: [new, changed]
    relations:
      backed_by:
        to: evidence
        cardinality: one
      refines:
        to: rule
        cardinality: one
      tagged_with:
        to: tag
        cardinality: many
    invariants: [keeper.product#TRUST-02, keeper.format#DOC-03, keeper.git#GIT-09, keeper.requirements#ADDR-04]
    summary: One statement of what the product does or must do, owned by one document. An observed rule describes behavior read from the code, a confirmed rule is intent, and a superseded or retired rule is kept in History.
  tag:
    kind: value
    name: tag
    summary: "A value in a named dimension, such as feature: combat, given to one rule or to every rule of a document."
  evidence:
    kind: entity
    name: evidence
    identity: The address of the rule it belongs to
    relations:
      details:
        to: dispute
        cardinality: one
    invariants: [keeper.format#DOC-07]
    summary: "The committed record kept beside the Markdown of where a rule came from: its origin, who entered it and through what, the commit, citations, tests and a digest of the text as written."
  dispute:
    kind: entity
    name: dispute
    identity: The rule it is about
    state:
      status: [open, regression]
    relations:
      concerns:
        to: rule
        cardinality: one
    summary: A recorded conflict between a confirmed rule and a code change, with the commit, path, hunk, behavior before and after and a proposed replacement. It waits for a person to settle it, and can be kept as a known regression.
  rejection:
    kind: entity
    name: rejection
    identity: The ID and text of the rejected rule
    summary: The record that an observed rule was rejected, with digests of its text and cited lines, so that it is not proposed again while those lines are unchanged.
  code-to-remove:
    kind: entity
    name: code to remove
    identity: The removed rule it came from
    relations:
      left_by:
        to: rule
        cardinality: one
    summary: A work list entry left by a confirmed rule that was removed while the code it cited is still there. It lasts until the quotes are gone or a person dismisses it.
  decision:
    kind: entity
    name: decision
    identity: Its title, whatever the case
    relations:
      concerns:
        to: rule
        cardinality: many
    invariants: [keeper.authoring#DECIDE-01]
    summary: "A recorded choice: what it is today, why, what depends on it and where to change it. It lives in the project's one decisions document."
  domain-model:
    kind: entity
    name: domain model
    identity: The project it belongs to
    relations:
      written_in:
        to: document
        cardinality: one
    invariants: [keeper.format#ONT-01]
    summary: "The project's vocabulary, written as YAML in the Model section of its one domain document: concepts, actors and transitions, pointing to rules by address."
  run:
    kind: entity
    name: run
    identity: Its run ID
    state:
      outcome: [running, declined, dry-run, cancelled, failed]
      approval: [pending, approved, not-required, declined]
    relations:
      belongs_to:
        to: project
        cardinality: one
      wrote:
        to: document
        cardinality: many
    invariants: [keeper.product#SEE-01]
    summary: One recorded execution of a command or agent tool, with its trigger, times, commit range, model, tokens, estimated cost, diff and outcome.
  import:
    kind: entity
    name: import
    identity: The run it is recorded as
    relations:
      recorded_as:
        to: run
        cardinality: one
      documents:
        to: feature
        cardinality: many
    summary: A run of speckeeper document that reads existing code and writes observed rules from it, either adding to the specification or overwriting it.
  feature:
    kind: entity
    name: feature
    identity: Its name in the project's feature list
    relations:
      documented_in:
        to: document
        cardinality: one
    summary: A part of the product a user would name, mapped to the folders, files and tests that make it up, and documented in one document.
  claim:
    kind: value
    name: claim
    summary: A statement the experimental extract command derives from a document's prose and reports as supported, contradicted, not found in the code, unverified or not checkable.
  documentation-job:
    kind: entity
    name: documentation job
    identity: The run it is recorded as
    relations:
      recorded_as:
        to: run
        cardinality: one
      holds:
        to: writing-lock
        cardinality: one
    summary: A run of speckeeper describe in which a headless Claude Code agent documents the whole project by itself, holding the writing lock from start to end.
  sync:
    kind: entity
    name: sync
    identity: The run it is recorded as
    relations:
      recorded_as:
        to: run
        cardinality: one
      starts_from:
        to: last-synced-commit
        cardinality: one
    summary: "A run that compares the code changed since the last synced commit with the rules and applies the outcome: it updates observed rules and disputes confirmed ones."
  last-synced-commit:
    kind: entity
    name: last synced commit
    aliases: [checkpoint]
    identity: The branch it is kept for
    summary: The commit up to which a branch has been synced, kept on this machine only.
  automatic-sync:
    kind: entity
    name: automatic sync
    identity: The project it is set for
    state:
      mode: [off, on, paused]
    relations:
      starts:
        to: sync
        cardinality: many
    summary: The opt-in setting that has the running workspace start a sync whenever HEAD moves, within a daily spend limit. It never commits.
  upkeep:
    kind: entity
    name: upkeep
    identity: The project it is turned on for
    state:
      mode: [off, on]
    derived:
      standing: [waiting, due]
    relations:
      performs:
        to: sync
        cardinality: many
      renews_through:
        to: renewal
        cardinality: many
      rechecks_through:
        to: recheck
        cardinality: many
    invariants: [keeper.upkeep#UPKEEP-03]
    summary: The opt-in unattended job that follows one branch of the Git remote, audits each code change against the specification in its own worktree and pushes the spec updates, within a daily spend limit.
  audit:
    kind: entity
    name: audit
    identity: The run it is recorded as
    relations:
      recorded_as:
        to: run
        cardinality: one
    invariants: [keeper.audit#AUDIT-08]
    summary: A run in which a model reads the whole specification together and corrects what it finds in observed rules, listing suggestions for the rest. The last one can be undone.
  renewal:
    kind: entity
    name: renewal
    identity: The run it is recorded as
    relations:
      recorded_as:
        to: run
        cardinality: one
    summary: A run in which a model checks rules with stale citations against the present code and records new citations where the code still does what the rule says.
  pair:
    kind: entity
    name: pair
    identity: The rule and the test it joins
    state:
      verdict: [never-checked, still-checks, no-longer, cannot-tell, dismissed]
    derived:
      recheck: [not-needed, needed]
    relations:
      joins:
        to: rule
        cardinality: one
    summary: A rule and one test cited for it, with the rule's wording, examples and test content as they were when last compared. It never says that the test passes.
  recheck:
    kind: entity
    name: recheck
    identity: The run it is recorded as
    relations:
      recorded_as:
        to: run
        cardinality: one
      compares:
        to: pair
        cardinality: many
    invariants: [keeper.checks#CHECK-05]
    summary: A run in which a model reads a rule, its examples and a cited test and answers whether the test still checks the rule.
  session:
    kind: entity
    name: session
    identity: Its session ID
    invariants: [keeper.product#GIT-01]
    summary: An imported transcript of work with an agent, made of ordered events by the user, the assistant or a tool. It is stored locally and only supports what commits show.
  plan:
    kind: entity
    name: plan
    identity: Its file in the plans folder
    state:
      status: [unapproved, approved, done]
    relations:
      ordered_into:
        to: slice
        cardinality: many
      names:
        to: rule
        cardinality: many
    invariants: [keeper.workflow#DRAFT-02]
    summary: "A dated Markdown file outside the specification that says how agreed rules will be built: the goal, ordered slices, risks and what is out of scope. Its progress is worked out from the rules it names."
  slice:
    kind: entity
    name: slice
    identity: Its place in its plan
    state:
      answer: [unanswered, answered]
    relations:
      builds:
        to: rule
        cardinality: many
    summary: One ordered step of a plan, with the rules it builds and its files and tests. Once fully cited it asks whether decisions and domain model changes were recorded.
  skill:
    kind: entity
    name: skill
    identity: Its name
    summary: "A text shipped with SpecKeeper that tells an agent how to plan, build or read from a specification: spec-plan, spec-build and spec-read."
  writing-lock:
    kind: entity
    name: writing lock
    identity: The project it locks
    invariants: [keeper.apply#APP-05]
    summary: The lock file that lets only one writing command work on a project at a time. A lock whose process no longer exists is recovered.
actors:
  person:
    name: person
    aliases: [developer]
    summary: Whoever owns the project and uses SpecKeeper through the command line or the workspace. Only a person confirms observed rules and settles disputes.
  agent:
    name: agent
    aliases: [coding agent]
    summary: A coding agent, such as Claude Code, that reads and writes the specification through SpecKeeper's tools, whether as main agent, subagent or headless.
  model:
    name: model
    summary: The language model SpecKeeper sends requests to through headless Claude Code. Its answers are data that is checked before anything is written.
  scheduler:
    name: scheduler
    summary: A timer outside SpecKeeper that can start upkeep.
transitions:
  track-project:
    concept: project
    axis: tracking
    from: untracked
    to: tracked
    actors: [person, agent]
    rules: [keeper.workspace#UI-10, keeper.workspace#UI-11, keeper.workspace#UI-20, keeper.agents#MCP-12]
    summary: A folder is set up where needed and put on the list of tracked projects.
  drop-project:
    concept: project
    axis: tracking
    from: tracked
    to: untracked
    actors: [person]
    rules: [keeper.workspace#UI-11, keeper.agents#MCP-10]
    summary: The project leaves the list and nothing in its folder changes.
  create-document:
    concept: document
    axis: status
    to: draft
    actors: [import]
    touches: [rule, evidence]
    rules: [keeper.document#NEW-04]
    summary: An import writes its surviving rules in a draft document.
  remove-document:
    concept: document
    actors: [agent]
    touches: [rule, evidence]
    rules: [keeper.authoring#PROSE-03]
    summary: A document with no rule in force and no link to it is deleted with its evidence.
  record-observed-rule:
    concept: rule
    axis: label
    to: observed
    actors: [import, sync, upkeep, agent]
    touches: [document, evidence]
    rules: [keeper.document#NEW-04, keeper.git#GIT-05, keeper.upkeep#UPKEEP-06, keeper.authoring#BATCH-01]
    summary: Behavior read from the code is written as a rule with verified citations.
  add-confirmed-rule:
    concept: rule
    axis: label
    to: confirmed
    actors: [person, agent]
    touches: [document, evidence]
    rules: [keeper.requirements#REQ-05, keeper.authoring#BATCH-02, keeper.product#TRUST-02]
    summary: A rule the person asked for is added as confirmed and starts unimplemented.
  copy-rule:
    concept: rule
    axis: label
    to: confirmed
    actors: [person]
    touches: [project, document, evidence]
    rules: [keeper.requirements#REQ-08, keeper.requirements#REQ-09]
    summary: A rule carried over from another project arrives confirmed and unimplemented.
  confirm-rule:
    concept: rule
    axis: label
    from: observed
    to: confirmed
    actors: [person]
    touches: [evidence]
    rules: [keeper.document#NEW-08, keeper.workspace#UI-04, keeper.agents#MCP-10]
    summary: A person accepts an observed rule as intent.
  confirm-rule-from-session:
    concept: rule
    axis: label
    from: observed
    to: confirmed
    actors: [person]
    touches: [session, evidence]
    rules: [keeper.capture#CAP-03, keeper.capture#CAP-04]
    summary: An observed rule is promoted because the person explicitly stated that decision in an imported session.
  dispute-rule:
    concept: rule
    axis: label
    from: confirmed
    to: disputed
    actors: [sync, upkeep]
    touches: [dispute, evidence]
    rules: [keeper.git#GIT-05, keeper.upkeep#UPKEEP-06, keeper.requirements#REQ-07]
    summary: A code change contradicts a confirmed rule, whose text stays untouched.
  dismiss-dispute:
    concept: rule
    axis: label
    from: disputed
    to: confirmed
    actors: [person]
    touches: [dispute]
    rules: [keeper.git#GIT-06]
    summary: A person dismisses the dispute with a reason and the rule stands.
  clear-restored-regression:
    concept: rule
    axis: label
    from: disputed
    to: confirmed
    actors: [sync]
    touches: [dispute]
    rules: [keeper.git#GIT-06]
    summary: A later sync finds the behavior of a known regression restored and clears the marker.
  accept-disputed-change:
    concept: rule
    axis: label
    from: disputed
    to: superseded
    actors: [person]
    touches: [dispute]
    rules: [keeper.git#GIT-06, keeper.format#DOC-03]
    summary: A person says the change was intended, and a new confirmed rule takes the old one's place.
  reword-confirmed-rule:
    concept: rule
    axis: label
    from: confirmed
    to: superseded
    actors: [person]
    touches: [evidence]
    rules: [keeper.requirements#PLAN-01, keeper.requirements#PLAN-02, keeper.format#DOC-03]
    summary: The old wording moves to History and the new wording is confirmed and unimplemented.
  retire-observed-rule:
    concept: rule
    axis: label
    from: observed
    to: retired
    actors: [sync, upkeep]
    rules: [keeper.git#GIT-05, keeper.upkeep#UPKEEP-06]
    summary: The behavior an observed rule describes is gone from the code, so the rule moves to History.
  remove-confirmed-rule:
    concept: rule
    axis: label
    from: confirmed
    to: retired
    actors: [person]
    touches: [code-to-remove]
    rules: [keeper.requirements#PLAN-03, keeper.format#DOC-03]
    summary: A rule in force is removed at a person's request, leaving code to remove while its cited code is still there.
  reject-rule:
    concept: rule
    axis: label
    from: observed
    actors: [person]
    touches: [rejection]
    rules: [keeper.document#NEW-10, keeper.format#DOC-11]
    summary: An observed rule and its examples are removed and the rejection is recorded.
  remove-rule-in-audit:
    concept: rule
    axis: label
    from: observed
    actors: [audit]
    touches: [rejection]
    rules: [keeper.audit#AUDIT-06, keeper.audit#AUDIT-08]
    summary: An audit removes an observed rule that is no requirement of the product.
  cite-code:
    concept: evidence
    actors: [person, agent]
    touches: [rule]
    rules: [keeper.requirements#REQ-02, keeper.requirements#PLAN-05, keeper.requirements#MARK-03]
    summary: The code and tests that implement a confirmed rule are checked and recorded.
  mark-implemented:
    concept: evidence
    actors: [person, agent]
    touches: [rule]
    rules: [keeper.requirements#MARK-01, keeper.requirements#MARK-02]
    summary: Rules are marked implemented without citing code, or not implemented again.
  renew-citation:
    concept: evidence
    actors: [renewal, upkeep]
    touches: [rule]
    rules: [keeper.citations#RENEW-03, keeper.citations#RENEW-07]
    summary: A stale citation is replaced by verified lines of the present code.
  raise-dispute:
    concept: dispute
    axis: status
    to: open
    actors: [sync, upkeep]
    touches: [rule]
    rules: [keeper.git#GIT-05, keeper.upkeep#UPKEEP-06]
    summary: A dispute is recorded with the change that contradicts the rule.
  keep-as-regression:
    concept: dispute
    axis: status
    from: open
    to: regression
    actors: [person]
    touches: [rule]
    rules: [keeper.git#GIT-06]
    summary: A person keeps the rule and lists the change as a known regression.
  dismiss-code-to-remove:
    concept: code-to-remove
    actors: [person]
    rules: [keeper.requirements#PLAN-03]
    summary: A person takes the entry off the work list although the code is still there.
  maintain-domain-model:
    concept: domain-model
    actors: [person, agent, import, sync, audit]
    touches: [rule]
    rules: [keeper.authoring#ONT-01, keeper.document#ONT-02, keeper.document#ONT-03, keeper.git#ONT-01, keeper.audit#ONT-01]
    summary: Entries of the domain model are written, updated or removed after their citations and rule addresses are checked.
  start-run:
    concept: run
    axis: outcome
    to: running
    actors: [person, agent, automatic-sync, upkeep, scheduler]
    rules: [keeper.product#SEE-01, keeper.review#REV-07, keeper.workspace#UI-09, keeper.upkeep#UPKEEP-02]
    summary: A command, tool or automatic job begins and is recorded.
  ask-approval:
    concept: run
    axis: approval
    to: pending
    actors: [person]
    rules: [keeper.privacy#PRV-02, keeper.workspace#UI-08]
    summary: A run the person started shows what would be sent and waits for an answer.
  approve-run:
    concept: run
    axis: approval
    from: pending
    to: approved
    actors: [person]
    rules: [keeper.privacy#PRV-02, keeper.workspace#UI-08]
    summary: The person agrees to what will be sent.
  waive-approval:
    concept: run
    axis: approval
    from: pending
    to: not-required
    actors: [person]
    rules: [keeper.audit#AUDIT-02, keeper.document#ONT-04]
    summary: The person gave --yes, so the run goes on without asking.
  decline-approval:
    concept: run
    axis: approval
    from: pending
    to: declined
    actors: [person]
    rules: [keeper.citations#RENEW-06, keeper.document#NEW-02]
    summary: The person does not agree to what would be sent.
  end-declined-run:
    concept: run
    axis: outcome
    from: running
    to: declined
    actors: [person]
    rules: [keeper.document#NEW-02, keeper.document#DESCRIBE-02]
    summary: A run without approval ends before anything is sent.
  end-dry-run:
    concept: run
    axis: outcome
    from: running
    to: dry-run
    actors: [person]
    rules: [keeper.review#REV-04, keeper.audit#AUDIT-02]
    summary: A run asked to be dry shows what it would do and writes nothing.
  cancel-run:
    concept: run
    axis: outcome
    from: running
    to: cancelled
    actors: [person]
    rules: [keeper.workspace#UI-06, keeper.document#DESCRIBE-05]
    summary: A person stops a running job, which writes nothing further.
  fail-documentation-job:
    concept: run
    axis: outcome
    from: running
    to: failed
    actors: [documentation-job]
    rules: [keeper.document#DESCRIBE-05]
    summary: A documentation job fails, reaches a limit or leaves errors for the check; what was written is kept.
  advance-last-synced-commit:
    concept: last-synced-commit
    actors: [sync]
    rules: [keeper.git#GIT-07, keeper.git#GIT-01]
    summary: The last synced commit moves to HEAD once all writes have succeeded.
  turn-on-automatic-sync:
    concept: automatic-sync
    axis: mode
    from: off
    to: on
    actors: [person]
    rules: [keeper.workspace#UI-09]
    summary: A person opts in to syncing while the workspace runs.
  pause-automatic-sync:
    concept: automatic-sync
    axis: mode
    from: on
    to: paused
    actors: [person]
    rules: [keeper.workspace#UI-09]
    summary: A person pauses automatic sync.
  turn-on-upkeep:
    concept: upkeep
    axis: mode
    from: off
    to: on
    actors: [person]
    touches: [project]
    rules: [keeper.upkeep#UPKEEP-01, keeper.upkeep#UPKEEP-09]
    summary: A person chooses the branch to follow and a daily spend limit, after seeing what upkeep will send, commit and push.
  undo-audit:
    concept: audit
    actors: [person]
    touches: [document, evidence]
    rules: [keeper.audit#AUDIT-10, keeper.workspace#UI-16]
    summary: Every spec and evidence file goes back to how it was before the last audit, unless one has changed since.
  find-test-still-checks:
    concept: pair
    axis: verdict
    from: [never-checked, still-checks, no-longer, cannot-tell, dismissed]
    to: still-checks
    actors: [recheck, upkeep]
    touches: [rule]
    rules: [keeper.checks#CHECK-03, keeper.checks#CHECK-04, keeper.checks#CHECK-06]
    summary: A recheck finds that the test still checks the rule, and this is recorded without asking.
  find-test-no-longer-checks:
    concept: pair
    axis: verdict
    from: [never-checked, still-checks, no-longer, cannot-tell, dismissed]
    to: no-longer
    actors: [recheck, upkeep]
    touches: [rule]
    rules: [keeper.checks#CHECK-03, keeper.checks#CHECK-04, keeper.checks#CHECK-06]
    summary: A recheck finds that the test no longer checks the rule, and the pair waits for a person.
  fail-to-judge-test:
    concept: pair
    axis: verdict
    from: [never-checked, still-checks, no-longer, cannot-tell, dismissed]
    to: cannot-tell
    actors: [recheck, upkeep]
    touches: [rule]
    rules: [keeper.checks#CHECK-03, keeper.checks#CHECK-04, keeper.checks#CHECK-06]
    summary: The model cannot judge the test, and the pair waits for a person.
  dismiss-pair:
    concept: pair
    axis: verdict
    from: [no-longer, cannot-tell]
    to: dismissed
    actors: [person]
    rules: [keeper.checks#CHECK-04]
    summary: A person dismisses a waiting pair with a reason.
  approve-plan:
    concept: plan
    axis: status
    from: unapproved
    to: approved
    actors: [person]
    rules: [keeper.workflow#DRAFT-01]
    summary: The person reviews the plan and agrees that it is built.
  close-plan:
    concept: plan
    axis: status
    from: approved
    to: done
    actors: [agent]
    touches: [rule, decision]
    rules: [keeper.workflow#BUILD-06]
    summary: The plan is marked done once its rules are implemented and its lasting choices recorded.
  answer-slice:
    concept: slice
    axis: answer
    from: unanswered
    to: answered
    actors: [agent]
    touches: [decision, domain-model]
    rules: [keeper.workflow#BUILD-07, keeper.workflow#BUILD-09]
    summary: The agent says whether decisions and domain model changes were recorded for a fully cited slice or there were none.
  repair-citation:
    concept: evidence
    actors: [person, agent, renewal]
    rules: [keeper.citations#CITE-01, keeper.citations#CITE-02, keeper.citations#CITE-03]
    check: repairCitations
    summary: A citation whose quote only moved, within its file or to the one other changed file that holds it, gets its path and lines rewritten without a model, beside a citing call, an adoption, a renewal or check --fix.
```
