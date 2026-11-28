// diff-speed: a faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly make.fun's own patch of input { old, new }, two
// texts, as one JSON string — the same answer makefun-diff 1.0.0 returns on
// every case. The speed comes from replacing jsdiff's object-per-step Myers
// search with a flat typed-array one that makes the same decisions:
//
//   - Lines are compared as strings with their newline-or-its-absence, never
//     interned: the search itself only compares lines inside its snakes, and
//     those are few, so interning would cost more than it saves.
//   - The common prefix and suffix are trimmed first (the reference does the
//     same), then Myers's greedy search runs over the middle slices.
//   - The search keeps, per depth d and diagonal k, the furthest old-line
//     count in a Uint16Array (line counts here stay below 40,000, the
//     generator's cap, so 16 bits hold them; 65535 is the "no path" mark).
//     Two ping-pong rows hold the current and previous depth; every depth's
//     row is also copied into one flat snapshot store, which the backtrack
//     reads. The copy is a bulk .set(), the loop itself never touches the
//     big store.
//   - The tie-break is the reference's: on a diagonal the deletion's path
//     wins when it reaches as far into the old text as the insertion's, and
//     a step past either text's end is no candidate. The backtrack replays
//     the same rule from the snapshots, so the script it rebuilds is the
//     first path the forward search reaches both ends with — the reference's
//     script, not merely a shortest one.
//   - The patch is then written by the same rule as the reference: change
//     runs list deletions before insertions, a hunk shows up to 3 kept lines
//     before and after each run, runs at most 6 kept lines apart share a
//     hunk, and a line with no trailing newline is written with one and
//     followed by a "%" line.
//
// v2 (UNVERIFIED — drafted 28 Nov ~23:10 WIB, NOT yet benchmarked, fuzzed,
// or checked; an execution-risk flag on the workspace blocks running anything
// until the user approves in plain words): two overhead-only changes, the
// search, tie-break, snapshot layout and patch rule untouched:
//   - The snake's line comparison is inlined: no lineEq call per step, and
//     the line arrays plus the bare-line markers are hoisted to locals in
//     myers() and run(). Same comparison, same order, same result.
//   - The patch writer pushes the op, the line and the newline as three
//     separate parts instead of building one template string per line, so
//     the single final join() does the only copy. Byte-identical output:
//     [op, line, "\n"] joins to op+line+"\n", [op, line, "\n%\n"] to the
//     bare-line form.
// What v2 does NOT change (already tested by v1's bench4/prof2/cnt work):
// the ping-pong + bulk-copy snapshot store (it beat direct writes), no
// interning (a Map lookup per line costs more than the string compares it
// would save), and the exact forward/backtrack rule.
//
// Nothing is cached from one case to the next: the module-level arrays below
// are scratch only, fully rewritten for every depth of every case before
// any read. The work per case is deterministic, so two runs agree byte for
// byte.

const POISON = 65535; // "no path on this diagonal", in the Uint16 rows/store
const PRE = 6001; // snapshot store is pre-sized for an edit distance of 6000

/** The snapshot store: V_d lives at vs[d*d .. d*d + 2d]. Grown, never shrunk. */
let vs = new Uint16Array(PRE * PRE);
let vsCap = PRE * PRE;
/** Ping-pong rows for the current and previous depth. Grown as needed. */
let prev = new Uint16Array(1);
let cur = new Uint16Array(1);

function ensureVs(need) {
  if (need <= vsCap) return;
  let nc = vsCap;
  while (nc < need) nc *= 2;
  const n2 = new Uint16Array(nc);
  n2.set(vs);
  vs = n2;
  vsCap = nc;
}

function ensureRows(len) {
  if (prev.length >= len) return;
  prev = new Uint16Array(len);
  cur = new Uint16Array(len);
}

// ---------------------------------------------------------------- lines

// A text's lines: parts[i] is line i without its newline, n the line count,
// and bare the index of the line with no trailing newline (-1 when the text
// ends with one). Line i carries a newline exactly when i !== bare.
function splitLines(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const bare = parts[last] !== '' ? last : -1;
  const n = bare >= 0 ? parts.length : parts.length - 1;
  return { parts, n, bare };
}

// ---------------------------------------------------------------- Myers

