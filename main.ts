// Nonogram solver for make.fun's "Build the best nonogram solver, 2 December 2026".
//
// One program, one run, ten puzzles. Each puzzle is solved exactly when it can
// be, and heuristically when it cannot, but every puzzle is always answered
// with a grid in the stated format.
//
// How it works
// ------------
// 1. EXACT phase (per puzzle, deterministic work budget counted in line
//    solves, never wall-clock time, so two runs agree byte for byte):
//      a. Line solving: every row and column solved exactly by a
//         forward/backward dynamic program (all placements weighed, only the
//         cells every placement agrees on are fixed), to a fixed point.
//      b. Probing: every still-unknown cell is tried both ways; a value that
//         contradicts is ruled out, and cells both trials agree on are fixed.
//         Repeated to a fixed point. This is what cracks the medium puzzles:
//         probing alone leaves only ~25 unknown cells on a 44x43.
//      c. Depth-first search: branch on the first unknown cell of the line
//         with the fewest unknowns, probing at shallow nodes, line solving
//         deeper. Chronological backtracking, FILLED tried before EMPTY.
// 2. HEURISTIC phase (only for puzzles the exact phase leaves unsolved):
//    cell-flip simulated annealing over the whole grid, scored by the sum
//    over all rows and columns of a block-distance to the target clues.
//    Fixed iteration counts and a fixed-seed PRNG, so it is deterministic.
//    It is a best-effort lottery ticket for the large random puzzles, whose
//    lines each admit hundreds of thousands of placements and which no
//    line-only search can finish in budget.
// 3. Whatever the best grid found is (a verified solution, the annealer's
//    best, or the exact phase's partial grid with unknowns written empty),
//    it is written out in the stated format, so every instance is answered.
//
// Budgets are work, not time: a fixed number of line solves for the exact
// phase and a fixed number of annealing iterations, scaled by puzzle size.
// Nothing in this file reads the wall clock, the environment, or any file
// outside the input and output directories. No network, no dependencies,
// only Node's built-ins. Plain JavaScript in a .ts file (Node 22 runs it
// as-is; erasable syntax only).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32). Used only by the annealing phase.
// ---------------------------------------------------------------------------
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Exact line solver: one line solved by forward/backward reachability.
// `line` holds UNKNOWN/FILLED/EMPTY per cell, `clue` the block lengths.
// Writes the cells every consistent placement agrees on into `out`
// (UNKNOWN where placements disagree) and returns false on contradiction.
// Scratch buffers are allocated once and reused; the entries the DP never
// writes (fwd[j][0] for j>=1, bwd[j][L] for j<k) are cleared explicitly,
// because a reused buffer would otherwise read a stale value as reachable.
// ---------------------------------------------------------------------------
function makeLineSolver(maxL) {
  const cap = 8192;
  const fwd = new Uint8Array(cap);
  const bwd = new Uint8Array(cap);
  const canEmpty = new Uint8Array(256);
  const fillMark = new Int32Array(256);
  const emptyBefore = new Int32Array(256);
  const filledBefore = new Int32Array(256);
  return function solveLine(line, clue, out) {
    const L = line.length;
    const k = clue.length;
    for (let i = 0; i < L; i++) {
      emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
      filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
    }
    const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
    const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;
    const W1 = L + 1;
    for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
    for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W1;
      for (let i = 1; i <= L; i++) {
        let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
        const s = i - len;
        if (!ok && s >= 0 && noEmpty(s, i)) {
          if (j === 1) ok = fwd[s] === 1;
          else ok = s >= 1 && line[s - 1] !== FILLED && fwd[(j - 1) * W1 + s - 1] === 1;
        }
        fwd[base + i] = ok ? 1 : 0;
      }
    }
    if (fwd[k * W1 + L] !== 1) return false;
    const W2 = L + 2;
    for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;
    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * W2;
      for (let i = L - 1; i >= 0; i--) {
        let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
        const e = i + len;
        if (!ok && e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * W2 + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        }
        bwd[base + i] = ok ? 1 : 0;
      }
    }
    for (let c = 0; c < L; c++) canEmpty[c] = 0;
    for (let c = 0; c < L; c++) {
      if (line[c] === FILLED) continue;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) { canEmpty[c] = 1; break; }
      }
    }
    for (let i = 0; i <= L; i++) fillMark[i] = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (!noEmpty(s, s + len)) continue;
        const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        if (!right) continue;
        fillMark[s]++;
        fillMark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c];
      const f = run > 0;
      const e = canEmpty[c] === 1;
      if (!f && !e) return false;
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
    return true;
  };
}

