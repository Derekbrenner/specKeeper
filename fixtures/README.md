# Fixtures

Synthetic inputs for the acceptance tests in the project README. Model responses are recorded so tests never call a provider.

- `repo/` is a small TypeScript project. Copy it into a temporary Git repository and commit it. Its tests run with `node --test src/combat/weapons.test.ts` on Node.js 22.18 or later.
- `document/response.json` is the recorded model response for `speckeeper document src/combat`. `expected.md` is the resulting `specs/combat/weapons.md`. `expected-confirmed.md` follows `speckeeper confirm combat.weapons#LASER-01`. `response-fabricated.json` adds a BEAM rule whose evidence does not exist. It must be dropped and the other three rules written.
- `drift/change.patch` delays laser damage by one tick and edits the test to match. Apply and commit it. `response.json` is the recorded model response for `speckeeper sync`.
  - From `document/expected.md`, sync gives `expected-observed.md`.
  - From `document/expected-confirmed.md`, sync gives `expected-disputed.md`. Then `speckeeper resolve combat.weapons#LASER-01 --intended` gives `expected-intended.md`.
- `session/session.jsonl` holds one explicit user decision. Starting from `document/expected.md`, it gives `session/expected.md`.
- `patch/before.md` and `patch/after.md` test the edit engine alone. Adding confirmed rule LASER-01 with its example to `before.md` must equal `after.md` byte for byte, including the comment.
