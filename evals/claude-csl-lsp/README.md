# Claude Code CSL LSP evaluation

This suite compares Claude Code on the same isolated copy of Paintgame with two arms:

- `baseline`: user settings are excluded and no CSL plugin is loaded.
- `plugin`: the local `claude-plugin` directory is loaded explicitly.

The alternating arm order reduces warm-cache and time-of-run bias. Use at least three runs per arm
for a directional result and five or more before making release decisions.

## Cases

### Core definition and references

Claude must resolve a method call from game code into `core:ao`, report the exact compiler-owned
declaration, and enumerate its semantic references. Six exact checks score the answer; no subjective
judge is involved.

### Repair hidden compiler error

The harness introduces one realistic identifier typo into an otherwise clean copy. Claude must make
the smallest repair. The grader reruns the deployed compiler and compares every CSL file with the
known-good source. Compiler success is 70% of the score and an exact minimal repair is 30%.

## Metrics

Each arm records quality, wall time, Claude API duration, tokens, turns, cost, total tool calls, and
tool calls by name. Positive efficiency percentages in the report mean the plugin used less time,
tokens, or tooling than baseline.

## Run it

Validate fixtures without spending Claude usage:

```powershell
npm run eval:claude-lsp -- --dry-run
```

Run an inexpensive pilot:

```powershell
npm run eval:claude-lsp -- --runs 1 --model sonnet --max-budget-usd 0.25
```

Run the recommended comparison:

```powershell
npm run eval:claude-lsp -- --runs 5 --model sonnet --max-budget-usd 0.50
```

The budget is a ceiling **per Claude invocation**. Two cases, two arms, and five runs create twenty
invocations, so choose the ceiling accordingly. Results are written under `evals/results/` and are
ignored by Git.

Override the demo project or compiler when needed:

```powershell
npm run eval:claude-lsp -- `
  --project C:\path\to\game\scripts `
  --compiler C:\path\to\AllOutClient.exe
```

The navigation case currently expects Paintgame symbols and line numbers. A different project can
still exercise the repair case with `--case repair-hidden-compiler-error`, provided it contains the
same mutation target; otherwise add a project-specific case before drawing conclusions.

## Interpretation

Treat a one-run pilot as plumbing validation only. The useful headline is quality delta first, then
median token and time reduction. Inspect per-run records when an arm fails: quota errors, model
refusals, or infrastructure failures should be excluded and rerun, not scored as LSP quality.

Claude Code 2.1.215 exposes a native `claude plugin eval` command, but it is currently account-gated
as early access here. This harness provides the same with/without-plugin experiment now, using
deterministic CSL-specific graders.