// Whether a complete grid satisfies every clue.
function verify(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const lineClue = (cells) => {
    const out = [];
    let run = 0;
    for (const c of cells) {
      if (c === FILLED) run++;
      else if (run > 0) { out.push(run); run = 0; }
    }
    if (run > 0) out.push(run);
    return out;
  };
  for (let y = 0; y < H; y++) {
    if (!same(lineClue(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = [];
    for (let y = 0; y < H; y++) col.push(grid[y * W + x]);
    if (!same(lineClue(col), cols[x])) return false;
  }
  return true;
}

// Propagation to a fixed point over dirty rows/columns. Mutates `grid`.
// Returns {status: 'solved'|'stuck'|'contradiction', work} with work counting
// the line solves spent, the deterministic budget unit.
function makePropagator(puzzle) {
  const { width: W, height: H, rows, cols } = puzzle;
  const solveLine = makeLineSolver(Math.max(W, H));
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  function lineSolve(grid, budget, dirtyRows, dirtyCols) {
    const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
    const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
    let work = 0;
    for (let more = true; more;) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          rowBuf[x] = grid[y * W + x];
          if (rowBuf[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++work > budget) return { status: 'stuck', work };
        if (!solveLine(rowBuf, rows[y], rowOut)) return { status: 'contradiction', work };
        for (let x = 0; x < W; x++) {
          if (rowOut[x] !== rowBuf[x]) {
            grid[y * W + x] = rowOut[x];
            colDirty[x] = 1;
            more = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          colBuf[y] = grid[y * W + x];
          if (colBuf[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++work > budget) return { status: 'stuck', work };
        if (!solveLine(colBuf, cols[x], colOut)) return { status: 'contradiction', work };
        for (let y = 0; y < H; y++) {
          if (colOut[y] !== colBuf[y]) {
            grid[y * W + x] = colOut[y];
            rowDirty[y] = 1;
            more = true;
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] === UNKNOWN) return { status: 'stuck', work };
    }
    return { status: verify(puzzle, grid) ? 'solved' : 'contradiction', work };
  }
  return { lineSolve };
}

// Probing: line-solve, then try every unknown cell both ways. A value that
// contradicts is ruled out (the other value is fixed); cells both trials
// agree on are fixed. Repeats until a full pass moves nothing.
function makeProber(puzzle, propagator) {
  const { width: W, height: H } = puzzle;
  const { lineSolve } = propagator;
  function trial(grid, cell, value, budget) {
    const g = grid.slice();
    g[cell] = value;
    const dr = new Uint8Array(H);
    const dc = new Uint8Array(W);
    dr[(cell / W) | 0] = 1;
    dc[cell % W] = 1;
    const r = lineSolve(g, budget, dr, dc);
    return { grid: g, status: r.status, work: r.work };
  }
  function probe(grid, budget) {
    let work = 0;
    let r = lineSolve(grid, budget);
    work += r.work;
    if (r.status !== 'stuck' || work > budget) return { status: r.status, work };
    for (let moved = true; moved;) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        const a = trial(grid, cell, FILLED, budget - work);
        work += a.work;
        if (a.status === 'solved') {
          grid.set(a.grid);
          return { status: 'solved', work };
        }
        const b = trial(grid, cell, EMPTY, budget - work);
        work += b.work;
        if (work > budget) return { status: 'stuck', work };
        if (b.status === 'solved' && a.status === 'contradiction') {
          grid.set(b.grid);
          return { status: 'solved', work };
        }
        if (a.status === 'contradiction' && b.status === 'contradiction') {
          return { status: 'contradiction', work };
        }
        let changed = false;
        if (a.status === 'contradiction') {
          grid.set(b.grid);
          changed = true;
        } else if (b.status === 'contradiction') {
          grid.set(a.grid);
          changed = true;
        } else {
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
              grid[i] = a.grid[i];
              changed = true;
            }
          }
          if (changed) {
            r = lineSolve(grid, budget - work);
            work += r.work;
            if (r.status !== 'stuck') return { status: r.status, work };
          }
        }
        if (changed) moved = true;
      }
    }
    return { status: 'stuck', work };
  }
  return { probe };
}

// Branch cell: the first unknown cell of the line with the fewest unknowns.
function branchCell(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; }
  }
  return best;
}

