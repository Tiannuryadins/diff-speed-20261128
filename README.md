# Diff two texts faster — 27 November 2026

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Tiannuryadins/diff-speed-20261128/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Tiannuryadins/diff-speed-20261128/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

An entry for the make.fun bounty **"Diff two texts faster"**
(`diff-speed-01-run-20261126`): $100 in prizes, $10 each for 1st–10th.
Entries close Sunday 29 November 2026, 06:07 UTC (13:07 WIB). Entry is free.

## The idea

A faster drop-in for make.fun's own `makefun-diff` 1.0.0 that answers
exactly as it does on every case. The reference implementation spends its
time allocating one linked-list path object per step of Myers's greedy
search; this one replaces that with a flat typed-array search that makes
the same decisions:

- the common prefix and suffix are trimmed first, exactly as the reference;
- the search keeps, per depth and diagonal, the furthest old-line count in
  a `Uint16Array` (two ping-pong rows plus one flat snapshot store, copied
  with a bulk `.set()` per depth);
- the tie-break is the reference's — a deletion wins when it reaches as
  far into the old text as the insertion, and a step past either text's
  end is no candidate — and the backtrack replays that same rule from the
  snapshots, so the script rebuilt is the reference's script, not merely
  a shortest one;
- lines are compared as strings with their newline-or-its-absence, never
  interned: the search only compares lines inside its snakes, and those
  are few.

`main.ts` is the house driver, kept as-is; `solve.js` is the faster module.
No dependencies, no network, no secrets; the work per case is
deterministic, so two runs agree byte for byte.

## Local check

```bash
# run on the kit's practice set (from the kit directory):
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts
```

## Benchmarks (practice set, this VM, Node 24)

| case | lines | house baseline | this entry |
|------|------:|----------------:|-----------:|
| g-0001 | 27,072 | ~460 ms | ~150 ms |
| g-0002 | 25,134 | ~410 ms | ~150 ms |
| g-0003 | 31,524 | ~375 ms | ~125 ms |
| g-0004 | 21,584 | ~310 ms | ~140 ms |

About 2.5× faster than the house baseline on the practice set, with
byte-identical answers on every case.
