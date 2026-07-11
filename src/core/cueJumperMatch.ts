// Pure scoring helper for the Show Mode "Jump to cue" picker.
//
// Lives in `core/` (not next to the React component) so smoke tests can
// import it without pulling in React, zustand, or the rest of the UI tree.
// The component (`components/show/CueJumper.tsx`) re-exports the same
// function from here so there's exactly one definition.
//
// Why factor this out vs. inlining in the component?
//   - The matching rules are subtle (cue-number priority bump, multi-field
//     scoring, stable list-order tiebreak, skipped cues are *kept* in the
//     result). All of those are easier to reason about — and pin down with
//     unit tests — when they live in a pure function with no React
//     lifecycle around them.
//   - Keeping the helper pure means it can also feed any future surface
//     that wants the same behavior (a Cmd-K result group restricted to
//     cues, an OSC-driven goto-by-name endpoint, an export of "find this
//     cue across the bundle"), without those surfaces having to depend on
//     a React component file.

import { scoreMatch } from './paletteMatch';
import type { Cue } from '../types/scene';

/**
 * One filter result row. Mirrors the shape the CueJumper UI expects, but
 * carries no React state — just the cue + the per-field highlight indices
 * and the best score the matcher produced. Pinned in a stable shape so
 * smoke tests can assert on `.score`, `.idx`, etc.
 */
export interface ScoredCueRow {
  cue: Cue;
  /** Index in the source `cues[]` array — used to call setCuePointer / fireCue. */
  idx: number;
  /** Resolved scene label captured at filter time (used for display + match). */
  sceneLabel: string;
  /** Best score across (number, name, category, scene). 0 = empty-query passthrough. */
  score: number;
  /** Match indices for cue.number, only populated if it scored. */
  numberHits: number[];
  /** Match indices for cue.name. */
  nameHits: number[];
  /** Match indices for cue.category (empty when no category set). */
  categoryHits: number[];
  /** Match indices for the resolved scene label. */
  sceneHits: number[];
}

/**
 * Filter and score `cues` against `query`. Pure helper — same input always
 * returns the same output.
 *
 * Behavior pinned by smoke tests:
 *   - Empty / whitespace-only query → returns every cue in original list
 *     order with score 0. The caller renders all of them.
 *   - Non-empty query → keeps only cues with a positive match in any
 *     searchable field, sorted by score descending. Ties break by ORIGINAL
 *     list order (ascending idx) so a setlist with several "Verse" cues
 *     reads in the operator's expected sequence.
 *   - Cue numbers get a +50 score bump when they match — operators typing
 *     "7.5" almost always mean cue 7.5, even if some other cue's name
 *     contains those characters in a noisier substring.
 *   - Skipped cues are NOT filtered out. The picker is for jumping the
 *     pointer, and the operator may want to arm a skipped cue specifically
 *     to un-skip and recall it.
 *
 * @param cues               cue list (typically `cueList.cues`)
 * @param resolveSceneLabel  callback to turn a `sceneSlot` into a label.
 *                           Empty / null / negative slots should yield ''.
 * @param query              user-typed search string. Trimmed before scoring.
 */
export function filterAndScoreCues(
  cues: Cue[],
  resolveSceneLabel: (slot: number) => string,
  query: string
): ScoredCueRow[] {
  const q = (query ?? '').trim();
  const rows: ScoredCueRow[] = cues.map((cue, idx) => {
    const sceneLabel = resolveSceneLabel(cue.sceneSlot);
    if (!q) {
      return {
        cue,
        idx,
        sceneLabel,
        score: 0,
        numberHits: [],
        nameHits: [],
        categoryHits: [],
        sceneHits: [],
      };
    }
    const numberMatch = scoreMatch(cue.number, q);
    const nameMatch = scoreMatch(cue.name, q);
    const categoryMatch = scoreMatch(cue.category ?? '', q);
    const sceneMatch = scoreMatch(sceneLabel, q);

    // Cue-number priority bump. The bump is purely a tie-breaker against
    // false matches in other fields — a substring hit in `name` still beats
    // a subsequence hit in `number`, but a clean "7.5"-on-"7.5" equality
    // won't be displaced by a low-quality subsequence match in some other
    // cue's title.
    const numberScore = numberMatch.score >= 0 ? numberMatch.score + 50 : -1;

    const best = Math.max(numberScore, nameMatch.score, categoryMatch.score, sceneMatch.score);
    return {
      cue,
      idx,
      sceneLabel,
      score: best,
      numberHits: numberMatch.score >= 0 ? numberMatch.matchIndices : [],
      nameHits: nameMatch.score >= 0 ? nameMatch.matchIndices : [],
      categoryHits: categoryMatch.score >= 0 ? categoryMatch.matchIndices : [],
      sceneHits: sceneMatch.score >= 0 ? sceneMatch.matchIndices : [],
    };
  });

  if (!q) return rows;

  const filtered = rows.filter((r) => r.score > 0);
  filtered.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.idx - b.idx;
  });
  return filtered;
}
