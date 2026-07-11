// Saved-prompt library — "Skills" in the Agent UI.
//
// A Skill is just a named prompt the engineer wants to keep around to replay
// later. ("Drum kit setup", "Festival input list", "Mute everything but
// vocals.") We persist them in localStorage under a dedicated key so they
// survive across sessions; no version envelope yet because the shape is
// trivial and back-compat costs nothing.
//
// Variable substitution (v2): a prompt can include `$name`-style placeholders
// (e.g. `color $range red`) which expand at pick-time via a small fill-in
// dialog in the AgentBar. Variables are simple identifiers — alphanumeric or
// underscore, no spaces — so the parser doesn't fight punctuation in the
// surrounding prose. A variable can appear more than once; every occurrence
// is replaced with the same user-supplied value. We collect distinct names
// in *first-seen order* so the fill-in dialog presents them in a predictable
// reading order rather than hashing them.

const STORAGE_KEY = 'mixme.agent.skills.v1';

/**
 * Variable placeholder pattern. We deliberately keep it simple — `$ident`
 * where ident is `[A-Za-z_][A-Za-z0-9_]*`. Standalone `$` (or `$` followed
 * by a non-identifier char like `$5`, `$$`, `$,`) is left untouched so
 * prompts can still mention dollar signs / unit phrasing without false
 * positives. Use `\$` to escape: `\$range` stays literal as `$range`.
 */
const VARIABLE_RE = /(\\)?\$([A-Za-z_][A-Za-z0-9_]*)/g;

export interface AgentSkill {
  id: string;
  /** Short label shown in the dropdown — e.g. "Drum kit setup". */
  label: string;
  /** The prompt that gets dropped into the agent input on replay. */
  prompt: string;
  /** ISO timestamp; sort newest-first in the picker. */
  createdAt: string;
}

let _idCounter = 0;
function makeId(): string {
  _idCounter += 1;
  return `skill_${Date.now().toString(36)}_${_idCounter.toString(36)}`;
}

export function loadSkills(): AgentSkill[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s): s is AgentSkill =>
        s && typeof s === 'object' &&
        typeof s.id === 'string' &&
        typeof s.label === 'string' &&
        typeof s.prompt === 'string'
      )
      // Defensive sort — the file might have been hand-edited; we always
      // present newest first in the picker.
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  } catch {
    return [];
  }
}

function save(skills: AgentSkill[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(skills));
  } catch {
    // Quota / disabled storage — silently fail. Same approach as the rest
    // of the app's persistence layer.
  }
}

/** Add a new skill with the given label + prompt. Returns the new id. */
export function addSkill(label: string, prompt: string): string {
  const skill: AgentSkill = {
    id: makeId(),
    label: label.trim() || 'Untitled skill',
    prompt: prompt.trim(),
    createdAt: new Date().toISOString(),
  };
  const list = loadSkills();
  save([skill, ...list]);
  return skill.id;
}

export function deleteSkill(id: string): void {
  save(loadSkills().filter((s) => s.id !== id));
}

export function renameSkill(id: string, label: string): void {
  const list = loadSkills();
  const idx = list.findIndex((s) => s.id === id);
  if (idx === -1) return;
  list[idx] = { ...list[idx], label: label.trim() || list[idx].label };
  save(list);
}

/**
 * Update both the label and the prompt for an existing skill in one shot.
 * Trim semantics mirror {@link addSkill}: empty/whitespace-only label falls
 * back to the existing label (so accidental wipes don't blank the row);
 * empty prompt is allowed (engineer wants a placeholder skill they'll fill in
 * later). Unknown ids are silent no-ops, matching the rest of the API. The
 * `createdAt` timestamp is preserved — edits don't bump the picker order, so
 * a long-lived skill stays where the operator expects to find it.
 */
export function editSkill(id: string, label: string, prompt: string): void {
  const list = loadSkills();
  const idx = list.findIndex((s) => s.id === id);
  if (idx === -1) return;
  const existing = list[idx];
  list[idx] = {
    ...existing,
    label: label.trim() || existing.label,
    prompt: prompt.trim(),
  };
  save(list);
}

/**
 * Clone a skill, inserting the copy immediately after the source. The new
 * skill gets a fresh id, "<label> (copy)" as a label hint, and a current
 * timestamp — operators tend to duplicate to template a variant, and the
 * "copy" suffix gives them a clear place to start renaming. Returns the new
 * id (or null if the source id wasn't found).
 *
 * Insertion is positional rather than time-sorted because the picker already
 * presents newest-first by default — adding a copy at the very top would
 * separate it from its sibling visually. Keeping them adjacent matches the
 * mental model of "this is a riff on that one".
 */
export function duplicateSkill(id: string): string | null {
  const list = loadSkills();
  const idx = list.findIndex((s) => s.id === id);
  if (idx === -1) return null;
  const src = list[idx];
  const copy: AgentSkill = {
    id: makeId(),
    label: `${src.label} (copy)`,
    prompt: src.prompt,
    createdAt: new Date().toISOString(),
  };
  const next = [...list.slice(0, idx + 1), copy, ...list.slice(idx + 1)];
  save(next);
  return copy.id;
}

