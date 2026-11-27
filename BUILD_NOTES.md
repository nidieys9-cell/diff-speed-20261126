# BUILD NOTES — diff-speed-01 (Diff two texts faster, 2026-11-27 round)

Entry repo: `~/workspace/makefun/repo-diff-speed/` — `solve.js`, `main.ts`
(kept from the house baseline's driver, incl. `--no-incremental-marking`),
`README.md`, `LICENSE` (MIT). Total repo size 16,687 bytes (limit 1,048,576).

## Practice set score (grade-local, --driver process)

- `node cli/makefun.mjs grade-local --kit . --bot ~/workspace/makefun/repo-diff-speed --driver process`
- scores: `{"cases_passed":4,"cases_total":4,"passed":1}`; checks 4 of 4 points.
- L1 regrade reproduced byte for byte.
- result_sha256 (process driver, local node v24.22.1 — will differ on the server's node v26.13.1):
  `9844acf4b4613c2c25646efeee6395dee1653ada2ba3c721ad15ee721d6d42f5`

## Speed vs the house baseline (makefun-diff 1.0.0), practice set, this machine

Practice cases: ~21.5k–31.5k lines, ~0.84–1.24M chars each; edit distance
D ≈ 3,477–3,979 per case (deleted+inserted ≈ 3,500–3,980).

- Steady state, in-process `run()` totals for all 4 cases (3 rounds):
  mine 235–245 ms; baseline 1,258–1,321 ms → **≈ 5.4x faster** on compute.
  Per case ≈ 60 ms mine vs ≈ 320 ms baseline.
- Whole-driver runs (`node main.ts`, fresh process each time, incl. node
  startup ≈ 100 ms and JIT warmup): mine 618–710 ms; baseline
  1,575–1,702 ms → **≈ 2.5x faster**. The gap between the two ratios is
  the one-time JIT warmup of the hot loop (~250–330 ms, spread over the
  first cases of a fresh process); the server's heat runs fresh containers,
  so the driver-level ratio is the more honest expectation, while the
  null-entry control subtracts startup but not this warmup.
- Phase split (steady state, per case): tokenize+intern ≈ 16 ms, Myers
  search+backtrack ≈ 41 ms, patch building ≈ 3 ms.

## Correctness: fuzzing against the reference

All comparisons are byte-for-byte `run(input) === diffPatch(input)` against
`baselines/makefun-diff/vendor/makefun-diff/index.js`:

- Generator-drawn realistic cases (kit's own `diff-pairs.mjs`, fresh seeds,
  all index variants incl. CRLF case 0 and bare-ending cases 1–3): 70 cases
  across six fuzz runs, 0 failures.
- Small random texts over tiny alphabets (heavy tie-break stress, `\r`
  mixes, bare endings, swaps/duplicates): 26,000 cases, 0 failures.
- Hand-written edge cases (34): empty texts, single line, no trailing
  newline, `\r`/`\r\n` mixes, 100k-char lines, 500 blank lines, 200
  identical lines, fully reversed texts, unicode, combining vs precomposed
  characters, NUL bytes — 0 failures.
- Total: **26,274 checks (≈ 26,104 unique cases), 0 mismatches.**
- Determinism: each practice case run twice, byte-identical outputs.
- Adversarial: totally different 2,000-line texts (D = 4,000) match;
  empty → 20,000 lines matches (7 ms via the empty-side fast path);
  totally different 5,000-line texts (D = 10,000) match (578 ms).
  Note: a hypothetical case with D ≈ 20,000+ on both sides would grow the
  V table toward (D+1)² entries (≈ 1.6 GB at D = 20,000); the competition
  generator caps changed lines at 2,000, so scored cases stay near
  D ≈ 3,500–5,000 (V table ≈ 50–100 MB). Not a scored-set concern.

## Method

Exact replication of the reference's rule, faster representation:

- Lines are interned to small integer ids once (one Map pass over both
  texts). The id is `intern(part) * 2 + (bare last line ? 1 : 0)` built
  from the raw `split('\n')` parts, so two lines share an id exactly when
  they are the same code units, newline or its absence included. Every
  line comparison in the search and the snakes is then one integer compare.
- Common prefix, then common suffix, on ids; Myers's greedy search on the
  middle slices with the reference's exact candidates, validity checks and
  tie-break (deletion wins every tie, no edge-diagonal pruning).
- The V table is one flat `Int32Array` (row d at `d*d + 3*d + 1`, diagonal
  k at that base + k), reused across runs as scratch; `NONE = 1e9` folds
  each candidate's validity into its value. The winning path is rebuilt
  by backtracking over the stored V rows (same choices, same tie-break),
  then coalesced into runs exactly like the reference's components.
- The middle slices are padded with distinct sentinel ids (-1, -2) so a
  snake stops at either text's end on the equality alone.
- Empty-side fast path: if one middle side is empty, the script is all
  insertions/deletions of the other side.
- Patch building mirrors `diffPatch` exactly (change runs, hunks with
  3 lines of context, `%` lines for lines without a trailing newline).
- A 500-call warmup of the search on a tiny synthetic input runs at import
  time so the hot loop is JIT-optimized before the first graded case.

## Iteration history (v1 → final)

- v1: direct port — interned ids + flat V table + backtrack. Practice 4/4,
  ≈ 370 ms steady (baseline ≈ 1,300 ms).
- v2: INF sentinel (validity folds into candidates) + running indices in
  the hot loop. ≈ 330 ms.
- v2b: sentinel-padded middle slices, snake drops its bounds checks.
  ≈ 275 ms.
- v3: parts-based interning (`base*2+flag`, no `${part}\n` allocations).
  ≈ 243 ms.
- Warmup experiments: a big synthetic warmup (4,000 lines) and a 500-call
  tiny warmup both help the fresh-process total only modestly (≈ 60 ms);
  kept the cheap 500-call version (import ≈ 9 ms).
- Uniform-loop attempt: collapsing the three k-blocks into one loop with
  INF-padded rows was tried and REVERTED — it was correct after fixing
  row 0's padding slots, but the `vs[-1]` out-of-bounds read (returning
  `undefined`) poisoned V8's integer type feedback and steady state
  regressed ~50% (240 ms → 360 ms).
- Split: forward search extracted to `myersForward()` (backtrack stays in
  `myersRuns`); neutral on speed, kept for clarity. Final steady state
  ≈ 235–245 ms.

## Agent

- Build session (subagent) agent_id: `25685e6b-0172-4a83-833e-4cb2d1a7edc3`
  (parent agent id: `11cc898d-f26c-49ce-818f-26999c49332e`).
- No kit CLI bundle / check / submit was run; no GitHub repo created;
  no push; `~/workspace/makefun/makefun-keypair.json` and
  `~/.makefun/credentials` untouched; no keys uploaded anywhere.
- Local `git init` + commit only (author `nidieys9-cell`); nothing pushed.
- No personal information appears in any repo file (checked: no real name,
  phone, email, or address strings).

## Blocker — submission still needs the user

- This task was build-only. The entry is NOT submitted: creating the
  GitHub repo, pushing, bundling transcripts, and running
  `makefun check` / `submit` all still need the user's go-ahead, and the
  competition's kit-use confirmation for this project is still pending
  (same standing blocker as the 2026-11-26 news-image-20261125 build:
  the kit's packaging/submit step needs one explicit confirmation).
- Before submitting, confirm the GitHub repo name: the README badges use
  `nidieys9-cell/diff-speed-20261126` (following the
  `<short>-<date>` pattern of prior entries, e.g.
  `csv-reader-speed-20261121`); if the repo is created under a different
  name, update the three badge URLs in README.md first.
- Deadline: 2026-11-29T06:07Z (Beijing 2026-11-29 14:07).