// Exact phase: a root probe (its own work budget), then depth-first search
// over cells. The search probes at shallow nodes (depth <= probeDepth) and
// line-solves deeper; a negative probeDepth means the search never probes.
// All work shares one budget (probeBudget + searchBudget), counted in line
// solves. Returns {solution (or null), work, grid} where grid is the best
// partial grid reached (unknowns left as UNKNOWN) for the caller to fall
// back on.
function solveExact(puzzle, probeBudget, searchBudget, probeDepth) {
  const propagator = makePropagator(puzzle);
  const prober = makeProber(puzzle, propagator);
  const { lineSolve } = propagator;
  const totalBudget = probeBudget + searchBudget;
  let work = 0;
  let out = false;
  let bestGrid = null;
  let bestUnknown = Infinity;
  // Root probe first: it is what collapses the medium puzzles (a 44x43
  // costs ~75k line solves here) and its deductions persist even when the
  // budget cuts it short.
  const root = new Int8Array(puzzle.width * puzzle.height);
  if (probeBudget > 0) {
    const pr = prober.probe(root, probeBudget);
    work += pr.work;
    if (pr.status === 'solved') return { solution: root, work, grid: root };
  }
  const settle = (grid, depth) => {
    const remaining = totalBudget - work;
    let r;
    // Depth 0 is the already-probed root: a plain line solve confirms it
    // (cheap: one pass, nothing new). Probing runs at depths 1..probeDepth.
    if (probeDepth >= 0 && depth >= 1 && depth <= probeDepth) r = prober.probe(grid, remaining);
    else r = lineSolve(grid, remaining);
    work += r.work;
    if (work > totalBudget) out = true;
    return r.status;
  };
  const countUnknown = (grid) => {
    let n = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
    return n;
  };
  const visit = (grid, depth) => {
    if (out) return null;
    const status = settle(grid, depth);
    if (out || status === 'contradiction') return null;
    if (status === 'solved') return grid;
    const unk = countUnknown(grid);
    if (unk < bestUnknown) {
      bestUnknown = unk;
      bestGrid = grid.slice();
    }
    const cell = branchCell(puzzle, grid);
    if (cell < 0) return null;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      const sol = visit(g, depth + 1);
      if (sol || out) return sol;
    }
    return null;
  };
  // Search from the root-probed grid (its deductions carry over); the first
  // settle re-propagates it, which is cheap because most lines are already
  // decided or clean.
  const solution = visit(root, 0);
  if (!bestGrid) bestGrid = root.slice();
  return { solution, work, grid: bestGrid };
}

// ---------------------------------------------------------------------------
// Annealing phase: cell-flip simulated annealing.
//
// Cost of a grid = sum over every row and column of the block distance
// between the line's actual block lengths and its target clue: the aligned
// absolute differences plus the lengths of surplus/missing blocks. Zero
// exactly when every clue is satisfied. Moves flip one cell; only its row
// and column costs change, so each move costs one row scan plus one column
// scan. Fixed iteration count and fixed seed: fully deterministic.
// ---------------------------------------------------------------------------
function lineDistArr(arr, off, stride, L, target, buf) {
  let n = 0;
  let run = 0;
  for (let i = 0; i < L; i++) {
    const v = arr[off + i * stride];
    if (v) run++;
    else if (run) { buf[n++] = run; run = 0; }
  }
  if (run) buf[n++] = run;
  const k = target.length;
  let c = 0;
  const m = n < k ? n : k;
  for (let i = 0; i < m; i++) c += Math.abs(buf[i] - target[i]);
  for (let i = m; i < n; i++) c += buf[i] + 1;
  for (let i = m; i < k; i++) c += target[i] + 1;
  return c;
}

