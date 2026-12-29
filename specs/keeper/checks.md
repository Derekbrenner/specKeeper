---
schema: 1
id: keeper.checks
kind: behavior
status: draft
title: Rechecking the tests a rule depends on
paths:
  - src/requirements/status.ts
links:
  - {rel: depends_on, target: keeper.requirements}
  - {rel: depends_on, target: keeper.git}
  - {rel: depends_on, target: keeper.privacy}
  - {rel: related_to, target: keeper.upkeep}
rule_tags:
  CHECK-01: { feature: test-checks }
  CHECK-02: { feature: test-checks }
  CHECK-03: { feature: test-checks }
  CHECK-04: { feature: test-checks }
  CHECK-05: { feature: test-checks }
  CHECK-06: { feature: test-checks }
  CHECK-07: { feature: test-checks }
---

## Intent
A test written for a rule is evidence only while the two still say the same thing. When either changes, a model compares them again and a person hears about it only when they no longer agree.

## Requirements
- [CHECK-01] Each test cited for a rule is a dependency of that rule, and SpecKeeper remembers the rule's wording, its examples and the test's content as they were when the two were last compared.
- [CHECK-02] When the rule's wording, its examples or the test's content differs from what was last compared, the pair shows as needing a recheck, which is worked out without a model.
- [CHECK-03] A recheck has a model read the rule, its examples and the test, and answer that the test still checks the rule, that it no longer does, or that it cannot tell, quoting test lines that are verified before the answer is accepted.
- [CHECK-04] A test that still checks its rule is recorded without asking anyone; one that no longer does, or that the model cannot judge, waits for a person until the rule or test is changed or the person dismisses it with a reason.
- [CHECK-05] A recheck never runs a test, never changes a rule, its label, a test or code, and its result never says that a test passes.
- [CHECK-06] Upkeep rechecks the pairs its range affected, and a person can recheck chosen rules at any time, both under the same preview, exclusions and spend limit as other model requests.
- [CHECK-07] A pair that has never been compared shows as never checked, apart from one that needs a recheck, and is not sent to a model until a person asks or its rule or test changes in a range upkeep covers.

## Examples
- [CHECK-01] LASER-01 cites the test "laser damages on the firing tick". After a comparison, the record names both and the day, and it is the same in every clone.
- [CHECK-02] Someone changes the expected damage in the laser test from 10 to 12: LASER-01 shows that its test needs a recheck. Changing another test in the same file does not mark it.
- [CHECK-03] LASER-01 says 10 damage and the test now expects 12: the answer is that it no longer checks the rule, quoting the line that expects 12. An answer quoting a line the test does not contain is dropped and the pair still needs a recheck.
- [CHECK-04] Renaming a variable in the laser test clears itself after the recheck. Removing its only assertion puts LASER-01 in the inbox with the test before and after.
- [CHECK-05] After a recheck LASER-01 reads "test still checks this rule (not run)", and no test process was started.
- [CHECK-06] A commit that edits one test file cited by two rules rechecks at most those two rules. With `--offline` nothing is sent and both still need a recheck.
- [CHECK-07] In a project with 132 rules that already cite tests, turning this on sends nothing and shows those pairs as never checked.

## Boundaries

This compares a rule with its test by reading them. Whether the code still does what the rule says is sync's question (keeper.git), and whether the test passes is the test runner's.
