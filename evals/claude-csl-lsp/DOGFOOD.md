# Claude CSL LSP dogfood log

This log tracks real feature work performed by Claude Code with the local
`claude-plugin` bundle. The target project is Paintgame. Claude receives `Read`,
`Grep`, `Glob`, `LSP`, and `Edit`, but no shell access; the analysis-enabled All
Out client validates the result independently.

## 2026-07-21: Last Hider Frenzy

Claude added a derived frenzy state, doubled last-hider proximity scoring,
shortened forced whistles from 30 to 10 seconds, clamped an already scheduled
normal whistle, and added a pulsing HUD callout.

- Scope: one CSL file, 40 insertions and 8 deletions at the end of the run.
- Claude: 192.3 seconds, 18 turns, $1.17.
- LSP: four reference queries and two hover queries.
- LSP latency: 1,181 ms for the cold project query; subsequent queries were
  4-21 ms.
- Diagnostics: one transient compiler diagnostic, then a zero-diagnostic clear.
- Result: compiler-clean.

Trace: `evals/results/dogfood-last-hider-frenzy-debug.log` (local, ignored).

## 2026-07-21: Bravery Whistle

Claude added a voluntary whistle bonus across `whistle.csl`, `hide_seek.csl`,
and `main.csl`: five points when a seeker is within eight units, ten during
frenzy, no reward for automatic whistles, and a transient HUD banner. It also
reset the banner state with the existing round lifecycle.

- Scope: three CSL files.
- Claude: 172.6 seconds, 32 turns, $0.94.
- LSP: seven workspace-symbol queries and one reference query. The reference
  query established that `blow_whistle` had exactly two callers and allowed the
  scoring hook to stay on only the voluntary path.
- LSP latency: 1-185 ms for workspace symbols and 36 ms for references.
- Diagnostics: intermediate batches of 1, 2, 3, 4, and 4 errors, followed by a
  zero-diagnostic clear before completion.
- Result: compiler-clean; 8,199 declarations and 23,478 occurrences analyzed.

Trace: `evals/results/dogfood-bravery-whistle-debug.log` (local, ignored).

## Improvement found

The standalone eval checker accepted an All Out game root but passed that root
directly to `-csl`. Real projects keep CSL under `scripts`, so this produced a
false-positive analysis containing only 172 compiler-preload declarations. The
LSP itself already selected `scripts` correctly.

`check-csl.mjs` now resolves a game root to its `scripts` directory while
preserving standalone eval workspaces that contain root-level `.csl` files. A
regression test covers both layouts and is included in the normal and CI test
commands.

The Bravery Whistle trace also showed that targeted workspace-symbol searches
could not discover fields or methods because the server returned only top-level
declarations. The provider now includes source-backed members for non-empty
queries, supports qualified searches such as `Player.score`, and keeps empty
queries limited to top-level declarations.

A fresh Claude session then exposed an initialization race: its first
`Player.score` query returned in 0 ms before the scheduled compiler warm-up had
created a semantic snapshot. Workspace-symbol now awaits initial analysis when
needed. A protocol regression test makes workspace-symbol the first semantic
request, and a rebuilt-plugin smoke test confirmed that a first-request
`Player.score` search returns the `Player` field at `scripts/main.csl:85`.

## 2026-07-21: Final Hider Signal

Claude changed the existing frenzy HUD so seekers see a live coarse signal to
the final hider: HOT within eight units, WARM through twenty, and COLD beyond
twenty. Hiders retain the doubled-score callout. The signal uses squared
distance, reveals neither exact distance nor direction, stores no state, and
reports `SIGNAL LOST` if the remaining hider is temporarily unavailable.

- Claude: 117.9 seconds and 19 turns for the main implementation, followed by
  a focused HUD-label correction.
- LSP: seven workspace-symbol queries, one definition query, and two reference
  queries.
- LSP latency: the first query correctly waited 1,121 ms for cold compiler
  analysis; warm workspace-symbol requests took 3-4 ms, definition took 4 ms,
  and references took 17-18 ms.
- Result: compiler-clean; 8,206 declarations and 23,519 occurrences analyzed.

Trace: `evals/results/dogfood-final-hider-signal-debug.log` (local, ignored).

