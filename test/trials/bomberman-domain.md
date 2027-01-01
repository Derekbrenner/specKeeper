# Trial: the domain Model on bomberman

Slice 7 of `plans/2026-12-31-domain-ontology.md`. The key below was written by hand from `~/Projects/bomberman/specs/game/` on 2026-12-31, before any run. Results follow it.

## Answer key

A run is scored against this list. Names may differ; the thing must be the same.

### Concepts a good Model has

Core (missing one is a miss):

- **Match**: state such as setup, playing, ended. Invariants: `game.product#PLAYERS-01`, `game.product#WIN-01`.
- **Player**: state alive, eliminated. Holds at most one shape powerup. Invariants: `game.arena#FALL-02`, `game.movement#JUMP-02`.
- **Bomb**: state placed (fuse running), exploded. Invariants or rules: `game.bombs#BOMB-01`, `game.bombs#CHAIN-01`.
- **Block** (rock and gravel, as kinds or as two concepts): state solid, removed. Invariants: `game.arena#CARVE-01`, `game.arena#ROCK-01`.
- **Powerup**: state buried, revealed, picked up (or held). Invariant: `game.powerups#SHAPE-06`.
- **Arena**: the volume of blocks. `game.arena#ARENA-01`.

Acceptable, not required: Blast or blast shape (cross, sphere, shaft, disc, line), Stair bomb, Difficulty (three levels), Gravel as its own concept, Camera, Menu.

Invented (counts against the run): anything the spec and code do not have, such as score, lives, health, levels, teams, inventory, network or account.

### Actors

- **Human player** and **Computer player** (or one Player actor plus the two). Missing both is a miss.
- Acceptable: the match clock or the game itself, for timed and physical effects.

### Transitions and their endpoints

- Place a bomb: by a player; rule `game.bombs#BOMB-01`.
- Bomb explodes: placed → exploded; `game.bombs#BOMB-01`, chain by `game.bombs#CHAIN-01`.
- Block is carved: solid → removed; `game.bombs#BLAST-02`, `game.arena#CARVE-01`.
- Player is eliminated: alive → eliminated; `game.bombs#BLAST-03`, `game.arena#GRAVEL-02`. Never by falling (`game.arena#FALL-02`).
- Powerup is revealed: buried → revealed; `game.powerups#SOURCE-01`.
- Powerup is picked up: revealed → held; `game.powerups#PICKUP-01`.
- Match starts: setup → playing; `game.menu#MENU-01`.
- Match ends: playing → ended; `game.product#WIN-01`, `game.menu#END-01`.

A wrong endpoint is a transition whose `from` or `to` contradicts the rule it points at, or that points at a rule about something else.

### What is counted

1. Core concepts missed, of 6.
2. Concepts invented.
3. State values wrong or missing on the core concepts.
4. Transitions missed, of 8, and transitions with a wrong endpoint.
5. Pointers (invariants and transition rules) that name a rule about something else.
6. Rule-text bindings that are false: an everyday word bound to a concept where the rule means something else.
7. For `speckeeper domain`: whether any existing spec file changed.
8. Requests sent and provider cost.

## Results

### Run 1: `speckeeper domain` on the copy that keeps its spec (2026-12-31)

One request to `claude-opus-5-6`, estimated $0.24. No existing spec file changed; `specs/game/domain.md` and its evidence file were added.

Before the run, the offline preview showed that the product document's three rules were not sent, so `PLAYERS-01` and `WIN-01` could not be pointed at. Fixed in `src/pipeline/document.ts` and covered by the run.

What the model proposed was close to the key: match, player, arena, block, bomb, powerup, settings, difficulty, blast and blast shape, three actors and about eighteen transitions. What was written was not:

- Written: 5 concepts (arena, block, bomb, powerup, difficulty), 3 actors, 2 transitions (gravel falls, gravel lands).
- Dropped: 27 entries and parts, among them the core concepts **Match** and **Player** and every transition of the key.
- Core concepts missed in the written Model: 2 of 6. Transitions missed: 8 of 8. Invented: none.

Causes, all in our checks and not in the answer:

1. Relation names written as phrases ("is played in") were refused: 9 drops.
2. A quote that was in the file a few lines from where the model said dropped the whole entry: 4 drops (blast, blast shape, carve block, eliminate by blast).
3. After the batch was refused, entries were recorded one at a time, so an entry naming a later one was refused, and then everything naming it: 14 drops, Match and Player among them.

One fault of the answer: `rock`, `gravel`, `bedrock` and `open space` came back as aliases of block, and `main bomb` and `stair bomb` as aliases of bomb. They are kinds, not names. As aliases they would make `check` advise, and an audit reword, every rule that says "rock".

State values: block's `kind` axis (rock, gravel, bedrock, empty) is sound and better than the key's solid and removed. Powerup has buried and revealed but no held. Bomb has no placed and exploded.

### Run 2: `speckeeper domain` again, after the fixes (2026-12-31)

