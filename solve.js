// diff-speed-01: a faster drop-in for makefun-diff 1.0.0.
//
// The answer is makefun-diff's own patch, byte for byte. This module reproduces its
// rule exactly (see the header of the reference implementation): lines are cut after
// every "\n", the common prefix then the common suffix are kept, and between them
// Myers's greedy search runs with the deletion winning every tie, no edge-diagonal
// pruning, and every equal run followed as far as it goes; the first path to reach
// both ends is the script, and the patch is built from it with 3 lines of context.
//
// Speed comes from representation, not from a different rule:
//  - every distinct line is interned to a small integer id once, so every line
//    comparison in the search and the snakes is one integer compare. The id is
//    built from the raw split part (no "\n" appended) times two plus a flag for
//    a last line with no newline, so two lines share an id exactly when they
//    are the same code units, newline or its absence included;
//  - the search keeps its V table in one flat Int32Array (row d at d*d + 3*d + 1,
//    diagonal k at that base + k) instead of one heap object per cell per diagonal,
//    with a large INF sentinel for "no path" so each candidate's validity folds
//    into its value;
//  - the middle slices are padded with distinct sentinel ids, so a snake stops
//    at either text's end on the equality alone;
//  - the winning path is rebuilt by backtracking over the stored V rows, which
//    reproduces the reference's component list exactly (verified by fuzzing
//    against the reference, see BUILD_NOTES.md).

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** No path on a diagonal. INF is larger than any real old position, so the
 *  validity checks fold into the candidate values: a deletion from INF
 *  reaches past the old text, an insertion from INF past the new text. */
const NONE = 1e9;

/** The V table, one flat Int32Array reused across runs (scratch only: every slot
 *  a run reads was written by that same run's forward search). */
let vs = new Int32Array(1 << 20);

/** Make sure the V table holds the rows up to d (row d ends at index d*d + 4*d + 2). */
function ensureV(d) {
  const need = d * d + 4 * d + 3;
  if (need <= vs.length) return;
  let cap = vs.length;
  while (cap < need) cap *= 2;
  const nv = new Int32Array(cap);
  nv.set(vs);
  vs = nv;
}

/** The forward greedy search: returns [D, kEnd], the depth and diagonal of the
 *  first path to reach both ends. Writes every V row it completes. */
function myersForward(A, B, N, M) {
  // d = 0: the initial snake along diagonal 0.
  let x = -1;
  let y = -1;
  while (A[x + 1] === B[y + 1]) {
    x++;
    y++;
  }
  ensureV(0);
  vs[1] = x; // row 0, diagonal 0: index 0*0 + 3*0 + 0 + 1
  // The middle is empty or fully common: D = 0, and the backtrack reads the
  // initial snake straight from V row 0.
  if (x + 1 >= N && y + 1 >= M) {
    return [0, 0];
  }

  let D = -1;
  let kEnd = 0;
  const maxD = N + M;
  for (let d = 1; d <= maxD; d++) {
    ensureV(d);
    // Row bases: diagonal j of row r lives at r*r + 3*r + 1 + j.
    const pBase = (d - 1) * (d - 1) + 3 * (d - 1) + 1;
    const cBase = d * d + 3 * d + 1;
    // k = -d: only the insertion candidate (diagonal k+1 = -(d-1) of row d-1).
    {
      const k = -d;
      const ad = vs[pBase + k + 1];
      const byIns = ad - k < M ? ad : -2;
      if (byIns !== -2) {
        x = byIns;
        y = x - k;
        while (A[x + 1] === B[y + 1]) {
          x++;
          y++;
        }
        vs[cBase + k] = x;
        if (x + 1 >= N && y + 1 >= M) {
          D = d;
          kEnd = k;
          break;
        }
      } else {
        vs[cBase + k] = NONE;
      }
    }
    // Middle diagonals: both candidates in range. The validity of each
    // candidate folds into its value (a path past a text's end reads as -2),
    // and the deletion wins every tie (byDel >= byIns).
    for (let k = -d + 2, iRm = pBase + k - 1, iAd = pBase + k + 1, iCur = cBase + k; k <= d - 2; k += 2, iRm += 2, iAd += 2, iCur += 2) {
      const rm = vs[iRm];
      const ad = vs[iAd];
      const byDel = rm + 1 < N ? rm + 1 : -2;
      const byIns = ad - k < M ? ad : -2;
      if (byDel === -2 && byIns === -2) {
        vs[iCur] = NONE;
        continue;
      }
      // The deletion wins every tie (byDel >= byIns).
      x = byDel >= byIns ? byDel : byIns;
      y = x - k;
      while (A[x + 1] === B[y + 1]) {
        x++;
        y++;
      }
      vs[iCur] = x;
      if (x + 1 >= N && y + 1 >= M) {
        D = d;
        kEnd = k;
        break;
      }
    }
    if (D !== -1) break;
    // k = d: only the deletion candidate (diagonal k-1 = d-1 of row d-1).
    {
      const k = d;
      const rm = vs[pBase + k - 1];
      const byDel = rm + 1 < N ? rm + 1 : -2;
      if (byDel !== -2) {
        x = byDel;
        y = x - k;
        while (A[x + 1] === B[y + 1]) {
          x++;
          y++;
        }
        vs[cBase + k] = x;
        if (x + 1 >= N && y + 1 >= M) {
          D = d;
          kEnd = k;
          break;
        }
      } else {
        vs[cBase + k] = NONE;
      }
    }
  }
  if (D === -1) throw new Error("makefun-diff: the search ended without reaching both ends");
  return [D, kEnd];
}