The required `Player.entity` query revealed that qualified workspace-symbol
search still omitted inherited members. Compiler snapshots contain projected
inherited declarations with real base-source coordinates, so targeted qualified
queries now use those projections while broad searches continue excluding them.
Qualified searches require an exact container name, avoiding collisions such as
`Player` versus `AO_Player`, and results rank exact member names ahead of prefix
and substring matches. A rebuilt-plugin smoke test confirms `Player.entity`
returns the exact `entity` field first at `core/ao/core.csl:99`.

## 2026-07-21: Successful-catch Quick Reload

Claude changed `try_catch_at` from a void procedure to an explicit boolean
contract. A catch that actually calls `begin_hider_found` now gives the seeker a
0.45-second cooldown; invalid/no-hit activations retain the original 1.2-second
cooldown. Input, aiming, animation, sound, mesh hit testing, and conversion flow
are unchanged.

- Scope: one CSL file.
- Claude: 51.7 seconds, 14 turns, $0.29.
- LSP: five workspace-symbol queries, two reference queries, and one hover.
  Qualified inherited lookups for `Player.animator` and
  `Player.active_ability` both resolved through the improved provider.
- LSP latency: 447 ms cold, then 2-3 ms for workspace symbols, 17-18 ms for
  references, and 2 ms for hover.
- Diagnostics: one transient compiler diagnostic followed by a zero-diagnostic
  clear during editing.
- Result: compiler-clean; 8,208 declarations and 23,524 occurrences analyzed.

Trace: `evals/results/dogfood-quick-reload-debug.log` (local, ignored).

Quick Reload also exposed a declaration-site navigation bug. The compiler can
emit an occurrence with target `-1` over a declaration token. Definition and
hover treated that unresolved occurrence as authoritative instead of falling
back to the declaration at the cursor; references already had the correct
fallback. Definition and hover now share that behavior. Protocol coverage and a
fresh Claude smoke test confirm that invoking both directly on `try_catch_at`
returns `catch_ability.csl:133` and the full `proc(class Player, v2) -> bool`
signature.

## 2026-07-21: Seeker Catch Points

Claude added ten points for every catch that successfully enters the existing
pending-found state, doubled to twenty for the final frenzy catch. The pending
guard remains ahead of the award, preventing repeated damage or catch events
from paying twice. The existing found feed appends `(+10)` or `(+20)`, while its
legacy zero-award path retains the original message.

- Scope: one CSL file and one minimal field on `Hide_Seek_Game`.
- Claude: 197.7 seconds, 32 turns, $0.90.
- LSP: eight workspace-symbol queries, declaration-site definition and hover,
  and two reference queries.
- LSP latency: 822 ms cold; warm workspace symbols took 1-2 ms, declaration
  definition 5 ms, hover 4 ms, and references 16-18 ms.
- Result: compiler-clean; 8,213 declarations and 23,547 occurrences analyzed.

Trace: `evals/results/dogfood-seeker-catch-points-debug.log` (local, ignored).

## 2026-07-21: Hider Survival Bonus

Claude added a 25-point round-end award for every surviving hider. A sole hider
who wins from the HUNTING phase receives 50. The clutch state and derived bonus
are computed before the phase changes to REVEAL, only current HIDER roles are
eligible, and the existing final leaderboard publication runs after the award.
Persistent win leaderboard increments are unchanged.

- Scope: one localized CSL procedure plus one scoring constant; no mutable
  state or new UI.
- Claude: 72.2 seconds and 17 turns for the implementation, plus a 31.2-second
  constant-extraction refinement; total cost $0.68.
- LSP: six workspace-symbol queries, one reference query, and two hovers.
- LSP latency: 859 ms cold; warm workspace symbols took 2-10 ms, references 17
  ms, and hovers 2-4 ms.
- Instruction adherence: Claude did not issue the requested declaration-site
  definition query in this run, although that path was independently proven by
  the preceding smoke test.
- Result: compiler-clean; 8,216 declarations and 23,561 occurrences analyzed.

Trace: `evals/results/dogfood-hider-survival-bonus-debug.log` (local, ignored).

## 2026-07-21: Final Hider Overtime

Claude added one 20-second overtime when the normal hunt timer expires with one
hider left. A single per-round flag prevents repeats; overtime resets at round
start and lobby return. The existing countdown uses the new deadline, the timer
caption reads OVERTIME, the existing bell announces entry, and forced whistles
override normal/frenzy cadence at five seconds. The helper independently guards
phase, final-hider count, and one-shot state.

- Scope: one CSL file, one per-round boolean, one derived helper, and one
  transition helper.