// The greedy search over the middle slices A[aLo..aHi) into B[bLo..bHi).
// Returns { D, vs }: D the edit distance, vs the snapshot store.
function myers(A, aLo, aHi, B, bLo, bHi) {
  const n = aHi - aLo;
  const m = bHi - bLo;
  const kend = n - m;
  // Hoisted for the snakes: the line arrays and bare markers, so no property
  // load and no helper call happens per compared line.
  const ap = A.parts, bp = B.parts, ab = A.bare, bb = B.bare;
  ensureRows(2 * (n + m) + 1);
  // Depth 0: the snake from (0, 0).
  let x = 0;
  let y = 0;
  while (x < n && y < m && ap[aLo + x] === bp[bLo + y] && (aLo + x === ab) === (bLo + y === bb)) { x++; y++; }
  prev[0] = x;
  vs[0] = x;
  if (x === n && y === m) return { D: 0, vs };
  for (let d = 1; d <= n + m; d++) {
    let done = false;
    // Edge diagonal k = -d: an insertion only, from prev[0].
    {
      const vIns = prev[0];
      if (vIns !== POISON && vIns + d <= m) {
        let xx = vIns;
        let yy = xx + d;
        while (xx < n && yy < m && ap[aLo + xx] === bp[bLo + yy] && (aLo + xx === ab) === (bLo + yy === bb)) { xx++; yy++; }
        cur[0] = xx;
        if (-d === kend && xx === n) done = true;
      } else cur[0] = POISON;
    }
    // Inner diagonals k = -d+2 .. d-2: both candidates exist by range.
    for (let j = 2; j <= 2 * d - 2; j += 2) {
      const k = j - d;
      const vDel = prev[j - 2];
      const vIns = prev[j];
      const canDel = vDel !== POISON && vDel < n;
      const canIns = vIns !== POISON && vIns - k <= m;
      let xx;
      if (canDel && (!canIns || vDel + 1 >= vIns)) xx = vDel + 1;
      else if (canIns) xx = vIns;
      else { cur[j] = POISON; continue; }
      let yy = xx - k;
      while (xx < n && yy < m && ap[aLo + xx] === bp[bLo + yy] && (aLo + xx === ab) === (bLo + yy === bb)) { xx++; yy++; }
      cur[j] = xx;
      if (k === kend && xx === n) { done = true; break; }
    }
    // Edge diagonal k = d: a deletion only, from prev[2d-2].
    if (!done) {
      const vDel = prev[2 * d - 2];
      if (vDel !== POISON && vDel < n) {
        let xx = vDel + 1;
        let yy = xx - d;
        while (xx < n && yy < m && ap[aLo + xx] === bp[bLo + yy] && (aLo + xx === ab) === (bLo + yy === bb)) { xx++; yy++; }
        cur[2 * d] = xx;
        if (d === kend && xx === n) done = true;
      } else cur[2 * d] = POISON;
    }
    ensureVs((d + 1) * (d + 1));
    vs.set(cur.subarray(0, 2 * d + 1), d * d);
    if (done) return { D: d, vs };
    const t = prev;
    prev = cur;
    cur = t;
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

// The edit script over the middle slices, rebuilt from the snapshots by the
// same rule the forward search used. Returns runs [op, count], op 0 = keep,
// 1 = delete, 2 = insert, in order.
function backtrack(n, m, D, vs) {
  const segs = [];
  let x = n;
  let y = m;
  for (let d = D; d >= 1; d--) {
    const k = x - y;
    const prevOff = (d - 1) * (d - 1);
    const vDel = k > -d ? vs[prevOff + k + d - 2] : POISON;
    const vIns = k < d ? vs[prevOff + k + d] : POISON;
    const canDel = vDel !== POISON && vDel < n;
    const canIns = vIns !== POISON && vIns - k <= m;
    let x0;
    let del;
    if (canDel && (!canIns || vDel + 1 >= vIns)) { x0 = vDel + 1; del = true; }
    else if (canIns) { x0 = vIns; del = false; }
    else throw new Error('makefun-diff: the backtrack lost the path');
    const keep = x - x0;
    if (keep > 0) segs.push([0, keep]);
    if (del) {
      segs.push([1, 1]);
      x = x0 - 1;
      y = x0 - k;
    } else {
      segs.push([2, 1]);
      x = x0;
      y = x0 - k - 1;
    }
  }
  if (x > 0) segs.push([0, x]);
  segs.reverse();
  const runs = [];
  for (const [op, c] of segs) {
    const l = runs[runs.length - 1];
    if (l && l[0] === op) l[1] += c;
    else runs.push([op, c]);
  }
  return runs;
}

// ---------------------------------------------------------------- the patch

const KEEP = 0;
const DEL = 1;
const INS = 2;
const CONTEXT = 3;

function patchFromRuns(A, B, runs, prefix, suffix) {
  // Hoisted for the line writers below: no property load per written line.
  const ap = A.parts, bp = B.parts, ab = A.bare, bb = B.bare;
  const full = [];
  if (prefix > 0) full.push([KEEP, prefix]);
  for (const r of runs) full.push(r);
  if (suffix > 0) full.push([KEEP, suffix]);
  const n = A.n;
  const m = B.n;
  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of full) {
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
    if (kind === DEL) {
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
    const prevC = h !== undefined ? h[h.length - 1] : undefined;
    if (prevC !== undefined && c.o - (prevC.o + prevC.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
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
      // A written line is its op, the line, a newline, and "%" on a line of
      // its own when the line had none — pushed as parts, joined once below.
      for (; at < c.o; at++) out.push('=', ap[at], at === ab ? '\n%\n' : '\n');
      for (let i = 0; i < c.dels; i++) out.push('-', ap[c.o + i], c.o + i === ab ? '\n%\n' : '\n');
      for (let i = 0; i < c.ins; i++) out.push('+', bp[c.p + i], c.p + i === bb ? '\n%\n' : '\n');
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push('=', ap[at], at === ab ? '\n%\n' : '\n');
  }
  return out.join('');
}

// ---------------------------------------------------------------- entry

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const A = splitLines(input.old);
  const B = splitLines(input.new);
  const ap = A.parts, bp = B.parts, ab = A.bare, bb = B.bare;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < A.n && prefix < B.n && ap[prefix] === bp[prefix] && (prefix === ab) === (prefix === bb)) prefix++;
  let suffix = 0;
  while (suffix < A.n - prefix && suffix < B.n - prefix && ap[A.n - 1 - suffix] === bp[B.n - 1 - suffix] && (A.n - 1 - suffix === ab) === (B.n - 1 - suffix === bb)) suffix++;
  const { D, vs: snap } = myers(A, prefix, A.n - suffix, B, prefix, B.n - suffix);
  const runs = backtrack(A.n - suffix - prefix, B.n - suffix - prefix, D, snap);
  return patchFromRuns(A, B, runs, prefix, suffix);
}