/**
 * Move a skill one slot up (-1) or down (+1) in the picker order. No-op when
 * the move would push the skill past either end of the list, so a UI can
 * call this from "▲" / "▼" buttons without checking bounds itself. Unknown
 * ids are silent no-ops. Returns true if the list changed, false otherwise.
 *
 * The picker normally sorts newest-first by `createdAt`, but we deliberately
 * persist *positional* order here — the operator can curate a stable layout
 * once they've duplicated/edited a few entries, and `loadSkills` only
 * re-sorts when the persisted file looks unsorted (see the defensive sort
 * comment there). In practice an explicit move always wins because the file
 * shape it produces is no longer time-sorted, which is exactly what we want.
 */
export function moveSkill(id: string, direction: -1 | 1): boolean {
  const list = loadSkills();
  const idx = list.findIndex((s) => s.id === id);
  if (idx === -1) return false;
  const next = idx + direction;
  if (next < 0 || next >= list.length) return false;
  const copy = list.slice();
  const [item] = copy.splice(idx, 1);
  copy.splice(next, 0, item);
  save(copy);
  return true;
}

/**
 * Replace the entire skills list. Used by the import path after merging.
 * Exported for tests; the regular UI doesn't need it.
 */
export function setSkills(skills: AgentSkill[]): void {
  save(skills);
}

// ---------------------------------------------------------------------------
// Standalone bundle import / export — pure helpers, no DOM/storage.
// ---------------------------------------------------------------------------
//
// Project bundles already carry skills inline (so a save-project / load-
// project round trip preserves the operator's library). This pair gives the
// operator a way to ship skills *independently* of a project — useful for
// sharing a personal library between rigs, archiving a curated set before
// experimenting, or merging a colleague's library onto your own.
//
// On-disk shape mirrors the `mixme.snippets` bundle convention: a small
// envelope with `format`, `version`, `exportedAt`, and a payload key. Same
// versioning policy too — bump on incompatible shape changes; v1 readers
// accept v1 only and tell the operator to update.

/** On-disk schema version for skill bundles. Bump on incompatible changes. */
export const SKILL_BUNDLE_VERSION = 1;

/** Envelope tag — the readers check this before trusting a payload. */
export const SKILL_BUNDLE_FORMAT = 'mixme.skills';

export interface SkillBundle {
  format: typeof SKILL_BUNDLE_FORMAT;
  version: number;
  exportedAt: string;
  skills: AgentSkill[];
}

/**
 * Serialize a skill list to a bundle JSON string. Same indentation choice as
 * the snippet exporter — pretty-printed so the file is hand-inspectable when
 * shared via email / chat. The exporter never includes secrets (the skills
 * themselves are just labelled prompts), so we can be liberal about
 * formatting.
 */
export function formatSkillBundle(
  skills: AgentSkill[],
  now: Date = new Date()
): string {
  const bundle: SkillBundle = {
    format: SKILL_BUNDLE_FORMAT,
    version: SKILL_BUNDLE_VERSION,
    exportedAt: now.toISOString(),
    skills: skills.map((s) => ({
      id: s.id,
      label: s.label,
      prompt: s.prompt,
      createdAt: s.createdAt,
    })),
  };
  return JSON.stringify(bundle, null, 2);
}

/**
 * Parse a skill-bundle JSON string. Defensive — we can't trust the file shape
 * (it might be hand-edited, truncated, or from a different version), so every
 * field is checked before we trust it. Returns the parsed bundle on success,
 * or a string error code on failure for the UI to render. Same error-shape
 * convention as `importSnippets` and the rest of the importers.
 */
export function parseSkillBundle(
  text: string
): { bundle: SkillBundle } | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: 'File is not valid JSON.' };
  }
  if (!raw || typeof raw !== 'object') {
    return { error: 'Bundle is missing.' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== SKILL_BUNDLE_FORMAT) {
    return { error: `Wrong format: expected "${SKILL_BUNDLE_FORMAT}".` };
  }
  if (typeof obj.version !== 'number' || obj.version < 1) {
    return { error: 'Missing or invalid version.' };
  }
  if (obj.version > SKILL_BUNDLE_VERSION) {
    return { error: `Bundle version ${obj.version} is newer than this build.` };
  }
  if (!Array.isArray(obj.skills)) {
    return { error: 'Bundle is missing the skills array.' };
  }
  const cleaned: AgentSkill[] = [];
  for (const s of obj.skills) {
    if (!s || typeof s !== 'object') continue;
    const r = s as Record<string, unknown>;
    if (typeof r.label !== 'string' || typeof r.prompt !== 'string') continue;
    cleaned.push({
      id: typeof r.id === 'string' && r.id ? r.id : makeId(),
      label: r.label,
      prompt: r.prompt,
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date().toISOString(),
    });
  }
  return {
    bundle: {
      format: SKILL_BUNDLE_FORMAT,
      version: SKILL_BUNDLE_VERSION,
      exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
      skills: cleaned,
    },
  };
}