- Claude: 173.6 seconds and 32 turns for the implementation, plus an 8-second
  guard refinement; total cost $1.65.
- LSP: nine workspace-symbol protocol requests. The requested follow-up
  definition/reference/hover operations were not issued, an agent-instruction
  adherence miss rather than an LSP failure.
- LSP latency: 822 ms cold; warm symbol requests took 2-3 ms.
- Result: compiler-clean; 8,227 declarations and 23,628 occurrences analyzed.

Trace: `evals/results/dogfood-final-hider-overtime-debug.log` (local, ignored).

## 2026-07-21: Bravery Whistle Quick Recovery

Claude changed `award_bravery_bonus` to return the exact points awarded: zero
for invalid/no-risk whistles, five normally, or ten during frenzy. The voluntary
Whistle ability uses that return value for a three-second cooldown after a real
bravery award and retains six seconds otherwise. Forced whistles still call
only the sound procedure and never touch scoring or cooldown state.

- Scope: two CSL files, one return-contract change, and one cooldown constant.
- Claude: 57.6 seconds, 15 turns, $0.29.
- LSP: six workspace-symbol queries, one reference query, and one declaration
  hover. The requested definition follow-up was not issued.
- LSP latency: 506 ms cold; later workspace symbols took 3-161 ms, references
  23 ms, and hover 99 ms.
- Result: compiler-clean; 8,229 declarations and 23,634 occurrences analyzed.

Trace: `evals/results/dogfood-bravery-quick-recovery-debug.log` (local, ignored).

## 2026-07-21: Round MVP and Windows plugin-path smoke

Claude added a reveal-screen ROUND MVP callout to the existing victory overlay.
It derives the first highest-scoring live player from the final
`published_score` snapshot, displays the username and score, and adds no
replicated state, assets, imports, or new window. The game remains
compiler-clean with 8,235 declarations and 23,692 occurrences analyzed.

The first review invocation did not actually load the plugin: Claude Code
mangled the backslash-form absolute `--plugin-dir` argument into a nonexistent
path below the game directory. The system initialization record exposed the
path error. Repeating the smoke with forward slashes loaded local plugin v1.0.1
and an LSP workspace-symbol request resolved inherited `get_username` to
`Player_Base` in compiler core code at `core/ao/core.csl:2248`. The invalid run
is excluded from LSP evidence.

## 2026-07-21: Controlled three-run benchmark

The eval ran three alternating baseline/plugin repetitions on Sonnet at medium
effort. All calls used isolated source copies and a $0.50 per-call ceiling.

- Core definition/references: both arms scored 100%. Plugin median time was
  32.2s versus 39.5s (18.5% faster), median tokens were 128,715 versus 165,715
  (22.3% fewer), and median tool calls were 9 versus 10 (10% fewer). Plugin
  runs issued nine LSP requests in total.
- Hidden compiler-error repair: both arms scored 100%. Plugin median time was
  17.7s versus 16.4s (7.7% slower), median tokens were 137,753 versus 114,239
  (20.6% more), and median tool calls were 6 versus 5 (20% more). Claude did
  not invoke LSP in these plugin runs, so this measures natural non-adoption and
  model/session overhead, not language-server diagnostic performance.

The first aggregate incorrectly scored all navigation answers at 83.3% because
the expected catch-ability reference was pinned to line 136 even though an
earlier feature moved the correct call to line 140. The grader now derives
method-call reference lines from the exact source snapshot; its regression test
passes, and the focused three-run rerun produced the 100% navigation results
above.

Results:

- `evals/results/2026-07-22T01-38-18-717Z` (corrected navigation rerun)
- `evals/results/2026-07-22T01-31-49-472Z` (repair metrics and pre-fix navigation aggregate)

## 2026-07-21: Seeker Catch Combo

Claude added a per-seeker catch combo. A successful catch starts combo one;
another catch within twelve seconds advances it. Combo two adds five points and
combo three or later adds ten, with the bonus applied after the existing frenzy
multiplier. The existing found feed shows the total award and appends the combo
count. Per-player count/deadline state resets at score reset and lobby return,
and all mutation remains after the pending-found guard so duplicate catch events
cannot advance or pay the combo twice.

- Scope: two CSL files, two per-player fields, one feed snapshot field, and the
  existing catch/feed/reset paths; no assets, imports, or new UI window.
- Claude: 97.8 seconds, 37 turns, $0.64.
- LSP: seven workspace-symbol queries, four reference queries, three hovers,
  and one definition query. Qualified `Player.score` and inherited
  `Player.get_username` both resolved correctly.
