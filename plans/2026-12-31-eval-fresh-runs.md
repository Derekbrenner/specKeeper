# Compare a fresh specification with the one there is

Status: draft
Written: 2026-12-31

## Goal

After a change to a prompt, the model or the pipeline, one command says whether `speckeeper document --pick` got better or worse on a real project. It documents a pinned copy of the code from scratch and compares the result with a baseline specification, rule by rule. Every result is produced without a person approving or reviewing anything.

The first case was made by hand: `~/Projects/web_space` at `fda0420` is the baseline and `~/Projects/web_space_fresh` is the fresh run on the same source.

## Proposed rules (not recorded in the spec yet)

1. `speckeeper eval snapshot --to <folder>` copies a commit's source into a new project with the same settings, leaving out the specification, `.speckeeper/`, `plans/`, Git history and ignored files.
2. `speckeeper eval compare <baseline> <fresh>` pairs the rules of two projects and reports each as found, missed, new, split or merged, or contradictory. It changes neither project.
3. Compare refuses two projects whose source differs, unless told to go on, and then lists the files that differ.
4. The answer key is the baseline's confirmed rules that are implemented. Missing one counts against the run. A missing observed rule is reported and not counted, and unimplemented rules are left out.
5. Rules are paired by the code they cite first. Only pairs that leaves unclear go to a model, which is shown and approved before it is sent, and `--offline` skips it and lists them as undecided.
6. The report also gives rules per document, how the features were split, the domain model's concepts on each side, duplicates, and each run's cost, time, model and SpecKeeper revision.
7. `speckeeper eval run <snapshot> --times <n>` documents the same snapshot several times, each in its own copy, and reports the spread, so that a difference can be told from ordinary variation.

## Slices

### 1. Compare two projects offline
- Files: src/eval/match.ts, src/eval/report.ts, src/eval/index.ts, src/cli/eval.ts, src/cli/main.ts, test/eval-compare.test.ts
- Approach: Builds proposed 2, 3, 4 and 6. Load both sides with `loadRequirements`. Pair rules by overlapping cited lines, then by the same file with similar wording; allow one rule to pair with several. The matcher in `src/pipeline/match.ts` needs the same prefix, which two fresh runs do not share, so it cannot be reused as it is. Rule IDs and document names are never evidence of a match.
- Tests: `node --test test/eval-compare.test.ts`: identical specs, one rule split in two, a missed confirmed rule, an unimplemented rule left out, differing source.
- Depends on: nothing
- Run: inline

### 2. Judge the unclear pairs with a model
- Files: src/model/compare.ts, src/model/index.ts, src/eval/judge.ts, src/cli/eval.ts, test/eval-judge.test.ts
- Approach: Builds proposed 5. Send each undecided rule with its nearest candidates and cited lines. Accept only addresses that were sent. Keep verdicts keyed by both texts so that comparing again gives the same answer and costs nothing.
- Tests: `node --test test/eval-judge.test.ts` with the fake provider: same, different, contradictory, and an invented address.
- Depends on: slice 1
- Run: inline

### 3. Snapshot and repeated runs
- Files: src/eval/snapshot.ts, src/eval/run.ts, src/cli/eval.ts, test/eval-snapshot.test.ts
- Approach: Builds proposed 1 and 7. Read committed files only, so that a snapshot names a commit. Start a new Git repository in the copy. Keep eval copies off the workspace's project list unless asked.
- Tests: `node --test test/eval-snapshot.test.ts`: no spec, history, ignored file or plan reaches the copy.
- Depends on: slice 1
- Run: inline

### 4. First real result
- Files: test/trials/web-space-eval.md
- Approach: Compare `web_space` with `web_space_fresh`. Check a sample of found, missed and new pairs against the code by hand before trusting the totals, and record what the matcher got wrong.
- Tests: comparing twice gives the same report.
- Depends on: slices 2 and 3
- Run: inline

## Risks

- The web_space answer key is small: 13 confirmed rules are implemented, out of 239 rules. Recall over it is coarse, so the observed rules matter as a second, uncounted figure.
- The baseline was generated from older code and then extended by hand, so it is not itself the output of one run. Two fresh runs are the fairer comparison of two SpecKeeper versions.
- A full run is estimated at about $25, so `--times` multiplies a real cost. Show the total before starting.

## Out of scope

- Pass or fail thresholds: set them after the spread of several runs is known.
- A workspace page for the comparison.

## Rules left out, and why

The seven proposed rules are not in the specification until the user agrees to them.