function solveAnneal(puzzle, iters, seed) {
  const { width: W, height: H, rows, cols } = puzzle;
  const rnd = mulberry32(seed);
  const grid = new Uint8Array(W * H);
  for (let i = 0; i < grid.length; i++) grid[i] = rnd() < 0.5 ? 1 : 0;
  const buf = new Int32Array(128);
  const rowCost = new Float64Array(H);
  const colCost = new Float64Array(W);
  let total = 0;
  for (let y = 0; y < H; y++) {
    rowCost[y] = lineDistArr(grid, y * W, 1, W, rows[y], buf);
    total += rowCost[y];
  }
  for (let x = 0; x < W; x++) {
    colCost[x] = lineDistArr(grid, x, W, H, cols[x], buf);
    total += colCost[x];
  }
  let best = total;
  const bestGrid = grid.slice();
  const T0 = 2.0;
  for (let it = 0; it < iters && total > 0; it++) {
    const y = (rnd() * H) | 0;
    const x = (rnd() * W) | 0;
    const idx = y * W + x;
    const T = T0 * (1 - it / iters) + 0.02;
    grid[idx] ^= 1;
    const nr = lineDistArr(grid, y * W, 1, W, rows[y], buf);
    const nc = lineDistArr(grid, x, W, H, cols[x], buf);
    const delta = nr - rowCost[y] + (nc - colCost[x]);
    if (delta <= 0 || rnd() < Math.exp(-delta / T)) {
      rowCost[y] = nr;
      colCost[x] = nc;
      total += delta;
      if (total < best) {
        best = total;
        bestGrid.set(grid);
      }
    } else {
      grid[idx] ^= 1;
    }
  }
  return { solved: total === 0, grid: total === 0 ? grid : bestGrid, cost: best };
}

// ---------------------------------------------------------------------------
// Driver.
// ---------------------------------------------------------------------------
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function gridText(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const out = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    for (let x = 0; x < W; x++) row += grid[y * W + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Work budgets by size tier: probe work + search work in line solves
// (exact) and iterations (anneal). Small: side <= 30. Medium: side <= 50.
// Large: side > 50.
// The exact probe budget is sized so probing can finish the medium puzzles
// (probing a 44x43 costs ~75k line solves) while the large ones only get a
// cheap root probe before the annealer takes over; the anneal budget keeps
// the whole set's wall time near a third of the 60 s limit on the grading
// machine. All budgets are work, never the clock, so runs are identical.
function budgets(puzzle) {
  const side = Math.max(puzzle.width, puzzle.height);
  if (side <= 30) return { probe: 20000, search: 40000, anneal: 200000, probeDepth: 2 };
  if (side <= 50) return { probe: 200000, search: 50000, anneal: 600000, probeDepth: 1 };
  return { probe: 25000, search: 20000, anneal: 800000, probeDepth: -1 };
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(I).sort()) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const b = budgets(puzzle);
  const exact = solveExact(puzzle, b.probe, b.search, b.probeDepth);
  let finalGrid = null;
  if (exact.solution && verify(puzzle, exact.solution)) {
    finalGrid = exact.solution;
  } else {
    const seed = 12345 + 7919 * (parseInt(id.slice(1), 10) || 0);
    const annealed = solveAnneal(puzzle, b.anneal, seed);
    if (annealed.solved && verify(puzzle, annealed.grid)) {
      finalGrid = annealed.grid;
    } else {
      // Best effort: the annealer's best grid. It is a valid-format answer
      // (unknowns do not exist here: every cell is 0 or 1), so the instance
      // stays answered even though it scores 0.
      finalGrid = annealed.grid;
    }
  }
  // finalGrid is Uint8Array of 0/1 here for annealed grids; exact solutions
  // use 1 for FILLED. gridText treats FILLED (1) as '#' and anything else
  // as '.', so both forms write correctly.
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, finalGrid));
}