- LSP latency: 504 ms for cold analysis; warm workspace symbols took 2-4 ms,
  references 12-19 ms, hovers 4-23 ms, and definition 4 ms.
- Result: compiler-clean; 8,247 declarations and 23,747 occurrences analyzed.
- Improvement decision: no server change. Every requested semantic operation
  returned a useful result with low warm latency, so this run produced no clear
  language-server defect to fix.

Trace: `evals/results/dogfood-seeker-catch-combo-debug.log` (local, ignored).

## 2026-07-21: Swift Hunt

Claude added a Swift Hunt team award. When seekers finish during HUNTING with
at least sixty seconds left, and the round has never entered overtime, every
current seeker receives fifteen points. Eligibility uses one `get_time` sample
before phase/deadline mutation, the snapshot resets at round start and lobby
return, and the existing reveal overlay shows `SWIFT HUNT +15`. The final
leaderboard publication remains after all awards.

- Scope: one CSL file, one per-round snapshot field, two constants, the existing
  finish/reset paths, and one line in the existing victory overlay.
- Claude: 120.6 seconds, 51 turns, $0.59.
- LSP: eleven workspace-symbol queries, five reference queries, five hovers,
  and two definition queries. Timing, score, finish, publication, reset, and
  edited-field navigation all resolved.
- LSP latency: 497 ms cold; warm workspace symbols took 1-4 ms, references
  10-22 ms, hovers 3-29 ms, and definitions 3-17 ms.
- Result: compiler-clean; 8,254 declarations and 23,786 occurrences analyzed.
- Improvement decision: no server change. The only friction was Claude's generic
  LSP tool schema requiring placeholder file/line/character values for a
  workspace-wide query; that interface is outside this plugin. Server results
  were complete and low-latency.

Trace: `evals/results/dogfood-swift-hunt-debug.log` (local, ignored).

## 2026-07-21: Buzzer Beater

Claude added a Buzzer Beater award for catching the final hider with zero to
five seconds remaining, inclusive, in either normal hunt or overtime. It adds
fifteen points after the existing frenzy and combo calculations, includes the
full total in the found feed, and appends `BUZZER BEATER`. The accepted final
catch extends the deadline only when necessary to the existing conversion
deadline plus 0.25 seconds, preventing a clock result from beating an already
accepted catch. Eligibility is captured against the original deadline first.

- Scope: one CSL file, two constants, one feed snapshot boolean, and the
  existing catch/feed paths; no Player state, assets, imports, or new window.
- Claude: 140.0 seconds, 51 turns, $0.66.
- LSP: ten workspace-symbol queries, seven reference queries, and four hovers.
  The requested definition operation was not issued, an agent instruction miss
  rather than a language-server failure.
- LSP latency: 498 ms cold; warm workspace symbols took 2-8 ms, references
  12-22 ms, and hovers 4-26 ms.
- Result: compiler-clean; 8,264 declarations and 23,825 occurrences analyzed.
- Improvement decision: no server change. Every issued semantic operation
  resolved uniquely before and after the signature edits.

Trace: `evals/results/dogfood-buzzer-beater-debug.log` (local, ignored).

## 2026-07-21: Combo Chase HUD

Claude added a derived seeker combo countdown to the existing active-round
status panel. While HUNTING, combo two or later shows count and remaining whole
seconds below the existing whistle/final-hider signal line. It uses one time
sample, adds no state, and disappears for expiry, hiders, and other phases.

The first edit grew the child timer group by 28.8px but left the fixed-height
parent scoreboard row at 118.8px, so the modal did not reserve the new space. A
focused LSP-backed review moved combo derivation before row construction and
applied the same conditional 28.8px growth to both parent and child. No other
layout or signal behavior changed.

- Scope: one CSL function and the existing status panel; no state, constants,
  assets, imports, helpers, windows, or overlays.
- Claude: 82.1 seconds and 30 turns for implementation, plus 25.7 seconds and
  11 turns for layout correction; total cost $0.56.
- LSP: ten workspace-symbol queries, three reference queries, and five hovers
  across both sessions. The requested definition calls were not issued.
- LSP latency: the first cold request took 978 ms while a concurrent second
  request completed against the same warm-up in 30 ms; later symbols took
  2-11 ms, references 16-19 ms, and hovers 5-27 ms. The correction session's
  independent cold analysis took 494 ms.