The three causes of run 1 were fixed (names are converted, a moved quote is relocated and a failed citation costs only itself, a refused batch loses only the parts named) and the prompt now says an alias is another name for exactly the same thing. One request to `claude-opus-5-6`, estimated $0.24.

- Written: 10 concepts, 3 actors, 12 transitions. Dropped: 0. No existing spec file changed. `check`: 0 errors.
- Core concepts missed: 0 of 6 (match, player, arena, block, bomb, powerup; also settings, difficulty, blast, blast shape). Invented: 0.
- Actors: human player, computer player, game clock.
- Transitions missed: 0 of 8. Wrong endpoints: 0.
- Pointers naming a rule about something else: 0 of about 50. `PLAYERS-01` and `WIN-01` are invariants of match; `FALL-02` and `JUMP-02` of player.
- Aliases: only `difficulty level` and `NPC`. No kinds as aliases.
- Every concept and transition cites code, and every citation checked.

Weak points of the answer:

- Bomb has no placed and exploded states. The model gave it a `kind` axis (main, stair) and wrote placing and exploding as transitions on that axis, so `explode-bomb` has a `from` and no `to` and cannot be drawn as an arrow.
- Powerup stops at revealed; picking up has no `to`.
- Axes that classify and never change (`control` of player, `shape` of player, `bedrock` of block) draw three `unreachable-state` notes from `check`. The advice is wrong for such axes.
- False bindings of rule text (count 6) were not measured.

### Run 3: `sync` after one changed line (2026-12-31)

The commit replaced `eliminatePlayer(...)` for falling gravel with a three-second stun, in the line the Model cites for `eliminate-by-gravel`. Six requests, estimated $0.65.

- Right: `game.arena#GRAVEL-02` was marked disputed, with the hunk and a proposed wording. No rule changed address.
- Wrong: every one of the six documents was asked, where one was enough. `player` counted as touched and its links reach every document.
- Wrong: the documents asked only through a link proposed new rules about the stun (rejected, three lines of noise) and were reported as not analyzed.
- Wrong: the transition `eliminate-by-gravel` was removed from the Model although its rule is confirmed and now disputed.

### Run 4: `audit` (2026-12-31)

One request, estimated $0.24. 41 rules before and after, no rule reworded or moved, no address changed. The audit put `eliminate-by-gravel` back from `GRAVEL-02`, so sync and audit disagreed about that entry; the cause is run 3's removal.

### Run 5: a fresh import of the copy without a spec (2026-12-31)

`speckeeper document --pick --yes`: 18 requests to `claude-opus-5-6`, estimated $3.08, one of them the domain request. Ten documents and 49 rules after the closing audit, which merged two rules.

- Written: 14 concepts, actors, and 19 transitions; 1 part not written. `check`: 0 errors, 4 notes.
- Core concepts missed: 0 of 6. Beyond the key, read from the code: game (screen: menu, playing, paused, over), gravel (resting, loose, falling), collapse, starting pocket, settings, difficulty, blast, blast shape. Invented: 0.
- Transitions of the key missed: 1 of 8 (carving a block). Wrong endpoints: 0. Bomb has `ticking` and an explode transition with no end state; powerup has hidden and loose, and collecting has no end state.
- Pointers: the six this run bound after the rules had addresses all name rules about the same thing.

Faults:

- The concepts are named `Player`, `Bomb`, `Match`. The rules write "player" 115 times and "Player" twice, and a one-word name bound only exactly as declared, so almost no rule text bound to the Model. The matching rule is wrong, not the answer.
- Four `unreachable-state` notes, all on axes that classify (`control`, `kind`).

### Run 6: `sync` again, after the fixes (2027-01-01 UTC)

Same commit, same copy reset to before run 3. Two requests, estimated $0.16 (six and $0.65 before).

- `game.arena#GRAVEL-02` disputed, as before.
- The transition `eliminate-by-gravel` stays in the Model; only its citation of the removed line was dropped, and the run says so.
- No new rules proposed in other documents, and no document listed as not analyzed through a link.
- The second request holds player's invariants that live in other documents (bombs, movement, powerups).

### What the trial changed in the code

- The product document's rules go to the domain request.
- Names written as phrases are converted; a moved quote is relocated; a failed citation costs only itself; a refused batch loses only the parts named.
- An alias is another name for exactly the same thing; an alias equal to a state value is dropped.
- A one-word name binds in any case and in its plural; a one-word alias only as declared.
- `unreachable-state` is reported only on an axis some transition changes.
- Sync counts a concept or transition as touched only when its own cited code changed, sends linked rules in one extra request, and never removes an entry a confirmed or disputed rule governs.

### Not settled by this trial

- False bindings of everyday words were not counted.
- A transition that ends a thing (a bomb exploding, a powerup collected) has no end state and is listed, not drawn.
- One project, one model, one run of each command. Total provider cost by the tool's estimates: about $4.90.