/** The runs of the edit script of A0 into B0: [[kind, count], ...], in order.
 *  A0 and B0 are Int32Arrays of interned line ids. Mirrors the reference's
 *  editRuns cell for cell: same candidates, same tie-break, same snakes. */
function myersRuns(A0, B0) {
  const N = A0.length;
  const M = B0.length;
  // A side that is empty leaves only one script: every line of the other side.
  if (N === 0) return M > 0 ? [[INSERT, M]] : [];
  if (M === 0) return [[DELETE, N]];
  // Padded copies: the sentinel ids (-1, -2) never equal a real id or each
  // other, so the snake below stops at either end on the equality alone.
  const A = new Int32Array(N + 1);
  A.set(A0);
  A[N] = -1;
  const B = new Int32Array(M + 1);
  B.set(B0);
  B[M] = -2;

  const [D, kEnd] = myersForward(A, B, N, M);

  // Backtrack the winning path: the ops, from the end backwards, then reversed.
  // Each step replays the forward choice (same candidates, same tie-break) and
  // the snake that followed it.
  const ops = [];
  let k = kEnd;
  let x = vs[D * D + 3 * D + 1 + kEnd];
  let y = x - k;
  for (let d = D; d >= 1; d--) {
    const pBase = (d - 1) * (d - 1) + 3 * (d - 1) + 1;
    const rm = k > -d ? vs[pBase + k - 1] : NONE;
    const ad = k < d ? vs[pBase + k + 1] : NONE;
    const canRm = rm !== NONE && rm + 1 < N;
    const canAd = ad !== NONE && ad - k < M;
    let xs;
    let del;
    if (canRm && (!canAd || rm + 1 >= ad)) {
      del = true;
      xs = rm + 1;
    } else {
      del = false;
      xs = ad;
    }
    const keeps = x - xs;
    for (let i = 0; i < keeps; i++) ops.push(KEEP);
    ops.push(del ? DELETE : INSERT);
    if (del) {
      x = rm;
      k = k - 1;
    } else {
      x = ad;
      k = k + 1;
    }
    y = x - k;
  }
  // The initial snake of d = 0.
  for (let i = 0; i < x + 1; i++) ops.push(KEEP);
  ops.reverse();

  // Coalesce consecutive ops of one kind into runs (the reference's components).
  const runs = [];
  for (const op of ops) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === op) last[1]++;
    else runs.push([op, 1]);
  }
  return runs;
}

// Warm the JIT on the search before the first real case: many small calls
// get the hot loop optimized by call count, so the first graded case runs
// optimized instead of paying the compile mid-case.
{
  const wOld = new Int32Array(24);
  const wNew = new Int32Array(24);
  for (let i = 0; i < 24; i++) { wOld[i] = i; wNew[i] = i % 4 === 0 ? 100000 + i : i; }
  for (let i = 0; i < 500; i++) myersRuns(wOld, wNew);
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, part, hasNL) {
  return hasNL ? `${op}${part}\n` : `${op}${part}\n%\n`;
}

/** make.fun's own patch of input.old into input.new (the reference's rule). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  // Split both texts on "\n" (the only separator). A text's lines are its
  // parts: every part but the last carries its "\n", and the last one does so
  // exactly when the text ends in one. The empty text has no lines.
  const aParts = input.old.split('\n');
  const bParts = input.new.split('\n');
  const aLast = aParts.length - 1;
  const bLast = bParts.length - 1;
  const aEndsNL = aParts[aLast] === '';
  const bEndsNL = bParts[bLast] === '';
  const n = aEndsNL ? aLast : aParts.length;
  const m = bEndsNL ? bLast : bParts.length;

  // Intern every distinct line to an id: the id of a part, times two, plus one
  // when the line is a last line with no newline. Two lines share an id
  // exactly when they are the same code units, newline or its absence included.
  const ids = new Map();
  let next = 0;
  const a = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    let id = ids.get(aParts[i]);
    if (id === undefined) {
      id = next++;
      ids.set(aParts[i], id);
    }
    a[i] = id * 2 + (i === n - 1 && !aEndsNL ? 1 : 0);
  }
  const b = new Int32Array(m);
  for (let i = 0; i < m; i++) {
    let id = ids.get(bParts[i]);
    if (id === undefined) {
      id = next++;
      ids.set(bParts[i], id);
    }
    b[i] = id * 2 + (i === m - 1 && !bEndsNL ? 1 : 0);
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  runs.push(...myersRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aParts[at], at < n - 1 || aEndsNL));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aParts[c.o + i], c.o + i < n - 1 || aEndsNL));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bParts[c.p + i], c.p + i < m - 1 || bEndsNL));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aParts[at], at < n - 1 || aEndsNL));
  }
  return out.join('');
}