- Result: compiler-clean after correction; 8,271 declarations and 23,885
  occurrences analyzed.
- Improvement decision: no server change. The defect was parent/child UI layout
  reasoning; all semantic queries returned useful, current results.

Traces (local, ignored):

- `evals/results/dogfood-combo-chase-hud-debug.log`
- `evals/results/dogfood-combo-chase-layout-fix-debug.log`

## 2026-07-21: Most Wanted Bounty

Claude added a ten-point bounty for catching the uniquely highest-scoring live
hider while at least two hiders remain. Eligibility is computed after the
pending guard and before mutation, requires both the tracked count and an
actually examined second hider, compares live `score`, and rejects every tie.
The bonus stacks after frenzy, combo, and Buzzer Beater calculations; the
existing total and a `MOST WANTED` tag render in the found feed.

- Scope: one CSL file, one constant, one feed snapshot boolean, and the existing
  catch/feed paths; no Player state, assets, imports, or new UI.
- Claude: 140.1 seconds, 52 turns, $0.68.
- LSP: eight workspace-symbol queries, four reference queries, four hovers, and
  one definition query. `Player.score`, `component_iterator`, catch identity,
  and the edited seven-parameter feed signature all resolved.
- LSP latency: 490 ms cold; warm workspace symbols took 1-8 ms, references
  16-19 ms, hovers 5-210 ms, and definition 39 ms. The 210 ms core hover was an
  isolated successful response, not a correctness or repeatable latency defect.
- Result: compiler-clean; 8,280 declarations and 23,922 occurrences analyzed.
- Improvement decision: no server change; all pre/post-edit semantic results
  were current and unambiguous.

Trace: `evals/results/dogfood-most-wanted-debug.log` (local, ignored).

## 2026-07-21: Close Call Escape

Claude added a personal hider reward for winning from HUNTING with a seeker
within eight world units. Every surviving hider is evaluated independently with
squared distance, receives ten points at most once, and gets a local
`CLOSE CALL +10` line in the existing victory overlay. The per-player reveal
snapshot clears at finish, score reset, and lobby return; the award precedes
final leaderboard publication and stacks with the survival bonus.

- Scope: two CSL files, one per-player boolean, two constants, the existing
  finish/reset paths, and a line in the existing victory overlay.
- Claude: 115.8 seconds, 44 turns, $0.65.
- LSP: nine workspace-symbol queries, four reference queries, and four hovers.
  Requested definition calls were not issued. Local and inherited position,
  squared-distance, finish, reset, and edited-field semantics resolved.
- LSP latency: 533 ms cold; warm workspace symbols took 2-10 ms, references
  17-26 ms, and hovers 18-158 ms.
- Result: compiler-clean; 8,291 declarations and 23,969 occurrences analyzed.
- Improvement decision: no server change. Semantic results were correct; the
  repeated omission of prompted definition calls is Claude instruction
  adherence, not an LSP protocol defect.

Trace: `evals/results/dogfood-close-call-escape-debug.log` (local, ignored).

## 2026-07-21: Daredevil Escape

Claude connected the earlier Bravery Whistle mechanic to a round-end hider
reward. A surviving hider who earned a nonzero Bravery bonus and wins from
HUNTING receives fifteen additional points and a personal `DAREDEVIL +15`
victory line. A dedicated awarded snapshot clears at finish, score reset, and
lobby return; the historical marker remains the already-retained
`bravery_banner_points` field. Final publication follows all awards.

- Scope: two CSL files, one per-player boolean, one constant, the existing
  finish/reset paths, and a line in the existing victory overlay.
- Claude: 101.5 seconds, 46 turns, $0.54.
- LSP: eleven workspace-symbol queries, five reference queries, three hovers,
  and one definition query. Bravery award, historical field, finish, reset,
  publication, and new snapshot semantics resolved across the feature paths.
- LSP latency: 689 ms cold; warm workspace symbols took 2-6 ms, references
  14-148 ms, hovers 2-25 ms, and definition 22 ms.
- Result: compiler-clean; 8,295 declarations and 23,997 occurrences analyzed.
- Improvement decision: no server change. Cross-feature navigation stayed
  current and unambiguous before and after edits.

Trace: `evals/results/dogfood-daredevil-escape-debug.log` (local, ignored).

## Runtime validation limitation

The Windows computer-use runtime could not connect to its required native pipe,
so these mechanics have compiler/LSP validation but not an automated in-editor
playtest in this environment.
