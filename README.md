# Nonogram solver — make.fun "Build the best nonogram solver, 2 December 2026"

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/Donnyp21/entry-nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/Donnyp21/entry-nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

One program (`main.ts`, Node 22, no dependencies) that answers all ten
puzzles of a set in one run. It reads `/input/<id>/puzzle.txt` and writes
`/output/<id>/solution.txt` for each instance.

## Method

1. **Exact phase** — a DP line solver (forward/backward reachability: only
   the cells every consistent placement agrees on are fixed), propagated to
   a fixed point; then **probing** (every unknown cell tried both ways, a
   contradicting value ruled out); then depth-first search branching on the
   first unknown cell of the line with the fewest unknowns, probing at
   shallow nodes. This solves every puzzle line solving alone can finish
   plus the medium ones probing collapses (a 44×43 probing leaves only ~25
   unknown cells).
2. **Annealing phase** — for puzzles the exact phase leaves unsolved,
   cell-flip simulated annealing scored by the sum over all rows and columns
   of the block distance to the target clues. A best-effort shot at the
   large random puzzles, whose lines each admit hundreds of thousands of
   placements and which no line-only search can finish in budget.
3. Every puzzle is always answered with a grid in the stated format, so an
   unsolved instance still counts as answered (0 points, not unanswered).

## Determinism

All budgets are work, never the clock: a fixed number of line solves for
the exact phase and a fixed number of annealing iterations with a fixed-seed
PRNG. The program never reads the wall clock, the environment, or files
outside the input/output directories, so two runs produce byte-identical
output.

## Local results (practice set)

- 6 of 10 solved exactly (i001–i006), score 600,000 / 1,000,000.
- The house baseline (line solving + 100 shallow guesses) solves 2 of 10
  on the same set (score 200,000).
- Whole-set wall time ~15 s on the build machine (limit 60 s).