/**
 * Merge an incoming skill list onto an existing one. Pure — does NOT touch
 * localStorage; the caller decides where the merged list lands (the store's
 * import wrapper persists, smoke tests assert and discard).
 *
 * Merge rules:
 *   - Incoming skills with an id that already exists in the existing list
 *     are skipped (the operator's existing copy wins; we never silently
 *     overwrite).
 *   - Incoming skills whose `label::prompt` signature already exists are
 *     skipped too (catches the common case of re-importing a file you've
 *     already imported once).
 *   - Surviving incoming skills are prepended so the new arrivals are
 *     visible at the top of the picker on next open.
 *
 * Returns the merged list plus counts so the UI can render
 * "Imported N · skipped M".
 */
export function mergeSkills(
  existing: AgentSkill[],
  incoming: AgentSkill[]
): { merged: AgentSkill[]; added: number; skipped: number } {
  const seenIds = new Set(existing.map((s) => s.id));
  const seenSig = new Set(existing.map((s) => `${s.label}::${s.prompt}`));
  const accepted: AgentSkill[] = [];
  let skipped = 0;
  for (const s of incoming) {
    if (!s || typeof s.label !== 'string' || typeof s.prompt !== 'string') {
      skipped += 1;
      continue;
    }
    if (seenIds.has(s.id)) {
      skipped += 1;
      continue;
    }
    const sig = `${s.label}::${s.prompt}`;
    if (seenSig.has(sig)) {
      skipped += 1;
      continue;
    }
    seenIds.add(s.id);
    seenSig.add(sig);
    accepted.push(s);
  }
  return {
    merged: [...accepted, ...existing],
    added: accepted.length,
    skipped,
  };
}

/**
 * Convenience filename builder — mirrors the snippets / show-summary pattern
 * so the operator's downloads folder shows a uniform `mixme-*-YYYYMMDDHHmm`
 * pattern regardless of which exporter produced the file.
 */
export function skillBundleFilename(now: Date = new Date()): string {
  const yyyy = String(now.getFullYear()).padStart(4, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  return `mixme-skills-${yyyy}${mm}${dd}${hh}${mi}.json`;
}

// ---------------------------------------------------------------------------
// Variable substitution — pure helpers, no DOM/storage dependency. Exposed
// so the AgentBar can drive a fill-in dialog and the rules-engine smoke test
// can pin down the format.
// ---------------------------------------------------------------------------

/**
 * Extract distinct variable names from a saved-skill prompt, in
 * first-seen order. `$range and $color and $range` → `['range', 'color']`.
 * Escaped occurrences (`\$range`) are skipped. An empty list means the
 * prompt has no variables and can be replayed verbatim.
 */
export function extractVariables(prompt: string): string[] {
  if (!prompt) return [];
  const seen: string[] = [];
  // Reset lastIndex defensively — VARIABLE_RE is a module-scoped /g regex,
  // so consecutive calls would otherwise share state across invocations.
  VARIABLE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = VARIABLE_RE.exec(prompt)) !== null) {
    // match[1] is the optional escape backslash; if present, skip — the
    // user wrote `\$range` to mean a literal `$range`.
    if (match[1]) continue;
    const name = match[2];
    if (!seen.includes(name)) seen.push(name);
  }
  return seen;
}

/**
 * Convenience predicate — true iff the prompt contains at least one
 * unescaped variable placeholder. Slightly cheaper than
 * `extractVariables(p).length > 0` because it can short-circuit on the
 * first hit; the AgentBar uses this to decide whether to open the fill-in
 * dialog at all.
 */
export function hasVariables(prompt: string): boolean {
  if (!prompt) return false;
  VARIABLE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = VARIABLE_RE.exec(prompt)) !== null) {
    if (!match[1]) return true;
  }
  return false;
}

/**
 * Substitute `$name` placeholders in a saved-skill prompt with the
 * supplied values. Names not found in `values` are left untouched (so a
 * user who half-fills the dialog still gets a runnable prompt instead of
 * blank holes); empty-string values *are* substituted (the operator may
 * legitimately want to elide a clause). Escape sequences (`\$range`) are
 * unescaped to a literal `$range` so the round trip is lossless: a saved
 * prompt that mentions a real dollar sign passes through unchanged.
 */
export function substituteVariables(
  prompt: string,
  values: Record<string, string>
): string {
  if (!prompt) return prompt;
  return prompt.replace(VARIABLE_RE, (whole, escape: string | undefined, name: string) => {
    if (escape) return `$${name}`; // unescape `\$range` → `$range`
    if (Object.prototype.hasOwnProperty.call(values, name)) {
      return values[name] ?? '';
    }
    return whole; // leave `$range` literal if no value supplied
  });
}
