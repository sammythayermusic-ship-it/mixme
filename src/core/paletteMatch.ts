// Fuzzy-match scoring for the command palette.
//
// We deliberately keep the matcher tiny and predictable instead of pulling in
// a generic fuzzy library — the palette only ever scans a few hundred items
// (tabs, 32 channels, 8 aux ins, 16 buses, 100 scene slots, etc.) so a linear
// pass with a simple subsequence match is plenty fast and the behavior is
// easy to reason about.
//
// Scoring rules, highest to lowest:
//   1. Empty query                 -> score 0 (everything is shown,
//                                     ranked by the caller's priority)
//   2. Full string equality        -> 1000
//   3. Whole-word prefix at start  -> 800   ("ch 5" → "Channel 5")
//   4. Substring hit               -> 400 + leftmost-bonus + word-boundary bonus
//   5. Subsequence (chars in order)-> base 100 + tightness bonus
//   6. Otherwise                   -> -1 (rejected)
//
// All matching is case-insensitive. Diacritics are not folded — operator
// channel labels rarely contain them.

export interface MatchResult {
  /** Higher = better. -1 means "no match". */
  score: number;
  /** Indices in the haystack that the query characters mapped to. */
  matchIndices: number[];
}

const NO_MATCH: MatchResult = { score: -1, matchIndices: [] };

/**
 * Score `haystack` against `needle`. Returns -1 (no match) or a non-negative
 * score together with the indices of the matched characters (used by the UI
 * to highlight the hit).
 *
 * Behavior we explicitly want:
 *   - "ch5" matches "Channel 5" via subsequence (c → C, h → h, 5 → 5)
 *   - "kik" matches "Kick In" via subsequence (k → K, i → i, k → k)
 *   - "verse" beats "verse" with extra trailing characters via length penalty
 *   - case-insensitive: "VOX" matches "Lead Vox"
 *   - empty needle returns score 0 (caller handles ranking)
 */
export function scoreMatch(haystack: string, needle: string): MatchResult {
  if (!needle) return { score: 0, matchIndices: [] };
  if (!haystack) return NO_MATCH;

  const hay = haystack.toLowerCase();
  const ndl = needle.toLowerCase();

  // Tier 2: full equality.
  if (hay === ndl) {
    return { score: 1000, matchIndices: range(hay.length) };
  }

  // Tier 3: whole-string prefix.
  if (hay.startsWith(ndl)) {
    return { score: 800 - hay.length, matchIndices: range(ndl.length) };
  }

  // Tier 4: contiguous substring.
  const subIdx = hay.indexOf(ndl);
  if (subIdx >= 0) {
    let score = 400 - subIdx; // earlier matches rank higher
    // Word-boundary bonus: hit immediately after a separator.
    if (subIdx === 0 || isSep(hay[subIdx - 1])) score += 80;
    // Length penalty so shorter haystacks beat longer ones for the same hit.
    score -= Math.max(0, hay.length - ndl.length) * 0.5;
    const indices: number[] = [];
    for (let i = 0; i < ndl.length; i++) indices.push(subIdx + i);
    return { score, matchIndices: indices };
  }

  // Tier 5: subsequence — every needle char appears in order somewhere.
  const indices: number[] = [];
  let hi = 0;
  let consecutive = 0;
  let bestRun = 0;
  let firstHit = -1;
  for (let ni = 0; ni < ndl.length; ni++) {
    const target = ndl[ni];
    let found = -1;
    while (hi < hay.length) {
      if (hay[hi] === target) {
        found = hi;
        hi++;
        break;
      }
      hi++;
    }
    if (found < 0) return NO_MATCH;
    if (firstHit < 0) firstHit = found;
    if (indices.length > 0 && found === indices[indices.length - 1] + 1) {
      consecutive++;
      if (consecutive > bestRun) bestRun = consecutive;
    } else {
      consecutive = 0;
    }
    indices.push(found);
  }
  // 100 base, plus a tightness bonus from the longest run, plus a small
  // bonus for hitting near the start, minus a length penalty.
  const tightness = bestRun * 10;
  const earlyHit = Math.max(0, 30 - firstHit);
  const lengthPenalty = Math.max(0, hay.length - ndl.length) * 0.3;
  return {
    score: 100 + tightness + earlyHit - lengthPenalty,
    matchIndices: indices,
  };
}

/** Returns true if `ch` is a token boundary character (space, dash, slash, …). */
function isSep(ch: string | undefined): boolean {
  if (!ch) return true;
  return /[\s\-_/.()[\]:]/.test(ch);
}

function range(n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(i);
  return out;
}

// ---------------------------------------------------------------------------
// Highlight helpers
// ---------------------------------------------------------------------------

/**
 * Slice a string into alternating (matched / unmatched) runs given a sorted
 * list of match indices. Used by the palette UI to render `<mark>` segments
 * without React fragments per character.
 */
export interface HighlightSegment {
  text: string;
  matched: boolean;
}

export function buildHighlight(text: string, indices: number[]): HighlightSegment[] {
  if (indices.length === 0) return [{ text, matched: false }];
  const segs: HighlightSegment[] = [];
  let cursor = 0;
  let i = 0;
  while (i < indices.length) {
    const start = indices[i];
    let end = start;
    while (i + 1 < indices.length && indices[i + 1] === end + 1) {
      end++;
      i++;
    }
    if (start > cursor) segs.push({ text: text.slice(cursor, start), matched: false });
    segs.push({ text: text.slice(start, end + 1), matched: true });
    cursor = end + 1;
    i++;
  }
  if (cursor < text.length) segs.push({ text: text.slice(cursor), matched: false });
  return segs;
}
