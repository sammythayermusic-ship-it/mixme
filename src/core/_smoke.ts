// Smoke test scratch file. Run via `npm run test:smoke`. Not part of the
// production bundle (vite tree-shakes anything not reachable from
// src/main.tsx). Add ad-hoc invariants here as the project grows.

import { createDefaultScene } from './defaultScene';
import { diffScenes, previewRecall } from './diff';
import { emptyRecallFilter, safeKey } from '../types/scene';
import {
  bpmFromTaps,
  fmtClock,
  fmtHz,
  fmtMs,
  NOTE_ROWS,
  previewStamp,
  quarterMs,
  stampSpecFor,
} from './tempo';
import type { CueList, Scene, SceneLibrary, ShowLog, ShowLogEntry } from '../types/scene';

function setBitInBitfield(field: string, bit: number, on: boolean): string {
  const arr = field.split('');
  while (arr.length <= bit) arr.push('0');
  arr[bit] = on ? '1' : '0';
  return arr.join('');
}

const initial = '00000000';
const after = setBitInBitfield(initial, 2, true);
if (after !== '00100000') throw new Error(`bitfield setter wrong: ${after}`);
const cleared = setBitInBitfield(after, 2, false);
if (cleared !== '00000000') throw new Error(`bitfield clear wrong: ${cleared}`);
console.log('bitfield helpers: OK');

const seed = createDefaultScene(0, 'init', 'roundtrip test');
const slots: any[] = new Array(100).fill(null);
slots[0] = seed;
slots[5] = createDefaultScene(5, 'verse', 'verse-of-the-show');
const lib: SceneLibrary = { slots, currentSlot: 0 };
const cl: CueList = {
  cues: [{ id: 'a', number: '1.0', name: 'A', sceneSlot: 5, skip: false, notes: '' }],
  pointer: 0,
  lastFired: -1,
};

const payload = {
  format: 'mixme.project',
  version: 1,
  exportedAt: new Date().toISOString(),
  library: lib,
  cueList: cl,
};
const text = JSON.stringify(payload);
const parsed = JSON.parse(text);
if (parsed.format !== 'mixme.project') throw new Error('format dropped');
if (parsed.library.slots[5].meta.name !== 'verse') throw new Error('slot[5] not preserved');
if (parsed.library.slots[5].meta.note !== 'verse-of-the-show') throw new Error('note dropped');
if (parsed.cueList.cues[0].sceneSlot !== 5) throw new Error('cue scene-slot lost');
console.log('project bundle round-trip: OK');

// ---------------------------------------------------------------------------
// Snippet bundle round-trip — the on-disk format the Snippets tab uses for
// import/export. Important so a future schema change can't silently break
// users who have shared snippet bundles between machines.
// ---------------------------------------------------------------------------

const snippetBundle = {
  format: 'mixme.snippets',
  version: 1,
  exportedAt: new Date().toISOString(),
  snippets: [
    {
      id: 'snip_test_1',
      kind: 'eq',
      name: 'EQ — Lead Vox',
      note: 'flat with a 2dB lift at 4k',
      createdAt: new Date().toISOString(),
      source: { kind: 'channel', index: 1, fromSlot: 0, label: 'Ch 01' },
      payload: {
        on: true,
        bands: [
          { type: 'PEQ', f: 100, g: 0, q: 1.0 },
          { type: 'PEQ', f: 1000, g: -1.5, q: 0.7 },
          { type: 'PEQ', f: 4000, g: 2.0, q: 1.5 },
          { type: 'HShv', f: 12000, g: 0.5, q: 1.0 },
        ],
      },
    },
  ],
};
const snipText = JSON.stringify(snippetBundle);
const snipParsed = JSON.parse(snipText);
if (snipParsed.format !== 'mixme.snippets') throw new Error('snippet format dropped');
if (!Array.isArray(snipParsed.snippets) || snipParsed.snippets.length !== 1) {
  throw new Error('snippet array malformed');
}
const onlySnip = snipParsed.snippets[0];
if (onlySnip.kind !== 'eq') throw new Error('snippet kind dropped');
if (onlySnip.payload.bands.length !== 4) throw new Error('snippet payload truncated');
if (onlySnip.payload.bands[2].g !== 2.0) throw new Error('snippet band gain corrupted');
console.log('snippet bundle round-trip: OK');

// ---------------------------------------------------------------------------
// Tempo helpers — pure math + outlier-rejection logic. Cheap to test, hard
// to debug after the fact, so worth pinning down here.
// ---------------------------------------------------------------------------

function approx(a: number, b: number, eps = 1e-3): boolean {
  return Math.abs(a - b) <= eps;
}

// quarterMs: 60 BPM = 1000 ms per quarter; 120 BPM = 500 ms; 0 BPM = 0.
if (!approx(quarterMs(60), 1000)) throw new Error(`quarterMs(60) wrong: ${quarterMs(60)}`);
if (!approx(quarterMs(120), 500)) throw new Error(`quarterMs(120) wrong: ${quarterMs(120)}`);
if (quarterMs(0) !== 0) throw new Error('quarterMs(0) must be 0');
if (quarterMs(-1) !== 0) throw new Error('quarterMs(-1) must be 0');
if (quarterMs(NaN) !== 0) throw new Error('quarterMs(NaN) must be 0');

// Two taps 500 ms apart → 120 BPM, 2 samples.
{
  const r = bpmFromTaps([0, 500]);
  if (r.samples !== 2) throw new Error(`expected 2 samples, got ${r.samples}`);
  if (!approx(r.bpm, 120, 0.01)) throw new Error(`expected ~120 BPM, got ${r.bpm}`);
}

// Five evenly-spaced taps at 100 BPM (600 ms each).
{
  const r = bpmFromTaps([0, 600, 1200, 1800, 2400]);
  if (r.samples !== 5) throw new Error(`expected 5 samples, got ${r.samples}`);
  if (!approx(r.bpm, 100, 0.01)) throw new Error(`expected ~100 BPM, got ${r.bpm}`);
}

// Outlier rejection: 4 clean intervals at 500 ms + one wild 5000 ms tap
// (10x median) — the wild interval should be filtered out.
{
  const r = bpmFromTaps([0, 500, 1000, 1500, 6500]);
  if (r.bpm < 119 || r.bpm > 121) {
    throw new Error(`outlier rejection failed; bpm=${r.bpm}`);
  }
}

// Empty / single-tap inputs are safe.
if (bpmFromTaps([]).bpm !== 0) throw new Error('bpmFromTaps([]) must be 0');
if (bpmFromTaps([12345]).bpm !== 0) throw new Error('bpmFromTaps([single]) must be 0');

console.log('tempo math (quarterMs + bpmFromTaps): OK');

// fmt helpers — nothing fancy, just regression coverage.
if (fmtClock(0) !== '00:00:00.0') throw new Error(`fmtClock(0)=${fmtClock(0)}`);
if (fmtClock(1500) !== '00:00:01.5') throw new Error(`fmtClock(1500)=${fmtClock(1500)}`);
if (fmtClock(3_661_400) !== '01:01:01.4') throw new Error(`fmtClock(3661400)=${fmtClock(3_661_400)}`);
if (fmtClock(-9999) !== '00:00:00.0') throw new Error('fmtClock should clamp negatives');
if (fmtMs(0) !== '—') throw new Error('fmtMs(0) must be em-dash');
if (fmtMs(125) !== '125 ms') throw new Error(`fmtMs(125)=${fmtMs(125)}`);
if (fmtHz(0) !== '—') throw new Error('fmtHz(0) must be em-dash');
if (!fmtHz(500).startsWith('2')) throw new Error(`fmtHz(500)=${fmtHz(500)}`);

console.log('tempo formatters: OK');

// stampSpecFor + previewStamp — wiring tests for FX delay stamping.
if (stampSpecFor('OFF') !== null) throw new Error('OFF must yield null spec');
const dlySpec = stampSpecFor('DLY');
if (!dlySpec || dlySpec.paramIndices.length !== 2) {
  throw new Error('DLY spec should write Time L + Time R');
}
const tap4 = stampSpecFor('4TAP');
if (!tap4 || !tap4.halfIndices || tap4.halfIndices.length !== 3) {
  throw new Error('4TAP spec should fill 3 mid-tap slots');
}

// previewStamp on DLY at 250 ms: both Time L and Time R receive 250.
{
  const writes = previewStamp('DLY', 250);
  if (writes.length !== 2) throw new Error(`DLY previewStamp count=${writes.length}`);
  for (const w of writes) {
    if (w.ms !== 250) throw new Error(`DLY previewStamp ms=${w.ms}`);
  }
}

// previewStamp on 4TAP at 400 ms: main + 3 proportional mid-taps (100, 200, 300).
{
  const writes = previewStamp('4TAP', 400);
  if (writes.length !== 4) throw new Error(`4TAP writes count=${writes.length}`);
  const byIdx = new Map(writes.map((w) => [w.paramIdx, w.ms]));
  if (byIdx.get(0) !== 400) throw new Error('4TAP main tap should be 400');
  if (byIdx.get(1) !== 100) throw new Error(`4TAP tap 1 expected 100, got ${byIdx.get(1)}`);
  if (byIdx.get(2) !== 200) throw new Error(`4TAP tap 2 expected 200, got ${byIdx.get(2)}`);
  if (byIdx.get(3) !== 300) throw new Error(`4TAP tap 3 expected 300, got ${byIdx.get(3)}`);
}

// previewStamp on a non-delay rack returns no writes.
if (previewStamp('HALL', 250).length !== 0) {
  throw new Error('previewStamp on HALL should return []');
}

// NOTE_ROWS shape sanity — the UI relies on this constant.
if (NOTE_ROWS.length < 4) throw new Error('NOTE_ROWS too small');
if (!NOTE_ROWS.find((n) => n.factor === 1)) throw new Error('NOTE_ROWS missing quarter');

console.log('FX delay stamp specs: OK');

// ---------------------------------------------------------------------------
// Diff function — invariants for the Compare view. Identical scenes must
// produce zero entries; specific edits must surface in the right category
// with friendly labels.
// ---------------------------------------------------------------------------

function cloneScene(s: Scene): Scene {
  // Cheap deep-clone for tests; the production code does the same via JSON.
  return JSON.parse(JSON.stringify(s)) as Scene;
}

{
  const a = createDefaultScene(0, 'init', '');
  const b = createDefaultScene(0, 'init', '');
  const r = diffScenes(a, b);
  if (!r.identical) throw new Error(`expected identical default scenes, got ${r.total} diffs`);
  if (r.total !== 0) throw new Error('identical scenes must yield 0 entries');
}

// A single channel fader change must show up in exactly one diff entry
// in the right category.
{
  const a = createDefaultScene(0, 'init', '');
  const b = cloneScene(a);
  b.channels[2].mix.fader = 0.5; // Channel 3
  const r = diffScenes(a, b);
  if (r.total !== 1) throw new Error(`expected 1 diff, got ${r.total}`);
  const entry = r.byCategory[0].entries[0];
  if (entry.kind !== 'channel') throw new Error(`wrong kind: ${entry.kind}`);
  if (entry.field !== 'Fader') throw new Error(`wrong field: ${entry.field}`);
  if (!entry.category.startsWith('Channel 3')) throw new Error(`wrong category: ${entry.category}`);
  if (!entry.after.includes('dB')) throw new Error(`fader after should be in dB: ${entry.after}`);
}

// Renaming a channel rolls into the *post-edit* category label (so subsequent
// edits to the same channel don't fragment across old-name and new-name
// buckets).
{
  const a = createDefaultScene(0, 'init', '');
  const b = cloneScene(a);
  b.channels[0].config.name = 'Kick';
  b.channels[0].mix.fader = 0.6;
  const r = diffScenes(a, b);
  if (r.byCategory.length !== 1) throw new Error(`expected 1 group, got ${r.byCategory.length}`);
  if (!r.byCategory[0].category.includes('Kick')) {
    throw new Error(`expected post-edit name in category: ${r.byCategory[0].category}`);
  }
  // Should have both Name and Fader entries.
  const fields = r.byCategory[0].entries.map((e) => e.field).sort();
  if (!fields.includes('Name') || !fields.includes('Fader')) {
    throw new Error(`expected Name+Fader, got ${fields.join(',')}`);
  }
}

// EQ tweak surfaces band index + friendly Hz/dB labels.
{
  const a = createDefaultScene(0, 'init', '');
  const b = cloneScene(a);
  b.channels[0].eq.on = true;
  b.channels[0].eq.bands[1].g = 3.0;
  b.channels[0].eq.bands[1].f = 1500;
  const r = diffScenes(a, b);
  const fields = r.byCategory[0].entries.map((e) => e.field);
  if (!fields.includes('EQ')) throw new Error('EQ on/off should surface');
  if (!fields.find((f) => f.includes('band 2 gain'))) throw new Error('EQ band 2 gain missing');
  if (!fields.find((f) => f.includes('band 2 freq'))) throw new Error('EQ band 2 freq missing');
  // Frequency should be human-formatted.
  const freqEntry = r.byCategory[0].entries.find((e) => e.field.includes('band 2 freq'))!;
  if (!/Hz|kHz/.test(freqEntry.after)) throw new Error(`freq label malformed: ${freqEntry.after}`);
}

// Float tolerance — a tiny round-trip noise must NOT surface.
{
  const a = createDefaultScene(0, 'init', '');
  const b = cloneScene(a);
  b.channels[0].mix.fader = a.channels[0].mix.fader + 1e-6;
  const r = diffScenes(a, b);
  if (!r.identical) throw new Error('sub-epsilon delta should be ignored');
}

// Bus, FX rack, and mute group changes route to the right kinds.
{
  const a = createDefaultScene(0, 'init', '');
  const b = cloneScene(a);
  b.buses[3].mix.fader = 0.5;
  b.fxRacks[0].type = 'HALL';
  b.config.mute[2] = true;
  const r = diffScenes(a, b);
  if (r.byKind.bus < 1) throw new Error('bus diff missing');
  if (r.byKind.fx < 1) throw new Error('fx diff missing');
  if (r.byKind.config < 1) throw new Error('config diff missing');
}

console.log('diffScenes invariants: OK');

// ---------------------------------------------------------------------------
// previewRecall (v1.55) — pin the composition that backs the Scene Manager's
// "Preview" affordance. The helper is engineer-side safety net — the smoke
// tests guard against the modal silently disagreeing with what `recallSlot`
// actually does.
// ---------------------------------------------------------------------------

{
  // (1) Identical scenes produce an identical preview, regardless of filter
  //     state. The slot's meta is also identical here, so even the meta-stamp
  //     side-effect inside previewRecall yields no diff.
  {
    const a = createDefaultScene(3, 'Slot 3', '');
    const b = cloneScene(a);
    const r = previewRecall(b, a, emptyRecallFilter());
    if (!r.identical || r.total !== 0) {
      throw new Error(`v1.55 (1): identical preview must yield 0 diffs, got ${r.total}`);
    }
  }

  // (2) Filter disabled — preview equals diffScenes(current, target) modulo
  //     the meta-stamp (slot/name/note inherits from target). Build a target
  //     with a single channel-fader change and verify the change appears.
  {
    const current = createDefaultScene(0, 'init', '');
    const target = cloneScene(current);
    target.meta = { ...current.meta }; // hold meta equal so only fader differs
    target.channels[2].mix.fader = 0.42; // Channel 3
    const filter = emptyRecallFilter();
    filter.enabled = false;
    const r = previewRecall(target, current, filter);
    if (r.identical) throw new Error('v1.55 (2): expected at least one diff');
    if (r.byKind.channel < 1) throw new Error('v1.55 (2): channel diff missing');
    // The bypass path must surface the change — no safes can mask it.
    const fields = r.byCategory.flatMap((g) => g.entries.map((e) => e.field));
    if (!fields.includes('Fader')) {
      throw new Error(`v1.55 (2): expected Fader entry, got ${fields.join(',')}`);
    }
  }

  // (3) Filter enabled but with no element/global safes — equivalent to the
  //     filter-disabled path (every change still surfaces). This pins down
  //     the user-visible "safes are configured but nothing safed" case.
  {
    const current = createDefaultScene(0, 'init', '');
    const target = cloneScene(current);
    target.meta = { ...current.meta };
    target.channels[2].mix.fader = 0.42;
    const r = previewRecall(target, current, emptyRecallFilter());
    if (r.identical) throw new Error('v1.55 (3): expected change to surface');
    if (r.byKind.channel < 1) throw new Error('v1.55 (3): channel kind missing');
  }

  // (4) Per-element safe with `whole: true` blocks every change to that
  //     element — preview must not list any entries for the safed channel,
  //     even though the underlying scenes differ.
  {
    const current = createDefaultScene(0, 'init', '');
    const target = cloneScene(current);
    target.meta = { ...current.meta };
    target.channels[2].mix.fader = 0.42;
    const filter = emptyRecallFilter();
    filter.elements[safeKey('channel', 3)] = { whole: true };
    const r = previewRecall(target, current, filter);
    if (!r.identical) {
      throw new Error(`v1.55 (4): whole-safe must mask the channel change, got ${r.total} diffs`);
    }
  }

  // (5) Per-element safe with `fader: true` masks just the fader, but a
  //     concurrent EQ change on the same channel still surfaces. Pins the
  //     fine-grained block-level filter behavior end-to-end.
  {
    const current = createDefaultScene(0, 'init', '');
    const target = cloneScene(current);
    target.meta = { ...current.meta };
    target.channels[2].mix.fader = 0.42;
    target.channels[2].eq.bands[1].g = 4.5;
    target.channels[2].eq.on = true;
    const filter = emptyRecallFilter();
    filter.elements[safeKey('channel', 3)] = { fader: true };
    const r = previewRecall(target, current, filter);
    const fields = r.byCategory.flatMap((g) => g.entries.map((e) => e.field));
    if (fields.includes('Fader')) {
      throw new Error('v1.55 (5): fader-safe should mask the Fader entry');
    }
    if (!fields.find((f) => f.includes('band 2 gain'))) {
      throw new Error(`v1.55 (5): EQ band 2 gain should still surface, got ${fields.join(',')}`);
    }
  }

  // (6) Global routing safe — channel source change is masked even though
  //     the per-element flag isn't set. Pins the global-safe path.
  {
    const current = createDefaultScene(0, 'init', '');
    const target = cloneScene(current);
    target.meta = { ...current.meta };
    target.channels[0].config.source = 5; // route Channel 1 to LOC 05
    const filter = emptyRecallFilter();
    filter.globals.routing = true;
    const r = previewRecall(target, current, filter);
    const fields = r.byCategory.flatMap((g) => g.entries.map((e) => e.field));
    if (fields.includes('Source')) {
      throw new Error('v1.55 (6): routing-safe should mask Source entry');
    }
  }

  // (7) Meta-stamp invariant — recalling a slot with a different name into
  //     the live buffer surfaces the Name change in the preview, even when
  //     every other field is unchanged. Mirrors the recallSlot meta-stamp
  //     semantics: the engineer sees in the preview what they'll see in
  //     the header after Apply.
  {
    const current = createDefaultScene(0, 'init', '');
    const target = cloneScene(current);
    target.meta = { ...current.meta, name: 'Verse — band hot' };
    const r = previewRecall(target, current, emptyRecallFilter());
    if (r.identical) throw new Error('v1.55 (7): meta name change must surface');
    const fields = r.byCategory.flatMap((g) => g.entries.map((e) => e.field));
    if (!fields.includes('Name')) {
      throw new Error(`v1.55 (7): expected Name entry, got ${fields.join(',')}`);
    }
  }

  // (8) Caller mutation isolation — previewRecall must not mutate either
  //     input scene. Pin this so a future refactor that drops the cloning
  //     layer is caught immediately.
  {
    const current = createDefaultScene(0, 'init', '');
    const target = cloneScene(current);
    target.meta = { ...current.meta, name: 'Different' };
    target.channels[2].mix.fader = 0.42;
    const beforeCurrent = JSON.stringify(current);
    const beforeTarget = JSON.stringify(target);
    previewRecall(target, current, emptyRecallFilter());
    if (JSON.stringify(current) !== beforeCurrent) {
      throw new Error('v1.55 (8): previewRecall mutated current');
    }
    if (JSON.stringify(target) !== beforeTarget) {
      throw new Error('v1.55 (8): previewRecall mutated target');
    }
  }
}
console.log('recall preview (v1.55): OK');

// ---------------------------------------------------------------------------
// Agent skills — pure-helper coverage for the bundle / merge / variable
// helpers. We can't exercise the localStorage-backed addSkill / editSkill /
// duplicateSkill / moveSkill primitives here without standing up a full
// browser env, but the I/O side of those is one-line JSON.stringify glue;
// the interesting logic (bundle parsing, merge dedup, variable extraction)
// is pure and lives behind the helpers tested below.
//
// Wrapped in an IIFE — top-level `await` works in modern ESM, but the
// runner this file is invoked under treats the rest as a script and we
// want to stay consistent with the existing async block further down.
// ---------------------------------------------------------------------------
await (async () => {
  // Deferred import keeps this self-contained; the smoke runner is ESM.
  const skillsMod = await import('./agent/skills');
  const {
    extractVariables,
    hasVariables,
    substituteVariables,
    formatSkillBundle,
    parseSkillBundle,
    mergeSkills,
    skillBundleFilename,
    SKILL_BUNDLE_FORMAT,
    SKILL_BUNDLE_VERSION,
  } = skillsMod;

  // Variable extraction: first-seen order, no duplicates, escapes ignored.
  {
    const vars = extractVariables('color $range $color and rename $range to $name');
    if (vars.length !== 3) throw new Error(`expected 3 vars, got ${vars.length}`);
    if (vars[0] !== 'range' || vars[1] !== 'color' || vars[2] !== 'name') {
      throw new Error(`var order wrong: ${JSON.stringify(vars)}`);
    }
  }
  // Escape sequence: \$range stays literal, doesn't enter the var list.
  {
    const vars = extractVariables('mention \\$range but use $color');
    if (vars.length !== 1 || vars[0] !== 'color') {
      throw new Error(`escape ignored vars wrong: ${JSON.stringify(vars)}`);
    }
    if (hasVariables('mention \\$range')) {
      throw new Error('hasVariables should reject the escape-only prompt');
    }
    if (!hasVariables('a $real var here')) {
      throw new Error('hasVariables should accept a real placeholder');
    }
  }
  // Substitution: filled values replace, missing keys stay literal,
  // escapes unwrap to a real $.
  {
    const out = substituteVariables(
      'color $range $color · keep \\$range literal · trail $missing',
      { range: '1-8', color: 'red' }
    );
    if (out !== 'color 1-8 red · keep $range literal · trail $missing') {
      throw new Error(`substitute output wrong: ${out}`);
    }
  }

  // Bundle round-trip — format, version, payload all preserved.
  const sample = [
    {
      id: 'skill_a',
      label: 'Drum kit setup',
      prompt: 'name 1..8 KICK SNARE HAT TOM1 TOM2 OH-L OH-R RIDE',
      createdAt: '2026-04-01T12:00:00.000Z',
    },
    {
      id: 'skill_b',
      label: 'Color $range red',
      prompt: 'color $range red',
      createdAt: '2026-04-02T12:00:00.000Z',
    },
  ];
  const text = formatSkillBundle(sample, new Date('2026-05-02T00:00:00Z'));
  const round = parseSkillBundle(text);
  if ('error' in round) throw new Error(`bundle parse failed: ${round.error}`);
  if (round.bundle.format !== SKILL_BUNDLE_FORMAT) throw new Error('format dropped');
  if (round.bundle.version !== SKILL_BUNDLE_VERSION) throw new Error('version dropped');
  if (round.bundle.skills.length !== 2) throw new Error('skill count drift');
  if (round.bundle.skills[0].label !== 'Drum kit setup') throw new Error('label dropped');
  if (round.bundle.skills[1].prompt !== 'color $range red') throw new Error('prompt dropped');

  // Bundle parse rejects an unknown format string.
  {
    const bad = JSON.stringify({ format: 'not.mixme', version: 1, skills: [] });
    const out = parseSkillBundle(bad);
    if (!('error' in out)) throw new Error('expected error on bad format');
  }
  // Bundle parse rejects a future-version envelope.
  {
    const bad = JSON.stringify({
      format: SKILL_BUNDLE_FORMAT,
      version: SKILL_BUNDLE_VERSION + 1,
      skills: [],
    });
    const out = parseSkillBundle(bad);
    if (!('error' in out)) throw new Error('expected error on future version');
  }
  // Bundle parse rejects malformed JSON.
  {
    const out = parseSkillBundle('{not json');
    if (!('error' in out)) throw new Error('expected error on malformed JSON');
  }
  // Bundle parse skips entries that lack required fields.
  {
    const messy = JSON.stringify({
      format: SKILL_BUNDLE_FORMAT,
      version: 1,
      exportedAt: '2026-05-02T00:00:00Z',
      skills: [
        { id: 'ok', label: 'OK', prompt: 'p1', createdAt: '2026-05-02T00:00:00Z' },
        null,
        { id: 'no-prompt', label: 'no prompt' },
        'string-not-object',
        { id: 'no-label', prompt: 'p2' },
      ],
    });
    const out = parseSkillBundle(messy);
    if ('error' in out) throw new Error('messy bundle should parse');
    if (out.bundle.skills.length !== 1) {
      throw new Error(`messy bundle survivors wrong: ${out.bundle.skills.length}`);
    }
    if (out.bundle.skills[0].id !== 'ok') throw new Error('wrong survivor id');
  }

  // Merge: id collision → skipped; signature collision → skipped; new
  // entries land at the front in incoming order.
  {
    const existing = [
      { id: 'a', label: 'X', prompt: 'p', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'b', label: 'Y', prompt: 'q', createdAt: '2026-01-02T00:00:00Z' },
    ];
    const incoming = [
      // Same id as existing — skipped.
      { id: 'a', label: 'different', prompt: 'different', createdAt: '2026-04-01T00:00:00Z' },
      // Same label::prompt as existing 'b' under a different id — skipped.
      { id: 'c', label: 'Y', prompt: 'q', createdAt: '2026-04-02T00:00:00Z' },
      // Genuinely new — accepted.
      { id: 'd', label: 'Z', prompt: 'r', createdAt: '2026-04-03T00:00:00Z' },
      { id: 'e', label: 'W', prompt: 's', createdAt: '2026-04-04T00:00:00Z' },
    ];
    const r = mergeSkills(existing, incoming);
    if (r.added !== 2) throw new Error(`expected 2 added, got ${r.added}`);
    if (r.skipped !== 2) throw new Error(`expected 2 skipped, got ${r.skipped}`);
    if (r.merged.length !== 4) throw new Error(`merged length wrong: ${r.merged.length}`);
    if (r.merged[0].id !== 'd') throw new Error('first new should be d');
    if (r.merged[1].id !== 'e') throw new Error('second new should be e');
    if (r.merged[2].id !== 'a') throw new Error('existing a should follow');
    if (r.merged[3].id !== 'b') throw new Error('existing b should follow');
  }

  // Filename builder produces the documented shape.
  {
    const fn = skillBundleFilename(new Date('2026-05-02T03:04:00Z'));
    // Local timezones may flex the hour/minute; assert prefix + extension only.
    if (!fn.startsWith('mixme-skills-') || !fn.endsWith('.json')) {
      throw new Error(`filename shape wrong: ${fn}`);
    }
    if (fn.length !== 'mixme-skills-202605020304.json'.length) {
      throw new Error(`filename length wrong: ${fn}`);
    }
  }
  console.log('agent skills helpers: OK');
})();

// ---------------------------------------------------------------------------
// Channel notes — pure-helper coverage for the operator-side per-strip
// annotations layer. Same structural pattern as agent skills above: the
// localStorage-backed read/write/delete primitives need a browser env, but
// the bundle parsers, key encoders, merge logic, and time-stamp formatter
// are all pure functions we can exercise here directly.
// ---------------------------------------------------------------------------
await (async () => {
  const notesMod = await import('./channelNotes');
  const {
    noteKey,
    parseNoteKey,
    describeNoteKey,
    fmtUpdatedAt,
    formatNotesBundle,
    parseNotesBundle,
    mergeNotes,
    sortNoteKeys,
  } = notesMod;

  // noteKey + parseNoteKey round-trip across every kind. Singletons drop
  // their index; indexed kinds preserve it. Any malformed key parses to null.
  {
    if (noteKey('channel', 4) !== 'channel:4') throw new Error('noteKey channel');
    if (noteKey('auxin', 2) !== 'auxin:2') throw new Error('noteKey auxin');
    if (noteKey('fxrtn', 5) !== 'fxrtn:5') throw new Error('noteKey fxrtn');
    if (noteKey('bus', 3) !== 'bus:3') throw new Error('noteKey bus');
    if (noteKey('matrix', 1) !== 'matrix:1') throw new Error('noteKey matrix');
    if (noteKey('dca', 8) !== 'dca:8') throw new Error('noteKey dca');
    if (noteKey('main_st') !== 'main_st') throw new Error('noteKey main_st');
    if (noteKey('main_m', 99) !== 'main_m') throw new Error('noteKey main_m drops index');
    const p1 = parseNoteKey('channel:7');
    if (!p1 || p1.kind !== 'channel' || p1.index !== 7) throw new Error('parseNoteKey channel');
    const p2 = parseNoteKey('main_st');
    if (!p2 || p2.kind !== 'main_st') throw new Error('parseNoteKey main_st');
    if (parseNoteKey('garbage') !== null) throw new Error('parseNoteKey garbage');
    if (parseNoteKey('unknown:3') !== null) throw new Error('parseNoteKey unknown kind');
  }

  // describeNoteKey produces stable, padded labels.
  {
    if (describeNoteKey('channel:4') !== 'Channel 04') {
      throw new Error(`describeNoteKey channel: ${describeNoteKey('channel:4')}`);
    }
    if (describeNoteKey('bus:16') !== 'Bus 16') throw new Error('describeNoteKey bus');
    if (describeNoteKey('main_m') !== 'Main M') throw new Error('describeNoteKey main_m');
    if (describeNoteKey('dca:3') !== 'DCA 3') throw new Error('describeNoteKey dca');
  }

  // fmtUpdatedAt — bucket into the right timescale. Anything under 5
  // seconds collapses into "just now"; everything else gets a quantized
  // s/m/h/d/mo/y label.
  {
    const now = 1_700_000_000_000;
    if (fmtUpdatedAt(0, now) !== null) throw new Error('fmtUpdatedAt(0) must be null');
    if (fmtUpdatedAt(now, now) !== 'just now') {
      throw new Error(`now: ${fmtUpdatedAt(now, now)}`);
    }
    // Sub-5s window collapses into "just now".
    if (fmtUpdatedAt(now - 1_000, now) !== 'just now') {
      throw new Error(`1s should be 'just now': ${fmtUpdatedAt(now - 1_000, now)}`);
    }
    // 30s lands in the seconds bucket.
    if (fmtUpdatedAt(now - 30_000, now) !== '30s ago') {
      throw new Error(`30s ago: ${fmtUpdatedAt(now - 30_000, now)}`);
    }
    if (fmtUpdatedAt(now - 60_000, now) !== '1m ago') {
      throw new Error(`1m ago: ${fmtUpdatedAt(now - 60_000, now)}`);
    }
    if (fmtUpdatedAt(now - 3_600_000, now) !== '1h ago') {
      throw new Error(`1h ago: ${fmtUpdatedAt(now - 3_600_000, now)}`);
    }
    if (fmtUpdatedAt(now - 86_400_000 * 2, now) !== '2d ago') {
      throw new Error(`2d ago: ${fmtUpdatedAt(now - 86_400_000 * 2, now)}`);
    }
  }

  // sortNoteKeys: kind groups then numeric index inside each.
  {
    const out = sortNoteKeys(['bus:5', 'channel:2', 'channel:1', 'dca:1', 'auxin:3', 'main_st']);
    // Expected order: channel:1, channel:2, auxin:3, bus:5, main_st, dca:1
    if (out.join('|') !== 'channel:1|channel:2|auxin:3|bus:5|main_st|dca:1') {
      throw new Error(`sortNoteKeys order wrong: ${out.join('|')}`);
    }
  }

  // Bundle round-trip preserves text + timestamp; drops blank/garbage rows.
  {
    const sample = {
      'channel:1': { text: 'mic broken', updatedAt: 1_700_000_000_000 },
      'bus:3': { text: 'BGV bus — do not touch', updatedAt: 1_700_000_001_000 },
    };
    const text = formatNotesBundle(sample);
    const round = parseNotesBundle(text);
    if ('error' in round) throw new Error(`bundle parse: ${round.error}`);
    if (round.notes['channel:1']?.text !== 'mic broken') throw new Error('text dropped');
    if (round.notes['bus:3']?.updatedAt !== 1_700_000_001_000) {
      throw new Error('updatedAt dropped');
    }
  }
  {
    // Bundle parser rejects garbage envelopes.
    const out = parseNotesBundle('{not json');
    if (!('error' in out)) throw new Error('parseNotesBundle should reject malformed JSON');
  }
  {
    const out = parseNotesBundle(JSON.stringify({ kind: 'wrong', version: 1, notes: {} }));
    if (!('error' in out)) throw new Error('parseNotesBundle should reject foreign kind');
  }
  {
    const out = parseNotesBundle(JSON.stringify({
      kind: 'mixme.channelNotes',
      version: 999,
      notes: {},
    }));
    if (!('error' in out)) throw new Error('parseNotesBundle should reject future version');
  }
  {
    // Messy-but-mostly-valid bundle: drop bad keys and blank text, keep good rows.
    const out = parseNotesBundle(JSON.stringify({
      kind: 'mixme.channelNotes',
      version: 1,
      notes: {
        'channel:1': { text: 'good', updatedAt: 1 },
        'garbage:99': { text: 'bad key', updatedAt: 2 },
        'channel:2': { text: '   ', updatedAt: 3 }, // whitespace only — drop
        'channel:3': null,                            // null payload — drop
        'channel:4': { text: 'ok', updatedAt: 'nope' as any }, // bad ts → 0
      },
    }));
    if ('error' in out) throw new Error('messy notes bundle should parse');
    if (Object.keys(out.notes).length !== 2) {
      throw new Error(`expected 2 survivors, got ${Object.keys(out.notes).length}`);
    }
    if (out.notes['channel:1']?.text !== 'good') throw new Error('survivor 1 lost');
    if (out.notes['channel:4']?.updatedAt !== 0) {
      throw new Error('bad updatedAt should fall back to 0');
    }
  }

  // mergeNotes: newer-wins, ties keep existing, brand-new keys add.
  {
    const existing = {
      'channel:1': { text: 'old', updatedAt: 100 },
      'channel:2': { text: 'tied', updatedAt: 200 },
    };
    const incoming = {
      'channel:1': { text: 'new', updatedAt: 300 }, // wins
      'channel:2': { text: 'also tied', updatedAt: 200 }, // tie → keep existing
      'bus:3': { text: 'fresh', updatedAt: 400 }, // added
    };
    const r = mergeNotes(existing, incoming);
    if (r.added !== 1) throw new Error(`expected 1 added, got ${r.added}`);
    if (r.replaced !== 1) throw new Error(`expected 1 replaced, got ${r.replaced}`);
    if (r.kept !== 1) throw new Error(`expected 1 kept, got ${r.kept}`);
    if (r.merged['channel:1']?.text !== 'new') throw new Error('newer should have won');
    if (r.merged['channel:2']?.text !== 'tied') throw new Error('tie should keep existing');
    if (r.merged['bus:3']?.text !== 'fresh') throw new Error('new key should land');
  }
  console.log('channel notes helpers: OK');
})();

// ---------------------------------------------------------------------------
// Cue follow / duplicate behavior — covers the new auto-advance feature.
//
// We avoid React here and exercise the store directly, which keeps the test
// hermetic and quick. We replicate just enough of CuesView's parseCueFile
// shape to verify that follow-times round-trip through JSON. The store
// import works in node because Zustand's create() is environment-agnostic.
// ---------------------------------------------------------------------------

(async () => {
  const { useStore } = await import('./store');
  // Reset cue list to a clean known state for the test.
  useStore.setState({
    cueList: { cues: [], pointer: -1, lastFired: -1, lastFiredAt: undefined },
  });
  const s = useStore.getState();
  const id1 = s.addCue({ name: 'A', followMs: 2500 });
  const id2 = s.addCue({ name: 'B' });
  if (!id1 || !id2) throw new Error('addCue should return ids');

  let cues = useStore.getState().cueList.cues;
  if (cues.length !== 2) throw new Error(`expected 2 cues, got ${cues.length}`);
  if (cues[0].followMs !== 2500) throw new Error(`followMs not stored: ${cues[0].followMs}`);
  if (cues[1].followMs !== undefined) throw new Error('zero/missing follow should be undefined');

  // Duplicate the first cue. New entry should land at index 1, preserving
  // the follow time, with a bumped number and "copy" suffix on the name.
  const dupId = useStore.getState().duplicateCue(id1);
  if (!dupId) throw new Error('duplicateCue should return new id');
  cues = useStore.getState().cueList.cues;
  if (cues.length !== 3) throw new Error(`expected 3 cues after dup, got ${cues.length}`);
  if (cues[1].id !== dupId) throw new Error('dup not inserted at idx 1');
  if (cues[1].followMs !== 2500) throw new Error('dup must preserve followMs');
  if (!cues[1].name.includes('copy')) throw new Error(`dup name missing "copy": ${cues[1].name}`);
  if (cues[1].number === cues[0].number) throw new Error('dup number must differ');

  // duplicateCue with an unknown id must be a no-op and return null.
  const noop = useStore.getState().duplicateCue('does-not-exist');
  if (noop !== null) throw new Error('duplicateCue should return null on miss');
  if (useStore.getState().cueList.cues.length !== 3) throw new Error('no-op dup mutated list');

  // fireCue must record lastFiredAt as a recent timestamp. We pin a known
  // wall-clock window and verify the field lands inside it.
  const before = Date.now();
  useStore.getState().fireCue(0);
  const after = Date.now();
  const cl = useStore.getState().cueList;
  if (cl.lastFired !== 0) throw new Error(`fireCue lastFired wrong: ${cl.lastFired}`);
  if (typeof cl.lastFiredAt !== 'number') throw new Error('fireCue must set lastFiredAt');
  if (cl.lastFiredAt < before || cl.lastFiredAt > after) {
    throw new Error(`lastFiredAt outside window: ${cl.lastFiredAt} ∉ [${before}, ${after}]`);
  }
  if (cl.pointer !== 1) throw new Error(`pointer should advance to 1, got ${cl.pointer}`);

  // resetCues must clear the lastFiredAt timestamp so a stale fire doesn't
  // re-trigger an auto-follow scheduler that re-mounts.
  useStore.getState().resetCues();
  const reset = useStore.getState().cueList;
  if (reset.lastFired !== -1) throw new Error('reset should clear lastFired');
  if (reset.lastFiredAt !== undefined) throw new Error('reset should clear lastFiredAt');

  console.log('cue follow / duplicate / fire timestamp: OK');

  // -------------------------------------------------------------------------
  // Cue insert (before / after) + color/category tag round-trip.
  //
  // Build a tiny three-cue list, insert fresh cues at both ends and in the
  // middle, then verify:
  //   - numbering picks midpoints when there's room (3.0 / 4.0 → 3.5)
  //   - numbering steps down by 0.1 when inserting before the head
  //   - the new cue is a clean slate (NOT a copy of the source)
  //   - color and category tags survive a full set/get round trip and the
  //     normalization of OFF / empty values (they should be stripped from the
  //     stored cue, not stored as no-op values)
  // -------------------------------------------------------------------------
  useStore.setState({
    cueList: { cues: [], pointer: -1, lastFired: -1, lastFiredAt: undefined },
  });
  let st = useStore.getState();
  const a = st.addCue({ name: 'A', sceneSlot: 1, followMs: 1000 });
  const b = st.addCue({ name: 'B', sceneSlot: 2 });
  const c = st.addCue({ name: 'C', sceneSlot: 3 });
  if (!a || !b || !c) throw new Error('addCue setup');

  // Insert AFTER the middle cue. Should land at index 2 with number bisecting
  // B's number ("2.0") and C's number ("3.0"), i.e. "2.5".
  const mid = useStore.getState().insertCueAfter(b);
  if (!mid) throw new Error('insertCueAfter must return id');
  let listed = useStore.getState().cueList.cues;
  if (listed.length !== 4) throw new Error(`expected 4 cues, got ${listed.length}`);
  if (listed[2].id !== mid) throw new Error('insertCueAfter wrong index');
  if (listed[2].number !== '2.5') {
    throw new Error(`insertCueAfter midpoint wrong: ${listed[2].number}`);
  }
  // Should NOT inherit the source's name / scene / follow — fresh slate.
  if (listed[2].name !== 'New cue') {
    throw new Error(`insertCueAfter should not copy name, got ${listed[2].name}`);
  }
  if (listed[2].sceneSlot !== -1) {
    throw new Error(`insertCueAfter should not copy sceneSlot, got ${listed[2].sceneSlot}`);
  }
  if (listed[2].followMs !== undefined) {
    throw new Error('insertCueAfter should not inherit followMs');
  }

  // Insert BEFORE the head cue. The head's number is "1.0", no previous cue,
  // so the new cue should step down to "0.9".
  const head = useStore.getState().insertCueBefore(a);
  if (!head) throw new Error('insertCueBefore must return id');
  listed = useStore.getState().cueList.cues;
  if (listed[0].id !== head) throw new Error('insertCueBefore wrong index');
  if (listed[0].number !== '0.9') {
    throw new Error(`insertCueBefore step-down wrong: ${listed[0].number}`);
  }

  // Insert BEFORE the cue we just inserted-after (mid is at "2.5"). Previous
  // cue is at "2.0", so bisect → "2.2" (rounds 2.25 to 1dp).
  const between = useStore.getState().insertCueBefore(mid);
  if (!between) throw new Error('insertCueBefore between must return id');
  listed = useStore.getState().cueList.cues;
  // Find the inserted cue by id.
  const betweenIdx = listed.findIndex((cu) => cu.id === between);
  if (betweenIdx === -1) throw new Error('insertCueBefore between: cue missing');
  if (listed[betweenIdx].number !== '2.2' && listed[betweenIdx].number !== '2.3') {
    throw new Error(`insertCueBefore between wrong number: ${listed[betweenIdx].number}`);
  }

  // Unknown id is a no-op.
  if (useStore.getState().insertCueAfter('does-not-exist') !== null) {
    throw new Error('insertCueAfter should return null on miss');
  }
  if (useStore.getState().insertCueBefore('does-not-exist') !== null) {
    throw new Error('insertCueBefore should return null on miss');
  }

  // Now exercise color / category persistence. Set a color on cue `a` and a
  // category on cue `b`, then walk the stored objects to confirm normalization.
  st = useStore.getState();
  st.updateCue(a, { color: 'RD', category: 'VOX' });
  st.updateCue(b, { color: 'OFF', category: '' });
  // OFF and empty-string should ideally be normalized to undefined when
  // round-tripped, but updateCue is a flat patch — the UI is responsible for
  // passing `undefined` to clear. We test that OFF persists if set, and
  // that the parser/serializer handles both shapes.
  let cuesNow = useStore.getState().cueList.cues;
  const aCue = cuesNow.find((cu) => cu.id === a)!;
  if (aCue.color !== 'RD') throw new Error(`color tag not stored: ${aCue.color}`);
  if (aCue.category !== 'VOX') throw new Error(`category tag not stored: ${aCue.category}`);

  // Round-trip the cue list through the on-disk format to confirm the
  // exporter emits color/category and the parser accepts them.
  const { parseCueFile } = await (async () => {
    // parseCueFile lives on the CuesView module (UI layer). We avoid pulling
    // a JSX module into a Node smoke test by re-implementing the same shape
    // check here — same fields, same back-compat surface. Catches any drift
    // between this assertion and the in-app parser via the shared CueFile
    // shape: any field added here without updating CuesView's parser will
    // fail import in the UI.
    return {
      parseCueFile(raw: any): { cues: any[]; pointer: number; lastFired: number } | { error: string } {
        if (raw.version !== 1) return { error: 'bad version' };
        const out = [] as any[];
        for (const r of raw.cueList.cues) {
          if (
            typeof r.id !== 'string' ||
            typeof r.number !== 'string' ||
            typeof r.name !== 'string' ||
            typeof r.sceneSlot !== 'number' ||
            typeof r.skip !== 'boolean' ||
            typeof r.notes !== 'string'
          ) return { error: 'missing required fields' };
          out.push({
            id: r.id,
            number: r.number,
            name: r.name,
            sceneSlot: r.sceneSlot,
            skip: r.skip,
            notes: r.notes,
            ...(r.followMs ? { followMs: r.followMs } : {}),
            ...(r.color && r.color !== 'OFF' ? { color: r.color } : {}),
            ...(r.category && r.category.length ? { category: r.category } : {}),
          });
        }
        return { cues: out, pointer: raw.cueList.pointer, lastFired: raw.cueList.lastFired };
      },
    };
  })();

  const cueExport = {
    version: 1,
    exportedAt: new Date().toISOString(),
    cueList: useStore.getState().cueList,
  };
  const cueJson = JSON.stringify(cueExport);
  const cueRoundTrip = parseCueFile(JSON.parse(cueJson));
  if ('error' in cueRoundTrip) throw new Error(`re-parse failed: ${cueRoundTrip.error}`);
  const aRound = cueRoundTrip.cues.find((cu) => cu.id === a);
  if (!aRound) throw new Error('round-trip lost cue a');
  if (aRound.color !== 'RD') throw new Error(`round-trip lost color: ${aRound.color}`);
  if (aRound.category !== 'VOX') throw new Error(`round-trip lost category: ${aRound.category}`);

  // A cue without a color tag should NOT carry a `color` field after re-parse
  // (avoid no-op props bloating the JSON).
  const cRound = cueRoundTrip.cues.find((cu) => cu.id === c);
  if (!cRound) throw new Error('round-trip lost cue c');
  if ('color' in cRound) throw new Error('absent color should not appear in round-trip');
  if ('category' in cRound) throw new Error('absent category should not appear in round-trip');

  console.log('cue insert + color/category tags: OK');


  // ---- Bulk cue operations (v1.8) ----------------------------------------
  // Cover the three new actions:
  //   - bulkUpdateCues  — patch many in one shot, normalize OFF/empty
  //   - bulkDeleteCues  — re-anchor pointer & lastFired around removals
  //   - renumberCues    — sequential 1.0/2.0/… pass, optionally selection-only
  //
  // Each test uses a fresh tiny cue list so the assertions don't depend on
  // earlier mutations. We deliberately push the cue list to known shapes via
  // setCueList (the same path import uses).
  {
    const seedCue = (n: number, name: string, extras: Partial<import('../types/scene').Cue> = {}) => ({
      id: `bulk_${n}`,
      number: `${n}.0`,
      name,
      sceneSlot: -1,
      skip: false,
      notes: '',
      ...extras,
    });
    useStore.getState().setCueList({
      cues: [
        seedCue(1, 'one'),
        seedCue(2, 'two'),
        seedCue(3, 'three'),
        seedCue(4, 'four'),
        seedCue(5, 'five'),
      ],
      pointer: 2,    // armed at "three"
      lastFired: 0,  // already fired "one"
    });

    // bulkUpdateCues: patch color + category on cues 2 and 4. Confirm only
    // those rows changed and that the patch applies to both.
    const updated = useStore.getState().bulkUpdateCues(['bulk_2', 'bulk_4'], {
      color: 'RD',
      category: 'VOX',
    });
    if (updated !== 2) throw new Error(`bulkUpdateCues count wrong: ${updated}`);
    let cs = useStore.getState().cueList.cues;
    if (cs[1].color !== 'RD' || cs[1].category !== 'VOX') {
      throw new Error('bulkUpdateCues missed cue 2');
    }
    if (cs[3].color !== 'RD' || cs[3].category !== 'VOX') {
      throw new Error('bulkUpdateCues missed cue 4');
    }
    if (cs[0].color || cs[2].category || cs[4].color) {
      throw new Error('bulkUpdateCues touched untouched cues');
    }

    // OFF + empty-string sentinels normalize to absent fields.
    useStore.getState().bulkUpdateCues(['bulk_2'], { color: 'OFF', category: '' });
    cs = useStore.getState().cueList.cues;
    if ('color' in cs[1] && cs[1].color !== undefined) {
      throw new Error('OFF should normalize color to undefined');
    }
    if ('category' in cs[1] && cs[1].category !== undefined) {
      throw new Error('empty string should normalize category to undefined');
    }
    // followMs zero / negative drops the field too.
    useStore.getState().bulkUpdateCues(['bulk_3'], { followMs: 5000 });
    cs = useStore.getState().cueList.cues;
    if (cs[2].followMs !== 5000) throw new Error('followMs not applied');
    useStore.getState().bulkUpdateCues(['bulk_3'], { followMs: 0 });
    cs = useStore.getState().cueList.cues;
    if ('followMs' in cs[2] && cs[2].followMs !== undefined) {
      throw new Error('followMs=0 should drop the field');
    }

    // Empty id list is a no-op.
    if (useStore.getState().bulkUpdateCues([], { skip: true }) !== 0) {
      throw new Error('empty id list should return 0');
    }
    // Unknown ids are skipped silently.
    if (useStore.getState().bulkUpdateCues(['nope'], { skip: true }) !== 0) {
      throw new Error('unknown ids should not match');
    }

    // bulkDeleteCues: drop cues 2 and 5. The pointer was at "three" (idx 2),
    // which is NOT being deleted, so it should remap from 2 → 1 (because
    // we removed one cue before it). lastFired was at "one" (idx 0), which
    // also survives, but its index doesn't shift (nothing dropped before it).
    const removed = useStore.getState().bulkDeleteCues(['bulk_2', 'bulk_5']);
    if (removed !== 2) throw new Error(`bulkDeleteCues count wrong: ${removed}`);
    const after = useStore.getState().cueList;
    if (after.cues.length !== 3) throw new Error(`expected 3 surviving cues, got ${after.cues.length}`);
    if (after.cues.map((c) => c.id).join(',') !== 'bulk_1,bulk_3,bulk_4') {
      throw new Error(`survivors wrong: ${after.cues.map((c) => c.id).join(',')}`);
    }
    if (after.pointer !== 1) throw new Error(`pointer should re-anchor to 1, got ${after.pointer}`);
    if (after.lastFired !== 0) throw new Error(`lastFired should stay 0, got ${after.lastFired}`);

    // Now delete the cue lastFired points at. It should clear to -1.
    useStore.getState().bulkDeleteCues(['bulk_1']);
    const after2 = useStore.getState().cueList;
    if (after2.lastFired !== -1) throw new Error('lastFired should clear when its cue is deleted');
    // Pointer was at idx 1 ("bulk_3" — survived). Should re-anchor to 0
    // because one cue before it was removed.
    if (after2.pointer !== 0) throw new Error(`pointer should re-anchor to 0, got ${after2.pointer}`);
    if (after2.cues[after2.pointer].id !== 'bulk_3') {
      throw new Error('pointer should still address bulk_3');
    }

    // Pointer-clearing edge case: delete the cue the pointer is on AND
    // every cue after it. Pointer should fall to -1 (end of list sentinel).
    useStore.getState().setCueList({
      cues: [seedCue(1, 'a'), seedCue(2, 'b'), seedCue(3, 'c')],
      pointer: 1,
      lastFired: -1,
    });
    useStore.getState().bulkDeleteCues(['bulk_2', 'bulk_3']);
    const after3 = useStore.getState().cueList;
    if (after3.pointer !== -1) throw new Error(`pointer should be -1 (end), got ${after3.pointer}`);

    // renumberCues: sequential pass over the whole list.
    useStore.getState().setCueList({
      cues: [
        seedCue(3, 'a', { number: '3.5' }),
        seedCue(1, 'b', { number: '1.7' }),
        seedCue(2, 'c', { number: '2.1' }),
      ],
      pointer: 0,
      lastFired: -1,
    });
    useStore.getState().renumberCues();
    const renumbered = useStore.getState().cueList.cues;
    if (renumbered[0].number !== '1.0' || renumbered[1].number !== '2.0' || renumbered[2].number !== '3.0') {
      throw new Error(`renumberCues produced wrong numbers: ${renumbered.map((c) => c.number).join(',')}`);
    }

    // Selection-restricted renumber: numbers reset only for selected ids,
    // unselected cues keep their existing numbers. The counter still walks
    // sequentially, so picking the 1st and 3rd cue gives them "1.0" and
    // "2.0" respectively while the middle cue keeps its old number.
    useStore.getState().setCueList({
      cues: [
        seedCue(1, 'a', { number: '7.7' }),  // id bulk_1
        seedCue(2, 'b', { number: '8.8' }),  // id bulk_2 (NOT in selection)
        seedCue(3, 'c', { number: '9.9' }),  // id bulk_3
      ],
      pointer: -1,
      lastFired: -1,
    });
    useStore.getState().renumberCues(['bulk_1', 'bulk_3']);
    const partial = useStore.getState().cueList.cues;
    if (partial[0].number !== '1.0') throw new Error(`partial renumber [0]: ${partial[0].number}`);
    if (partial[1].number !== '8.8') throw new Error(`partial renumber should preserve [1]: ${partial[1].number}`);
    if (partial[2].number !== '2.0') throw new Error(`partial renumber [2]: ${partial[2].number}`);
  }
  console.log('bulk cue ops (update / delete / renumber): OK');


  // ---- Recall filter / safes ---------------------------------------------
  // Spin up a representative scenario:
  //   1. seed slot 5 with a "scene" version of the demo
  //   2. set a unique fader value on the live edit buffer for ch 1
  //   3. mark channel 1 whole-safe
  //   4. recall slot 5
  //   5. verify channel 1 fader survived; channel 2 followed the recall
  //
  // Then repeat with a per-block safe (eq only) and confirm fader recalls
  // but EQ is preserved. Finally exercise toggleSafe / clearSafes.
  const { applyRecallFilter, countSafedElements, countGlobalSafes } =
    await import('./recallFilter');
  const { emptyRecallFilter, safeKey } = await import('../types/scene');

  // Fresh isolated scenes — don't perturb the live store fixture above.
  const liveScene = createDefaultScene(1, 'live');
  liveScene.channels[0].mix.fader = 0.4242;
  liveScene.channels[0].config.name = 'LIVE';
  liveScene.channels[0].eq.bands[0].g = 9.5;
  liveScene.channels[1].mix.fader = 0.111;
  const recalled = createDefaultScene(5, 'recalled');
  recalled.channels[0].mix.fader = 0.6666;
  recalled.channels[0].config.name = 'RECALLED';
  recalled.channels[0].eq.bands[0].g = -7.5;
  recalled.channels[1].mix.fader = 0.999;

  // (a) whole-element safe on ch 1
  let rf = emptyRecallFilter();
  rf.elements[safeKey('channel', 1)] = { whole: true };
  let merged = applyRecallFilter(recalled, liveScene, rf);
  if (merged.channels[0].mix.fader !== 0.4242) {
    throw new Error(`whole-safe failed to preserve fader: ${merged.channels[0].mix.fader}`);
  }
  if (merged.channels[0].config.name !== 'LIVE') {
    throw new Error(`whole-safe failed to preserve name: ${merged.channels[0].config.name}`);
  }
  if (merged.channels[1].mix.fader !== 0.999) {
    throw new Error('whole-safe leaked into ch 2');
  }
  // The recalled scene should never be mutated.
  if (recalled.channels[0].mix.fader !== 0.6666) {
    throw new Error('applyRecallFilter mutated the incoming scene');
  }

  // (b) per-block: EQ safe only — fader should recall, EQ should stay
  rf = emptyRecallFilter();
  rf.elements[safeKey('channel', 1)] = { eq: true };
  merged = applyRecallFilter(recalled, liveScene, rf);
  if (merged.channels[0].mix.fader !== 0.6666) {
    throw new Error(`eq-only safe shouldn't preserve fader, got ${merged.channels[0].mix.fader}`);
  }
  if (merged.channels[0].eq.bands[0].g !== 9.5) {
    throw new Error(`eq-only safe failed to preserve EQ band: ${merged.channels[0].eq.bands[0].g}`);
  }

  // (c) bypass — enabled=false ignores all safes
  rf = emptyRecallFilter();
  rf.elements[safeKey('channel', 1)] = { whole: true };
  rf.enabled = false;
  merged = applyRecallFilter(recalled, liveScene, rf);
  if (merged.channels[0].mix.fader !== 0.6666) {
    throw new Error('bypass should ignore safes but fader was preserved');
  }

  // (d) global: DCA assignments. Set a DCA bit on liveScene only and confirm
  // that bit survives a recall when the global safe is on.
  liveScene.channels[2].grp.dca = '00000001';
  recalled.channels[2].grp.dca = '10000000';
  rf = emptyRecallFilter();
  rf.globals.dcaAssignments = true;
  merged = applyRecallFilter(recalled, liveScene, rf);
  if (merged.channels[2].grp.dca !== '00000001') {
    throw new Error(`global DCA safe failed: ${merged.channels[2].grp.dca}`);
  }
  // Other fields should follow recall.
  if (merged.channels[0].mix.fader !== 0.6666) {
    throw new Error('global DCA safe leaked into other fields');
  }

  // (e) counting helpers
  rf = emptyRecallFilter();
  rf.elements[safeKey('channel', 5)] = { whole: true };
  rf.elements[safeKey('bus', 3)] = { eq: true };
  rf.globals.routing = true;
  if (countSafedElements(rf) !== 2) throw new Error('countSafedElements off');
  if (countGlobalSafes(rf) !== 1) throw new Error('countGlobalSafes off');

  // (f) project bundle round-trip preserves the recall filter.
  const projWithSafes = {
    format: 'mixme.project',
    version: 1,
    exportedAt: new Date().toISOString(),
    library: lib,
    cueList: cl,
    recallFilter: rf,
  };
  const reparsed = JSON.parse(JSON.stringify(projWithSafes));
  if (!reparsed.recallFilter || !reparsed.recallFilter.elements[safeKey('channel', 5)]) {
    throw new Error('project bundle dropped recall filter');
  }
  if (!reparsed.recallFilter.globals.routing) {
    throw new Error('project bundle dropped global safe');
  }

  console.log('recall filter: OK');

  // ---- Show clock --------------------------------------------------------
  // The clock decomposes into baseElapsed + a (running, startedAt) window.
  // We exercise: pure compute, start/pause/reset state transitions, and the
  // fireCue auto-start hook — both the "fires on idle" and "doesn't fire
  // when paused" cases.
  const { computeShowElapsed, emptyShowClock } = await import('../types/scene');

  // Pure compute — paused clock returns baseElapsed verbatim.
  {
    const c = { ...emptyShowClock(), baseElapsed: 12345 };
    if (computeShowElapsed(c, Date.now()) !== 12345) {
      throw new Error('paused clock should return baseElapsed verbatim');
    }
  }
  // Pure compute — running clock adds the elapsed window.
  {
    const t0 = 1_000_000;
    const c = {
      running: true,
      baseElapsed: 5000,
      startedAt: t0,
      autoStartOnGo: true,
    };
    const elapsed = computeShowElapsed(c, t0 + 2500);
    if (elapsed !== 7500) throw new Error(`running clock compute wrong: ${elapsed}`);
  }
  // Pure compute — running with negative window (clock skew) clamps to 0.
  {
    const t0 = 1_000_000;
    const c = {
      running: true,
      baseElapsed: 5000,
      startedAt: t0 + 1000, // "future" startedAt — system clock skewed back
      autoStartOnGo: true,
    };
    const elapsed = computeShowElapsed(c, t0);
    if (elapsed !== 5000) throw new Error(`negative-window clock should clamp: ${elapsed}`);
  }

  // Store: start moves running=true with a fresh startedAt.
  useStore.setState({ showClock: emptyShowClock() });
  useStore.getState().startShowClock();
  {
    const sc = useStore.getState().showClock;
    if (!sc.running) throw new Error('startShowClock should set running');
    if (sc.startedAt === null) throw new Error('startShowClock should set startedAt');
  }
  // Calling start again is a no-op (doesn't reset startedAt).
  {
    const before = useStore.getState().showClock.startedAt!;
    useStore.getState().startShowClock();
    const after = useStore.getState().showClock.startedAt!;
    if (before !== after) throw new Error('start while running should be a no-op');
  }
  // Pause moves running=false, baseElapsed grows, startedAt clears.
  await new Promise((r) => setTimeout(r, 30));
  useStore.getState().pauseShowClock();
  {
    const sc = useStore.getState().showClock;
    if (sc.running) throw new Error('pauseShowClock should clear running');
    if (sc.startedAt !== null) throw new Error('pauseShowClock should clear startedAt');
    if (sc.baseElapsed <= 0) throw new Error('pauseShowClock should accumulate baseElapsed');
  }
  // Reset zeroes baseElapsed but doesn't change running/autoStart.
  useStore.getState().resetShowClock();
  {
    const sc = useStore.getState().showClock;
    if (sc.baseElapsed !== 0) throw new Error('resetShowClock should zero baseElapsed');
    if (sc.running) throw new Error('reset on paused clock should stay paused');
  }
  // Reset while running keeps it running, slides anchor to "now".
  useStore.getState().startShowClock();
  await new Promise((r) => setTimeout(r, 20));
  useStore.getState().resetShowClock();
  {
    const sc = useStore.getState().showClock;
    if (!sc.running) throw new Error('reset on running clock should stay running');
    if (sc.baseElapsed !== 0) throw new Error('reset should zero baseElapsed');
    // elapsed should be ~0, not ~20ms.
    const elapsed = computeShowElapsed(sc, Date.now());
    if (elapsed > 50) throw new Error(`reset-while-running should slide anchor: ${elapsed}ms`);
  }
  useStore.getState().pauseShowClock();
  useStore.getState().resetShowClock();

  // setShowClockAutoStart toggles the policy without disturbing the clock.
  useStore.getState().setShowClockAutoStart(false);
  if (useStore.getState().showClock.autoStartOnGo) {
    throw new Error('setShowClockAutoStart(false) ignored');
  }
  useStore.getState().setShowClockAutoStart(true);

  // fireCue auto-start: idle clock + autoStart = clock starts.
  useStore.setState({ showClock: emptyShowClock() });
  // Need a cue to fire — reuse the existing cue list (still has 3 cues from
  // earlier) and ensure pointer is valid.
  useStore.setState((s) => ({
    cueList: { ...s.cueList, pointer: 0, lastFired: -1, lastFiredAt: undefined },
  }));
  useStore.getState().fireCue(0);
  {
    const sc = useStore.getState().showClock;
    if (!sc.running) throw new Error('fireCue should auto-start an idle clock');
    if (sc.startedAt === null) throw new Error('fireCue auto-start missing startedAt');
  }

  // fireCue does NOT auto-start when the clock is already paused with elapsed
  // > 0 (operator has deliberately paused).
  useStore.setState({
    showClock: { running: false, baseElapsed: 30000, startedAt: null, autoStartOnGo: true },
  });
  useStore.setState((s) => ({
    cueList: { ...s.cueList, pointer: 1, lastFired: -1, lastFiredAt: undefined },
  }));
  useStore.getState().fireCue(1);
  {
    const sc = useStore.getState().showClock;
    if (sc.running) throw new Error('fireCue must not auto-resume a paused clock');
    if (sc.baseElapsed !== 30000) throw new Error('fireCue must not perturb baseElapsed');
  }

  // fireCue with autoStart=false: idle clock stays idle.
  useStore.setState({
    showClock: { ...emptyShowClock(), autoStartOnGo: false },
  });
  useStore.setState((s) => ({
    cueList: { ...s.cueList, pointer: 0, lastFired: -1, lastFiredAt: undefined },
  }));
  useStore.getState().fireCue(0);
  {
    const sc = useStore.getState().showClock;
    if (sc.running) throw new Error('fireCue must respect autoStartOnGo=false');
  }

  // Project / persistence-style round-trip — show clock survives JSON.
  {
    const c = {
      running: true,
      baseElapsed: 99999,
      startedAt: Date.now(),
      autoStartOnGo: false,
    };
    const blob = { showClock: c };
    const reparsed = JSON.parse(JSON.stringify(blob));
    if (reparsed.showClock.baseElapsed !== 99999) {
      throw new Error('show clock baseElapsed dropped through JSON');
    }
    if (reparsed.showClock.autoStartOnGo !== false) {
      throw new Error('show clock autoStartOnGo dropped through JSON');
    }
  }

  console.log('show clock: OK');

  // ---- Show log ----------------------------------------------------------
  // The Show Log records every cue fire and every manual marker the operator
  // drops, with both wall-clock and show-clock timestamps. We exercise:
  //   - cue fire appends a row with the correct fields (cueNumber, label,
  //     sceneSlot, showElapsed)
  //   - the showElapsed stamp advances when the clock has been running
  //   - markers append cleanly without disturbing the cue list
  //   - cap is enforced (oldest entries dropped past the limit)
  //   - clearShowLog wipes the list
  //   - CSV export emits a header row + one row per entry, with proper
  //     escaping of fields that contain commas or quotes
  //   - persistence round-trip preserves the log via JSON
  const { formatShowLogCsv: fmtCsv, emptyShowLog: emptyLog, SHOW_LOG_DEFAULT_CAP } =
    await import('../types/scene');
  const { appendShowLogEntry } = await import('./store');

  // Reset to a clean state — fresh cue list, fresh log, idle clock.
  useStore.setState({
    cueList: {
      cues: [
        { id: 'log-a', number: '1.0', name: 'Top of show', sceneSlot: 5, skip: false, notes: '' },
        { id: 'log-b', number: '2.0', name: 'Verse 1', sceneSlot: 5, skip: false, notes: '' },
      ],
      pointer: 0,
      lastFired: -1,
      lastFiredAt: undefined,
    },
    showClock: emptyShowClock(),
    showLog: emptyLog(),
  });

  // (a) firing cue 0 with autoStart=true (default) appends a 'cue' entry.
  {
    useStore.getState().fireCue(0);
    const log = useStore.getState().showLog;
    if (log.entries.length !== 1) {
      throw new Error(`fire should add 1 log entry, got ${log.entries.length}`);
    }
    const e = log.entries[0];
    if (e.kind !== 'cue') throw new Error(`fired entry kind=${e.kind}, expected cue`);
    if (e.cueNumber !== '1.0') throw new Error(`fired cueNumber=${e.cueNumber}`);
    if (e.label !== 'Top of show') throw new Error(`fired label=${e.label}`);
    if (e.showElapsed < 0) {
      throw new Error('autoStart should give a real showElapsed, not -1');
    }
    if (typeof e.firedAt !== 'number' || e.firedAt <= 0) {
      throw new Error('firedAt missing on cue entry');
    }
  }

  // (b) markers append independently of cues — they don't advance the
  // pointer, don't recall a scene, just leave a row in the log.
  {
    const beforePointer = useStore.getState().cueList.pointer;
    const id = useStore.getState().addShowMarker('set break');
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error('addShowMarker should return an id');
    }
    const log = useStore.getState().showLog;
    if (log.entries.length !== 2) {
      throw new Error(`marker add wrong: log size=${log.entries.length}`);
    }
    const m = log.entries[1];
    if (m.kind !== 'marker') throw new Error('marker entry kind wrong');
    if (m.label !== 'set break') throw new Error(`marker label=${m.label}`);
    if (m.cueNumber !== undefined) throw new Error('marker should not carry cueNumber');
    if (m.sceneSlot !== undefined) throw new Error('marker should not carry sceneSlot');
    if (useStore.getState().cueList.pointer !== beforePointer) {
      throw new Error('marker must not move the cue pointer');
    }
  }

  // (c) empty / whitespace marker label collapses to a default placeholder
  // so a tap-with-no-text still shows up legibly in the log.
  {
    useStore.getState().addShowMarker('   ');
    const last = useStore.getState().showLog.entries.at(-1)!;
    if (last.label !== 'Marker') {
      throw new Error(`whitespace label should fall back to "Marker", got "${last.label}"`);
    }
  }

  // (d) marker note round-trip — note is preserved when non-empty, dropped
  // when empty or whitespace-only (keeps the persisted blob lean).
  {
    useStore.getState().addShowMarker('encore', 'unplugged set');
    const e1 = useStore.getState().showLog.entries.at(-1)!;
    if (e1.note !== 'unplugged set') throw new Error('marker note round-trip lost');
    useStore.getState().addShowMarker('walk-on', '   ');
    const e2 = useStore.getState().showLog.entries.at(-1)!;
    if (e2.note !== undefined) throw new Error('whitespace-only note should drop');
  }

  // (e) cap is enforced — appending past `cap` drops the oldest entry.
  // Use the pure helper for a tight isolated test rather than spamming
  // the store with 600 fires.
  {
    let log = { entries: [], cap: 3 } as ShowLog;
    for (let i = 0; i < 5; i++) {
      log = appendShowLogEntry(log, {
        id: `t${i}`,
        firedAt: 1000 + i,
        showElapsed: i,
        kind: 'marker',
        label: `m${i}`,
      });
    }
    if (log.entries.length !== 3) {
      throw new Error(`cap not enforced; size=${log.entries.length}`);
    }
    if (log.entries[0].id !== 't2') {
      throw new Error(`oldest not dropped; first id=${log.entries[0].id}`);
    }
    if (log.entries[2].id !== 't4') {
      throw new Error(`newest missing; last id=${log.entries[2].id}`);
    }
  }

  // (f) CSV export — header + row per entry, with proper escaping for
  // fields containing commas, quotes, or newlines.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        {
          id: 'csv1',
          firedAt: Date.parse('2026-04-28T20:00:00Z'),
          showElapsed: 1234,
          kind: 'cue',
          cueNumber: '1.0',
          label: 'Top, with comma',
          sceneSlot: 5,
        },
        {
          id: 'csv2',
          firedAt: Date.parse('2026-04-28T20:01:00Z'),
          showElapsed: -1,
          kind: 'marker',
          label: 'He said "hi"',
          note: 'multi\nline note',
        },
      ],
    };
    const csv = fmtCsv(log);
    // The marker entry's note contains an embedded newline (RFC-4180 quoted),
    // so naïvely splitting on '\n' gives 4 physical lines for 1 header + 2
    // records. Count the records by their `<index>,` prefix on a line start
    // — that's unambiguous because every record starts at column 0 with its
    // 1-based index, and the header doesn't.
    if (!csv.startsWith('index,kind,cueNumber,label')) {
      throw new Error(`csv header malformed: ${csv.slice(0, 32)}`);
    }
    const recordStarts = csv.match(/(^|\n)\d+,/g) ?? [];
    if (recordStarts.length !== 2) {
      throw new Error(`csv record count=${recordStarts.length}, expected 2`);
    }
    // Cue row: comma in label must be quoted.
    if (!csv.includes('"Top, with comma"')) {
      throw new Error('csv quoting failed for comma');
    }
    if (!csv.includes(',1.0,')) throw new Error('csv missing cue number');
    // sceneSlot=5 lands between the firedAt ISO stamp and the showElapsed,
    // separated by commas — match a contextual fragment to avoid false hits
    // on bare commas elsewhere.
    if (!/,5,\d+/.test(csv)) throw new Error('csv missing sceneSlot=5');
    // Marker row: a marker landed in the second record, with showElapsed=-1
    // rendered as an empty field, doubled quotes for embedded ", and the
    // embedded newline lives inside the quoted note.
    if (!csv.includes(',marker,')) throw new Error('csv missing marker kind');
    if (!csv.includes('"He said ""hi"""')) {
      throw new Error('csv quote-escape broke');
    }
    if (!csv.includes('"multi\nline note"')) {
      throw new Error('csv embedded newline should be inside a quoted field');
    }
    // Default cap helper roundtrips.
    if (emptyLog().cap !== SHOW_LOG_DEFAULT_CAP) {
      throw new Error('emptyShowLog cap mismatched constant');
    }
  }

  // (g) clear wipes everything.
  {
    useStore.getState().clearShowLog();
    const log = useStore.getState().showLog;
    if (log.entries.length !== 0) {
      throw new Error(`clearShowLog left entries: ${log.entries.length}`);
    }
    if (log.cap !== SHOW_LOG_DEFAULT_CAP) {
      throw new Error('clearShowLog should restore default cap');
    }
  }

  // (h) persistence-style round-trip — entries with all the optional fields
  // survive a JSON.stringify -> JSON.parse cycle.
  {
    const log: ShowLog = {
      cap: 7,
      entries: [
        {
          id: 'p1',
          firedAt: 1700000000000,
          showElapsed: 5500,
          kind: 'cue',
          cueNumber: '3.0',
          label: 'Bridge',
          sceneSlot: 12,
          note: 'lights to deep blue',
        },
      ],
    };
    const round = JSON.parse(JSON.stringify(log)) as ShowLog;
    if (round.entries.length !== 1) throw new Error('round-trip lost entry');
    const e = round.entries[0];
    if (e.cueNumber !== '3.0') throw new Error('round-trip lost cueNumber');
    if (e.note !== 'lights to deep blue') throw new Error('round-trip lost note');
    if (e.sceneSlot !== 12) throw new Error('round-trip lost sceneSlot');
    if (round.cap !== 7) throw new Error('round-trip lost cap');
  }

  // (i) exportShowLogCsv() goes through the store correctly.
  {
    useStore.getState().clearShowLog();
    useStore.getState().addShowMarker('hello');
    const csv = useStore.getState().exportShowLogCsv();
    if (!csv.startsWith('index,kind,cueNumber,label')) {
      throw new Error('store export missing header');
    }
    if (!csv.includes('hello')) throw new Error('store export missing marker label');
  }

  // (j) updateShowLogEntry — operators fix typos in markers and add
  // post-hoc notes to cue fires. Tests below pin down four invariants:
  //   1. Label patches survive: changed text shows up.
  //   2. Note patches: setting a non-empty string adds it; setting empty
  //      clears it (so re-saved JSON stays tidy).
  //   3. Empty / whitespace-only label is rejected (defensive — store
  //      mirrors the row UI which disables Save on blank input).
  //   4. Unknown id is a silent no-op (cheap to call from a stale row
  //      that just got auto-trimmed by the ring buffer).
  // Forensic metadata (firedAt, showElapsed, cueNumber, sceneSlot, kind)
  // must NOT change; we assert that explicitly because it's the whole
  // point of having a narrow patch surface.
  {
    useStore.getState().clearShowLog();
    const id = useStore.getState().addShowMarker('set bbreak', 'will fix later');
    const before = useStore.getState().showLog.entries.find((e) => e.id === id)!;
    const beforeFiredAt = before.firedAt;
    const beforeKind = before.kind;

    // 1. Label patch.
    const ok1 = useStore.getState().updateShowLogEntry(id, { label: 'set break' });
    if (!ok1) throw new Error('updateShowLogEntry should return true on label change');
    let after = useStore.getState().showLog.entries.find((e) => e.id === id)!;
    if (after.label !== 'set break') throw new Error(`label not patched: ${after.label}`);
    if (after.firedAt !== beforeFiredAt) throw new Error('forensic firedAt drifted');
    if (after.kind !== beforeKind) throw new Error('forensic kind drifted');

    // 2a. Add a note to a cue-style entry by appending one via raw push.
    //     We use the exposed addShowMarker since adding a real cue would
    //     require a recallSlot dance — the patch surface is shape-agnostic
    //     so a marker is enough to exercise the note logic.
    const ok2 = useStore.getState().updateShowLogEntry(id, { note: 'house lights up' });
    if (!ok2) throw new Error('updateShowLogEntry should return true on note add');
    after = useStore.getState().showLog.entries.find((e) => e.id === id)!;
    if (after.note !== 'house lights up') throw new Error('note not added');

    // 2b. Clearing the note via empty string deletes the field entirely.
    const ok3 = useStore.getState().updateShowLogEntry(id, { note: '' });
    if (!ok3) throw new Error('updateShowLogEntry should return true on note clear');
    after = useStore.getState().showLog.entries.find((e) => e.id === id)!;
    if (after.note !== undefined) {
      throw new Error(`empty note should drop the field, got ${JSON.stringify(after.note)}`);
    }

    // 3. Empty label is rejected.
    const ok4 = useStore.getState().updateShowLogEntry(id, { label: '   ' });
    if (ok4) throw new Error('updateShowLogEntry should refuse blank label');
    after = useStore.getState().showLog.entries.find((e) => e.id === id)!;
    if (after.label !== 'set break') throw new Error('blank label patch leaked through');

    // No-op patch (label === current label, note unchanged) returns false.
    const ok5 = useStore.getState().updateShowLogEntry(id, { label: 'set break' });
    if (ok5) throw new Error('no-op label patch should return false');

    // 4. Unknown id no-op.
    const ok6 = useStore.getState().updateShowLogEntry('does-not-exist', { label: 'x' });
    if (ok6) throw new Error('unknown id should return false');
  }

  // (k) deleteShowLogEntry — surgical row removal.
  //   1. Removes the targeted entry.
  //   2. Preserves order of remaining entries.
  //   3. Unknown id is a silent no-op (returns false).
  {
    useStore.getState().clearShowLog();
    const a = useStore.getState().addShowMarker('A');
    const b = useStore.getState().addShowMarker('B');
    const c = useStore.getState().addShowMarker('C');

    const ok = useStore.getState().deleteShowLogEntry(b);
    if (!ok) throw new Error('deleteShowLogEntry should return true on hit');
    const entries = useStore.getState().showLog.entries;
    if (entries.length !== 2) throw new Error(`expected 2 entries, got ${entries.length}`);
    if (entries[0].id !== a || entries[1].id !== c) {
      throw new Error('delete should preserve order of remaining entries');
    }

    const miss = useStore.getState().deleteShowLogEntry('nope');
    if (miss) throw new Error('unknown id should return false');
    if (useStore.getState().showLog.entries.length !== 2) {
      throw new Error('miss should not mutate length');
    }
  }

  // (l) CSV pacing column — `gapFromPrevMs` is the rightmost column, carrying
  // the wall-clock inter-cue gap leading into each cue row. Mirrors the
  // pacing chart's math:
  //   - First cue (in fire-order) has no preceding gap → blank cell.
  //   - Marker rows have a blank cell (markers don't participate in pacing).
  //   - A marker landing between two cues does NOT split the cue gap.
  //   - Out-of-order persisted entries are sorted by firedAt for gap math
  //     (defensive against hand-edited blobs), so the gap can never go
  //     negative.
  //   - Empty log → header only, no rows.
  {
    const baseT = Date.parse('2026-04-29T20:00:00Z');
    const log: ShowLog = {
      cap: 100,
      entries: [
        // Cue 1 — first fire, no preceding gap.
        {
          id: 'p_a',
          firedAt: baseT,
          showElapsed: 0,
          kind: 'cue',
          cueNumber: '1.0',
          label: 'Open',
        },
        // Marker between cue 1 and cue 2 — irrelevant to pacing.
        {
          id: 'p_m',
          firedAt: baseT + 5_000,
          showElapsed: 5_000,
          kind: 'marker',
          label: 'set break',
        },
        // Cue 2 — gap is cue1→cue2 (12s), NOT cue1→marker (5s).
        {
          id: 'p_b',
          firedAt: baseT + 12_000,
          showElapsed: 12_000,
          kind: 'cue',
          cueNumber: '2.0',
          label: 'Verse',
        },
        // Cue 3 — gap is cue2→cue3 (8s).
        {
          id: 'p_c',
          firedAt: baseT + 20_000,
          showElapsed: 20_000,
          kind: 'cue',
          cueNumber: '3.0',
          label: 'Chorus',
        },
      ],
    };
    const csv = fmtCsv(log);

    // Header must terminate with the new column. Strict equality for the
    // header line — nothing else should drift.
    const headerLine = csv.split('\n')[0];
    const expectedHeader =
      'index,kind,cueNumber,label,sceneSlot,firedAt,showElapsedMs,note,cueCategory,gapFromPrevMs';
    if (headerLine !== expectedHeader) {
      throw new Error(`pacing header drift: ${headerLine}`);
    }

    // Split into physical lines (no embedded newlines in this test fixture)
    // and pluck records by their leading 1-based index.
    const lines = csv.split('\n');
    function recordFor(index: number): string {
      const prefix = `${index},`;
      const found = lines.find((l) => l.startsWith(prefix));
      if (!found) throw new Error(`record ${index} missing`);
      return found;
    }

    // Row 1 = first cue (id p_a) → trailing column blank.
    const r1 = recordFor(1);
    if (!r1.endsWith(',')) {
      throw new Error(`first cue should have blank gap, got: ${r1}`);
    }
    // Row 2 = marker (id p_m) → trailing column blank, regardless of
    // surrounding cues.
    const r2 = recordFor(2);
    if (!r2.endsWith(',')) {
      throw new Error(`marker should have blank gap, got: ${r2}`);
    }
    if (!r2.includes(',marker,')) throw new Error('marker row mis-shaped');
    // Row 3 = cue 2 — gap is exactly 12_000 ms (cue1→cue2, NOT cue1→marker).
    const r3 = recordFor(3);
    if (!r3.endsWith(',12000')) {
      throw new Error(`cue2 gap should be 12000, got: ${r3}`);
    }
    // Row 4 = cue 3 — gap is exactly 8_000 ms.
    const r4 = recordFor(4);
    if (!r4.endsWith(',8000')) {
      throw new Error(`cue3 gap should be 8000, got: ${r4}`);
    }

    // Empty log: header only, single trailing newline.
    const emptyCsv = fmtCsv({ cap: 100, entries: [] });
    if (emptyCsv !== expectedHeader + '\n') {
      throw new Error(`empty log csv malformed: ${JSON.stringify(emptyCsv)}`);
    }

    // Out-of-order persistence: physically reverse the cue order in the
    // entries array but keep firedAt timestamps the same. Gap math should
    // still report 12_000 / 8_000 because we sort by firedAt before walking.
    // We can't drop the marker for this test (would change row indices), so
    // rebuild the fixture cue-only with reversed physical order.
    const reordered: ShowLog = {
      cap: 100,
      entries: [
        { id: 'r_c', firedAt: baseT + 20_000, showElapsed: 20_000, kind: 'cue', cueNumber: '3.0', label: 'Chorus' },
        { id: 'r_a', firedAt: baseT, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Open' },
        { id: 'r_b', firedAt: baseT + 12_000, showElapsed: 12_000, kind: 'cue', cueNumber: '2.0', label: 'Verse' },
      ],
    };
    const csv2 = fmtCsv(reordered);
    // Find the row for r_a (the chronologically-first cue) — its gap column
    // should be blank, even though it physically appears as record 2.
    const lines2 = csv2.split('\n');
    const rowA = lines2.find((l) => l.includes(',Open,'));
    const rowB = lines2.find((l) => l.includes(',Verse,'));
    const rowC = lines2.find((l) => l.includes(',Chorus,'));
    if (!rowA || !rowB || !rowC) throw new Error('reordered rows missing');
    if (!rowA.endsWith(',')) throw new Error(`reordered: first chrono cue should have blank gap, got: ${rowA}`);
    if (!rowB.endsWith(',12000')) throw new Error(`reordered: cue2 gap should be 12000, got: ${rowB}`);
    if (!rowC.endsWith(',8000')) throw new Error(`reordered: cue3 gap should be 8000, got: ${rowC}`);

    // Bad firedAt is silently skipped from the gap pre-pass (mirrors
    // computeShowStats / cueTimeline). The malformed row still appears in
    // the CSV (we don't drop user data), but its gap column is blank
    // because it never made it into the gap map.
    const dirty: ShowLog = {
      cap: 100,
      entries: [
        { id: 'd_a', firedAt: baseT, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        // NaN firedAt — defensive: real persistence shouldn't produce this,
        // but a hand-edited blob might.
        { id: 'd_x', firedAt: NaN, showElapsed: 0, kind: 'cue', cueNumber: '?', label: 'Bad' },
        { id: 'd_b', firedAt: baseT + 4_000, showElapsed: 4_000, kind: 'cue', cueNumber: '2.0', label: 'B' },
      ],
    };
    const csv3 = fmtCsv(dirty);
    const lines3 = csv3.split('\n');
    const rowDA = lines3.find((l) => l.includes(',A,'));
    const rowDX = lines3.find((l) => l.includes(',Bad,'));
    const rowDB = lines3.find((l) => l.includes(',B,'));
    if (!rowDA || !rowDX || !rowDB) throw new Error('dirty rows missing');
    if (!rowDA.endsWith(',')) throw new Error(`dirty: first cue blank gap, got: ${rowDA}`);
    if (!rowDX.endsWith(',')) throw new Error(`dirty: NaN cue should be blank gap, got: ${rowDX}`);
    // The good cue B's gap is computed against the previous *valid* cue A,
    // skipping the NaN-fired entry — same defensive behavior as cueTimeline.
    if (!rowDB.endsWith(',4000')) throw new Error(`dirty: cue B gap should be 4000, got: ${rowDB}`);
  }

  console.log('show log: OK');

  // ---- Channel templates -------------------------------------------------
  // applyChannelTemplate is a single-shot batched mutation: stamps name +
  // color (and optional icon) onto a contiguous channel range, marks dirty,
  // pushes one history entry, leaves audio shaping untouched. We exercise:
  // happy path (all slots written), clipping past channel 32, unknown id,
  // and undo behavior.
  const { CHANNEL_TEMPLATES, findTemplate, maxStartFor } =
    await import('./channelTemplates');

  // Reset the live edit buffer to a known fresh scene so prior tests don't
  // leak channel labels into the assertions below.
  useStore.setState({
    current: createDefaultScene(0, 'init', ''),
    past: [],
    future: [],
    dirty: false,
  });

  // Sanity: every built-in template is well-formed.
  for (const t of CHANNEL_TEMPLATES) {
    if (t.slots.length !== t.span) {
      throw new Error(`template ${t.id} span/slots mismatch: ${t.slots.length} vs ${t.span}`);
    }
    if (t.slots[0].offset !== 0) {
      throw new Error(`template ${t.id} first slot must have offset 0`);
    }
    // offsets are dense 0..span-1
    for (let i = 0; i < t.slots.length; i++) {
      if (t.slots[i].offset !== i) {
        throw new Error(`template ${t.id} slot ${i} has offset ${t.slots[i].offset}`);
      }
    }
    if (maxStartFor(t) < 1) throw new Error(`template ${t.id} maxStart bad`);
  }

  // Happy path: rock-band (16 ch) at start=1.
  {
    const written = useStore.getState().applyChannelTemplate('rock-band', 1);
    if (written !== 16) throw new Error(`rock-band written=${written}, expected 16`);
    const ch = useStore.getState().current.channels;
    if (ch[0].config.name !== 'Kick In') throw new Error(`ch1 name=${ch[0].config.name}`);
    if (ch[0].config.color !== 'RD') throw new Error(`ch1 color=${ch[0].config.color}`);
    if (ch[15].config.name !== 'Keys R') throw new Error(`ch16 name=${ch[15].config.name}`);
    // Channels past the template's span should be untouched (still default).
    if (ch[16].config.name === 'Keys R') throw new Error('ch17 leaked from template');
    if (!useStore.getState().dirty) throw new Error('apply should mark dirty');
    // Single history entry was pushed.
    if (useStore.getState().past.length !== 1) {
      throw new Error(`expected 1 history entry, got ${useStore.getState().past.length}`);
    }
  }

  // Undo restores the pre-apply names.
  {
    useStore.getState().undo();
    const ch = useStore.getState().current.channels;
    if (ch[0].config.name === 'Kick In') throw new Error('undo failed to restore ch1');
    // Redo brings them back.
    useStore.getState().redo();
    const ch2 = useStore.getState().current.channels;
    if (ch2[0].config.name !== 'Kick In') throw new Error('redo failed to re-apply');
  }

  // Clipping: theatre-lavs (16 ch) starting at ch 30 should write only 3
  // slots (ch 30, 31, 32) and ignore the rest.
  {
    useStore.setState({
      current: createDefaultScene(0, 'init', ''),
      past: [],
      future: [],
      dirty: false,
    });
    const written = useStore.getState().applyChannelTemplate('theatre-lavs', 30);
    if (written !== 3) throw new Error(`clip count wrong: ${written}, expected 3`);
    const ch = useStore.getState().current.channels;
    if (!ch[29].config.name.startsWith('Lav')) throw new Error('clip ch30 missing label');
    if (!ch[31].config.name.startsWith('Lav')) throw new Error('clip ch32 missing label');
  }

  // Unknown template id: returns 0 and no state change.
  {
    useStore.setState({
      current: createDefaultScene(0, 'init', ''),
      past: [],
      future: [],
      dirty: false,
    });
    const written = useStore.getState().applyChannelTemplate('does-not-exist', 1);
    if (written !== 0) throw new Error(`unknown template should return 0, got ${written}`);
    if (useStore.getState().dirty) throw new Error('unknown template should not mark dirty');
    if (useStore.getState().past.length !== 0) {
      throw new Error('unknown template should not push history');
    }
  }

  // findTemplate: exact-match lookup works; misses return undefined.
  if (!findTemplate('rock-band')) throw new Error('findTemplate(rock-band) missed');
  if (findTemplate('nope')) throw new Error('findTemplate(nope) should be undefined');

  console.log('channel templates: OK');

  // ---- Command palette match scoring -------------------------------------
  // The matcher backs the global ⌘K palette. We pin its tier ordering so a
  // future "make it smarter" pass can't silently demote exact hits below
  // subsequence noise.
  const { scoreMatch, buildHighlight } = await import('./paletteMatch');

  // Empty needle: score 0, no indices (caller handles ranking).
  {
    const r = scoreMatch('Channel 5', '');
    if (r.score !== 0) throw new Error(`empty query score=${r.score}, expected 0`);
    if (r.matchIndices.length !== 0) throw new Error('empty query should have no indices');
  }

  // Equality beats prefix beats substring beats subsequence. The exact
  // numbers shift if we tune the function, but the *ordering* is what
  // user-visible behavior depends on, so that's what we test.
  {
    const eq = scoreMatch('vox', 'vox').score;
    const pref = scoreMatch('vox lead', 'vox').score;
    const sub = scoreMatch('lead vox mic', 'vox').score;
    const subseq = scoreMatch('vault box', 'vox').score; // v_o_x in order
    if (!(eq > pref && pref > sub && sub > subseq)) {
      throw new Error(`palette tiers out of order: eq=${eq} pref=${pref} sub=${sub} subseq=${subseq}`);
    }
  }

  // Subsequence: "ch5" matches "Channel 5" (c→C, h→h, 5→5).
  {
    const r = scoreMatch('Channel 5', 'ch5');
    if (r.score < 0) throw new Error('"ch5" should match "Channel 5" via subsequence');
    if (r.matchIndices.length !== 3) {
      throw new Error(`expected 3 indices, got ${r.matchIndices.length}`);
    }
    // Indices must be strictly increasing — we never re-use an earlier char.
    for (let i = 1; i < r.matchIndices.length; i++) {
      if (r.matchIndices[i] <= r.matchIndices[i - 1]) {
        throw new Error('subsequence indices must be strictly increasing');
      }
    }
  }

  // Case-insensitive: "VOX" matches "Lead Vox".
  {
    const r = scoreMatch('Lead Vox', 'VOX');
    if (r.score < 0) throw new Error('VOX should match Lead Vox case-insensitively');
  }

  // Word-boundary bonus: substring at a word start beats one mid-word for
  // the same length haystack.
  {
    const atStart = scoreMatch('vox lead', 'vox').score;
    const midWord = scoreMatch('avox lead', 'vox').score;
    if (!(atStart > midWord)) {
      throw new Error(`word-boundary bonus broken: start=${atStart} mid=${midWord}`);
    }
  }

  // Total miss returns -1 (the caller filters these out).
  {
    const r = scoreMatch('Channel 5', 'zq');
    if (r.score !== -1) throw new Error(`miss should be -1, got ${r.score}`);
  }

  // No haystack but a needle is also a miss.
  if (scoreMatch('', 'foo').score !== -1) throw new Error('empty haystack must be -1');

  // buildHighlight collapses contiguous indices into a single matched run.
  {
    const segs = buildHighlight('Lead Vox', [0, 1, 2, 3]); // "Lead"
    if (segs.length !== 2) throw new Error(`expected 2 segments, got ${segs.length}`);
    if (!segs[0].matched || segs[0].text !== 'Lead') {
      throw new Error(`first segment wrong: ${JSON.stringify(segs[0])}`);
    }
    if (segs[1].matched || segs[1].text !== ' Vox') {
      throw new Error(`second segment wrong: ${JSON.stringify(segs[1])}`);
    }
  }

  // buildHighlight with non-contiguous indices yields alternating segments.
  {
    const segs = buildHighlight('Channel 5', [0, 1, 8]); // "Ch...5"
    // Expected: [matched "Ch", unmatched "annel ", matched "5"]
    if (segs.length !== 3) throw new Error(`split highlight expected 3 segs, got ${segs.length}`);
    if (segs[0].text !== 'Ch' || !segs[0].matched) throw new Error('seg 0 wrong');
    if (segs[1].text !== 'annel ' || segs[1].matched) throw new Error('seg 1 wrong');
    if (segs[2].text !== '5' || !segs[2].matched) throw new Error('seg 2 wrong');
  }

  // No indices means a single un-matched run with the original text.
  {
    const segs = buildHighlight('hello', []);
    if (segs.length !== 1) throw new Error('empty highlight should be one segment');
    if (segs[0].matched || segs[0].text !== 'hello') {
      throw new Error('empty highlight wrong');
    }
  }

  console.log('palette match: OK');

  // -------------------------------------------------------------------------
  // Cue Jumper match helper (v1.14). The Show-mode jump-to-cue picker uses
  // `filterAndScoreCues` to score the visible cue list against the operator's
  // typed query. The math is small but has subtle invariants — empty query
  // passes through, skipped cues stay listed, cue-number hits get a priority
  // bump, ties break by stable list order — so we pin them down here.
  // -------------------------------------------------------------------------
  {
    const { filterAndScoreCues } = await import('./cueJumperMatch');

    const cjCues: import('../types/scene').Cue[] = [
      { id: 'a', number: '1.0', name: 'Top of show',  sceneSlot:  1, skip: false, notes: '', category: 'OPEN' },
      { id: 'b', number: '2.0', name: 'Verse 1',      sceneSlot:  2, skip: false, notes: '', category: 'VOX'  },
      { id: 'c', number: '3.0', name: 'Verse 2',      sceneSlot:  2, skip: false, notes: '', category: 'VOX'  },
      { id: 'd', number: '7.5', name: 'Bridge',       sceneSlot:  3, skip: false, notes: '', category: 'BAND' },
      { id: 'e', number: '8.0', name: 'Encore loop',  sceneSlot: -1, skip: true,  notes: '', category: 'VOX'  },
    ];

    const sceneNames: Record<number, string> = {
      1: '01 — Open',
      2: '02 — Lead Vox',
      3: '03 — Drum Solo',
    };
    const resolveScene = (slot: number) =>
      slot < 0 ? '' : sceneNames[slot] ?? `slot ${slot}`;

    // Empty query → every cue, original order, score 0. This is the picker's
    // initial state; the operator sees the full list before typing anything.
    {
      const out = filterAndScoreCues(cjCues, resolveScene, '');
      if (out.length !== 5) throw new Error(`empty query: expected 5, got ${out.length}`);
      if (out[0].cue.id !== 'a' || out[4].cue.id !== 'e') {
        throw new Error('empty query must preserve original order');
      }
      if (out.some((r) => r.score !== 0)) throw new Error('empty query rows must score 0');
      if (out[0].idx !== 0 || out[3].idx !== 3) {
        throw new Error('empty query rows must carry original idx');
      }
    }

    // Whitespace-only query is treated as empty.
    {
      const out = filterAndScoreCues(cjCues, resolveScene, '   ');
      if (out.length !== 5) throw new Error('whitespace query should pass through');
    }

    // Cue-number match wins. Typing "7.5" should put the cue numbered "7.5"
    // first, not whatever cue happens to share digits in its name.
    {
      const out = filterAndScoreCues(cjCues, resolveScene, '7.5');
      if (out.length === 0) throw new Error('"7.5" must match at least one cue');
      if (out[0].cue.id !== 'd') {
        throw new Error(`"7.5" should top the list, got ${out[0].cue.id}`);
      }
      // The numberHits indices should cover the full cue.number string.
      if (out[0].numberHits.length === 0) throw new Error('numberHits must be populated');
    }

    // Name substring match. "verse" should match Verse 1 + Verse 2 in stable
    // list order (b before c). Tie-break is the whole point of the test.
    {
      const out = filterAndScoreCues(cjCues, resolveScene, 'verse');
      if (out.length < 2) throw new Error(`"verse" expected ≥2 hits, got ${out.length}`);
      if (out[0].cue.id !== 'b' || out[1].cue.id !== 'c') {
        throw new Error(`stable list-order tiebreak failed: ${out.map(r => r.cue.id).join(',')}`);
      }
      if (out[0].nameHits.length === 0) throw new Error('nameHits must be populated');
    }

    // Category match. "VOX" should match three cues (b, c, e).
    {
      const out = filterAndScoreCues(cjCues, resolveScene, 'VOX');
      const ids = out.map((r) => r.cue.id);
      if (!ids.includes('b') || !ids.includes('c') || !ids.includes('e')) {
        throw new Error(`"VOX" should match all VOX cues, got ${ids.join(',')}`);
      }
    }

    // Skipped cues are kept in the result (operator may want to un-skip).
    // Cue 'e' is skipped + tagged VOX, so a "VOX" query must include it.
    {
      const out = filterAndScoreCues(cjCues, resolveScene, 'VOX');
      const skipped = out.find((r) => r.cue.skip);
      if (!skipped) throw new Error('skipped cues must remain in filter results');
      if (skipped.cue.id !== 'e') throw new Error('wrong skipped cue surfaced');
    }

    // Scene-name match. "drum" matches the scene label of cue 'd' only.
    {
      const out = filterAndScoreCues(cjCues, resolveScene, 'drum');
      if (out.length === 0) throw new Error('"drum" must match via scene label');
      if (out[0].cue.id !== 'd') {
        throw new Error(`"drum" should pick up cue d, got ${out[0].cue.id}`);
      }
      if (out[0].sceneHits.length === 0) throw new Error('sceneHits must be populated');
    }

    // No-match query → empty array (not an error, not a crash).
    {
      const out = filterAndScoreCues(cjCues, resolveScene, 'zzzzzz');
      if (out.length !== 0) throw new Error('no-match query must yield empty');
    }

    // Empty cue list never crashes — picker is shown when cueList exists
    // but might still be empty after a hard reset.
    {
      const out = filterAndScoreCues([], resolveScene, 'anything');
      if (out.length !== 0) throw new Error('empty list must yield empty');
    }

    // Cue-number priority bump: a cue whose NAME merely contains "1.0"
    // shouldn't beat a cue whose NUMBER is exactly "1.0".
    {
      const fixture: import('../types/scene').Cue[] = [
        { id: 'x', number: '5.0', name: 'mention 1.0 in title', sceneSlot: -1, skip: false, notes: '' },
        { id: 'y', number: '1.0', name: 'real',                 sceneSlot: -1, skip: false, notes: '' },
      ];
      const out = filterAndScoreCues(fixture, () => '', '1.0');
      if (out.length !== 2) throw new Error(`"1.0" should match both cues, got ${out.length}`);
      if (out[0].cue.id !== 'y') {
        throw new Error(`number priority bump failed: top was ${out[0].cue.id}`);
      }
    }
  }
  console.log('cue jumper match: OK');

  // -------------------------------------------------------------------------
  // Show Mode "Coming up" lookahead helpers (v1.9). Pin both the pure
  // helper's skip / bound semantics and the persisted clamp range so a
  // future refactor can't silently render an absurd number of lookahead
  // rows or leak skipped cues into the operator's preview.
  // -------------------------------------------------------------------------
  const {
    nextNonSkippedCues,
    clampLookahead,
    SHOW_LOOKAHEAD_DEFAULT,
    SHOW_LOOKAHEAD_MAX,
    SHOW_LOOKAHEAD_MIN,
  } = await import('../types/scene');

  // Build a fixture: 5 cues with #2 skipped. Walking from the head should
  // skip over #2 and emit #1, #3, #4 in order, matching goNext()'s
  // behavior.
  const lkCues: import('../types/scene').Cue[] = [
    { id: 'a', number: '1.0', name: 'A', sceneSlot: -1, skip: false, notes: '' },
    { id: 'b', number: '2.0', name: 'B', sceneSlot: -1, skip: true,  notes: '' },
    { id: 'c', number: '3.0', name: 'C', sceneSlot: -1, skip: false, notes: '' },
    { id: 'd', number: '4.0', name: 'D', sceneSlot: -1, skip: false, notes: '' },
    { id: 'e', number: '5.0', name: 'E', sceneSlot: -1, skip: false, notes: '' },
  ];

  // From -1 (head of list), n=3 should give us A/C/D — B is skipped.
  {
    const out = nextNonSkippedCues(lkCues, -1, 3);
    if (out.length !== 3) throw new Error(`expected 3 cues, got ${out.length}`);
    if (out[0].cue.id !== 'a' || out[0].idx !== 0) throw new Error('lookahead[0] wrong');
    if (out[1].cue.id !== 'c' || out[1].idx !== 2) throw new Error('lookahead[1] wrong');
    if (out[2].cue.id !== 'd' || out[2].idx !== 3) throw new Error('lookahead[2] wrong');
  }

  // From idx 0 (armed=A), n=2 should give us C, D. The pointer is treated
  // as "after this index" so A is excluded even though it isn't skipped.
  {
    const out = nextNonSkippedCues(lkCues, 0, 2);
    if (out.length !== 2) throw new Error(`from idx 0: expected 2, got ${out.length}`);
    if (out[0].cue.id !== 'c') throw new Error('after-armed[0] wrong');
    if (out[1].cue.id !== 'd') throw new Error('after-armed[1] wrong');
  }

  // Asking for more than exists yields all available — never throws.
  {
    const out = nextNonSkippedCues(lkCues, 2, 99);
    if (out.length !== 2) throw new Error(`tail lookahead: expected 2, got ${out.length}`);
    if (out[0].cue.id !== 'd' || out[1].cue.id !== 'e') throw new Error('tail rows wrong');
  }

  // Past the end yields empty (and doesn't crash on out-of-range).
  {
    const out = nextNonSkippedCues(lkCues, 99, 3);
    if (out.length !== 0) throw new Error('beyond-end lookahead must be empty');
  }

  // count=0 yields empty even on a valid list.
  {
    const out = nextNonSkippedCues(lkCues, -1, 0);
    if (out.length !== 0) throw new Error('count=0 must be empty');
  }

  // Negative count is clamped to zero.
  {
    const out = nextNonSkippedCues(lkCues, -1, -3);
    if (out.length !== 0) throw new Error('negative count must clamp to 0');
  }

  // All-skipped list yields nothing — operator-visible "end of list" state.
  {
    const allSkip = lkCues.map((c) => ({ ...c, skip: true }));
    const out = nextNonSkippedCues(allSkip, -1, 5);
    if (out.length !== 0) throw new Error('all-skipped must yield empty');
  }

  // Empty / null inputs must not crash.
  if (nextNonSkippedCues([], -1, 3).length !== 0) throw new Error('empty list lookahead must be empty');
  // @ts-expect-error testing runtime tolerance to bad input
  if (nextNonSkippedCues(null, -1, 3).length !== 0) throw new Error('null list lookahead must be empty');

  // clampLookahead must keep persisted values inside the supported range.
  if (clampLookahead(undefined) !== SHOW_LOOKAHEAD_DEFAULT) throw new Error('undefined → default');
  if (clampLookahead('foo') !== SHOW_LOOKAHEAD_DEFAULT) throw new Error('non-number → default');
  if (clampLookahead(NaN) !== SHOW_LOOKAHEAD_DEFAULT) throw new Error('NaN → default');
  if (clampLookahead(-1) !== SHOW_LOOKAHEAD_MIN) throw new Error('negative → min');
  if (clampLookahead(999) !== SHOW_LOOKAHEAD_MAX) throw new Error('huge → max');
  if (clampLookahead(3.7) !== 3) throw new Error('non-integer → floor');
  if (clampLookahead(SHOW_LOOKAHEAD_MIN) !== SHOW_LOOKAHEAD_MIN) throw new Error('min retained');
  if (clampLookahead(SHOW_LOOKAHEAD_MAX) !== SHOW_LOOKAHEAD_MAX) throw new Error('max retained');

  // Store wiring round-trip: setShowLookahead clamps and persists.
  useStore.getState().setShowLookahead(5);
  if (useStore.getState().showPrefs.lookahead !== 5) throw new Error('store lookahead=5 lost');
  useStore.getState().setShowLookahead(99);
  if (useStore.getState().showPrefs.lookahead !== SHOW_LOOKAHEAD_MAX) {
    throw new Error('store should clamp huge to MAX');
  }
  useStore.getState().setShowLookahead(-3);
  if (useStore.getState().showPrefs.lookahead !== SHOW_LOOKAHEAD_MIN) {
    throw new Error('store should clamp negative to MIN');
  }
  // Restore default so subsequent test runs in the same process don't leak.
  useStore.getState().setShowLookahead(SHOW_LOOKAHEAD_DEFAULT);

  console.log('show lookahead: OK');

  // -------------------------------------------------------------------------
  // Printable cuesheet renderer (v1.9). The renderer is pure — given a cue
  // list and library, returns a self-contained HTML string. We pin a few
  // high-value invariants:
  //   1. HTML escaping keeps user-supplied strings out of the document
  //      structure (no `<script>` injection from a cue name).
  //   2. Skip / category / follow-time fields surface as the right badges.
  //   3. Empty cue lists render the empty-state placeholder, not a broken
  //      table tag.
  //   4. Scene labels resolve to the documented "NN — name" convention.
  // -------------------------------------------------------------------------
  const { renderCueSheetHtml, escapeHtml, fmtFollow, sceneLabel, classifyCue } =
    await import('./cueSheet');

  // escapeHtml: the five entities + an injection attempt round-trip.
  if (escapeHtml('<b>') !== '&lt;b&gt;') throw new Error('escapeHtml < / > broken');
  if (escapeHtml('a&b') !== 'a&amp;b') throw new Error('escapeHtml & broken');
  if (escapeHtml(`"x"`) !== '&quot;x&quot;') throw new Error('escapeHtml " broken');
  if (escapeHtml(`'x'`) !== '&#39;x&#39;') throw new Error('escapeHtml \' broken');
  // Common XSS payload — must not survive as live HTML.
  {
    const evil = '<script>alert(1)</script>';
    const out = escapeHtml(evil);
    if (out.includes('<script>')) throw new Error('escapeHtml leaked script tag');
  }

  // fmtFollow: shape switches at 10s and 1h boundaries.
  if (fmtFollow(undefined) !== '') throw new Error('fmtFollow undefined');
  if (fmtFollow(0) !== '') throw new Error('fmtFollow 0');
  if (fmtFollow(2500) !== '2.5s') throw new Error(`fmtFollow 2500 → ${fmtFollow(2500)}`);
  if (fmtFollow(60_000) !== '1:00') throw new Error(`fmtFollow 60s → ${fmtFollow(60_000)}`);
  if (fmtFollow(3_600_000) !== '1:00:00') throw new Error(`fmtFollow 1h → ${fmtFollow(3_600_000)}`);

  // sceneLabel resolution against a tiny library.
  {
    const tinyLib: SceneLibrary = {
      slots: [],
      currentSlot: -1,
    };
    // Slot -1 → blank
    if (sceneLabel(-1, tinyLib) !== '') throw new Error('sceneLabel -1 must be blank');
    // Out-of-range slot → "(empty)" rather than crashing
    if (!sceneLabel(5, tinyLib).includes('(empty)')) throw new Error('OOB slot label wrong');
    // Populated slot → "NN — name" with zero-padding
    const fakeScene = { meta: { name: 'verse', note: '' } } as unknown as Scene;
    tinyLib.slots[3] = fakeScene;
    if (sceneLabel(3, tinyLib) !== '03 — verse') {
      throw new Error(`sceneLabel format wrong: ${sceneLabel(3, tinyLib)}`);
    }
  }

  // classifyCue distinguishes the three row variants.
  {
    const note: import('../types/scene').Cue = { id: 'n', number: '0', name: '', sceneSlot: -1, skip: false, notes: '' };
    if (classifyCue(note) !== 'note-only') throw new Error('classifyCue note-only failed');
    const skipped = { ...note, skip: true };
    if (classifyCue(skipped) !== 'skipped') throw new Error('classifyCue skipped failed');
    const normal = { ...note, sceneSlot: 0 };
    if (classifyCue(normal) !== 'normal') throw new Error('classifyCue normal failed');
  }

  // renderCueSheetHtml: empty list path → empty placeholder.
  {
    const html = renderCueSheetHtml(
      { cues: [], pointer: -1, lastFired: -1, lastFiredAt: undefined },
      { slots: [], currentSlot: -1 },
      { showName: 'Test Show', generatedAt: '2026-01-01T00:00:00.000Z' }
    );
    if (!html.includes('No cues yet')) throw new Error('empty cue list missing placeholder copy');
    if (html.includes('<tbody>')) throw new Error('empty cue list should not render tbody');
    if (!html.includes('Test Show')) throw new Error('show name missing from header');
  }

  // renderCueSheetHtml: full path with mixed cue states.
  {
    const cuesForSheet: import('../types/scene').Cue[] = [
      { id: 'a', number: '1.0', name: 'Top of show', sceneSlot: 0, skip: false, notes: 'mute house', followMs: 2500, color: 'RD', category: 'VOX' },
      { id: 'b', number: '2.0', name: '<malicious>', sceneSlot: -1, skip: true,  notes: '', category: 'BAND' },
    ];
    const sceneA: Scene = { meta: { name: 'Walk-in', note: '' } } as unknown as Scene;
    const lib: SceneLibrary = { slots: [sceneA], currentSlot: 0 };
    const html = renderCueSheetHtml(
      { cues: cuesForSheet, pointer: 0, lastFired: -1, lastFiredAt: undefined },
      lib,
      { showName: 'Acoustic Set', generatedAt: '2026-01-01T00:00:00.000Z' }
    );
    if (!html.includes('Acoustic Set')) throw new Error('show name missing');
    if (!html.includes('Walk-in')) throw new Error('scene label missing');
    if (!html.includes('VOX')) throw new Error('category pill missing');
    if (!html.includes('SKIP')) throw new Error('skip badge missing');
    if (!html.includes('2.5s')) throw new Error('follow badge missing');
    // Color stripe rendered as inline style on the row's <tr>.
    if (!html.includes('box-shadow: inset 5px 0')) throw new Error('color stripe missing');
    // Strict no-script: the second cue's name was an HTML-injection attempt.
    if (html.includes('<malicious>')) throw new Error('cue name not escaped');
    if (!html.includes('&lt;malicious&gt;')) throw new Error('escaped form missing');
    // Summary block exposes the skipped count.
    if (!html.includes('Skipped:')) throw new Error('summary should mention skipped');
    if (!html.includes('Total follow time')) throw new Error('summary should mention follow total');
  }

  console.log('cuesheet renderer: OK');

  // ---- Show stats ---------------------------------------------------------
  // computeShowStats walks the show log and emits aggregate metrics — cue
  // count, marker count, average / longest gap between cue fires. We pin
  // down the edge cases that the UI can't easily reach:
  //
  //   - Empty log: every count is 0, every nullable field is null. The
  //     panel should render dashes, not "0:00".
  //   - Markers-only log: cuesFired=0 leaves the gap fields null; markers
  //     are counted but don't introduce phantom gaps.
  //   - Single cue fire: lastFireAt = firstFireAt, gap fields null.
  //   - Two+ cues with markers between them: gaps are measured cue-to-cue
  //     and the markers between are invisible to the math.
  //   - Out-of-order entries: gap math sorts by firedAt, so a corrupt /
  //     hand-edited log can't produce negative durations.
  //   - Junk firedAt values are dropped silently (defensive — corrupt
  //     persistence shouldn't crash the renderer).
  //
  // fmtGap is pure formatting; we exercise enough to confirm the unit
  // boundaries (sub-10s decimal, m:ss, h:mm:ss) and the null/zero/em-dash
  // contract that the panel relies on.
  const { computeShowStats, timeSinceLastFire, fmtGap, totalShowDurationMs, cueTimeline } = await import('./showStats');

  // (a) empty log — all counts 0, all timestamps and gaps null.
  {
    const s = computeShowStats({ entries: [], cap: 100 });
    if (s.cuesFired !== 0) throw new Error(`empty cuesFired=${s.cuesFired}`);
    if (s.markersDropped !== 0) throw new Error(`empty markersDropped=${s.markersDropped}`);
    if (s.totalEntries !== 0) throw new Error(`empty totalEntries=${s.totalEntries}`);
    if (s.firstFireAt !== null) throw new Error('empty firstFireAt should be null');
    if (s.lastFireAt !== null) throw new Error('empty lastFireAt should be null');
    if (s.avgGapMs !== null) throw new Error('empty avgGapMs should be null');
    if (s.longestGapMs !== null) throw new Error('empty longestGapMs should be null');
    if (s.longestGapEndedAtId !== null) throw new Error('empty longestGapEndedAtId should be null');
    if (timeSinceLastFire({ entries: [], cap: 100 }, Date.now()) !== null) {
      throw new Error('empty log should have null timeSinceLastFire');
    }
  }

  // (b) markers-only — counts populated, gap fields null.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'm1', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'A' },
        { id: 'm2', firedAt: 2000, showElapsed: 0, kind: 'marker', label: 'B' },
      ],
    };
    const s = computeShowStats(log);
    if (s.cuesFired !== 0) throw new Error(`markers-only cuesFired=${s.cuesFired}`);
    if (s.markersDropped !== 2) throw new Error(`markers-only markersDropped=${s.markersDropped}`);
    if (s.totalEntries !== 2) throw new Error(`markers-only totalEntries=${s.totalEntries}`);
    if (s.firstFireAt !== null) throw new Error('markers-only firstFireAt should be null');
    if (s.lastFireAt !== null) throw new Error('markers-only lastFireAt should be null');
    if (s.avgGapMs !== null) throw new Error('markers-only avgGapMs should be null');
    if (s.longestGapMs !== null) throw new Error('markers-only longestGapMs should be null');
  }

  // (c) single cue fire — first/last equal, gaps still null.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Top' },
      ],
    };
    const s = computeShowStats(log);
    if (s.cuesFired !== 1) throw new Error(`single cuesFired=${s.cuesFired}`);
    if (s.firstFireAt !== 5000) throw new Error(`single firstFireAt=${s.firstFireAt}`);
    if (s.lastFireAt !== 5000) throw new Error(`single lastFireAt=${s.lastFireAt}`);
    if (s.avgGapMs !== null) throw new Error('single fire should leave avg null');
    if (s.longestGapMs !== null) throw new Error('single fire should leave longest null');
    if (s.longestGapEndedAtId !== null) throw new Error('single fire should leave id null');
    if (timeSinceLastFire(log, 7500) !== 2500) {
      throw new Error(`timeSinceLastFire wrong: ${timeSinceLastFire(log, 7500)}`);
    }
    // Clock skew (now < lastFireAt) clamps to 0 rather than going negative.
    if (timeSinceLastFire(log, 4000) !== 0) {
      throw new Error('timeSinceLastFire should clamp to 0 on skew');
    }
  }

  // (d) three cue fires with a marker between them — gaps measured
  // cue-to-cue, marker is invisible to the math.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        { id: 'mk', firedAt: 1500, showElapsed: 0, kind: 'marker', label: 'set break' },
        { id: 'c2', firedAt: 4000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        { id: 'c3', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
      ],
    };
    const s = computeShowStats(log);
    if (s.cuesFired !== 3) throw new Error(`three cuesFired=${s.cuesFired}`);
    if (s.markersDropped !== 1) throw new Error(`three markersDropped=${s.markersDropped}`);
    if (s.totalEntries !== 4) throw new Error(`three totalEntries=${s.totalEntries}`);
    if (s.firstFireAt !== 1000) throw new Error(`three firstFireAt=${s.firstFireAt}`);
    if (s.lastFireAt !== 5000) throw new Error(`three lastFireAt=${s.lastFireAt}`);
    // Gaps: 1000→4000 = 3000, 4000→5000 = 1000. Avg = 2000, max = 3000.
    if (s.avgGapMs !== 2000) throw new Error(`three avgGapMs=${s.avgGapMs}, expected 2000`);
    if (s.longestGapMs !== 3000) throw new Error(`three longestGapMs=${s.longestGapMs}, expected 3000`);
    // Longest gap is the one that ENDED at c2 (firedAt=4000).
    if (s.longestGapEndedAtId !== 'c2') {
      throw new Error(`three longestGapEndedAtId=${s.longestGapEndedAtId}, expected c2`);
    }
  }

  // (e) out-of-order entries — math sorts by firedAt so gaps stay non-negative.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'late', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        { id: 'early', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
      ],
    };
    const s = computeShowStats(log);
    if (s.firstFireAt !== 1000) throw new Error(`out-of-order firstFireAt=${s.firstFireAt}`);
    if (s.lastFireAt !== 5000) throw new Error(`out-of-order lastFireAt=${s.lastFireAt}`);
    if (s.avgGapMs !== 4000) throw new Error(`out-of-order avgGapMs=${s.avgGapMs}`);
    if (s.longestGapMs !== 4000) throw new Error(`out-of-order longestGapMs=${s.longestGapMs}`);
    // Gap ends at the later cue fire (id 'late').
    if (s.longestGapEndedAtId !== 'late') {
      throw new Error(`out-of-order longestGapEndedAtId=${s.longestGapEndedAtId}`);
    }
  }

  // (f) junk firedAt values are dropped silently — corrupt persistence
  // can't crash the math.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'good', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        // NaN firedAt — gets dropped from cuesFired and from gap math.
        { id: 'junk1', firedAt: Number.NaN, showElapsed: 0, kind: 'cue', cueNumber: 'x', label: 'X' },
        // Negative firedAt — also dropped.
        { id: 'junk2', firedAt: -1, showElapsed: 0, kind: 'cue', cueNumber: 'y', label: 'Y' },
        { id: 'good2', firedAt: 3000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
      ],
    };
    const s = computeShowStats(log);
    if (s.cuesFired !== 2) throw new Error(`junk filter cuesFired=${s.cuesFired}, expected 2`);
    if (s.firstFireAt !== 1000) throw new Error(`junk filter firstFireAt=${s.firstFireAt}`);
    if (s.lastFireAt !== 3000) throw new Error(`junk filter lastFireAt=${s.lastFireAt}`);
    if (s.avgGapMs !== 2000) throw new Error(`junk filter avgGapMs=${s.avgGapMs}`);
  }

  // (g) fmtGap unit boundaries — empty/null/zero render as em-dash, sub-10s
  // takes one decimal of seconds, longer rolls into m:ss / h:mm:ss.
  {
    if (fmtGap(null) !== '—') throw new Error(`fmtGap(null)=${fmtGap(null)}`);
    if (fmtGap(undefined) !== '—') throw new Error(`fmtGap(undefined)=${fmtGap(undefined)}`);
    if (fmtGap(0) !== '—') throw new Error(`fmtGap(0)=${fmtGap(0)}`);
    if (fmtGap(-1) !== '—') throw new Error(`fmtGap(-1)=${fmtGap(-1)}`);
    if (fmtGap(Number.NaN) !== '—') throw new Error('fmtGap(NaN) should be em-dash');
    if (fmtGap(500) !== '0.5s') throw new Error(`fmtGap(500)=${fmtGap(500)}`);
    if (fmtGap(3200) !== '3.2s') throw new Error(`fmtGap(3200)=${fmtGap(3200)}`);
    if (fmtGap(9999) !== '10.0s') throw new Error(`fmtGap(9999)=${fmtGap(9999)}`);
    if (fmtGap(62000) !== '1:02') throw new Error(`fmtGap(62000)=${fmtGap(62000)}`);
    if (fmtGap(3_700_000) !== '1:01:40') {
      throw new Error(`fmtGap(3_700_000)=${fmtGap(3_700_000)}`);
    }
  }

  console.log('show stats: OK');

  // ---- Runtime budget (elapsed-vs-target) --------------------------------
  // computeRuntimeBudget powers the AHEAD/ON-TRACK/BEHIND/OVER badge in
  // Show Mode. The math is pure (elapsed + target → status + delta), so we
  // pin the bucket boundaries here. If a future refactor changes the
  // tolerance default or 75%-consumed threshold, these tests will catch it.
  //
  // fmtBudgetDelta is the matching formatter: signed, compact, with a real
  // U+2212 minus for negatives so the badge stays visually balanced.
  const {
    computeRuntimeBudget,
    fmtBudgetDelta,
    RUNTIME_BUDGET_DEFAULT_TOLERANCE_MS,
  } = await import('./showStats');
  const { clampShowTargetMs, SHOW_TARGET_MAX_MS } = await import('../types/scene');

  // (a) Idle — no target set. Status is 'idle', delta=0, fraction=0.
  {
    const b = computeRuntimeBudget(60_000, 0);
    if (b.status !== 'idle') throw new Error(`no-target status=${b.status}`);
    if (b.deltaMs !== 0) throw new Error(`no-target delta=${b.deltaMs}`);
    if (b.fractionElapsed !== 0) {
      throw new Error(`no-target fraction=${b.fractionElapsed}`);
    }
    // Negative target collapses to idle too (clampShowTargetMs would have
    // floored it to 0 before the store stored it; defending in depth).
    const b2 = computeRuntimeBudget(60_000, -1);
    if (b2.status !== 'idle') throw new Error(`negative target status=${b2.status}`);
  }

  // (b) On-track — elapsed within ±tolerance of target.
  {
    const target = 90 * 60_000; // 90 minutes
    // Exactly at target: delta=0, on-track.
    {
      const b = computeRuntimeBudget(target, target);
      if (b.status !== 'on-track') throw new Error(`exact target status=${b.status}`);
      if (b.deltaMs !== 0) throw new Error(`exact target delta=${b.deltaMs}`);
    }
    // Within tolerance under: still on-track.
    {
      const b = computeRuntimeBudget(target - 30_000, target);
      if (b.status !== 'on-track') throw new Error(`under-tolerance status=${b.status}`);
      if (b.deltaMs !== -30_000) throw new Error(`under-tolerance delta=${b.deltaMs}`);
    }
    // At the tolerance boundary (exactly -60s): still on-track (boundary
    // inclusive). Past the boundary should flip out of on-track — see (c)/(d).
    {
      const b = computeRuntimeBudget(target - RUNTIME_BUDGET_DEFAULT_TOLERANCE_MS, target);
      if (b.status !== 'on-track') {
        throw new Error(`tolerance boundary status=${b.status}`);
      }
    }
  }

  // (c) Behind — under target by more than tolerance, BUT past the 75%
  //     consumed mark. Operator is trending to overrun.
  {
    const target = 90 * 60_000;
    // 80 min into a 90 min show with target = 90 → 80/90 = 0.89 > 0.75 and
    // 10 min under target > 60s tolerance ⇒ behind.
    const b = computeRuntimeBudget(80 * 60_000, target);
    if (b.status !== 'behind') throw new Error(`80/90 status=${b.status}`);
    if (b.deltaMs !== -10 * 60_000) throw new Error(`80/90 delta=${b.deltaMs}`);
    if (Math.abs(b.fractionElapsed - 80 / 90) > 1e-6) {
      throw new Error(`80/90 fraction=${b.fractionElapsed}`);
    }
  }

  // (d) Ahead — under target by more than tolerance and under the 75%
  //     consumed mark. Operator is running fast.
  {
    const target = 90 * 60_000;
    // 30 min into a 90 min show: 30/90 = 0.33 < 0.75, and -60 min < -tolerance
    // ⇒ ahead.
    const b = computeRuntimeBudget(30 * 60_000, target);
    if (b.status !== 'ahead') throw new Error(`30/90 status=${b.status}`);
    if (b.deltaMs !== -60 * 60_000) throw new Error(`30/90 delta=${b.deltaMs}`);
  }

  // (e) Over — past target. Always 'over' regardless of how far past.
  {
    const target = 90 * 60_000;
    // 1ms over: still 'over'.
    {
      const b = computeRuntimeBudget(target + 1, target);
      if (b.status !== 'over') throw new Error(`+1ms status=${b.status}`);
      if (b.deltaMs !== 1) throw new Error(`+1ms delta=${b.deltaMs}`);
    }
    // 5 min over.
    {
      const b = computeRuntimeBudget(target + 5 * 60_000, target);
      if (b.status !== 'over') throw new Error(`+5m status=${b.status}`);
      if (b.deltaMs !== 5 * 60_000) throw new Error(`+5m delta=${b.deltaMs}`);
      if (Math.abs(b.fractionElapsed - 95 / 90) > 1e-6) {
        throw new Error(`+5m fraction=${b.fractionElapsed}`);
      }
    }
  }

  // (f) Garbage inputs are normalized — NaN / negative elapsed treated as 0,
  //     non-finite tolerance falls back to the default.
  {
    const b = computeRuntimeBudget(NaN, 90 * 60_000);
    if (b.elapsedMs !== 0) throw new Error(`NaN elapsed leaked: ${b.elapsedMs}`);
    if (b.status !== 'ahead') throw new Error(`NaN-as-0 status=${b.status}`);
  }
  {
    // Custom tolerance: a 5-second tolerance flips a 30s-under from on-track
    // (under default 60s tolerance) to ahead.
    const target = 60 * 60_000;
    const b1 = computeRuntimeBudget(target - 30_000, target);
    if (b1.status !== 'on-track') throw new Error(`30s under default tolerance=${b1.status}`);
    const b2 = computeRuntimeBudget(target - 30_000, target, 5_000);
    if (b2.status === 'on-track') {
      throw new Error('30s under tighter tolerance should NOT be on-track');
    }
  }

  // (g) fmtBudgetDelta — explicit signs, U+2212 minus for negatives,
  //     ±0s for exactly zero, em-dash for non-finite.
  {
    if (fmtBudgetDelta(0) !== '±0s') throw new Error(`zero=${fmtBudgetDelta(0)}`);
    if (fmtBudgetDelta(500) !== '+0.5s') throw new Error(`+500=${fmtBudgetDelta(500)}`);
    if (fmtBudgetDelta(-500) !== '−0.5s') throw new Error(`-500=${fmtBudgetDelta(-500)}`);
    if (fmtBudgetDelta(62_000) !== '+1:02') {
      throw new Error(`+62000=${fmtBudgetDelta(62_000)}`);
    }
    if (fmtBudgetDelta(-62_000) !== '−1:02') {
      throw new Error(`-62000=${fmtBudgetDelta(-62_000)}`);
    }
    if (fmtBudgetDelta(3_700_000) !== '+1:01:40') {
      throw new Error(`+3.7M=${fmtBudgetDelta(3_700_000)}`);
    }
    if (fmtBudgetDelta(-3_700_000) !== '−1:01:40') {
      throw new Error(`-3.7M=${fmtBudgetDelta(-3_700_000)}`);
    }
    if (fmtBudgetDelta(null) !== '—') throw new Error('null should em-dash');
    if (fmtBudgetDelta(undefined) !== '—') throw new Error('undefined should em-dash');
    if (fmtBudgetDelta(Number.NaN) !== '—') throw new Error('NaN should em-dash');
    // Real minus sign — verify the byte explicitly so a future refactor
    // can't quietly downgrade it to an ASCII hyphen.
    if (fmtBudgetDelta(-500).charCodeAt(0) !== 0x2212) {
      throw new Error('negative sign must be U+2212');
    }
  }

  // (h) clampShowTargetMs — bounds enforcement. Garbage / out-of-range
  //     inputs collapse to 0 (no target); above the 24h ceiling clamps down.
  {
    if (clampShowTargetMs(undefined) !== 0) throw new Error('undef should clamp to 0');
    if (clampShowTargetMs(null) !== 0) throw new Error('null should clamp to 0');
    if (clampShowTargetMs(NaN) !== 0) throw new Error('NaN should clamp to 0');
    if (clampShowTargetMs(-1) !== 0) throw new Error('negative should clamp to 0');
    if (clampShowTargetMs('90') !== 0) throw new Error('string should clamp to 0');
    if (clampShowTargetMs(90 * 60_000) !== 90 * 60_000) {
      throw new Error('90min should round-trip');
    }
    if (clampShowTargetMs(SHOW_TARGET_MAX_MS) !== SHOW_TARGET_MAX_MS) {
      throw new Error('exactly-max should round-trip');
    }
    if (clampShowTargetMs(SHOW_TARGET_MAX_MS + 1) !== SHOW_TARGET_MAX_MS) {
      throw new Error('above-max should clamp down');
    }
    // Floors fractional ms — operators dial in minutes, persistence stays
    // integer.
    if (clampShowTargetMs(60_000.7) !== 60_000) {
      throw new Error('fractional ms should floor');
    }
  }

  console.log('runtime budget: OK');

  // ---- Show summary helpers -----------------------------------------------
  // totalShowDurationMs and cueTimeline back the post-show Show Summary
  // modal. They're thin derivatives of the existing show-log fields, but
  // the wiring has subtle invariants worth pinning here:
  //
  //   - Empty / single-fire logs have no measurable duration → null.
  //   - Markers contribute counts but DON'T appear on the cue timeline.
  //   - Two cue fires at the same firedAt collapse to "no duration" (null) —
  //     calling that "0 ms" would mis-imply the show actually ran.
  //   - cueTimeline gap field is null on the first cue, gap-from-previous
  //     for every subsequent cue. Out-of-order entries get sorted by
  //     firedAt so gap math stays non-negative.
  //   - Junk firedAt values (NaN / negative) are filtered out of the
  //     timeline same as they are out of the stats, so a corrupt
  //     persistence load never throws inside the modal renderer.

  // (a) empty log → null duration, empty timeline.
  {
    const empty: ShowLog = { entries: [], cap: 100 };
    if (totalShowDurationMs(empty) !== null) {
      throw new Error('empty log totalShowDurationMs should be null');
    }
    if (cueTimeline(empty).length !== 0) {
      throw new Error('empty log cueTimeline should be []');
    }
  }

  // (b) single cue fire → null duration (zero-span isn't a "duration"),
  //     timeline has one row with gapMs=null.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Top' },
      ],
    };
    if (totalShowDurationMs(log) !== null) {
      throw new Error(`single fire duration=${totalShowDurationMs(log)}, expected null`);
    }
    const t = cueTimeline(log);
    if (t.length !== 1) throw new Error(`single timeline length=${t.length}`);
    if (t[0].gapMs !== null) throw new Error(`single first gap should be null`);
    if (t[0].entry.id !== 'c1') throw new Error(`single timeline wrong entry`);
  }

  // (c) markers-only log → null duration, empty timeline (markers don't
  // get rows on the cue timeline; they live in the markers-list section).
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'm1', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'A' },
        { id: 'm2', firedAt: 2000, showElapsed: 0, kind: 'marker', label: 'B' },
      ],
    };
    if (totalShowDurationMs(log) !== null) {
      throw new Error('markers-only duration should be null');
    }
    if (cueTimeline(log).length !== 0) {
      throw new Error('markers-only timeline should be []');
    }
  }

  // (d) three cue fires with a marker between them → duration = last - first,
  // timeline has 3 rows; first gap null, then gaps measured cue-to-cue
  // (markers invisible to the timeline).
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        { id: 'mk', firedAt: 1500, showElapsed: 0, kind: 'marker', label: 'set break' },
        { id: 'c2', firedAt: 4000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        { id: 'c3', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
      ],
    };
    if (totalShowDurationMs(log) !== 4000) {
      throw new Error(`three duration=${totalShowDurationMs(log)}, expected 4000`);
    }
    const t = cueTimeline(log);
    if (t.length !== 3) throw new Error(`three timeline length=${t.length}, expected 3`);
    if (t[0].gapMs !== null) throw new Error('three first gap should be null');
    if (t[1].gapMs !== 3000) throw new Error(`three gap[1]=${t[1].gapMs}, expected 3000`);
    if (t[2].gapMs !== 1000) throw new Error(`three gap[2]=${t[2].gapMs}, expected 1000`);
    // Order matches firedAt order, not insertion order — first row is c1.
    if (t[0].entry.id !== 'c1') throw new Error(`three first entry=${t[0].entry.id}`);
    if (t[2].entry.id !== 'c3') throw new Error(`three last entry=${t[2].entry.id}`);
  }

  // (e) two cue fires at identical firedAt — duration is null (collapsed
  // span), but the timeline still renders both rows. The second row's gap
  // is 0 (not null) — there IS a gap between them, it just happens to be
  // zero ms wide; null is reserved for "this is the first cue".
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
      ],
    };
    if (totalShowDurationMs(log) !== null) {
      throw new Error('coincident fires duration should be null');
    }
    const t = cueTimeline(log);
    if (t.length !== 2) throw new Error(`coincident timeline length=${t.length}`);
    if (t[0].gapMs !== null) throw new Error('coincident first gap should be null');
    if (t[1].gapMs !== 0) throw new Error(`coincident second gap=${t[1].gapMs}, expected 0`);
  }

  // (f) out-of-order entries — sorted by firedAt before measurement so
  // gaps stay non-negative. This is the same defense computeShowStats
  // applies, replicated here so a corrupt log doesn't render a negative
  // gap value in the modal.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'late', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        { id: 'early', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
      ],
    };
    if (totalShowDurationMs(log) !== 4000) {
      throw new Error(`out-of-order duration=${totalShowDurationMs(log)}`);
    }
    const t = cueTimeline(log);
    if (t[0].entry.id !== 'early') throw new Error('out-of-order first should be early');
    if (t[1].gapMs !== 4000) throw new Error(`out-of-order gap[1]=${t[1].gapMs}`);
  }

  // (g) junk firedAt values are silently filtered from the timeline (same
  // contract as computeShowStats — a corrupt persistence load doesn't
  // crash the renderer with NaN durations).
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'good1', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        { id: 'junk', firedAt: Number.NaN, showElapsed: 0, kind: 'cue', cueNumber: 'x', label: 'X' },
        { id: 'good2', firedAt: 3000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
      ],
    };
    const t = cueTimeline(log);
    if (t.length !== 2) throw new Error(`junk filter timeline length=${t.length}`);
    if (t[0].entry.id !== 'good1' || t[1].entry.id !== 'good2') {
      throw new Error('junk filter dropped wrong entry');
    }
    if (totalShowDurationMs(log) !== 2000) {
      throw new Error(`junk filter duration=${totalShowDurationMs(log)}, expected 2000`);
    }
  }

  console.log('show summary helpers: OK');

  // ---- Pacing chart helpers ----------------------------------------------
  // pacingBars + pacingSummary feed the SVG chart in the Show Summary modal.
  // The math is small but easy to get wrong (off-by-one on the first cue,
  // ties on longest-bar selection, median for even-length series), so it's
  // worth pinning down here. All the cases below pair a hand-computed
  // expected value with the function output — same shape as the
  // cueTimeline tests above.
  const { pacingBars, pacingSummary } = await import('./showStats');

  // (a) empty / single-cue logs → no bars, no summary
  {
    const empty: ShowLog = { cap: 100, entries: [] };
    if (pacingBars(empty).length !== 0) throw new Error('pacingBars empty != []');
    if (pacingSummary([]) !== null) throw new Error('pacingSummary([]) != null');

    const single: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
      ],
    };
    if (pacingBars(single).length !== 0) {
      throw new Error('single-fire pacingBars should be empty (no inbound gap)');
    }
  }

  // (b) two-cue log → exactly one bar, summary trivially min=max=median
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        { id: 'b', firedAt: 4500, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
      ],
    };
    const bars = pacingBars(log);
    if (bars.length !== 1) throw new Error(`two-cue bars=${bars.length}, expected 1`);
    if (bars[0].id !== 'b') throw new Error(`two-cue bar id=${bars[0].id}, expected b`);
    if (bars[0].gapMs !== 3500) throw new Error(`two-cue gap=${bars[0].gapMs}`);
    if (!bars[0].isLongest) throw new Error('two-cue single bar should be flagged longest');
    const sum = pacingSummary(bars)!;
    if (sum.minGapMs !== 3500 || sum.maxGapMs !== 3500 || sum.medianGapMs !== 3500) {
      throw new Error(`two-cue summary wrong: ${JSON.stringify(sum)}`);
    }
    if (sum.count !== 1) throw new Error(`two-cue summary count=${sum.count}`);
  }

  // (c) markers between cue fires are invisible to the bar walk — the gap
  // measured is cue-to-cue, matching cueTimeline's contract.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        { id: 'mk', firedAt: 1500, showElapsed: 0, kind: 'marker', label: 'set break' },
        { id: 'c2', firedAt: 4000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        { id: 'c3', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
      ],
    };
    const bars = pacingBars(log);
    if (bars.length !== 2) throw new Error(`marker-skip bars=${bars.length}, expected 2`);
    if (bars[0].gapMs !== 3000) throw new Error(`marker-skip first bar=${bars[0].gapMs}`);
    if (bars[1].gapMs !== 1000) throw new Error(`marker-skip second bar=${bars[1].gapMs}`);
    // Longest is the c1→c2 gap (3000ms), so bar[0] (which represents the
    // *inbound* gap to c2) carries the flag.
    if (!bars[0].isLongest) throw new Error('marker-skip longest should be first bar');
    if (bars[1].isLongest) throw new Error('marker-skip second bar should not be longest');
  }

  // (d) median (lower-middle pick) for even-length series. Gaps of
  // 1000, 2000, 3000, 4000 → sorted = [1000, 2000, 3000, 4000];
  // floor((4-1)/2) = 1 → median = 2000. (Not 2500 — we do NOT average.)
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        { id: 'c2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        { id: 'c3', firedAt: 3000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
        { id: 'c4', firedAt: 6000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D' },
        { id: 'c5', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'E' },
      ],
    };
    const bars = pacingBars(log);
    if (bars.length !== 4) throw new Error(`even-len bars=${bars.length}`);
    const sum = pacingSummary(bars)!;
    if (sum.minGapMs !== 1000) throw new Error(`even-len min=${sum.minGapMs}`);
    if (sum.maxGapMs !== 4000) throw new Error(`even-len max=${sum.maxGapMs}`);
    if (sum.medianGapMs !== 2000) throw new Error(`even-len median=${sum.medianGapMs}`);
    // Longest is the c4→c5 gap (4000ms), which is the inbound gap to c5.
    // Bar series omits c1 (no inbound gap), so bar[3] is the c5 bar.
    if (!bars[3].isLongest) throw new Error('even-len last bar should be longest');
    if (bars.filter((b) => b.isLongest).length !== 1) {
      throw new Error('exactly one bar should be flagged longest');
    }
  }

  // (e) ties on the longest-gap value — the *first occurrence* wins,
  // matching computeShowStats' first-seen semantics. Two equal gaps:
  // c1→c2 = 5000ms and c3→c4 = 5000ms. The earlier one (bar 0) is flagged.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        { id: 'c2', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        { id: 'c3', firedAt: 6000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
        { id: 'c4', firedAt: 11000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D' },
      ],
    };
    const bars = pacingBars(log);
    if (bars.length !== 3) throw new Error(`tie bars=${bars.length}`);
    // c2's inbound gap (bar 0) and c4's inbound gap (bar 2) both = 5000.
    // The earlier bar wins.
    if (!bars[0].isLongest) throw new Error('tie should flag the earlier bar');
    if (bars[2].isLongest) throw new Error('tie should NOT flag the later bar');
  }

  // (f) cueNumber + label propagate from the source log entry — the chart
  // tooltips depend on this, and a regression that drops one would silently
  // produce blank tooltips (no test failure if we only checked gapMs).
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Top' },
        { id: 'c2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.5', label: 'Verse' },
      ],
    };
    const bars = pacingBars(log);
    if (bars[0].cueNumber !== '2.5') throw new Error(`cueNumber drop: ${bars[0].cueNumber}`);
    if (bars[0].label !== 'Verse') throw new Error(`label drop: ${bars[0].label}`);
  }

  // (g) cueCategory propagates onto the bar for chart coloring + legend
  // grouping. Untagged entries collapse to undefined; whitespace-only tags
  // do too (matching sectionStats' bucket-key normalization). The
  // first-cue entry's category is irrelevant — it's omitted from bars
  // because there's no inbound gap to plot.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Top', cueCategory: 'VOX' },
        { id: 'c2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: 'VOX' },
        { id: 'c3', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },        // untagged
        { id: 'c4', firedAt: 3000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D', cueCategory: '   ' }, // whitespace
        { id: 'c5', firedAt: 4000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'E', cueCategory: ' BAND ' }, // padded
      ],
    };
    const bars = pacingBars(log);
    if (bars.length !== 4) throw new Error(`category bars=${bars.length}`);
    if (bars[0].cueCategory !== 'VOX') throw new Error(`bar[0] cat=${bars[0].cueCategory}`);
    if (bars[1].cueCategory !== undefined) {
      throw new Error(`bar[1] (untagged) cat=${bars[1].cueCategory}, expected undefined`);
    }
    if (bars[2].cueCategory !== undefined) {
      throw new Error(`bar[2] (whitespace) cat=${bars[2].cueCategory}, expected undefined`);
    }
    if (bars[3].cueCategory !== 'BAND') {
      throw new Error(`bar[3] (padded) cat="${bars[3].cueCategory}", expected "BAND"`);
    }
  }

  console.log('pacing chart helpers: OK');

  // ---- Section coloring + legend ----------------------------------------
  // sectionColor + pacingLegend power the bar fills + chip row in the
  // pacing chart. The palette is intentionally fixed-size (10 hues) and
  // FNV-1a hashed, so the math here pins both the determinism contract
  // (same name → same color, every run) and the legend's grouping +
  // ordering invariants.
  const { sectionColor, pacingLegend, SECTION_COLOR_NEUTRAL, SECTION_PALETTE, UNSECTIONED_BUCKET: UNSEC2 } =
    await import('./showStats');

  // (a) Determinism — same input always returns the same color across calls.
  {
    const c1 = sectionColor('VOX');
    const c2 = sectionColor('VOX');
    if (c1 !== c2) throw new Error(`sectionColor not deterministic: ${c1} vs ${c2}`);
    if (!SECTION_PALETTE.includes(c1)) {
      throw new Error(`sectionColor("VOX")=${c1} not in palette`);
    }
  }

  // (b) Whitespace normalization — " VOX " and "VOX" must hash to the
  //     same color, otherwise the chart and the breakdown table would
  //     show the same section in different hues.
  {
    if (sectionColor(' VOX ') !== sectionColor('VOX')) {
      throw new Error('sectionColor should trim before hashing');
    }
  }

  // (c) Catch-all neutrals: empty / null / undefined / whitespace / the
  //     sentinel bucket all return SECTION_COLOR_NEUTRAL.
  {
    const cases: (string | null | undefined)[] = ['', '   ', null, undefined, UNSEC2];
    for (const v of cases) {
      const got = sectionColor(v as any);
      if (got !== SECTION_COLOR_NEUTRAL) {
        throw new Error(`sectionColor(${JSON.stringify(v)})=${got}, expected NEUTRAL`);
      }
    }
  }

  // (d) Two distinct names should *typically* map to different palette
  //     slots — collisions are possible (10-hue palette) so we don't assert
  //     they're always different, but we do assert that we get back an
  //     entry from the palette in both cases. Pin a few well-known names
  //     for visible regression coverage.
  {
    const names = ['VOX', 'BAND', 'FX', 'INTERLUDE', 'OUTRO'];
    for (const n of names) {
      const c = sectionColor(n);
      if (!SECTION_PALETTE.includes(c)) {
        throw new Error(`sectionColor("${n}")=${c} not in palette`);
      }
    }
  }

  // (e) pacingLegend — empty bars / single-cue logs return [].
  {
    if (pacingLegend([]).length !== 0) throw new Error('pacingLegend([]) should be empty');
  }

  // (f) pacingLegend — order is first-occurrence in playback. A show with
  //     VOX, BAND, VOX returns [VOX, BAND] (NOT [BAND, VOX]).
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A', cueCategory: 'VOX' },
        { id: 'c2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: 'VOX' },
        { id: 'c3', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C', cueCategory: 'BAND' },
        { id: 'c4', firedAt: 3000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D', cueCategory: 'VOX' },
      ],
    };
    const bars = pacingBars(log);
    const legend = pacingLegend(bars);
    if (legend.length !== 2) throw new Error(`legend length=${legend.length}, expected 2`);
    if (legend[0].name !== 'VOX') throw new Error(`legend[0].name=${legend[0].name}, expected VOX`);
    if (legend[1].name !== 'BAND') throw new Error(`legend[1].name=${legend[1].name}, expected BAND`);
    // VOX appeared on bars 0 and 2 → count 2; BAND once → count 1.
    if (legend[0].count !== 2) throw new Error(`legend[0].count=${legend[0].count}, expected 2`);
    if (legend[1].count !== 1) throw new Error(`legend[1].count=${legend[1].count}, expected 1`);
    // Color must equal sectionColor(name) — this is the "chip matches bar"
    // contract that the modal relies on.
    if (legend[0].color !== sectionColor('VOX')) throw new Error('legend[0] color mismatch');
    if (legend[1].color !== sectionColor('BAND')) throw new Error('legend[1] color mismatch');
    if (legend[0].unsectioned || legend[1].unsectioned) {
      throw new Error('tagged sections should have unsectioned=false');
    }
  }

  // (g) pacingLegend — when every bar is untagged, legend collapses to []
  //     (a single neutral chip would just be visual noise). Bars still
  //     exist; only the legend hides.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        { id: 'c2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        { id: 'c3', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
      ],
    };
    const bars = pacingBars(log);
    if (bars.length !== 2) throw new Error(`untagged bars=${bars.length}`);
    if (pacingLegend(bars).length !== 0) {
      throw new Error('all-untagged legend should be []');
    }
  }

  // (h) pacingLegend — mixed tagged + untagged shows DO emit the
  //     "(unsectioned)" bucket alongside named sections. The unsectioned
  //     row is flagged so the UI can italicize it, and its color is the
  //     neutral gray.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A', cueCategory: 'VOX' },
        { id: 'c2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },        // untagged
        { id: 'c3', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C', cueCategory: 'VOX' },
      ],
    };
    const bars = pacingBars(log);
    const legend = pacingLegend(bars);
    if (legend.length !== 2) throw new Error(`mixed legend length=${legend.length}`);
    // Each bar carries the *destination* cue's category — bar[0] is the
    // c1→c2 gap so its category is c2's (untagged), bar[1] is the c2→c3
    // gap so its category is c3's ("VOX"). First-occurrence ordering
    // therefore lands "(unsectioned)" before "VOX".
    if (legend[0].name !== UNSEC2) {
      throw new Error(`mixed[0].name=${legend[0].name}, expected UNSECTIONED`);
    }
    if (!legend[0].unsectioned) {
      throw new Error('mixed[0].unsectioned should be true');
    }
    if (legend[0].color !== SECTION_COLOR_NEUTRAL) {
      throw new Error(`mixed[0].color=${legend[0].color}, expected NEUTRAL`);
    }
    if (legend[1].name !== 'VOX') {
      throw new Error(`mixed[1].name=${legend[1].name}, expected VOX`);
    }
    if (legend[1].unsectioned) {
      throw new Error('mixed[1].unsectioned should be false');
    }
    if (legend[1].color !== sectionColor('VOX')) {
      throw new Error('mixed[1] color mismatch');
    }
  }

  console.log('section coloring + legend: OK');

  // ---------------------------------------------------------------------------
  // Section breakdown — sectionStats and the cueCategory snapshot path.
  //
  // The breakdown groups cue fires by their `cueCategory` snapshot (captured
  // on the show-log entry at fire time). We exercise:
  //   - Empty log / log with only markers → empty section list.
  //   - Mixed tagged + untagged cues → tagged sections + an "(unsectioned)"
  //     bucket; section order matches first-fire order.
  //   - Per-section gap math is intra-section: a non-VOX cue fired between
  //     two VOX cues must NOT split the VOX section's gap.
  //   - Single-fire section: runtime=0, gaps null.
  //   - Junk firedAt entries are filtered out.
  //   - Persistence + CSV round-trip preserve cueCategory (sentinel for the
  //     section breakdown's snapshot field — adding a field to ShowLogEntry
  //     without round-tripping it would silently lose data on reload).
  //   - The store's fireCue snapshots cue.category onto the resulting log
  //     entry. The OFF / empty-string normalization in updateCue means
  //     untagged cues should produce log entries WITHOUT a cueCategory key.
  // ---------------------------------------------------------------------------
  const { sectionStats, UNSECTIONED_BUCKET } = await import('./showStats');

  // (a) empty log + markers-only log → empty result
  {
    const empty: ShowLog = { entries: [], cap: 100 };
    if (sectionStats(empty).length !== 0) {
      throw new Error('empty log must produce empty section list');
    }
    const onlyMarkers: ShowLog = {
      cap: 100,
      entries: [
        { id: 'm1', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'set break' },
        { id: 'm2', firedAt: 2000, showElapsed: 0, kind: 'marker', label: 'encore' },
      ],
    };
    if (sectionStats(onlyMarkers).length !== 0) {
      throw new Error('markers-only log must not produce sections');
    }
  }

  // (b) mixed tagged + untagged cues — section order = first-fire order
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        // BAND first at t=0, then VOX at t=2000, then untagged at t=5000.
        { id: 'b1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Band 1', cueCategory: 'BAND' },
        { id: 'v1', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'Vox 1', cueCategory: 'VOX' },
        // Marker — must be ignored entirely by the breakdown.
        { id: 'mk', firedAt: 3000, showElapsed: 0, kind: 'marker', label: 'tech check' },
        { id: 'b2', firedAt: 4000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'Band 2', cueCategory: 'BAND' },
        { id: 'u1', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'Bumper' },
        { id: 'v2', firedAt: 8000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'Vox 2', cueCategory: 'VOX' },
      ],
    };
    const sections = sectionStats(log);
    // Expect: BAND (first-fire t=0), VOX (first-fire t=2000), unsectioned (t=5000).
    if (sections.length !== 3) {
      throw new Error(`expected 3 sections, got ${sections.length}`);
    }
    if (sections[0].name !== 'BAND') throw new Error(`section[0]=${sections[0].name}`);
    if (sections[1].name !== 'VOX') throw new Error(`section[1]=${sections[1].name}`);
    if (sections[2].name !== UNSECTIONED_BUCKET) {
      throw new Error(`section[2]=${sections[2].name}`);
    }
    if (!sections[2].unsectioned) {
      throw new Error('unsectioned bucket should set unsectioned=true');
    }

    // BAND: 2 fires at t=0 and t=4000 — runtime 4000, gap 4000 (avg=longest).
    const band = sections[0];
    if (band.cuesFired !== 2) throw new Error(`BAND fires=${band.cuesFired}`);
    if (band.runtimeMs !== 4000) throw new Error(`BAND runtime=${band.runtimeMs}`);
    if (band.avgGapMs !== 4000) throw new Error(`BAND avg=${band.avgGapMs}`);
    if (band.longestGapMs !== 4000) throw new Error(`BAND longest=${band.longestGapMs}`);

    // VOX: 2 fires at t=2000 and t=8000 — gap is 6000, NOT split by the
    // intervening BAND fire at t=4000. This is the core invariant of the
    // breakdown: per-section gap math ignores other-section traffic.
    const vox = sections[1];
    if (vox.avgGapMs !== 6000) {
      throw new Error(`VOX gap should ignore cross-section fires: ${vox.avgGapMs}`);
    }
    if (vox.runtimeMs !== 6000) throw new Error(`VOX runtime=${vox.runtimeMs}`);

    // Unsectioned: 1 fire — runtime 0, gaps null.
    const un = sections[2];
    if (un.cuesFired !== 1) throw new Error(`unsectioned fires=${un.cuesFired}`);
    if (un.runtimeMs !== 0) throw new Error(`unsectioned single-fire runtime=${un.runtimeMs}`);
    if (un.avgGapMs !== null) throw new Error('single-fire avgGap should be null');
    if (un.longestGapMs !== null) throw new Error('single-fire longestGap should be null');
  }

  // (c) only one section (everything tagged the same) — single row, ratios match
  // computeShowStats. The UI uses the count >= 2 to decide whether to render.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A', cueCategory: 'VOX' },
        { id: 'c2', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: 'VOX' },
        { id: 'c3', firedAt: 7000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C', cueCategory: 'VOX' },
      ],
    };
    const sections = sectionStats(log);
    if (sections.length !== 1) throw new Error(`one-section logs collapse to 1, got ${sections.length}`);
    const vox = sections[0];
    if (vox.cuesFired !== 3) throw new Error(`single-section fires=${vox.cuesFired}`);
    if (vox.runtimeMs !== 7000) throw new Error(`single-section runtime=${vox.runtimeMs}`);
    // Gaps: 5000, 2000 → avg 3500, longest 5000.
    if (vox.avgGapMs !== 3500) throw new Error(`single-section avg=${vox.avgGapMs}`);
    if (vox.longestGapMs !== 5000) throw new Error(`single-section longest=${vox.longestGapMs}`);
  }

  // (d) junk firedAt entries are filtered out — a hand-edited blob can plausibly
  // contain NaN / negative timestamps; sectionStats must not crash or pollute.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A', cueCategory: 'X' },
        { id: 'c2', firedAt: NaN as unknown as number, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: 'X' },
        { id: 'c3', firedAt: -100, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C', cueCategory: 'X' },
        { id: 'c4', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D', cueCategory: 'X' },
      ],
    };
    const sections = sectionStats(log);
    if (sections.length !== 1) throw new Error(`junk filter: sections=${sections.length}`);
    if (sections[0].cuesFired !== 2) throw new Error(`junk filter: fires=${sections[0].cuesFired}`);
  }

  // (e) whitespace / case sensitivity — "VOX" and " VOX " should currently
  // be treated as DIFFERENT categories at the type level (we trim only the
  // empty→unsectioned coercion). But the trim during snapshot at fireCue
  // means " VOX " gets normalized to "VOX" before it hits the log. Here we
  // directly test the helper: padded categories aren't merged.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A', cueCategory: 'VOX' },
        { id: 'c2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: 'VOX' },
      ],
    };
    const sections = sectionStats(log);
    if (sections.length !== 1) throw new Error('exact-match cats should merge');

    // Case differs — kept separate so an operator who intentionally
    // distinguishes "vox" and "VOX" can do so.
    const log2: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A', cueCategory: 'VOX' },
        { id: 'c2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: 'vox' },
      ],
    };
    const sections2 = sectionStats(log2);
    if (sections2.length !== 2) throw new Error(`case-sensitive: sections=${sections2.length}`);
  }

  // (f) Empty / whitespace-only cueCategory collapses into the unsectioned
  // bucket alongside undefined. Defensively covers a hand-edited persisted
  // entry with `cueCategory: ""` or `"   "`.
  {
    const log: ShowLog = {
      cap: 100,
      entries: [
        { id: 'c1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        { id: 'c2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: '' },
        { id: 'c3', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C', cueCategory: '   ' },
      ],
    };
    const sections = sectionStats(log);
    if (sections.length !== 1) {
      throw new Error(`empty/whitespace cats should collapse, got ${sections.length}`);
    }
    if (!sections[0].unsectioned) throw new Error('collapsed bucket missing unsectioned flag');
    if (sections[0].cuesFired !== 3) {
      throw new Error(`collapsed fires=${sections[0].cuesFired}`);
    }
  }

  console.log('section breakdown (sectionStats): OK');

  // ---------------------------------------------------------------------------
  // cueCategory snapshot — store.fireCue + persistence + CSV round-trip.
  //
  // We exercise the live store: tag a cue with a category, fire it, and
  // confirm the resulting log entry carries the snapshot. Then we round-trip
  // the log through JSON via formatShowLogCsv to confirm CSV export includes
  // the new column. The persistence layer is exercised separately via the
  // raw shape (we don't import persistence.ts directly to avoid a localStorage
  // dependency in node).
  // ---------------------------------------------------------------------------
  {
    // Reset to a clean fixture.
    useStore.setState({
      cueList: { cues: [], pointer: -1, lastFired: -1, lastFiredAt: undefined },
      showClock: emptyShowClock(),
      showLog: emptyLog(),
    });
    const cid1 = useStore.getState().addCue({
      name: 'Vox cue',
      sceneSlot: -1,
      category: 'VOX',
    });
    const cid2 = useStore.getState().addCue({
      name: 'Untagged cue',
      sceneSlot: -1,
    });
    const cid3 = useStore.getState().addCue({
      name: 'Padded cue',
      sceneSlot: -1,
      category: '  BAND  ',
    });
    if (!cid1 || !cid2 || !cid3) throw new Error('cue setup');

    // Fire each one. The post-update log should carry the snapshotted
    // category for VOX and BAND (trimmed) and have NO cueCategory key at all
    // for the untagged cue.
    useStore.getState().fireCue(0);
    useStore.getState().fireCue(1);
    useStore.getState().fireCue(2);
    const entries = useStore.getState().showLog.entries;
    if (entries.length !== 3) throw new Error(`expected 3 entries, got ${entries.length}`);
    if (entries[0].cueCategory !== 'VOX') {
      throw new Error(`fireCue should snapshot VOX, got ${entries[0].cueCategory}`);
    }
    if ('cueCategory' in entries[1] && entries[1].cueCategory !== undefined) {
      throw new Error('untagged cue must not carry cueCategory key');
    }
    if (entries[2].cueCategory !== 'BAND') {
      throw new Error(`fireCue should trim BAND padding, got "${entries[2].cueCategory}"`);
    }

    // CSV export includes a cueCategory column followed by the v1.15
    // gapFromPrevMs column. None of the labels here contain commas/quotes,
    // so a plain comma-split is unambiguous. Column indices: 0=index,
    // 1=kind, 2=cueNumber, 3=label, 4=sceneSlot, 5=firedAt, 6=showElapsedMs,
    // 7=note, 8=cueCategory, 9=gapFromPrevMs.
    const csv = fmtCsv(useStore.getState().showLog);
    const lines = csv.split('\n');
    if (!lines[0].endsWith(',gapFromPrevMs')) {
      throw new Error(`CSV header missing gapFromPrevMs: ${lines[0]}`);
    }
    if (!lines[0].includes(',cueCategory,')) {
      throw new Error(`CSV header missing cueCategory column: ${lines[0]}`);
    }
    const cells1 = lines[1].split(',');
    if (cells1[8] !== 'VOX') {
      throw new Error(`CSV row 1 cueCategory should be VOX: ${lines[1]}`);
    }
    // First cue fired in the show → gap column is blank.
    if (cells1[9] !== '') {
      throw new Error(`CSV row 1 gap should be blank (first cue): ${lines[1]}`);
    }
    const cells2 = lines[2].split(',');
    // Untagged → empty cueCategory cell.
    if (cells2[8] !== '') {
      throw new Error(`CSV row 2 cueCategory should be blank: ${lines[2]}`);
    }
    // Cue 2's gap is the wall-clock delta from cue 1's fire — these fire
    // back-to-back via sequential store calls, so the gap is some
    // non-negative integer (test deterministically: parse + check).
    const gap2 = Number(cells2[9]);
    if (!Number.isFinite(gap2) || gap2 < 0) {
      throw new Error(`CSV row 2 gap malformed: "${cells2[9]}"`);
    }
    const cells3 = lines[3].split(',');
    if (cells3[8] !== 'BAND') {
      throw new Error(`CSV row 3 cueCategory should be BAND: ${lines[3]}`);
    }
    const gap3 = Number(cells3[9]);
    if (!Number.isFinite(gap3) || gap3 < 0) {
      throw new Error(`CSV row 3 gap malformed: "${cells3[9]}"`);
    }

    // Now run the snapshotted log through sectionStats — should produce the
    // same shape as the synthesized cases above.
    const sections = sectionStats(useStore.getState().showLog);
    if (sections.length !== 3) {
      throw new Error(`live-store sections=${sections.length}`);
    }
    // First-fire order: VOX (idx 0), unsectioned (idx 1), BAND (idx 2).
    if (sections[0].name !== 'VOX' || sections[1].name !== UNSECTIONED_BUCKET || sections[2].name !== 'BAND') {
      throw new Error(`live-store section order wrong: ${sections.map((s) => s.name).join(',')}`);
    }

    // JSON round-trip preserves cueCategory (the persistence layer's
    // contract — we can't import the localStorage code in node, so we
    // mirror its shape inline).
    const blob = JSON.stringify({ showLog: useStore.getState().showLog });
    const reparsed = JSON.parse(blob) as { showLog: ShowLog };
    if (reparsed.showLog.entries[0].cueCategory !== 'VOX') {
      throw new Error('JSON round-trip dropped VOX cueCategory');
    }
    if (reparsed.showLog.entries[2].cueCategory !== 'BAND') {
      throw new Error('JSON round-trip dropped BAND cueCategory');
    }
  }

  console.log('cueCategory snapshot + CSV column: OK');

  // ---------------------------------------------------------------------------
  // formatSectionStatsCsv — per-section pacing breakdown CSV (v1.16).
  //
  // The Show Summary modal already renders a section breakdown table; this
  // pure helper produces a spreadsheet-friendly mirror of the same data plus
  // a `runtimeFraction` column that's awkward to compute in a spreadsheet
  // from the per-cue log. Pin the invariants so a future refactor can't
  // silently break the file shape downstream pipelines depend on.
  //
  // Cases covered:
  //   1. Empty log → header-only output (one row, ends with newline).
  //   2. Single section → exactly one body row, fraction = 1.0 when that
  //      section spans the whole show.
  //   3. Multi-section → rows in first-fire order, fractions in [0,1].
  //   4. Unsectioned bucket label is preserved verbatim ("(unsectioned)")
  //      so spreadsheet pivots have a stable string to group on.
  //   5. CSV escaping kicks in for section names with commas / quotes.
  //   6. Single-fire section emits blank avg/longest gap cells (rather than
  //      synthetic zeros) so spreadsheet AVG() over the column isn't dragged
  //      toward zero by no-gap-data rows.
  // ---------------------------------------------------------------------------
  const { formatSectionStatsCsv } = await import('./showStats');

  // 1) Empty log → header only.
  {
    const out = formatSectionStatsCsv(emptyLog());
    const lines = out.split('\n');
    if (lines.length !== 2) {
      throw new Error(`empty section CSV: expected 2 lines (header + trailing newline), got ${lines.length}`);
    }
    if (!lines[0].startsWith('index,section,cuesFired,runtimeMs,runtimeFraction,')) {
      throw new Error(`empty section CSV header wrong: ${lines[0]}`);
    }
    // v1.16 originally pinned ',firstFireAt' as the rightmost column; v1.28
    // appended ',medianGapMs'; v1.29 appended ',shortestGapMs'; v1.33 appended
    // ',stdDevGapMs,coefficientOfVariation' on the right edge (append-only
    // column-order commitment). Verify each historical column is still
    // present in the header — relaxed-from-`endsWith` so future appends don't
    // break this regression test, the same way v1.28's `medianGapMs` test was
    // relaxed when v1.29 appended `shortestGapMs`.
    if (!lines[0].includes(',firstFireAt,')) {
      throw new Error(`empty section CSV header missing firstFireAt: ${lines[0]}`);
    }
    if (!lines[0].includes(',medianGapMs,')) {
      throw new Error(`empty section CSV header missing medianGapMs (v1.28): ${lines[0]}`);
    }
    if (!lines[0].includes(',shortestGapMs')) {
      throw new Error(`empty section CSV header missing shortestGapMs (v1.29): ${lines[0]}`);
    }
    if (lines[1] !== '') {
      throw new Error(`empty section CSV should have trailing newline: ${JSON.stringify(lines[1])}`);
    }
  }

  // 2) Single section spanning the whole show → one row, fraction = 1.0.
  {
    const log: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A', cueCategory: 'VOX' },
        { id: 'b', firedAt: 60_000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: 'VOX' },
      ],
    };
    const out = formatSectionStatsCsv(log);
    const lines = out.split('\n').filter((l) => l.length > 0);
    if (lines.length !== 2) throw new Error(`single-section CSV: expected header+1 row, got ${lines.length}`);
    const cells = lines[1].split(',');
    if (cells[1] !== 'VOX') throw new Error(`single-section name wrong: ${lines[1]}`);
    if (cells[2] !== '2') throw new Error(`single-section cuesFired wrong: ${lines[1]}`);
    if (cells[3] !== '60000') throw new Error(`single-section runtimeMs wrong: ${lines[1]}`);
    // Fraction should be 1.0 — one section spans the whole show. Allow for
    // either "1.000000" or "1" depending on toFixed.
    const frac = Number(cells[4]);
    if (!Number.isFinite(frac) || Math.abs(frac - 1.0) > 1e-6) {
      throw new Error(`single-section fraction expected 1.0, got ${cells[4]}`);
    }
    // First fire ISO must parse back to the same epoch ms.
    const fireAtMs = new Date(cells[7]).getTime();
    if (fireAtMs !== 0) throw new Error(`single-section firstFireAt round-trip failed: ${cells[7]}`);
  }

  // 3) Multi-section → first-fire order, sum of fractions ≤ 1.0 (cross-
  //    section "filler" gaps are part of the show but not part of any single
  //    section's runtime, so the sum is typically less than 1).
  {
    const log: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        { id: 'a', firedAt: 0,       showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A', cueCategory: 'VOX' },
        { id: 'b', firedAt: 30_000,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: 'VOX' },
        { id: 'c', firedAt: 90_000,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C', cueCategory: 'BAND' },
        { id: 'd', firedAt: 120_000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D', cueCategory: 'BAND' },
      ],
    };
    const out = formatSectionStatsCsv(log);
    const lines = out.split('\n').filter((l) => l.length > 0);
    if (lines.length !== 3) throw new Error(`multi-section CSV: expected header+2 rows, got ${lines.length}`);
    const r1 = lines[1].split(',');
    const r2 = lines[2].split(',');
    if (r1[1] !== 'VOX') throw new Error(`multi-section first row wrong: ${lines[1]}`);
    if (r2[1] !== 'BAND') throw new Error(`multi-section second row wrong: ${lines[2]}`);
    const f1 = Number(r1[4]);
    const f2 = Number(r2[4]);
    if (!Number.isFinite(f1) || !Number.isFinite(f2)) {
      throw new Error(`multi-section fractions must parse: ${r1[4]} ${r2[4]}`);
    }
    if (f1 < 0 || f1 > 1 || f2 < 0 || f2 > 1) {
      throw new Error(`multi-section fractions out of [0,1]: ${f1} ${f2}`);
    }
    // VOX runs 0..30k = 30s of 120s → 0.25; BAND runs 90k..120k = 30s → 0.25.
    // Cross-section gap (30k..90k) is filler, so fractions sum to 0.5, not 1.0.
    if (Math.abs(f1 - 0.25) > 1e-3) throw new Error(`VOX fraction expected ~0.25, got ${f1}`);
    if (Math.abs(f2 - 0.25) > 1e-3) throw new Error(`BAND fraction expected ~0.25, got ${f2}`);
  }

  // 4) Unsectioned bucket label is preserved verbatim and matches the
  //    sentinel exported from showStats so spreadsheet pivots can group on
  //    a stable string. We deliberately compare against the import to catch
  //    any future relabel — both this and the modal share the same constant.
  {
    const log: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' /* no category */ },
        { id: 'b', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' /* no category */ },
      ],
    };
    const out = formatSectionStatsCsv(log);
    const lines = out.split('\n').filter((l) => l.length > 0);
    if (lines.length !== 2) throw new Error(`unsectioned CSV: expected 2 lines, got ${lines.length}`);
    // The sentinel contains parens — these are not RFC-4180-special, so it
    // emits unquoted. Compare directly against the constant.
    if (!lines[1].includes(`,${UNSECTIONED_BUCKET},`)) {
      throw new Error(`unsectioned bucket label missing in CSV row: ${lines[1]}`);
    }
  }

  // 5) Section names with commas / quotes get RFC-4180 quoted and escaped
  //    so a hand-typed " VOX, BAND " section name can't break the row.
  {
    const log: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A', cueCategory: 'A,B' },
        { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: 'A,B' },
        { id: 'c', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C', cueCategory: 'has "quote"' },
      ],
    };
    const out = formatSectionStatsCsv(log);
    // The "A,B" name should land quoted; the "has "quote"" name should land
    // quoted with the inner double-quote doubled per RFC 4180.
    if (!out.includes('"A,B"')) throw new Error(`comma-bearing section name not quoted: ${out}`);
    if (!out.includes('"has ""quote"""')) {
      throw new Error(`quote-bearing section name not properly escaped: ${out}`);
    }
  }

  // 6) Single-fire section → blank gap cells (not synthetic zeros).
  {
    const log: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        { id: 'a', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A', cueCategory: 'SOLO' },
        { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: 'BAND' },
        { id: 'c', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C', cueCategory: 'BAND' },
      ],
    };
    const out = formatSectionStatsCsv(log);
    const lines = out.split('\n').filter((l) => l.length > 0);
    // SOLO row: avg / longest gap should both be empty cells (single fire).
    const soloLine = lines.find((l) => l.includes(',SOLO,'));
    if (!soloLine) throw new Error('SOLO row missing from single-fire CSV');
    const cells = soloLine.split(',');
    // index, section, cuesFired, runtimeMs, runtimeFraction, avgGapMs,
    // longestGapMs, firstFireAt, medianGapMs, shortestGapMs
    if (cells[5] !== '') throw new Error(`single-fire avgGapMs should be blank, got "${cells[5]}"`);
    if (cells[6] !== '') throw new Error(`single-fire longestGapMs should be blank, got "${cells[6]}"`);
    // v1.28: median follows the same blank-rather-than-zero rule as avg/longest.
    if (cells[8] !== '') throw new Error(`single-fire medianGapMs should be blank, got "${cells[8]}"`);
    // v1.29: shortest follows the same rule.
    if (cells[9] !== '') throw new Error(`single-fire shortestGapMs should be blank, got "${cells[9]}"`);
  }

  // 7) Store wiring round-trip: exportSectionStatsCsv() must call through
  //    to the same formatter against the live showLog. We re-use the live
  //    store state from the cueCategory snapshot test above (still in place,
  //    since we haven't reset it) to avoid rebuilding a fixture.
  {
    const direct = formatSectionStatsCsv(useStore.getState().showLog);
    const viaStore = useStore.getState().exportSectionStatsCsv();
    if (direct !== viaStore) {
      throw new Error('exportSectionStatsCsv() must equal direct formatter call on the live log');
    }
  }

  console.log('section breakdown CSV (formatSectionStatsCsv): OK');

  // ---------------------------------------------------------------------------
  // formatShowSummaryText — plain-text Show Summary export (v1.17).
  //
  // The Show Summary modal already renders the on-screen post-show breakdown.
  // This pure formatter produces the *third* face of the same data — a plain-
  // text rendering paste-ready for Slack / email / notes. Pin the invariants
  // so a future refactor can't silently change the format under copy-paste
  // workflows operators are sharing with managers and bands.
  //
  // Cases covered:
  //   1. Empty log → "no data" stub plus title heading (and nothing else
  //      that pretends to be data).
  //   2. Single-cue log → headline numbers but no longest-gap pull quote
  //      (no gap math is possible on one fire) and no section header (one
  //      section collapses into the headline already).
  //   3. Multi-section log → section header listed in first-fire order,
  //      with the right cue counts and runtime numbers.
  //   4. Longest-gap pull quote names the cue that closed the gap, with
  //      its scene resolved through slotNames.
  //   5. Markers list interleaves chronologically and hides itself when the
  //      log has no markers (so the heading isn't followed by an empty list).
  //   6. Optional title is honored; default falls back to "Show Summary".
  //   7. maxTimelineRows truncates with a "(N more cues…)" footer.
  //   8. Store wiring round-trip: exportShowSummaryText() must call through
  //      to the same formatter on the live show log.
  // ---------------------------------------------------------------------------
  const { formatShowSummaryText } = await import('./showStats');

  // 1) Empty log → friendly stub.
  {
    const out = formatShowSummaryText(emptyLog(), []);
    if (!out.startsWith('# Show Summary')) {
      throw new Error(`empty summary should start with title heading: ${JSON.stringify(out)}`);
    }
    if (!out.includes('No cues fired or markers dropped yet')) {
      throw new Error(`empty summary missing stub line: ${JSON.stringify(out)}`);
    }
    // No headline numbers (Total runtime, etc.) should appear in an empty stub.
    if (out.includes('Total runtime')) {
      throw new Error(`empty summary should not synthesize stats: ${JSON.stringify(out)}`);
    }
    // No fancy "By section" / "Cue timeline" / "Markers" headers in the stub.
    if (out.includes('## By section') || out.includes('## Cue timeline') || out.includes('## Markers')) {
      throw new Error(`empty summary should not include sub-headers: ${JSON.stringify(out)}`);
    }
  }

  // 2) Single-cue log → headline only (no gap pull quote, no section header).
  {
    const log: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        { id: 'a', firedAt: 1_000_000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Top of show', cueCategory: 'VOX' },
      ],
    };
    const out = formatShowSummaryText(log, []);
    if (!out.includes('Cues fired')) throw new Error(`single-cue: missing headline. ${out}`);
    if (!out.includes('1')) throw new Error(`single-cue: cue count missing. ${out}`);
    // No gap pull quote — there's no inter-cue gap to spotlight.
    if (out.includes('Longest gap:')) {
      throw new Error(`single-cue should not have longest-gap pull quote: ${out}`);
    }
    // Section breakdown panel hides for a single section.
    if (out.includes('## By section')) {
      throw new Error(`single-section log should hide ## By section: ${out}`);
    }
    // Cue timeline header still surfaces — the operator wants to see "1.0
    // Top of show" listed.
    if (!out.includes('## Cue timeline')) {
      throw new Error(`single-cue should still list timeline: ${out}`);
    }
    if (!out.includes('1.0')) throw new Error(`single-cue: cue number missing in timeline: ${out}`);
    if (!out.includes('Top of show')) throw new Error(`single-cue: cue label missing in timeline: ${out}`);
  }

  // 3) Multi-section log → section header in first-fire order, correct counts.
  {
    const log: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        { id: 'a', firedAt: 0,        showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Open',    cueCategory: 'VOX' },
        { id: 'b', firedAt: 30_000,   showElapsed: 30_000, kind: 'cue', cueNumber: '2.0', label: 'Verse',  cueCategory: 'VOX' },
        { id: 'c', firedAt: 90_000,   showElapsed: 90_000, kind: 'cue', cueNumber: '3.0', label: 'Solo',   cueCategory: 'BAND' },
        { id: 'd', firedAt: 120_000,  showElapsed: 120_000, kind: 'cue', cueNumber: '4.0', label: 'Outro',  cueCategory: 'BAND' },
      ],
    };
    const out = formatShowSummaryText(log, []);
    if (!out.includes('## By section')) throw new Error(`multi-section header missing: ${out}`);
    // VOX must appear before BAND (first-fire order) *within the section
    // breakdown*. We scope the check to the "## By section" subsection so
    // sibling sections that also reference categories ([VOX]/[BAND] tags
    // in the v1.23 Top pacing dips list and the cue timeline) don't shift
    // the global string positions and break the assertion.
    const sectionStart = out.indexOf('## By section');
    const sectionEnd = out.indexOf('##', sectionStart + 1);
    const sectionSlice = sectionEnd >= 0 ? out.slice(sectionStart, sectionEnd) : out.slice(sectionStart);
    const voxIdx = sectionSlice.indexOf('VOX');
    const bandIdx = sectionSlice.indexOf('BAND');
    if (voxIdx < 0 || bandIdx < 0 || voxIdx >= bandIdx) {
      throw new Error(`section order should be VOX before BAND: voxIdx=${voxIdx} bandIdx=${bandIdx}`);
    }
    // 2 cues per section.
    if (!out.includes('2 cues')) throw new Error(`section cue counts missing: ${out}`);
    // Cue timeline rows present.
    if (!out.includes('## Cue timeline')) throw new Error(`multi-section timeline missing: ${out}`);
  }

  // 4) Longest-gap pull quote names the cue that closed the gap and resolves
  //    the scene label through slotNames.
  {
    const log: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        { id: 'a', firedAt: 0,        showElapsed: 0,        kind: 'cue', cueNumber: '1.0', label: 'A',       sceneSlot: 1 },
        { id: 'b', firedAt: 5_000,    showElapsed: 5_000,    kind: 'cue', cueNumber: '2.0', label: 'B',       sceneSlot: 2 },
        // Big gap (60s) before the third cue — should be flagged as longest.
        { id: 'c', firedAt: 65_000,   showElapsed: 65_000,   kind: 'cue', cueNumber: '3.0', label: 'Encore',  sceneSlot: 7 },
      ],
    };
    const slotNames: (string | null)[] = [];
    slotNames[1] = 'Open';
    slotNames[2] = 'Verse';
    slotNames[7] = 'Encore Spotlight';
    const out = formatShowSummaryText(log, slotNames);
    if (!out.includes('Longest gap:')) throw new Error(`longest gap pull quote missing: ${out}`);
    if (!out.includes('cue 3.0')) throw new Error(`pull quote should name cue 3.0: ${out}`);
    if (!out.includes('Encore')) throw new Error(`pull quote should name cue label: ${out}`);
    // Scene label should resolve via slotNames — `07 — Encore Spotlight`.
    if (!out.includes('07 — Encore Spotlight')) {
      throw new Error(`pull quote should resolve scene label: ${out}`);
    }
  }

  // 5) Markers list — included when present, hidden when absent. Markers
  //    appear in chronological order regardless of their position in the
  //    underlying log entries array (the formatter sorts them).
  {
    // 5a) No markers → no markers section.
    const cuesOnly: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        { id: 'a', firedAt: 0,    showElapsed: 0,     kind: 'cue', cueNumber: '1.0', label: 'A' },
        { id: 'b', firedAt: 1000, showElapsed: 1000,  kind: 'cue', cueNumber: '2.0', label: 'B' },
      ],
    };
    const outNoMarkers = formatShowSummaryText(cuesOnly, []);
    if (outNoMarkers.includes('## Markers')) {
      throw new Error(`no-markers log should not render markers section: ${outNoMarkers}`);
    }

    // 5b) With markers → markers section in chronological order.
    const withMarkers: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        { id: 'a', firedAt: 0,     showElapsed: 0,     kind: 'cue', cueNumber: '1.0', label: 'A' },
        // Out-of-order on purpose — formatter must sort.
        { id: 'm2', firedAt: 9_000, showElapsed: 9_000, kind: 'marker', label: 'Late marker' },
        { id: 'm1', firedAt: 3_000, showElapsed: 3_000, kind: 'marker', label: 'Early marker' },
        { id: 'b', firedAt: 12_000, showElapsed: 12_000, kind: 'cue', cueNumber: '2.0', label: 'B' },
      ],
    };
    const out = formatShowSummaryText(withMarkers, []);
    if (!out.includes('## Markers (2)')) {
      throw new Error(`markers section missing or wrong count: ${out}`);
    }
    const earlyIdx = out.indexOf('Early marker');
    const lateIdx = out.indexOf('Late marker');
    if (earlyIdx < 0 || lateIdx < 0) {
      throw new Error(`markers should appear in output: ${out}`);
    }
    if (earlyIdx >= lateIdx) {
      throw new Error(`markers should be chronological: earlyIdx=${earlyIdx} lateIdx=${lateIdx}`);
    }
  }

  // 6) Optional title — when provided, replaces the default "Show Summary";
  //    when blank/whitespace, falls back to the default.
  {
    const log: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        { id: 'a', firedAt: 0,    showElapsed: 0,    kind: 'cue', cueNumber: '1.0', label: 'A' },
      ],
    };
    const customTitle = formatShowSummaryText(log, [], { title: 'Saturday — main stage' });
    if (!customTitle.startsWith('# Saturday — main stage')) {
      throw new Error(`custom title should override heading: ${customTitle}`);
    }
    const blankTitle = formatShowSummaryText(log, [], { title: '   ' });
    if (!blankTitle.startsWith('# Show Summary')) {
      throw new Error(`whitespace-only title should fall back to default: ${blankTitle}`);
    }
  }

  // 7) maxTimelineRows truncates the cue timeline with a "(N more cues…)"
  //    footer when the cap bites.
  {
    const log: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        { id: 'a', firedAt: 0,    showElapsed: 0,    kind: 'cue', cueNumber: '1.0', label: 'A' },
        { id: 'b', firedAt: 1000, showElapsed: 1000, kind: 'cue', cueNumber: '2.0', label: 'B' },
        { id: 'c', firedAt: 2000, showElapsed: 2000, kind: 'cue', cueNumber: '3.0', label: 'C' },
        { id: 'd', firedAt: 3000, showElapsed: 3000, kind: 'cue', cueNumber: '4.0', label: 'D' },
      ],
    };
    const out = formatShowSummaryText(log, [], { maxTimelineRows: 2 });
    // First two cues present, last two absent.
    if (!out.includes('1.0') || !out.includes('2.0')) {
      throw new Error(`truncated timeline should keep first N rows: ${out}`);
    }
    // We can't easily check absence by cue number alone (the section table
    // could include "C" and "D" in a future addition), so we look at the
    // explicit truncation footer:
    if (!out.includes('(2 more cues not shown')) {
      throw new Error(`truncated timeline should advertise the omission: ${out}`);
    }
  }

  // 8) Store wiring round-trip: exportShowSummaryText() must call through
  //    to the same formatter on the live show log, with scene-slot names
  //    resolved from the live library.
  {
    const direct = formatShowSummaryText(
      useStore.getState().showLog,
      useStore.getState().library.slots.map((s) => (s ? s.meta.name || 'unnamed' : null))
    );
    const viaStore = useStore.getState().exportShowSummaryText();
    if (direct !== viaStore) {
      throw new Error('exportShowSummaryText() must equal direct formatter call on the live log');
    }
  }

  console.log('show summary text export (formatShowSummaryText): OK');

  // ---------------------------------------------------------------------------
  // showSummaryMarkdownFilename — v1.18 download filename pattern.
  //
  // The Show Summary modal's "Download .md" button writes the same markdown
  // rendering as "Copy summary" to disk. The filename pattern is:
  //
  //   mixme-show-summary-YYYY-MM-DDTHH-MM-SS.md
  //
  // ISO-stamped to sort naturally in a folder; distinct `-summary` infix so
  // it never collides with the show-log CSV (`-show-log-`) or sections CSV
  // (`-show-sections-`) exports the operator may also have downloaded; `.md`
  // extension so OS file pickers route to a markdown viewer / text editor
  // rather than a spreadsheet app. Pin the format here so a future refactor
  // can't accidentally rename the file out from under operators who organize
  // tour archives by these patterns.
  //
  // Cases covered:
  //   1. Fixed-date filename matches the ISO-stamped pattern.
  //   2. The colon and dot characters are scrubbed (Windows-hostile in paths).
  //   3. The filename is distinct from the show-log / sections CSV exports
  //      so all three can land in the same folder.
  //   4. Default-arg "now" produces the same pattern (we sniff the regex
  //      rather than the exact stamp, since the wall clock moves between
  //      reads).
  // ---------------------------------------------------------------------------
  {
    const { showSummaryMarkdownFilename } = await import('./showStats');

    // 1) Fixed-date round-trip.
    {
      const fixed = new Date('2026-04-29T17:34:08.123Z');
      const got = showSummaryMarkdownFilename(fixed);
      if (got !== 'mixme-show-summary-2026-04-29T17-34-08.md') {
        throw new Error(`unexpected filename for fixed date: ${got}`);
      }
    }

    // 2) Colon / dot scrubbing — no path-hostile characters survive.
    {
      const fixed = new Date('2026-04-29T17:34:08.123Z');
      const got = showSummaryMarkdownFilename(fixed);
      if (got.includes(':') || got.match(/\.\d/)) {
        throw new Error(`filename should scrub : and . from the timestamp: ${got}`);
      }
      // The trailing `.md` extension is the *only* dot in the filename.
      const dots = (got.match(/\./g) || []).length;
      if (dots !== 1) {
        throw new Error(`filename should have exactly one dot (the extension): ${got}`);
      }
    }

    // 3) Distinct from the show-log / sections CSV filename infixes — so a
    //    folder of "I exported everything" downloads doesn't collide.
    {
      const fixed = new Date('2026-04-29T17:34:08.123Z');
      const got = showSummaryMarkdownFilename(fixed);
      if (got.startsWith('mixme-show-log-') || got.startsWith('mixme-show-sections-')) {
        throw new Error(`summary filename must not collide with CSV exports: ${got}`);
      }
      if (!got.startsWith('mixme-show-summary-')) {
        throw new Error(`summary filename should be prefixed mixme-show-summary-: ${got}`);
      }
      if (!got.endsWith('.md')) {
        throw new Error(`summary filename should end .md: ${got}`);
      }
    }

    // 4) Default-arg "now" produces a syntactically-valid filename matching
    //    the ISO-stamped pattern. We can't pin the exact stamp (it's the
    //    wall clock), but the pattern is regex-checkable.
    {
      const got = showSummaryMarkdownFilename();
      const pattern = /^mixme-show-summary-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.md$/;
      if (!pattern.test(got)) {
        throw new Error(`default-arg filename should match ISO pattern: ${got}`);
      }
    }
  }

  console.log('show summary markdown filename (showSummaryMarkdownFilename): OK');

  // ---------------------------------------------------------------------------
  // formatShowSummaryJson / buildShowSummaryJson — v1.19 machine-readable export.
  //
  // The on-screen modal, markdown export, and per-section CSV all render the
  // same data for human / spreadsheet consumption. The JSON export is the
  // *machine-readable* face of the same data — used for tour archival,
  // multi-show analytics, and third-party post-show integrations.
  //
  // Cases pinned here:
  //   1. Schema discriminator is exactly the published string (consumers pin
  //      against it; an accidental rename would silently break parsers).
  //   2. Empty log produces a structurally valid document with zeroed counts
  //      and empty arrays (no nulls where arrays belong, no synthesized
  //      cue/marker entries).
  //   3. Multi-cue, multi-section log surfaces the headline numbers, section
  //      breakdown, full cue timeline (including longest-gap flag), and the
  //      pacing chart bar/legend/summary triplet.
  //   4. Wall-clock fields are ISO-8601 strings (timezone-unambiguous);
  //      duration fields stay numeric ms.
  //   5. Scene names resolve through the slotNames array exactly the way
  //      the markdown export resolves them.
  //   6. Section colors on rows + bars match `sectionColor()` so consumers
  //      that mirror MixMe's palette stay in sync.
  //   7. Filename helper produces the canonical pattern, matches the
  //      markdown filename convention modulo the `.json` extension, and
  //      scrubs path-hostile characters.
  //   8. Pretty-printed string parses back into the same typed object the
  //      builder returns (round-trip), with a trailing newline so cat-style
  //      concatenation behaves.
  //   9. Store wiring round-trip: exportShowSummaryJson() must call through
  //      to the same formatter on the live show log, with scene-slot names
  //      resolved from the live library.
  // ---------------------------------------------------------------------------
  {
    const {
      buildShowSummaryJson,
      formatShowSummaryJson,
      showSummaryJsonFilename,
      SHOW_SUMMARY_JSON_SCHEMA,
      sectionColor: getSectionColor,
    } = await import('./showStats');

    // Fixed `now` so generatedAt is deterministic for these assertions.
    const fixedNow = new Date('2026-04-29T17:34:08.123Z');

    // 1) Schema discriminator is exactly the published string.
    {
      if (SHOW_SUMMARY_JSON_SCHEMA !== 'mixme-show-summary-v1') {
        throw new Error(
          `JSON schema discriminator changed unexpectedly: ${SHOW_SUMMARY_JSON_SCHEMA}`
        );
      }
    }

    // 2) Empty log → structurally valid empty document.
    {
      const doc = buildShowSummaryJson(emptyLog(), [], { now: fixedNow });
      if (doc.schema !== 'mixme-show-summary-v1') {
        throw new Error(`empty doc has wrong schema: ${doc.schema}`);
      }
      if (doc.title !== 'Show Summary') {
        throw new Error(`empty doc default title wrong: ${doc.title}`);
      }
      if (doc.generatedAt !== fixedNow.toISOString()) {
        throw new Error(`empty doc generatedAt wrong: ${doc.generatedAt}`);
      }
      if (doc.stats.cuesFired !== 0 || doc.stats.markersDropped !== 0) {
        throw new Error(`empty doc should have zeroed counts`);
      }
      if (doc.stats.firstFireAt !== null || doc.stats.lastFireAt !== null) {
        throw new Error(`empty doc should leave fire timestamps null`);
      }
      if (doc.stats.totalRuntimeMs !== null) {
        throw new Error(`empty doc should leave totalRuntimeMs null`);
      }
      if (doc.stats.paceCuesPerMin !== null) {
        throw new Error(`empty doc should leave paceCuesPerMin null`);
      }
      if (
        !Array.isArray(doc.sections) ||
        doc.sections.length !== 0 ||
        !Array.isArray(doc.cues) ||
        doc.cues.length !== 0 ||
        !Array.isArray(doc.markers) ||
        doc.markers.length !== 0
      ) {
        throw new Error(`empty doc should emit empty arrays, not nulls`);
      }
      if (
        !Array.isArray(doc.pacing.bars) ||
        doc.pacing.bars.length !== 0 ||
        doc.pacing.summary !== null ||
        !Array.isArray(doc.pacing.legend) ||
        doc.pacing.legend.length !== 0
      ) {
        throw new Error(`empty doc pacing block should be empty/null-shaped`);
      }
    }

    // 3) Multi-cue, multi-section log surfaces all three top-level data
    //    blocks. Use the same fixture shape as the markdown smoke test so
    //    the two formats can be compared side-by-side in a future test.
    const richLog: ShowLog = {
      cap: SHOW_LOG_DEFAULT_CAP,
      entries: [
        // Note: entries are intentionally out-of-order in the array to make
        // sure the formatter sorts them chronologically before serializing.
        { id: 'b', firedAt: 30_000, showElapsed: 30_000, kind: 'cue', cueNumber: '2.0', label: 'Verse',  cueCategory: 'VOX',  sceneSlot: 2 },
        { id: 'a', firedAt: 0,       showElapsed: 0,       kind: 'cue', cueNumber: '1.0', label: 'Open',   cueCategory: 'VOX',  sceneSlot: 1 },
        { id: 'm1', firedAt: 60_000, showElapsed: 60_000,  kind: 'marker', label: 'Audio glitch', note: 'kick on stage L' },
        // Big gap (90s) before this cue — should be flagged as longest.
        { id: 'c', firedAt: 120_000,  showElapsed: 120_000,  kind: 'cue', cueNumber: '3.0', label: 'Solo',   cueCategory: 'BAND', sceneSlot: 3 },
        { id: 'd', firedAt: 150_000,  showElapsed: 150_000,  kind: 'cue', cueNumber: '4.0', label: 'Outro',  cueCategory: 'BAND', sceneSlot: 4 },
      ],
    };
    const slotNames: (string | null)[] = [];
    slotNames[1] = 'Top of show';
    slotNames[2] = 'Verse';
    slotNames[3] = 'Solo spotlight';
    slotNames[4] = 'Outro';
    {
      const doc = buildShowSummaryJson(richLog, slotNames, { now: fixedNow });
      if (doc.stats.cuesFired !== 4) throw new Error(`rich doc cuesFired wrong: ${doc.stats.cuesFired}`);
      if (doc.stats.markersDropped !== 1) throw new Error(`rich doc markersDropped wrong`);
      if (doc.stats.totalRuntimeMs !== 150_000) {
        throw new Error(`rich doc totalRuntimeMs wrong: ${doc.stats.totalRuntimeMs}`);
      }
      if (doc.stats.longestGapEndedAtCueId !== 'c') {
        throw new Error(`longest gap should be the gap ending at id 'c'`);
      }
      if (doc.stats.paceCuesPerMin === null || doc.stats.paceCuesPerMin <= 0) {
        throw new Error(`rich doc paceCuesPerMin should be a positive number`);
      }
      // Sections: VOX before BAND (first-fire order), 2 cues each.
      if (doc.sections.length !== 2) {
        throw new Error(`rich doc should have exactly 2 sections, got ${doc.sections.length}`);
      }
      if (doc.sections[0].name !== 'VOX' || doc.sections[1].name !== 'BAND') {
        throw new Error(`section order should be VOX before BAND, got: ${doc.sections.map(s => s.name).join(',')}`);
      }
      if (doc.sections[0].cuesFired !== 2 || doc.sections[1].cuesFired !== 2) {
        throw new Error(`each section should have 2 cues fired`);
      }
      if (doc.sections[0].runtimeFraction <= 0 || doc.sections[0].runtimeFraction >= 1) {
        throw new Error(`runtimeFraction should be a fraction strictly inside (0,1) for a multi-section show`);
      }
      // Cues: 4 entries, in chronological order, scene names resolved.
      if (doc.cues.length !== 4) throw new Error(`rich doc should have 4 cues`);
      if (doc.cues[0].id !== 'a' || doc.cues[1].id !== 'b' || doc.cues[2].id !== 'c' || doc.cues[3].id !== 'd') {
        throw new Error(`cue chronology wrong: ${doc.cues.map(c => c.id).join(',')}`);
      }
      if (doc.cues[0].sceneName !== 'Top of show') {
        throw new Error(`scene name should resolve via slotNames: ${doc.cues[0].sceneName}`);
      }
      if (doc.cues[0].gapFromPrevMs !== null) {
        throw new Error(`first cue should have null gapFromPrevMs`);
      }
      if (doc.cues[1].gapFromPrevMs !== 30_000) {
        throw new Error(`second cue gap wrong: ${doc.cues[1].gapFromPrevMs}`);
      }
      const longestCue = doc.cues.find((c) => c.isLongestGapEnd);
      if (!longestCue || longestCue.id !== 'c') {
        throw new Error(`isLongestGapEnd should flag exactly cue 'c'`);
      }
      // Markers: 1 entry.
      if (doc.markers.length !== 1) throw new Error(`rich doc should have 1 marker`);
      if (doc.markers[0].label !== 'Audio glitch') throw new Error(`marker label wrong`);
      if (doc.markers[0].note !== 'kick on stage L') throw new Error(`marker note wrong`);
      // Pacing: 3 bars (cues - 1), summary populated, legend covers VOX + BAND.
      if (doc.pacing.bars.length !== 3) {
        throw new Error(`rich doc pacing should have 3 bars (cues - 1), got ${doc.pacing.bars.length}`);
      }
      if (doc.pacing.summary === null) {
        throw new Error(`rich doc pacing summary should be populated`);
      }
      if (doc.pacing.summary.count !== 3) {
        throw new Error(`pacing summary count should equal bar count`);
      }
      if (doc.pacing.legend.length !== 2) {
        throw new Error(`rich doc pacing legend should cover both sections`);
      }
    }

    // 4) Wall-clock fields are ISO strings; durations stay numeric ms.
    {
      const doc = buildShowSummaryJson(richLog, slotNames, { now: fixedNow });
      if (typeof doc.stats.firstFireAt !== 'string' || !doc.stats.firstFireAt!.endsWith('Z')) {
        throw new Error(`firstFireAt should be ISO-8601 string`);
      }
      if (typeof doc.stats.totalRuntimeMs !== 'number') {
        throw new Error(`totalRuntimeMs should be a number`);
      }
      if (typeof doc.cues[0].firedAt !== 'string' || !doc.cues[0].firedAt.endsWith('Z')) {
        throw new Error(`cue firedAt should be ISO-8601`);
      }
      if (typeof doc.cues[1].gapFromPrevMs !== 'number') {
        throw new Error(`cue gapFromPrevMs should be numeric ms`);
      }
      if (typeof doc.markers[0].firedAt !== 'string' || !doc.markers[0].firedAt.endsWith('Z')) {
        throw new Error(`marker firedAt should be ISO-8601`);
      }
    }

    // 5) Scene name resolution matches the markdown export's resolver.
    {
      // Cue references slot 99 — out of range relative to slotNames — should
      // emit sceneName: null without throwing.
      const log: ShowLog = {
        cap: SHOW_LOG_DEFAULT_CAP,
        entries: [
          { id: 'a', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A', sceneSlot: 99 },
        ],
      };
      const doc = buildShowSummaryJson(log, [], { now: fixedNow });
      if (doc.cues[0].sceneName !== null) {
        throw new Error(`out-of-range slot should resolve to null sceneName`);
      }
    }

    // 6) Section colors on rows + bars match `sectionColor()`.
    {
      const doc = buildShowSummaryJson(richLog, slotNames, { now: fixedNow });
      const voxRow = doc.sections.find((s) => s.name === 'VOX');
      const bandRow = doc.sections.find((s) => s.name === 'BAND');
      if (!voxRow || voxRow.color !== getSectionColor('VOX')) {
        throw new Error(`VOX section color should match sectionColor('VOX')`);
      }
      if (!bandRow || bandRow.color !== getSectionColor('BAND')) {
        throw new Error(`BAND section color should match sectionColor('BAND')`);
      }
      // Pacing bars: each bar's color matches its captured section.
      for (const bar of doc.pacing.bars) {
        const expected = getSectionColor(bar.cueCategory);
        if (bar.color !== expected) {
          throw new Error(`bar color should match sectionColor for category ${bar.cueCategory}`);
        }
      }
    }

    // 7) Filename helper canonical pattern + co-sort with markdown / CSV.
    {
      const fixed = new Date('2026-04-29T17:34:08.123Z');
      const got = showSummaryJsonFilename(fixed);
      if (got !== 'mixme-show-summary-2026-04-29T17-34-08.json') {
        throw new Error(`unexpected JSON filename for fixed date: ${got}`);
      }
      // Path-hostile chars scrubbed.
      if (got.includes(':') || /\.\d/.test(got)) {
        throw new Error(`JSON filename should scrub : and . from the timestamp: ${got}`);
      }
      // Exactly one dot — the .json extension.
      const dots = (got.match(/\./g) || []).length;
      if (dots !== 1) {
        throw new Error(`JSON filename should have exactly one dot (the extension): ${got}`);
      }
      // Distinct extension from the markdown / CSV exports, but the
      // `mixme-show-summary-` prefix is shared so they sort together.
      if (!got.startsWith('mixme-show-summary-')) {
        throw new Error(`JSON filename should share the show-summary prefix: ${got}`);
      }
      if (!got.endsWith('.json')) {
        throw new Error(`JSON filename should end .json: ${got}`);
      }
      if (got.endsWith('.md') || got.endsWith('.csv')) {
        throw new Error(`JSON filename should not collide with .md / .csv: ${got}`);
      }
      // Default-arg "now" matches the ISO-stamped pattern (we can't pin the
      // exact stamp, but the regex shape is stable).
      const auto = showSummaryJsonFilename();
      const pattern = /^mixme-show-summary-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.json$/;
      if (!pattern.test(auto)) {
        throw new Error(`default-arg JSON filename should match ISO pattern: ${auto}`);
      }
    }

    // 8) Pretty-printed string round-trips through JSON.parse to the same
    //    object the builder returned, and ends with a trailing newline.
    {
      const obj = buildShowSummaryJson(richLog, slotNames, { now: fixedNow });
      const text = formatShowSummaryJson(richLog, slotNames, { now: fixedNow });
      if (!text.endsWith('\n')) {
        throw new Error(`formatShowSummaryJson should end with a trailing newline`);
      }
      const parsed = JSON.parse(text);
      // Deep equal via JSON re-encode (cheap, sufficient for our pure shape).
      if (JSON.stringify(parsed) !== JSON.stringify(obj)) {
        throw new Error(`round-trip: builder → format → parse should equal builder output`);
      }
    }

    // 9) Store wiring round-trip — exportShowSummaryJson() must call through
    //    to the formatter on the live log, with the live library's slot
    //    names. We compare the *parsed* JSON instead of the raw strings
    //    because `generatedAt` is set from the wall clock and would diverge
    //    by milliseconds between the two calls.
    {
      const slotNamesLive = useStore.getState().library.slots.map((s) =>
        s ? s.meta.name || 'unnamed' : null
      );
      const direct = formatShowSummaryJson(useStore.getState().showLog, slotNamesLive);
      const viaStore = useStore.getState().exportShowSummaryJson();
      const directParsed = JSON.parse(direct);
      const storeParsed = JSON.parse(viaStore);
      // Strip generatedAt before comparing — it's the only field that races
      // with the wall clock between the two calls.
      delete directParsed.generatedAt;
      delete storeParsed.generatedAt;
      if (JSON.stringify(directParsed) !== JSON.stringify(storeParsed)) {
        throw new Error(
          'exportShowSummaryJson() must equal direct formatter call on the live log (modulo generatedAt)'
        );
      }
    }
  }

  console.log('show summary JSON export (formatShowSummaryJson): OK');

  // ---------------------------------------------------------------------------
  // renderShowSummaryHtml / showSummaryHtmlFilename — printable companion
  // to the markdown / JSON / CSV exports. Use case: tour managers, MDs, and
  // band leaders who want a paper or PDF copy of the post-show breakdown.
  //
  // The renderer is pure-of-log + slotNames, like the markdown / JSON paths,
  // so the assertions here pin it to the same shape they do: empty-log fast
  // path, multi-cue/multi-section structural completeness, filename pattern.
  //
  // We don't try to assert exact byte-identical HTML because the rendering
  // pulls in `Date.toLocaleString()` (locale-dependent) and CSS that's
  // intentionally tweakable. We assert structural invariants the consumer
  // relies on instead — section presence, table headers, no leaked HTML
  // injection from a cue label, all the same data the JSON export surfaces.
  //
  // Cases pinned:
  //   1. Filename pattern matches the same ISO-stamped convention the markdown
  //      / JSON / CSV exports use, with `.html` extension.
  //   2. Empty-log path renders the "No data yet" stub instead of empty
  //      tables (otherwise the printout would be confusing).
  //   3. A multi-cue / multi-section log surfaces:
  //        - the document title in the <title> and <h1>
  //        - all eight headline stats (Total runtime, Cues fired, etc.)
  //        - the longest-gap pull quote
  //        - a "By section" section with row counts
  //        - the cue timeline with one row per cue
  //        - the markers table when markers exist
  //   4. Cue labels with HTML metacharacters (<, >, &, ") are escaped in the
  //      output — a label like `vox <stage left>` must not produce a real
  //      <stage> element.
  // ---------------------------------------------------------------------------
  {
    const {
      renderShowSummaryHtml,
      showSummaryHtmlFilename,
    } = await import('./showSummaryHtml');
    // emptyLog / SHOW_LOG_DEFAULT_CAP / ShowLog are already in scope from the
    // enclosing function — they're aliased near the top of `runSmoke()`.

    // 1) Filename pattern.
    {
      const fixed = new Date('2026-04-29T17:34:08.123Z');
      const got = showSummaryHtmlFilename(fixed);
      if (got !== 'mixme-show-summary-2026-04-29T17-34-08.html') {
        throw new Error(`unexpected HTML filename for fixed date: ${got}`);
      }
      // No path-hostile characters survive (Windows drops colons / dots in
      // the timestamp portion; only the trailing `.html` dot is allowed).
      if (got.includes(':') || got.match(/\.\d/)) {
        throw new Error(`HTML filename should scrub : and . from the timestamp: ${got}`);
      }
      // Default-arg "now" produces a syntactically-valid filename.
      const defaultGot = showSummaryHtmlFilename();
      const pattern = /^mixme-show-summary-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.html$/;
      if (!pattern.test(defaultGot)) {
        throw new Error(`default-arg HTML filename should match pattern: ${defaultGot}`);
      }
    }

    // 2) Empty-log path renders the "No data yet" stub.
    {
      const html = renderShowSummaryHtml(emptyLog(), [], {
        generatedAt: '2026-04-29T17:34:08.123Z',
        title: 'Empty Show',
      });
      if (!html.includes('Empty Show')) {
        throw new Error('empty-log HTML should include the supplied title');
      }
      if (!html.includes('No data yet')) {
        throw new Error('empty-log HTML should render the "No data yet" stub');
      }
      if (html.includes('Cue timeline')) {
        throw new Error('empty-log HTML should NOT render the cue timeline section');
      }
      if (html.includes('By section')) {
        throw new Error('empty-log HTML should NOT render the section breakdown');
      }
    }

    // 3) Rich log surfaces all the structural blocks we promise.
    {
      const richLog: ShowLog = {
        cap: SHOW_LOG_DEFAULT_CAP,
        entries: [
          { id: 'a', firedAt: 0,       showElapsed: 0,       kind: 'cue', cueNumber: '1.0', label: 'Open',  cueCategory: 'VOX',  sceneSlot: 1 },
          { id: 'b', firedAt: 30_000,  showElapsed: 30_000,  kind: 'cue', cueNumber: '2.0', label: 'Verse', cueCategory: 'VOX',  sceneSlot: 2 },
          { id: 'm1', firedAt: 60_000, showElapsed: 60_000,  kind: 'marker', label: 'Audio glitch', note: 'kick on stage L' },
          // Big gap (90s) — should be flagged as the longest gap.
          { id: 'c', firedAt: 120_000, showElapsed: 120_000, kind: 'cue', cueNumber: '3.0', label: 'Solo',  cueCategory: 'BAND', sceneSlot: 3 },
          { id: 'd', firedAt: 150_000, showElapsed: 150_000, kind: 'cue', cueNumber: '4.0', label: 'Outro', cueCategory: 'BAND', sceneSlot: 4 },
        ],
      };
      const slotNames: (string | null)[] = [];
      slotNames[1] = 'Top of show';
      slotNames[2] = 'Verse';
      slotNames[3] = 'Solo spotlight';
      slotNames[4] = 'Outro';
      const html = renderShowSummaryHtml(richLog, slotNames, {
        generatedAt: '2026-04-29T17:34:08.123Z',
        title: 'Saturday Main Stage',
      });

      if (!html.includes('Saturday Main Stage')) {
        throw new Error('rich HTML should embed the supplied title');
      }
      // Every headline stat label is present.
      for (const label of [
        'Total runtime',
        'Cues fired',
        'Markers',
        'Avg gap',
        'Longest gap',
        'First fire',
        'Last fire',
        'Pace',
      ]) {
        if (!html.includes(label)) {
          throw new Error(`rich HTML missing headline stat: ${label}`);
        }
      }
      // Pull-quote kicker.
      if (!html.includes('Longest gap') || !html.includes('of stage time before')) {
        throw new Error('rich HTML missing longest-gap pull quote');
      }
      // Section breakdown header.
      if (!html.includes('By section')) {
        throw new Error('rich HTML missing "By section" header');
      }
      // Cue timeline block + every cue label.
      if (!html.includes('Cue timeline')) {
        throw new Error('rich HTML missing cue timeline header');
      }
      for (const label of ['Open', 'Verse', 'Solo', 'Outro']) {
        if (!html.includes(label)) {
          throw new Error(`rich HTML missing cue label: ${label}`);
        }
      }
      // Marker table + the marker label.
      if (!html.includes('Markers')) {
        throw new Error('rich HTML missing markers section');
      }
      if (!html.includes('Audio glitch')) {
        throw new Error('rich HTML missing marker label');
      }
      // Scene name resolution: the slotNames array should be reflected.
      if (!html.includes('Top of show')) {
        throw new Error('rich HTML missing resolved scene name from slotNames');
      }
      // v1.25 — Top markers used panel renders when there's at least one
      // non-blank-label marker. The rich log has one ("Audio glitch"), so
      // the panel shows up with that label inside it. We check the literal
      // <h2> tag (not a bare "Top markers used" substring) because the
      // document's CSS comment block mentions the panel by name and would
      // produce a false positive on a substring match.
      if (!html.includes('<h2>Top markers used')) {
        throw new Error('rich HTML missing v1.25 "Top markers used" header');
      }
      // The panel's drop-count cell formats as "1×" for a single-drop label.
      if (!html.includes('1×')) {
        throw new Error('rich HTML missing v1.25 drop-count cell ("1×")');
      }
    }

    // 3b) v1.25 — A log with cues but no markers must NOT render the
    // "Top markers used" panel (the table would be empty otherwise). We
    // anchor on the <h2> tag because the inline CSS comment also contains
    // the bare phrase.
    {
      const noMarkerLog: ShowLog = {
        cap: SHOW_LOG_DEFAULT_CAP,
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0,      kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 5_000,  showElapsed: 5_000,  kind: 'cue', cueNumber: '2', label: 'B' },
        ],
      };
      const html = renderShowSummaryHtml(noMarkerLog, [], {
        generatedAt: '2026-04-29T17:34:08.123Z',
      });
      if (html.includes('<h2>Top markers used')) {
        throw new Error('no-marker HTML should NOT render the v1.25 panel');
      }
    }

    // 4) HTML metacharacters in cue labels are escaped, not interpolated raw.
    {
      const log: ShowLog = {
        cap: SHOW_LOG_DEFAULT_CAP,
        entries: [
          // Deliberately try to inject a <script> via the cue label.
          { id: 'a', firedAt: 0,      showElapsed: 0,      kind: 'cue', cueNumber: '1.0',
            label: '<script>alert("xss")</script>', sceneSlot: 1 },
          { id: 'b', firedAt: 5_000,  showElapsed: 5_000,  kind: 'cue', cueNumber: '2.0',
            label: 'safe & sound', sceneSlot: 2 },
        ],
      };
      const html = renderShowSummaryHtml(log, [], {
        generatedAt: '2026-04-29T17:34:08.123Z',
      });
      // The literal <script> tag from the label MUST be escaped — finding a
      // raw `<script>alert("xss")` in the body would mean a real injection.
      if (html.includes('<script>alert("xss")')) {
        throw new Error('cue label HTML escape failed — raw <script> survived');
      }
      // The escaped form should be present so the operator still sees what
      // was tagged.
      if (!html.includes('&lt;script&gt;')) {
        throw new Error('cue label should be HTML-escaped to &lt;script&gt;');
      }
      // Ampersand escape: "safe & sound" → "safe &amp; sound".
      if (!html.includes('safe &amp; sound')) {
        throw new Error('ampersand in cue label should be escaped');
      }
    }

    // 5) v1.26 — "Top tight clusters" panel renders for a log with at least
    // two inter-cue gaps, with the rank-1 row using the tightest-gap class.
    // Symmetric to the v1.25 "Top markers used" assertion above. We check
    // for the literal <h2>Top tight clusters anchor (not a bare substring)
    // because the inline CSS comment block mentions the panel by name.
    {
      const tightLog: ShowLog = {
        cap: SHOW_LOG_DEFAULT_CAP,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0,    kind: 'cue', cueNumber: '1.0', label: 'Open' },
          // 200ms gap — the tightest stretch in the log.
          { id: 'b', firedAt: 200,  showElapsed: 200,  kind: 'cue', cueNumber: '1.1', label: 'Snap' },
          // 5s gap.
          { id: 'c', firedAt: 5200, showElapsed: 5200, kind: 'cue', cueNumber: '2.0', label: 'Verse' },
          // 12s gap.
          { id: 'd', firedAt: 17200, showElapsed: 17200, kind: 'cue', cueNumber: '3.0', label: 'Outro' },
        ],
      };
      const html = renderShowSummaryHtml(tightLog, [], {
        generatedAt: '2026-04-29T17:34:08.123Z',
        title: 'Tight Cluster Show',
      });
      // Panel header present.
      if (!html.includes('<h2>Top tight clusters')) {
        throw new Error('multi-gap HTML missing v1.26 "Top tight clusters" <h2>');
      }
      // Rank-1 emphasis class is applied to the tightest row.
      if (!html.includes('top-tight-rank-1')) {
        throw new Error('v1.26 HTML missing top-tight-rank-1 class on the tightest row');
      }
      // The tightest gap is 200ms — the cue that closed it (cue 1.1, "Snap")
      // should be in the table. We don't assert the literal "200ms" formatted
      // string here because fmtGap's output is unit-tested elsewhere; the
      // structural check is what matters: the rank-1 row references the cue
      // that closed the tightest gap.
      const tightSection = html.slice(html.indexOf('<h2>Top tight clusters'));
      if (!tightSection.includes('Snap')) {
        throw new Error('v1.26 panel should reference the cue that closed the tightest gap');
      }
      // The looser cues should also appear in the table (rank 2, 3) so the
      // operator can scan all gaps in the cluster.
      if (!tightSection.includes('Verse')) {
        throw new Error('v1.26 panel missing rank-2 cue ("Verse")');
      }
    }

    // 6) v1.26 — Single-gap log suppresses the panel (mirrors the dips-panel
    // suppression rule). Only one gap means the panel would just echo the
    // headline numbers, so the renderer skips it entirely.
    {
      const singleGapLog: ShowLog = {
        cap: SHOW_LOG_DEFAULT_CAP,
        entries: [
          { id: 'a', firedAt: 0,     showElapsed: 0,     kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 1_000, showElapsed: 1_000, kind: 'cue', cueNumber: '2', label: 'B' },
        ],
      };
      const html = renderShowSummaryHtml(singleGapLog, [], {
        generatedAt: '2026-04-29T17:34:08.123Z',
      });
      if (html.includes('<h2>Top tight clusters')) {
        throw new Error('single-gap HTML should suppress the v1.26 "Top tight clusters" panel');
      }
    }

    // 7) v1.26 — A marker that lands strictly inside a tight gap should
    // surface as a nested sub-row (top-gap-marker-row) — same nested
    // rendering the v1.24 dips panel uses, since both panels share the
    // LongestGapRow shape.
    {
      const markerInTightLog: ShowLog = {
        cap: SHOW_LOG_DEFAULT_CAP,
        entries: [
          { id: 'a',  firedAt: 0,    showElapsed: 0,    kind: 'cue', cueNumber: '1', label: 'A' },
          // Marker dropped strictly inside the A→B 500ms gap.
          { id: 'mk', firedAt: 200,  showElapsed: 200,  kind: 'marker', label: 'Marker?', note: 'wat' },
          { id: 'b',  firedAt: 500,  showElapsed: 500,  kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c',  firedAt: 5500, showElapsed: 5500, kind: 'cue', cueNumber: '3', label: 'C' },
        ],
      };
      const html = renderShowSummaryHtml(markerInTightLog, [], {
        generatedAt: '2026-04-29T17:34:08.123Z',
      });
      if (!html.includes('<h2>Top tight clusters')) {
        throw new Error('multi-gap HTML missing v1.26 panel');
      }
      // Scope to the v1.26 section (not the v1.23 dips panel above) so we
      // only assert the marker rendered *inside this panel*.
      const start = html.indexOf('<h2>Top tight clusters');
      const end = html.indexOf('</section>', start);
      if (end < 0) throw new Error('v1.26 panel missing closing </section>');
      const tightOnly = html.slice(start, end);
      if (!tightOnly.includes('top-gap-marker-row')) {
        throw new Error('v1.26 panel should nest a marker sub-row when one falls inside the gap');
      }
      if (!tightOnly.includes('Marker?')) {
        throw new Error('v1.26 marker sub-row should include the marker label');
      }
    }
  }

  console.log('show summary HTML export (renderShowSummaryHtml): OK');

  // ---------------------------------------------------------------------------
  // Compatibility Check — runCompat self-equivalence.
  //
  // Running runCompat on MixMe's own writeScene output should return a
  // byte-identical report. This is the writer-idempotency guarantee plus the
  // comparator's "same input → no deltas" sanity check rolled into one.
  //
  // We also exercise:
  //   - numeric-format detection: hand-crafted reference where one fader is
  //     written with 2 decimals instead of 4. Round-trip should classify as
  //     numeric-format (cosmetic), NOT value-mismatch.
  //   - value-mismatch detection: same line with a genuinely different value.
  //   - missing-in-reemit / added-in-reemit symmetry: an unrecognized path
  //     should land in passthrough and re-emit, so it should NOT be missing.
  // ---------------------------------------------------------------------------
  {
    const { runCompat, diffSceneText } = await import('./compat');
    const { writeScene } = await import('./writer');
    const { createDefaultScene } = await import('./defaultScene');

    // 1) Self-round-trip — writeScene → runCompat must report byte-identical.
    const seed = createDefaultScene(0, 'compat self', 'self-roundtrip');
    const refText = writeScene(seed);
    const r1 = runCompat(refText);
    if (!r1.byteIdentical) {
      throw new Error(
        `compat: self-round-trip not byte-identical. counts=${JSON.stringify(r1.counts)}`
      );
    }
    if (r1.deltas.length !== 0) {
      throw new Error(`compat: self-round-trip surfaced ${r1.deltas.length} deltas`);
    }

    // For tests 2 & 3 we exercise diffSceneText directly — it's the inner
    // text comparator. runCompat re-parses the input so mutating the
    // reference also mutates the re-emit; the lower-level API lets us hand
    // it two arbitrary blobs and check the classifier in isolation.
    const lines = refText.split('\n');

    // 2) Numeric-format — change one fader's formatting (4 decimals → 2)
    //    on one side only. Same number, different bytes. Should classify as
    //    a single `numeric-format` delta, never `value-mismatch`.
    let mutated = 0;
    const numFormatRe = lines.map((line) => {
      if (mutated > 0) return line;
      const m = line.match(/^(\/main\/st\/mix\/fader)\s+(\d\.\d+)$/);
      if (!m) return line;
      const v = parseFloat(m[2]);
      mutated++;
      return `${m[1]} ${v.toFixed(2)}`;
    });
    if (mutated !== 1) throw new Error(`compat: numeric-format setup expected 1 mutation, got ${mutated}`);
    const r2 = diffSceneText(refText, numFormatRe.join('\n'));
    if (r2.counts['value-mismatch'] !== 0) {
      throw new Error(
        `compat: numeric-format-only diff produced value-mismatch=${r2.counts['value-mismatch']}`
      );
    }
    if (r2.counts['numeric-format'] !== 1) {
      throw new Error(
        `compat: expected exactly 1 numeric-format delta, got ${r2.counts['numeric-format']}`
      );
    }
    if (r2.byteIdentical) throw new Error('compat: numeric-format case should NOT be byte-identical');
    if (!r2.semanticallyIdentical) {
      throw new Error('compat: numeric-format case SHOULD be semantically identical');
    }

    // 3) Value-mismatch — change a fader value materially. Different number,
    //    different bytes. Should classify as value-mismatch.
    let mutated3 = 0;
    const valueRe = lines.map((line) => {
      if (mutated3 > 0) return line;
      const m = line.match(/^(\/main\/st\/mix\/fader)\s+(\d\.\d+)$/);
      if (!m) return line;
      mutated3++;
      return `${m[1]} 0.1234`;
    });
    if (mutated3 !== 1) throw new Error(`compat: value-mismatch setup expected 1 mutation, got ${mutated3}`);
    const r3 = diffSceneText(refText, valueRe.join('\n'));
    if (r3.counts['value-mismatch'] !== 1) {
      throw new Error(
        `compat: expected exactly 1 value-mismatch, got ${r3.counts['value-mismatch']} (counts=${JSON.stringify(r3.counts)})`
      );
    }
    if (r3.counts['numeric-format'] !== 0) {
      throw new Error('compat: value-mismatch case should not show as numeric-format');
    }
    if (r3.semanticallyIdentical) {
      throw new Error('compat: value-mismatch case should NOT be semantically identical');
    }

    // 4) Unknown path → passthrough. The parser stashes it; the writer
    //    re-emits it; runCompat should surface it as `passthrough-only`
    //    with a positional delta (writer puts passthrough at the trailer)
    //    but no missing-in-reemit.
    const withUnknown = refText + '\n/zzz/firmware/secret 42\n';
    const r4 = runCompat(withUnknown);
    if (r4.passthroughCount < 1) {
      throw new Error(`compat: passthrough not picked up (count=${r4.passthroughCount})`);
    }
    // The unknown path is at the bottom of the input AND at the bottom of the
    // re-emit, so positions can match — but if they don't, it should appear
    // as order-mismatch with a passthrough note, never missing-in-reemit.
    if (r4.counts['missing-in-reemit'] !== 0) {
      throw new Error(
        `compat: passthrough roundtrip lost a path (missing-in-reemit=${r4.counts['missing-in-reemit']})`
      );
    }
  }
  console.log('runCompat: OK');

  // ---------------------------------------------------------------------------
  // Input List renderer — escaping, ordering, gain/+48v lookup, hideUnused.
  // The renderer drops into `document.write` of a fresh window so HTML
  // injection through user-supplied scribble strips is the highest-value
  // thing to pin here.
  // ---------------------------------------------------------------------------
  {
    const { buildInputRows, renderInputSheetHtml, inputSourceLabel } = await import('./inputSheet');
    const { createDefaultScene } = await import('./defaultScene');

    // (a) Source-label boundaries.
    if (inputSourceLabel(0) !== 'OFF') throw new Error('inputSourceLabel(0) wrong');
    if (inputSourceLabel(1) !== 'Local 01') throw new Error('inputSourceLabel(1) wrong');
    if (inputSourceLabel(32) !== 'Local 32') throw new Error('inputSourceLabel(32) wrong');
    if (inputSourceLabel(33) !== 'Aux 1') throw new Error('inputSourceLabel(33) wrong');
    if (inputSourceLabel(48) !== 'USB 8') throw new Error('inputSourceLabel(48) wrong');
    if (inputSourceLabel(49) !== 'AES50A 1') throw new Error('inputSourceLabel(49) wrong');
    if (inputSourceLabel(999) !== '#999') throw new Error('inputSourceLabel(999) wrong');

    // (b) Build rows from a configured scene. Plant a clearly-identifiable
    //     channel and an aux input so we can verify the ordering and that
    //     CH rows precede AUX rows in the output.
    const inputScene = createDefaultScene(0, 'inputs', 'note');
    inputScene.channels[0].config.name = 'Kick';
    inputScene.channels[0].config.source = 1;
    inputScene.channels[0].config.color = 'RD';
    inputScene.channels[0].preamp.hpon = true;
    inputScene.channels[0].preamp.hpf = 80;
    inputScene.channels[0].preamp.hpslope = '12';
    inputScene.headamps[0].gain = 18;
    inputScene.headamps[0].phantom = true;
    inputScene.channels[0].grp.dca = '10100000';   // DCAs 1 + 3
    inputScene.channels[0].grp.mute = '001000';    // Mute 3
    inputScene.auxIns[0].config.name = 'iPod L';
    inputScene.auxIns[0].config.source = 33;       // Aux 1 — outside local headamp range

    const rows = buildInputRows(inputScene);
    if (rows.length !== inputScene.channels.length + inputScene.auxIns.length) {
      throw new Error(`inputSheet rows=${rows.length}, expected 32+8`);
    }
    const firstAuxIdx = rows.findIndex((r) => r.block === 'AUX');
    if (firstAuxIdx <= 0 || firstAuxIdx !== inputScene.channels.length) {
      throw new Error(`AUX block should follow CH block, found at idx ${firstAuxIdx}`);
    }
    const kick = rows[0];
    if (kick.name !== 'Kick' || kick.source !== 'Local 01') {
      throw new Error(`kick row mismatch: ${JSON.stringify(kick)}`);
    }
    if (kick.gain !== '+18.0') throw new Error(`kick gain: ${kick.gain}`);
    if (kick.phantom !== 'On') throw new Error(`kick +48V: ${kick.phantom}`);
    if (kick.hpf !== '80 Hz / 12 dB') throw new Error(`kick HPF: ${kick.hpf}`);
    if (kick.dca !== '1, 3') throw new Error(`kick DCA: ${kick.dca}`);
    if (kick.mute !== '3') throw new Error(`kick mute: ${kick.mute}`);

    // Aux input on a non-local source — gain/+48v should be "—" because the
    // value at /headamp/032 isn't operationally meaningful for an Aux source.
    const ipod = rows[firstAuxIdx];
    if (ipod.name !== 'iPod L') throw new Error(`aux row name: ${ipod.name}`);
    if (ipod.source !== 'Aux 1') throw new Error(`aux row source: ${ipod.source}`);
    if (ipod.phantom !== '—') throw new Error(`aux phantom should be —, got: ${ipod.phantom}`);
    if (ipod.gain !== '—') throw new Error(`aux gain should be —, got: ${ipod.gain}`);

    // (c) hideUnused drops rows that are both unnamed AND have source 0.
    //     The factory default scene patches every channel/aux to a sensible
    //     source by default ("Local 01" → ch1, "Aux 1" → aux1) so all 40
    //     rows count as used. To exercise the filter we zero-out every slot
    //     first, then plant just the kick + ipod again, and check that
    //     hideUnused keeps only those two.
    const filterScene = createDefaultScene(0, 'filter', '');
    for (const c of filterScene.channels) {
      c.config.source = 0;
      c.config.name = '';
    }
    for (const a of filterScene.auxIns) {
      a.config.source = 0;
      a.config.name = '';
    }
    filterScene.channels[0].config.source = 1;
    filterScene.channels[0].config.name = 'Kick';
    filterScene.auxIns[0].config.source = 33;
    filterScene.auxIns[0].config.name = 'iPod L';
    const trimmed = buildInputRows(filterScene, { hideUnused: true });
    if (trimmed.length !== 2) {
      throw new Error(`hideUnused expected 2 rows, got ${trimmed.length}`);
    }
    if (trimmed[0].name !== 'Kick' || trimmed[1].name !== 'iPod L') {
      throw new Error(`hideUnused row order wrong: ${trimmed.map((r) => r.name).join(',')}`);
    }
    // Without hideUnused it would still keep all the unused rows — the
    // unfiltered count must equal the channel + aux total.
    const unfiltered = buildInputRows(filterScene);
    if (unfiltered.length !== filterScene.channels.length + filterScene.auxIns.length) {
      throw new Error(`unfiltered length=${unfiltered.length}`);
    }

    // (d) HTML escaping — paste `<script>alert(1)</script>` into a name and
    //     verify it survives as inert text in the rendered HTML.
    const xssScene = createDefaultScene(0, 'xss', 'xss');
    xssScene.channels[0].config.name = '<script>alert("xss")</script>';
    xssScene.channels[0].config.source = 1;
    const xssHtml = renderInputSheetHtml(xssScene, { generatedAt: '2026-01-01T00:00:00Z' });
    if (xssHtml.includes('<script>alert')) {
      throw new Error('inputSheet failed to escape <script> tag in channel name');
    }
    if (!xssHtml.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;')) {
      throw new Error('inputSheet escaping output does not match expected entities');
    }

    // (e) Empty scene — every channel/aux zeroed out and unnamed, hideUnused
    //     on. Must produce zero rows so the renderer hits the "No inputs to
    //     render" empty state branch rather than a broken table.
    const emptyScene = createDefaultScene(0, 'empty', '');
    for (const c of emptyScene.channels) {
      c.config.source = 0;
      c.config.name = '';
    }
    for (const a of emptyScene.auxIns) {
      a.config.source = 0;
      a.config.name = '';
    }
    if (buildInputRows(emptyScene, { hideUnused: true }).length !== 0) {
      throw new Error('inputSheet empty-state setup did not zero everything out');
    }
    const emptyHtml = renderInputSheetHtml(emptyScene, {
      hideUnused: true,
      generatedAt: '2026-01-01T00:00:00Z',
    });
    if (!emptyHtml.includes('No inputs to render')) {
      throw new Error('inputSheet empty state missing');
    }
  }
  console.log('input sheet renderer: OK');

  // ---------------------------------------------------------------------------
  // OSC protocol — encode/decode round-trip + edge cases.
  // ---------------------------------------------------------------------------
  {
    const { encodeMessage, decodeMessage, encodeBundle, decodePacket, fArg, iArg, sArg } =
      await import('./osc/protocol');

    // (a) Round-trip a typical X32 fader-set message.
    const m1 = encodeMessage('/ch/01/mix/fader', [fArg(0.75)]);
    if (m1.length % 4 !== 0) throw new Error(`OSC packet not 4-aligned: len=${m1.length}`);
    const d1 = decodeMessage(m1);
    if (d1.address !== '/ch/01/mix/fader') throw new Error(`address: ${d1.address}`);
    if (d1.args.length !== 1 || d1.args[0].type !== 'f') {
      throw new Error('expected single float arg');
    }
    if (Math.abs((d1.args[0] as any).value - 0.75) > 1e-6) {
      throw new Error(`fader value drift: ${(d1.args[0] as any).value}`);
    }

    // (b) Mixed-type message. Strings of length divisible-by-4 still get a
    // null terminator + 3 padding bytes, so the encoder must not drop them.
    const m2 = encodeMessage('/info', [sArg('test'), iArg(7), fArg(-1.5)]);
    const d2 = decodeMessage(m2);
    if (d2.args.length !== 3) throw new Error(`expected 3 args, got ${d2.args.length}`);
    if ((d2.args[0] as any).value !== 'test') throw new Error('string arg dropped');
    if ((d2.args[1] as any).value !== 7) throw new Error('int arg dropped');
    if (Math.abs((d2.args[2] as any).value - -1.5) > 1e-6) throw new Error('float arg dropped');

    // (c) Empty-arg message — used for `/xremote` / `/info` requests.
    const m3 = encodeMessage('/xremote');
    const d3 = decodeMessage(m3);
    if (d3.address !== '/xremote') throw new Error('xremote address');
    if (d3.args.length !== 0) throw new Error(`expected 0 args, got ${d3.args.length}`);

    // (d) Bundles round-trip preserving order and timetag bits.
    const bundleBytes = encodeBundle(BigInt(1), [
      { address: '/ch/01/mix/fader', args: [fArg(0.5)] },
      { address: '/ch/02/mix/fader', args: [fArg(0.25)] },
    ]);
    const decoded = decodePacket(bundleBytes);
    if (!('bundle' in decoded) || !decoded.bundle) throw new Error('expected bundle');
    if (decoded.timetag !== BigInt(1)) throw new Error(`timetag: ${decoded.timetag}`);
    if (decoded.elements.length !== 2) throw new Error('bundle element count');
    const e0 = decoded.elements[0] as any;
    const e1 = decoded.elements[1] as any;
    if (e0.address !== '/ch/01/mix/fader' || (e0.args[0] as any).value !== 0.5) {
      throw new Error('bundle element 0 dropped');
    }
    if (e1.address !== '/ch/02/mix/fader' || (e1.args[0] as any).value !== 0.25) {
      throw new Error('bundle element 1 dropped');
    }

    // (e) Non-slash address rejected.
    let threw = false;
    try {
      encodeMessage('bad-address');
    } catch {
      threw = true;
    }
    if (!threw) throw new Error('encodeMessage should reject non-slash addresses');

    // (f) Unknown type tag rejected on decode (defends against future
    //     X32 firmware introducing tags MixMe doesn't model — better to
    //     fail loud than silently drop a parameter update).
    const malformed = new Uint8Array([
      // address: "/x"  (4 bytes: '/','x',0,0)
      0x2f, 0x78, 0x00, 0x00,
      // typetags: ",Z" + null + pad  (4 bytes)
      0x2c, 0x5a, 0x00, 0x00,
    ]);
    let mthrew = false;
    try {
      decodeMessage(malformed);
    } catch {
      mthrew = true;
    }
    if (!mthrew) throw new Error('decode should reject unknown type tag');
  }
  console.log('OSC protocol: OK');

  // ---------------------------------------------------------------------------
  // OSC client + transport — keepalive cadence, /info parsing, dispatch.
  // ---------------------------------------------------------------------------
  {
    const { OscClient } = await import('./osc/client');
    const { MockTransport } = await import('./osc/transport');
    const { encodeMessage, decodeMessage, sArg } = await import('./osc/protocol');

    // (a) Connect + /info exchange.
    const t = new MockTransport();
    const client = new OscClient(t, { enableKeepalive: false });
    await client.connect('127.0.0.1', 10023);
    if (client.state !== 'connected') throw new Error(`state: ${client.state}`);

    // First TX should be /info — emitted by connect() to probe the console.
    if (t.outbox.length < 1) throw new Error(`outbox empty after connect`);
    const firstTx = decodeMessage(t.outbox[0]);
    if (firstTx.address !== '/info') {
      throw new Error(`expected /info on connect, got ${firstTx.address}`);
    }

    // Inject a fake /info reply — args 2 & 3 are the model + firmware.
    t.inject(
      encodeMessage('/info', [
        sArg('192.168.1.10'),
        sArg('mixme-test'),
        sArg('M32R'),
        sArg('1.18'),
      ])
    );
    if (client.info.consoleName !== 'M32R') {
      throw new Error(`consoleName: ${client.info.consoleName}`);
    }
    if (client.info.firmware !== '1.18') {
      throw new Error(`firmware: ${client.info.firmware}`);
    }
    if (client.info.rxCount !== 1) throw new Error(`rxCount: ${client.info.rxCount}`);

    // (b) Subscriber dispatch — register two subs at different prefixes
    //     and verify each fires exactly when its prefix matches.
    const seenAll: string[] = [];
    const seenCh1: string[] = [];
    const unsubAll = client.subscribe('', (m) => seenAll.push(m.address));
    const unsubCh1 = client.subscribe('/ch/01', (m) => seenCh1.push(m.address));

    t.inject(encodeMessage('/ch/01/mix/fader', [{ type: 'f', value: 0.5 }]));
    t.inject(encodeMessage('/ch/02/mix/fader', [{ type: 'f', value: 0.5 }]));
    t.inject(encodeMessage('/ch/01/config/name', [sArg('Kick')]));

    if (seenAll.length !== 3) throw new Error(`seenAll: ${seenAll.length}`);
    if (seenCh1.length !== 2) throw new Error(`seenCh1: ${seenCh1.length}`);
    if (!seenCh1.every((a) => a.startsWith('/ch/01'))) {
      throw new Error(`seenCh1 leaked: ${seenCh1.join(',')}`);
    }
    unsubAll();
    unsubCh1();

    // (c) High-level helpers produce wire-correct packets.
    const txBefore = t.outbox.length;
    await client.setFader(3, 0.6);
    await client.setMute(3, true);
    await client.setName(3, 'Snare');
    const txAfter = t.outbox.length;
    if (txAfter - txBefore !== 3) throw new Error(`helpers tx: ${txAfter - txBefore}`);
    const fader = decodeMessage(t.outbox[txBefore]);
    if (fader.address !== '/ch/03/mix/fader') {
      throw new Error(`setFader address: ${fader.address}`);
    }
    if (fader.args[0]?.type !== 'f' || Math.abs((fader.args[0] as any).value - 0.6) > 1e-6) {
      throw new Error('setFader arg shape');
    }
    const mute = decodeMessage(t.outbox[txBefore + 1]);
    if (mute.address !== '/ch/03/mix/on' || (mute.args[0] as any).value !== 1) {
      throw new Error('setMute encoding');
    }
    const name = decodeMessage(t.outbox[txBefore + 2]);
    if (name.address !== '/ch/03/config/name' || (name.args[0] as any).value !== 'Snare') {
      throw new Error('setName encoding');
    }

    // (d) Disconnect transitions cleanly and clears info.
    await client.disconnect();
    // Read through `transport.state` rather than `client.state` because TS
    // narrows the getter to its earlier-asserted value within the block.
    if (t.state !== 'closed') throw new Error(`disconnect state: ${t.state}`);
    if (client.info.consoleName !== null) throw new Error('consoleName not cleared on close');

    // (e) Keepalive — with enableKeepalive on, the client should fire
    //     `/xremote` packets at the configured cadence. Use a 25ms interval
    //     so the test runs fast.
    const t2 = new MockTransport();
    const c2 = new OscClient(t2, { keepaliveMs: 25, enableKeepalive: true });
    await c2.connect('127.0.0.1', 10023);
    // Let two full intervals elapse.
    await new Promise((r) => setTimeout(r, 80));
    await c2.disconnect();
    const xremoteCount = t2.outbox
      .map((p) => decodeMessage(p))
      .filter((m) => m.address === '/xremote').length;
    if (xremoteCount < 2) {
      throw new Error(`expected ≥2 /xremote keepalives, got ${xremoteCount}`);
    }

    // (f) Failed connect surfaces error state with a useful message.
    const t3 = new MockTransport();
    t3.failOnConnect = 'simulated network error';
    const c3 = new OscClient(t3, { enableKeepalive: false });
    let cthrew = false;
    try {
      await c3.connect('1.2.3.4', 10023);
    } catch {
      cthrew = true;
    }
    if (!cthrew) throw new Error('failed connect should throw');
    if (t3.state !== 'error') throw new Error(`failed connect state: ${t3.state}`);
    if (t3.lastError !== 'simulated network error') {
      throw new Error(`lastError dropped: ${t3.lastError}`);
    }
  }
  console.log('OSC client + transport: OK');

  // ---------------------------------------------------------------------------
  // Firmware registry — header version, omitOnEmit, passthroughOnParse.
  // ---------------------------------------------------------------------------
  {
    const { writeScene } = await import('./writer');
    const { parseScene } = await import('./parser');
    const { createDefaultScene } = await import('./defaultScene');
    // We `import('./firmware/registry')` for the values only — TS rejects
    // mixing a type alias into the same destructure. The type info is
    // already carried by the registry constants themselves.
    const fw = await import('./firmware/registry');
    const { M32R_2_7, M32R_3_0_PROVISIONAL, DEFAULT_REGISTRY, getRegistry } = fw;
    type FirmwareRegistry = typeof M32R_2_7;

    // (a) Default registry is M32R_2_7 — the historical baseline.
    if (DEFAULT_REGISTRY.id !== 'm32r-2.7') {
      throw new Error(`DEFAULT_REGISTRY: ${DEFAULT_REGISTRY.id}`);
    }
    if (getRegistry('does-not-exist').id !== 'm32r-2.7') {
      throw new Error('getRegistry should fall back to M32R_2_7 for unknown ids');
    }

    // (b) Header version threads through. Writing the same scene under two
    //     registries should differ on line 1 only.
    const scene = createDefaultScene(0, 'fw test', '');
    const out27 = writeScene(scene, M32R_2_7);
    const out30 = writeScene(scene, M32R_3_0_PROVISIONAL);
    if (!out27.startsWith('#2.7# ')) throw new Error(`fw 2.7 header: ${out27.slice(0, 8)}`);
    if (!out30.startsWith('#3.0# ')) throw new Error(`fw 3.0 header: ${out30.slice(0, 8)}`);
    // The body past line 1 must be identical — no other changes between
    // the registries (today). When a real fw 3.x registry adds omits this
    // assertion will need to relax to "diffs are only the documented set".
    const body27 = out27.split('\n').slice(1).join('\n');
    const body30 = out30.split('\n').slice(1).join('\n');
    if (body27 !== body30) {
      throw new Error('fw 2.7 vs 3.0 bodies should match (no omits today)');
    }

    // (c) omitOnEmit drops matching paths. Build a synthetic registry that
    //     omits every /headamp line and verify they're gone — this stands
    //     in for the eventual real "fw X.Y omits these new nodes" rule.
    const omitHeadamps: FirmwareRegistry = {
      id: 'fake-omit',
      label: 'Fake — omits all /headamp paths',
      headerVersion: '#2.7#',
      omitOnEmit: (path: string) => path.startsWith('/headamp/'),
    };
    const omitted = writeScene(scene, omitHeadamps);
    if (omitted.includes('\n/headamp/')) {
      throw new Error('omitOnEmit registry still emitted /headamp lines');
    }
    if (!out27.includes('\n/headamp/000 ')) {
      throw new Error('baseline writeScene should have emitted /headamp/000');
    }

    // (d) passthroughOnParse — synthesize a fw-quirk path and verify the
    //     two registries differ in the warning count but not the parsed
    //     scene state. The path lands in passthrough either way.
    const fwQuirkText = writeScene(scene) + '/zzz/fw-only/quirk 99\n';
    const noisy = parseScene(fwQuirkText);   // default registry → warns
    const expected: FirmwareRegistry = {
      id: 'fake-known',
      label: 'Fake — knows /zzz is firmware-specific',
      headerVersion: '#2.7#',
      passthroughOnParse: (path: string) => path.startsWith('/zzz/'),
    };
    const quiet = parseScene(fwQuirkText, 0, expected);

    if (noisy.warnings.length === 0) {
      throw new Error('default registry should have warned about /zzz/fw-only/quirk');
    }
    if (quiet.warnings.length !== 0) {
      throw new Error(
        `expected registry should have suppressed warning, got: ${quiet.warnings.join(',')}`
      );
    }
    if (!noisy.scene.passthrough['/zzz/fw-only/quirk']) {
      throw new Error('default registry: path missing from passthrough');
    }
    if (!quiet.scene.passthrough['/zzz/fw-only/quirk']) {
      throw new Error('expected registry: path missing from passthrough (should still be preserved)');
    }
  }
  console.log('firmware registry: OK');

  // ---------------------------------------------------------------------------
  // MIDI Show Control — packet bytes, ASCII filtering, mock backend.
  // ---------------------------------------------------------------------------
  {
    const { buildMscGo, buildMscStop, buildMscResume, CommandFormat, Command } = await import(
      './midi/msc'
    );
    const { MockMidiOutput } = await import('./midi/output');

    // (a) Bare GO with a cue number — exact byte sequence is part of the
    //     contract, so we pin every byte. Receivers parse strictly.
    const go = buildMscGo(0x7F, CommandFormat.LIGHTING, { cueNumber: '1.5' });
    // F0 7F 7F 02 01 01 '1' '.' '5' F7
    const expected = [0xF0, 0x7F, 0x7F, 0x02, 0x01, 0x01, 0x31, 0x2E, 0x35, 0xF7];
    if (go.length !== expected.length) {
      throw new Error(`MSC GO len: ${go.length} (expected ${expected.length})`);
    }
    for (let i = 0; i < expected.length; i++) {
      if (go[i] !== expected[i]) {
        throw new Error(`MSC GO byte[${i}]: 0x${go[i].toString(16)} (expected 0x${expected[i].toString(16)})`);
      }
    }

    // (b) GO with cue list. Body: cueNumber 0x00 cueList — the trailing
    //     path is omitted because we didn't pass one.
    const goWithList = buildMscGo(0x7F, CommandFormat.LIGHTING, {
      cueNumber: '2.0',
      cueList: 'Q',
    });
    const expectedList = [
      0xF0, 0x7F, 0x7F, 0x02, 0x01, 0x01,
      0x32, 0x2E, 0x30,         // "2.0"
      0x00,                     // separator
      0x51,                     // "Q"
      0xF7,
    ];
    if (goWithList.length !== expectedList.length) {
      throw new Error(`MSC GO+list len mismatch: ${goWithList.length}`);
    }

    // (c) Non-printable cue number bytes are stripped — the receiver
    //     can't parse non-ASCII, and a Unicode em-dash from a paste
    //     should not crash anything.
    const goEmDash = buildMscGo(0, CommandFormat.LIGHTING, { cueNumber: '1—5' });
    // The em-dash is multi-byte UTF-8; we should see only ASCII '1' '5'.
    const goEmBytes = Array.from(goEmDash);
    const headerEnd = 6;
    const bodyBytes = goEmBytes.slice(headerEnd, goEmBytes.length - 1);
    if (bodyBytes.length !== 2 || bodyBytes[0] !== 0x31 || bodyBytes[1] !== 0x35) {
      throw new Error(`em-dash filtering wrong, body=${bodyBytes.join(',')}`);
    }

    // (d) Device id clamping — out-of-range and negative values become
    //     all-call rather than wrapping or throwing.
    const goClamp = buildMscGo(999, CommandFormat.SOUND);
    if (goClamp[2] !== 0x7F) throw new Error(`device-id clamp: ${goClamp[2]}`);
    const goNeg = buildMscGo(-1, CommandFormat.SOUND);
    if (goNeg[2] !== 0x7F) throw new Error(`device-id neg clamp: ${goNeg[2]}`);

    // (e) STOP / RESUME — body is empty, just header + command.
    const stop = buildMscStop(0x10, CommandFormat.SOUND);
    if (stop.length !== 7) throw new Error(`STOP length: ${stop.length}`);
    if (stop[5] !== Command.STOP) throw new Error(`STOP cmd byte: ${stop[5]}`);
    const resume = buildMscResume(0x10, CommandFormat.SOUND);
    if (resume[5] !== Command.RESUME) throw new Error(`RESUME cmd byte: ${resume[5]}`);

    // (f) Mock backend dispatch — selecting the mock output then sending
    //     a packet should land it in the outbox byte-identical.
    const mock = new MockMidiOutput();
    if (mock.listOutputs().length === 0) throw new Error('mock should expose at least 1 port');
    let threw = false;
    try {
      mock.send(go);
    } catch {
      threw = true;
    }
    if (!threw) throw new Error('mock send should reject when no output selected');
    await mock.selectOutput('mock:default');
    mock.send(go);
    mock.send(goWithList);
    if (mock.outbox.length !== 2) throw new Error(`mock outbox: ${mock.outbox.length}`);
    if (mock.outbox[0].length !== go.length) throw new Error('mock dispatch trimmed bytes');

    // (g) STOP / RESUME dispatch — same shape as the new panel buttons. Each
    //     emits a bodyless 7-byte packet, ends in 0xF7, and lands in the
    //     mock outbox byte-identical. We pin the command byte explicitly
    //     because the panel's "■ STOP" / "▶ RESUME" affordances depend on
    //     the wire packet matching the receiver's MSC state machine — a
    //     wrong command byte silently no-ops on the rig.
    {
      const stopPkt = buildMscStop(0x10, CommandFormat.SOUND);
      const resumePkt = buildMscResume(0x10, CommandFormat.SOUND);
      // Snapshot the outbox so we can assert "exactly two new packets land".
      const before = mock.outbox.length;
      mock.send(stopPkt);
      mock.send(resumePkt);
      const after = mock.outbox.length;
      if (after - before !== 2) {
        throw new Error(`STOP/RESUME dispatch count: ${after - before}, expected 2`);
      }
      const [stopOut, resumeOut] = [mock.outbox[after - 2], mock.outbox[after - 1]];
      if (stopOut.length !== 7 || stopOut[5] !== Command.STOP) {
        throw new Error(`STOP outbox malformed: cmd=0x${stopOut[5].toString(16)} len=${stopOut.length}`);
      }
      if (resumeOut.length !== 7 || resumeOut[5] !== Command.RESUME) {
        throw new Error(`RESUME outbox malformed: cmd=0x${resumeOut[5].toString(16)} len=${resumeOut.length}`);
      }
      // Both must be SysEx-bracketed. Receivers reject malformed sysex.
      for (const p of [stopOut, resumeOut]) {
        if (p[0] !== 0xF0 || p[p.length - 1] !== 0xF7) {
          throw new Error('STOP/RESUME packet missing SysEx framing');
        }
      }
    }
  }
  console.log('MIDI Show Control: OK');

  // ---------------------------------------------------------------------------
  // Show Mode "M" / "Shift+M" marker shortcut — verifies the store contract
  // the new ShowView keystroke handlers depend on. We can't easily exercise
  // the React keydown path itself in a Node smoke test, but every M-keystroke
  // path either calls `addShowMarker('')` (Shift+M, instant drop) or sets a
  // local `markerDraft` state (M, compose). The instant-drop path is the
  // interesting one because it round-trips through the store, normalizes
  // whitespace, and must not move the cue pointer or perturb the show clock.
  //
  // What we pin down here:
  //   - Shift+M's instant call (`addShowMarker('')`) creates a 'marker' entry
  //     with the canonical "Marker" fallback label.
  //   - The cue pointer is unchanged across the call.
  //   - The show clock is unchanged across the call (markers are not cues).
  //   - The new entry's id is unique within the log (no collision with the
  //     ring-buffer cap or pre-existing entries).
  // ---------------------------------------------------------------------------
  {
    useStore.getState().clearShowLog();
    useStore.setState({
      cueList: {
        cues: [
          { id: 'shortcut-a', number: '1.0', name: 'A', sceneSlot: -1, skip: false, notes: '' },
          { id: 'shortcut-b', number: '2.0', name: 'B', sceneSlot: -1, skip: false, notes: '' },
        ],
        pointer: 1,
        lastFired: 0,
        lastFiredAt: Date.now() - 10_000,
      },
      // Park the show clock at a known elapsed value so we can assert the
      // shortcut doesn't perturb it. We use the paused-clock shape (running
      // = false, baseElapsed = 42) which is the cleanest invariant: any
      // perturbation flips one of those fields.
      showClock: { running: false, baseElapsed: 42, startedAt: null, autoStartOnGo: true },
    });
    const beforePointer = useStore.getState().cueList.pointer;
    const beforeClock = { ...useStore.getState().showClock };

    // Simulate Shift+M's instant drop. ShowView calls
    // `useStore.getState().addShowMarker('')` which collapses to "Marker".
    const id = useStore.getState().addShowMarker('');
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error('Shift+M instant drop must return an id');
    }
    const log = useStore.getState().showLog;
    const last = log.entries.find((e) => e.id === id);
    if (!last) throw new Error('Shift+M dropped entry missing from log');
    if (last.kind !== 'marker') throw new Error(`Shift+M kind wrong: ${last.kind}`);
    if (last.label !== 'Marker') {
      throw new Error(`Shift+M label fallback wrong: ${last.label}`);
    }
    if (useStore.getState().cueList.pointer !== beforePointer) {
      throw new Error('Shift+M must not move the cue pointer');
    }
    {
      const sc = useStore.getState().showClock;
      if (sc.running !== beforeClock.running || sc.baseElapsed !== beforeClock.baseElapsed) {
        throw new Error('Shift+M must not perturb the show clock');
      }
    }

    // Drop a second marker — confirm ids are unique within the same wall-clock
    // millisecond burst (the smoke test for two back-to-back Shift+M presses).
    const id2 = useStore.getState().addShowMarker('');
    if (id2 === id) throw new Error('Shift+M repeats must produce distinct ids');

    // M-compose path — ShowView writes `markerDraft = ''` to local state and
    // doesn't touch the store until the operator hits Save. We can't drive
    // the React state from here, but we *can* verify that addShowMarker
    // accepts a non-empty label and stores it verbatim, which is exactly
    // what `commitMarker()` does after the operator types a label.
    const composedId = useStore.getState().addShowMarker('cymbal crash');
    const composed = useStore.getState().showLog.entries.find((e) => e.id === composedId);
    if (!composed || composed.label !== 'cymbal crash') {
      throw new Error('M-compose path lost typed label through addShowMarker');
    }
  }
  console.log('show-mode marker shortcut contract: OK');

  // ---------------------------------------------------------------------------
  // Marker label presets (v1.22). The chip row above the marker compose box
  // is fed by `showPrefs.markerPresets`. The clamp helper is the contract
  // boundary between hand-edited persistence blobs / sloppy editor pastes
  // and the persisted roster — so it has to enforce all the shape invariants
  // documented in scene.ts. The store action plus persistence loader bookend
  // the round-trip.
  //
  // Cases pinned:
  //   1. Empty / non-array input collapses to []  (the loader's job is to
  //      backfill defaults; the clamp itself is honest about garbage in).
  //   2. Whitespace-only entries get dropped.
  //   3. Trim is applied (leading/trailing spaces stripped).
  //   4. Per-label truncation at MARKER_PRESET_LABEL_MAX.
  //   5. Case-insensitive dedupe; first-cased entry wins.
  //   6. Hard cap at MARKER_PRESET_MAX entries; tail dropped.
  //   7. Non-string entries (numbers, booleans, null, undefined) are stringified
  //      then run through the same pipeline.
  //   8. defaultShowPrefs() seeds DEFAULT_MARKER_PRESETS so a fresh boot
  //      gets useful chips out of the box.
  //   9. setMarkerPresets store action goes through the clamp.
  //  10. Persistence loader: missing field backfills DEFAULT_MARKER_PRESETS;
  //      explicit empty array is preserved.
  // ---------------------------------------------------------------------------
  {
    const {
      clampMarkerPresets,
      DEFAULT_MARKER_PRESETS,
      emptyShowPrefs,
      MARKER_PRESET_LABEL_MAX,
      MARKER_PRESET_MAX,
    } = await import('../types/scene');

    // (1) Garbage / empty inputs.
    for (const garbage of [null, undefined, 42, 'just a string', {}, true]) {
      const got = clampMarkerPresets(garbage);
      if (!Array.isArray(got) || got.length !== 0) {
        throw new Error(`clampMarkerPresets(${JSON.stringify(garbage)}) must collapse to []`);
      }
    }

    // (2, 3) Whitespace-only dropped, trim applied.
    {
      const got = clampMarkerPresets(['  Encore  ', '   ', '', '\t', 'Set break']);
      if (got.length !== 2) throw new Error(`whitespace drop wrong: ${JSON.stringify(got)}`);
      if (got[0] !== 'Encore') throw new Error(`trim wrong: ${got[0]}`);
      if (got[1] !== 'Set break') throw new Error(`order/trim wrong: ${got[1]}`);
    }

    // (4) Per-label truncation.
    {
      const long = 'A'.repeat(MARKER_PRESET_LABEL_MAX + 5);
      const got = clampMarkerPresets([long]);
      if (got[0].length !== MARKER_PRESET_LABEL_MAX) {
        throw new Error(`truncation wrong (got len ${got[0].length}, expected ${MARKER_PRESET_LABEL_MAX})`);
      }
      if (got[0] !== 'A'.repeat(MARKER_PRESET_LABEL_MAX)) {
        throw new Error(`truncated content wrong: ${got[0]}`);
      }
    }

    // (5) Case-insensitive dedupe; first-cased entry wins.
    {
      const got = clampMarkerPresets(['Set Break', 'set break', 'SET BREAK', 'Encore']);
      if (got.length !== 2) throw new Error(`dedupe count wrong: ${JSON.stringify(got)}`);
      if (got[0] !== 'Set Break') throw new Error(`first-cased wrong: ${got[0]}`);
      if (got[1] !== 'Encore') throw new Error(`order after dedupe wrong: ${got[1]}`);
    }

    // (6) Hard cap at MARKER_PRESET_MAX.
    {
      const lots: string[] = [];
      for (let i = 0; i < MARKER_PRESET_MAX + 10; i += 1) {
        lots.push(`Label ${i}`);
      }
      const got = clampMarkerPresets(lots);
      if (got.length !== MARKER_PRESET_MAX) {
        throw new Error(`hard cap wrong: got ${got.length}, expected ${MARKER_PRESET_MAX}`);
      }
      if (got[0] !== 'Label 0' || got[MARKER_PRESET_MAX - 1] !== `Label ${MARKER_PRESET_MAX - 1}`) {
        throw new Error('cap should drop tail, not head');
      }
    }

    // (7) Non-string entries get stringified, then trimmed/dedupe'd.
    {
      const got = clampMarkerPresets([42, true, null, undefined, '42', '  true  ']);
      // 42 → '42' → trimmed/kept, then ' 42 ' (from string) collapses by case-insensitive dedupe.
      // true → 'true' → kept; '  true  ' → 'true' → dedupe.
      // null/undefined coerce to '' → dropped as whitespace.
      if (got.length !== 2 || got[0] !== '42' || got[1] !== 'true') {
        throw new Error(`stringify pipeline wrong: ${JSON.stringify(got)}`);
      }
    }

    // (8) Default ShowPrefs has the seed roster.
    {
      const sp = emptyShowPrefs();
      if (!Array.isArray(sp.markerPresets) || sp.markerPresets.length === 0) {
        throw new Error('emptyShowPrefs() must seed marker presets');
      }
      if (sp.markerPresets.length !== DEFAULT_MARKER_PRESETS.length) {
        throw new Error(
          `seeded preset count mismatch: got ${sp.markerPresets.length}, expected ${DEFAULT_MARKER_PRESETS.length}`
        );
      }
      // Every default must be present in order.
      for (let i = 0; i < DEFAULT_MARKER_PRESETS.length; i += 1) {
        if (sp.markerPresets[i] !== DEFAULT_MARKER_PRESETS[i]) {
          throw new Error(`default preset[${i}] mismatch`);
        }
      }
      // Mutating the seeded list must not mutate the frozen DEFAULT_MARKER_PRESETS.
      sp.markerPresets.push('hax');
      if ((DEFAULT_MARKER_PRESETS as unknown as string[]).includes('hax')) {
        throw new Error('emptyShowPrefs must clone the defaults, not share the frozen array');
      }
    }

    // (9) Store action goes through the clamp. Push garbage; expect cleaned.
    {
      const { useStore } = await import('./store');
      // Push a deliberately messy roster — duplicates, whitespace, oversize,
      // and over-cap. The store should persist the clamped result.
      const messy = [
        '  Set Break  ',
        'set break', // dupe (case-insensitive)
        '', // dropped
        'A'.repeat(MARKER_PRESET_LABEL_MAX + 20), // truncated
        'Encore',
        'Encore', // dupe
      ];
      // Pad to over-cap.
      while (messy.length < MARKER_PRESET_MAX + 5) {
        messy.push(`Filler ${messy.length}`);
      }
      useStore.getState().setMarkerPresets(messy);
      const got = useStore.getState().showPrefs.markerPresets;
      if (got.length > MARKER_PRESET_MAX) {
        throw new Error(`store: cap not enforced, got ${got.length}`);
      }
      if (got.indexOf('Set Break') !== 0) {
        throw new Error(`store: first cleaned entry must be 'Set Break', got ${got[0]}`);
      }
      // No duplicates after clamp.
      const seenKeys = new Set<string>();
      for (const v of got) {
        const k = v.toLowerCase();
        if (seenKeys.has(k)) throw new Error(`store: duplicate after clamp: ${v}`);
        seenKeys.add(k);
        if (v.length > MARKER_PRESET_LABEL_MAX) {
          throw new Error(`store: oversized label survived clamp: ${v.length}`);
        }
      }

      // Empty array wipes the roster.
      useStore.getState().setMarkerPresets([]);
      const cleared = useStore.getState().showPrefs.markerPresets;
      if (cleared.length !== 0) {
        throw new Error(`store: setMarkerPresets([]) failed to clear, got ${cleared.length}`);
      }

      // Restore defaults so subsequent tests don't see a zeroed roster.
      useStore.getState().setMarkerPresets([...DEFAULT_MARKER_PRESETS]);
    }

    // (10) Persistence loader — missing field backfills defaults; explicit
    //      empty array is preserved (an operator who wiped the roster
    //      shouldn't see it return on refresh). The loader is wired to
    //      `window.localStorage`, so we shim a minimal polyfill for the
    //      duration of these checks. Restored at the end so other tests
    //      that ran after this one see the original env shape.
    {
      const prevWindow = (globalThis as { window?: unknown }).window;
      const store = new Map<string, string>();
      const fakeLocalStorage = {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => store.clear(),
      };
      (globalThis as { window?: unknown }).window = { localStorage: fakeLocalStorage };

      const { loadPersisted, PERSIST_KEY } = await import('./persistence');

      function buildBlob(showPrefsPatch: unknown): string {
        return JSON.stringify({
          version: 1,
          library: { slots: new Array(100).fill(null), currentSlot: 0 },
          current: createDefaultScene(0, 'init'),
          dirty: false,
          cueList: { cues: [], pointer: -1, lastFired: -1 },
          snippetLibrary: { snippets: [] },
          tempoBpm: 120,
          recallFilter: { elements: {}, globals: {}, enabled: true },
          showLog: { entries: [], cap: 500 },
          showPrefs: showPrefsPatch,
        });
      }

      // Missing markerPresets field — should backfill defaults.
      {
        store.clear();
        store.set(PERSIST_KEY, buildBlob({ lookahead: 3, targetMs: 0 }));
        const restored = loadPersisted();
        if (!restored) throw new Error('loadPersisted returned null on missing-presets blob');
        const presets = restored.showPrefs.markerPresets;
        if (!Array.isArray(presets) || presets.length !== DEFAULT_MARKER_PRESETS.length) {
          throw new Error(
            `loader must backfill defaults when markerPresets is missing; got len=${presets?.length}`
          );
        }
        for (let i = 0; i < DEFAULT_MARKER_PRESETS.length; i += 1) {
          if (presets[i] !== DEFAULT_MARKER_PRESETS[i]) {
            throw new Error(`loader backfill[${i}] mismatch: ${presets[i]}`);
          }
        }
      }
      // Explicit empty array — preserve as empty (operator wiped the
      // roster intentionally).
      {
        store.clear();
        store.set(PERSIST_KEY, buildBlob({ lookahead: 3, targetMs: 0, markerPresets: [] }));
        const restored = loadPersisted();
        if (!restored) throw new Error('loadPersisted returned null on empty-presets blob');
        if (restored.showPrefs.markerPresets.length !== 0) {
          throw new Error('loader must preserve explicit empty marker preset list');
        }
      }
      // Garbage roster goes through the clamp.
      {
        store.clear();
        store.set(
          PERSIST_KEY,
          buildBlob({
            lookahead: 3,
            targetMs: 0,
            markerPresets: ['  encore', 'Encore', '', '   '],
          })
        );
        const restored = loadPersisted();
        if (!restored) throw new Error('loadPersisted returned null on garbage-presets blob');
        const presets = restored.showPrefs.markerPresets;
        if (presets.length !== 1 || presets[0] !== 'encore') {
          throw new Error(`loader clamp wrong: ${JSON.stringify(presets)}`);
        }
      }

      // Restore the original window shape so later tests aren't affected.
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  }
  console.log('marker label presets (v1.22): OK');

  // ---------------------------------------------------------------------------
  // v1.23 — Top-N longest gaps ("Top pacing dips" panel).
  //
  // Pure helper that surfaces the worst-N inter-cue gaps in descending order.
  // The first row is always the show's single longest gap (matching
  // computeShowStats.longestGapEndedAtId); subsequent rows are the next-longest
  // gaps. Tied gaps break by *first occurrence* — earliest-firing wins —
  // matching the same tie-break rule the rest of showStats uses, so the
  // pull-quote and the top-N row 1 always agree.
  //
  // Cases pinned:
  //   1. Empty / single-cue logs → []
  //   2. n <= 0 / non-finite n → []
  //   3. n exceeds available gaps → returns all gaps (no padding)
  //   4. Sorting: descending by gap, with stable tie-break by chronological
  //      occurrence (earlier-firing wins)
  //   5. The #1 row matches computeShowStats.longestGapEndedAtId
  //   6. Markers between cue fires are filtered (gap measured cue-to-cue)
  //   7. Out-of-order persisted entries get sorted (no negative gaps surface)
  //   8. Junk firedAt values are silently dropped, mirroring cueTimeline
  //   9. Default n is TOP_GAPS_DEFAULT_N
  //  10. JSON export carries `topGaps` array; rank-1 row matches the modal's
  //      pull-quote and respects the topGapsN option override.
  //  11. Markdown text export emits a "## Top pacing dips" section when there
  //      are at least two rows; suppressed for single-gap shows.
  // ---------------------------------------------------------------------------
  {
    const {
      topLongestGaps,
      TOP_GAPS_DEFAULT_N,
      computeShowStats: computeShowStats2,
      formatShowSummaryText: formatShowSummaryText2,
      buildShowSummaryJson,
    } = await import('./showStats');

    // (1) Empty / single-cue logs.
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      if (topLongestGaps(empty).length !== 0) {
        throw new Error('topLongestGaps(empty) must be []');
      }
      const single: ShowLog = {
        cap: 100,
        entries: [
          { id: 'c1', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        ],
      };
      if (topLongestGaps(single).length !== 0) {
        throw new Error('topLongestGaps(single-cue) must be [] (no gaps to measure)');
      }
    }

    // (2) n <= 0 / non-finite → [].
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'b', firedAt: 4000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        ],
      };
      for (const n of [0, -1, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
        const got = topLongestGaps(log, n as number);
        if (n === Number.POSITIVE_INFINITY) {
          // Infinity is finite=false; we treat it as "no override" → 0 → [].
          if (got.length !== 0) {
            throw new Error(`topLongestGaps(log, Infinity)=${got.length}, expected []`);
          }
          continue;
        }
        if (got.length !== 0) {
          throw new Error(`topLongestGaps(log, ${n}) must be [], got len=${got.length}`);
        }
      }
    }

    // (3) n exceeds available gaps — returns every gap, no padding.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'b', firedAt: 4000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' }, // gap 3000
          { id: 'c', firedAt: 7000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' }, // gap 3000
        ],
      };
      const got = topLongestGaps(log, 50);
      if (got.length !== 2) {
        throw new Error(`n>gaps: got=${got.length}, expected 2 (no padding)`);
      }
    }

    // (4, 5) Sorting + tie-break + rank-1 matches computeShowStats.
    // Five gaps of varying sizes including a tie at the second-longest.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1_000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'b', firedAt: 4_000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' }, // gap 3000
          { id: 'c', firedAt: 14_000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' }, // gap 10000 (longest)
          { id: 'd', firedAt: 19_000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D' }, // gap 5000
          { id: 'e', firedAt: 24_000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'E' }, // gap 5000 (tie)
          { id: 'f', firedAt: 24_500, showElapsed: 0, kind: 'cue', cueNumber: '6.0', label: 'F' }, // gap 500
        ],
      };
      const stats = computeShowStats2(log);
      const got = topLongestGaps(log, 5);
      if (got.length !== 5) throw new Error(`expected 5 rows, got ${got.length}`);
      // Ranks must be 1..5 in array order.
      for (let i = 0; i < got.length; i++) {
        if (got[i].rank !== i + 1) {
          throw new Error(`row ${i} rank=${got[i].rank}, expected ${i + 1}`);
        }
      }
      // Sorted descending.
      for (let i = 1; i < got.length; i++) {
        if (got[i].gapMs > got[i - 1].gapMs) {
          throw new Error(`top-N not sorted desc at ${i}: ${got[i - 1].gapMs} → ${got[i].gapMs}`);
        }
      }
      // Rank 1 is the longest gap and matches stats.longestGapEndedAtId.
      if (got[0].entryId !== stats.longestGapEndedAtId) {
        throw new Error(
          `rank-1 entryId=${got[0].entryId}, expected ${stats.longestGapEndedAtId}`
        );
      }
      if (got[0].entryId !== 'c' || got[0].gapMs !== 10000) {
        throw new Error(`rank-1 wrong: ${JSON.stringify(got[0])}`);
      }
      // Tie at 5000ms — earlier-firing 'd' must come before later-firing 'e'.
      const dIdx = got.findIndex((r) => r.entryId === 'd');
      const eIdx = got.findIndex((r) => r.entryId === 'e');
      if (dIdx < 0 || eIdx < 0) throw new Error('tied rows missing');
      if (dIdx >= eIdx) {
        throw new Error(
          `tie-break: 'd' (earlier) must precede 'e' (later); got d=${dIdx} e=${eIdx}`
        );
      }
      // Cap of 3 returns only the top 3.
      const got3 = topLongestGaps(log, 3);
      if (got3.length !== 3) throw new Error(`cap=3 length=${got3.length}`);
      if (got3[0].entryId !== 'c') throw new Error('cap=3 row 1 wrong');
    }

    // (6) Markers between cue fires don't split the gap. The gap from a→b
    // measures across the marker, not interrupted by it.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1_000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'mk', firedAt: 3_000, showElapsed: 0, kind: 'marker', label: 'crowd cheer' },
          { id: 'b', firedAt: 5_000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        ],
      };
      const got = topLongestGaps(log, 5);
      if (got.length !== 1) {
        throw new Error(`marker filter: rows=${got.length}, expected 1`);
      }
      if (got[0].gapMs !== 4000) {
        throw new Error(`marker filter gap=${got[0].gapMs}, expected 4000 (cue-to-cue, ignoring marker)`);
      }
    }

    // (7) Out-of-order persisted entries get sorted; gaps never go negative.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'late', firedAt: 5_000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
          { id: 'early', firedAt: 1_000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
        ],
      };
      const got = topLongestGaps(log, 5);
      if (got.length !== 1) throw new Error(`oo length=${got.length}`);
      if (got[0].entryId !== 'late' || got[0].gapMs !== 4000) {
        throw new Error(`out-of-order sort failed: ${JSON.stringify(got[0])}`);
      }
    }

    // (8) Junk firedAt values silently dropped from the gap walk.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1_000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'junk', firedAt: Number.NaN, showElapsed: 0, kind: 'cue', cueNumber: 'x', label: 'X' },
          { id: 'b', firedAt: 6_000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        ],
      };
      const got = topLongestGaps(log, 5);
      if (got.length !== 1) throw new Error(`junk filter rows=${got.length}`);
      if (got[0].entryId !== 'b' || got[0].gapMs !== 5000) {
        throw new Error(`junk filter wrong row/gap: ${JSON.stringify(got[0])}`);
      }
    }

    // (9) Default n is TOP_GAPS_DEFAULT_N.
    {
      // 6 cues → 5 gaps (matches default cap exactly).
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: '1', firedAt: 1_000, showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'a' },
          { id: '2', firedAt: 2_000, showElapsed: 0, kind: 'cue', cueNumber: '2', label: 'b' },
          { id: '3', firedAt: 3_500, showElapsed: 0, kind: 'cue', cueNumber: '3', label: 'c' },
          { id: '4', firedAt: 6_500, showElapsed: 0, kind: 'cue', cueNumber: '4', label: 'd' },
          { id: '5', firedAt: 7_000, showElapsed: 0, kind: 'cue', cueNumber: '5', label: 'e' },
          { id: '6', firedAt: 8_000, showElapsed: 0, kind: 'cue', cueNumber: '6', label: 'f' },
        ],
      };
      const got = topLongestGaps(log);
      if (got.length !== Math.min(5, TOP_GAPS_DEFAULT_N)) {
        throw new Error(`default n: rows=${got.length}, expected ${TOP_GAPS_DEFAULT_N}`);
      }
      if (TOP_GAPS_DEFAULT_N !== 5) {
        throw new Error(`TOP_GAPS_DEFAULT_N=${TOP_GAPS_DEFAULT_N}, expected 5 (panel convention)`);
      }
    }

    // (10) JSON export carries topGaps; default cap matches; override works.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1_000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'b', firedAt: 4_000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: 'VOX' },
          { id: 'c', firedAt: 14_000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
          { id: 'd', firedAt: 14_500, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D' },
        ],
      };
      const slotNames: (string | null)[] = new Array(100).fill(null);
      const built = buildShowSummaryJson(log, slotNames, { now: new Date(0) });
      if (!Array.isArray(built.topGaps)) {
        throw new Error('JSON export missing topGaps array');
      }
      // 3 gaps total; default cap is 5 → all 3 emitted.
      if (built.topGaps.length !== 3) {
        throw new Error(`default JSON topGaps length=${built.topGaps.length}, expected 3`);
      }
      // Rank 1 lines up with the modal's pull-quote.
      if (built.topGaps[0].cueId !== 'c') {
        throw new Error(`JSON rank-1 cueId=${built.topGaps[0].cueId}, expected 'c'`);
      }
      if (built.topGaps[0].gapMs !== 10000) {
        throw new Error(`JSON rank-1 gap=${built.topGaps[0].gapMs}`);
      }
      // VOX category gets resolved through cueCategory.
      const voxRow = built.topGaps.find((r) => r.cueId === 'b');
      if (!voxRow) throw new Error('JSON missing VOX row');
      if (voxRow.cueCategory !== 'VOX') {
        throw new Error(`JSON cueCategory=${voxRow.cueCategory}, expected VOX`);
      }
      // Override cap.
      const capped = buildShowSummaryJson(log, slotNames, { now: new Date(0), topGapsN: 1 });
      if (capped.topGaps.length !== 1) {
        throw new Error(`JSON topGapsN=1 length=${capped.topGaps.length}`);
      }
      if (capped.topGaps[0].cueId !== 'c') {
        throw new Error('JSON topGapsN=1 wrong row');
      }
      // topGapsN=0 suppresses the array entirely.
      const zero = buildShowSummaryJson(log, slotNames, { now: new Date(0), topGapsN: 0 });
      if (zero.topGaps.length !== 0) {
        throw new Error(`JSON topGapsN=0 length=${zero.topGaps.length}`);
      }
      // Schema version unchanged (additive field).
      if (built.schema !== 'mixme-show-summary-v1') {
        throw new Error(`schema bumped unexpectedly: ${built.schema}`);
      }
    }

    // (11) Markdown text export includes a "Top pacing dips" section when
    // at least two rows are present, and suppresses it for single-gap shows.
    {
      const slotNames: (string | null)[] = new Array(100).fill(null);
      // Single gap → section suppressed.
      const oneGap: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 4000, showElapsed: 0, kind: 'cue', cueNumber: '2', label: 'B' },
        ],
      };
      const text1 = formatShowSummaryText2(oneGap, slotNames);
      if (text1.includes('Top pacing dips')) {
        throw new Error('single-gap markdown should suppress Top pacing dips section');
      }
      // Multi-gap → section appears with rank lines.
      const multi: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 4000, showElapsed: 0, kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 14000, showElapsed: 0, kind: 'cue', cueNumber: '3', label: 'Encore', cueCategory: 'VOX' },
        ],
      };
      const text = formatShowSummaryText2(multi, slotNames);
      if (!text.includes('## Top pacing dips')) {
        throw new Error('multi-gap markdown missing Top pacing dips heading');
      }
      // Rank 1 is the longest gap (10s) ending at "Encore", with VOX section
      // tag. fmtGap renders 10000ms as "0:10" (>=10s rolls into m:ss form),
      // so the assertion has to match that vocabulary exactly.
      if (!text.includes('1. 0:10 before cue 3 — Encore [VOX]')) {
        throw new Error(
          `markdown rank-1 line missing/wrong:\n${text.split('\n').filter((l) => /^\d+\./.test(l)).join('\n')}`
        );
      }
      // topGapsN=0 suppresses the section entirely.
      const zero = formatShowSummaryText2(multi, slotNames, { topGapsN: 0 });
      if (zero.includes('Top pacing dips')) {
        throw new Error('topGapsN=0 should suppress markdown Top pacing dips section');
      }
    }
  }
  console.log('top longest gaps (v1.23): OK');

  // ---------------------------------------------------------------------------
  // v1.24 — Marker-in-gap correlation.
  //
  // Each top-pacing-dip row carries a `markers` array of operator markers that
  // landed *strictly* between the gap's start cue fire and end cue fire. Lets
  // the modal, markdown, JSON, and printable HTML answer "was this stretch
  // explained?" — a 3-minute gap with a "Set break" marker reads differently
  // than a 3-minute gap with no markers.
  //
  // Cases pinned:
  //   1. markersWithinInterval: empty log / degenerate interval → []
  //   2. Strict boundary semantics — markers exactly at start/end excluded
  //   3. Markers strictly inside included, sorted by firedAt ascending
  //   4. Cue-kind entries in the interval are ignored (we only match markers)
  //   5. Junk firedAt (NaN / negative / non-finite) silently filtered
  //   6. topLongestGaps row.markers populated with sorted markers in the gap
  //   7. Rows with no markers in their gap → empty array (not undefined)
  //   8. Modal-equivalent row.prevFiredAt set to predecessor cue's firedAt
  //   9. JSON export carries the markers sub-array on each topGaps row,
  //      with ISO firedAt and null-when-no-clock showElapsedMs convention
  //  10. Markdown export emits "↳ marker" sub-lines under each gap row
  // ---------------------------------------------------------------------------
  {
    const {
      markersWithinInterval,
      topLongestGaps: topLongestGaps2,
      formatShowSummaryText: fmtTextV24,
      buildShowSummaryJson: buildJsonV24,
    } = await import('./showStats');

    // (1) Empty log / degenerate interval.
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      if (markersWithinInterval(empty, 0, 1000).length !== 0) {
        throw new Error('markersWithinInterval(empty) must be []');
      }
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'm', firedAt: 500, showElapsed: 0, kind: 'marker', label: 'set break' },
        ],
      };
      // end <= start collapses to []
      if (markersWithinInterval(log, 1000, 1000).length !== 0) {
        throw new Error('degenerate interval (end == start) must be []');
      }
      if (markersWithinInterval(log, 1000, 500).length !== 0) {
        throw new Error('inverted interval (end < start) must be []');
      }
      // non-finite bounds → []
      if (markersWithinInterval(log, Number.NaN, 1000).length !== 0) {
        throw new Error('NaN start must be []');
      }
      if (markersWithinInterval(log, 0, Number.POSITIVE_INFINITY).length !== 0) {
        throw new Error('Infinity end must be []');
      }
    }

    // (2) Strict boundary semantics — markers exactly at start or end are
    // excluded. The intent: a marker that lands at exactly the same instant
    // as a cue fire reads as "the cue's moment", not as "inside the gap".
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'mk_at_start', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'edge-start' },
          { id: 'mk_inside',   firedAt: 1500, showElapsed: 0, kind: 'marker', label: 'inside'   },
          { id: 'mk_at_end',   firedAt: 2000, showElapsed: 0, kind: 'marker', label: 'edge-end' },
        ],
      };
      const got = markersWithinInterval(log, 1000, 2000);
      if (got.length !== 1) {
        throw new Error(`strict bounds: rows=${got.length}, expected 1 (only mk_inside)`);
      }
      if (got[0].id !== 'mk_inside') {
        throw new Error(`strict bounds: got id=${got[0].id}, expected mk_inside`);
      }
    }

    // (3) Multiple markers strictly inside, sorted ascending by firedAt.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'm3', firedAt: 1800, showElapsed: 800, kind: 'marker', label: 'late' },
          { id: 'm1', firedAt: 1100, showElapsed: 100, kind: 'marker', label: 'early' },
          { id: 'm2', firedAt: 1400, showElapsed: 400, kind: 'marker', label: 'middle' },
        ],
      };
      const got = markersWithinInterval(log, 1000, 2000);
      if (got.length !== 3) throw new Error(`expected 3 markers, got ${got.length}`);
      const ids = got.map((m) => m.id).join(',');
      if (ids !== 'm1,m2,m3') {
        throw new Error(`sort order wrong: ${ids}, expected m1,m2,m3`);
      }
    }

    // (4) Cue-kind entries inside the interval don't get returned.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'cue_inside', firedAt: 1500, showElapsed: 500, kind: 'cue', cueNumber: '2', label: 'C' },
          { id: 'mk_inside',  firedAt: 1700, showElapsed: 700, kind: 'marker', label: 'M'   },
        ],
      };
      const got = markersWithinInterval(log, 1000, 2000);
      if (got.length !== 1) {
        throw new Error(`cue-filter: rows=${got.length}, expected 1`);
      }
      if (got[0].id !== 'mk_inside') {
        throw new Error(`cue-filter: id=${got[0].id}, expected mk_inside`);
      }
    }

    // (5) Junk firedAt silently filtered.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'nan',   firedAt: Number.NaN, showElapsed: 0, kind: 'marker', label: 'nan'   },
          { id: 'neg',   firedAt: -10,        showElapsed: 0, kind: 'marker', label: 'neg'   },
          { id: 'good',  firedAt: 1500,       showElapsed: 0, kind: 'marker', label: 'good'  },
        ],
      };
      const got = markersWithinInterval(log, 1000, 2000);
      if (got.length !== 1 || got[0].id !== 'good') {
        throw new Error(`junk-firedAt filter: ${JSON.stringify(got)}`);
      }
    }

    // (6, 7, 8) topLongestGaps wires markers + prevFiredAt onto each row.
    // Rows with no markers in their gap get an empty array (not undefined).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1_000,  showElapsed: 0,    kind: 'cue', cueNumber: '1', label: 'A' },
          // gap a→b is 10s; one marker drops at 4s into it
          { id: 'mk_in_ab', firedAt: 5_000, showElapsed: 4_000, kind: 'marker', label: 'set break', note: 'between songs' },
          { id: 'b', firedAt: 11_000, showElapsed: 10_000, kind: 'cue', cueNumber: '2', label: 'B' },
          // gap b→c is 2s; no markers inside
          { id: 'c', firedAt: 13_000, showElapsed: 12_000, kind: 'cue', cueNumber: '3', label: 'C' },
          // gap c→d is 6s; two markers inside (out-of-order persisted)
          { id: 'mk_late_cd',  firedAt: 18_500, showElapsed: 17_500, kind: 'marker', label: 'crowd cheer' },
          { id: 'mk_early_cd', firedAt: 14_500, showElapsed: 13_500, kind: 'marker', label: 'FOH gain ride' },
          { id: 'd', firedAt: 19_000, showElapsed: 18_000, kind: 'cue', cueNumber: '4', label: 'D' },
        ],
      };
      const got = topLongestGaps2(log, 5);
      // 3 gaps total: a→b (10s), c→d (6s), b→c (2s).
      if (got.length !== 3) throw new Error(`expected 3 rows, got ${got.length}`);

      // Rank 1: a→b, gap 10s, marker mk_in_ab inside, prev = a.firedAt.
      const r1 = got[0];
      if (r1.entryId !== 'b' || r1.gapMs !== 10_000) {
        throw new Error(`rank-1 wrong: ${JSON.stringify(r1)}`);
      }
      if (r1.prevFiredAt !== 1_000) {
        throw new Error(`rank-1 prevFiredAt=${r1.prevFiredAt}, expected 1000`);
      }
      if (r1.markers.length !== 1 || r1.markers[0].id !== 'mk_in_ab') {
        throw new Error(`rank-1 markers wrong: ${JSON.stringify(r1.markers)}`);
      }
      if (r1.markers[0].note !== 'between songs') {
        throw new Error(`rank-1 marker note dropped: ${r1.markers[0].note}`);
      }

      // Rank 2: c→d, gap 6s, two markers in chronological order.
      const r2 = got[1];
      if (r2.entryId !== 'd' || r2.gapMs !== 6_000) {
        throw new Error(`rank-2 wrong: ${JSON.stringify(r2)}`);
      }
      if (r2.markers.length !== 2) {
        throw new Error(`rank-2 markers length=${r2.markers.length}, expected 2`);
      }
      // Earlier-firing marker comes first regardless of insertion order.
      if (r2.markers[0].id !== 'mk_early_cd' || r2.markers[1].id !== 'mk_late_cd') {
        throw new Error(`rank-2 marker order: ${r2.markers.map((m) => m.id).join(',')}`);
      }

      // Rank 3: b→c, gap 2s, no markers in the interval.
      const r3 = got[2];
      if (r3.entryId !== 'c' || r3.gapMs !== 2_000) {
        throw new Error(`rank-3 wrong: ${JSON.stringify(r3)}`);
      }
      // Empty array, not undefined — every row carries the field uniformly.
      if (!Array.isArray(r3.markers)) {
        throw new Error(`rank-3 markers must be an array, got ${typeof r3.markers}`);
      }
      if (r3.markers.length !== 0) {
        throw new Error(`rank-3 markers should be empty, got ${r3.markers.length}`);
      }
    }

    // (9) JSON export carries markers on each topGaps row with the JSON
    // schema's ISO firedAt + null-when-no-clock conventions.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1_000,  showElapsed: 0,      kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'mk_known', firedAt: 4_000,  showElapsed: 3_000, kind: 'marker', label: 'with clock' },
          { id: 'mk_noclk', firedAt: 6_000,  showElapsed: -1,    kind: 'marker', label: 'pre-show' },
          { id: 'b', firedAt: 11_000, showElapsed: 10_000, kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 13_000, showElapsed: 12_000, kind: 'cue', cueNumber: '3', label: 'C' },
        ],
      };
      const slotNames: (string | null)[] = new Array(100).fill(null);
      const built = buildJsonV24(log, slotNames, { now: new Date(0) });
      const r1 = built.topGaps.find((r) => r.cueId === 'b');
      if (!r1) throw new Error('JSON missing rank-1 row for cue b');
      if (!Array.isArray(r1.markers) || r1.markers.length !== 2) {
        throw new Error(`JSON rank-1 markers length=${r1.markers?.length}, expected 2`);
      }
      // ISO firedAt (string), not raw ms.
      if (typeof r1.markers[0].firedAt !== 'string' || !r1.markers[0].firedAt.includes('T')) {
        throw new Error(`JSON marker firedAt should be ISO string, got ${r1.markers[0].firedAt}`);
      }
      // null-when-no-clock for showElapsedMs.
      const noClk = r1.markers.find((m) => m.id === 'mk_noclk');
      if (!noClk) throw new Error('JSON missing pre-show marker');
      if (noClk.showElapsedMs !== null) {
        throw new Error(`JSON marker showElapsedMs=${noClk.showElapsedMs}, expected null for -1 elapsed`);
      }
      // Real elapsed ms preserved when known.
      const known = r1.markers.find((m) => m.id === 'mk_known');
      if (!known) throw new Error('JSON missing with-clock marker');
      if (known.showElapsedMs !== 3000) {
        throw new Error(`JSON marker showElapsedMs=${known.showElapsedMs}, expected 3000`);
      }
      // Schema unchanged — marker field is additive in v1.
      if (built.schema !== 'mixme-show-summary-v1') {
        throw new Error(`schema bumped unexpectedly: ${built.schema}`);
      }
      // Empty rows have empty arrays, not undefined.
      const r2 = built.topGaps.find((r) => r.cueId === 'c');
      if (!r2) throw new Error('JSON missing rank-2 row for cue c');
      if (!Array.isArray(r2.markers) || r2.markers.length !== 0) {
        throw new Error(`JSON rank-2 markers should be empty array, got ${JSON.stringify(r2.markers)}`);
      }
    }

    // (10) Markdown export emits "↳ marker" sub-lines under each gap row.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1_000,  showElapsed: 0,      kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'mk', firedAt: 4_000, showElapsed: 3_000, kind: 'marker', label: 'set break' },
          { id: 'b', firedAt: 11_000, showElapsed: 10_000, kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 13_000, showElapsed: 12_000, kind: 'cue', cueNumber: '3', label: 'C' },
        ],
      };
      const slotNames: (string | null)[] = new Array(100).fill(null);
      const md = fmtTextV24(log, slotNames);
      // Rank-1 row line is followed by a "↳ marker" sub-line.
      if (!md.includes('1. 0:10 before cue 2 — B')) {
        throw new Error('markdown missing rank-1 line');
      }
      if (!md.includes('↳ marker') || !md.includes('set break')) {
        throw new Error(`markdown missing marker sub-line:\n${md}`);
      }
      // The sub-line is positioned beneath the parent row, not in a separate
      // paragraph. Find the rank-1 line index and check the next non-blank
      // line is the marker line.
      const lines = md.split('\n');
      const rankLineIdx = lines.findIndex((l) => l.startsWith('1. 0:10 before'));
      if (rankLineIdx < 0) throw new Error('rank-1 line index not found');
      const next = lines[rankLineIdx + 1];
      if (!next || !next.includes('↳ marker') || !next.includes('set break')) {
        throw new Error(`markdown sub-line not adjacent to parent: next='${next}'`);
      }
    }
  }
  console.log('marker-in-gap correlation (v1.24): OK');

  // ---------------------------------------------------------------------------
  // v1.25 — Marker frequency aggregator ("Top markers used").
  //
  // Symmetric to v1.23's topLongestGaps: turns the marker side of the show
  // log into a top-N panel for the post-show debrief. We pin:
  //
  //   1. Empty log / no-marker log → []
  //   2. Cap (n) clamping: n<=0 → []; n=Infinity / NaN → []; n=2.7 → 2 rows
  //   3. Counts and ordering: most-used label leads
  //   4. Tie-break on count: earlier first-fire wins
  //   5. Trim + blank-label filtering ("set break" == " set break "; "" filtered)
  //   6. lastNote captures the most recent non-empty note for a label
  //   7. Out-of-order persisted entries don't rewind first/last firedAt
  //   8. JSON export: ISO firedAt, null-when-no-clock showElapsedMs, additive
  //      schema (still v1)
  //   9. Default cap matches TOP_MARKERS_DEFAULT_N (5)
  // ---------------------------------------------------------------------------
  {
    const {
      topMarkerLabels,
      TOP_MARKERS_DEFAULT_N,
      buildShowSummaryJson: buildJsonV25,
    } = await import('./showStats');

    // (1) Empty log / no markers in log.
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      if (topMarkerLabels(empty, 5).length !== 0) {
        throw new Error('topMarkerLabels(empty) must be []');
      }
      const cuesOnly: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '2', label: 'B' },
        ],
      };
      if (topMarkerLabels(cuesOnly, 5).length !== 0) {
        throw new Error('topMarkerLabels(cuesOnly) must be []');
      }
    }

    // (2) Cap clamping.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'm1', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'set break' },
          { id: 'm2', firedAt: 2000, showElapsed: 0, kind: 'marker', label: 'crowd cheer' },
          { id: 'm3', firedAt: 3000, showElapsed: 0, kind: 'marker', label: 'foh ride' },
        ],
      };
      if (topMarkerLabels(log, 0).length !== 0) {
        throw new Error('topMarkerLabels(.., 0) must be []');
      }
      if (topMarkerLabels(log, -3).length !== 0) {
        throw new Error('topMarkerLabels(.., -3) must be []');
      }
      if (topMarkerLabels(log, Number.POSITIVE_INFINITY).length !== 0) {
        throw new Error('topMarkerLabels(.., Infinity) must be []');
      }
      if (topMarkerLabels(log, Number.NaN).length !== 0) {
        throw new Error('topMarkerLabels(.., NaN) must be []');
      }
      // Floored: 2.7 → 2 rows, not 3.
      const got = topMarkerLabels(log, 2.7);
      if (got.length !== 2) {
        throw new Error(`floor(2.7) → 2 rows expected, got ${got.length}`);
      }
    }

    // (3) Counts and ordering — most-used label leads, ranks 1-based.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          // "set break" appears 3x; "crowd cheer" 2x; "foh ride" 1x.
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'set break' },
          { id: 'b', firedAt: 2000, showElapsed: 0, kind: 'marker', label: 'crowd cheer' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'marker', label: 'set break' },
          { id: 'd', firedAt: 4000, showElapsed: 0, kind: 'marker', label: 'foh ride' },
          { id: 'e', firedAt: 5000, showElapsed: 0, kind: 'marker', label: 'crowd cheer' },
          { id: 'f', firedAt: 6000, showElapsed: 0, kind: 'marker', label: 'set break' },
        ],
      };
      const got = topMarkerLabels(log, 5);
      if (got.length !== 3) throw new Error(`expected 3 rows, got ${got.length}`);
      if (got[0].label !== 'set break' || got[0].count !== 3 || got[0].rank !== 1) {
        throw new Error(`rank-1 wrong: ${JSON.stringify(got[0])}`);
      }
      if (got[1].label !== 'crowd cheer' || got[1].count !== 2 || got[1].rank !== 2) {
        throw new Error(`rank-2 wrong: ${JSON.stringify(got[1])}`);
      }
      if (got[2].label !== 'foh ride' || got[2].count !== 1 || got[2].rank !== 3) {
        throw new Error(`rank-3 wrong: ${JSON.stringify(got[2])}`);
      }
      // First/last firedAt span the bucket's chronological range.
      if (got[0].firstFiredAt !== 1000 || got[0].lastFiredAt !== 6000) {
        throw new Error(`set-break first/last firedAt off: ${got[0].firstFiredAt}..${got[0].lastFiredAt}`);
      }
    }

    // (4) Tie-break on count: earlier first-fire wins.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          // "later" fires first at 1000, then 5000 — total 2 drops.
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'later' },
          { id: 'b', firedAt: 2000, showElapsed: 0, kind: 'marker', label: 'earlier' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'marker', label: 'earlier' },
          { id: 'd', firedAt: 5000, showElapsed: 0, kind: 'marker', label: 'later' },
        ],
      };
      const got = topMarkerLabels(log, 5);
      // Both labels have count=2. The label whose FIRST drop fired earliest
      // (firstFiredAt=1000 → "later") wins the tie.
      if (got.length !== 2) throw new Error(`expected 2 rows, got ${got.length}`);
      if (got[0].label !== 'later') {
        throw new Error(`tie-break: rank-1 should be "later", got "${got[0].label}"`);
      }
      if (got[1].label !== 'earlier') {
        throw new Error(`tie-break: rank-2 should be "earlier", got "${got[1].label}"`);
      }
    }

    // (5) Trim + blank-label filtering.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'set break' },
          { id: 'b', firedAt: 2000, showElapsed: 0, kind: 'marker', label: ' set break ' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'marker', label: '' },
          { id: 'd', firedAt: 4000, showElapsed: 0, kind: 'marker', label: '   ' },
        ],
      };
      const got = topMarkerLabels(log, 5);
      // Only the merged "set break" bucket survives; the two blank-label
      // entries are filtered out entirely.
      if (got.length !== 1) {
        throw new Error(`expected 1 row, got ${got.length}: ${JSON.stringify(got)}`);
      }
      if (got[0].label !== 'set break') {
        throw new Error(`label not trimmed: "${got[0].label}"`);
      }
      if (got[0].count !== 2) {
        throw new Error(`expected count=2 after trim merge, got ${got[0].count}`);
      }
    }

    // (6) lastNote captures the most recent non-empty note for a label.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'set break', note: 'first take' },
          { id: 'b', firedAt: 2000, showElapsed: 0, kind: 'marker', label: 'set break', note: '' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'marker', label: 'set break', note: 'final take' },
          // A later drop with no note must NOT clear the captured lastNote.
          { id: 'd', firedAt: 4000, showElapsed: 0, kind: 'marker', label: 'set break' },
        ],
      };
      const got = topMarkerLabels(log, 5);
      if (got.length !== 1) throw new Error(`expected 1 row, got ${got.length}`);
      if (got[0].lastNote !== 'final take') {
        throw new Error(`lastNote mis-captured: "${got[0].lastNote}"`);
      }
      // A label that never had a note → lastNote undefined.
      const log2: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'no note' },
        ],
      };
      const got2 = topMarkerLabels(log2, 5);
      if (got2[0].lastNote !== undefined) {
        throw new Error(`lastNote should be undefined, got ${got2[0].lastNote}`);
      }
    }

    // (7) Out-of-order persisted entries: first/last firedAt clamp to extremes.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          // Persisted out of chronological order; helper must still report
          // first=1000, last=9000 across all drops with this label.
          { id: 'mid',  firedAt: 5000, showElapsed: 0, kind: 'marker', label: 'set break' },
          { id: 'last', firedAt: 9000, showElapsed: 0, kind: 'marker', label: 'set break' },
          { id: 'first',firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'set break' },
        ],
      };
      const got = topMarkerLabels(log, 5);
      if (got[0].firstFiredAt !== 1000) {
        throw new Error(`first firedAt mis-tracked: ${got[0].firstFiredAt}`);
      }
      if (got[0].lastFiredAt !== 9000) {
        throw new Error(`last firedAt mis-tracked: ${got[0].lastFiredAt}`);
      }
    }

    // (8) JSON export shape: ISO firedAt, null-when-no-clock showElapsedMs,
    // additive schema (still v1).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 500,  kind: 'marker', label: 'set break', note: 'with clock' },
          { id: 'b', firedAt: 2000, showElapsed: -1,   kind: 'marker', label: 'set break' },
          { id: 'c', firedAt: 3000, showElapsed: 1500, kind: 'marker', label: 'crowd cheer' },
          // Need at least one cue or two so the surrounding JSON shape is valid.
          { id: 'cu', firedAt: 4000, showElapsed: 3000, kind: 'cue', cueNumber: '1', label: 'one' },
        ],
      };
      const slotNames: (string | null)[] = new Array(100).fill(null);
      const built = buildJsonV25(log, slotNames, { now: new Date(0) });
      if (!Array.isArray(built.topMarkers)) {
        throw new Error('JSON missing topMarkers array');
      }
      if (built.topMarkers.length !== 2) {
        throw new Error(`expected 2 topMarkers rows, got ${built.topMarkers.length}`);
      }
      if (built.topMarkers[0].label !== 'set break' || built.topMarkers[0].count !== 2) {
        throw new Error(`JSON rank-1 wrong: ${JSON.stringify(built.topMarkers[0])}`);
      }
      // ISO firedAt strings, not raw ms.
      const firstISO = built.topMarkers[0].firstFiredAt;
      if (typeof firstISO !== 'string' || !firstISO.includes('T')) {
        throw new Error(`firstFiredAt should be ISO string, got ${firstISO}`);
      }
      // null-when-no-clock for show elapsed: the latest "set break" drop had
      // showElapsed=-1, so lastShowElapsedMs collapses to null.
      if (built.topMarkers[0].lastShowElapsedMs !== null) {
        throw new Error(`lastShowElapsedMs should be null for -1 elapsed, got ${built.topMarkers[0].lastShowElapsedMs}`);
      }
      // Real elapsed ms preserved when known on the first drop.
      if (built.topMarkers[0].firstShowElapsedMs !== 500) {
        throw new Error(`firstShowElapsedMs should preserve 500, got ${built.topMarkers[0].firstShowElapsedMs}`);
      }
      // Additive schema — still v1.
      if (built.schema !== 'mixme-show-summary-v1') {
        throw new Error(`schema bumped unexpectedly: ${built.schema}`);
      }
      // topMarkersN = 1 only emits one row.
      const built1 = buildJsonV25(log, slotNames, { now: new Date(0), topMarkersN: 1 });
      if (built1.topMarkers.length !== 1) {
        throw new Error(`topMarkersN=1 should emit 1 row, got ${built1.topMarkers.length}`);
      }
      // topMarkersN = 0 emits no rows.
      const built0 = buildJsonV25(log, slotNames, { now: new Date(0), topMarkersN: 0 });
      if (built0.topMarkers.length !== 0) {
        throw new Error(`topMarkersN=0 should emit 0 rows, got ${built0.topMarkers.length}`);
      }
    }

    // (9) Default cap matches TOP_MARKERS_DEFAULT_N (5).
    {
      if (TOP_MARKERS_DEFAULT_N !== 5) {
        throw new Error(`TOP_MARKERS_DEFAULT_N should be 5, got ${TOP_MARKERS_DEFAULT_N}`);
      }
      const log: ShowLog = {
        cap: 100,
        entries: [
          // Six unique labels — default cap should hold the panel at five.
          { id: '1', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'a' },
          { id: '2', firedAt: 2000, showElapsed: 0, kind: 'marker', label: 'b' },
          { id: '3', firedAt: 3000, showElapsed: 0, kind: 'marker', label: 'c' },
          { id: '4', firedAt: 4000, showElapsed: 0, kind: 'marker', label: 'd' },
          { id: '5', firedAt: 5000, showElapsed: 0, kind: 'marker', label: 'e' },
          { id: '6', firedAt: 6000, showElapsed: 0, kind: 'marker', label: 'f' },
        ],
      };
      // Default n.
      const def = topMarkerLabels(log);
      if (def.length !== 5) {
        throw new Error(`default cap should yield 5 rows, got ${def.length}`);
      }
    }

    // (10) Markdown text export emits a "## Top markers used" section when
    // any marker labels were dropped, suppresses the section when no markers
    // exist (or all are blank-label), and respects the topMarkersN override
    // (including topMarkersN: 0 for cross-surface suppression — same
    // contract topGapsN: 0 already established).
    {
      const { formatShowSummaryText: fmtTextV25 } = await import('./showStats');
      const slotNames: (string | null)[] = new Array(100).fill(null);

      // No markers in the log — section suppressed even with cues firing.
      const cuesOnly: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '2', label: 'B' },
        ],
      };
      const noMarkers = fmtTextV25(cuesOnly, slotNames);
      if (noMarkers.includes('Top markers used')) {
        throw new Error('no-markers markdown should suppress Top markers used section');
      }

      // Multi-marker show — section present, ranked rows with × counts and
      // last-fire wall-clock time. Single-row output IS allowed for top
      // markers (unlike top-pacing-dips) — a single recurring label is
      // itself useful signal, so we don't apply the "≥ 2 rows" gate here.
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'c1', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'm1', firedAt: 2000, showElapsed: 1000, kind: 'marker', label: 'set break' },
          { id: 'm2', firedAt: 3000, showElapsed: 2000, kind: 'marker', label: 'crowd cheer', note: 'standing O' },
          { id: 'm3', firedAt: 4000, showElapsed: 3000, kind: 'marker', label: 'set break' },
          { id: 'c2', firedAt: 5000, showElapsed: 4000, kind: 'cue', cueNumber: '2', label: 'B' },
        ],
      };
      const text = fmtTextV25(log, slotNames);
      if (!text.includes('## Top markers used')) {
        throw new Error('markdown missing Top markers used heading');
      }
      // Rank-1 line: "1. set break × 2 (last <wallclock>)". We don't pin the
      // wall-clock string (it's locale-dependent in tests too), but we
      // do require the leading rank, label, and "×" multiplier shape.
      if (!/^1\. set break × 2 \(last /m.test(text)) {
        const ranks = text.split('\n').filter((l) => /^\d+\./.test(l)).join('\n');
        throw new Error(`markdown rank-1 marker line missing/wrong:\n${ranks}`);
      }
      if (!/^2\. crowd cheer × 1/m.test(text)) {
        const ranks = text.split('\n').filter((l) => /^\d+\./.test(l)).join('\n');
        throw new Error(`markdown rank-2 marker line missing/wrong:\n${ranks}`);
      }
      // The most-recent non-empty note for "crowd cheer" should surface in its
      // line. "set break" has no notes → no note suffix.
      if (!/crowd cheer × 1 \(last [^)]+ — standing O\)/.test(text)) {
        throw new Error('crowd-cheer note suffix missing from rank-2 line');
      }

      // topMarkersN: 0 suppresses the section across surfaces — same
      // contract topGapsN: 0 already established for cross-surface
      // suppression in archival pipelines.
      const zero = fmtTextV25(log, slotNames, { topMarkersN: 0 });
      if (zero.includes('Top markers used')) {
        throw new Error('topMarkersN=0 should suppress markdown Top markers used section');
      }

      // topMarkersN: 1 caps to a single row.
      const one = fmtTextV25(log, slotNames, { topMarkersN: 1 });
      const oneMarkerLines = one
        .split('\n')
        .slice(one.split('\n').indexOf('## Top markers used') + 1)
        .filter((l) => /^\d+\. /.test(l));
      if (oneMarkerLines.length !== 1) {
        throw new Error(
          `topMarkersN=1 should emit 1 ranked line, got ${oneMarkerLines.length}: ${JSON.stringify(oneMarkerLines)}`
        );
      }
      if (!oneMarkerLines[0].startsWith('1. set break × 2')) {
        throw new Error(`topMarkersN=1 rank-1 should be the leader, got: ${oneMarkerLines[0]}`);
      }
    }
  }
  console.log('marker frequency aggregator (v1.25): OK');

  // ---------------------------------------------------------------------------
  // v1.26 — Top tightest cue clusters ("Top tight clusters").
  //
  // Symmetric to v1.23's topLongestGaps with reversed sort. We pin the
  // shape-parity invariants alongside the v1.26-specific ascending behavior:
  //
  //   1. Empty / no-cue / single-fire log → []
  //   2. Cap (n) clamping: 0 → []; -3 → []; Infinity / NaN → []; 2.7 → 2 rows
  //   3. Ascending by gapMs; ties broken by first occurrence
  //   4. With more cues than n, returns exactly n rows (the n tightest)
  //   5. The tightest gap row's entryId is in the topLongestGaps tail when
  //      both lists are uncapped — sanity check the two helpers agree on
  //      filtering / candidate-set construction
  //   6. Markers landing inside a tight cluster surface in the row's markers
  //      array (vanishingly rare in practice, but the field is shape-parity
  //      with topLongestGaps so the formatter is the same)
  //   7. JSON export: topShortestGaps populated, schema unchanged at v1
  //   8. Markdown export: "## Top tight clusters" rendered with ranked rows
  //      when there are 2+ inter-cue gaps; suppressed for single-gap shows
  //      (mirrors the v1.23 single-row suppression rule)
  //   9. topShortestGapsN=0 suppresses the markdown section entirely
  // ---------------------------------------------------------------------------
  {
    const {
      topShortestGaps,
      topLongestGaps,
      TOP_SHORTEST_GAPS_DEFAULT_N,
      buildShowSummaryJson: buildJsonV26,
      formatShowSummaryText: fmtTextV26,
    } = await import('./showStats');

    // (1) Empty / no-cue / single-fire log.
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      if (topShortestGaps(empty, 5).length !== 0) {
        throw new Error('topShortestGaps(empty) must be []');
      }
      const noCues: ShowLog = {
        cap: 100,
        entries: [
          { id: 'm', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'mid' },
        ],
      };
      if (topShortestGaps(noCues, 5).length !== 0) {
        throw new Error('topShortestGaps(no-cues) must be []');
      }
      const singleFire: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' },
        ],
      };
      if (topShortestGaps(singleFire, 5).length !== 0) {
        throw new Error('topShortestGaps(single-fire) must be []');
      }
    }

    // (2) Cap clamping.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' },
          // gaps in ms: 100, 200, 300 → all three sorted ascending below.
          { id: 'b', firedAt: 1100, showElapsed: 0, kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 1300, showElapsed: 0, kind: 'cue', cueNumber: '3', label: 'C' },
          { id: 'd', firedAt: 1600, showElapsed: 0, kind: 'cue', cueNumber: '4', label: 'D' },
        ],
      };
      if (topShortestGaps(log, 0).length !== 0) {
        throw new Error('topShortestGaps(.., 0) must be []');
      }
      if (topShortestGaps(log, -3).length !== 0) {
        throw new Error('topShortestGaps(.., -3) must be []');
      }
      if (topShortestGaps(log, Number.POSITIVE_INFINITY).length !== 0) {
        throw new Error('topShortestGaps(.., Infinity) must be []');
      }
      if (topShortestGaps(log, Number.NaN).length !== 0) {
        throw new Error('topShortestGaps(.., NaN) must be []');
      }
      // Floored: 2.7 → 2 rows.
      const got = topShortestGaps(log, 2.7);
      if (got.length !== 2) {
        throw new Error(`floor(2.7) → 2 rows expected, got ${got.length}`);
      }
    }

    // (3) Ascending by gapMs; ties broken by first occurrence.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' },
          // Gap into B: 500ms (tie with D).
          { id: 'b', firedAt: 500,  showElapsed: 0, kind: 'cue', cueNumber: '2', label: 'B' },
          // Gap into C: 1500ms.
          { id: 'c', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '3', label: 'C' },
          // Gap into D: 500ms (tie with B). Tie-break: B fires first → B leads.
          { id: 'd', firedAt: 2500, showElapsed: 0, kind: 'cue', cueNumber: '4', label: 'D' },
          // Gap into E: 100ms (tightest).
          { id: 'e', firedAt: 2600, showElapsed: 0, kind: 'cue', cueNumber: '5', label: 'E' },
        ],
      };
      const got = topShortestGaps(log, 5);
      if (got.length !== 4) throw new Error(`expected 4 rows, got ${got.length}`);
      // Tightest first.
      if (got[0].gapMs !== 100 || got[0].entryId !== 'e' || got[0].rank !== 1) {
        throw new Error(`rank-1 wrong: ${JSON.stringify(got[0])}`);
      }
      // Tie at 500 — earliest-firing wins (B at firedAt=500, D at firedAt=2500).
      if (got[1].gapMs !== 500 || got[1].entryId !== 'b' || got[1].rank !== 2) {
        throw new Error(`rank-2 (tie-break) wrong: ${JSON.stringify(got[1])}`);
      }
      if (got[2].gapMs !== 500 || got[2].entryId !== 'd' || got[2].rank !== 3) {
        throw new Error(`rank-3 (tie-break) wrong: ${JSON.stringify(got[2])}`);
      }
      if (got[3].gapMs !== 1500 || got[3].entryId !== 'c' || got[3].rank !== 4) {
        throw new Error(`rank-4 wrong: ${JSON.stringify(got[3])}`);
      }
    }

    // (4) Cap caps the row count.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 600,  showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const two = topShortestGaps(log, 2);
      if (two.length !== 2) throw new Error(`cap=2 → 2 rows, got ${two.length}`);
      if (two[0].gapMs !== 100 || two[1].gapMs !== 200) {
        throw new Error(`cap=2 ascending invariant broken: ${two.map((r) => r.gapMs).join(',')}`);
      }
    }

    // (5) The tightest gap is the *smallest* in the topLongestGaps uncapped
    // tail, and they cover the same candidate set. Cross-check the two helpers.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,     showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,  showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2500,  showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 12500, showElapsed: 0, kind: 'cue', label: 'D' },
        ],
      };
      const longUncapped = topLongestGaps(log, 100);
      const tightUncapped = topShortestGaps(log, 100);
      if (longUncapped.length !== tightUncapped.length) {
        throw new Error(
          `helpers disagree on candidate count: long=${longUncapped.length} tight=${tightUncapped.length}`
        );
      }
      // The tail of long-list (smallest gap) == head of tight-list (smallest gap).
      const longTail = longUncapped[longUncapped.length - 1];
      const tightHead = tightUncapped[0];
      if (longTail.gapMs !== tightHead.gapMs) {
        throw new Error(
          `cross-check failed: longTail.gapMs=${longTail.gapMs}, tightHead.gapMs=${tightHead.gapMs}`
        );
      }
    }

    // (6) Markers inside a tight cluster surface in the row's markers array.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 1000, kind: 'cue', cueNumber: '1', label: 'A' },
          // A 500ms gap with a marker dropped at firedAt=1200 — strictly inside.
          { id: 'm', firedAt: 1200, showElapsed: 1200, kind: 'marker', label: 'inside' },
          { id: 'b', firedAt: 1500, showElapsed: 1500, kind: 'cue', cueNumber: '2', label: 'B' },
          // A 2000ms gap with no marker.
          { id: 'c', firedAt: 3500, showElapsed: 3500, kind: 'cue', cueNumber: '3', label: 'C' },
        ],
      };
      const got = topShortestGaps(log, 5);
      if (got.length !== 2) throw new Error(`expected 2 rows, got ${got.length}`);
      // Tightest is A→B (500ms) — should carry the marker.
      if (got[0].entryId !== 'b') throw new Error(`tightest row should be B, got ${got[0].entryId}`);
      if (got[0].markers.length !== 1 || got[0].markers[0].id !== 'm') {
        throw new Error(`tight row missing inside marker: ${JSON.stringify(got[0].markers)}`);
      }
      // Looser is B→C (2000ms) — empty markers.
      if (got[1].entryId !== 'c') throw new Error(`rank-2 row should be C, got ${got[1].entryId}`);
      if (got[1].markers.length !== 0) {
        throw new Error(`looser row should have empty markers: ${JSON.stringify(got[1].markers)}`);
      }
    }

    // (7) JSON export: topShortestGaps populated, schema still v1.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 250,  showElapsed: 0, kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '3', label: 'C' },
        ],
      };
      const slotNames: Array<string | null> = new Array(100).fill(null);
      const json = buildJsonV26(log, slotNames, {});
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`schema must remain v1, got ${json.schema}`);
      }
      if (!Array.isArray(json.topShortestGaps)) {
        throw new Error('topShortestGaps must be present (array)');
      }
      if (json.topShortestGaps.length !== 2) {
        throw new Error(`topShortestGaps length wrong: ${json.topShortestGaps.length}`);
      }
      // Tightest first — A→B is 250ms.
      if (json.topShortestGaps[0].gapMs !== 250 || json.topShortestGaps[0].rank !== 1) {
        throw new Error(`JSON tightest row wrong: ${JSON.stringify(json.topShortestGaps[0])}`);
      }
      if (json.topShortestGaps[1].gapMs !== 750 || json.topShortestGaps[1].rank !== 2) {
        throw new Error(`JSON rank-2 row wrong: ${JSON.stringify(json.topShortestGaps[1])}`);
      }
      // ISO firedAt convention.
      if (typeof json.topShortestGaps[0].firedAt !== 'string' || !json.topShortestGaps[0].firedAt.includes('T')) {
        throw new Error(`JSON firedAt should be ISO-8601, got ${json.topShortestGaps[0].firedAt}`);
      }

      // topShortestGapsN=0 → empty array (override).
      const zero = buildJsonV26(log, slotNames, { topShortestGapsN: 0 });
      if (zero.topShortestGaps.length !== 0) {
        throw new Error('topShortestGapsN=0 should suppress JSON topShortestGaps');
      }
      // topShortestGapsN=1 → caps to 1.
      const one = buildJsonV26(log, slotNames, { topShortestGapsN: 1 });
      if (one.topShortestGaps.length !== 1 || one.topShortestGaps[0].gapMs !== 250) {
        throw new Error(`topShortestGapsN=1 should leave only the tightest: ${JSON.stringify(one.topShortestGaps)}`);
      }
    }

    // (8) Markdown export: section renders when there are 2+ gaps; suppressed
    // when there's only one gap (single-row suppression mirrors v1.23).
    {
      // Two gaps → section renders.
      const log2: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 300,  showElapsed: 0, kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '3', label: 'C' },
        ],
      };
      const slotNames: Array<string | null> = new Array(100).fill(null);
      const md2 = fmtTextV26(log2, slotNames, {});
      if (!md2.includes('## Top tight clusters')) {
        throw new Error(`markdown should render Top tight clusters for 2-gap log`);
      }
      // Tightest is A→B (300ms) — rank 1 should reference cue 2.
      const lines = md2.split('\n');
      const start = lines.indexOf('## Top tight clusters');
      const rank1 = lines[start + 1];
      if (!rank1 || !/^1\. /.test(rank1) || !rank1.includes('cue 2')) {
        throw new Error(`rank-1 line wrong: '${rank1}'`);
      }

      // One gap → suppressed (single-row noise rule).
      const log1: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,   showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 500, showElapsed: 0, kind: 'cue', cueNumber: '2', label: 'B' },
        ],
      };
      const md1 = fmtTextV26(log1, slotNames, {});
      if (md1.includes('## Top tight clusters')) {
        throw new Error('1-gap log should suppress Top tight clusters section');
      }

      // (9) topShortestGapsN=0 suppresses the section entirely.
      const zero = fmtTextV26(log2, slotNames, { topShortestGapsN: 0 });
      if (zero.includes('## Top tight clusters')) {
        throw new Error('topShortestGapsN=0 should suppress markdown Top tight clusters section');
      }
    }

    // Default cap pin.
    if (TOP_SHORTEST_GAPS_DEFAULT_N !== 5) {
      throw new Error(`TOP_SHORTEST_GAPS_DEFAULT_N drifted: ${TOP_SHORTEST_GAPS_DEFAULT_N}`);
    }
  }
  console.log('top tight clusters (v1.26): OK');

  // ---------------------------------------------------------------------------
  // v1.27 — Pacing distribution percentiles ("Pacing distribution" panel).
  //
  // Pure-helper invariants we pin down (the modal / markdown / HTML / JSON
  // exporter all share this helper, so any drift here would corrupt every
  // downstream surface in lockstep):
  //
  //   1. Empty / single-cue / single-fire log → count=0, rows=[], iqrMs=null
  //   2. Two cues → exactly one observed gap; every percentile collapses to
  //      that gap; iqrMs=0 (with default percentile set).
  //   3. Five cues with known gaps → percentile picks match nearest-rank
  //      lower-middle convention; rank-1 / rank-99 collapse to extremes.
  //   4. Default percentile constant pinned at [25, 50, 75, 90, 99].
  //   5. Custom percentile list preserves caller-supplied order; out-of-range
  //      / non-finite / duplicate entries silently dropped.
  //   6. Empty percentile list → rows=[]; count still reflects gap pool.
  //   7. IQR is null when either p25 or p75 is missing from the requested
  //      set; non-null when both endpoints are present and >= 2 gaps exist.
  //   8. Out-of-order persisted entries get sorted before the gap walk so
  //      the percentile picks aren't poisoned by negative gaps.
  //   9. JSON export carries `pacingDistribution` with the right shape; the
  //      `gapPercentiles` option overrides the percentile set; an empty
  //      override list suppresses the rows but keeps the count.
  //  10. Markdown export emits "## Pacing distribution" only when ≥ 2 gaps
  //      and the percentile list is non-empty; the IQR sub-line appears
  //      when both p25 and p75 are present in the requested set.
  // ---------------------------------------------------------------------------
  {
    const {
      gapPercentiles,
      GAP_PERCENTILES_DEFAULT,
      buildShowSummaryJson: buildJsonV27,
      formatShowSummaryText: fmtTextV27,
    } = await import('./showStats');

    // (1) Empty / no-cue / single-fire log.
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      const r1 = gapPercentiles(empty);
      if (r1.count !== 0 || r1.rows.length !== 0 || r1.iqrMs !== null) {
        throw new Error(`empty log → count=0/rows=[]/iqr=null, got ${JSON.stringify(r1)}`);
      }
      const noCues: ShowLog = {
        cap: 100,
        entries: [{ id: 'm', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'mid' }],
      };
      const r2 = gapPercentiles(noCues);
      if (r2.count !== 0 || r2.rows.length !== 0) {
        throw new Error(`no-cues log → count=0/rows=[], got ${JSON.stringify(r2)}`);
      }
      const singleFire: ShowLog = {
        cap: 100,
        entries: [{ id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'A' }],
      };
      const r3 = gapPercentiles(singleFire);
      if (r3.count !== 0 || r3.rows.length !== 0) {
        throw new Error(`single-fire log → count=0/rows=[], got ${JSON.stringify(r3)}`);
      }
    }

    // (2) Two cues → one gap; every percentile collapses to that single
    // observed gap; IQR == 0 with default percentile set.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
        ],
      };
      const r = gapPercentiles(log);
      if (r.count !== 1) throw new Error(`two-cue count expected 1, got ${r.count}`);
      if (r.rows.length !== 5) {
        throw new Error(`two-cue rows expected 5 (default set), got ${r.rows.length}`);
      }
      for (const row of r.rows) {
        if (row.gapMs !== 1000) {
          throw new Error(`two-cue percentile collapse failed: row ${JSON.stringify(row)}`);
        }
        if (row.count !== 1) {
          throw new Error(`two-cue per-row count wrong: ${row.count}`);
        }
      }
      // IQR exists only when count >= 2; for a single-gap log we expect null.
      if (r.iqrMs !== null) {
        throw new Error(`two-cue IQR should be null (only 1 gap), got ${r.iqrMs}`);
      }
    }

    // (3) Five cues, gaps = [100, 200, 300, 400] → sorted is the same.
    // p25 → idx floor(0.25 * 3) = 0 → 100ms
    // p50 → idx floor(0.50 * 3) = 1 → 200ms
    // p75 → idx floor(0.75 * 3) = 2 → 300ms
    // p90 → idx floor(0.90 * 3) = 2 → 300ms
    // p99 → idx floor(0.99 * 3) = 2 → 300ms (lower-middle)
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', label: 'B' }, // gap=100
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', label: 'C' }, // gap=200
          { id: 'd', firedAt: 600,  showElapsed: 0, kind: 'cue', label: 'D' }, // gap=300
          { id: 'e', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'E' }, // gap=400
        ],
      };
      const r = gapPercentiles(log);
      if (r.count !== 4) throw new Error(`5-cue count expected 4 gaps, got ${r.count}`);
      if (r.rows.length !== 5) {
        throw new Error(`5-cue rows expected 5, got ${r.rows.length}`);
      }
      // Order matches GAP_PERCENTILES_DEFAULT: 25, 50, 75, 90, 99.
      const exp: Array<[number, number]> = [
        [25, 100],
        [50, 200],
        [75, 300],
        [90, 400],
        [99, 400],
      ];
      for (let i = 0; i < exp.length; i++) {
        const [p, gapMs] = exp[i];
        if (r.rows[i].p !== p) {
          throw new Error(`row ${i} p=${r.rows[i].p}, expected ${p}`);
        }
        if (r.rows[i].gapMs !== gapMs) {
          throw new Error(
            `row ${i} (p${p}) gapMs=${r.rows[i].gapMs}, expected ${gapMs}`
          );
        }
      }
      // IQR = p75 - p25 = 300 - 100 = 200.
      if (r.iqrMs !== 200) throw new Error(`IQR expected 200, got ${r.iqrMs}`);
    }

    // (4) Default percentile constant pinned.
    {
      const expected = [25, 50, 75, 90, 99];
      if (GAP_PERCENTILES_DEFAULT.length !== expected.length) {
        throw new Error(`GAP_PERCENTILES_DEFAULT length drifted`);
      }
      for (let i = 0; i < expected.length; i++) {
        if (GAP_PERCENTILES_DEFAULT[i] !== expected[i]) {
          throw new Error(`GAP_PERCENTILES_DEFAULT[${i}] drifted`);
        }
      }
    }

    // (5) Custom percentile list preserves order; junk entries dropped.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', label: 'C' },
        ],
      };
      const r = gapPercentiles(log, [
        99,
        50,
        Number.NaN as unknown as number, // dropped
        -5 as unknown as number,         // dropped
        150 as unknown as number,        // dropped
        50,                              // dup, dropped
        25,
      ]);
      // Surviving in order: [99, 50, 25].
      if (r.rows.length !== 3) {
        throw new Error(`custom-list survivors expected 3, got ${r.rows.length}`);
      }
      if (r.rows[0].p !== 99 || r.rows[1].p !== 50 || r.rows[2].p !== 25) {
        throw new Error(`custom-list order wrong: ${r.rows.map((x) => x.p).join(',')}`);
      }
    }

    // (6) Empty percentile list → no rows, count still reflects pool.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', label: 'C' },
        ],
      };
      const r = gapPercentiles(log, []);
      if (r.rows.length !== 0) {
        throw new Error(`empty percentile list should produce no rows`);
      }
      if (r.count !== 2) {
        throw new Error(`empty percentile list should still report count=2 gaps, got ${r.count}`);
      }
      if (r.iqrMs !== null) {
        throw new Error(`empty percentile list should suppress IQR`);
      }
    }

    // (7) IQR rules — present when both p25 and p75 are in the requested set
    // AND there are 2+ gaps; otherwise null.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 600,  showElapsed: 0, kind: 'cue', label: 'D' },
        ],
      };
      // p25 missing → IQR null.
      const noP25 = gapPercentiles(log, [50, 75]);
      if (noP25.iqrMs !== null) throw new Error(`missing p25 should null IQR`);
      // p75 missing → IQR null.
      const noP75 = gapPercentiles(log, [25, 50]);
      if (noP75.iqrMs !== null) throw new Error(`missing p75 should null IQR`);
      // Both present → IQR computed.
      const both = gapPercentiles(log, [25, 75]);
      if (both.iqrMs === null) throw new Error(`both p25+p75 should produce IQR`);
      // sorted gaps = [100, 200, 300], n=3:
      //   p25 idx = ceil(0.75) - 1 = 0 → 100
      //   p75 idx = ceil(2.25) - 1 = 2 → 300
      //   IQR = 300 - 100 = 200.
      if (both.iqrMs !== 200) throw new Error(`IQR expected 200, got ${both.iqrMs}`);
    }

    // (8) Out-of-order persisted entries are sorted before the gap walk.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          // Same data as (3) but persisted out of order.
          { id: 'd', firedAt: 600,  showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'e', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', label: 'B' },
        ],
      };
      const r = gapPercentiles(log);
      // Should match (3) exactly — the helper sorts internally.
      if (r.iqrMs !== 200) {
        throw new Error(`out-of-order IQR expected 200, got ${r.iqrMs}`);
      }
      // Every gap must be non-negative — defensive against the sort failing.
      for (const row of r.rows) {
        if (row.gapMs < 0) {
          throw new Error(`out-of-order produced negative gap: ${JSON.stringify(row)}`);
        }
      }
    }

    // (9) JSON export carries pacingDistribution with right shape.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', cueNumber: '3', label: 'C' },
          { id: 'd', firedAt: 600,  showElapsed: 0, kind: 'cue', cueNumber: '4', label: 'D' },
          { id: 'e', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '5', label: 'E' },
        ],
      };
      const slotNames: Array<string | null> = new Array(100).fill(null);
      const json = buildJsonV27(log, slotNames, {});
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`schema must remain v1 with v1.27 additions`);
      }
      if (!json.pacingDistribution) {
        throw new Error(`pacingDistribution field missing from JSON export`);
      }
      const pd = json.pacingDistribution;
      if (pd.count !== 4) {
        throw new Error(`JSON pd.count expected 4, got ${pd.count}`);
      }
      if (pd.rows.length !== 5) {
        throw new Error(`JSON pd.rows length expected 5, got ${pd.rows.length}`);
      }
      if (pd.rows[0].p !== 25 || pd.rows[0].gapMs !== 100) {
        throw new Error(`JSON pd row 0 (p25) wrong: ${JSON.stringify(pd.rows[0])}`);
      }
      if (pd.iqrMs !== 200) {
        throw new Error(`JSON pd.iqrMs expected 200, got ${pd.iqrMs}`);
      }
      // Custom override.
      const custom = buildJsonV27(log, slotNames, { gapPercentiles: [50, 90] });
      if (custom.pacingDistribution.rows.length !== 2) {
        throw new Error(`gapPercentiles override → 2 rows, got ${custom.pacingDistribution.rows.length}`);
      }
      if (custom.pacingDistribution.iqrMs !== null) {
        throw new Error(`custom override without p25/p75 should suppress IQR`);
      }
      // Empty array suppresses rows but keeps count.
      const suppressed = buildJsonV27(log, slotNames, { gapPercentiles: [] });
      if (suppressed.pacingDistribution.rows.length !== 0) {
        throw new Error(`empty gapPercentiles should produce no rows`);
      }
      if (suppressed.pacingDistribution.count !== 4) {
        throw new Error(
          `empty gapPercentiles should still report gap count, got ${suppressed.pacingDistribution.count}`
        );
      }
    }

    // (10) Markdown export emits "## Pacing distribution" with ≥ 2 gaps;
    //      suppressed for single-gap shows or when the percentile list is empty.
    {
      const slotNames: Array<string | null> = new Array(100).fill(null);
      // 5 cues → 4 gaps → section appears.
      const log4: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 600,  showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const md4 = fmtTextV27(log4, slotNames, {});
      if (!md4.includes('## Pacing distribution')) {
        throw new Error(`markdown should render "## Pacing distribution" for 4-gap log`);
      }
      if (!md4.includes('IQR')) {
        throw new Error(`markdown should render IQR sub-line when p25+p75 present`);
      }
      // Single-gap log → suppressed (collapsing the percentile to one number is
      // uninformative, mirrors the v1.23 single-row pacing-dip suppression rule).
      const log1: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
        ],
      };
      const md1 = fmtTextV27(log1, slotNames, {});
      if (md1.includes('## Pacing distribution')) {
        throw new Error(`single-gap log should suppress pacing distribution section`);
      }
      // Empty percentile list → suppress markdown section.
      const mdSuppressed = fmtTextV27(log4, slotNames, { gapPercentiles: [] });
      if (mdSuppressed.includes('## Pacing distribution')) {
        throw new Error(`empty gapPercentiles should suppress markdown section`);
      }
    }
  }
  console.log('pacing distribution percentiles (v1.27): OK');

  // ---------------------------------------------------------------------------
  // v1.28 — Per-section median gap (p50) on SectionStat.
  //
  // Mean (avgGapMs) is sensitive to a single outlier within a section — a
  // 90s vocal handoff in an otherwise 12s-paced VOX section drags the mean
  // up noticeably. The median (medianGapMs) sits on a real observed mid-pace
  // gap and gives a "what did this section feel like, typically?" reading.
  // Surfacing both lets an operator spot mean/median divergence as a one-
  // glance hint that one outlier dominated the section.
  //
  // Cases pinned here:
  //   1. Single-fire section → medianGapMs is null (no gap to median over).
  //   2. Two-fire section → medianGapMs equals the single observed gap.
  //   3. Multi-fire section → lower-middle pick (matches `pacingSummary` and
  //      the v1.27 `gapPercentiles` p50 picker exactly).
  //   4. Cross-section traffic doesn't pollute a section's median (mirrors the
  //      v1.16 invariant for avg/longest).
  //   5. CSV append: header tail is `,medianGapMs`; row cell is integer ms;
  //      single-fire section's median cell is blank (not synthetic 0).
  //   6. JSON section row carries `medianGapMs` field with the same null
  //      convention as `avgGapMs`/`longestGapMs`.
  //   7. Markdown section bullet includes `median <fmtGap>` between avg and
  //      longest; renders even for single-fire sections (as `median —`).
  //   8. HTML section table includes a "Median" `<th>` and the row `<td>`
  //      carries the gap.
  // ---------------------------------------------------------------------------
  {
    const {
      sectionStats: sectionStats28,
      formatSectionStatsCsv: formatSectionStatsCsv28,
      buildShowSummaryJson: buildJsonV28,
      formatShowSummaryText: fmtTextV28,
    } = await import('./showStats');
    const { renderShowSummaryHtml: renderHtmlV28 } = await import('./showSummaryHtml');

    // (1) Single-fire section → null median.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 's1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Solo', cueCategory: 'SOLO' },
          { id: 'b1', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'B2', cueCategory: 'BAND' },
        ],
      };
      const sections = sectionStats28(log);
      const solo = sections.find((s) => s.name === 'SOLO');
      if (!solo) throw new Error('SOLO section missing');
      if (solo.medianGapMs !== null) {
        throw new Error(`single-fire medianGapMs must be null, got ${solo.medianGapMs}`);
      }
    }

    // (2) Two-fire section → median equals the single observed gap (the
    // mean-equals-median-equals-the-single-gap degenerate case).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A', cueCategory: 'VOX' },
          { id: 'b', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B', cueCategory: 'VOX' },
        ],
      };
      const vox = sectionStats28(log)[0];
      if (vox.medianGapMs !== 5000) {
        throw new Error(`two-fire medianGapMs expected 5000, got ${vox.medianGapMs}`);
      }
      // Sanity: when n=2, mean / median / longest all collapse to the
      // single observed gap.
      if (vox.medianGapMs !== vox.avgGapMs || vox.medianGapMs !== vox.longestGapMs) {
        throw new Error(
          `two-fire collapse invariant: med=${vox.medianGapMs}, avg=${vox.avgGapMs}, longest=${vox.longestGapMs}`
        );
      }
    }

    // (3) Multi-fire section → lower-middle pick. Gaps: 1000, 2000, 8000, 4000
    // → sorted [1000, 2000, 4000, 8000] → length-4 lower-middle picks index
    // floor((4-1)/2)=1 → 2000. Mean is 3750, longest 8000 — verifies the
    // median is genuinely robust to the outlier (8000 doesn't pull it).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 3000,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 'v4', firedAt: 11000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V4', cueCategory: 'VOX' },
          { id: 'v5', firedAt: 15000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'V5', cueCategory: 'VOX' },
        ],
      };
      const vox = sectionStats28(log)[0];
      if (vox.medianGapMs !== 2000) {
        throw new Error(`multi-fire medianGapMs expected 2000 (lower-mid pick), got ${vox.medianGapMs}`);
      }
      // The mean should NOT equal the median here — that's the whole point.
      // Mean = (1+2+8+4)*1000/4 = 3750.
      if (vox.avgGapMs !== 3750) {
        throw new Error(`multi-fire avg sanity: expected 3750, got ${vox.avgGapMs}`);
      }
      if (vox.longestGapMs !== 8000) {
        throw new Error(`multi-fire longest sanity: expected 8000, got ${vox.longestGapMs}`);
      }
      // Mean/median divergence assertion — confirms the new field genuinely
      // adds information beyond what avg/longest already convey. The
      // explicit Number() casts widen the literal-narrowed types so TS
      // doesn't see the comparison as trivially constant.
      const medN = Number(vox.medianGapMs);
      const avgN = Number(vox.avgGapMs);
      if (medN === avgN) {
        throw new Error('test fixture should produce a mean ≠ median divergence');
      }
    }

    // (4) Cross-section traffic doesn't pollute a section's median. Mirrors
    // the v1.16 avg/longest invariant — VOX gaps are intra-section only.
    // VOX fires at 0, 2000, 8000 (with BAND fires at 4000 and 6000 between
    // them). Intra-VOX gaps: 2000, 6000 → sorted [2000, 6000] → median 2000.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 2000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 4000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 6000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'B2', cueCategory: 'BAND' },
          { id: 'v3', firedAt: 8000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'V3', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats28(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('VOX section missing');
      if (vox.medianGapMs !== 2000) {
        throw new Error(`cross-section traffic must not split VOX median, got ${vox.medianGapMs}`);
      }
    }

    // (5) CSV append. Header tail is `,medianGapMs`; multi-fire row carries
    // the integer median; single-fire row's cell is blank.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 's1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const csv = formatSectionStatsCsv28(log);
      const lines = csv.split('\n').filter((l) => l.length > 0);
      // v1.28's contract: `medianGapMs` is the 9th column (0-indexed 8). The
      // strict tail-equality check originally lived here was tightened by
      // v1.29 (which appended `shortestGapMs` on the right edge), so we
      // assert column presence + position rather than tail-equality so
      // future column appends don't break this v1.28 regression test.
      if (!lines[0].split(',').includes('medianGapMs')) {
        throw new Error(`v1.28 CSV header must contain 'medianGapMs', got: ${lines[0]}`);
      }
      if (lines[0].split(',')[8] !== 'medianGapMs') {
        throw new Error(`v1.28 CSV header column 9 (idx 8) must be 'medianGapMs', got: ${lines[0]}`);
      }
      // Original column count: 8 (v1.16) + 1 (v1.28) = 9. Future appends
      // grow the count without disturbing the median's column index, which
      // is the v1.28 invariant we actually care about.
      const headerCols = lines[0].split(',').length;
      if (headerCols < 9) {
        throw new Error(`v1.28 CSV header column count expected >= 9, got ${headerCols}`);
      }
      // VOX gaps: 1000, 4000 → sorted [1000, 4000] → lower-mid index 0 → 1000.
      const voxLine = lines.find((l) => l.includes(',VOX,'));
      if (!voxLine) throw new Error('VOX row missing');
      const voxCells = voxLine.split(',');
      if (voxCells[8] !== '1000') {
        throw new Error(`VOX medianGapMs cell expected "1000", got "${voxCells[8]}"`);
      }
      // SOLO single-fire row → blank median cell.
      const soloLine = lines.find((l) => l.includes(',SOLO,'));
      if (!soloLine) throw new Error('SOLO row missing');
      const soloCells = soloLine.split(',');
      if (soloCells[8] !== '') {
        throw new Error(`SOLO single-fire medianGapMs cell expected blank, got "${soloCells[8]}"`);
      }
    }

    // (6) JSON section row carries `medianGapMs`. Multi-fire section gets a
    // numeric value; single-fire section gets null. Mirror the avg/longest
    // null convention exactly so a downstream consumer doesn't need a
    // second null-handling code path.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 's1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const json = buildJsonV28(log, []);
      if (!Array.isArray(json.sections)) throw new Error('sections array missing from JSON export');
      const vox = json.sections.find((s) => s.name === 'VOX');
      const solo = json.sections.find((s) => s.name === 'SOLO');
      if (!vox || !solo) throw new Error('VOX/SOLO sections missing in JSON');
      if (vox.medianGapMs !== 1000) {
        throw new Error(`JSON VOX medianGapMs expected 1000, got ${vox.medianGapMs}`);
      }
      if (solo.medianGapMs !== null) {
        throw new Error(`JSON SOLO single-fire medianGapMs expected null, got ${solo.medianGapMs}`);
      }
      // Schema version unchanged — additive field stays inside v1.
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.28 must remain in v1 schema, got ${json.schema}`);
      }
    }

    // (7) Markdown section bullet includes `median <fmtGap>`. Multi-fire
    // section emits the duration; single-fire emits the dash sentinel that
    // `fmtGap(null)` uses. Position: between avg and longest in the bullet.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 14000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'B2', cueCategory: 'BAND' },
        ],
      };
      const md = fmtTextV28(log, []);
      if (!md.includes('## By section')) throw new Error('markdown section header missing');
      // VOX bullet must contain `median 0:01` (1000ms → 0:01) between avg/longest.
      const voxBullet = md.split('\n').find((l) => l.startsWith('• VOX'));
      if (!voxBullet) throw new Error('VOX section bullet missing');
      if (!voxBullet.includes('median ')) {
        throw new Error(`VOX bullet missing median: ${voxBullet}`);
      }
      // Position check: median must come AFTER 'avg gap' and BEFORE 'longest'.
      const avgIdx = voxBullet.indexOf('avg gap ');
      const medIdx = voxBullet.indexOf('median ');
      const longIdx = voxBullet.indexOf('longest ');
      if (!(avgIdx < medIdx && medIdx < longIdx)) {
        throw new Error(
          `markdown bullet column order wrong: avg=${avgIdx}, median=${medIdx}, longest=${longIdx} in: ${voxBullet}`
        );
      }
    }

    // (8) HTML section table includes a "Median" <th>. Renders for any
    // multi-section log (the table itself only renders when sections.length
    // >= 2, mirroring the modal's suppression rule).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 14000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'B2', cueCategory: 'BAND' },
        ],
      };
      const html = renderHtmlV28(log, []);
      if (!html.includes('<th class="num">Median</th>')) {
        throw new Error('v1.28 HTML section table missing "Median" <th>');
      }
    }
  }
  console.log('per-section median gap (v1.28): OK');

  // ---------------------------------------------------------------------------
  // v1.29 — Per-section shortest (tightest) gap on SectionStat.
  //
  // Symmetric counterpart to the v1.28 medianGapMs work and to the global
  // v1.26 "Top tight clusters" panel: every section in the breakdown gets a
  // `shortestGapMs` field surfacing the smallest intra-section inter-cue
  // gap. Pairs with longestGapMs to give a one-glance dispersion read —
  // tight-and-longest close together = paced evenly; an order-of-magnitude
  // spread = a single outlier dominated.
  //
  // Invariants this block pins down:
  //   1. Single-fire section → shortestGapMs is null (no gap to min over).
  //   2. Two-fire section → shortestGapMs equals the single observed gap
  //      (and equals avg / longest by collapse).
  //   3. Multi-fire section → shortestGapMs is min(gaps), an actually-
  //      observed gap (no interpolation).
  //   4. Cross-section traffic doesn't poison a section's min — a non-VOX
  //      cue between two VOX cues doesn't split VOX's intra-section gap.
  //   5. CSV append: header tail is `,shortestGapMs`; column count grows by
  //      1 from v1.28 (9 → 10); single-fire row's cell is blank.
  //   6. JSON section row carries `shortestGapMs` field with the same null
  //      convention as avgGapMs / longestGapMs / medianGapMs; schema-version
  //      constant unchanged (additive).
  //   7. Markdown bullet emits `tightest <fmtGap>` between `median` and
  //      `longest` so a chat-paste reader sees the same column order as the
  //      modal table.
  //   8. HTML section table emits a "Tightest" <th> between "Median" and
  //      "Longest", matching the modal column order.
  {
    const { sectionStats: sectionStats29, formatSectionStatsCsv: formatCsv29,
      buildShowSummaryJson: buildJson29, formatShowSummaryText: fmtText29 }
      = await import('./showStats');
    const { renderShowSummaryHtml: renderHtml29 } = await import('./showSummaryHtml');

    // (1) Single-fire section → shortestGapMs is null.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 's1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const sections = sectionStats29(log);
      const solo = sections.find((s) => s.name === 'SOLO');
      if (!solo) throw new Error('SOLO section missing');
      if (solo.shortestGapMs !== null) {
        throw new Error(`single-fire shortestGapMs must be null, got ${solo.shortestGapMs}`);
      }
    }

    // (2) Two-fire section → shortestGapMs equals the single observed gap,
    // and shortest/longest/avg collapse to the same value.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats29(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('VOX section missing');
      if (vox.shortestGapMs !== 5000) {
        throw new Error(`two-fire shortestGapMs expected 5000, got ${vox.shortestGapMs}`);
      }
      if (vox.shortestGapMs !== vox.longestGapMs || vox.shortestGapMs !== vox.avgGapMs) {
        throw new Error(
          `two-fire collapse invariant: shortest=${vox.shortestGapMs}, longest=${vox.longestGapMs}, avg=${vox.avgGapMs}`
        );
      }
    }

    // (3) Multi-fire section → shortestGapMs is min over the gap pool, and
    // it's an actually-observed gap (not interpolated). Fixture: gaps of
    // 1000, 4000, 200, 3000 → min = 200; longest = 4000; avg = 2050.
    // Choosing 200 (not 1000) as the min picks a value that's clearly the
    // smallest — pinning the min walk against the seed-with-first-gap
    // initial value.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 'v4', firedAt: 5200,  showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V4', cueCategory: 'VOX' },
          { id: 'v5', firedAt: 8200,  showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'V5', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats29(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('VOX section missing');
      if (vox.shortestGapMs !== 200) {
        throw new Error(`multi-fire shortestGapMs expected 200, got ${vox.shortestGapMs}`);
      }
      // Sanity: the value must be one of the actual gaps (no interpolation).
      const gapPool = [1000, 4000, 200, 3000];
      if (!gapPool.includes(vox.shortestGapMs!)) {
        throw new Error(`shortestGapMs must be observed; ${vox.shortestGapMs} not in ${gapPool}`);
      }
    }

    // (4) Cross-section traffic isolation. A BAND cue between two VOX cues
    // doesn't split VOX's intra-section min — VOX gaps are 1000 and 4000
    // (between v1↔v2 and v2↔v3, ignoring the b1 cue), so VOX shortest = 1000.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 3000,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'v3', firedAt: 5000,  showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V3', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats29(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('VOX section missing');
      if (vox.shortestGapMs !== 1000) {
        throw new Error(`cross-section traffic must not poison VOX min, got ${vox.shortestGapMs}`);
      }
    }

    // (5) CSV append. Header tail is `,shortestGapMs`; column count = 10;
    // multi-fire row carries the integer min; single-fire row's cell is
    // blank. Same fixture as v1.28 (5) so the v1.29 column shows up at the
    // expected index without disturbing the existing column 8 (median).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 's1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const csv = formatCsv29(log);
      const lines = csv.split('\n').filter((l) => l.length > 0);
      // shortestGapMs is column index 9 (0-indexed). Relaxed from the
      // earlier `endsWith` assertion when v1.33 appended new columns on
      // the right — same way v1.28's strictness was relaxed when v1.29
      // appended. The invariant is that shortestGapMs lives at index 9
      // (regardless of how many columns follow it), so future appends
      // don't break this regression test.
      const headerColsArr = lines[0].split(',');
      if (headerColsArr[9] !== 'shortestGapMs') {
        throw new Error(`v1.29 CSV header column 10 (idx 9) must be 'shortestGapMs', got: ${lines[0]}`);
      }
      if (headerColsArr.length < 10) {
        throw new Error(`v1.29 CSV header column count expected >= 10, got ${headerColsArr.length}`);
      }
      // VOX gaps: 1000, 4000 → min = 1000.
      const voxLine = lines.find((l) => l.includes(',VOX,'));
      if (!voxLine) throw new Error('VOX row missing');
      const voxCells = voxLine.split(',');
      if (voxCells[9] !== '1000') {
        throw new Error(`VOX shortestGapMs cell expected "1000", got "${voxCells[9]}"`);
      }
      // SOLO single-fire → blank.
      const soloLine = lines.find((l) => l.includes(',SOLO,'));
      if (!soloLine) throw new Error('SOLO row missing');
      const soloCells = soloLine.split(',');
      if (soloCells[9] !== '') {
        throw new Error(`SOLO single-fire shortestGapMs cell expected blank, got "${soloCells[9]}"`);
      }
    }

    // (6) JSON section row carries `shortestGapMs`. Multi-fire → numeric;
    // single-fire → null. Schema-version constant unchanged (additive).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 's1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const json = buildJson29(log, []);
      if (!Array.isArray(json.sections)) throw new Error('sections array missing');
      const vox = json.sections.find((s) => s.name === 'VOX');
      const solo = json.sections.find((s) => s.name === 'SOLO');
      if (!vox || !solo) throw new Error('VOX/SOLO sections missing in JSON');
      if (vox.shortestGapMs !== 1000) {
        throw new Error(`JSON VOX shortestGapMs expected 1000, got ${vox.shortestGapMs}`);
      }
      if (solo.shortestGapMs !== null) {
        throw new Error(`JSON SOLO single-fire shortestGapMs expected null, got ${solo.shortestGapMs}`);
      }
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.29 must remain in v1 schema, got ${json.schema}`);
      }
    }

    // (7) Markdown section bullet emits `tightest <fmtGap>` between `median`
    // and `longest`. Position guarantees match the modal column order.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 14000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'B2', cueCategory: 'BAND' },
        ],
      };
      const md = fmtText29(log, []);
      if (!md.includes('## By section')) throw new Error('markdown section header missing');
      const voxBullet = md.split('\n').find((l) => l.startsWith('• VOX'));
      if (!voxBullet) throw new Error('VOX section bullet missing');
      if (!voxBullet.includes('tightest ')) {
        throw new Error(`VOX bullet missing tightest token: ${voxBullet}`);
      }
      // Position check: tightest must come AFTER 'median ' and BEFORE 'longest '.
      const medIdx = voxBullet.indexOf('median ');
      const tightIdx = voxBullet.indexOf('tightest ');
      const longIdx = voxBullet.indexOf('longest ');
      if (!(medIdx < tightIdx && tightIdx < longIdx)) {
        throw new Error(
          `markdown bullet column order wrong: median=${medIdx}, tightest=${tightIdx}, longest=${longIdx} in: ${voxBullet}`
        );
      }
    }

    // (8) HTML section table includes a "Tightest" <th> between "Median"
    // and "Longest" — matches the modal's column order so paper / PDF
    // archival surfaces line up with the on-screen view.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 14000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'B2', cueCategory: 'BAND' },
        ],
      };
      const html = renderHtml29(log, []);
      if (!html.includes('<th class="num">Tightest</th>')) {
        throw new Error('v1.29 HTML section table missing "Tightest" <th>');
      }
      // Column order: Median must precede Tightest must precede Longest.
      const medIdx = html.indexOf('<th class="num">Median</th>');
      const tightIdx = html.indexOf('<th class="num">Tightest</th>');
      const longIdx = html.indexOf('<th class="num">Longest</th>');
      if (!(medIdx > 0 && medIdx < tightIdx && tightIdx < longIdx)) {
        throw new Error(
          `HTML <th> order wrong: median=${medIdx}, tightest=${tightIdx}, longest=${longIdx}`
        );
      }
    }
  }
  console.log('per-section shortest gap (v1.29): OK');

  // -------------------------------------------------------------------------
  // v1.30 — Cue density buckets (chronological pacing histogram).
  //
  // Complements the v1.27 percentile decomposition: percentiles tell the
  // *shape* of the pacing, density buckets tell the *evolution* (front-loaded
  // vs back-loaded vs even). The fixture pins down the contract laid out at
  // the cueDensityBuckets header:
  //
  //   1. Empty log → count=0, totalCues=0, buckets=[], peakIndex=null,
  //      meanCuesPerBucket=null.
  //   2. Marker-only log → behaves like an empty log (markers don't count).
  //   3. Single cue fire → exactly one bucket with count=1, peakIndex=0,
  //      mean=1, firstCueId=lastCueId=that cue's id, isPeak=true.
  //   4. All cues within one bucketMs window → exactly one bucket with the
  //      full count, totalCues equals computeShowStats.cuesFired.
  //   5. Two cues 2*bucketMs apart → three buckets emitted (busy / empty /
  //      busy); middle bucket has count=0, firstCueId=lastCueId=null.
  //   6. A cue at exactly firstFire + N*bucketMs lands in bucket N+1 (half-
  //      open window convention) — verified by placing cue B at exactly
  //      bucketMs after cue A and asserting it lands in bucket 2.
  //   7. Peak tie-break is first-occurrence: when two buckets share the max
  //      count, the earlier-firing bucket wins.
  //   8. Junk firedAt entries are filtered without crashing the walk.
  //   9. Out-of-order persisted entries are sorted before bucketing — the
  //      result is identical to a chronologically-ordered fixture.
  //  10. Non-positive / non-finite bucketMs falls back to the default and
  //      reflects the effective width back via result.bucketMs.
  //  11. totalCues invariant: equals computeShowStats(log).cuesFired (the
  //      bucket walk partitions the cue pool, modulo junk).
  // -------------------------------------------------------------------------
  {
    const { cueDensityBuckets, CUE_DENSITY_DEFAULT_BUCKET_MS,
            computeShowStats: cs30 } = await import('./showStats');

    // (1) Empty log.
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      const d = cueDensityBuckets(empty, 60_000);
      if (d.count !== 0) throw new Error(`v1.30 empty count=${d.count}, expected 0`);
      if (d.totalCues !== 0) throw new Error('v1.30 empty totalCues must be 0');
      if (d.buckets.length !== 0) throw new Error('v1.30 empty buckets must be []');
      if (d.peakIndex !== null) throw new Error('v1.30 empty peakIndex must be null');
      if (d.meanCuesPerBucket !== null) throw new Error('v1.30 empty mean must be null');
      // Effective bucketMs is reflected back even on empty input.
      if (d.bucketMs !== 60_000) throw new Error(`v1.30 empty bucketMs=${d.bucketMs}`);
    }

    // (2) Marker-only log behaves like empty.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'm1', firedAt: 1000, showElapsed: 1000, kind: 'marker', label: 'X' },
          { id: 'm2', firedAt: 2000, showElapsed: 2000, kind: 'marker', label: 'Y' },
        ],
      };
      const d = cueDensityBuckets(log, 60_000);
      if (d.count !== 0) throw new Error('v1.30 marker-only count must be 0');
      if (d.totalCues !== 0) throw new Error('v1.30 marker-only totalCues must be 0');
      if (d.peakIndex !== null) throw new Error('v1.30 marker-only peakIndex must be null');
    }

    // (3) Single cue fire → 1 bucket, count=1, peakIndex=0.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'c1', firedAt: 1_000_000, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Solo' },
        ],
      };
      const d = cueDensityBuckets(log, 60_000);
      if (d.count !== 1) throw new Error(`v1.30 single-cue count=${d.count}`);
      if (d.totalCues !== 1) throw new Error('v1.30 single-cue totalCues must be 1');
      if (d.buckets[0].cuesFired !== 1) throw new Error('v1.30 single-cue bucket count');
      if (d.buckets[0].firstCueId !== 'c1') throw new Error('v1.30 single-cue firstCueId');
      if (d.buckets[0].lastCueId !== 'c1') throw new Error('v1.30 single-cue lastCueId');
      if (!d.buckets[0].isPeak) throw new Error('v1.30 single-cue bucket must be peak');
      if (d.peakIndex !== 0) throw new Error(`v1.30 single-cue peakIndex=${d.peakIndex}`);
      if (d.meanCuesPerBucket !== 1) throw new Error('v1.30 single-cue mean must be 1');
      // Bucket window starts at the cue's firedAt and runs forward by bucketMs.
      if (d.buckets[0].startFiredAt !== 1_000_000) {
        throw new Error(`v1.30 single-cue start=${d.buckets[0].startFiredAt}`);
      }
      if (d.buckets[0].endFiredAt !== 1_060_000) {
        throw new Error(`v1.30 single-cue end=${d.buckets[0].endFiredAt}`);
      }
    }

    // (4) All cues within one bucketMs → exactly one bucket with the full count.
    // Fixture: 4 cues fired between firstFire and firstFire + 30s, bucket 60s.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'c1', firedAt: 0,      showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'c2', firedAt: 5000,   showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
          { id: 'c3', firedAt: 12_000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
          { id: 'c4', firedAt: 30_000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D' },
        ],
      };
      const d = cueDensityBuckets(log, 60_000);
      if (d.count !== 1) throw new Error(`v1.30 dense count=${d.count}`);
      if (d.buckets[0].cuesFired !== 4) throw new Error(`v1.30 dense bucket count=${d.buckets[0].cuesFired}`);
      if (d.buckets[0].firstCueId !== 'c1') throw new Error('v1.30 dense firstCueId');
      if (d.buckets[0].lastCueId !== 'c4') throw new Error('v1.30 dense lastCueId');
      // Invariant 11: totalCues === computeShowStats.cuesFired.
      const stats = cs30(log);
      if (d.totalCues !== stats.cuesFired) {
        throw new Error(`v1.30 totalCues=${d.totalCues} != cuesFired=${stats.cuesFired}`);
      }
    }

    // (5) Two cues 2*bucketMs apart → 3 buckets (busy / empty / busy).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'c1', firedAt: 0,       showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'c2', firedAt: 120_000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        ],
      };
      const d = cueDensityBuckets(log, 60_000);
      if (d.count !== 3) throw new Error(`v1.30 spread count=${d.count}, expected 3`);
      if (d.buckets[0].cuesFired !== 1) throw new Error('v1.30 spread b0 count');
      if (d.buckets[1].cuesFired !== 0) throw new Error('v1.30 spread b1 must be empty');
      if (d.buckets[1].firstCueId !== null) throw new Error('v1.30 empty bucket firstCueId must be null');
      if (d.buckets[1].lastCueId !== null) throw new Error('v1.30 empty bucket lastCueId must be null');
      if (d.buckets[2].cuesFired !== 1) throw new Error('v1.30 spread b2 count');
      // Mean = 2/3 ≈ 0.667.
      if (d.meanCuesPerBucket === null) throw new Error('v1.30 spread mean must not be null');
      if (Math.abs(d.meanCuesPerBucket - 2 / 3) > 1e-9) {
        throw new Error(`v1.30 spread mean=${d.meanCuesPerBucket}`);
      }
    }

    // (6) Boundary: a cue at exactly firstFire + N*bucketMs lands in bucket N+1
    // (half-open windows). Fire at 60_000ms with bucketMs=60_000 → cue 2 in
    // bucket index 1, not bucket 0.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'c1', firedAt: 0,      showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'c2', firedAt: 60_000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        ],
      };
      const d = cueDensityBuckets(log, 60_000);
      if (d.count !== 2) throw new Error(`v1.30 boundary count=${d.count}, expected 2`);
      if (d.buckets[0].cuesFired !== 1) throw new Error('v1.30 boundary b0 count');
      if (d.buckets[0].firstCueId !== 'c1') throw new Error('v1.30 boundary b0 firstCueId');
      if (d.buckets[1].cuesFired !== 1) throw new Error('v1.30 boundary b1 count');
      if (d.buckets[1].firstCueId !== 'c2') throw new Error('v1.30 boundary b1 firstCueId');
    }

    // (7) Peak tie-break: two buckets with equal max count → earlier wins.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          // Bucket 1: 2 cues
          { id: 'c1', firedAt: 0,      showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'c2', firedAt: 1000,   showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
          // Bucket 2: 1 cue
          { id: 'c3', firedAt: 70_000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
          // Bucket 3: 2 cues — same count as bucket 1, but bucket 1 should win.
          { id: 'c4', firedAt: 121_000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D' },
          { id: 'c5', firedAt: 150_000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'E' },
        ],
      };
      const d = cueDensityBuckets(log, 60_000);
      if (d.count !== 3) throw new Error(`v1.30 tie count=${d.count}, expected 3`);
      if (d.peakIndex !== 0) {
        throw new Error(`v1.30 tie peakIndex=${d.peakIndex}, expected 0 (first-occurrence wins)`);
      }
      if (!d.buckets[0].isPeak) throw new Error('v1.30 tie b0 must be peak');
      if (d.buckets[2].isPeak) throw new Error('v1.30 tie b2 must not be peak (tie-break loser)');
    }

    // (8) Junk firedAt entries are filtered without crashing.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'c1',   firedAt: 0,      showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'junk1', firedAt: NaN,   showElapsed: 0, kind: 'cue', cueNumber: '?',   label: 'junk' } as any,
          { id: 'junk2', firedAt: -100,  showElapsed: 0, kind: 'cue', cueNumber: '?',   label: 'junk' },
          { id: 'c2',   firedAt: 30_000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        ],
      };
      const d = cueDensityBuckets(log, 60_000);
      if (d.totalCues !== 2) throw new Error(`v1.30 junk filter totalCues=${d.totalCues}, expected 2`);
      if (d.count !== 1) throw new Error(`v1.30 junk filter count=${d.count}, expected 1`);
    }

    // (9) Out-of-order entries get sorted before bucketing — result identical
    // to chronologically-ordered input.
    {
      const ordered: ShowLog = {
        cap: 100,
        entries: [
          { id: 'c1', firedAt: 0,        showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'c2', firedAt: 30_000,   showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
          { id: 'c3', firedAt: 90_000,   showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
        ],
      };
      const shuffled: ShowLog = {
        cap: 100,
        entries: [
          { id: 'c3', firedAt: 90_000,   showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
          { id: 'c1', firedAt: 0,        showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'c2', firedAt: 30_000,   showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        ],
      };
      const dA = cueDensityBuckets(ordered, 60_000);
      const dB = cueDensityBuckets(shuffled, 60_000);
      if (JSON.stringify(dA) !== JSON.stringify(dB)) {
        throw new Error('v1.30 sort defense: shuffled vs ordered must produce identical output');
      }
    }

    // (10) Non-positive / non-finite bucketMs falls back to default, and
    // result.bucketMs reflects the effective width that was used.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'c1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'c2', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
        ],
      };
      const dDefault = cueDensityBuckets(log);
      if (dDefault.bucketMs !== CUE_DENSITY_DEFAULT_BUCKET_MS) {
        throw new Error(`v1.30 default bucketMs=${dDefault.bucketMs}`);
      }
      const dZero = cueDensityBuckets(log, 0);
      if (dZero.bucketMs !== CUE_DENSITY_DEFAULT_BUCKET_MS) {
        throw new Error(`v1.30 zero bucketMs fallback failed: ${dZero.bucketMs}`);
      }
      const dNeg = cueDensityBuckets(log, -1000);
      if (dNeg.bucketMs !== CUE_DENSITY_DEFAULT_BUCKET_MS) {
        throw new Error(`v1.30 negative bucketMs fallback failed: ${dNeg.bucketMs}`);
      }
      const dNaN = cueDensityBuckets(log, Number.NaN);
      if (dNaN.bucketMs !== CUE_DENSITY_DEFAULT_BUCKET_MS) {
        throw new Error(`v1.30 NaN bucketMs fallback failed: ${dNaN.bucketMs}`);
      }
      const dInf = cueDensityBuckets(log, Number.POSITIVE_INFINITY);
      if (dInf.bucketMs !== CUE_DENSITY_DEFAULT_BUCKET_MS) {
        throw new Error(`v1.30 Infinity bucketMs fallback failed: ${dInf.bucketMs}`);
      }
    }

    // (11) totalCues invariant against computeShowStats — using a richer mixed
    // log that exercises markers + multiple buckets.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'c1', firedAt: 0,        showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'm1', firedAt: 5_000,    showElapsed: 0, kind: 'marker', label: 'mid-A' },
          { id: 'c2', firedAt: 65_000,   showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
          { id: 'c3', firedAt: 130_000,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
          { id: 'm2', firedAt: 200_000,  showElapsed: 0, kind: 'marker', label: 'late' },
          { id: 'c4', firedAt: 250_000,  showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D' },
        ],
      };
      const d = cueDensityBuckets(log, 60_000);
      const stats = cs30(log);
      if (d.totalCues !== stats.cuesFired) {
        throw new Error(
          `v1.30 partition invariant: density.totalCues=${d.totalCues} vs cuesFired=${stats.cuesFired}`
        );
      }
      // Every bucket's count must be the size of cues within its window —
      // a cheap correctness check on the bucket-walk index math. Sum equals
      // totalCues by partition.
      let walkSum = 0;
      for (const b of d.buckets) walkSum += b.cuesFired;
      if (walkSum !== d.totalCues) {
        throw new Error(`v1.30 walk-sum=${walkSum} != totalCues=${d.totalCues}`);
      }
      // Mean equals totalCues / count.
      const expectedMean = d.totalCues / d.count;
      if (d.meanCuesPerBucket === null || Math.abs(d.meanCuesPerBucket - expectedMean) > 1e-9) {
        throw new Error(`v1.30 mean=${d.meanCuesPerBucket}, expected ${expectedMean}`);
      }
      // peakIndex must point at a bucket whose count equals the max.
      if (d.peakIndex === null) throw new Error('v1.30 peakIndex must not be null for a 4-cue show');
      const peakCount = d.buckets[d.peakIndex].cuesFired;
      for (const b of d.buckets) {
        if (b.cuesFired > peakCount) {
          throw new Error('v1.30 peak invariant violated: bucket with higher count than peak');
        }
      }
    }
  }
  console.log('cue density buckets (v1.30): OK');

  // ---------------------------------------------------------------------------
  // v1.30 — Cue density export wiring (markdown / JSON / HTML).
  //
  // The pure helper above pins the bucket math; this block pins that the
  // cross-surface renderers actually surface the helper's output. Keeps the
  // markdown / JSON / HTML / on-screen-modal four-way agreement we've held
  // since v1.17 — every export face must read from the same numbers.
  //
  // Cases pinned:
  //   1. JSON export carries `cueDensity` with bucketMs / count / totalCues /
  //      buckets[] / peakIndex / meanCuesPerBucket on a v1 schema.
  //   2. JSON `cueDensity.bucketMs` reflects the *effective* width — passing
  //      `densityBucketMs: 0` falls back to the default and the field shows
  //      the default, not the junk override.
  //   3. JSON empty-log path emits `cueDensity` with empty buckets and null
  //      mean — the export shape stays consistent for cue-less shows.
  //   4. Markdown export emits `## Cue density over time` when there are 2+
  //      buckets or 2+ cues; suppressed on a single 1-cue show.
  //   5. Markdown `suppressCueDensity: true` removes the section entirely.
  //   6. HTML export renders a `<h2>Cue density over time` header on a
  //      multi-bucket log; suppressed on a single-cue log.
  //   7. HTML cue-density panel embeds the peak bucket's count in the meta
  //      line ("peak N in bucket M").
  // ---------------------------------------------------------------------------
  {
    const { formatShowSummaryJson, formatShowSummaryText, CUE_DENSITY_DEFAULT_BUCKET_MS } =
      await import('./showStats');
    const { renderShowSummaryHtml } = await import('./showSummaryHtml');

    const slotNames: Array<string | null> = new Array(100).fill(null);

    // 4-cue, 4-bucket fixture: cues spaced 1 minute apart with bucketMs=60s
    // produces 4 single-cue buckets, each is a peak candidate, first wins.
    const denseLog: ShowLog = {
      cap: 100,
      entries: [
        { id: 'a', firedAt: 0,        showElapsed: 0,        kind: 'cue', cueNumber: '1', label: 'A' },
        { id: 'b', firedAt: 30_000,   showElapsed: 30_000,   kind: 'cue', cueNumber: '2', label: 'B' },
        { id: 'c', firedAt: 70_000,   showElapsed: 70_000,   kind: 'cue', cueNumber: '3', label: 'C' },
        { id: 'd', firedAt: 200_000,  showElapsed: 200_000,  kind: 'cue', cueNumber: '4', label: 'D' },
      ],
    };

    // (1) JSON export carries cueDensity with the right shape.
    {
      const json = JSON.parse(
        formatShowSummaryJson(denseLog, slotNames, {
          densityBucketMs: 60_000,
          now: new Date('2026-04-29T17:34:08.123Z'),
        })
      );
      if (!json.cueDensity) {
        throw new Error('v1.30 wiring: JSON export missing cueDensity field');
      }
      const cd = json.cueDensity;
      if (cd.bucketMs !== 60_000) throw new Error(`v1.30 JSON bucketMs=${cd.bucketMs}, expected 60000`);
      if (cd.totalCues !== 4) throw new Error(`v1.30 JSON totalCues=${cd.totalCues}, expected 4`);
      if (!Array.isArray(cd.buckets) || cd.buckets.length !== cd.count) {
        throw new Error('v1.30 JSON buckets array must match count');
      }
      // Bucket boundaries are ISO-8601 strings (matches the rest of the JSON
      // schema's date convention).
      if (typeof cd.buckets[0].startFiredAt !== 'string' || !cd.buckets[0].startFiredAt.includes('T')) {
        throw new Error('v1.30 JSON bucket startFiredAt must be ISO-8601');
      }
      if (typeof cd.peakIndex !== 'number') {
        throw new Error('v1.30 JSON peakIndex must be a number on a multi-cue log');
      }
      if (typeof cd.meanCuesPerBucket !== 'number') {
        throw new Error('v1.30 JSON meanCuesPerBucket must be a number on a multi-cue log');
      }
      // Schema must remain v1 (additive change).
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.30 JSON schema must remain v1, got ${json.schema}`);
      }
    }

    // (2) `densityBucketMs: 0` falls back to the default; bucketMs reflects it.
    {
      const json = JSON.parse(
        formatShowSummaryJson(denseLog, slotNames, {
          densityBucketMs: 0,
          now: new Date('2026-04-29T17:34:08.123Z'),
        })
      );
      if (json.cueDensity.bucketMs !== CUE_DENSITY_DEFAULT_BUCKET_MS) {
        throw new Error(
          `v1.30 JSON: zero bucketMs should fall back to default, got ${json.cueDensity.bucketMs}`
        );
      }
    }

    // (3) Empty-log path emits cueDensity with empty arrays.
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      const json = JSON.parse(
        formatShowSummaryJson(empty, slotNames, {
          now: new Date('2026-04-29T17:34:08.123Z'),
        })
      );
      if (!json.cueDensity) {
        throw new Error('v1.30 JSON empty-log must still carry cueDensity field');
      }
      if (json.cueDensity.count !== 0 || json.cueDensity.buckets.length !== 0) {
        throw new Error('v1.30 JSON empty-log cueDensity must report 0 buckets');
      }
      if (json.cueDensity.peakIndex !== null || json.cueDensity.meanCuesPerBucket !== null) {
        throw new Error('v1.30 JSON empty-log cueDensity must null peakIndex / mean');
      }
    }

    // (4) Markdown emits "## Cue density over time" when worth showing.
    {
      const md = formatShowSummaryText(denseLog, slotNames, { densityBucketMs: 60_000 });
      if (!md.includes('## Cue density over time')) {
        throw new Error('v1.30 markdown should render "## Cue density over time" for multi-cue log');
      }
      // Single-cue log is below the worthShowing threshold (1 bucket / 1 cue).
      const oneCue: ShowLog = {
        cap: 100,
        entries: [{ id: 'a', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' }],
      };
      const md1 = formatShowSummaryText(oneCue, slotNames, {});
      if (md1.includes('## Cue density over time')) {
        throw new Error('v1.30 markdown: single-cue log should suppress cue-density section');
      }
    }

    // (5) suppressCueDensity: true omits the section even on a multi-cue log.
    {
      const md = formatShowSummaryText(denseLog, slotNames, { suppressCueDensity: true });
      if (md.includes('## Cue density over time')) {
        throw new Error('v1.30 markdown: suppressCueDensity should omit the section');
      }
    }

    // (6) HTML emits the cue-density section header on a multi-cue log; suppresses on single-cue.
    {
      const html = renderShowSummaryHtml(denseLog, slotNames, {
        generatedAt: '2026-04-29T17:34:08.123Z',
        densityBucketMs: 60_000,
      });
      if (!html.includes('<h2>Cue density over time')) {
        throw new Error('v1.30 HTML should render <h2>Cue density over time on multi-cue log');
      }
      // (7) Peak callout in the meta line — anchor on the literal "peak " prefix
      // since the bucket count and index are fixture-dependent.
      if (!html.includes('peak ')) {
        throw new Error('v1.30 HTML cue-density panel should embed peak callout in meta line');
      }
      // Single-cue log → no panel.
      const oneCue: ShowLog = {
        cap: 100,
        entries: [{ id: 'a', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' }],
      };
      const html1 = renderShowSummaryHtml(oneCue, slotNames, {
        generatedAt: '2026-04-29T17:34:08.123Z',
      });
      if (html1.includes('<h2>Cue density over time')) {
        throw new Error('v1.30 HTML: single-cue log should suppress cue-density panel');
      }
    }
  }
  console.log('cue density export wiring (v1.30): OK');

  // ---------------------------------------------------------------------------
  // v1.31 — Density run lengths.
  //
  // Pure-function pass over a CueDensity that returns longestActive /
  // longestQuiet stretch lengths plus their start indices. These tests pin
  // the invariants documented in the helper: tie-break (first wins), empty
  // / all-active / all-quiet edge cases, the cues-aggregation across the
  // active stretch, and the sum-bound (active + quiet ≤ count).
  // ---------------------------------------------------------------------------
  {
    const { cueDensityBuckets, densityRunLengths, CUE_DENSITY_DEFAULT_BUCKET_MS } =
      await import('./showStats');

    // (1) Empty log → zero / null fields. Pins the empty-input contract that
    // the JSON wiring depends on (it always emits `runLengths`, even on empty
    // logs, and a consumer should see a stable zero-shape).
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      const d = cueDensityBuckets(empty);
      const r = densityRunLengths(d);
      if (r.longestActiveRun !== 0 || r.longestActiveRunStartIndex !== null) {
        throw new Error('v1.31 runs: empty log must zero longestActiveRun');
      }
      if (r.longestActiveRunCues !== 0) {
        throw new Error('v1.31 runs: empty log must zero longestActiveRunCues');
      }
      if (r.longestQuietRun !== 0 || r.longestQuietRunStartIndex !== null) {
        throw new Error('v1.31 runs: empty log must zero longestQuietRun');
      }
    }

    // (2) Single cue → 1 active bucket, 0 quiet. Pins the one-bucket case so
    // a future "skip the section if count < 2" change doesn't accidentally
    // also break the run-length pass.
    {
      const oneCue: ShowLog = {
        cap: 100,
        entries: [{ id: 'a', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' }],
      };
      const d = cueDensityBuckets(oneCue);
      const r = densityRunLengths(d);
      if (r.longestActiveRun !== 1 || r.longestActiveRunStartIndex !== 0) {
        throw new Error(
          `v1.31 runs: single-cue must give active=1@0, got ${r.longestActiveRun}@${r.longestActiveRunStartIndex}`
        );
      }
      if (r.longestActiveRunCues !== 1) {
        throw new Error(`v1.31 runs: single-cue active cues = 1, got ${r.longestActiveRunCues}`);
      }
      if (r.longestQuietRun !== 0 || r.longestQuietRunStartIndex !== null) {
        throw new Error('v1.31 runs: single-cue must zero quiet run');
      }
    }

    // (3) Tightly packed (all buckets non-empty): active=count, quiet=0.
    // Use a 1-minute bucket and 4 cues spaced 30s apart so all 4 fall in
    // 4 sequential buckets without any empty bucket between them. Wait — 4
    // cues 30s apart at bucketMs=60s would be 4 cues in 2 buckets (cue at
    // 0:00 and 0:30 in bucket 0, cue at 1:00 and 1:30 in bucket 1). Use 4
    // cues at exact bucket boundaries instead: 0, 60_000, 120_000, 180_000
    // → 4 buckets, each with 1 cue (half-open windows: a fire at 60_000
    // lands in bucket 1, not bucket 0, per the helper's contract).
    {
      const tight: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,        showElapsed: 0,        kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 60_000,   showElapsed: 60_000,   kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 120_000,  showElapsed: 120_000,  kind: 'cue', cueNumber: '3', label: 'C' },
          { id: 'd', firedAt: 180_000,  showElapsed: 180_000,  kind: 'cue', cueNumber: '4', label: 'D' },
        ],
      };
      const d = cueDensityBuckets(tight, 60_000);
      if (d.count !== 4) throw new Error(`v1.31 runs setup: expected 4 buckets, got ${d.count}`);
      const r = densityRunLengths(d);
      if (r.longestActiveRun !== 4 || r.longestActiveRunStartIndex !== 0) {
        throw new Error(
          `v1.31 runs: tightly packed should give active=4@0, got ${r.longestActiveRun}@${r.longestActiveRunStartIndex}`
        );
      }
      if (r.longestActiveRunCues !== 4) {
        throw new Error(
          `v1.31 runs: tightly packed active cues = 4, got ${r.longestActiveRunCues}`
        );
      }
      if (r.longestQuietRun !== 0 || r.longestQuietRunStartIndex !== null) {
        throw new Error('v1.31 runs: tightly packed must zero quiet run');
      }
    }

    // (4) Busy / empty / busy / busy / empty / busy (pattern: 1,0,2,1,0,1).
    // Build a log whose density bucket pattern is exactly that — with
    // bucketMs=60s, fires at:
    //   0     → bucket 0 (count 1)
    //   skip → bucket 1 empty
    //   120_000, 121_000 → bucket 2 (count 2)
    //   180_000 → bucket 3 (count 1)
    //   skip → bucket 4 empty
    //   300_000 → bucket 5 (count 1)
    // Expected: longestActiveRun=2 starting at bucket 2 (cues=3 in 2,3),
    //           longestQuietRun=1 starting at bucket 1 (first wins on tie).
    {
      const mixed: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,       showElapsed: 0,       kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 120_000, showElapsed: 120_000, kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 121_000, showElapsed: 121_000, kind: 'cue', cueNumber: '3', label: 'C' },
          { id: 'd', firedAt: 180_000, showElapsed: 180_000, kind: 'cue', cueNumber: '4', label: 'D' },
          { id: 'e', firedAt: 300_000, showElapsed: 300_000, kind: 'cue', cueNumber: '5', label: 'E' },
        ],
      };
      const d = cueDensityBuckets(mixed, 60_000);
      if (d.count !== 6) throw new Error(`v1.31 runs setup: expected 6 buckets, got ${d.count}`);
      const counts = d.buckets.map((b) => b.cuesFired);
      if (JSON.stringify(counts) !== JSON.stringify([1, 0, 2, 1, 0, 1])) {
        throw new Error(`v1.31 runs setup: expected [1,0,2,1,0,1], got ${JSON.stringify(counts)}`);
      }
      const r = densityRunLengths(d);
      if (r.longestActiveRun !== 2) {
        throw new Error(`v1.31 runs: mixed expected active=2, got ${r.longestActiveRun}`);
      }
      if (r.longestActiveRunStartIndex !== 2) {
        throw new Error(
          `v1.31 runs: mixed expected active start index 2, got ${r.longestActiveRunStartIndex}`
        );
      }
      if (r.longestActiveRunCues !== 3) {
        throw new Error(
          `v1.31 runs: mixed expected active cues = 3 (counts 2 + 1), got ${r.longestActiveRunCues}`
        );
      }
      if (r.longestQuietRun !== 1) {
        throw new Error(`v1.31 runs: mixed expected quiet=1, got ${r.longestQuietRun}`);
      }
      if (r.longestQuietRunStartIndex !== 1) {
        throw new Error(
          `v1.31 runs: mixed expected quiet start index 1 (first wins), got ${r.longestQuietRunStartIndex}`
        );
      }
      // Sum bound: active + quiet must be <= count.
      if (r.longestActiveRun + r.longestQuietRun > d.count) {
        throw new Error('v1.31 runs: active + quiet must not exceed bucket count');
      }
    }

    // (5) Tie-break: two equal-length active runs (1,0,1,0,1,1,0,1,1) — the
    // first 2-bucket active run (indices 4,5) should win over the second
    // (indices 7,8). Build a log whose pattern matches.
    {
      const ties: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,       showElapsed: 0,       kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 120_000, showElapsed: 120_000, kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 240_000, showElapsed: 240_000, kind: 'cue', cueNumber: '3', label: 'C' },
          { id: 'd', firedAt: 300_000, showElapsed: 300_000, kind: 'cue', cueNumber: '4', label: 'D' },
          { id: 'e', firedAt: 420_000, showElapsed: 420_000, kind: 'cue', cueNumber: '5', label: 'E' },
          { id: 'f', firedAt: 480_000, showElapsed: 480_000, kind: 'cue', cueNumber: '6', label: 'F' },
        ],
      };
      const d = cueDensityBuckets(ties, 60_000);
      const counts = d.buckets.map((b) => b.cuesFired);
      if (JSON.stringify(counts) !== JSON.stringify([1, 0, 1, 0, 1, 1, 0, 1, 1])) {
        throw new Error(`v1.31 runs setup: expected tie pattern, got ${JSON.stringify(counts)}`);
      }
      const r = densityRunLengths(d);
      if (r.longestActiveRun !== 2) {
        throw new Error(`v1.31 runs ties: expected active=2, got ${r.longestActiveRun}`);
      }
      if (r.longestActiveRunStartIndex !== 4) {
        throw new Error(
          `v1.31 runs ties: expected first active run wins (start=4), got ${r.longestActiveRunStartIndex}`
        );
      }
      if (r.longestActiveRunCues !== 2) {
        throw new Error(
          `v1.31 runs ties: expected first run cues = 2, got ${r.longestActiveRunCues}`
        );
      }
      // Quiet: three single-bucket gaps (indices 1, 3, 6). Tie-break gives
      // start=1 with length 1.
      if (r.longestQuietRun !== 1) {
        throw new Error(`v1.31 runs ties: expected quiet=1, got ${r.longestQuietRun}`);
      }
      if (r.longestQuietRunStartIndex !== 1) {
        throw new Error(
          `v1.31 runs ties: expected first quiet run wins (start=1), got ${r.longestQuietRunStartIndex}`
        );
      }
    }

    // (6) Synthetic all-empty CueDensity (no helper produces this, but the
    // function should defend against hand-rolled inputs). Pin the contract.
    {
      const synthetic = {
        bucketMs: CUE_DENSITY_DEFAULT_BUCKET_MS,
        count: 3,
        totalCues: 0,
        buckets: [
          { index: 1, startFiredAt: 0,           endFiredAt: 60_000,  cuesFired: 0, firstCueId: null, lastCueId: null, isPeak: false },
          { index: 2, startFiredAt: 60_000,      endFiredAt: 120_000, cuesFired: 0, firstCueId: null, lastCueId: null, isPeak: false },
          { index: 3, startFiredAt: 120_000,     endFiredAt: 180_000, cuesFired: 0, firstCueId: null, lastCueId: null, isPeak: false },
        ],
        peakIndex: null,
        meanCuesPerBucket: 0,
      };
      const r = densityRunLengths(synthetic);
      if (r.longestActiveRun !== 0 || r.longestActiveRunStartIndex !== null) {
        throw new Error('v1.31 runs synthetic: all-empty must zero active');
      }
      if (r.longestActiveRunCues !== 0) {
        throw new Error('v1.31 runs synthetic: all-empty active cues must be 0');
      }
      if (r.longestQuietRun !== 3 || r.longestQuietRunStartIndex !== 0) {
        throw new Error(
          `v1.31 runs synthetic: all-empty must report quiet=count from 0, got ${r.longestQuietRun}@${r.longestQuietRunStartIndex}`
        );
      }
    }
  }
  console.log('density run lengths (v1.31): OK');

  // ---------------------------------------------------------------------------
  // v1.31 — Run-length wiring into the JSON / markdown show-summary exports.
  //
  // Pin the cross-surface agreement we've held since v1.17: every export face
  // reads from the same numbers. JSON: `cueDensity.runLengths` carries the
  // five fields, schema stays v1, the field is present even on empty logs.
  // Markdown: surfaces a "longest active stretch" / "longest dead-air"
  // sub-line when worth showing, suppressed otherwise.
  // ---------------------------------------------------------------------------
  {
    const { formatShowSummaryJson, formatShowSummaryText } = await import('./showStats');

    const slotNames: Array<string | null> = new Array(100).fill(null);

    // Mixed log mirroring the (4) pattern from the pure-function tests so
    // we can pin the same invariants at the export surface.
    const mixed: ShowLog = {
      cap: 100,
      entries: [
        { id: 'a', firedAt: 0,       showElapsed: 0,       kind: 'cue', cueNumber: '1', label: 'A' },
        { id: 'b', firedAt: 120_000, showElapsed: 120_000, kind: 'cue', cueNumber: '2', label: 'B' },
        { id: 'c', firedAt: 121_000, showElapsed: 121_000, kind: 'cue', cueNumber: '3', label: 'C' },
        { id: 'd', firedAt: 180_000, showElapsed: 180_000, kind: 'cue', cueNumber: '4', label: 'D' },
        { id: 'e', firedAt: 300_000, showElapsed: 300_000, kind: 'cue', cueNumber: '5', label: 'E' },
      ],
    };

    // (a) JSON wiring — runLengths field present on multi-cue log with
    // expected values.
    {
      const json = JSON.parse(
        formatShowSummaryJson(mixed, slotNames, {
          densityBucketMs: 60_000,
          now: new Date('2026-04-29T17:34:08.123Z'),
        })
      );
      if (!json.cueDensity?.runLengths) {
        throw new Error('v1.31 JSON: cueDensity.runLengths must be present');
      }
      const rl = json.cueDensity.runLengths;
      if (rl.longestActiveRun !== 2) {
        throw new Error(`v1.31 JSON: expected longestActiveRun=2, got ${rl.longestActiveRun}`);
      }
      if (rl.longestActiveRunStartIndex !== 2) {
        throw new Error(
          `v1.31 JSON: expected longestActiveRunStartIndex=2, got ${rl.longestActiveRunStartIndex}`
        );
      }
      if (rl.longestActiveRunCues !== 3) {
        throw new Error(`v1.31 JSON: expected longestActiveRunCues=3, got ${rl.longestActiveRunCues}`);
      }
      if (rl.longestQuietRun !== 1) {
        throw new Error(`v1.31 JSON: expected longestQuietRun=1, got ${rl.longestQuietRun}`);
      }
      if (rl.longestQuietRunStartIndex !== 1) {
        throw new Error(
          `v1.31 JSON: expected longestQuietRunStartIndex=1, got ${rl.longestQuietRunStartIndex}`
        );
      }
      // Schema must remain v1 — additive change.
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.31 JSON: schema must remain v1, got ${json.schema}`);
      }
    }

    // (b) JSON wiring — empty log emits runLengths with zero / null fields.
    // Consumers should never have to existence-check the field.
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      const json = JSON.parse(
        formatShowSummaryJson(empty, slotNames, {
          now: new Date('2026-04-29T17:34:08.123Z'),
        })
      );
      const rl = json.cueDensity?.runLengths;
      if (!rl) throw new Error('v1.31 JSON empty: runLengths must still be present');
      if (rl.longestActiveRun !== 0 || rl.longestActiveRunStartIndex !== null) {
        throw new Error('v1.31 JSON empty: active fields must be zero / null');
      }
      if (rl.longestActiveRunCues !== 0) {
        throw new Error('v1.31 JSON empty: longestActiveRunCues must be 0');
      }
      if (rl.longestQuietRun !== 0 || rl.longestQuietRunStartIndex !== null) {
        throw new Error('v1.31 JSON empty: quiet fields must be zero / null');
      }
    }

    // (c) Markdown wiring — multi-bucket active stretch surfaces
    // "longest active stretch" callout. Mixed log has a 2-bucket active run
    // and a 1-bucket quiet run, so we expect "longest active stretch 2
    // buckets" but NOT "longest dead-air" (the quiet run is below the
    // threshold of >= 2 buckets).
    {
      const md = formatShowSummaryText(mixed, slotNames, { densityBucketMs: 60_000 });
      if (!md.includes('longest active stretch 2 bucket')) {
        throw new Error('v1.31 markdown: expected "longest active stretch 2 bucket" callout');
      }
      // Active run cues callout (3 cues across 2 buckets).
      if (!md.includes('(3 cues)')) {
        throw new Error('v1.31 markdown: expected active-run cue count "(3 cues)"');
      }
      // Quiet run is only 1 bucket → suppressed.
      if (md.includes('longest dead-air')) {
        throw new Error(
          'v1.31 markdown: 1-bucket quiet run should be below threshold and suppressed'
        );
      }
    }

    // (d) Markdown wiring — a log with a 3-bucket dead-air stretch surfaces
    // the "longest dead-air" callout. Build: cue at 0, cue at 240_000
    // (4 minutes later, so buckets 1, 2, 3 are empty between cues at
    // bucket 0 and bucket 4).
    {
      const deadAir: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,       showElapsed: 0,       kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 240_000, showElapsed: 240_000, kind: 'cue', cueNumber: '2', label: 'B' },
        ],
      };
      const md = formatShowSummaryText(deadAir, slotNames, { densityBucketMs: 60_000 });
      if (!md.includes('longest dead-air 3 bucket')) {
        throw new Error('v1.31 markdown: expected "longest dead-air 3 bucket" callout');
      }
      // Active runs are both 1-bucket — below threshold, suppressed.
      if (md.includes('longest active stretch')) {
        throw new Error(
          'v1.31 markdown: 1-bucket active runs should be below threshold and suppressed'
        );
      }
    }

    // (e) Markdown wiring — `suppressCueDensity: true` removes the entire
    // section, including the v1.31 sub-line.
    {
      const md = formatShowSummaryText(mixed, slotNames, {
        densityBucketMs: 60_000,
        suppressCueDensity: true,
      });
      if (md.includes('## Cue density over time')) {
        throw new Error(
          'v1.31 markdown: suppressCueDensity must hide the section (and its v1.31 sub-line)'
        );
      }
      if (md.includes('longest active stretch') || md.includes('longest dead-air')) {
        throw new Error(
          'v1.31 markdown: suppressCueDensity must hide the v1.31 sub-line callouts'
        );
      }
    }

    // (f) HTML wiring — multi-bucket active stretch surfaces the
    // "longest active stretch" callout in the printable export. Mixed log
    // has a 2-bucket active run (cues at 0 and 120s+121s into bucket 2 and
    // 180s into bucket 3 — adjacent active buckets), so the active-run
    // callout should appear with cue count 3. The quiet run is 0 buckets
    // (no empty bucket between them), so the dead-air callout is
    // suppressed.
    {
      const { renderShowSummaryHtml } = await import('./showSummaryHtml');
      const html = renderShowSummaryHtml(mixed, slotNames, {
        densityBucketMs: 60_000,
        title: 'v1.31 HTML active stretch',
        generatedAt: '2026-04-29T17:34:08.123Z',
      });
      if (!html.includes('longest active stretch 2 bucket')) {
        throw new Error('v1.31 HTML: expected "longest active stretch 2 bucket" callout');
      }
      if (!html.includes('(3 cues)')) {
        throw new Error('v1.31 HTML: expected active-run cue count "(3 cues)"');
      }
      if (html.includes('longest dead-air')) {
        throw new Error(
          'v1.31 HTML: 0/1-bucket quiet run should be below threshold and suppressed'
        );
      }
    }

    // (g) HTML wiring — a log with a 3-bucket dead-air stretch surfaces
    // the "longest dead-air" callout in the printable export. Build: cue
    // at 0, cue at 240s — buckets 2..4 sit empty between them with the
    // 60s bucket width. Active runs are both 1-bucket — suppressed.
    {
      const { renderShowSummaryHtml } = await import('./showSummaryHtml');
      const deadAir: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,       showElapsed: 0,       kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 240_000, showElapsed: 240_000, kind: 'cue', cueNumber: '2', label: 'B' },
        ],
      };
      const html = renderShowSummaryHtml(deadAir, slotNames, {
        densityBucketMs: 60_000,
        title: 'v1.31 HTML dead-air',
        generatedAt: '2026-04-29T17:34:08.123Z',
      });
      if (!html.includes('longest dead-air 3 bucket')) {
        throw new Error('v1.31 HTML: expected "longest dead-air 3 bucket" callout');
      }
      if (html.includes('longest active stretch')) {
        throw new Error(
          'v1.31 HTML: 1-bucket active runs should be below threshold and suppressed'
        );
      }
    }

    // (h) HTML wiring — when neither polarity reaches the >=2 threshold,
    // the entire run-line is omitted (the density panel still renders,
    // but with no run-length sub-row). Two-cue log packed into a single
    // bucket: active run = 1, quiet run = 0. The density panel renders
    // (count===1, totalCues===2 → worthShowing), but the run row is
    // suppressed.
    {
      const { renderShowSummaryHtml } = await import('./showSummaryHtml');
      const packed: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0,      kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 30_000, showElapsed: 30_000, kind: 'cue', cueNumber: '2', label: 'B' },
        ],
      };
      const html = renderShowSummaryHtml(packed, slotNames, {
        densityBucketMs: 60_000,
        title: 'v1.31 HTML packed',
        generatedAt: '2026-04-29T17:34:08.123Z',
      });
      if (!html.includes('Cue density over time')) {
        throw new Error('v1.31 HTML packed: density panel should still render');
      }
      if (html.includes('longest active stretch') || html.includes('longest dead-air')) {
        throw new Error(
          'v1.31 HTML packed: 1-bucket active + 0-bucket quiet must suppress the row'
        );
      }
    }
  }
  console.log('density run lengths export wiring (v1.31): OK');

  // ---------------------------------------------------------------------------
  // v1.32 — Pacing variability metrics (std-dev + CV + mean) on GapPercentiles.
  //
  // Extends the v1.27 pacing distribution panel with three additional fields
  // that close out the variability picture:
  //   - meanGapMs: arithmetic mean of the inter-cue gap pool (ms)
  //   - stdDevMs: population standard deviation (ms, divide by N not N-1)
  //   - coefficientOfVariation: stdDev / mean, dimensionless
  //
  // These read as a "pacing variability index" — sensitive to every observed
  // gap (vs. the IQR's middle-half window), and CV in particular is
  // dimensionless so an operator can cross-compare a tightly-paced 8s show
  // against a slow 60s show without normalizing tempo by hand.
  //
  // Cases pinned here:
  //   1. Empty / no-cue / single-fire log → all three fields null.
  //   2. Two cues → mean = the single gap, stdDev = 0, CV = 0 (degenerate
  //      single-observation case where dispersion is genuinely zero — every
  //      observation equals the mean by definition).
  //   3. Multi-cue log with hand-computed gaps → mean / std-dev / CV match
  //      the expected values to within floating-point tolerance.
  //   4. Std-dev is the *population* version (divide by N, not N-1). We pin
  //      this against a fixture where the two definitions differ visibly.
  //   5. CV is dimensionless and equals stdDev/mean exactly.
  //   6. CV is null when mean is zero (every gap was zero — vanishingly
  //      unlikely but defended).
  //   7. Empty gapPercentiles list still produces variability triple (the
  //      gap pool is independent of the percentile picks).
  //   8. JSON export carries `stdDevMs`, `coefficientOfVariation`, `meanGapMs`
  //      with the right shape; null values preserved (additive in v1 schema).
  //   9. Markdown export emits a "Std dev: …  ·  CV …" sub-line under the
  //      IQR sub-line when ≥ 2 gaps exist; suppressed when stdDev is null.
  //  10. HTML export renders a `.pct-variability` table with Std-dev and CV
  //      cells when ≥ 2 gaps exist; suppressed when stdDev is null.
  //  11. fmtCv formatter renders 2-decimal output, em-dash for null/junk.
  // ---------------------------------------------------------------------------
  {
    const {
      gapPercentiles: gapPctV32,
      fmtCv: fmtCvV32,
      buildShowSummaryJson: buildJsonV32,
      formatShowSummaryText: fmtTextV32,
    } = await import('./showStats');
    const { renderShowSummaryHtml: renderHtmlV32 } = await import('./showSummaryHtml');

    const slotNames32: (string | null)[] = new Array(100).fill(null);

    // (1) Empty / no-cue / single-fire log → all three fields null.
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      const r = gapPctV32(empty);
      if (r.stdDevMs !== null || r.coefficientOfVariation !== null || r.meanGapMs !== null) {
        throw new Error(`empty log → variability triple all null, got ${JSON.stringify(r)}`);
      }
      const single: ShowLog = {
        cap: 100,
        entries: [{ id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'A' }],
      };
      const r2 = gapPctV32(single);
      if (r2.stdDevMs !== null || r2.coefficientOfVariation !== null || r2.meanGapMs !== null) {
        throw new Error(`single-fire log → variability triple all null, got ${JSON.stringify(r2)}`);
      }
    }

    // (2) Two cues → mean = single gap, stdDev = 0, CV = 0.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
        ],
      };
      const r = gapPctV32(log);
      if (r.meanGapMs !== 1000) {
        throw new Error(`two-cue meanGapMs expected 1000, got ${r.meanGapMs}`);
      }
      if (r.stdDevMs !== 0) {
        throw new Error(`two-cue stdDevMs expected 0 (single observation = mean), got ${r.stdDevMs}`);
      }
      if (r.coefficientOfVariation !== 0) {
        throw new Error(`two-cue CV expected 0, got ${r.coefficientOfVariation}`);
      }
    }

    // (3) Five cues, gaps = [100, 200, 300, 400] → hand-computed:
    //   mean = (100 + 200 + 300 + 400) / 4 = 250
    //   variance (population, /N) = ((150)^2 + (50)^2 + (50)^2 + (150)^2) / 4
    //                              = (22500 + 2500 + 2500 + 22500) / 4 = 12500
    //   stdDev = sqrt(12500) ≈ 111.803
    //   CV = 111.803 / 250 ≈ 0.4472
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', label: 'B' }, // gap=100
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', label: 'C' }, // gap=200
          { id: 'd', firedAt: 600,  showElapsed: 0, kind: 'cue', label: 'D' }, // gap=300
          { id: 'e', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'E' }, // gap=400
        ],
      };
      const r = gapPctV32(log);
      const expectedMean = 250;
      const expectedStdDev = Math.sqrt(12500); // ≈ 111.8033988749895
      const expectedCv = expectedStdDev / expectedMean;
      if (r.meanGapMs === null || Math.abs(r.meanGapMs - expectedMean) > 1e-9) {
        throw new Error(`5-cue meanGapMs expected ${expectedMean}, got ${r.meanGapMs}`);
      }
      if (r.stdDevMs === null || Math.abs(r.stdDevMs - expectedStdDev) > 1e-6) {
        throw new Error(`5-cue stdDevMs expected ~${expectedStdDev.toFixed(6)}, got ${r.stdDevMs}`);
      }
      if (
        r.coefficientOfVariation === null ||
        Math.abs(r.coefficientOfVariation - expectedCv) > 1e-9
      ) {
        throw new Error(`5-cue CV expected ~${expectedCv.toFixed(9)}, got ${r.coefficientOfVariation}`);
      }
      // (5) CV equals stdDev/mean exactly.
      if (Math.abs(r.coefficientOfVariation - r.stdDevMs / r.meanGapMs) > 1e-12) {
        throw new Error('CV must equal stdDev / mean exactly');
      }
    }

    // (4) Pin population definition (divide by N, not N-1). Fixture where the
    // two definitions differ noticeably: gaps = [100, 200, 300]. Mean = 200.
    //   Population variance = ((100)^2 + 0 + (100)^2) / 3 = 6666.67
    //   Population stdDev = sqrt(6666.67) ≈ 81.65
    //   Sample variance = ((100)^2 + 0 + (100)^2) / 2 = 10000
    //   Sample stdDev = 100
    // Population value (81.65) is what we expect — confirms /N divisor.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,   showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 100, showElapsed: 0, kind: 'cue', label: 'B' }, // gap=100
          { id: 'c', firedAt: 300, showElapsed: 0, kind: 'cue', label: 'C' }, // gap=200
          { id: 'd', firedAt: 600, showElapsed: 0, kind: 'cue', label: 'D' }, // gap=300
        ],
      };
      const r = gapPctV32(log);
      const popStdDev = Math.sqrt(20000 / 3); // ≈ 81.6497
      const sampleStdDev = 100; // /N-1 form for comparison
      if (r.stdDevMs === null) throw new Error('stdDev should not be null');
      if (Math.abs(r.stdDevMs - popStdDev) > 1e-6) {
        throw new Error(
          `pop std-dev expected ~${popStdDev.toFixed(6)}, got ${r.stdDevMs} (this is the /N form)`
        );
      }
      // Sanity: ensure we're NOT computing the /N-1 form (Bessel's correction).
      if (Math.abs(r.stdDevMs - sampleStdDev) < 1e-6) {
        throw new Error(`std-dev must use /N (population), not /N-1 (sample)`);
      }
    }

    // (6) Empty gapPercentiles list: variability triple still computed (it's
    // independent of the percentile picks — describes the gap pool itself).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'C' },
        ],
      };
      const r = gapPctV32(log, []);
      if (r.rows.length !== 0) throw new Error('empty percentile list should produce no rows');
      if (r.meanGapMs === null) {
        throw new Error('mean must still be computed when percentile list is empty');
      }
      if (r.stdDevMs === null) {
        throw new Error('stdDev must still be computed when percentile list is empty');
      }
      if (r.coefficientOfVariation === null) {
        throw new Error('CV must still be computed when percentile list is empty');
      }
    }

    // (7) fmtCv formatter — null / junk → em-dash; numbers → 2-decimal.
    if (fmtCvV32(null) !== '—') throw new Error(`fmtCv(null) expected "—", got "${fmtCvV32(null)}"`);
    if (fmtCvV32(undefined) !== '—') {
      throw new Error(`fmtCv(undefined) expected "—", got "${fmtCvV32(undefined)}"`);
    }
    if (fmtCvV32(NaN) !== '—') throw new Error(`fmtCv(NaN) expected "—"`);
    if (fmtCvV32(-0.5) !== '—') {
      throw new Error(`fmtCv(negative) expected "—" (CV is non-negative)`);
    }
    if (fmtCvV32(0) !== '0.00') throw new Error(`fmtCv(0) expected "0.00", got "${fmtCvV32(0)}"`);
    if (fmtCvV32(0.324) !== '0.32') {
      throw new Error(`fmtCv(0.324) expected "0.32", got "${fmtCvV32(0.324)}"`);
    }
    // 1.107 is unambiguously above the 1.105 banker's-rounding edge case;
    // (1.105).toFixed(2) is implementation-defined due to float repr, so we
    // pick a value where Number.toFixed's behavior is uncontroversial.
    if (fmtCvV32(1.107) !== '1.11') {
      throw new Error(`fmtCv(1.107) expected "1.11", got "${fmtCvV32(1.107)}"`);
    }

    // (8) JSON export carries the variability triple with the right shape.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
          { id: 'd', firedAt: 600,  showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D' },
          { id: 'e', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'E' },
        ],
      };
      const json = buildJsonV32(log, slotNames32, {});
      const pd = json.pacingDistribution;
      if (typeof pd.stdDevMs !== 'number' || pd.stdDevMs === null) {
        throw new Error(`JSON pacingDistribution.stdDevMs must be a number, got ${pd.stdDevMs}`);
      }
      if (
        typeof pd.coefficientOfVariation !== 'number' ||
        pd.coefficientOfVariation === null
      ) {
        throw new Error(
          `JSON pacingDistribution.coefficientOfVariation must be a number, got ${pd.coefficientOfVariation}`
        );
      }
      if (typeof pd.meanGapMs !== 'number' || pd.meanGapMs === null) {
        throw new Error(`JSON pacingDistribution.meanGapMs must be a number, got ${pd.meanGapMs}`);
      }
      if (Math.abs(pd.meanGapMs - 250) > 1e-9) {
        throw new Error(`JSON meanGapMs expected 250, got ${pd.meanGapMs}`);
      }
      // Empty log → all three preserved as null in JSON (additive shape).
      const empty: ShowLog = { cap: 100, entries: [] };
      const emptyJson = buildJsonV32(empty, slotNames32, {});
      if (emptyJson.pacingDistribution.stdDevMs !== null) {
        throw new Error(`empty log JSON stdDevMs expected null, got ${emptyJson.pacingDistribution.stdDevMs}`);
      }
      if (emptyJson.pacingDistribution.coefficientOfVariation !== null) {
        throw new Error(`empty log JSON CV expected null`);
      }
      if (emptyJson.pacingDistribution.meanGapMs !== null) {
        throw new Error(`empty log JSON meanGapMs expected null`);
      }
      // v1 schema preserved — the additive fields don't bump the schema version.
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(
          `v1.32 must preserve v1 schema version, got ${json.schema}`
        );
      }
    }

    // (9) Markdown export emits Std-dev / CV sub-line when ≥ 2 gaps exist.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
          { id: 'd', firedAt: 600,  showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D' },
          { id: 'e', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'E' },
        ],
      };
      const md = fmtTextV32(log, slotNames32, {});
      if (!md.includes('## Pacing distribution')) {
        throw new Error('markdown should render Pacing distribution section');
      }
      if (!md.includes('Std dev:')) {
        throw new Error('markdown should render Std dev sub-line under IQR');
      }
      if (!md.includes('CV ')) {
        throw new Error('markdown should render CV inline with std-dev');
      }
      // Single-gap log → Pacing distribution suppressed → no Std-dev line.
      const singleGap: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
        ],
      };
      const md1 = fmtTextV32(singleGap, slotNames32, {});
      if (md1.includes('Std dev:')) {
        throw new Error('single-gap log should not render Std dev (panel suppressed)');
      }
    }

    // (10) HTML export renders the variability sub-row when ≥ 2 gaps exist.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'C' },
          { id: 'd', firedAt: 600,  showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'D' },
          { id: 'e', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'E' },
        ],
      };
      const html = renderHtmlV32(log, slotNames32, {});
      // Match the rendered table tag (not the CSS class definition in <style>)
      // so we test the actual rendered sub-row presence, not the styling.
      if (!html.includes('pct-table pct-variability')) {
        throw new Error('HTML should render .pct-variability sub-row');
      }
      if (!html.includes('Std dev')) {
        throw new Error('HTML should include Std dev label');
      }
      if (!html.includes('pct-stddev')) {
        throw new Error('HTML should render .pct-stddev cell');
      }
      // Single-gap log → distribution suppressed → no pct-variability either.
      const singleGap: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
        ],
      };
      const html1 = renderHtmlV32(singleGap, slotNames32, {});
      // Look for the rendered table tag specifically — the CSS class
      // definition for .pct-variability is always present in the <style>
      // block, so a substring check on the bare class name is too loose.
      if (html1.includes('pct-table pct-variability')) {
        throw new Error('single-gap log HTML should suppress variability sub-row');
      }
    }
  }
  console.log('pacing variability metrics (v1.32): OK');

  // -------------------------------------------------------------------------
  // v1.33 — Per-section pacing variability (stdDev + CV) on SectionStat.
  //
  // Section-level analog of the global v1.32 stdDev/CV. Mirrors the v1.28
  // (median) and v1.29 (tightest) per-section additions: every section in
  // the breakdown now also carries `stdDevGapMs` and `coefficientOfVariation`
  // fields surfacing the variability of its intra-section gap pool.
  //
  // Threshold here is `>= 2 fires` (not `>= 1 gap`) — for the global v1.32
  // the gap pool stays valid down to a single observation, but per-section
  // we honor the same blank-rather-than-zero rule the rest of the section
  // gap fields use: a single-fire section has no gap pool at all, so all
  // four gap-typed fields (avg / median / longest / shortest) are null,
  // and stdDev / CV follow the same convention. For the degenerate single-
  // gap case (two fires), stdDev = 0 and CV = 0 — every observation equals
  // the mean by definition.
  //
  // Cases pinned here:
  //   1. Single-fire section → stdDev null, CV null.
  //   2. Two-fire section → mean = single gap, stdDev = 0, CV = 0.
  //   3. Multi-fire section with hand-computed gaps → math matches the
  //      population formula (divide by N, not N-1) to floating-point
  //      tolerance.
  //   4. Cross-section traffic doesn't poison a section's stdDev — a non-
  //      VOX cue between two VOX cues stays out of VOX's gap pool.
  //   5. CSV append: header includes `,stdDevGapMs,coefficientOfVariation`
  //      on the right edge; multi-fire row carries integer stdDev + 6-dp
  //      CV; single-fire row's cells are blank.
  //   6. JSON section row carries `stdDevGapMs` and `coefficientOfVariation`
  //      with the same null convention as the rest of the section gap
  //      fields; schema version constant unchanged (additive).
  //   7. Markdown bullet emits `cv <fmtCv>` token at the right edge so a
  //      chat-paste reader sees the same column order as the modal table.
  //   8. HTML section table emits a "CV" <th> between "Longest" and "First
  //      fire", matching the modal's column order.
  // ---------------------------------------------------------------------------
  {
    const {
      sectionStats: sectionStats33,
      formatSectionStatsCsv: formatCsv33,
      buildShowSummaryJson: buildJson33,
      formatShowSummaryText: fmtText33,
    } = await import('./showStats');
    const { renderShowSummaryHtml: renderHtml33 } = await import('./showSummaryHtml');

    // (1) Single-fire section → stdDev null, CV null. Pairs with the v1.29
    // single-fire test that already pins the rest of the gap fields.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 's1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const sections = sectionStats33(log);
      const solo = sections.find((s) => s.name === 'SOLO');
      if (!solo) throw new Error('v1.33 SOLO section missing');
      if (solo.stdDevGapMs !== null) {
        throw new Error(`v1.33 single-fire stdDevGapMs must be null, got ${solo.stdDevGapMs}`);
      }
      if (solo.coefficientOfVariation !== null) {
        throw new Error(`v1.33 single-fire CV must be null, got ${solo.coefficientOfVariation}`);
      }
    }

    // (2) Two-fire section → degenerate single-gap case: mean = the gap,
    // stdDev = 0, CV = 0. Matches the global v1.32 two-cue invariant.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats33(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('v1.33 VOX section missing');
      if (vox.stdDevGapMs !== 0) {
        throw new Error(`v1.33 two-fire stdDev expected 0, got ${vox.stdDevGapMs}`);
      }
      if (vox.coefficientOfVariation !== 0) {
        throw new Error(`v1.33 two-fire CV expected 0, got ${vox.coefficientOfVariation}`);
      }
    }

    // (3) Multi-fire section with hand-computed gaps. Same fixture as the
    // global v1.32 5-cue test (gaps = [100, 200, 300, 400]) so the math
    // numbers transfer:
    //   mean = 250, populationVariance = 12500, stdDev ≈ 111.803, CV ≈ 0.4472.
    // Pinning to within floating-point tolerance.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 100,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' }, // gap=100
          { id: 'v3', firedAt: 300,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' }, // gap=200
          { id: 'v4', firedAt: 600,  showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V4', cueCategory: 'VOX' }, // gap=300
          { id: 'v5', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'V5', cueCategory: 'VOX' }, // gap=400
        ],
      };
      const sections = sectionStats33(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('v1.33 VOX section missing');
      const expectedStdDev = Math.sqrt(12500); // ≈ 111.8033988749895
      const expectedCv = expectedStdDev / 250;
      if (vox.stdDevGapMs === null || Math.abs(vox.stdDevGapMs - expectedStdDev) > 1e-6) {
        throw new Error(`v1.33 multi-fire stdDev expected ~${expectedStdDev.toFixed(6)}, got ${vox.stdDevGapMs}`);
      }
      if (
        vox.coefficientOfVariation === null ||
        Math.abs(vox.coefficientOfVariation - expectedCv) > 1e-9
      ) {
        throw new Error(`v1.33 multi-fire CV expected ~${expectedCv.toFixed(9)}, got ${vox.coefficientOfVariation}`);
      }
      // Sanity: CV equals stdDev/avg exactly. The avg is the mean of the
      // gap pool, which is exactly what the section's avgGapMs reports.
      if (vox.avgGapMs === null || Math.abs(vox.avgGapMs - 250) > 1e-9) {
        throw new Error(`v1.33 fixture avgGapMs expected 250, got ${vox.avgGapMs}`);
      }
      if (Math.abs(vox.coefficientOfVariation - vox.stdDevGapMs / vox.avgGapMs) > 1e-12) {
        throw new Error('v1.33 CV must equal stdDev / avg exactly');
      }
    }

    // (4) Cross-section traffic isolation. A BAND cue between two VOX cues
    // doesn't pollute VOX's gap pool — VOX gaps are 1000 and 4000 (between
    // v1↔v2 and v2↔v3), not 1000/2000/2000 (which would be the result if
    // BAND traffic split the VOX gap). VOX mean = 2500, population variance
    // = ((1000-2500)^2 + (4000-2500)^2) / 2 = (2.25e6 + 2.25e6) / 2 = 2.25e6,
    // stdDev = 1500.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 3000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'v3', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V3', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats33(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('v1.33 cross-section VOX missing');
      if (vox.stdDevGapMs === null || Math.abs(vox.stdDevGapMs - 1500) > 1e-9) {
        throw new Error(`v1.33 cross-section VOX stdDev expected 1500, got ${vox.stdDevGapMs}`);
      }
      // CV = 1500 / 2500 = 0.6.
      if (
        vox.coefficientOfVariation === null ||
        Math.abs(vox.coefficientOfVariation - 0.6) > 1e-9
      ) {
        throw new Error(`v1.33 cross-section VOX CV expected 0.6, got ${vox.coefficientOfVariation}`);
      }
    }

    // (5) CSV append: header tail picks up `,stdDevGapMs,coefficientOfVariation`
    // (columns 11 and 12, 1-indexed). Multi-fire row carries integer stdDev +
    // 6-dp CV. Single-fire row's cells are blank.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' }, // gaps: 1000, 4000 → mean=2500, stdDev=1500
          { id: 's1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const csv = formatCsv33(log);
      const lines = csv.split('\n').filter((l) => l.length > 0);
      if (!lines[0].includes(',stdDevGapMs,')) {
        throw new Error(`v1.33 CSV header missing stdDevGapMs column: ${lines[0]}`);
      }
      // v1.33 originally pinned the CSV header tail with `endsWith(',coefficientOfVariation')`;
      // relaxed when v1.37 appended `,iqrGapMs` on the right edge (append-only
      // policy means any future minor that appends a column moves the tail).
      // The invariant we still pin is that stdDevGapMs lives at index 10 and
      // coefficientOfVariation lives at index 11 (1-indexed: columns 11 / 12) —
      // the columns the v1.33 export contract committed to.
      const headerCols = lines[0].split(',');
      if (headerCols.length < 12) {
        throw new Error(`v1.33 CSV header column count expected >= 12, got ${headerCols.length}`);
      }
      if (headerCols[10] !== 'stdDevGapMs') {
        throw new Error(`v1.33 column 11 must be stdDevGapMs, got: ${headerCols[10]}`);
      }
      if (headerCols[11] !== 'coefficientOfVariation') {
        throw new Error(`v1.33 column 12 must be coefficientOfVariation, got: ${headerCols[11]}`);
      }
      // VOX row: stdDev = 1500, CV = 0.600000.
      const voxLine = lines.find((l) => l.includes(',VOX,'));
      if (!voxLine) throw new Error('v1.33 VOX row missing');
      const voxCells = voxLine.split(',');
      if (voxCells[10] !== '1500') {
        throw new Error(`v1.33 VOX stdDevGapMs cell expected "1500", got "${voxCells[10]}"`);
      }
      if (voxCells[11] !== '0.600000') {
        throw new Error(`v1.33 VOX CV cell expected "0.600000", got "${voxCells[11]}"`);
      }
      // SOLO single-fire → blank stdDev and blank CV.
      const soloLine = lines.find((l) => l.includes(',SOLO,'));
      if (!soloLine) throw new Error('v1.33 SOLO row missing');
      const soloCells = soloLine.split(',');
      if (soloCells[10] !== '') {
        throw new Error(`v1.33 SOLO stdDev cell expected blank, got "${soloCells[10]}"`);
      }
      if (soloCells[11] !== '') {
        throw new Error(`v1.33 SOLO CV cell expected blank, got "${soloCells[11]}"`);
      }
    }

    // (6) JSON section row carries `stdDevGapMs` + `coefficientOfVariation`.
    // Multi-fire → numeric; single-fire → null. Schema version unchanged.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 's1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const json = buildJson33(log, []);
      if (!Array.isArray(json.sections)) throw new Error('v1.33 JSON sections array missing');
      const vox = json.sections.find((s) => s.name === 'VOX');
      const solo = json.sections.find((s) => s.name === 'SOLO');
      if (!vox || !solo) throw new Error('v1.33 VOX/SOLO sections missing in JSON');
      if (vox.stdDevGapMs === null || Math.abs(vox.stdDevGapMs - 1500) > 1e-9) {
        throw new Error(`v1.33 JSON VOX stdDevGapMs expected 1500, got ${vox.stdDevGapMs}`);
      }
      if (
        vox.coefficientOfVariation === null ||
        Math.abs(vox.coefficientOfVariation - 0.6) > 1e-9
      ) {
        throw new Error(`v1.33 JSON VOX CV expected 0.6, got ${vox.coefficientOfVariation}`);
      }
      if (solo.stdDevGapMs !== null) {
        throw new Error(`v1.33 JSON SOLO stdDev expected null, got ${solo.stdDevGapMs}`);
      }
      if (solo.coefficientOfVariation !== null) {
        throw new Error(`v1.33 JSON SOLO CV expected null, got ${solo.coefficientOfVariation}`);
      }
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.33 must remain in v1 schema, got ${json.schema}`);
      }
    }

    // (7) Markdown section bullet emits `cv <fmtCv>` token at the right edge.
    // Position: must come AFTER `longest ` so the existing column order
    // (avg → median → tightest → longest) stays stable for readers who
    // memorized it.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 14000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'B2', cueCategory: 'BAND' },
        ],
      };
      const md = fmtText33(log, []);
      if (!md.includes('## By section')) throw new Error('v1.33 markdown section header missing');
      const voxBullet = md.split('\n').find((l) => l.startsWith('• VOX'));
      if (!voxBullet) throw new Error('v1.33 VOX section bullet missing');
      if (!voxBullet.includes('cv ')) {
        throw new Error(`v1.33 VOX bullet missing cv token: ${voxBullet}`);
      }
      // Position check: cv must come AFTER 'longest '.
      const longIdx = voxBullet.indexOf('longest ');
      const cvIdx = voxBullet.indexOf('cv ');
      if (!(longIdx > 0 && longIdx < cvIdx)) {
        throw new Error(
          `v1.33 markdown bullet column order wrong: longest=${longIdx}, cv=${cvIdx} in: ${voxBullet}`
        );
      }
      // VOX CV = 0.6; fmtCv renders as "0.60".
      if (!voxBullet.includes('cv 0.60')) {
        throw new Error(`v1.33 VOX CV expected "cv 0.60" in bullet: ${voxBullet}`);
      }
    }

    // (8) HTML section table includes a "CV" <th> between "Longest" and
    // "First fire" — matches the modal's column order so paper / PDF
    // archival surfaces line up with the on-screen view.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 14000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'B2', cueCategory: 'BAND' },
        ],
      };
      const html = renderHtml33(log, []);
      if (!html.includes('<th class="num">CV</th>')) {
        throw new Error('v1.33 HTML section table missing "CV" <th>');
      }
      // Column order: Longest must precede CV must precede First fire.
      const longIdx = html.indexOf('<th class="num">Longest</th>');
      const cvIdx = html.indexOf('<th class="num">CV</th>');
      const firstFireIdx = html.indexOf('<th class="num">First fire</th>');
      if (!(longIdx > 0 && longIdx < cvIdx && cvIdx < firstFireIdx)) {
        throw new Error(
          `v1.33 HTML <th> order wrong: longest=${longIdx}, cv=${cvIdx}, firstFire=${firstFireIdx}`
        );
      }
    }
  }
  console.log('per-section pacing variability (v1.33): OK');

  // ---------------------------------------------------------------------------
  // v1.34 — Stage Layout: scribble-strip → role classifier + section assembly.
  //
  // The Stage tab buckets input channels by performer/instrument role. The
  // classifier is purely name-driven (regex against the lowercased scribble
  // strip), so we pin down both the per-name contract and the bucketing
  // behavior here. Every check is hermetic — no store interaction.
  // ---------------------------------------------------------------------------
  {
    const {
      classifyChannelName,
      buildStageLayout,
      tallyRoles,
      ROLE_LABELS,
      SECTION_ORDER,
    } = await import('./stageLayout');

    // (1) Every role declared in SECTION_ORDER must have a label, and vice
    // versa — guards the "add a role to one place but forget the other"
    // failure mode.
    for (const role of SECTION_ORDER) {
      if (typeof ROLE_LABELS[role] !== 'string' || !ROLE_LABELS[role]) {
        throw new Error(`v1.34 SECTION_ORDER role missing label: ${role}`);
      }
    }
    for (const role of Object.keys(ROLE_LABELS)) {
      if (!(SECTION_ORDER as readonly string[]).includes(role)) {
        throw new Error(`v1.34 ROLE_LABELS role missing from SECTION_ORDER: ${role}`);
      }
    }

    // (2) Per-name classification — a curated set covering common scribble
    // shorthand that engineers actually type. Each row is [name, expected
    // role]; failures throw with the offending pair so the diagnostic is
    // immediately actionable.
    const cases: Array<[string, string]> = [
      // Drums
      ['Kick', 'kick'],
      ['kick in', 'kick'],
      ['BD', 'kick'],
      ['Snare Top', 'snare'],
      ['SnrBot', 'snare'],
      ['SD', 'snare'],
      ['Hi Hat', 'hat'],
      ['HH', 'hat'],
      ['Tom 1', 'tom'],
      ['Floor Tom', 'tom'],
      ['OH L', 'cymbal'],
      ['Ride', 'cymbal'],
      ['Crash', 'cymbal'],
      ['Tambourine', 'percussion'],
      ['Conga', 'percussion'],
      // Bass
      ['Bass DI', 'bass'],
      ['Upright Bass', 'bass'],
      // Guitars
      ['Gtr 1', 'guitar'],
      ['Acoustic Gtr', 'guitar'],
      ['Banjo', 'guitar'],
      // Keys
      ['Piano L', 'keys'],
      ['Synth', 'keys'],
      ['Hammond', 'keys'],
      // Horns / strings
      ['Sax', 'horns'],
      ['Trumpet', 'horns'],
      ['Violin', 'strings'],
      // Vocals
      ['Lead Vox', 'lead-vocal'],
      ['LV', 'lead-vocal'],
      ['Vox 1', 'lead-vocal'],
      ['Vocal', 'lead-vocal'],
      ['BGV 1', 'bgv'],
      ['Backing Vox', 'bgv'],
      ['Harmony', 'bgv'],
      ['Choir', 'bgv'],
      // Tracks / speech
      ['Click', 'tracks'],
      ['Track L', 'tracks'],
      ['Playback', 'tracks'],
      ['MC', 'speech'],
      // Empty / unrecognized
      ['', 'unknown'],
      ['   ', 'unknown'],
      ['Squizmoid', 'unknown'],
    ];
    for (const [name, expected] of cases) {
      const actual = classifyChannelName(name);
      if (actual !== expected) {
        throw new Error(
          `v1.34 classifyChannelName("${name}") = "${actual}", expected "${expected}"`
        );
      }
    }

    // (3) buildStageLayout — clusters a tiny synthetic channel set into the
    // right sections, in SECTION_ORDER, with empty buckets pruned.
    function mkChannel(idx: number, name: string, on = true, fader = 0.75) {
      // We only construct the fields buildStageLayout reads — TypeScript
      // will of course want the full Channel shape, so we cast through
      // unknown. The classifier doesn't peek at any of the elided fields.
      return {
        index: idx,
        config: { name, color: 'OFF', icon: 1, source: idx },
        mix: { on, fader, pan: 0, mono: false, mlevel: 0, sends: [] },
        grp: { dca: '00000000', mute: '000000' },
      } as unknown as import('../types/scene').Channel;
    }
    const synthChannels = [
      mkChannel(1, 'Kick'),
      mkChannel(2, 'Snare Top'),
      mkChannel(3, 'SnrBot'),
      mkChannel(4, 'OH L'),
      mkChannel(5, 'OH R'),
      mkChannel(6, 'Bass DI'),
      mkChannel(7, 'Gtr 1'),
      mkChannel(8, 'Lead Vox'),
      mkChannel(9, 'BGV 1'),
      mkChannel(10, 'BGV 2'),
      mkChannel(11, '???', false, 0),
      mkChannel(12, ''),
    ];
    const layout = buildStageLayout(synthChannels);

    // Section ordering — drums precede vocals precede unknown.
    const order = layout.sections.map((s) => s.role);
    if (order.indexOf('kick') === -1) throw new Error('v1.34 missing kick section');
    if (order.indexOf('lead-vocal') === -1) throw new Error('v1.34 missing lead-vocal section');
    if (order.indexOf('unknown') === -1) throw new Error('v1.34 missing unknown section');
    if (order.indexOf('kick') > order.indexOf('lead-vocal')) {
      throw new Error('v1.34 kick should appear before lead-vocal');
    }
    if (order.indexOf('lead-vocal') > order.indexOf('unknown')) {
      throw new Error('v1.34 lead-vocal should appear before unknown');
    }

    // Counts — totalChannels matches the input length minus nothing, since
    // all 12 land in some bucket. unknownCount counts only "??" and "".
    if (layout.totalChannels !== 12) {
      throw new Error(`v1.34 totalChannels=${layout.totalChannels}, expected 12`);
    }
    if (layout.unknownCount !== 2) {
      throw new Error(`v1.34 unknownCount=${layout.unknownCount}, expected 2`);
    }
    // activeChannels — ch 11 is muted (on=false), ch 12 has fader 0.75 +
    // on=true so it's active despite being unnamed. Eleven of the twelve
    // are non-muted with fader > 0.
    if (layout.activeChannels !== 11) {
      throw new Error(`v1.34 activeChannels=${layout.activeChannels}, expected 11`);
    }

    // Within-section sort — entries land in ascending channel index order.
    const bgvSection = layout.sections.find((s) => s.role === 'bgv');
    if (!bgvSection) throw new Error('v1.34 missing bgv section');
    if (bgvSection.entries[0].index !== 9 || bgvSection.entries[1].index !== 10) {
      throw new Error(
        `v1.34 bgv entries out of order: ${bgvSection.entries
          .map((e) => e.index)
          .join(',')}`
      );
    }

    // (4) Empty input — empty layout + zero counts; no exceptions, no
    // sections.
    const empty = buildStageLayout([]);
    if (empty.sections.length !== 0) {
      throw new Error(`v1.34 empty input produced ${empty.sections.length} sections`);
    }
    if (empty.totalChannels !== 0 || empty.activeChannels !== 0) {
      throw new Error('v1.34 empty input must yield zero counts');
    }

    // (5) tallyRoles convenience — same input as the layout test, expects
    // the same per-role counts and omits zero-roles.
    const tally = tallyRoles(synthChannels);
    if (tally.kick !== 1) throw new Error(`v1.34 tally.kick=${tally.kick}`);
    if (tally.snare !== 2) throw new Error(`v1.34 tally.snare=${tally.snare}`);
    if (tally['lead-vocal'] !== 1) throw new Error(`v1.34 tally.lead-vocal=${tally['lead-vocal']}`);
    if (tally.bgv !== 2) throw new Error(`v1.34 tally.bgv=${tally.bgv}`);
    if (tally.unknown !== 2) throw new Error(`v1.34 tally.unknown=${tally.unknown}`);
    // Zero-roles must be absent (not present with value 0).
    if ('strings' in tally) throw new Error('v1.34 tally must omit zero-count roles');
    if ('tracks' in tally) throw new Error('v1.34 tally must omit zero-count roles');
  }
  console.log('stage layout classifier (v1.34): OK');

  // ---------------------------------------------------------------------------
  // v1.35 — Stage layout text + CSV export
  //
  // The Stage tab now exposes "Copy text" + "Download CSV" buttons that
  // call pure exporters in stageLayout.ts. We pin down both formats here:
  //   - text export: title line, summary line, section headers + entries
  //   - CSV export:  stable header row, one row per channel, faderDb sentinel
  //   - filtering:   activeOnly drops muted / floored entries from BOTH formats
  // ---------------------------------------------------------------------------
  {
    const {
      buildStageLayout,
      formatStageLayoutText,
      formatStageLayoutCsv,
      fader01ToDbApprox,
    } = await import('./stageLayout');
    const { faderToDb } = await import('./writer');

    function mkCh(idx: number, name: string, on = true, fader = 0.75) {
      return {
        index: idx,
        config: { name, color: 'OFF', icon: 1, source: idx },
        mix: { on, fader, pan: 0, mono: false, mlevel: 0, sends: [] },
        grp: { dca: '00000000', mute: '000000' },
      } as unknown as import('../types/scene').Channel;
    }

    // dB approximation parity — the exporters inline a piecewise table to
    // avoid pulling writer.ts into the export bundle. If the two ever
    // diverge by more than a hair (rounding), the printed dB on the
    // operator's stage sheet will disagree with the dB shown in every
    // other view. Spot-check a handful of break points.
    for (const f of [0, 0.0625, 0.1875, 0.375, 0.5, 0.625, 0.75, 0.875, 1.0]) {
      const a = fader01ToDbApprox(f);
      const b = faderToDb(f);
      if (Math.abs(a - b) > 0.001) {
        throw new Error(
          `v1.35 dB tables diverge at fader=${f}: stageLayout=${a}, writer=${b}`
        );
      }
    }

    const synthChannels = [
      mkCh(1, 'Kick'),
      mkCh(2, 'Snare Top'),
      mkCh(3, 'Bass DI', true, 0.5),    // -10 dB exactly
      mkCh(4, 'Lead Vox'),
      mkCh(5, 'BGV 1', false, 0.75),    // muted
      mkCh(6, 'BGV, "Tour"'),           // CSV escape — both comma + quotes
      mkCh(7, '', true, 0),             // floored fader, unnamed → unknown
    ];
    const layout = buildStageLayout(synthChannels);

    // (1) Text export — defaults
    {
      const text = formatStageLayoutText(layout);
      if (!text.startsWith('# Stage Layout\n')) {
        throw new Error(`v1.35 text default title missing: ${text.slice(0, 60)}`);
      }
      // Summary line: 7 channels • 5 live • 1 unclassified (ch 7 → unknown)
      if (!text.includes('7 channels • 5 live • 1 unclassified')) {
        throw new Error(`v1.35 text summary line wrong: ${text}`);
      }
      // Section header pattern uses ## prefix and includes the per-section count
      if (!/^## Kick \(1\)$/m.test(text)) {
        throw new Error('v1.35 text Kick header missing or malformed');
      }
      // Muted entry must say MUTE rather than a dB number
      if (!/^\s+05\s+BGV 1\s+MUTE$/m.test(text)) {
        throw new Error('v1.35 text MUTE marker missing for ch 5');
      }
      // Floored fader entry must surface as "-inf dB"
      if (!text.includes('-inf dB')) {
        throw new Error('v1.35 text -inf dB sentinel missing');
      }
      // Trailing newline so concatenated multi-export blobs stay parseable
      if (!text.endsWith('\n')) throw new Error('v1.35 text must end with newline');
    }

    // (2) Text export — custom title + empty title both honored
    {
      const titled = formatStageLayoutText(layout, { title: 'Saturday — Main' });
      if (!titled.startsWith('# Saturday — Main\n')) {
        throw new Error('v1.35 text custom title not applied');
      }
      const untitled = formatStageLayoutText(layout, { title: '' });
      if (untitled.startsWith('# ')) {
        throw new Error('v1.35 text empty title should suppress the title line');
      }
      // Summary line must still be present even without a title.
      if (!untitled.includes('channels')) {
        throw new Error('v1.35 text untitled body missing summary line');
      }
    }

    // (3) Text export — activeOnly drops the muted + floored entries
    {
      const filtered = formatStageLayoutText(layout, { activeOnly: true });
      if (filtered.includes('BGV 1')) {
        throw new Error('v1.35 text activeOnly should hide muted ch 5');
      }
      if (filtered.includes('MUTE')) {
        throw new Error('v1.35 text activeOnly should not surface MUTE rows');
      }
      // ch 7 is floored (fader 0) and unnamed — must be hidden too. The
      // unknown bucket should be empty after filtering, so its header
      // shouldn't appear at all.
      if (filtered.includes('Other / Unassigned')) {
        throw new Error('v1.35 text activeOnly should prune empty unknown section');
      }
      // Summary line should reflect the filtered counts (5 channels, 5 live, 0 unclassified).
      if (!filtered.includes('5 channels • 5 live')) {
        throw new Error(`v1.35 text activeOnly summary wrong: ${filtered}`);
      }
      if (filtered.includes('unclassified')) {
        throw new Error('v1.35 text activeOnly summary should drop the unclassified clause');
      }
    }

    // (4) Text export — empty layout renders the "(no channels)" sentinel
    {
      const empty = buildStageLayout([]);
      const text = formatStageLayoutText(empty);
      if (!text.includes('(no channels)')) {
        throw new Error('v1.35 text empty layout must render "(no channels)" sentinel');
      }
      if (!text.includes('0 channels • 0 live')) {
        throw new Error('v1.35 text empty layout must render zero-summary line');
      }
    }

    // (5) CSV export — header is stable and rows match expectations
    {
      const csv = formatStageLayoutCsv(layout);
      const lines = csv.split('\n');
      const expectedHeader =
        'channel,name,role,roleLabel,faderDb,muted,active,color,dca,muteGroup';
      if (lines[0] !== expectedHeader) {
        throw new Error(`v1.35 CSV header wrong: ${lines[0]}`);
      }
      // Trailing newline — the last entry should be the "" after the final \n.
      if (lines[lines.length - 1] !== '') {
        throw new Error('v1.35 CSV must end with trailing newline');
      }
      // Body row count = 7 channels (no filter). Header + 7 rows + 1 empty
      // tail = 9 entries.
      if (lines.length !== 9) {
        throw new Error(`v1.35 CSV expected 9 lines (header+7+tail), got ${lines.length}`);
      }
      // Bass row — fader 0.5 → -10.0 dB
      const bassRow = lines.find((l) => l.startsWith('3,'));
      if (!bassRow) throw new Error('v1.35 CSV missing bass row');
      if (!bassRow.includes(',-10.0,')) {
        throw new Error(`v1.35 CSV bass dB wrong: ${bassRow}`);
      }
      if (!bassRow.includes('false,true,')) {
        throw new Error(`v1.35 CSV bass muted/active flags wrong: ${bassRow}`);
      }
      // Muted row (ch 5) — muted=true, active=false
      const mutedRow = lines.find((l) => l.startsWith('5,'));
      if (!mutedRow || !mutedRow.includes('true,false,')) {
        throw new Error(`v1.35 CSV muted-row flags wrong: ${mutedRow}`);
      }
      // CSV escape — ch 6 has a comma + quotes in its name. The cell must
      // be quoted with internal quotes doubled per RFC-4180.
      const escapedRow = lines.find((l) => l.startsWith('6,'));
      if (!escapedRow) throw new Error('v1.35 CSV missing escape-test row');
      if (!escapedRow.includes('"BGV, ""Tour"""')) {
        throw new Error(`v1.35 CSV escape malformed: ${escapedRow}`);
      }
      // Floored fader (ch 7) emits the -inf sentinel.
      const flooredRow = lines.find((l) => l.startsWith('7,'));
      if (!flooredRow || !flooredRow.includes(',-inf,')) {
        throw new Error(`v1.35 CSV floored row missing -inf: ${flooredRow}`);
      }
    }

    // (6) CSV export — activeOnly drops muted + floored rows
    {
      const csv = formatStageLayoutCsv(layout, { activeOnly: true });
      // 5 active channels (ch 1, 2, 3, 4, 6). Header + 5 + tail = 7 lines.
      const lines = csv.split('\n');
      if (lines.length !== 7) {
        throw new Error(`v1.35 CSV activeOnly expected 7 lines, got ${lines.length}`);
      }
      // No row should start with "5," (muted) or "7," (floored).
      for (const l of lines) {
        if (l.startsWith('5,') || l.startsWith('7,')) {
          throw new Error(`v1.35 CSV activeOnly leaked dropped row: ${l}`);
        }
      }
    }

    // (7) CSV export — empty layout = header only (plus trailing newline)
    {
      const empty = buildStageLayout([]);
      const csv = formatStageLayoutCsv(empty);
      const expected =
        'channel,name,role,roleLabel,faderDb,muted,active,color,dca,muteGroup\n';
      if (csv !== expected) {
        throw new Error(`v1.35 CSV empty layout wrong: ${JSON.stringify(csv)}`);
      }
    }

    // (8) Pure determinism — exporting the same layout twice yields the
    // exact same string. Guards against accidental Date.now() / Math.random()
    // creeping in during a future refactor.
    {
      const a = formatStageLayoutText(layout, { title: 'Determinism' });
      const b = formatStageLayoutText(layout, { title: 'Determinism' });
      if (a !== b) throw new Error('v1.35 text export is not deterministic');
      const x = formatStageLayoutCsv(layout);
      const y = formatStageLayoutCsv(layout);
      if (x !== y) throw new Error('v1.35 CSV export is not deterministic');
    }
  }
  console.log('stage layout export (v1.35): OK');

  // ---------------------------------------------------------------------------
  // v1.36 — Send Matrix: per-source sends grid + filter / export helpers.
  //
  // The matrix is the inverse of SendsPanel: rows = input sources (channels +
  // aux ins + FX returns), columns = the 16 buses, cells = on/level/tap. The
  // contract pinned here is what the React view + CSV / text exporters rely
  // on, so a future refactor that breaks shape gets caught at smoke time.
  // ---------------------------------------------------------------------------
  {
    const {
      buildSendMatrix,
      applySendMatrixFilters,
      formatSendMatrixText,
      formatSendMatrixCsv,
      fader01ToDbApprox,
    } = await import('./sendMatrix');

    // dB approximation must agree with writer.ts at the anchor points the
    // exporters key off of. Floor at 0 → −90, midpoint 0.5 → −10, unity at
    // 0.75 → 0 dB, ceiling at 1.0 → +10 dB.
    if (fader01ToDbApprox(0) !== -90) throw new Error('SM: fader 0 must be -90');
    if (Math.abs(fader01ToDbApprox(0.5) - -10) > 1e-6) {
      throw new Error(`SM: fader 0.5 should be -10 dB, got ${fader01ToDbApprox(0.5)}`);
    }
    if (Math.abs(fader01ToDbApprox(0.75) - 0) > 1e-6) {
      throw new Error('SM: fader 0.75 (unity) must be 0 dB');
    }
    if (Math.abs(fader01ToDbApprox(1.0) - 10) > 1e-6) {
      throw new Error('SM: fader 1.0 (ceiling) must be +10 dB');
    }

    // Build a small scene-shaped fixture: name a couple of channels, light
    // up a handful of sends, mute a row, leave another with no live sends.
    const seed = createDefaultScene(0, 'matrix test', '');
    seed.channels[0].config.name = 'Kick';
    seed.channels[1].config.name = 'Snare';
    seed.channels[2].config.name = 'Bass DI';
    seed.channels[0].mix.fader = 0.75;       // unity
    seed.channels[0].mix.sends[1].on = true;
    seed.channels[0].mix.sends[1].level = 0.625; // -5 dB
    seed.channels[0].mix.sends[5].on = true;
    seed.channels[0].mix.sends[5].level = 0.875; // +5 dB
    seed.channels[1].mix.fader = 0.5;        // -10
    seed.channels[1].mix.sends[1].on = true;
    seed.channels[1].mix.sends[1].level = 0.75;  // 0 dB
    // Mute channel 3 so the activeOnly filter has something to drop.
    seed.channels[2].mix.on = false;
    // Aux 1 has no sends — exercises the hasSendsOnly filter.
    seed.auxIns[0].config.name = 'Click';

    const matrix = buildSendMatrix(seed);
    if (matrix.buses.length !== 16) {
      throw new Error(`SM: bus header should be 16 wide, got ${matrix.buses.length}`);
    }
    // Row count: 32 channels + 8 aux + 8 fx = 48.
    if (matrix.rows.length !== 48) {
      throw new Error(`SM: row count should be 48, got ${matrix.rows.length}`);
    }
    // Channel rows come first.
    if (matrix.rows[0].kind !== 'channel' || matrix.rows[0].index !== 1) {
      throw new Error('SM: rows[0] should be channel 1');
    }
    // Aux ins follow.
    if (matrix.rows[32].kind !== 'auxin' || matrix.rows[32].index !== 1) {
      throw new Error('SM: rows[32] should be aux 1');
    }
    // FX returns last.
    if (matrix.rows[40].kind !== 'fxrtn' || matrix.rows[40].index !== 1) {
      throw new Error('SM: rows[40] should be fx 1');
    }

    // Active send tally: ch1 → 2 sends, ch2 → 1 send, total 3.
    if (matrix.totalActiveSends !== 3) {
      throw new Error(`SM: totalActiveSends should be 3, got ${matrix.totalActiveSends}`);
    }
    // Per-bus tally: bus 1 = 2 (ch1 + ch2), bus 5 = 1 (ch1), rest = 0.
    if (matrix.busActiveCounts[0] !== 2) {
      throw new Error(`SM: bus 1 should have 2 sends, got ${matrix.busActiveCounts[0]}`);
    }
    if (matrix.busActiveCounts[4] !== 1) {
      throw new Error(`SM: bus 5 should have 1 send, got ${matrix.busActiveCounts[4]}`);
    }
    if (matrix.busActiveCounts[3] !== 0) {
      throw new Error(`SM: bus 4 should have 0 sends, got ${matrix.busActiveCounts[3]}`);
    }

    // Per-row counts mirror the channel-side tally.
    if (matrix.rows[0].activeSendCount !== 2) {
      throw new Error('SM: ch1 row should report 2 active sends');
    }
    if (matrix.rows[1].activeSendCount !== 1) {
      throw new Error('SM: ch2 row should report 1 active send');
    }
    if (matrix.rows[2].activeSendCount !== 0) {
      throw new Error('SM: ch3 row should report 0 active sends (muted, no sends)');
    }

    // Cell shape: ch1 → bus 1 (idx 0) is on at -5 dB.
    {
      const cell = matrix.rows[0].sends[0];
      if (cell.bus !== 1) throw new Error(`SM: cell bus index should be 1, got ${cell.bus}`);
      if (!cell.on) throw new Error('SM: ch1→bus1 should be on');
      if (Math.abs(fader01ToDbApprox(cell.level) - -5) > 0.01) {
        throw new Error(`SM: ch1→bus1 should be -5 dB, got ${fader01ToDbApprox(cell.level)}`);
      }
    }

    // ----- Filter pass: activeOnly must drop the muted channel 3 -----------
    {
      const filtered = applySendMatrixFilters(matrix, { activeOnly: true });
      const ch3 = filtered.rows.find((r) => r.kind === 'channel' && r.index === 3);
      if (ch3) throw new Error('SM: activeOnly should drop muted channel 3');
      // Channel 1 + 2 (live and have non-zero faders) must remain.
      const ch1 = filtered.rows.find((r) => r.kind === 'channel' && r.index === 1);
      if (!ch1) throw new Error('SM: activeOnly should retain channel 1');
    }

    // ----- Filter pass: hasSendsOnly drops everything with 0 sends ---------
    {
      const filtered = applySendMatrixFilters(matrix, { hasSendsOnly: true });
      // Only ch1 + ch2 have live sends in the fixture.
      if (filtered.rows.length !== 2) {
        throw new Error(`SM: hasSendsOnly should keep 2 rows, got ${filtered.rows.length}`);
      }
      if (filtered.totalActiveSends !== 3) {
        throw new Error('SM: hasSendsOnly: totalActiveSends should still be 3');
      }
    }

    // ----- Filter pass: kind whitelist drops aux + fx rows ------------------
    {
      const filtered = applySendMatrixFilters(matrix, { kinds: ['channel'] });
      if (filtered.rows.length !== 32) {
        throw new Error(`SM: kinds=[channel] should yield 32 rows, got ${filtered.rows.length}`);
      }
      const stray = filtered.rows.find((r) => r.kind !== 'channel');
      if (stray) throw new Error('SM: non-channel row leaked through kind filter');
    }

    // ----- Filter pass: bus whitelist narrows the column header + tally ----
    {
      const filtered = applySendMatrixFilters(matrix, { buses: [1, 5] });
      if (filtered.buses.length !== 2) {
        throw new Error(`SM: bus filter should keep 2 columns, got ${filtered.buses.length}`);
      }
      if (filtered.busActiveCounts.length !== 2) {
        throw new Error('SM: filtered busActiveCounts must align with column count');
      }
      // totalActiveSends should match the bus 1 + bus 5 counts on the original.
      if (filtered.totalActiveSends !== 3) {
        throw new Error(`SM: bus filter should keep 3 active sends, got ${filtered.totalActiveSends}`);
      }
    }

    // ----- Filter pass: query matches both name substring and channel # ---
    {
      const byName = applySendMatrixFilters(matrix, { query: 'kick' });
      const kick = byName.rows.find((r) => r.name.toLowerCase().includes('kick'));
      if (!kick) throw new Error('SM: query=kick should retain the Kick row');
      if (byName.rows.length !== 1) {
        throw new Error(`SM: query=kick should narrow to 1 row, got ${byName.rows.length}`);
      }
      const byNum = applySendMatrixFilters(matrix, { query: '02' });
      // numeric query is ambiguous across kinds (channel 2, aux 2, fx 2); all
      // three should be included.
      if (byNum.rows.length !== 3) {
        throw new Error(`SM: query=02 should match three index-2 rows, got ${byNum.rows.length}`);
      }
    }

    // ----- Text export — header line, summary, bus reference, row prefixes
    {
      const text = formatSendMatrixText(matrix);
      if (!text.startsWith('# Send Matrix\n')) {
        throw new Error('SM: text export should start with the title line');
      }
      if (!text.includes('48 sources')) {
        throw new Error('SM: text export missing source-count summary');
      }
      if (!text.includes('3 live sends')) {
        throw new Error('SM: text export missing live-sends summary');
      }
      if (!text.includes('## Bus columns:')) {
        throw new Error('SM: text export missing bus reference');
      }
      // Row prefix uses CH/AUX/FX so a printout disambiguates source kind.
      if (!/CH 01\s+Kick/.test(text)) {
        throw new Error('SM: text export missing "CH 01  Kick" row');
      }
      if (!/AUX 01\s+Click/.test(text)) {
        throw new Error('SM: text export missing "AUX 01  Click" row');
      }
      // Title override and suppress (empty title) both work.
      const titled = formatSendMatrixText(matrix, { title: 'Custom' });
      if (!titled.startsWith('# Custom\n')) {
        throw new Error('SM: text export should honor custom title');
      }
      const noTitle = formatSendMatrixText(matrix, { title: '' });
      if (noTitle.startsWith('#')) {
        throw new Error('SM: text export with empty title should suppress the line');
      }
    }

    // ----- CSV export — stable header, one row per source, dB + on columns
    {
      const csv = formatSendMatrixCsv(matrix);
      const lines = csv.trim().split('\n');
      if (lines.length !== 49) {
        // 1 header + 48 data rows
        throw new Error(`SM: CSV should have 49 lines (1 header + 48 rows), got ${lines.length}`);
      }
      const header = lines[0];
      if (!header.startsWith('kind,index,name,faderDb,muted,activeSends,')) {
        throw new Error(`SM: CSV header drift: ${header.slice(0, 80)}`);
      }
      // dB columns then on columns. Bus 1's dB column header is mix1_db.
      if (!header.includes('mix1_db,')) throw new Error('SM: CSV missing mix1_db column');
      if (!header.includes('mix16_on')) throw new Error('SM: CSV missing mix16_on column');
      // First data row corresponds to channel 1 with name "Kick" and 2 sends.
      const ch1Row = lines[1];
      if (!ch1Row.startsWith('channel,1,Kick,')) {
        throw new Error(`SM: CSV ch1 row malformed: ${ch1Row.slice(0, 60)}`);
      }
    }

    // ----- Determinism — same input must always produce the same output ----
    {
      const a = formatSendMatrixText(matrix);
      const b = formatSendMatrixText(matrix);
      if (a !== b) throw new Error('SM: text export is not deterministic');
      const x = formatSendMatrixCsv(matrix);
      const y = formatSendMatrixCsv(matrix);
      if (x !== y) throw new Error('SM: CSV export is not deterministic');
    }
  }
  console.log('send matrix build + filter + export (v1.36): OK');

  // ---------------------------------------------------------------------------
  // v1.37 — Per-section IQR (p75 - p25) on SectionStat.
  //
  // Section-level analog of the global v1.27 IQR. Closes the per-section
  // dispersion picture opened by v1.28 (median), v1.29 (tightest), and v1.33
  // (stdDev/CV): IQR is the *robust* dispersion measure (immune to outlier
  // tails), pairing with the *every-observation-sensitive* CV. Reading both:
  //   - small IQR + fat CV = "tight middle, one outlier"
  //   - wide IQR + small CV = "evenly spread across the dynamic range"
  //
  // Picker convention is standard nearest-rank (`index = ceil((p/100)*n) - 1`,
  // clamped) — same as the global v1.27 `gapPercentiles` so a reader cross-
  // referencing surfaces never has to learn two definitions. For the
  // degenerate single-gap case (two fires), p25 and p75 collapse onto the
  // only observation, so IQR = 0 — well-defined limit case, distinct from
  // single-fire null which honestly says "no gap pool".
  //
  // Cases pinned here:
  //   1. Single-fire section → iqrGapMs is null (no gap pool).
  //   2. Two-fire section → degenerate single-gap collapse: iqr = 0.
  //   3. Multi-fire section with hand-computed gaps → picker math matches
  //      the standard nearest-rank exactly.
  //   4. Cross-section traffic isolation: a non-VOX cue between two VOX
  //      cues doesn't pollute VOX's IQR.
  //   5. Outlier robustness invariant: a single huge outlier blows CV up
  //      but leaves IQR small — pinning the design rationale.
  //   6. CSV append: column 13 (iqrGapMs); multi-fire row carries integer
  //      ms; single-fire row blank; two-fire row "0" (single-gap collapse).
  //   7. JSON section row carries `iqrGapMs` with the same null convention
  //      as the rest of the section gap fields; schema version unchanged.
  //   8. Markdown bullet emits `iqr <fmtGap>` token at the right edge,
  //      AFTER `cv ` so the existing column order stays stable.
  //   9. HTML section table emits an "IQR" <th> between "CV" and "First
  //      fire", matching the modal's column order.
  // ---------------------------------------------------------------------------
  {
    const {
      sectionStats: sectionStats37,
      formatSectionStatsCsv: formatCsv37,
      buildShowSummaryJson: buildJson37,
      formatShowSummaryText: fmtText37,
    } = await import('./showStats');
    const { renderShowSummaryHtml: renderHtml37 } = await import('./showSummaryHtml');

    // (1) Single-fire section → iqrGapMs is null. Pairs with the v1.29 / v1.33
    // single-fire tests that already pin the rest of the gap fields.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 's1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const sections = sectionStats37(log);
      const solo = sections.find((s) => s.name === 'SOLO');
      if (!solo) throw new Error('v1.37 SOLO section missing');
      if (solo.iqrGapMs !== null) {
        throw new Error(`v1.37 single-fire iqrGapMs must be null, got ${solo.iqrGapMs}`);
      }
    }

    // (2) Two-fire section → degenerate single-gap collapse. p25 and p75
    // pick the only observation, so IQR = 0. Matches the "well-defined
    // limit case" convention v1.33's two-fire stdDev/CV use.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats37(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('v1.37 VOX section missing');
      if (vox.iqrGapMs !== 0) {
        throw new Error(`v1.37 two-fire iqr expected 0 (single-gap collapse), got ${vox.iqrGapMs}`);
      }
    }

    // (3) Multi-fire section with hand-computed gaps. Same fixture as the
    // v1.33 multi-fire test (gaps = [100, 200, 300, 400]) so the picker
    // math is auditable against the percentile convention:
    //   sortedGaps = [100, 200, 300, 400], n = 4.
    //   p25 idx = ceil(0.25*4) - 1 = ceil(1) - 1 = 0   → sortedGaps[0] = 100
    //   p75 idx = ceil(0.75*4) - 1 = ceil(3) - 1 = 2   → sortedGaps[2] = 300
    //   IQR = 300 - 100 = 200.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 100,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' }, // gap=100
          { id: 'v3', firedAt: 300,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' }, // gap=200
          { id: 'v4', firedAt: 600,  showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V4', cueCategory: 'VOX' }, // gap=300
          { id: 'v5', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'V5', cueCategory: 'VOX' }, // gap=400
        ],
      };
      const sections = sectionStats37(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('v1.37 VOX section missing');
      if (vox.iqrGapMs !== 200) {
        throw new Error(`v1.37 multi-fire iqr expected 200 (300 - 100), got ${vox.iqrGapMs}`);
      }
    }

    // (4) Cross-section traffic isolation. A BAND cue between two VOX cues
    // doesn't pollute VOX's gap pool — VOX gaps are 1000 and 4000 (between
    // v1↔v2 and v2↔v3 in playback order excluding BAND), not 1000/2000/2000.
    // sortedGaps = [1000, 4000], n = 2.
    //   p25 idx = ceil(0.25*2) - 1 = ceil(0.5) - 1 = 0  → sortedGaps[0] = 1000
    //   p75 idx = ceil(0.75*2) - 1 = ceil(1.5) - 1 = 1  → sortedGaps[1] = 4000
    //   IQR = 4000 - 1000 = 3000.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 3000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'v3', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V3', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats37(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('v1.37 cross-section VOX missing');
      if (vox.iqrGapMs !== 3000) {
        throw new Error(`v1.37 cross-section VOX iqr expected 3000, got ${vox.iqrGapMs}`);
      }
    }

    // (5) Outlier-robustness invariant — the design rationale for IQR
    // alongside CV. A section with five tight 100ms gaps and one 10000ms
    // outlier has wildly inflated CV but a small IQR (the middle 50% are
    // still tightly packed). Pinning that the two metrics genuinely
    // disagree on this fixture so a future refactor that aliases them
    // gets caught immediately.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 100,   showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' }, // gap=100
          { id: 'v3', firedAt: 200,   showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' }, // gap=100
          { id: 'v4', firedAt: 300,   showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V4', cueCategory: 'VOX' }, // gap=100
          { id: 'v5', firedAt: 400,   showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'V5', cueCategory: 'VOX' }, // gap=100
          { id: 'v6', firedAt: 10400, showElapsed: 0, kind: 'cue', cueNumber: '6.0', label: 'V6', cueCategory: 'VOX' }, // gap=10000 (outlier)
        ],
      };
      const sections = sectionStats37(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('v1.37 outlier-fixture VOX missing');
      // sortedGaps = [100, 100, 100, 100, 10000], n = 5.
      // p25 idx = ceil(1.25) - 1 = 2 - 1 = 1 → sortedGaps[1] = 100
      // p75 idx = ceil(3.75) - 1 = 4 - 1 = 3 → sortedGaps[3] = 100
      // IQR = 100 - 100 = 0 (the middle 50% are all identical!).
      if (vox.iqrGapMs !== 0) {
        throw new Error(`v1.37 outlier-robustness IQR expected 0 (middle 50% all 100ms), got ${vox.iqrGapMs}`);
      }
      // CV math: mean = (100*4 + 10000) / 5 = 2080. Population variance:
      // 4 * (100 - 2080)^2 + (10000 - 2080)^2 = 4 * 3920400 + 62726400
      //   = 15681600 + 62726400 = 78408000. divided by 5 = 15681600.
      // stdDev = sqrt(15681600) ≈ 3960. CV ≈ 3960 / 2080 ≈ 1.904. Should be > 1.
      if (vox.coefficientOfVariation === null || vox.coefficientOfVariation <= 1) {
        throw new Error(
          `v1.37 outlier fixture: CV must be > 1 (CV-and-IQR disagree), got ${vox.coefficientOfVariation}`
        );
      }
    }

    // (6) CSV append: header carries `iqrGapMs` at column 13 (it was the
    // rightmost-edge column in v1.37; v1.40 appended `madGapMs` to its right
    // as column 14, but iqrGapMs remains at index 12). Multi-fire row
    // carries integer iqr; single-fire row's cell is blank; two-fire row's
    // cell is "0" (single-gap collapse, distinguishable from single-fire
    // blank — a downstream pivot can count "sections with measurable spread"
    // by filtering iqrGapMs > 0).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' }, // gaps: 1000, 4000
          { id: 'b1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 14000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'B2', cueCategory: 'BAND' }, // gaps: 4000 (single-gap)
          { id: 's1', firedAt: 20000, showElapsed: 0, kind: 'cue', cueNumber: '6.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const csv = formatCsv37(log);
      const lines = csv.split('\n').filter((l) => l.length > 0);
      const headerCols = lines[0].split(',');
      // iqrGapMs landed at column 13 (index 12) in v1.37 and stays there
      // even after later append-only additions (madGapMs at column 14 in
      // v1.40). Assert the column position rather than the suffix so the
      // append-only contract is correctly verified.
      if (headerCols[12] !== 'iqrGapMs') {
        throw new Error(`v1.37 column 13 must be iqrGapMs, got: ${headerCols[12]}`);
      }
      // VOX (multi-fire, gaps [1000, 4000]) → IQR = 4000 - 1000 = 3000.
      const voxLine = lines.find((l) => l.includes(',VOX,'));
      if (!voxLine) throw new Error('v1.37 VOX row missing');
      const voxCells = voxLine.split(',');
      if (voxCells[12] !== '3000') {
        throw new Error(`v1.37 VOX iqrGapMs cell expected "3000", got "${voxCells[12]}"`);
      }
      // BAND (two-fire, single-gap collapse) → IQR = 0.
      const bandLine = lines.find((l) => l.includes(',BAND,'));
      if (!bandLine) throw new Error('v1.37 BAND row missing');
      const bandCells = bandLine.split(',');
      if (bandCells[12] !== '0') {
        throw new Error(`v1.37 BAND iqrGapMs cell expected "0" (single-gap collapse), got "${bandCells[12]}"`);
      }
      // SOLO single-fire → blank.
      const soloLine = lines.find((l) => l.includes(',SOLO,'));
      if (!soloLine) throw new Error('v1.37 SOLO row missing');
      const soloCells = soloLine.split(',');
      if (soloCells[12] !== '') {
        throw new Error(`v1.37 SOLO iqrGapMs cell expected blank, got "${soloCells[12]}"`);
      }
    }

    // (7) JSON section row carries `iqrGapMs`. Multi-fire → numeric; single-
    // fire → null. Schema version unchanged (additive in v1).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 's1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const json = buildJson37(log, []);
      if (!Array.isArray(json.sections)) throw new Error('v1.37 JSON sections array missing');
      const vox = json.sections.find((s) => s.name === 'VOX');
      const solo = json.sections.find((s) => s.name === 'SOLO');
      if (!vox || !solo) throw new Error('v1.37 VOX/SOLO sections missing in JSON');
      if (vox.iqrGapMs !== 3000) {
        throw new Error(`v1.37 JSON VOX iqrGapMs expected 3000, got ${vox.iqrGapMs}`);
      }
      if (solo.iqrGapMs !== null) {
        throw new Error(`v1.37 JSON SOLO iqrGapMs expected null, got ${solo.iqrGapMs}`);
      }
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.37 must remain in v1 schema, got ${json.schema}`);
      }
    }

    // (8) Markdown section bullet emits `iqr <fmtGap>` token at the right
    // edge — must come AFTER `cv ` so the existing column order
    // (avg → median → tightest → longest → cv) stays stable for readers
    // who memorized it from v1.33 and earlier.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 14000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'B2', cueCategory: 'BAND' },
        ],
      };
      const md = fmtText37(log, []);
      if (!md.includes('## By section')) throw new Error('v1.37 markdown section header missing');
      const voxBullet = md.split('\n').find((l) => l.startsWith('• VOX'));
      if (!voxBullet) throw new Error('v1.37 VOX section bullet missing');
      if (!voxBullet.includes('iqr ')) {
        throw new Error(`v1.37 VOX bullet missing iqr token: ${voxBullet}`);
      }
      // Position check: iqr must come AFTER 'cv '.
      const cvIdx = voxBullet.indexOf('cv ');
      const iqrIdx = voxBullet.indexOf('iqr ');
      if (!(cvIdx > 0 && cvIdx < iqrIdx)) {
        throw new Error(
          `v1.37 markdown bullet column order wrong: cv=${cvIdx}, iqr=${iqrIdx} in: ${voxBullet}`
        );
      }
      // VOX IQR = 3000ms; fmtGap renders ms gaps in clock format. Ensure
      // the token exists with a non-dash value (the literal formatting
      // depends on fmtGap, pinned elsewhere). A '—' here would mean we
      // leaked a null past the multi-fire path.
      const iqrTail = voxBullet.slice(iqrIdx);
      if (iqrTail.startsWith('iqr —') || iqrTail.startsWith('iqr -')) {
        throw new Error(`v1.37 VOX multi-fire IQR must not render as dash: ${voxBullet}`);
      }
    }

    // (9) HTML section table includes an "IQR" <th> between "CV" and
    // "First fire" — matches the modal's column order so paper / PDF
    // archival surfaces line up with the on-screen view.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 14000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'B2', cueCategory: 'BAND' },
        ],
      };
      const html = renderHtml37(log, []);
      if (!html.includes('<th class="num">IQR</th>')) {
        throw new Error('v1.37 HTML section table missing "IQR" <th>');
      }
      // Column order: CV must precede IQR must precede First fire.
      const cvIdx = html.indexOf('<th class="num">CV</th>');
      const iqrIdx = html.indexOf('<th class="num">IQR</th>');
      const firstFireIdx = html.indexOf('<th class="num">First fire</th>');
      if (!(cvIdx > 0 && cvIdx < iqrIdx && iqrIdx < firstFireIdx)) {
        throw new Error(
          `v1.37 HTML <th> order wrong: cv=${cvIdx}, iqr=${iqrIdx}, firstFire=${firstFireIdx}`
        );
      }
    }
  }
  console.log('per-section IQR (v1.37): OK');

  // ---------------------------------------------------------------------------
  // v1.38 — Median Absolute Deviation (madMs) on GapPercentiles.
  //
  // Closes the global pacing-distribution variability picture opened by
  // v1.27 (IQR — moderately robust, middle 50% spread) and v1.32 (stdDev /
  // CV — sensitive to every observation). MAD = median(|gap_i − median(gaps)|)
  // is the *most* robust dispersion measure on the panel: 50% breakdown
  // point, immune to even fairly heavy outlier contamination. Reading the
  // three together fingerprints the show's outlier shape:
  //   - small MAD + small IQR + small stdDev = uniformly tight pacing
  //   - small MAD + small IQR + fat stdDev = tight middle, one big outlier
  //   - small MAD + fat IQR + fat stdDev = a few outliers, tight core
  //   - fat MAD + fat IQR + fat stdDev = genuinely variable throughout
  //
  // Cases pinned here:
  //   1. Empty / no-cue / single-fire log → madMs is null.
  //   2. Two cues (single gap) → median = that gap, deviation = 0,
  //      MAD = 0 (degenerate single-observation case where dispersion
  //      is genuinely zero).
  //   3. Multi-cue log with hand-computed median + deviations → MAD
  //      matches the expected lower-middle-median pick exactly (every
  //      returned value is an actually-observed deviation, no
  //      interpolation, matching pacingSummary.medianGapMs convention).
  //   4. Outlier-robustness invariant: a fixture with N tightly-clustered
  //      gaps + 1 huge outlier produces MAD that's far smaller than
  //      stdDev — pinning that the two metrics genuinely disagree on
  //      outlier-heavy fixtures (the design point of having both).
  //   5. No 1.4826 scaling applied (raw MAD, not the asymptotic-stdDev
  //      estimate) — pinned against a uniform fixture where the
  //      unscaled and scaled values would differ visibly.
  //   6. Empty gapPercentiles list still produces madMs (the MAD
  //      describes the gap *pool*, independent of the percentile picks).
  //   7. JSON export carries `madMs` with the right shape; null preserved
  //      for empty logs (additive in v1 schema).
  //   8. Markdown export emits a "MAD (median |Δ−median|): …" sub-line
  //      under the std-dev / CV row when madMs is non-null; suppressed
  //      otherwise.
  //   9. HTML export renders a `.pct-mad` cell at the right edge of the
  //      `.pct-variability` table when madMs is non-null.
  // ---------------------------------------------------------------------------
  {
    const {
      gapPercentiles: gapPctV38,
      buildShowSummaryJson: buildJsonV38,
      formatShowSummaryText: fmtTextV38,
    } = await import('./showStats');
    const { renderShowSummaryHtml: renderHtmlV38 } = await import('./showSummaryHtml');

    const slotNames38: (string | null)[] = new Array(100).fill(null);

    // (1) Empty / no-cue / single-fire — madMs null across the board.
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      const r = gapPctV38(empty);
      if (r.madMs !== null) {
        throw new Error(`v1.38 empty log madMs expected null, got ${r.madMs}`);
      }
      const noCues: ShowLog = {
        cap: 100,
        entries: [{ id: 'm', firedAt: 1000, showElapsed: 1000, kind: 'marker', label: 'set break' }],
      };
      const rNoCues = gapPctV38(noCues);
      if (rNoCues.madMs !== null) {
        throw new Error(`v1.38 marker-only log madMs expected null, got ${rNoCues.madMs}`);
      }
      const singleFire: ShowLog = {
        cap: 100,
        entries: [{ id: 'a', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1', label: 'A' }],
      };
      const rSolo = gapPctV38(singleFire);
      if (rSolo.madMs !== null) {
        throw new Error(`v1.38 single-fire madMs expected null, got ${rSolo.madMs}`);
      }
    }

    // (2) Two cues / single gap → MAD = 0 (degenerate single-observation case).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0,    kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 5000, showElapsed: 5000, kind: 'cue', cueNumber: '2', label: 'B' },
        ],
      };
      const r = gapPctV38(log);
      if (r.madMs !== 0) {
        throw new Error(`v1.38 two-cue madMs expected 0, got ${r.madMs}`);
      }
    }

    // (3) Multi-cue hand-computed pick. Gaps = [100, 200, 300, 400, 500].
    //     Median (lower-middle of 5) = 300.
    //     |dev| pool = [200, 100, 0, 100, 200], sorted = [0, 100, 100, 200, 200].
    //     Lower-middle of 5 = sorted[(5-1)/2 = 2] = 100.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0,    kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 100,  kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 300,  kind: 'cue', cueNumber: '3', label: 'C' },
          { id: 'd', firedAt: 600,  showElapsed: 600,  kind: 'cue', cueNumber: '4', label: 'D' },
          { id: 'e', firedAt: 1000, showElapsed: 1000, kind: 'cue', cueNumber: '5', label: 'E' },
          { id: 'f', firedAt: 1500, showElapsed: 1500, kind: 'cue', cueNumber: '6', label: 'F' },
        ],
      };
      const r = gapPctV38(log);
      if (r.madMs !== 100) {
        throw new Error(`v1.38 5-gap madMs expected 100, got ${r.madMs}`);
      }
    }

    // (4) Outlier-robustness invariant. Fixture: 6 tight 100ms gaps + 1
    //     huge 10000ms outlier. MAD reads the tight cluster (≤ 100ms);
    //     stdDev is dragged way up by the outlier. The two genuinely
    //     disagree — the design point of having both.
    //
    //     Gaps = [100, 100, 100, 100, 100, 100, 10000].
    //     Lower-middle median (of 7) = sorted[3] = 100.
    //     |dev| pool = [0, 0, 0, 0, 0, 0, 9900], sorted = [0,0,0,0,0,0,9900].
    //     Lower-middle median (of 7) = sorted[3] = 0.
    //     stdDev (population): variance = ((100-1514.29)^2 * 6 + (10000-1514.29)^2) / 7
    //       ≈ (1999971 * 6 + 71990870) / 7 ≈ 11999828 / 7 ≈ 1714261
    //       → stdDev ≈ 1309.3, an order of magnitude above MAD.
    {
      const entries: ShowLogEntry[] = [];
      let t = 0;
      entries.push({ id: 'a', firedAt: t, showElapsed: t, kind: 'cue', cueNumber: '1', label: 'A' });
      // 6 tight 100ms gaps:
      for (let i = 0; i < 6; i++) {
        t += 100;
        entries.push({ id: `c${i}`, firedAt: t, showElapsed: t, kind: 'cue', cueNumber: String(i + 2), label: `C${i}` });
      }
      // One huge 10000ms outlier:
      t += 10000;
      entries.push({ id: 'big', firedAt: t, showElapsed: t, kind: 'cue', cueNumber: '8', label: 'BIG' });
      const log: ShowLog = { cap: 100, entries };
      const r = gapPctV38(log);
      if (r.madMs !== 0) {
        throw new Error(`v1.38 outlier-robust MAD expected 0 (median dev unaffected by outlier), got ${r.madMs}`);
      }
      if (r.stdDevMs === null || r.stdDevMs < 1000) {
        throw new Error(`v1.38 outlier-robust stdDev expected >> 1000ms, got ${r.stdDevMs} — MAD/stdDev should disagree on outlier fixtures`);
      }
      // The gap between MAD and stdDev IS the disagreement we're pinning.
      if (r.madMs >= r.stdDevMs) {
        throw new Error(
          `v1.38 outlier fixture: MAD (${r.madMs}) should be << stdDev (${r.stdDevMs})`
        );
      }
    }

    // (5) No 1.4826 scaling applied. For a uniform fixture where every
    //     gap is the same value, both MAD and stdDev are zero — but for
    //     a fixture where MAD is unambiguously non-zero, we want to pin
    //     that the helper returns the raw median-of-deviations and not
    //     the scaled asymptotic-stdDev estimate. Use gaps = [100, 200,
    //     300]: median = 200, deviations = [100, 0, 100], sorted = [0,
    //     100, 100], lower-middle median (of 3) = sorted[1] = 100.
    //     Unscaled MAD = 100. If the helper applied the 1.4826 scale,
    //     it would return ≈ 148, distinguishable from 100.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,   showElapsed: 0,   kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 100, showElapsed: 100, kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 300, showElapsed: 300, kind: 'cue', cueNumber: '3', label: 'C' },
          { id: 'd', firedAt: 600, showElapsed: 600, kind: 'cue', cueNumber: '4', label: 'D' },
        ],
      };
      const r = gapPctV38(log);
      if (r.madMs !== 100) {
        throw new Error(`v1.38 unscaled MAD expected 100 (raw, not 1.4826-scaled), got ${r.madMs}`);
      }
    }

    // (6) Empty percentile list still produces madMs (it describes the gap
    //     pool, independent of the percentile picks).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0,    kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 100,  kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 300,  kind: 'cue', cueNumber: '3', label: 'C' },
        ],
      };
      const r = gapPctV38(log, []);
      if (r.rows.length !== 0) {
        throw new Error(`v1.38 empty pcts list expected 0 rows, got ${r.rows.length}`);
      }
      if (r.madMs === null) {
        throw new Error(`v1.38 empty pcts list should still produce madMs, got null`);
      }
      // Gaps = [100, 200], median = 100, deviations = [0, 100],
      // sorted = [0, 100], lower-middle median (of 2) = sorted[0] = 0.
      if (r.madMs !== 0) {
        throw new Error(`v1.38 empty-pcts madMs expected 0, got ${r.madMs}`);
      }
    }

    // (7) JSON export carries madMs with the right shape.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0,    kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 100,  kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 300,  kind: 'cue', cueNumber: '3', label: 'C' },
          { id: 'd', firedAt: 600,  showElapsed: 600,  kind: 'cue', cueNumber: '4', label: 'D' },
        ],
      };
      const json = buildJsonV38(log, slotNames38);
      const pd = json.pacingDistribution as { madMs: number | null };
      if (typeof pd.madMs !== 'number') {
        throw new Error(`v1.38 JSON pacingDistribution.madMs must be a number for non-empty log, got ${pd.madMs}`);
      }
      // Same fixture as case (5) → MAD = 100.
      if (pd.madMs !== 100) {
        throw new Error(`v1.38 JSON madMs expected 100, got ${pd.madMs}`);
      }
      // Empty-log JSON: madMs preserved as null.
      const emptyJson = buildJsonV38({ cap: 100, entries: [] }, slotNames38);
      const emptyPd = emptyJson.pacingDistribution as { madMs: number | null };
      if (emptyPd.madMs !== null) {
        throw new Error(`v1.38 empty-log JSON madMs expected null, got ${emptyPd.madMs}`);
      }
      // Schema-version unchanged (additive field).
      if (emptyJson.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.38 must preserve v1 schema version, got ${emptyJson.schema}`);
      }
    }

    // (8) Markdown export emits a "MAD (…)" sub-line under std-dev / CV
    //     when madMs is non-null; suppressed otherwise.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0,    kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 100,  kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 300,  kind: 'cue', cueNumber: '3', label: 'C' },
          { id: 'd', firedAt: 600,  showElapsed: 600,  kind: 'cue', cueNumber: '4', label: 'D' },
        ],
      };
      const md = fmtTextV38(log, slotNames38);
      if (!md.includes('MAD (median |Δ−median|):')) {
        throw new Error(`v1.38 markdown should include MAD sub-line, missing in:\n${md.slice(-2000)}`);
      }
      // Empty log: no MAD sub-line (the whole pacing section is suppressed
      // upstream, but we double-check the MAD token itself isn't present).
      const empty = fmtTextV38({ cap: 100, entries: [] }, slotNames38);
      if (empty.includes('MAD')) {
        throw new Error(`v1.38 markdown empty-log should not include MAD token`);
      }
    }

    // (9) HTML export renders a `.pct-mad` cell at the right edge of the
    //     `.pct-variability` table when madMs is non-null. Pin column order:
    //     stddev → cv → mad (left-to-right, increasing outlier-robustness).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0,    kind: 'cue', cueNumber: '1', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 100,  kind: 'cue', cueNumber: '2', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 300,  kind: 'cue', cueNumber: '3', label: 'C' },
          { id: 'd', firedAt: 600,  showElapsed: 600,  kind: 'cue', cueNumber: '4', label: 'D' },
        ],
      };
      const html = renderHtmlV38(log, slotNames38, {
        title: 'v1.38 MAD',
        generatedAt: '2026-05-02T12:00:00.000Z',
      });
      if (!html.includes('class="num pct-mad"')) {
        throw new Error(`v1.38 HTML should include .pct-mad cell`);
      }
      // Column order in the variability sub-row:
      //   stddev  →  cv  →  mad
      const stdDevIdx = html.indexOf('class="num pct-stddev"');
      const cvIdx = html.indexOf('class="num pct-cv"');
      const madIdx = html.indexOf('class="num pct-mad"');
      if (!(stdDevIdx > 0 && stdDevIdx < cvIdx && cvIdx < madIdx)) {
        throw new Error(
          `v1.38 HTML variability column order wrong: stddev=${stdDevIdx}, cv=${cvIdx}, mad=${madIdx}`
        );
      }
    }
  }
  console.log('global MAD (v1.38): OK');

  // ---------------------------------------------------------------------------
  // v1.40 — Per-section MAD (madGapMs) on SectionStat.
  //
  // Section-level analog of the v1.38 global MAD on `pacingDistribution.madMs`.
  // Closes the per-section dispersion picture opened by v1.28 (median),
  // v1.29 (tightest), v1.33 (stdDev/CV) and v1.37 (IQR): MAD is the *most*
  // robust dispersion measure on the panel — 50% breakdown point, immune to
  // even fairly heavy outlier contamination. Reading the three together
  // (CV → IQR → MAD, increasing outlier-robustness left-to-right) fingerprints
  // a section's outlier shape: small MAD + small IQR + small CV = uniformly
  // tight; small MAD + small IQR + fat CV = tight middle, one big outlier;
  // fat MAD + fat IQR + fat CV = genuinely variable throughout.
  //
  // Picker convention: lower-middle median (sorted-index `floor((n-1)/2)`)
  // of the absolute deviations from the section's own intra-section gap
  // median, matching `medianGapMs` / global v1.38 `madMs` exactly so cross-
  // referencing surfaces never produces conflicting medians. No 1.4826
  // scaling — same convention as the global v1.38 MAD.
  //
  // Cases pinned here:
  //   1. Single-fire section → madGapMs is null (no gap pool).
  //   2. Two-fire section → degenerate single-gap collapse: MAD = 0
  //      (the only observation IS its own median, deviation = 0).
  //   3. Multi-fire section with hand-computed gaps → MAD picker math
  //      matches the lower-middle median of |gap_i − median(gaps)| exactly.
  //   4. Cross-section traffic isolation: a non-VOX cue between two VOX
  //      cues doesn't pollute VOX's MAD.
  //   5. Outlier-robustness invariant — five tight 100ms gaps + one 10s
  //      outlier produces section MAD = 0 while stdDev climbs above 1s,
  //      pinning that the two metrics genuinely disagree on this fixture
  //      (the design point of having both per section).
  //   6. CSV append: column 14 (madGapMs); multi-fire row carries integer
  //      ms; single-fire row blank; two-fire row "0" (single-gap collapse,
  //      distinguishable from blank).
  //   7. JSON section row carries `madGapMs` with the same null convention
  //      as the rest of the section gap fields; schema version unchanged.
  //   8. Markdown bullet emits `mad <fmtGap>` token at the right edge,
  //      AFTER `iqr ` so the existing column order stays stable.
  //   9. HTML section table emits a `pct-mad` <th> between "IQR" and
  //      "First fire", matching the modal's column order.
  // ---------------------------------------------------------------------------
  {
    const {
      sectionStats: sectionStats40,
      formatSectionStatsCsv: formatCsv40,
      buildShowSummaryJson: buildJson40,
      formatShowSummaryText: fmtText40,
    } = await import('./showStats');
    const { renderShowSummaryHtml: renderHtml40 } = await import('./showSummaryHtml');

    // (1) Single-fire section → madGapMs is null. Pairs with the v1.29 /
    // v1.33 / v1.37 single-fire tests that already pin the rest of the gap
    // fields.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 's1', firedAt: 0, showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const sections = sectionStats40(log);
      const solo = sections.find((s) => s.name === 'SOLO');
      if (!solo) throw new Error('v1.40 SOLO section missing');
      if (solo.madGapMs !== null) {
        throw new Error(`v1.40 single-fire madGapMs must be null, got ${solo.madGapMs}`);
      }
    }

    // (2) Two-fire section → degenerate single-gap collapse. The only
    // observed gap IS the median, so its absolute deviation is 0 and
    // MAD = 0. Matches the global v1.38 two-cue invariant exactly.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats40(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('v1.40 VOX section missing');
      if (vox.madGapMs !== 0) {
        throw new Error(`v1.40 two-fire MAD expected 0 (single-gap collapse), got ${vox.madGapMs}`);
      }
    }

    // (3) Multi-fire section with hand-computed gaps, mirroring the v1.38
    // global MAD multi-fire fixture. Gaps = [100, 200, 300, 400, 500, 600];
    // sorted = [100, 200, 300, 400, 500, 600], n = 6.
    //   median index = floor((6 - 1) / 2) = 2 → sorted[2] = 300.
    //   |dev|     = [200, 100, 0, 100, 200, 300]
    //   sorted    = [0, 100, 100, 200, 200, 300]
    //   MAD index = floor((6 - 1) / 2) = 2 → sorted[2] = 100.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 100,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' }, // gap=100
          { id: 'v3', firedAt: 300,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' }, // gap=200
          { id: 'v4', firedAt: 600,  showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V4', cueCategory: 'VOX' }, // gap=300
          { id: 'v5', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'V5', cueCategory: 'VOX' }, // gap=400
          { id: 'v6', firedAt: 1500, showElapsed: 0, kind: 'cue', cueNumber: '6.0', label: 'V6', cueCategory: 'VOX' }, // gap=500
          { id: 'v7', firedAt: 2100, showElapsed: 0, kind: 'cue', cueNumber: '7.0', label: 'V7', cueCategory: 'VOX' }, // gap=600
        ],
      };
      const sections = sectionStats40(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('v1.40 VOX section missing');
      if (vox.madGapMs !== 100) {
        throw new Error(`v1.40 multi-fire MAD expected 100, got ${vox.madGapMs}`);
      }
    }

    // (4) Cross-section traffic isolation. A BAND cue between two VOX
    // cues doesn't pollute VOX's gap pool — VOX gaps are 1000 and 4000
    // (not 1000/2000/2000). Sorted = [1000, 4000], median = 1000,
    // |devs| = [0, 3000], sorted = [0, 3000], MAD = sorted[floor(0.5)] = 0.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 3000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'v3', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V3', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats40(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('v1.40 cross-section VOX missing');
      // Gaps = [1000, 4000], median = 1000 (lower-middle of two-element list).
      // |devs| = [0, 3000], sorted = [0, 3000], MAD-pick index = 0 → 0.
      if (vox.madGapMs !== 0) {
        throw new Error(`v1.40 cross-section VOX MAD expected 0, got ${vox.madGapMs}`);
      }
    }

    // (5) Outlier-robustness invariant — the design rationale for MAD
    // alongside CV. Five tight 100ms gaps + one 10000ms outlier:
    //   sorted gaps = [100, 100, 100, 100, 100, 10000], n = 6.
    //   median = sorted[floor(5/2)] = sorted[2] = 100.
    //   |devs| = [0, 0, 0, 0, 0, 9900]
    //   sorted = [0, 0, 0, 0, 0, 9900]
    //   MAD = sorted[floor(5/2)] = sorted[2] = 0.
    // While stdDev > 1000 — pinning that the two metrics genuinely
    // disagree on this fixture. A future refactor that aliases them
    // would get caught immediately.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 100,   showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' }, // gap=100
          { id: 'v3', firedAt: 200,   showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' }, // gap=100
          { id: 'v4', firedAt: 300,   showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V4', cueCategory: 'VOX' }, // gap=100
          { id: 'v5', firedAt: 400,   showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'V5', cueCategory: 'VOX' }, // gap=100
          { id: 'v6', firedAt: 500,   showElapsed: 0, kind: 'cue', cueNumber: '6.0', label: 'V6', cueCategory: 'VOX' }, // gap=100
          { id: 'v7', firedAt: 10500, showElapsed: 0, kind: 'cue', cueNumber: '7.0', label: 'V7', cueCategory: 'VOX' }, // gap=10000 outlier
        ],
      };
      const sections = sectionStats40(log);
      const vox = sections.find((s) => s.name === 'VOX');
      if (!vox) throw new Error('v1.40 outlier-robust VOX missing');
      if (vox.madGapMs !== 0) {
        throw new Error(
          `v1.40 outlier-robust MAD expected 0 (median deviation unaffected by outlier), got ${vox.madGapMs}`
        );
      }
      if (vox.stdDevGapMs === null || vox.stdDevGapMs <= 1000) {
        throw new Error(
          `v1.40 outlier fixture: stdDev should be >> 1000ms (CV/MAD disagree), got stdDev=${vox.stdDevGapMs}`
        );
      }
    }

    // (6) CSV append: header tail picks up `,madGapMs` (column 14).
    // Multi-fire row carries integer MAD; single-fire row blank;
    // two-fire row "0" (single-gap collapse, distinguishable from blank
    // — a downstream pivot can count "sections with measurable spread"
    // by filtering madGapMs > 0).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 100,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' }, // gap=100
          { id: 'v3', firedAt: 300,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' }, // gap=200
          { id: 'v4', firedAt: 600,  showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V4', cueCategory: 'VOX' }, // gap=300
          { id: 'b1', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 9000, showElapsed: 0, kind: 'cue', cueNumber: '6.0', label: 'B2', cueCategory: 'BAND' }, // gap=4000 (single)
          { id: 's1', firedAt: 12000, showElapsed: 0, kind: 'cue', cueNumber: '7.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const csv = formatCsv40(log);
      const lines = csv.split('\n').filter((l) => l.length > 0);
      // v1.42 appended `pacingTrendDirection,pacingTrendSlopeMsPerCue,
      // pacingTrendRSquared` to the right of madGapMs, so the header no
      // longer *ends* with madGapMs — but column 14 (zero-indexed: 13) is
      // still madGapMs (additive schema means we never reorder existing
      // columns). The v1.40 contract is that madGapMs sits at column 14
      // and reads correctly per fixture; the v1.42 cross-surface block
      // owns the trailing-column wiring assertions.
      const headerCols = lines[0].split(',');
      if (headerCols[13] !== 'madGapMs') {
        throw new Error(`v1.40 column 14 must be madGapMs, got: ${headerCols[13]}`);
      }
      // VOX (gaps [100, 200, 300]) → median = 200, |devs|=[100,0,100],
      // sorted = [0, 100, 100], MAD = sorted[floor(2/2)] = sorted[1] = 100.
      const voxLine = lines.find((l) => l.includes(',VOX,'));
      if (!voxLine) throw new Error('v1.40 VOX row missing');
      const voxCells = voxLine.split(',');
      if (voxCells[13] !== '100') {
        throw new Error(`v1.40 VOX madGapMs cell expected "100", got "${voxCells[13]}"`);
      }
      // BAND (single-gap collapse) → MAD = 0.
      const bandLine = lines.find((l) => l.includes(',BAND,'));
      if (!bandLine) throw new Error('v1.40 BAND row missing');
      const bandCells = bandLine.split(',');
      if (bandCells[13] !== '0') {
        throw new Error(`v1.40 BAND madGapMs cell expected "0" (single-gap collapse), got "${bandCells[13]}"`);
      }
      // SOLO single-fire → blank.
      const soloLine = lines.find((l) => l.includes(',SOLO,'));
      if (!soloLine) throw new Error('v1.40 SOLO row missing');
      const soloCells = soloLine.split(',');
      if (soloCells[13] !== '') {
        throw new Error(`v1.40 SOLO madGapMs cell expected blank, got "${soloCells[13]}"`);
      }
    }

    // (7) JSON section row carries `madGapMs`. Multi-fire → numeric;
    // single-fire → null. Schema version unchanged (additive in v1).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 100,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 300,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 'v4', firedAt: 600,  showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V4', cueCategory: 'VOX' },
          { id: 's1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'Solo', cueCategory: 'SOLO' },
        ],
      };
      const json = buildJson40(log, []);
      if (!Array.isArray(json.sections)) throw new Error('v1.40 JSON sections array missing');
      const vox = json.sections.find((s) => s.name === 'VOX');
      const solo = json.sections.find((s) => s.name === 'SOLO');
      if (!vox || !solo) throw new Error('v1.40 VOX/SOLO sections missing in JSON');
      // Gaps [100, 200, 300] → median 200, |devs|=[100,0,100] → sorted [0,100,100]
      // → MAD = sorted[floor(2/2)] = sorted[1] = 100.
      if (vox.madGapMs !== 100) {
        throw new Error(`v1.40 JSON VOX madGapMs expected 100, got ${vox.madGapMs}`);
      }
      if (solo.madGapMs !== null) {
        throw new Error(`v1.40 JSON SOLO madGapMs expected null, got ${solo.madGapMs}`);
      }
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.40 must remain in v1 schema, got ${json.schema}`);
      }
    }

    // (8) Markdown section bullet emits `mad <fmtGap>` token at the right
    // edge — must come AFTER `iqr ` so the existing column order
    // (avg → median → tightest → longest → cv → iqr) stays stable for
    // readers who memorized it from v1.37 and earlier.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 100,  showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 300,  showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'V3', cueCategory: 'VOX' },
          { id: 'v4', firedAt: 600,  showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'V4', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 5000, showElapsed: 0, kind: 'cue', cueNumber: '5.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 9000, showElapsed: 0, kind: 'cue', cueNumber: '6.0', label: 'B2', cueCategory: 'BAND' },
        ],
      };
      const md = fmtText40(log, []);
      if (!md.includes('## By section')) throw new Error('v1.40 markdown section header missing');
      const voxBullet = md.split('\n').find((l) => l.startsWith('• VOX'));
      if (!voxBullet) throw new Error('v1.40 VOX section bullet missing');
      if (!voxBullet.includes('mad ')) {
        throw new Error(`v1.40 VOX bullet missing mad token: ${voxBullet}`);
      }
      // Position check: mad must come AFTER 'iqr '.
      const iqrIdx = voxBullet.indexOf('iqr ');
      const madIdx = voxBullet.indexOf('mad ');
      if (!(iqrIdx > 0 && iqrIdx < madIdx)) {
        throw new Error(
          `v1.40 markdown bullet column order wrong: iqr=${iqrIdx}, mad=${madIdx} in: ${voxBullet}`
        );
      }
      // VOX MAD = 100ms → must not render as dash. A '—' here would mean
      // we leaked a null past the multi-fire path.
      const madTail = voxBullet.slice(madIdx);
      if (madTail.startsWith('mad —') || madTail.startsWith('mad -')) {
        throw new Error(`v1.40 VOX multi-fire MAD must not render as dash: ${voxBullet}`);
      }
    }

    // (9) HTML section table includes a "MAD" <th> between "IQR" and
    // "First fire" — matches the modal's column order so paper / PDF
    // archival surfaces line up with the on-screen view. Column reads
    // increasing outlier-robustness left-to-right (CV → IQR → MAD),
    // mirroring the global v1.38 pacing-distribution variability row.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', cueNumber: '1.0', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', cueNumber: '2.0', label: 'V2', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 10000, showElapsed: 0, kind: 'cue', cueNumber: '3.0', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 14000, showElapsed: 0, kind: 'cue', cueNumber: '4.0', label: 'B2', cueCategory: 'BAND' },
        ],
      };
      const html = renderHtml40(log, []);
      if (!html.includes('<th class="num pct-mad">MAD</th>')) {
        throw new Error('v1.40 HTML section table missing <th class="num pct-mad">MAD</th>');
      }
      // Column order: CV must precede IQR must precede MAD must precede
      // First fire. Pin the full chain so a future refactor that
      // accidentally re-orders columns is caught here.
      const cvIdx = html.indexOf('<th class="num">CV</th>');
      const iqrIdx = html.indexOf('<th class="num">IQR</th>');
      const madIdx = html.indexOf('<th class="num pct-mad">MAD</th>');
      const firstFireIdx = html.indexOf('<th class="num">First fire</th>');
      if (!(cvIdx > 0 && cvIdx < iqrIdx && iqrIdx < madIdx && madIdx < firstFireIdx)) {
        throw new Error(
          `v1.40 HTML <th> order wrong: cv=${cvIdx}, iqr=${iqrIdx}, mad=${madIdx}, firstFire=${firstFireIdx}`
        );
      }
    }
  }
  console.log('per-section MAD (v1.40): OK');

  // -------------------------------------------------------------------------
  // Pre-show checklist (v1.39) — pure mutators + selectors. Persistence is a
  // no-op in node (no window/localStorage), so we exercise the in-memory
  // shape directly. Catches regressions in toggle / move / clear semantics
  // and the progress fraction math the panel depends on.
  // -------------------------------------------------------------------------
  {
    const {
      addItem,
      clearChecks,
      deleteItem,
      formatLastReset,
      groupByCategory,
      moveItem,
      progress,
      toggleItem,
      updateItem,
    } = await import('./preShowChecklist');

    let st = { items: [], lastResetAt: null } as
      | { items: any[]; lastResetAt: number | null };
    st = addItem(st, 'Phantom power audited', 'rig', 'condensers only');
    st = addItem(st, 'Talkback A→Mon checked', 'console');
    st = addItem(st, 'Walk-in music up',       'show');
    if (st.items.length !== 3) throw new Error('addItem count wrong');
    if (st.items[0].hint !== 'condensers only') throw new Error('hint trim wrong');

    // toggleItem flips done.
    const id0 = st.items[0].id;
    st = toggleItem(st, id0);
    if (!st.items[0].done) throw new Error('toggle did not set done');
    st = toggleItem(st, id0);
    if (st.items[0].done) throw new Error('toggle did not unset done');

    // progress arithmetic.
    {
      const p = progress(st);
      if (p.total !== 3 || p.done !== 0) throw new Error('progress count wrong');
      if (p.fraction !== 0) throw new Error('progress fraction wrong (none done)');
      if (p.complete) throw new Error('complete should be false');
    }
    // tick all and re-check.
    for (const it of st.items) st = toggleItem(st, it.id);
    {
      const p = progress(st);
      if (p.done !== 3) throw new Error('progress: tick all did not register');
      if (Math.abs(p.fraction - 1) > 1e-9) throw new Error('progress fraction must be 1');
      if (!p.complete) throw new Error('complete should be true');
    }
    // clearChecks wipes ticks but preserves items + stamps lastResetAt.
    const t0 = Date.now();
    st = clearChecks(st, t0);
    if (st.items.some((it: any) => it.done)) throw new Error('clearChecks left ticks');
    if (st.items.length !== 3) throw new Error('clearChecks should preserve items');
    if (st.lastResetAt !== t0) throw new Error('clearChecks must stamp lastResetAt');

    // moveItem: head down, tail up, edges no-op.
    const headId = st.items[0].id;
    const tailId = st.items[st.items.length - 1].id;
    st = moveItem(st, headId, 1);
    if (st.items[1].id !== headId) throw new Error('moveItem(head, +1) wrong');
    st = moveItem(st, tailId, -1);
    if (st.items[st.items.length - 2].id !== tailId) {
      throw new Error('moveItem(tail, -1) wrong');
    }
    // Edge no-op: moving the (current) head up should not change anything.
    const before = st.items.map((it: any) => it.id).join(',');
    st = moveItem(st, st.items[0].id, -1);
    const after = st.items.map((it: any) => it.id).join(',');
    if (before !== after) throw new Error('moveItem edge no-op failed');

    // updateItem: empty label is rejected (we don't want a row vanishing into
    // a blank). Hint trim. Category trim.
    const targetId = st.items[0].id;
    const beforeLabel = st.items[0].label;
    st = updateItem(st, targetId, { label: '   ' });
    if (st.items[0].label !== beforeLabel) {
      throw new Error('updateItem must reject empty label');
    }
    st = updateItem(st, targetId, { label: 'Renamed', hint: '   ', category: '  show ' });
    if (st.items[0].label !== 'Renamed') throw new Error('updateItem label not applied');
    if (st.items[0].hint !== undefined) {
      throw new Error('updateItem must drop empty/whitespace hint');
    }
    if (st.items[0].category !== 'show') throw new Error('updateItem category not trimmed');

    // deleteItem.
    st = deleteItem(st, targetId);
    if (st.items.find((it: any) => it.id === targetId)) {
      throw new Error('deleteItem did not remove');
    }

    // groupByCategory respects first-seen order regardless of internal sort.
    let g: { items: any[]; lastResetAt: number | null } = {
      items: [],
      lastResetAt: null,
    };
    g = addItem(g, 'show item',    'show');
    g = addItem(g, 'rig item 1',   'rig');
    g = addItem(g, 'show item 2',  'show');
    g = addItem(g, 'rig item 2',   'rig');
    const groups = groupByCategory(g);
    if (groups.length !== 2) throw new Error(`groupByCategory count: ${groups.length}`);
    if (groups[0].category !== 'show') throw new Error('first-seen order wrong');
    if (groups[0].items.length !== 2) throw new Error('group bucket wrong');

    // formatLastReset: null → "never"; same-day → "HH:MM today"; non-finite
    // gracefully falls back to "never".
    if (formatLastReset(null) !== 'never') throw new Error('formatLastReset(null) wrong');
    if (formatLastReset(NaN) !== 'never') throw new Error('formatLastReset(NaN) wrong');
    {
      const now = Date.UTC(2026, 4, 2, 14, 23, 0);
      const out = formatLastReset(now, now);
      if (!/today$/.test(out)) {
        throw new Error(`formatLastReset same-day expected "today" suffix: ${out}`);
      }
    }
  }
  console.log('pre-show checklist (v1.39): OK');

  // ---------------------------------------------------------------------------
  // v1.41 — Pacing trend (linear regression of inter-cue gaps over cue index).
  //
  // Pins the contract laid out in the showStats.ts header comment:
  //   1. Empty / marker-only / 1-cue / 2-cue / 3-cue logs collapse to
  //      direction='insufficient' with every numeric null.
  //   2. Monotone-growing gaps produce slope > 0, r² = 1, direction
  //      'decelerating'.
  //   3. Monotone-shrinking gaps produce slope < 0, r² = 1, direction
  //      'accelerating'.
  //   4. Identical gaps produce slope = 0, r² null (zero-variance signal),
  //      direction 'steady'.
  //   5. Tiny but non-zero slope (within tolerance) → 'steady' regardless
  //      of r².
  //   6. Strong slope but garbage r² → 'steady' (r² gate caught it).
  //   7. fmtPacingTrend renders null / 0 / sub-second / multi-second
  //      branches as documented.
  //   8. Out-of-order persisted entries are sorted before the gap walk.
  //   9. Junk firedAt entries are filtered.
  //  10. Caller-supplied tolerance / r² overrides take effect; garbage
  //      values fall back to the defaults.
  //  11. The intercept reproduces the fit-line: slope * x + intercept
  //      matches the regression's mean prediction at the centroid x.
  // ---------------------------------------------------------------------------
  {
    const {
      pacingTrend,
      fmtPacingTrend,
      PACING_TREND_STEADY_TOLERANCE_MS_PER_CUE,
      PACING_TREND_RSQ_THRESHOLD,
      PACING_TREND_MIN_GAPS,
    } = await import('./showStats');

    // (1a) Empty log.
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      const r = pacingTrend(empty);
      if (r.count !== 0) throw new Error(`v1.41 empty: count=${r.count}, expected 0`);
      if (r.slopeMsPerCue !== null) throw new Error('v1.41 empty: slope must be null');
      if (r.interceptMs !== null) throw new Error('v1.41 empty: intercept must be null');
      if (r.rSquared !== null) throw new Error('v1.41 empty: rSquared must be null');
      if (r.direction !== 'insufficient') {
        throw new Error(`v1.41 empty: direction=${r.direction}, expected 'insufficient'`);
      }
    }

    // (1b) Marker-only log → markers don't contribute to gaps.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'm1', firedAt: 0,    showElapsed: 0, kind: 'marker', label: 'X' },
          { id: 'm2', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'Y' },
          { id: 'm3', firedAt: 2000, showElapsed: 0, kind: 'marker', label: 'Z' },
        ],
      };
      const r = pacingTrend(log);
      if (r.count !== 0) throw new Error(`v1.41 marker-only: count=${r.count}, expected 0`);
      if (r.direction !== 'insufficient') {
        throw new Error(`v1.41 marker-only: direction=${r.direction}, expected 'insufficient'`);
      }
    }

    // (1c) 1-cue log → 0 gaps → insufficient.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [{ id: 'a', firedAt: 0, showElapsed: 0, kind: 'cue', label: 'A' }],
      };
      const r = pacingTrend(log);
      if (r.count !== 0) throw new Error(`v1.41 1-cue: count=${r.count}, expected 0`);
      if (r.direction !== 'insufficient') {
        throw new Error('v1.41 1-cue: direction must be insufficient');
      }
    }

    // (1d) 2-cue log → 1 gap → still below MIN_GAPS=3, insufficient.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
        ],
      };
      const r = pacingTrend(log);
      if (r.count !== 1) throw new Error(`v1.41 2-cue: count=${r.count}, expected 1`);
      if (r.direction !== 'insufficient') {
        throw new Error('v1.41 2-cue: direction must be insufficient (n<3 gaps)');
      }
      if (r.slopeMsPerCue !== null || r.interceptMs !== null) {
        throw new Error('v1.41 2-cue: slope/intercept must be null below MIN_GAPS');
      }
    }

    // (1e) 3-cue log → 2 gaps → still below MIN_GAPS=3, insufficient.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000, showElapsed: 0, kind: 'cue', label: 'C' },
        ],
      };
      const r = pacingTrend(log);
      if (r.count !== 2) throw new Error(`v1.41 3-cue: count=${r.count}, expected 2`);
      if (r.direction !== 'insufficient') {
        throw new Error('v1.41 3-cue: direction must be insufficient (n=2 < 3)');
      }
    }

    // Verify the MIN_GAPS export is the value the threshold tests assume.
    if (PACING_TREND_MIN_GAPS !== 3) {
      throw new Error(`v1.41 PACING_TREND_MIN_GAPS=${PACING_TREND_MIN_GAPS}, expected 3`);
    }

    // (2) 5 cues with monotone-growing gaps [1000, 2000, 3000, 4000].
    //   Manual: y = 1000*(x+1) = 1000 + 1000*x → slope=1000, intercept=1000.
    //   r² = 1 (perfect line). slope 1000 >> tolerance (250) → 'decelerating'.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' }, // gap=1000
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' }, // gap=2000
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' }, // gap=3000
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' }, // gap=4000
        ],
      };
      const r = pacingTrend(log);
      if (r.count !== 4) throw new Error(`v1.41 grow: count=${r.count}, expected 4`);
      if (r.slopeMsPerCue === null || Math.abs(r.slopeMsPerCue - 1000) > 1e-9) {
        throw new Error(`v1.41 grow: slope expected 1000, got ${r.slopeMsPerCue}`);
      }
      if (r.interceptMs === null || Math.abs(r.interceptMs - 1000) > 1e-9) {
        throw new Error(`v1.41 grow: intercept expected 1000, got ${r.interceptMs}`);
      }
      if (r.rSquared === null || Math.abs(r.rSquared - 1) > 1e-9) {
        throw new Error(`v1.41 grow: rSquared expected 1, got ${r.rSquared}`);
      }
      if (r.direction !== 'decelerating') {
        throw new Error(`v1.41 grow: direction=${r.direction}, expected 'decelerating'`);
      }
    }

    // (3) 5 cues with monotone-shrinking gaps [4000, 3000, 2000, 1000].
    //   slope = -1000, intercept = 4000, r² = 1 → 'accelerating'.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,       showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 4000,    showElapsed: 0, kind: 'cue', label: 'B' }, // gap=4000
          { id: 'c', firedAt: 7000,    showElapsed: 0, kind: 'cue', label: 'C' }, // gap=3000
          { id: 'd', firedAt: 9000,    showElapsed: 0, kind: 'cue', label: 'D' }, // gap=2000
          { id: 'e', firedAt: 10_000,  showElapsed: 0, kind: 'cue', label: 'E' }, // gap=1000
        ],
      };
      const r = pacingTrend(log);
      if (r.slopeMsPerCue === null || Math.abs(r.slopeMsPerCue - -1000) > 1e-9) {
        throw new Error(`v1.41 shrink: slope expected -1000, got ${r.slopeMsPerCue}`);
      }
      if (r.interceptMs === null || Math.abs(r.interceptMs - 4000) > 1e-9) {
        throw new Error(`v1.41 shrink: intercept expected 4000, got ${r.interceptMs}`);
      }
      if (r.rSquared === null || Math.abs(r.rSquared - 1) > 1e-9) {
        throw new Error(`v1.41 shrink: rSquared expected 1, got ${r.rSquared}`);
      }
      if (r.direction !== 'accelerating') {
        throw new Error(`v1.41 shrink: direction=${r.direction}, expected 'accelerating'`);
      }
    }

    // (4) 5 cues with identical gaps [2000, 2000, 2000, 2000].
    //   slope = 0, ssTot = 0 → r² = null, direction = 'steady'.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 2000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 4000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 8000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const r = pacingTrend(log);
      if (r.slopeMsPerCue === null || Math.abs(r.slopeMsPerCue) > 1e-9) {
        throw new Error(`v1.41 flat: slope expected ~0, got ${r.slopeMsPerCue}`);
      }
      if (r.rSquared !== null) {
        throw new Error(`v1.41 flat: rSquared expected null (zero-variance signal), got ${r.rSquared}`);
      }
      if (r.direction !== 'steady') {
        throw new Error(`v1.41 flat: direction=${r.direction}, expected 'steady'`);
      }
    }

    // (5) Tiny slope within tolerance → 'steady' regardless of r².
    //   Construct a fixture with a perfect linear fit but slope below the
    //   default 250 ms/cue tolerance: gaps [1000, 1100, 1200, 1300, 1400]
    //   → slope = 100 ms/cue (well under 250), r² = 1.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' }, // gap=1000
          { id: 'c', firedAt: 2100, showElapsed: 0, kind: 'cue', label: 'C' }, // gap=1100
          { id: 'd', firedAt: 3300, showElapsed: 0, kind: 'cue', label: 'D' }, // gap=1200
          { id: 'e', firedAt: 4600, showElapsed: 0, kind: 'cue', label: 'E' }, // gap=1300
          { id: 'f', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'F' }, // gap=1400
        ],
      };
      const r = pacingTrend(log);
      if (r.slopeMsPerCue === null || Math.abs(r.slopeMsPerCue - 100) > 1e-6) {
        throw new Error(`v1.41 tiny-slope: slope expected ~100, got ${r.slopeMsPerCue}`);
      }
      if (Math.abs(r.slopeMsPerCue) >= PACING_TREND_STEADY_TOLERANCE_MS_PER_CUE) {
        throw new Error('v1.41 tiny-slope fixture broken: slope must be below tolerance');
      }
      if (r.rSquared === null || Math.abs(r.rSquared - 1) > 1e-9) {
        throw new Error(`v1.41 tiny-slope: rSquared expected 1, got ${r.rSquared}`);
      }
      if (r.direction !== 'steady') {
        throw new Error(`v1.41 tiny-slope: direction=${r.direction}, expected 'steady' (below tolerance)`);
      }
    }

    // (6) Strong slope but r² below threshold → 'steady'.
    //   Build a noisy series where the line slope is above tolerance but
    //   the residuals are large enough that r² < 0.20. The simplest
    //   construction: alternate big and small gaps with a gentle upward
    //   bias. Gaps [100, 5000, 200, 5500, 300, 6000] over 7 cues. The
    //   slope is positive (bias), but the alternation eats the variance
    //   explained by the line.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 100,    showElapsed: 0, kind: 'cue', label: 'B' }, // gap=100
          { id: 'c', firedAt: 5100,   showElapsed: 0, kind: 'cue', label: 'C' }, // gap=5000
          { id: 'd', firedAt: 5300,   showElapsed: 0, kind: 'cue', label: 'D' }, // gap=200
          { id: 'e', firedAt: 10_800, showElapsed: 0, kind: 'cue', label: 'E' }, // gap=5500
          { id: 'f', firedAt: 11_100, showElapsed: 0, kind: 'cue', label: 'F' }, // gap=300
          { id: 'g', firedAt: 17_100, showElapsed: 0, kind: 'cue', label: 'G' }, // gap=6000
        ],
      };
      const r = pacingTrend(log);
      // Sanity: slope should be positive (bias toward larger gaps later).
      if (r.slopeMsPerCue === null || r.slopeMsPerCue <= 0) {
        throw new Error(`v1.41 noisy: expected positive slope, got ${r.slopeMsPerCue}`);
      }
      // r² should fall below the 0.20 default threshold; that's the gate
      // catching the noisy fit.
      if (r.rSquared === null || r.rSquared >= PACING_TREND_RSQ_THRESHOLD) {
        throw new Error(`v1.41 noisy: rSquared=${r.rSquared} should be below ${PACING_TREND_RSQ_THRESHOLD}`);
      }
      if (r.direction !== 'steady') {
        throw new Error(`v1.41 noisy: direction=${r.direction}, expected 'steady' (r² gate)`);
      }
    }

    // (7) fmtPacingTrend formatter cases.
    {
      if (fmtPacingTrend(null) !== '—') throw new Error('v1.41 fmt(null) wrong');
      if (fmtPacingTrend(undefined) !== '—') throw new Error('v1.41 fmt(undefined) wrong');
      if (fmtPacingTrend(Number.NaN) !== '—') throw new Error('v1.41 fmt(NaN) wrong');
      if (fmtPacingTrend(Number.POSITIVE_INFINITY) !== '—') {
        throw new Error('v1.41 fmt(Infinity) wrong');
      }
      if (fmtPacingTrend(0) !== '0 ms/cue') throw new Error(`v1.41 fmt(0)=${fmtPacingTrend(0)}`);
      if (fmtPacingTrend(12.5) !== '+13 ms/cue') {
        throw new Error(`v1.41 fmt(12.5)=${fmtPacingTrend(12.5)}, expected '+13 ms/cue'`);
      }
      // Use Unicode minus (U+2212) for negatives.
      if (fmtPacingTrend(-480.7) !== '−481 ms/cue') {
        throw new Error(`v1.41 fmt(-480.7)=${fmtPacingTrend(-480.7)}, expected unicode-minus`);
      }
      if (fmtPacingTrend(1234) !== '+1.23 s/cue') {
        throw new Error(`v1.41 fmt(1234)=${fmtPacingTrend(1234)}, expected '+1.23 s/cue'`);
      }
      if (fmtPacingTrend(-2_000) !== '−2.00 s/cue') {
        throw new Error(`v1.41 fmt(-2000)=${fmtPacingTrend(-2_000)}`);
      }
    }

    // (8) Out-of-order persisted entries are sorted before the gap walk.
    //   Same data as (2) but shuffled — must produce identical trend.
    {
      const ordered: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const shuffled: ShowLog = {
        cap: 100,
        entries: [
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
        ],
      };
      const rA = pacingTrend(ordered);
      const rB = pacingTrend(shuffled);
      if (JSON.stringify(rA) !== JSON.stringify(rB)) {
        throw new Error('v1.41 sort defense: shuffled vs ordered must produce identical trend');
      }
    }

    // (9) Junk firedAt entries are filtered before the gap walk.
    //   Mix in NaN / negative / non-finite firedAts; the trend should
    //   reflect only the surviving cue entries.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'junk1', firedAt: Number.NaN,             showElapsed: 0, kind: 'cue', label: 'X' },
          { id: 'junk2', firedAt: -100,                   showElapsed: 0, kind: 'cue', label: 'Y' },
          { id: 'junk3', firedAt: Number.NEGATIVE_INFINITY, showElapsed: 0, kind: 'cue', label: 'Z' },
          { id: 'a',     firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b',     firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c',     firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd',     firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e',     firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const r = pacingTrend(log);
      // Should match fixture (2) — same cue series after junk filtering.
      if (r.count !== 4) throw new Error(`v1.41 junk filter: count=${r.count}, expected 4`);
      if (r.slopeMsPerCue === null || Math.abs(r.slopeMsPerCue - 1000) > 1e-9) {
        throw new Error(`v1.41 junk filter: slope expected 1000, got ${r.slopeMsPerCue}`);
      }
      if (r.direction !== 'decelerating') {
        throw new Error(`v1.41 junk filter: direction=${r.direction}, expected 'decelerating'`);
      }
    }

    // (10) Caller-supplied tolerance / r² overrides take effect.
    {
      // Same fixture as (5) — slope 100 ms/cue, r² = 1.
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2100, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3300, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4600, showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'F' },
        ],
      };
      // Default tolerance (250) → 'steady'.
      const def = pacingTrend(log);
      if (def.direction !== 'steady') throw new Error('v1.41 override: default should be steady');
      // Loosened tolerance (50) → 'decelerating' (slope 100 > 50).
      const looser = pacingTrend(log, 50);
      if (looser.direction !== 'decelerating') {
        throw new Error(`v1.41 override: tolerance=50 expected 'decelerating', got ${looser.direction}`);
      }
      // Garbage tolerance falls back to default.
      const garbage = pacingTrend(log, Number.NaN);
      if (garbage.direction !== 'steady') {
        throw new Error('v1.41 override: NaN tolerance must fall back to default');
      }
      const negative = pacingTrend(log, -100);
      if (negative.direction !== 'steady') {
        throw new Error('v1.41 override: negative tolerance must fall back to default');
      }
      // r² override > 1 should fall back; 0.99 should knock the perfect-fit
      // case out of the trending bucket only when the slope is just above
      // tolerance (here r² = 1, so even a 0.99 threshold passes — instead
      // we test the fall-back behaviour with garbage).
      const rsqGarbage = pacingTrend(log, 50, Number.NaN);
      if (rsqGarbage.direction !== 'decelerating') {
        throw new Error('v1.41 override: NaN rsqThreshold must fall back to default');
      }
    }

    // (11) Intercept reproduces the fit line at the centroid.
    //   Mathematical identity: slope * meanX + intercept === meanY for any
    //   least-squares fit. The fixture from (2) has gaps [1000, 2000,
    //   3000, 4000], meanX = 1.5, meanY = 2500. Verify slope*meanX +
    //   intercept = 2500.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const r = pacingTrend(log);
      if (r.slopeMsPerCue === null || r.interceptMs === null) {
        throw new Error('v1.41 centroid: trend must populate both slope + intercept');
      }
      const meanX = (r.count - 1) / 2;
      const predictedAtCentroid = r.slopeMsPerCue * meanX + r.interceptMs;
      const meanY = (1000 + 2000 + 3000 + 4000) / 4;
      if (Math.abs(predictedAtCentroid - meanY) > 1e-9) {
        throw new Error(
          `v1.41 centroid: predicted=${predictedAtCentroid}, expected meanY=${meanY}`
        );
      }
    }
  }
  console.log('pacing trend (v1.41): OK');

  // ---------------------------------------------------------------------------
  // v1.41 — Cross-surface wiring contracts.
  //
  // The helper smoke tests above pin the pacingTrend math; this block pins the
  // four export surfaces (modal-equivalent JSON, markdown, printable HTML)
  // so they can never disagree about a number. Mirrors the wiring-contract
  // pattern v1.16 / v1.27 / v1.28 / v1.29 / v1.32 / v1.33 / v1.37 / v1.38 /
  // v1.40 already require.
  //
  // We test:
  //   1. Empty / marker-only / 1-cue logs: the JSON face is always emitted,
  //      with direction='insufficient' and every numeric null. The markdown
  //      and HTML faces silently omit the section.
  //   2. Decelerating fixture (same as helper test 2): JSON populates every
  //      field; markdown emits "## Pacing trend" with a "Decelerating" badge;
  //      HTML emits a "<section class=\"pacing-trend\">" block with the
  //      same badge.
  //   3. Accelerating fixture: same as 2 but the badge text is "Accelerating".
  //   4. Steady fixture (identical gaps): badge is "Steady" on both rendered
  //      surfaces; JSON `direction === 'steady'`, slope = 0, r² = null.
  //   5. Markdown `suppressPacingTrend: true` cleanly omits the section even
  //      when the helper would have emitted it.
  // ---------------------------------------------------------------------------
  {
    const {
      buildShowSummaryJson,
      formatShowSummaryJson,
      formatShowSummaryText,
      SHOW_SUMMARY_JSON_SCHEMA,
    } = await import('./showStats');
    const { renderShowSummaryHtml } = await import('./showSummaryHtml');

    // (1) Empty log — JSON always present, markdown / HTML omit the section.
    {
      const empty: ShowLog = { cap: 100, entries: [] };
      const j = buildShowSummaryJson(empty, []);
      if (j.schema !== SHOW_SUMMARY_JSON_SCHEMA) {
        throw new Error('v1.41 wiring: JSON schema constant must be unchanged');
      }
      if (!j.pacingTrend) {
        throw new Error('v1.41 wiring: JSON pacingTrend field must always be present');
      }
      if (j.pacingTrend.direction !== 'insufficient') {
        throw new Error(
          `v1.41 wiring: empty-log JSON direction=${j.pacingTrend.direction}, expected 'insufficient'`
        );
      }
      if (j.pacingTrend.count !== 0) {
        throw new Error(`v1.41 wiring: empty-log JSON count=${j.pacingTrend.count}, expected 0`);
      }
      if (j.pacingTrend.slopeMsPerCue !== null || j.pacingTrend.interceptMs !== null || j.pacingTrend.rSquared !== null) {
        throw new Error('v1.41 wiring: empty-log JSON numerics must be null');
      }
      // Markdown emits the empty-log stub, no Pacing-trend section.
      const md = formatShowSummaryText(empty, []);
      if (md.includes('Pacing trend')) {
        throw new Error('v1.41 wiring: empty-log markdown must NOT include Pacing trend section');
      }
      // HTML printout: no <section class="pacing-trend">.
      const html = renderShowSummaryHtml(empty, []);
      if (html.includes('class="pacing-trend"')) {
        throw new Error('v1.41 wiring: empty-log HTML must NOT include pacing-trend section');
      }
    }

    // (2) Decelerating fixture — same shape as helper test 2 (5 cues, gaps
    //     [1000, 2000, 3000, 4000] → slope 1000, r² 1, direction
    //     'decelerating').
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const j = buildShowSummaryJson(log, []);
      if (j.pacingTrend.direction !== 'decelerating') {
        throw new Error(`v1.41 wiring: decel JSON direction=${j.pacingTrend.direction}`);
      }
      if (j.pacingTrend.count !== 4) {
        throw new Error(`v1.41 wiring: decel JSON count=${j.pacingTrend.count}, expected 4`);
      }
      if (j.pacingTrend.slopeMsPerCue === null || Math.abs(j.pacingTrend.slopeMsPerCue - 1000) > 1e-9) {
        throw new Error(`v1.41 wiring: decel JSON slope=${j.pacingTrend.slopeMsPerCue}`);
      }
      if (j.pacingTrend.rSquared === null || Math.abs(j.pacingTrend.rSquared - 1) > 1e-9) {
        throw new Error(`v1.41 wiring: decel JSON rSquared=${j.pacingTrend.rSquared}`);
      }
      // formatShowSummaryJson serializes — make sure the field is in the
      // emitted text so a downstream consumer that parses the file gets it.
      const jsonText = formatShowSummaryJson(log, []);
      if (!jsonText.includes('"pacingTrend"')) {
        throw new Error('v1.41 wiring: serialized JSON must include "pacingTrend" key');
      }
      if (!jsonText.includes('"direction": "decelerating"')) {
        throw new Error('v1.41 wiring: serialized JSON must include direction value');
      }
      // Markdown — section header + badge text.
      const md = formatShowSummaryText(log, []);
      if (!md.includes('## Pacing trend')) {
        throw new Error('v1.41 wiring: decel markdown must include "## Pacing trend"');
      }
      if (!md.includes('Decelerating')) {
        throw new Error('v1.41 wiring: decel markdown must include "Decelerating" badge');
      }
      // HTML — section block + badge.
      const html = renderShowSummaryHtml(log, []);
      if (!html.includes('class="pacing-trend"')) {
        throw new Error('v1.41 wiring: decel HTML must include pacing-trend section');
      }
      if (!html.includes('Decelerating')) {
        throw new Error('v1.41 wiring: decel HTML must include "Decelerating" badge');
      }
      if (!html.includes('pacing-trend-active')) {
        throw new Error('v1.41 wiring: decel HTML must use pacing-trend-active badge class');
      }
    }

    // (3) Accelerating fixture — gaps [4000, 3000, 2000, 1000] → slope -1000.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 4000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 7000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 9000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const j = buildShowSummaryJson(log, []);
      if (j.pacingTrend.direction !== 'accelerating') {
        throw new Error(`v1.41 wiring: accel JSON direction=${j.pacingTrend.direction}`);
      }
      const md = formatShowSummaryText(log, []);
      if (!md.includes('Accelerating')) {
        throw new Error('v1.41 wiring: accel markdown must include "Accelerating" badge');
      }
      const html = renderShowSummaryHtml(log, []);
      if (!html.includes('Accelerating')) {
        throw new Error('v1.41 wiring: accel HTML must include "Accelerating" badge');
      }
    }

    // (4) Steady fixture — identical gaps → slope 0, r² null, direction
    //     'steady'. JSON populates direction; markdown / HTML emit the
    //     section with the "Steady" badge.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 2000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 4000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 8000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const j = buildShowSummaryJson(log, []);
      if (j.pacingTrend.direction !== 'steady') {
        throw new Error(`v1.41 wiring: steady JSON direction=${j.pacingTrend.direction}`);
      }
      if (j.pacingTrend.rSquared !== null) {
        throw new Error(`v1.41 wiring: steady JSON rSquared=${j.pacingTrend.rSquared}, expected null (zero variance)`);
      }
      const md = formatShowSummaryText(log, []);
      if (!md.includes('Steady')) {
        throw new Error('v1.41 wiring: steady markdown must include "Steady" badge');
      }
      const html = renderShowSummaryHtml(log, []);
      if (!html.includes('pacing-trend-steady')) {
        throw new Error('v1.41 wiring: steady HTML must use pacing-trend-steady badge class');
      }
    }

    // (5) Markdown `suppressPacingTrend: true` opt-out cleanly omits the
    //     section even on a fixture where the section would otherwise render.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      // Default — section renders. Match the exact v1.41 header (followed
      // by a newline + the badge line) so the v1.43 "Pacing trend
      // leaderboard" section header below — which contains "## Pacing
      // trend" as a substring — doesn't satisfy this check.
      const mdDefault = formatShowSummaryText(log, []);
      if (!mdDefault.includes('## Pacing trend\n')) {
        throw new Error('v1.41 wiring: opt-out fixture must render section by default');
      }
      // Suppressed — section omitted, but rest of the document still renders.
      const mdSupp = formatShowSummaryText(log, [], { suppressPacingTrend: true });
      if (mdSupp.includes('## Pacing trend\n')) {
        throw new Error('v1.41 wiring: suppressPacingTrend must hide the section');
      }
      // The headline + cue timeline must still be present — opt-out is
      // section-scoped, not document-scoped.
      if (!mdSupp.includes('Cues fired')) {
        throw new Error('v1.41 wiring: suppressPacingTrend must not affect headline');
      }
    }
  }
  console.log('pacing trend wiring (v1.41 cross-surface): OK');

  // ---------------------------------------------------------------------------
  // v1.42 — Per-section pacing trend (helper math + cross-surface wiring).
  //
  // The global v1.41 pacing trend asks "did the show speed up or slow down?".
  // The v1.42 per-section trend lets the operator drill into "*which section*
  // was responsible for that direction?". Math is delegated to the same
  // `pacingTrendFromGaps` helper as the global trend so per-section and
  // global trends produce bit-identical numbers on identical gap pools — the
  // first block below pins that consistency invariant. The second block
  // pins the four export surfaces (sectionStats struct, sectionsJson rows,
  // section-CSV columns, markdown section table) so the surfaces can never
  // disagree about a number.
  //
  // Mirrors the wiring-contract pattern v1.16 / v1.27 / v1.28 / v1.29 / v1.32 /
  // v1.33 / v1.37 / v1.38 / v1.40 / v1.41 already require — when a new metric
  // is added, every export face that already shows the section row gets the
  // new field too, in the same order, with the same null conventions.
  // ---------------------------------------------------------------------------
  {
    const {
      buildShowSummaryJson,
      formatSectionStatsCsv,
      formatShowSummaryText,
      pacingTrendFromGaps,
      sectionStats,
      PACING_TREND_MIN_GAPS,
    } = await import('./showStats');

    // (1) Helper consistency — a section with the same gap series as the
    //     global v1.41 decel fixture must produce identical numbers when run
    //     through the same `pacingTrendFromGaps` core. We assemble a
    //     single-section log whose intra-section gaps are [1000, 2000, 3000,
    //     4000] (5 fires, 4 gaps) and assert the section's pacingTrend matches
    //     a direct call against the same gap array.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'VOX' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B', cueCategory: 'VOX' },
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C', cueCategory: 'VOX' },
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D', cueCategory: 'VOX' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats(log);
      if (sections.length !== 1) {
        throw new Error(`v1.42 helper: expected 1 section, got ${sections.length}`);
      }
      const sec = sections[0];
      const direct = pacingTrendFromGaps([1000, 2000, 3000, 4000]);
      if (sec.pacingTrend.direction !== direct.direction) {
        throw new Error(`v1.42 helper: section direction=${sec.pacingTrend.direction}, direct=${direct.direction}`);
      }
      if (sec.pacingTrend.count !== direct.count) {
        throw new Error(`v1.42 helper: section count=${sec.pacingTrend.count}, direct=${direct.count}`);
      }
      if (sec.pacingTrend.slopeMsPerCue !== direct.slopeMsPerCue) {
        throw new Error(
          `v1.42 helper: section slope=${sec.pacingTrend.slopeMsPerCue}, direct=${direct.slopeMsPerCue}`
        );
      }
      if (sec.pacingTrend.interceptMs !== direct.interceptMs) {
        throw new Error('v1.42 helper: section/direct intercept mismatch');
      }
      if (sec.pacingTrend.rSquared !== direct.rSquared) {
        throw new Error('v1.42 helper: section/direct rSquared mismatch');
      }
      if (sec.pacingTrend.direction !== 'decelerating') {
        throw new Error(`v1.42 helper: 4-gap grow fixture direction=${sec.pacingTrend.direction}, expected 'decelerating'`);
      }
    }

    // (2) Threshold gating — a section with fewer than PACING_TREND_MIN_GAPS
    //     gaps must report direction='insufficient' with all numerics null.
    //     We test single-fire and 3-fire (= 2 gaps, below the floor of 3).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0, showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'BAND' },
        ],
      };
      const sec = sectionStats(log)[0];
      if (sec.pacingTrend.direction !== 'insufficient') {
        throw new Error(`v1.42 gate: 1-fire section direction=${sec.pacingTrend.direction}`);
      }
      if (sec.pacingTrend.count !== 0) {
        throw new Error(`v1.42 gate: 1-fire section count=${sec.pacingTrend.count}, expected 0`);
      }
      if (sec.pacingTrend.slopeMsPerCue !== null || sec.pacingTrend.interceptMs !== null || sec.pacingTrend.rSquared !== null) {
        throw new Error('v1.42 gate: 1-fire section numerics must be null');
      }
    }
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'BAND' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B', cueCategory: 'BAND' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'C', cueCategory: 'BAND' },
        ],
      };
      const sec = sectionStats(log)[0];
      if (sec.pacingTrend.count !== 2) {
        throw new Error(`v1.42 gate: 3-fire section count=${sec.pacingTrend.count}, expected 2`);
      }
      if (sec.pacingTrend.direction !== 'insufficient') {
        throw new Error(`v1.42 gate: 3-fire section direction=${sec.pacingTrend.direction}, expected 'insufficient' (n=2 < ${PACING_TREND_MIN_GAPS})`);
      }
      if (sec.pacingTrend.slopeMsPerCue !== null) {
        throw new Error('v1.42 gate: 3-fire section slope must be null below MIN_GAPS');
      }
    }

    // (3) Cross-section isolation — a 2-section fixture where one section
    //     decelerates and the other accelerates must produce *opposite*
    //     directions on its two rows. This pins that section trends are
    //     computed over intra-section gaps only and aren't contaminated by
    //     cross-section transitions.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          // VOX: gaps [1000, 2000, 3000, 4000] → decelerating
          { id: 'v1', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'V3', cueCategory: 'VOX' },
          { id: 'v4', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'V4', cueCategory: 'VOX' },
          { id: 'v5', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'V5', cueCategory: 'VOX' },
          // BAND: gaps [4000, 3000, 2000, 1000] → accelerating
          { id: 'b1', firedAt: 20_000, showElapsed: 0, kind: 'cue', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 24_000, showElapsed: 0, kind: 'cue', label: 'B2', cueCategory: 'BAND' },
          { id: 'b3', firedAt: 27_000, showElapsed: 0, kind: 'cue', label: 'B3', cueCategory: 'BAND' },
          { id: 'b4', firedAt: 29_000, showElapsed: 0, kind: 'cue', label: 'B4', cueCategory: 'BAND' },
          { id: 'b5', firedAt: 30_000, showElapsed: 0, kind: 'cue', label: 'B5', cueCategory: 'BAND' },
        ],
      };
      const sections = sectionStats(log);
      const vox = sections.find((s) => s.name === 'VOX');
      const band = sections.find((s) => s.name === 'BAND');
      if (!vox || !band) {
        throw new Error('v1.42 isolation: missing VOX/BAND section');
      }
      if (vox.pacingTrend.direction !== 'decelerating') {
        throw new Error(`v1.42 isolation: VOX direction=${vox.pacingTrend.direction}, expected 'decelerating'`);
      }
      if (band.pacingTrend.direction !== 'accelerating') {
        throw new Error(`v1.42 isolation: BAND direction=${band.pacingTrend.direction}, expected 'accelerating'`);
      }
      // Slopes should be exactly opposite-signed on these symmetric fixtures.
      if (
        vox.pacingTrend.slopeMsPerCue === null ||
        band.pacingTrend.slopeMsPerCue === null ||
        Math.abs(vox.pacingTrend.slopeMsPerCue + band.pacingTrend.slopeMsPerCue) > 1e-6
      ) {
        throw new Error(
          `v1.42 isolation: VOX/BAND slopes not opposite — VOX=${vox.pacingTrend.slopeMsPerCue}, BAND=${band.pacingTrend.slopeMsPerCue}`
        );
      }

      // ---- Cross-surface wiring -------------------------------------------

      // JSON: each section row exposes the same pacingTrend struct.
      const j = buildShowSummaryJson(log, []);
      const jVox = j.sections.find((s) => s.name === 'VOX');
      const jBand = j.sections.find((s) => s.name === 'BAND');
      if (!jVox || !jBand) throw new Error('v1.42 wiring: missing VOX/BAND in JSON sections');
      if (jVox.pacingTrend.direction !== 'decelerating') {
        throw new Error(`v1.42 wiring: JSON VOX direction=${jVox.pacingTrend.direction}`);
      }
      if (jBand.pacingTrend.direction !== 'accelerating') {
        throw new Error(`v1.42 wiring: JSON BAND direction=${jBand.pacingTrend.direction}`);
      }
      if (jVox.pacingTrend.slopeMsPerCue !== vox.pacingTrend.slopeMsPerCue) {
        throw new Error('v1.42 wiring: JSON VOX slope diverges from helper');
      }
      if (jBand.pacingTrend.rSquared !== band.pacingTrend.rSquared) {
        throw new Error('v1.42 wiring: JSON BAND rSquared diverges from helper');
      }

      // CSV: header carries the three new columns, and the data rows expose
      // the operator-readable direction text + the integer-rounded slope.
      const csv = formatSectionStatsCsv(log);
      const lines = csv.split('\n');
      const header = lines[0];
      for (const col of ['pacingTrendDirection', 'pacingTrendSlopeMsPerCue', 'pacingTrendRSquared']) {
        if (!header.includes(col)) {
          throw new Error(`v1.42 wiring: CSV header must include ${col} column`);
        }
      }
      // Column count after the v1.42 additions: 14 prior columns + 3 new = 17;
      // v1.44 then appended 2 more (pacingHalvesDirection, pacingHalvesDeltaMs)
      // → 19. v1.48 then appended 2 more (pacingStreaksLongestIncreasingGaps,
      // pacingStreaksLongestDecreasingGaps) → 21. v1.49 then appended 2 more
      // (pacingThirdsDirection, pacingThirdsDeltaMs) → 23. v1.50 then
      // appended 2 more (pacingInflectionPeakCount,
      // pacingInflectionValleyCount) → 25. v1.52 then appended 2 more
      // (pacingOscillationDirection, pacingOscillationRate) → 27. v1.54
      // then appended 2 more (pacingAutocorrelationDirection,
      // pacingAutocorrelationR) → 29 total. The append-only contract
      // means this number grows over time — the v1.42 invariant we still
      // pin is "the new columns are present" via the loop above; the
      // count assertion just defends row alignment.
      const expectedCols = 29;
      const headerCols = header.split(',');
      if (headerCols.length !== expectedCols) {
        throw new Error(`v1.42 wiring: CSV header column count=${headerCols.length}, expected ${expectedCols}`);
      }
      // Each non-header data row matches the column count exactly. We pick
      // a row that we know contains no commas inside fields (RFC-4180
      // escapes would change the count via quoting otherwise).
      const dataRows = lines.filter((l) => l.length > 0 && l !== header);
      for (const row of dataRows) {
        if (row.split(',').length !== expectedCols) {
          throw new Error(`v1.42 wiring: CSV data row column count=${row.split(',').length}, expected ${expectedCols} — row=${row}`);
        }
      }
      if (!csv.includes('decelerating')) {
        throw new Error('v1.42 wiring: CSV must contain "decelerating" for the VOX section');
      }
      if (!csv.includes('accelerating')) {
        throw new Error('v1.42 wiring: CSV must contain "accelerating" for the BAND section');
      }

      // Markdown: per-section table includes a "trend X (slope ...)" segment
      // on each section line whose direction is not 'insufficient'.
      const md = formatShowSummaryText(log, []);
      if (!md.includes('## By section')) {
        throw new Error('v1.42 wiring: markdown must include the By-section table');
      }
      if (!md.includes('trend decel')) {
        throw new Error('v1.42 wiring: markdown VOX line must include "trend decel"');
      }
      if (!md.includes('trend accel')) {
        throw new Error('v1.42 wiring: markdown BAND line must include "trend accel"');
      }
    }

    // (4) Insufficient sections do NOT carry a "trend" segment in the
    //     markdown — the segment is suppressed for noise control. We fixture
    //     a 2-section log where one section has only 2 fires (insufficient)
    //     and the other has 5 (a real trend), and assert exactly one
    //     "trend" segment lands in the markdown.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          // VOX: 2 fires only → insufficient (1 gap)
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 5000, showElapsed: 0, kind: 'cue', label: 'V2', cueCategory: 'VOX' },
          // BAND: 5 fires, decelerating
          { id: 'b1', firedAt: 20_000, showElapsed: 0, kind: 'cue', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 21_000, showElapsed: 0, kind: 'cue', label: 'B2', cueCategory: 'BAND' },
          { id: 'b3', firedAt: 23_000, showElapsed: 0, kind: 'cue', label: 'B3', cueCategory: 'BAND' },
          { id: 'b4', firedAt: 26_000, showElapsed: 0, kind: 'cue', label: 'B4', cueCategory: 'BAND' },
          { id: 'b5', firedAt: 30_000, showElapsed: 0, kind: 'cue', label: 'B5', cueCategory: 'BAND' },
        ],
      };
      const md = formatShowSummaryText(log, []);
      // The string "trend " (with the trailing space) appears on a section
      // row only when the segment is appended. Count occurrences.
      const trendMatches = md.match(/ trend (decel|accel|steady)/g) || [];
      if (trendMatches.length !== 1) {
        throw new Error(
          `v1.42 wiring: insufficient-section suppression — expected exactly 1 trend segment, got ${trendMatches.length}`
        );
      }
      if (!md.includes('trend decel')) {
        throw new Error('v1.42 wiring: BAND should still carry "trend decel" in markdown');
      }
    }
  }
  console.log('per-section pacing trend (v1.42): OK');

  // ---------------------------------------------------------------------------
  // v1.43 — Pacing trend leaderboard (most-accelerating / most-decelerating
  // section picker). Helper math + cross-surface wiring contracts.
  //
  // The global v1.41 trend asks "did the show speed up or slow down?".
  // v1.42 lets the operator drill into "which section drifted which way?".
  // The v1.43 leaderboard answers "which section drove the directional
  // shift hardest?" by ranking the per-section trends by absolute slope.
  // Same picker convention as the v1.23/v1.25/v1.26/v1.28/v1.30 longest-gap
  // and density-peak tie-breaks (first-fire order).
  // ---------------------------------------------------------------------------
  {
    const {
      pacingTrendLeaderboard,
      sectionStats,
      buildShowSummaryJson,
      formatShowSummaryText,
    } = await import('./showStats');
    const { renderShowSummaryHtml } = await import('./showSummaryHtml');

    // (1) Empty section array → both picks null, eligibleSections 0.
    {
      const lb = pacingTrendLeaderboard([]);
      if (lb.eligibleSections !== 0) {
        throw new Error(
          `v1.43 helper empty: eligibleSections=${lb.eligibleSections}, expected 0`
        );
      }
      if (lb.mostAccelerating !== null) {
        throw new Error('v1.43 helper empty: mostAccelerating must be null');
      }
      if (lb.mostDecelerating !== null) {
        throw new Error('v1.43 helper empty: mostDecelerating must be null');
      }
    }

    // (2) All-steady-or-insufficient sections → both picks null,
    //     eligibleSections 0. Fixture: 2 sections, each with only 2 fires
    //     (insufficient — fewer than PACING_TREND_MIN_GAPS gaps).
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 5000, showElapsed: 0, kind: 'cue', label: 'V2', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 20_000, showElapsed: 0, kind: 'cue', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 25_000, showElapsed: 0, kind: 'cue', label: 'B2', cueCategory: 'BAND' },
        ],
      };
      const sections = sectionStats(log);
      const lb = pacingTrendLeaderboard(sections);
      if (lb.eligibleSections !== 0) {
        throw new Error(
          `v1.43 helper all-insufficient: eligibleSections=${lb.eligibleSections}, expected 0`
        );
      }
      if (lb.mostAccelerating !== null || lb.mostDecelerating !== null) {
        throw new Error(
          'v1.43 helper all-insufficient: both picks must be null'
        );
      }
    }

    // (3) Both directions populated. Fixture: VOX accelerating (gaps
    //     shrinking), BAND decelerating (gaps growing). Pin that the picks
    //     point at the right sections and carry plausible numbers.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          // VOX: 5 fires, gaps 4000/3000/2000/1000 → accelerating.
          { id: 'v1', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 4000,   showElapsed: 0, kind: 'cue', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 7000,   showElapsed: 0, kind: 'cue', label: 'V3', cueCategory: 'VOX' },
          { id: 'v4', firedAt: 9000,   showElapsed: 0, kind: 'cue', label: 'V4', cueCategory: 'VOX' },
          { id: 'v5', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'V5', cueCategory: 'VOX' },
          // BAND: 5 fires starting much later, gaps 1000/2000/3000/4000 → decelerating.
          { id: 'b1', firedAt: 60_000, showElapsed: 0, kind: 'cue', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 61_000, showElapsed: 0, kind: 'cue', label: 'B2', cueCategory: 'BAND' },
          { id: 'b3', firedAt: 63_000, showElapsed: 0, kind: 'cue', label: 'B3', cueCategory: 'BAND' },
          { id: 'b4', firedAt: 66_000, showElapsed: 0, kind: 'cue', label: 'B4', cueCategory: 'BAND' },
          { id: 'b5', firedAt: 70_000, showElapsed: 0, kind: 'cue', label: 'B5', cueCategory: 'BAND' },
        ],
      };
      const sections = sectionStats(log);
      const lb = pacingTrendLeaderboard(sections);
      if (lb.eligibleSections !== 2) {
        throw new Error(
          `v1.43 helper both-dirs: eligibleSections=${lb.eligibleSections}, expected 2`
        );
      }
      if (lb.mostAccelerating === null) {
        throw new Error('v1.43 helper both-dirs: mostAccelerating must not be null');
      }
      if (lb.mostAccelerating.sectionName !== 'VOX') {
        throw new Error(
          `v1.43 helper both-dirs: mostAccelerating=${lb.mostAccelerating.sectionName}, expected VOX`
        );
      }
      if (lb.mostAccelerating.direction !== 'accelerating') {
        throw new Error(
          `v1.43 helper both-dirs: mostAccelerating direction=${lb.mostAccelerating.direction}, expected accelerating`
        );
      }
      if (lb.mostDecelerating === null) {
        throw new Error('v1.43 helper both-dirs: mostDecelerating must not be null');
      }
      if (lb.mostDecelerating.sectionName !== 'BAND') {
        throw new Error(
          `v1.43 helper both-dirs: mostDecelerating=${lb.mostDecelerating.sectionName}, expected BAND`
        );
      }
      if (lb.mostDecelerating.direction !== 'decelerating') {
        throw new Error(
          `v1.43 helper both-dirs: mostDecelerating direction=${lb.mostDecelerating.direction}, expected decelerating`
        );
      }
    }

    // (4) Only-accelerating fixture → mostDecelerating is null, accel
    //     populated. Symmetric to the only-decelerating case.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          // 5 fires, gaps 4000/3000/2000/1000 → accelerating.
          { id: 'v1', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 4000,   showElapsed: 0, kind: 'cue', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 7000,   showElapsed: 0, kind: 'cue', label: 'V3', cueCategory: 'VOX' },
          { id: 'v4', firedAt: 9000,   showElapsed: 0, kind: 'cue', label: 'V4', cueCategory: 'VOX' },
          { id: 'v5', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'V5', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats(log);
      const lb = pacingTrendLeaderboard(sections);
      if (lb.eligibleSections !== 1) {
        throw new Error(
          `v1.43 only-accel: eligibleSections=${lb.eligibleSections}, expected 1`
        );
      }
      if (lb.mostAccelerating === null) {
        throw new Error('v1.43 only-accel: mostAccelerating must not be null');
      }
      if (lb.mostDecelerating !== null) {
        throw new Error('v1.43 only-accel: mostDecelerating must be null');
      }
    }

    // (5) Largest-absolute-slope wins among same-direction sections.
    //     Two decelerating sections; the one with the steeper slope must win.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          // Section A: gentle deceleration, gaps 1000/1100/1200/1300.
          { id: 'a1', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A1', cueCategory: 'A' },
          { id: 'a2', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'A2', cueCategory: 'A' },
          { id: 'a3', firedAt: 2100,   showElapsed: 0, kind: 'cue', label: 'A3', cueCategory: 'A' },
          { id: 'a4', firedAt: 3300,   showElapsed: 0, kind: 'cue', label: 'A4', cueCategory: 'A' },
          { id: 'a5', firedAt: 4600,   showElapsed: 0, kind: 'cue', label: 'A5', cueCategory: 'A' },
          // Section B (later first fire): steep deceleration, gaps 1000/3000/5000/7000.
          { id: 'b1', firedAt: 60_000, showElapsed: 0, kind: 'cue', label: 'B1', cueCategory: 'B' },
          { id: 'b2', firedAt: 61_000, showElapsed: 0, kind: 'cue', label: 'B2', cueCategory: 'B' },
          { id: 'b3', firedAt: 64_000, showElapsed: 0, kind: 'cue', label: 'B3', cueCategory: 'B' },
          { id: 'b4', firedAt: 69_000, showElapsed: 0, kind: 'cue', label: 'B4', cueCategory: 'B' },
          { id: 'b5', firedAt: 76_000, showElapsed: 0, kind: 'cue', label: 'B5', cueCategory: 'B' },
        ],
      };
      const sections = sectionStats(log);
      const lb = pacingTrendLeaderboard(sections);
      if (lb.mostDecelerating === null) {
        throw new Error('v1.43 abs-slope-pick: mostDecelerating must not be null');
      }
      if (lb.mostDecelerating.sectionName !== 'B') {
        throw new Error(
          `v1.43 abs-slope-pick: expected B (steeper slope), got ${lb.mostDecelerating.sectionName}`
        );
      }
    }

    // (6) Cross-surface wiring contracts — same fixture as (3), assert that
    //     the JSON, markdown, and HTML faces all surface the same picks.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          // VOX accelerating
          { id: 'v1', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 4000,   showElapsed: 0, kind: 'cue', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 7000,   showElapsed: 0, kind: 'cue', label: 'V3', cueCategory: 'VOX' },
          { id: 'v4', firedAt: 9000,   showElapsed: 0, kind: 'cue', label: 'V4', cueCategory: 'VOX' },
          { id: 'v5', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'V5', cueCategory: 'VOX' },
          // BAND decelerating
          { id: 'b1', firedAt: 60_000, showElapsed: 0, kind: 'cue', label: 'B1', cueCategory: 'BAND' },
          { id: 'b2', firedAt: 61_000, showElapsed: 0, kind: 'cue', label: 'B2', cueCategory: 'BAND' },
          { id: 'b3', firedAt: 63_000, showElapsed: 0, kind: 'cue', label: 'B3', cueCategory: 'BAND' },
          { id: 'b4', firedAt: 66_000, showElapsed: 0, kind: 'cue', label: 'B4', cueCategory: 'BAND' },
          { id: 'b5', firedAt: 70_000, showElapsed: 0, kind: 'cue', label: 'B5', cueCategory: 'BAND' },
        ],
      };

      // JSON: pacingTrendLeaderboard field present with both picks.
      const json = buildShowSummaryJson(log, []);
      if (!json.pacingTrendLeaderboard) {
        throw new Error('v1.43 wiring: JSON pacingTrendLeaderboard field missing');
      }
      if (json.pacingTrendLeaderboard.eligibleSections !== 2) {
        throw new Error(
          `v1.43 wiring: JSON eligibleSections=${json.pacingTrendLeaderboard.eligibleSections}, expected 2`
        );
      }
      if (json.pacingTrendLeaderboard.mostAccelerating === null) {
        throw new Error('v1.43 wiring: JSON mostAccelerating must not be null');
      }
      if (json.pacingTrendLeaderboard.mostAccelerating.sectionName !== 'VOX') {
        throw new Error(
          `v1.43 wiring: JSON mostAccelerating.sectionName=${json.pacingTrendLeaderboard.mostAccelerating.sectionName}, expected VOX`
        );
      }
      if (json.pacingTrendLeaderboard.mostDecelerating === null) {
        throw new Error('v1.43 wiring: JSON mostDecelerating must not be null');
      }
      if (json.pacingTrendLeaderboard.mostDecelerating.sectionName !== 'BAND') {
        throw new Error(
          `v1.43 wiring: JSON mostDecelerating.sectionName=${json.pacingTrendLeaderboard.mostDecelerating.sectionName}, expected BAND`
        );
      }

      // Markdown: leaderboard section appears with both bullets.
      const md = formatShowSummaryText(log, []);
      if (!md.includes('## Pacing trend leaderboard')) {
        throw new Error(
          'v1.43 wiring: markdown must include "## Pacing trend leaderboard" header'
        );
      }
      if (!md.includes('Most accelerating: VOX')) {
        throw new Error(
          'v1.43 wiring: markdown must include "Most accelerating: VOX" bullet'
        );
      }
      if (!md.includes('Most decelerating: BAND')) {
        throw new Error(
          'v1.43 wiring: markdown must include "Most decelerating: BAND" bullet'
        );
      }

      // HTML: section is rendered with both rows.
      const html = renderShowSummaryHtml(log, []);
      if (!html.includes('Pacing trend leaderboard')) {
        throw new Error(
          'v1.43 wiring: HTML must include "Pacing trend leaderboard" header'
        );
      }
      if (!html.includes('pct-leaderboard')) {
        throw new Error('v1.43 wiring: HTML must include pct-leaderboard table class');
      }
      if (!html.includes('Most accelerating')) {
        throw new Error('v1.43 wiring: HTML must include "Most accelerating" label');
      }
      if (!html.includes('Most decelerating')) {
        throw new Error('v1.43 wiring: HTML must include "Most decelerating" label');
      }
    }

    // (7) suppressPacingTrendLeaderboard opt-out cleanly hides the markdown
    //     section. Opt-in (or default) keeps it.
    {
      const log: ShowLog = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 4000,   showElapsed: 0, kind: 'cue', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 7000,   showElapsed: 0, kind: 'cue', label: 'V3', cueCategory: 'VOX' },
          { id: 'v4', firedAt: 9000,   showElapsed: 0, kind: 'cue', label: 'V4', cueCategory: 'VOX' },
          { id: 'v5', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'V5', cueCategory: 'VOX' },
        ],
      };
      const mdDefault = formatShowSummaryText(log, []);
      if (!mdDefault.includes('## Pacing trend leaderboard')) {
        throw new Error(
          'v1.43 wiring: markdown leaderboard must render by default'
        );
      }
      const mdSuppressed = formatShowSummaryText(log, [], {
        suppressPacingTrendLeaderboard: true,
      });
      if (mdSuppressed.includes('## Pacing trend leaderboard')) {
        throw new Error(
          'v1.43 wiring: suppressPacingTrendLeaderboard must hide the markdown section'
        );
      }
    }
  }
  console.log('pacing trend leaderboard (v1.43): OK');

  // ---------------------------------------------------------------------------
  // v1.44 — Pacing halves comparison (first half vs second half median gap).
  // Captures pacing direction as a step (median delta) rather than a slope
  // (linear-regression r²). The two metrics genuinely disagree on shows
  // with non-linear pacing — a show that sat tight then slowed sharply
  // after a break can read 'steady' on the trend regression and
  // 'slowed-down' on the halves comparison. That divergence is the design
  // point: tests pin it down so we can never silently collapse the two
  // metrics into one.
  // ---------------------------------------------------------------------------
  {
    const {
      pacingHalves,
      fmtPacingHalvesDelta,
      pacingTrend,
      PACING_HALVES_MIN_GAPS,
      PACING_HALVES_EVEN_TOLERANCE_MS,
      buildShowSummaryJson,
      formatShowSummaryText,
    } = await import('./showStats');
    const { renderShowSummaryHtml } = await import('./showSummaryHtml');

    // (1) Sanity: constants match the documented defaults.
    if (PACING_HALVES_MIN_GAPS !== 4) {
      throw new Error(`v1.44 PACING_HALVES_MIN_GAPS=${PACING_HALVES_MIN_GAPS}, expected 4`);
    }
    if (PACING_HALVES_EVEN_TOLERANCE_MS !== 500) {
      throw new Error(
        `v1.44 PACING_HALVES_EVEN_TOLERANCE_MS=${PACING_HALVES_EVEN_TOLERANCE_MS}, expected 500`
      );
    }

    // (2) Empty / marker-only / 1-2-3-4 cue insufficient cases.
    {
      const empty: any = { entries: [] };
      const r = pacingHalves(empty);
      if (r.count !== 0) throw new Error(`v1.44 empty: count=${r.count}, expected 0`);
      if (r.firstHalf.medianGapMs !== null) {
        throw new Error('v1.44 empty: firstHalf.medianGapMs must be null');
      }
      if (r.secondHalf.medianGapMs !== null) {
        throw new Error('v1.44 empty: secondHalf.medianGapMs must be null');
      }
      if (r.deltaMs !== null) throw new Error('v1.44 empty: deltaMs must be null');
      if (r.direction !== 'insufficient') {
        throw new Error(`v1.44 empty: direction=${r.direction}, expected 'insufficient'`);
      }
    }
    {
      const log: any = {
        entries: [
          { id: 'm1', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'Mk' },
          { id: 'm2', firedAt: 2000, showElapsed: 0, kind: 'marker', label: 'Mk' },
        ],
      };
      const r = pacingHalves(log);
      if (r.direction !== 'insufficient') {
        throw new Error(`v1.44 marker-only: direction=${r.direction}, expected 'insufficient'`);
      }
    }
    // 4 cues = 3 gaps; below the 4-gap threshold → insufficient
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 2000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 4000, showElapsed: 0, kind: 'cue', label: 'D' },
        ],
      };
      const r = pacingHalves(log);
      if (r.count !== 3) throw new Error(`v1.44 4-cue: count=${r.count}, expected 3`);
      if (r.direction !== 'insufficient') {
        throw new Error(
          `v1.44 4-cue (3 gaps): direction=${r.direction}, expected 'insufficient'`
        );
      }
      if (r.deltaMs !== null) throw new Error('v1.44 4-cue: deltaMs must be null');
      // Per-half counts ARE populated below threshold so a UI can show
      // them next to the "—" delta.
      if (r.firstHalf.count !== 2) {
        throw new Error(`v1.44 4-cue first.count=${r.firstHalf.count}, expected 2 (ceil(3/2))`);
      }
      if (r.secondHalf.count !== 1) {
        throw new Error(`v1.44 4-cue second.count=${r.secondHalf.count}, expected 1`);
      }
    }

    // (3) 5 cues = 4 gaps, monotone-growing — should slow down.
    //     gaps [100, 200, 300, 400]; first half = [100, 200] median 100;
    //     second half = [300, 400] median 300; delta = +200; |delta| > 500ms?
    //     No, 200 < 500 → 'even'. Let's use larger gaps to cross tolerance.
    //
    //     gaps [1000, 2000, 3000, 4000]; first half median 1000, second
    //     half median 3000, delta = +2000, well above tolerance → 'slowed-down'.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const r = pacingHalves(log);
      if (r.count !== 4) throw new Error(`v1.44 slowed-down count=${r.count}`);
      if (r.firstHalf.count !== 2) {
        throw new Error(`v1.44 slowed-down first.count=${r.firstHalf.count}, expected 2`);
      }
      if (r.secondHalf.count !== 2) {
        throw new Error(`v1.44 slowed-down second.count=${r.secondHalf.count}, expected 2`);
      }
      // First half gaps = [1000, 2000] sorted; median (lower-middle) = gaps[0] = 1000.
      if (r.firstHalf.medianGapMs !== 1000) {
        throw new Error(
          `v1.44 slowed-down first.median=${r.firstHalf.medianGapMs}, expected 1000`
        );
      }
      // Second half gaps = [3000, 4000] sorted; median (lower-middle) = gaps[0] = 3000.
      if (r.secondHalf.medianGapMs !== 3000) {
        throw new Error(
          `v1.44 slowed-down second.median=${r.secondHalf.medianGapMs}, expected 3000`
        );
      }
      if (r.deltaMs !== 2000) {
        throw new Error(`v1.44 slowed-down delta=${r.deltaMs}, expected 2000`);
      }
      if (r.direction !== 'slowed-down') {
        throw new Error(
          `v1.44 slowed-down direction=${r.direction}, expected 'slowed-down'`
        );
      }
    }

    // (4) Monotone-shrinking → 'sped-up'.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 4000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 7000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 9000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const r = pacingHalves(log);
      // First half gaps = [4000, 3000] sorted [3000, 4000]; median = gaps[0] = 3000.
      if (r.firstHalf.medianGapMs !== 3000) {
        throw new Error(
          `v1.44 sped-up first.median=${r.firstHalf.medianGapMs}, expected 3000`
        );
      }
      // Second half gaps = [2000, 1000] sorted [1000, 2000]; median = gaps[0] = 1000.
      if (r.secondHalf.medianGapMs !== 1000) {
        throw new Error(
          `v1.44 sped-up second.median=${r.secondHalf.medianGapMs}, expected 1000`
        );
      }
      if (r.deltaMs !== -2000) {
        throw new Error(`v1.44 sped-up delta=${r.deltaMs}, expected -2000`);
      }
      if (r.direction !== 'sped-up') {
        throw new Error(`v1.44 sped-up direction=${r.direction}, expected 'sped-up'`);
      }
    }

    // (5) Identical gaps → delta=0, direction='even'.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4000,   showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const r = pacingHalves(log);
      if (r.deltaMs !== 0) throw new Error(`v1.44 even delta=${r.deltaMs}, expected 0`);
      if (r.direction !== 'even') {
        throw new Error(`v1.44 even direction=${r.direction}, expected 'even'`);
      }
    }

    // (6) Within-tolerance delta → 'even' (delta=200 < 500 default tolerance).
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3200, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4400, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const r = pacingHalves(log);
      // First gaps [1000, 1000] median 1000; second gaps [1200, 1200] median 1200.
      if (r.deltaMs !== 200) {
        throw new Error(`v1.44 within-tolerance delta=${r.deltaMs}, expected 200`);
      }
      if (r.direction !== 'even') {
        throw new Error(
          `v1.44 within-tolerance: direction=${r.direction}, expected 'even' (|200| < 500)`
        );
      }
    }

    // (7) Tolerance override — same fixture, tighter tolerance flips to 'slowed-down'.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3200, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4400, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const r = pacingHalves(log, 100);
      if (r.direction !== 'slowed-down') {
        throw new Error(
          `v1.44 tight-tolerance: direction=${r.direction}, expected 'slowed-down' (delta 200 > 100)`
        );
      }
    }
    // Junk tolerance falls back to default (500).
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3200, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4400, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const rNan = pacingHalves(log, Number.NaN);
      const rNeg = pacingHalves(log, -50);
      if (rNan.direction !== 'even' || rNeg.direction !== 'even') {
        throw new Error(
          `v1.44 junk-tolerance: NaN→${rNan.direction}, neg→${rNeg.direction}, both should fall back to default 500 → 'even'`
        );
      }
    }

    // (8) Out-of-order persistence: a hand-edited blob with shuffled
    //     entries should still produce the same result as the ordered one.
    {
      const ordered: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const shuffled: any = {
        entries: [
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
        ],
      };
      const rO = pacingHalves(ordered);
      const rS = pacingHalves(shuffled);
      if (
        rO.deltaMs !== rS.deltaMs ||
        rO.direction !== rS.direction ||
        rO.firstHalf.medianGapMs !== rS.firstHalf.medianGapMs ||
        rO.secondHalf.medianGapMs !== rS.secondHalf.medianGapMs
      ) {
        throw new Error(
          `v1.44 out-of-order: shuffled (${rS.direction}/${rS.deltaMs}) ≠ ordered (${rO.direction}/${rO.deltaMs})`
        );
      }
    }

    // (9) Junk firedAt entries are filtered.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'x', firedAt: Number.NaN, showElapsed: 0, kind: 'cue', label: 'JUNK' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'y', firedAt: -500,   showElapsed: 0, kind: 'cue', label: 'NEG' },
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const r = pacingHalves(log);
      if (r.count !== 4) {
        throw new Error(`v1.44 junk-filtered: count=${r.count}, expected 4 (junk should be filtered)`);
      }
      if (r.direction !== 'slowed-down') {
        throw new Error(
          `v1.44 junk-filtered: direction=${r.direction}, expected 'slowed-down' after filter`
        );
      }
    }

    // (10) Odd-count split — boundary gap lands in the FIRST half.
    //      6 cues = 5 gaps; ceil(5/2) = 3, so first half gets gaps[0..2]
    //      (3 gaps), second half gets gaps[3..4] (2 gaps).
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4000,   showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 5000,   showElapsed: 0, kind: 'cue', label: 'F' },
        ],
      };
      const r = pacingHalves(log);
      if (r.count !== 5) throw new Error(`v1.44 odd-split count=${r.count}, expected 5`);
      if (r.firstHalf.count !== 3) {
        throw new Error(
          `v1.44 odd-split first.count=${r.firstHalf.count}, expected 3 (ceil(5/2))`
        );
      }
      if (r.secondHalf.count !== 2) {
        throw new Error(
          `v1.44 odd-split second.count=${r.secondHalf.count}, expected 2 (floor(5/2))`
        );
      }
    }

    // (11) Halves vs trend disagreement on a non-linear show — the design
    //      point. A flat opening (10 tight gaps) followed by a long quiet
    //      stretch (one huge boundary gap) and then more tight gaps reads
    //      'steady' on the trend (regression averages out) but the halves
    //      comparison can disagree because the median in each half captures
    //      the typical pace in that half rather than the regression slope.
    //      We don't pin a specific direction (the regression behavior is
    //      complex), but pin that BOTH metrics are computable on this
    //      fixture — that the helper covers shows where the trend would
    //      itself emit a value.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 60_000, showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 61_000, showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 62_000, showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const h = pacingHalves(log);
      const t = pacingTrend(log);
      // Both should produce something — the halves comparison shouldn't
      // silently degenerate just because the trend regression is interesting.
      if (h.direction === 'insufficient') {
        throw new Error('v1.44 disagreement fixture: halves should be computable');
      }
      if (t.direction === 'insufficient') {
        throw new Error('v1.44 disagreement fixture: trend should be computable');
      }
    }

    // (12) fmtPacingHalvesDelta formatter cases.
    {
      if (fmtPacingHalvesDelta(null) !== '—') throw new Error('v1.44 fmt(null) wrong');
      if (fmtPacingHalvesDelta(undefined) !== '—') throw new Error('v1.44 fmt(undefined) wrong');
      if (fmtPacingHalvesDelta(Number.NaN) !== '—') throw new Error('v1.44 fmt(NaN) wrong');
      if (fmtPacingHalvesDelta(Number.POSITIVE_INFINITY) !== '—') {
        throw new Error('v1.44 fmt(+Infinity) wrong');
      }
      if (fmtPacingHalvesDelta(0) !== '0 ms') {
        throw new Error(`v1.44 fmt(0)=${fmtPacingHalvesDelta(0)}, expected '0 ms'`);
      }
      if (fmtPacingHalvesDelta(180) !== '+180 ms') {
        throw new Error(`v1.44 fmt(180)=${fmtPacingHalvesDelta(180)}, expected '+180 ms'`);
      }
      if (fmtPacingHalvesDelta(-180) !== '−180 ms') {
        throw new Error(`v1.44 fmt(-180)=${fmtPacingHalvesDelta(-180)}, expected unicode-minus`);
      }
      if (fmtPacingHalvesDelta(1500) !== '+1.50 s') {
        throw new Error(`v1.44 fmt(1500)=${fmtPacingHalvesDelta(1500)}, expected '+1.50 s'`);
      }
      if (fmtPacingHalvesDelta(-2000) !== '−2.00 s') {
        throw new Error(`v1.44 fmt(-2000)=${fmtPacingHalvesDelta(-2000)}, expected '−2.00 s'`);
      }
    }

    // (13) Cross-surface wiring — JSON / markdown / HTML all carry pacingHalves.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const json = buildShowSummaryJson(log, []);
      if (!json.pacingHalves) throw new Error('v1.44 wiring: JSON missing pacingHalves');
      if (json.pacingHalves.direction !== 'slowed-down') {
        throw new Error(
          `v1.44 wiring: JSON pacingHalves.direction=${json.pacingHalves.direction}, expected 'slowed-down'`
        );
      }
      if (json.pacingHalves.deltaMs !== 2000) {
        throw new Error(
          `v1.44 wiring: JSON pacingHalves.deltaMs=${json.pacingHalves.deltaMs}, expected 2000`
        );
      }
      if (json.pacingHalves.firstHalf.count !== 2 || json.pacingHalves.secondHalf.count !== 2) {
        throw new Error(
          `v1.44 wiring: JSON pacingHalves halves counts=${json.pacingHalves.firstHalf.count}/${json.pacingHalves.secondHalf.count}`
        );
      }

      const md = formatShowSummaryText(log, []);
      if (!md.includes('## Pacing halves')) {
        throw new Error('v1.44 wiring: markdown must include "## Pacing halves" header');
      }
      if (!md.includes('Slowed down')) {
        throw new Error('v1.44 wiring: markdown must include "Slowed down" badge');
      }

      const html = renderShowSummaryHtml(log, []);
      if (!html.includes('Pacing halves')) {
        throw new Error('v1.44 wiring: HTML must include "Pacing halves" header');
      }
      if (!html.includes('pct-halves')) {
        throw new Error('v1.44 wiring: HTML must include pct-halves table class');
      }
    }

    // (14) Empty-log JSON shape — pacingHalves always present, all-null values.
    {
      const empty: any = { entries: [] };
      const json = buildShowSummaryJson(empty, []);
      if (!json.pacingHalves) {
        throw new Error('v1.44 wiring: JSON pacingHalves must always be present (empty log)');
      }
      if (json.pacingHalves.direction !== 'insufficient') {
        throw new Error(
          `v1.44 wiring: empty JSON pacingHalves.direction=${json.pacingHalves.direction}, expected 'insufficient'`
        );
      }
      if (json.pacingHalves.deltaMs !== null) {
        throw new Error('v1.44 wiring: empty JSON pacingHalves.deltaMs must be null');
      }
      if (json.pacingHalves.firstHalf.medianGapMs !== null) {
        throw new Error('v1.44 wiring: empty JSON pacingHalves.firstHalf.medianGapMs must be null');
      }
      // Markdown should NOT emit the section on an insufficient log.
      const md = formatShowSummaryText(empty, []);
      if (md.includes('## Pacing halves')) {
        throw new Error('v1.44 wiring: markdown must omit Pacing halves section on insufficient log');
      }
    }

    // (15) suppressPacingHalves — markdown opt-out hides the section.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const mdDefault = formatShowSummaryText(log, []);
      if (!mdDefault.includes('## Pacing halves')) {
        throw new Error('v1.44 wiring: markdown halves must render by default');
      }
      const mdSuppressed = formatShowSummaryText(log, [], { suppressPacingHalves: true });
      if (mdSuppressed.includes('## Pacing halves')) {
        throw new Error('v1.44 wiring: suppressPacingHalves must hide the markdown section');
      }
      // The rest of the document should still be intact (sanity check).
      if (!mdSuppressed.includes('# ')) {
        throw new Error('v1.44 wiring: suppress flag should leave the rest of the doc intact');
      }
    }
  }
  console.log('pacing halves (v1.44): OK');

  // ---------------------------------------------------------------------------
  // v1.45 — Pacing thirds comparison (first / middle / last third median gap).
  // Resolves three-act structure that halves can't see: a tight–slow–tight
  // show reads 'even' on halves but lands on 'saggy-middle' here, which is
  // the operator-side warning sign that pacing dragged. Tests pin the seven
  // direction buckets (insufficient / even / accelerating / decelerating /
  // peak-middle / saggy-middle / mixed), the per-third split convention,
  // tolerance handling, and defensive filtering of junk timestamps.
  // ---------------------------------------------------------------------------
  {
    const {
      pacingThirds,
      pacingThirdsFromGaps,
      fmtPacingThirdsDelta,
      pacingHalves,
      PACING_THIRDS_MIN_GAPS,
      PACING_THIRDS_EVEN_TOLERANCE_MS,
    } = await import('./showStats');

    // (1) Sanity: constants match the documented defaults.
    if (PACING_THIRDS_MIN_GAPS !== 6) {
      throw new Error(`v1.45 PACING_THIRDS_MIN_GAPS=${PACING_THIRDS_MIN_GAPS}, expected 6`);
    }
    if (PACING_THIRDS_EVEN_TOLERANCE_MS !== 500) {
      throw new Error(
        `v1.45 PACING_THIRDS_EVEN_TOLERANCE_MS=${PACING_THIRDS_EVEN_TOLERANCE_MS}, expected 500`
      );
    }

    // (2) Empty / marker-only / under-threshold cases.
    {
      const empty: any = { entries: [] };
      const r = pacingThirds(empty);
      if (r.count !== 0) throw new Error(`v1.45 empty: count=${r.count}, expected 0`);
      if (r.firstThird.medianGapMs !== null) {
        throw new Error('v1.45 empty: firstThird.medianGapMs must be null');
      }
      if (r.middleThird.medianGapMs !== null) {
        throw new Error('v1.45 empty: middleThird.medianGapMs must be null');
      }
      if (r.lastThird.medianGapMs !== null) {
        throw new Error('v1.45 empty: lastThird.medianGapMs must be null');
      }
      if (r.middleDeltaMs !== null || r.lastDeltaMs !== null || r.deltaMs !== null) {
        throw new Error('v1.45 empty: all deltas must be null');
      }
      if (r.direction !== 'insufficient') {
        throw new Error(`v1.45 empty: direction=${r.direction}, expected 'insufficient'`);
      }
    }
    {
      const log: any = {
        entries: [
          { id: 'm1', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'Mk' },
          { id: 'm2', firedAt: 2000, showElapsed: 0, kind: 'marker', label: 'Mk' },
        ],
      };
      const r = pacingThirds(log);
      if (r.direction !== 'insufficient') {
        throw new Error(`v1.45 marker-only: direction=${r.direction}, expected 'insufficient'`);
      }
    }
    // 6 cues = 5 gaps; below the 6-gap threshold → insufficient.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4000, showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 5000, showElapsed: 0, kind: 'cue', label: 'F' },
        ],
      };
      const r = pacingThirds(log);
      if (r.count !== 5) throw new Error(`v1.45 5-gap: count=${r.count}, expected 5`);
      if (r.direction !== 'insufficient') {
        throw new Error(
          `v1.45 5-gap: direction=${r.direction}, expected 'insufficient' (below 6-gap threshold)`
        );
      }
      if (r.middleDeltaMs !== null || r.lastDeltaMs !== null || r.deltaMs !== null) {
        throw new Error('v1.45 5-gap: all deltas must be null below threshold');
      }
      // Per-third counts ARE populated below threshold so a UI can show
      // them next to the "—" deltas: ceil(5/3)=2, ceil(10/3)=4 →
      // first[0,1] (2), middle[2,3] (2), last[4] (1).
      if (r.firstThird.count !== 2 || r.middleThird.count !== 2 || r.lastThird.count !== 1) {
        throw new Error(
          `v1.45 5-gap counts=${r.firstThird.count}/${r.middleThird.count}/${r.lastThird.count}, expected 2/2/1`
        );
      }
    }

    // (3) 7 cues = 6 gaps, monotone-growing — should decelerate.
    //     gaps [1000, 3000, 6000, 10_000, 15_000, 21_000].
    //     splits: ceil(6/3)=2, ceil(12/3)=4 → first[0,1], middle[2,3], last[4,5].
    //     first sorted [1000, 3000] median 1000;
    //     middle sorted [6000, 10000] median 6000;
    //     last sorted [15000, 21000] median 15000.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 4000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 20_000, showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 35_000, showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 56_000, showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const r = pacingThirds(log);
      if (r.count !== 6) throw new Error(`v1.45 dec count=${r.count}, expected 6`);
      if (r.firstThird.count !== 2 || r.middleThird.count !== 2 || r.lastThird.count !== 2) {
        throw new Error(
          `v1.45 dec counts=${r.firstThird.count}/${r.middleThird.count}/${r.lastThird.count}, expected 2/2/2`
        );
      }
      if (r.firstThird.medianGapMs !== 1000) {
        throw new Error(`v1.45 dec first.median=${r.firstThird.medianGapMs}, expected 1000`);
      }
      if (r.middleThird.medianGapMs !== 6000) {
        throw new Error(`v1.45 dec middle.median=${r.middleThird.medianGapMs}, expected 6000`);
      }
      if (r.lastThird.medianGapMs !== 15_000) {
        throw new Error(`v1.45 dec last.median=${r.lastThird.medianGapMs}, expected 15000`);
      }
      if (r.middleDeltaMs !== 5000 || r.lastDeltaMs !== 9000 || r.deltaMs !== 14_000) {
        throw new Error(
          `v1.45 dec deltas=${r.middleDeltaMs}/${r.lastDeltaMs}/${r.deltaMs}, expected 5000/9000/14000`
        );
      }
      if (r.direction !== 'decelerating') {
        throw new Error(`v1.45 dec direction=${r.direction}, expected 'decelerating'`);
      }
    }

    // (4) Monotone-shrinking → 'accelerating'.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 21_000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 36_000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 46_000, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 52_000, showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 55_000, showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 56_000, showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const r = pacingThirds(log);
      // gaps [21000, 15000, 10000, 6000, 3000, 1000];
      // first sorted [15000, 21000] median 15000;
      // middle sorted [6000, 10000] median 6000;
      // last sorted [1000, 3000] median 1000.
      if (r.firstThird.medianGapMs !== 15_000) {
        throw new Error(`v1.45 acc first.median=${r.firstThird.medianGapMs}, expected 15000`);
      }
      if (r.middleThird.medianGapMs !== 6000) {
        throw new Error(`v1.45 acc middle.median=${r.middleThird.medianGapMs}, expected 6000`);
      }
      if (r.lastThird.medianGapMs !== 1000) {
        throw new Error(`v1.45 acc last.median=${r.lastThird.medianGapMs}, expected 1000`);
      }
      if (r.deltaMs !== -14_000) {
        throw new Error(`v1.45 acc deltaMs=${r.deltaMs}, expected -14000`);
      }
      if (r.direction !== 'accelerating') {
        throw new Error(`v1.45 acc direction=${r.direction}, expected 'accelerating'`);
      }
    }

    // (5) Identical gaps → all medians equal, all deltas 0, direction='even'.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4000,   showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 5000,   showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const r = pacingThirds(log);
      if (r.middleDeltaMs !== 0 || r.lastDeltaMs !== 0 || r.deltaMs !== 0) {
        throw new Error(
          `v1.45 even deltas=${r.middleDeltaMs}/${r.lastDeltaMs}/${r.deltaMs}, expected 0/0/0`
        );
      }
      if (r.direction !== 'even') {
        throw new Error(`v1.45 even direction=${r.direction}, expected 'even'`);
      }
    }

    // (6) Saggy-middle: tight–slow–tight gap shape.
    //     gaps [1000, 1000, 30_000, 30_000, 1000, 1000];
    //     first sorted [1000, 1000] median 1000;
    //     middle sorted [30000, 30000] median 30000;
    //     last sorted [1000, 1000] median 1000.
    //     middleDelta = +29000 (> 500); lastDelta = -29000 (< -500);
    //     overall delta = 0 (returns to first-third pace).
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 32_000, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 62_000, showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 63_000, showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 64_000, showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const r = pacingThirds(log);
      if (r.firstThird.medianGapMs !== 1000) {
        throw new Error(`v1.45 saggy first.median=${r.firstThird.medianGapMs}, expected 1000`);
      }
      if (r.middleThird.medianGapMs !== 30_000) {
        throw new Error(`v1.45 saggy middle.median=${r.middleThird.medianGapMs}, expected 30000`);
      }
      if (r.lastThird.medianGapMs !== 1000) {
        throw new Error(`v1.45 saggy last.median=${r.lastThird.medianGapMs}, expected 1000`);
      }
      if (r.deltaMs !== 0) {
        throw new Error(
          `v1.45 saggy overall delta=${r.deltaMs}, expected 0 (last returns to first pace)`
        );
      }
      if (r.middleDeltaMs !== 29_000 || r.lastDeltaMs !== -29_000) {
        throw new Error(
          `v1.45 saggy step deltas=${r.middleDeltaMs}/${r.lastDeltaMs}, expected 29000/-29000`
        );
      }
      if (r.direction !== 'saggy-middle') {
        throw new Error(`v1.45 saggy direction=${r.direction}, expected 'saggy-middle'`);
      }
    }

    // (7) Peak-middle: slow–tight–slow gap shape (inverse of saggy).
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,       showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 30_000,  showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 60_000,  showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 61_000,  showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 62_000,  showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 92_000,  showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 122_000, showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const r = pacingThirds(log);
      // gaps [30000, 30000, 1000, 1000, 30000, 30000].
      if (r.firstThird.medianGapMs !== 30_000) {
        throw new Error(`v1.45 peak first.median=${r.firstThird.medianGapMs}, expected 30000`);
      }
      if (r.middleThird.medianGapMs !== 1000) {
        throw new Error(`v1.45 peak middle.median=${r.middleThird.medianGapMs}, expected 1000`);
      }
      if (r.lastThird.medianGapMs !== 30_000) {
        throw new Error(`v1.45 peak last.median=${r.lastThird.medianGapMs}, expected 30000`);
      }
      if (r.direction !== 'peak-middle') {
        throw new Error(`v1.45 peak direction=${r.direction}, expected 'peak-middle'`);
      }
    }

    // (8) Mixed: one transition flat, the other clears tolerance.
    //     gaps [1000, 1000, 1000, 1000, 30000, 30000];
    //     first median 1000; middle median 1000 (gaps 1000,1000);
    //     last median 30000. middleDelta=0 (within tolerance),
    //     lastDelta=+29000 (clears). Should land on 'mixed' — show
    //     drifted on one side but stayed flat on the other.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4000,   showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 34_000, showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 64_000, showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const r = pacingThirds(log);
      if (r.direction !== 'mixed') {
        throw new Error(
          `v1.45 mixed direction=${r.direction}, expected 'mixed' (one flat transition, one clear)`
        );
      }
    }

    // (9) Within-tolerance medians collapse to 'even' even with non-zero
    //     deltas — overall span < tolerance shortcuts the directional check.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3100,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4200,   showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 5400,   showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 6700,   showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const r = pacingThirds(log);
      // gaps [1000,1000,1100,1100,1200,1300]; first median 1000,
      // middle median 1100, last median 1200. Span = 200 < 500 → 'even'.
      if (r.direction !== 'even') {
        throw new Error(
          `v1.45 within-span: direction=${r.direction}, expected 'even' (max-min 200 < 500)`
        );
      }
    }

    // (10) Tolerance override flips classification — same fixture, tighter
    //      tolerance promotes within-span drift to 'decelerating'.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3100,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4200,   showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 5400,   showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 6700,   showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const r = pacingThirds(log, 50);
      // step deltas 100 and 100 both exceed tolerance 50; overall span 200
      // also exceeds 50 → bypasses 'even' branch and lands on 'decelerating'.
      if (r.direction !== 'decelerating') {
        throw new Error(
          `v1.45 tight-tolerance: direction=${r.direction}, expected 'decelerating' under tol=50`
        );
      }
    }
    // Junk tolerance falls back to default.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3100,   showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4200,   showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 5400,   showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 6700,   showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const rNan = pacingThirds(log, Number.NaN);
      const rNeg = pacingThirds(log, -50);
      if (rNan.direction !== 'even' || rNeg.direction !== 'even') {
        throw new Error(
          `v1.45 junk-tolerance: NaN→${rNan.direction}, neg→${rNeg.direction}, both should fall back to default 500 → 'even'`
        );
      }
    }

    // (11) Out-of-order persistence: shuffled entries should produce the
    //      same struct as ordered ones.
    {
      const orderedEntries = [
        { id: 'a', firedAt: 0,       showElapsed: 0, kind: 'cue', label: 'A' },
        { id: 'b', firedAt: 1000,    showElapsed: 0, kind: 'cue', label: 'B' },
        { id: 'c', firedAt: 4000,    showElapsed: 0, kind: 'cue', label: 'C' },
        { id: 'd', firedAt: 10_000,  showElapsed: 0, kind: 'cue', label: 'D' },
        { id: 'e', firedAt: 20_000,  showElapsed: 0, kind: 'cue', label: 'E' },
        { id: 'f', firedAt: 35_000,  showElapsed: 0, kind: 'cue', label: 'F' },
        { id: 'g', firedAt: 56_000,  showElapsed: 0, kind: 'cue', label: 'G' },
      ];
      const ordered: any = { entries: orderedEntries };
      const shuffled: any = { entries: [orderedEntries[3], orderedEntries[6], orderedEntries[0], orderedEntries[5], orderedEntries[1], orderedEntries[4], orderedEntries[2]] };
      const rO = pacingThirds(ordered);
      const rS = pacingThirds(shuffled);
      if (
        rO.deltaMs !== rS.deltaMs ||
        rO.middleDeltaMs !== rS.middleDeltaMs ||
        rO.lastDeltaMs !== rS.lastDeltaMs ||
        rO.direction !== rS.direction ||
        rO.firstThird.medianGapMs !== rS.firstThird.medianGapMs ||
        rO.middleThird.medianGapMs !== rS.middleThird.medianGapMs ||
        rO.lastThird.medianGapMs !== rS.lastThird.medianGapMs
      ) {
        throw new Error(
          `v1.45 out-of-order: shuffled (${rS.direction}/${rS.deltaMs}) ≠ ordered (${rO.direction}/${rO.deltaMs})`
        );
      }
    }

    // (12) Junk firedAt entries are filtered.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,           showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'x', firedAt: Number.NaN,  showElapsed: 0, kind: 'cue', label: 'JUNK' },
          { id: 'b', firedAt: 1000,        showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'y', firedAt: -500,        showElapsed: 0, kind: 'cue', label: 'NEG' },
          { id: 'c', firedAt: 4000,        showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 10_000,      showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 20_000,      showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 35_000,      showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 56_000,      showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const r = pacingThirds(log);
      if (r.count !== 6) {
        throw new Error(
          `v1.45 junk-filtered: count=${r.count}, expected 6 (junk should be filtered)`
        );
      }
      if (r.direction !== 'decelerating') {
        throw new Error(
          `v1.45 junk-filtered: direction=${r.direction}, expected 'decelerating' after filter`
        );
      }
    }

    // (13) Odd-count split — boundary gaps land in the EARLIER third.
    //      8 cues = 7 gaps; ceil(7/3) = 3, ceil(14/3) = 5 → first[0..2]
    //      (3 gaps), middle[3..4] (2 gaps), last[5..6] (2 gaps).
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4000, showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 5000, showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'G' },
          { id: 'h', firedAt: 7000, showElapsed: 0, kind: 'cue', label: 'H' },
        ],
      };
      const r = pacingThirds(log);
      if (r.count !== 7) throw new Error(`v1.45 odd-split count=${r.count}, expected 7`);
      if (r.firstThird.count !== 3) {
        throw new Error(
          `v1.45 odd-split first.count=${r.firstThird.count}, expected 3 (ceil(7/3))`
        );
      }
      if (r.middleThird.count !== 2) {
        throw new Error(
          `v1.45 odd-split middle.count=${r.middleThird.count}, expected 2 (ceil(14/3) - ceil(7/3))`
        );
      }
      if (r.lastThird.count !== 2) {
        throw new Error(
          `v1.45 odd-split last.count=${r.lastThird.count}, expected 2 (7 - ceil(14/3))`
        );
      }
    }

    // (14) Thirds vs halves divergence — the design point. A tight–slow–
    //      tight show reads 'even' on halves (each half averages opener+
    //      ballad and ballad+closer to similar medians) but 'saggy-middle'
    //      on thirds. Pin the divergence so a future refactor can't
    //      silently collapse the two metrics.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 32_000, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 62_000, showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 63_000, showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 64_000, showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const t = pacingThirds(log);
      const h = pacingHalves(log);
      if (t.direction !== 'saggy-middle') {
        throw new Error(`v1.45 divergence: thirds=${t.direction}, expected 'saggy-middle'`);
      }
      // Halves on this fixture: 6 gaps → ceil(6/2)=3 → first[0..2] gaps
      // [1000,1000,30000] median 1000; second[3..5] gaps [30000,1000,1000]
      // median 1000. delta=0 → 'even'.
      if (h.direction !== 'even') {
        throw new Error(
          `v1.45 divergence: halves=${h.direction}, expected 'even' on this saggy-middle fixture`
        );
      }
    }

    // (15) Per-gap-pool variant matches the log-driven wrapper.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 4000,   showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 20_000, showElapsed: 0, kind: 'cue', label: 'E' },
          { id: 'f', firedAt: 35_000, showElapsed: 0, kind: 'cue', label: 'F' },
          { id: 'g', firedAt: 56_000, showElapsed: 0, kind: 'cue', label: 'G' },
        ],
      };
      const fromLog = pacingThirds(log);
      const fromGaps = pacingThirdsFromGaps([1000, 3000, 6000, 10_000, 15_000, 21_000]);
      if (
        fromLog.direction !== fromGaps.direction ||
        fromLog.deltaMs !== fromGaps.deltaMs ||
        fromLog.firstThird.medianGapMs !== fromGaps.firstThird.medianGapMs ||
        fromLog.middleThird.medianGapMs !== fromGaps.middleThird.medianGapMs ||
        fromLog.lastThird.medianGapMs !== fromGaps.lastThird.medianGapMs
      ) {
        throw new Error('v1.45 from-gaps: per-pool variant must match log wrapper');
      }
    }

    // (16) fmtPacingThirdsDelta formatter — same shape as fmtPacingHalvesDelta.
    {
      if (fmtPacingThirdsDelta(null) !== '—') throw new Error('v1.45 fmt(null) wrong');
      if (fmtPacingThirdsDelta(undefined) !== '—') throw new Error('v1.45 fmt(undefined) wrong');
      if (fmtPacingThirdsDelta(Number.NaN) !== '—') throw new Error('v1.45 fmt(NaN) wrong');
      if (fmtPacingThirdsDelta(Number.POSITIVE_INFINITY) !== '—') {
        throw new Error('v1.45 fmt(+Infinity) wrong');
      }
      if (fmtPacingThirdsDelta(0) !== '0 ms') {
        throw new Error(`v1.45 fmt(0)=${fmtPacingThirdsDelta(0)}, expected '0 ms'`);
      }
      if (fmtPacingThirdsDelta(180) !== '+180 ms') {
        throw new Error(`v1.45 fmt(180)=${fmtPacingThirdsDelta(180)}, expected '+180 ms'`);
      }
      if (fmtPacingThirdsDelta(-180) !== '−180 ms') {
        throw new Error(`v1.45 fmt(-180)=${fmtPacingThirdsDelta(-180)}, expected unicode-minus`);
      }
      if (fmtPacingThirdsDelta(1500) !== '+1.50 s') {
        throw new Error(`v1.45 fmt(1500)=${fmtPacingThirdsDelta(1500)}, expected '+1.50 s'`);
      }
      if (fmtPacingThirdsDelta(-2000) !== '−2.00 s') {
        throw new Error(`v1.45 fmt(-2000)=${fmtPacingThirdsDelta(-2000)}, expected '−2.00 s'`);
      }
    }
  }
  console.log('pacing thirds (v1.45): OK');

  // ---------------------------------------------------------------------------
  // v1.46 — Monotonic pacing streaks.
  //
  // Captures the longest stretch of cues where pacing pushed in a single
  // direction without reversing — local-pattern complement to v1.41 /
  // v1.44 / v1.45 aggregate-direction metrics. A show whose gaps go
  // [5,6,7,8,9,10,11,12] reads roughly steady on aggregates but is
  // intensely directional locally; the monotonic-streak metric catches
  // that. Tests pin the helper invariants (empty / single-cue / two-cue /
  // all-flat / monotone-growing / monotone-shrinking / mixed / first-
  // occurrence tie-break), the gap-pool variant equivalence, defensive
  // filtering of junk timestamps and out-of-order persistence, and the
  // cross-surface JSON / markdown wiring contracts.
  // ---------------------------------------------------------------------------
  {
    const {
      pacingMonotonicStreaks,
      pacingMonotonicStreaksFromGaps,
      buildShowSummaryJson,
      formatShowSummaryText,
    } = await import('./showStats');

    // (1) Empty log → all zeros / nulls.
    {
      const empty: any = { entries: [] };
      const r = pacingMonotonicStreaks(empty);
      if (r.count !== 0) throw new Error(`v1.46 empty: count=${r.count}, expected 0`);
      if (r.longestIncreasingGaps !== 0) {
        throw new Error(`v1.46 empty: incGaps=${r.longestIncreasingGaps}, expected 0`);
      }
      if (r.longestIncreasingStartIndex !== null) {
        throw new Error('v1.46 empty: incStart must be null');
      }
      if (r.longestDecreasingGaps !== 0) {
        throw new Error(`v1.46 empty: decGaps=${r.longestDecreasingGaps}, expected 0`);
      }
      if (r.longestDecreasingStartIndex !== null) {
        throw new Error('v1.46 empty: decStart must be null');
      }
    }

    // (2) Marker-only log → same as empty.
    {
      const log: any = {
        entries: [
          { id: 'm1', firedAt: 1000, showElapsed: 0, kind: 'marker', label: 'Mk' },
        ],
      };
      const r = pacingMonotonicStreaks(log);
      if (r.count !== 0 || r.longestIncreasingGaps !== 0 || r.longestDecreasingGaps !== 0) {
        throw new Error('v1.46 marker-only: must collapse to empty result');
      }
    }

    // (3) Single cue → count=0, both runs 0.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0, showElapsed: 0, kind: 'cue', label: 'A' },
        ],
      };
      const r = pacingMonotonicStreaks(log);
      if (r.count !== 0) throw new Error(`v1.46 1-cue: count=${r.count}, expected 0`);
      if (r.longestIncreasingGaps !== 0 || r.longestDecreasingGaps !== 0) {
        throw new Error('v1.46 1-cue: both runs must be 0');
      }
    }

    // (4) Two cues → count=1; both runs 0 (no neighbor).
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
        ],
      };
      const r = pacingMonotonicStreaks(log);
      if (r.count !== 1) throw new Error(`v1.46 2-cue: count=${r.count}, expected 1`);
      if (r.longestIncreasingGaps !== 0 || r.longestDecreasingGaps !== 0) {
        throw new Error('v1.46 2-cue: no run of length>=2 possible');
      }
    }

    // (5) All-equal gaps → both runs 0 (strict monotonicity required).
    {
      const r = pacingMonotonicStreaksFromGaps([100, 100, 100, 100, 100]);
      if (r.count !== 5) throw new Error(`v1.46 flat: count=${r.count}, expected 5`);
      if (r.longestIncreasingGaps !== 0) {
        throw new Error(`v1.46 flat: incGaps=${r.longestIncreasingGaps}, expected 0`);
      }
      if (r.longestDecreasingGaps !== 0) {
        throw new Error(`v1.46 flat: decGaps=${r.longestDecreasingGaps}, expected 0`);
      }
      if (r.longestIncreasingStartIndex !== null || r.longestDecreasingStartIndex !== null) {
        throw new Error('v1.46 flat: both start indices must be null');
      }
    }

    // (6) Monotone-growing → entire span is one increasing run.
    {
      const r = pacingMonotonicStreaksFromGaps([1000, 2000, 3000, 4000, 5000]);
      if (r.count !== 5) throw new Error(`v1.46 monoInc: count=${r.count}`);
      if (r.longestIncreasingGaps !== 5) {
        throw new Error(`v1.46 monoInc: incGaps=${r.longestIncreasingGaps}, expected 5`);
      }
      if (r.longestIncreasingStartIndex !== 0) {
        throw new Error(`v1.46 monoInc: incStart=${r.longestIncreasingStartIndex}, expected 0`);
      }
      if (r.longestDecreasingGaps !== 0) {
        throw new Error(`v1.46 monoInc: decGaps=${r.longestDecreasingGaps}, expected 0`);
      }
    }

    // (7) Monotone-shrinking → mirror of (6).
    {
      const r = pacingMonotonicStreaksFromGaps([5000, 4000, 3000, 2000, 1000]);
      if (r.longestDecreasingGaps !== 5) {
        throw new Error(`v1.46 monoDec: decGaps=${r.longestDecreasingGaps}, expected 5`);
      }
      if (r.longestDecreasingStartIndex !== 0) {
        throw new Error(`v1.46 monoDec: decStart=${r.longestDecreasingStartIndex}, expected 0`);
      }
      if (r.longestIncreasingGaps !== 0) {
        throw new Error(`v1.46 monoDec: incGaps=${r.longestIncreasingGaps}, expected 0`);
      }
    }

    // (8) Mixed series — find longest increasing chunk:
    //     gaps [1,2,3,4,2,3] → 0:1<2 (extend), 1:2<3 (extend), 2:3<4 (extend),
    //     3:4>2 (close inc=4 at start 0, dec=1 reset), 4:2<3 (extend dec? no
    //     dec=2 from this position; back to inc=2 from index 4). Final inc
    //     best is 4 starting at 0; dec best is 2 starting at 3.
    {
      const r = pacingMonotonicStreaksFromGaps([1, 2, 3, 4, 2, 3]);
      if (r.longestIncreasingGaps !== 4) {
        throw new Error(`v1.46 mixed: incGaps=${r.longestIncreasingGaps}, expected 4`);
      }
      if (r.longestIncreasingStartIndex !== 0) {
        throw new Error(`v1.46 mixed: incStart=${r.longestIncreasingStartIndex}, expected 0`);
      }
      if (r.longestDecreasingGaps !== 2) {
        throw new Error(`v1.46 mixed: decGaps=${r.longestDecreasingGaps}, expected 2`);
      }
      if (r.longestDecreasingStartIndex !== 3) {
        throw new Error(`v1.46 mixed: decStart=${r.longestDecreasingStartIndex}, expected 3`);
      }
    }

    // (9) First-occurrence tie-break — two equal-length increasing runs;
    //     earlier wins. gaps [1,2,3, 5, 1,2,3] (drop after 3 to break first
    //     run; restart): pairs are 1<2, 2<3, 3<5 (extends inc to 4!), 5>1
    //     (close inc=4 start 0; dec=1), 1<2 (close dec; inc=2 start 4), 2<3
    //     (inc=3). So actually inc=4 starting 0, dec=1, inc=3 starting 4 —
    //     wait the >= rule: a length-3 run starting later doesn't tie a
    //     length-4 run earlier. Let me adjust to a true tie:
    //     gaps [1,2,3, 5, 1, 6, 7,8,9] makes a more complex case. Easier:
    //     test inc-only tie: [1,2,3, 1, 2,3]. pairs: 1<2 (inc=2,start0),
    //     2<3 (inc=3), 3>1 (close inc=3 start 0, reset dec from index 2 dec
    //     was 1 then dec=2 start 2, inc reset to 1 start 3), 1<2 (close
    //     dec=2 start 2; inc=2 start 3), 2<3 (inc=3 start 3). The tie-break
    //     rule says first occurrence wins on equal length: inc=3 from 0
    //     beats inc=3 from 3.
    {
      const r = pacingMonotonicStreaksFromGaps([1, 2, 3, 1, 2, 3]);
      if (r.longestIncreasingGaps !== 3) {
        throw new Error(`v1.46 tie-break: incGaps=${r.longestIncreasingGaps}, expected 3`);
      }
      if (r.longestIncreasingStartIndex !== 0) {
        throw new Error(
          `v1.46 tie-break: incStart=${r.longestIncreasingStartIndex}, expected 0 (earlier wins)`
        );
      }
    }

    // (10) Out-of-order persisted entries are sorted by firedAt before
    //      the gap walk — same defensive posture as pacingThirds.
    {
      const ordered: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'D' },
        ],
      };
      const shuffled: any = {
        entries: [
          ordered.entries[2],
          ordered.entries[0],
          ordered.entries[3],
          ordered.entries[1],
        ],
      };
      const rO = pacingMonotonicStreaks(ordered);
      const rS = pacingMonotonicStreaks(shuffled);
      if (rO.longestIncreasingGaps !== rS.longestIncreasingGaps) {
        throw new Error('v1.46 out-of-order: incGaps must match ordered');
      }
      if (rO.longestIncreasingStartIndex !== rS.longestIncreasingStartIndex) {
        throw new Error('v1.46 out-of-order: incStart must match ordered');
      }
    }

    // (11) Junk firedAt entries are filtered (NaN / non-finite / negative).
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,                       showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'x', firedAt: Number.NaN,              showElapsed: 0, kind: 'cue', label: 'X' },
          { id: 'b', firedAt: 1000,                    showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'y', firedAt: -50,                     showElapsed: 0, kind: 'cue', label: 'Y' },
          { id: 'c', firedAt: 3000,                    showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'z', firedAt: Number.POSITIVE_INFINITY, showElapsed: 0, kind: 'cue', label: 'Z' },
          { id: 'd', firedAt: 6000,                    showElapsed: 0, kind: 'cue', label: 'D' },
        ],
      };
      const r = pacingMonotonicStreaks(log);
      // After filter: 4 cues → 3 gaps [1000, 2000, 3000] all increasing.
      if (r.count !== 3) throw new Error(`v1.46 junk-filter: count=${r.count}, expected 3`);
      if (r.longestIncreasingGaps !== 3) {
        throw new Error(`v1.46 junk-filter: incGaps=${r.longestIncreasingGaps}, expected 3`);
      }
    }

    // (12) Helper-vs-gap-pool equivalence — pacingMonotonicStreaks(log) and
    //      pacingMonotonicStreaksFromGaps(gaps) on the same gap pool must
    //      produce identical structs.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 600,  showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const fromLog = pacingMonotonicStreaks(log);
      const fromGaps = pacingMonotonicStreaksFromGaps([100, 200, 300, 400]);
      if (fromLog.longestIncreasingGaps !== fromGaps.longestIncreasingGaps) {
        throw new Error('v1.46 equivalence: incGaps must match');
      }
      if (fromLog.longestIncreasingStartIndex !== fromGaps.longestIncreasingStartIndex) {
        throw new Error('v1.46 equivalence: incStart must match');
      }
      if (fromLog.longestDecreasingGaps !== fromGaps.longestDecreasingGaps) {
        throw new Error('v1.46 equivalence: decGaps must match');
      }
    }

    // (13) Cross-surface wiring — JSON always emits the field; markdown
    //      renders the section only when at least one polarity reaches 2.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const json: any = buildShowSummaryJson(log, slotNames, { now: new Date(0) });
      if (!json.pacingMonotonicStreaks) {
        throw new Error('v1.46 wiring: JSON missing pacingMonotonicStreaks');
      }
      if (json.pacingMonotonicStreaks.longestIncreasingGaps !== 4) {
        throw new Error(
          `v1.46 wiring: JSON incGaps=${json.pacingMonotonicStreaks.longestIncreasingGaps}, expected 4`
        );
      }
      if (json.pacingMonotonicStreaks.longestDecreasingGaps !== 0) {
        throw new Error('v1.46 wiring: JSON decGaps must be 0');
      }
      const md = formatShowSummaryText(log, slotNames);
      if (!md.includes('## Monotonic pacing streaks')) {
        throw new Error('v1.46 wiring: markdown must render the section header');
      }
      if (!md.includes('decel 4 gaps (5 cues)')) {
        throw new Error('v1.46 wiring: markdown must surface the decel run');
      }
    }

    // (14) Schema version unchanged — additive in v1.
    {
      const log: any = { entries: [] };
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const json: any = buildShowSummaryJson(log, slotNames, { now: new Date(0) });
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.46 schema: ${json.schema}, expected 'mixme-show-summary-v1'`);
      }
      // Empty log: field is still present with all-zero / null shape.
      if (!('pacingMonotonicStreaks' in json)) {
        throw new Error('v1.46 schema: empty log JSON must still include pacingMonotonicStreaks');
      }
      if (json.pacingMonotonicStreaks.count !== 0) {
        throw new Error('v1.46 schema: empty log streak count must be 0');
      }
    }

    // (15) Markdown suppress flag cleanly hides the section.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'D' },
        ],
      };
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const md = formatShowSummaryText(log, slotNames, { suppressPacingMonotonicStreaks: true });
      if (md.includes('## Monotonic pacing streaks')) {
        throw new Error('v1.46 suppress: section must be hidden when flag set');
      }
    }

    // (16) Markdown is suppressed silently for shows where neither
    //      polarity reaches length 2 (e.g. all flat gaps).
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 2000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 4000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      // gaps all 1000ms — no monotone run of >= 2 (strict >).
      const md = formatShowSummaryText(log, slotNames);
      if (md.includes('## Monotonic pacing streaks')) {
        throw new Error('v1.46 silence: section must hide on all-flat shows');
      }
    }
  }
  console.log('pacing monotonic streaks (v1.46): OK');

  // ---------------------------------------------------------------------------
  // v1.47 — Stage layout HTML export
  //
  // The Stage tab grew a "Print" button that opens a print-ready HTML
  // document in a new window. The exporter is pure (lives in
  // core/stageLayout.ts) so we pin its contract here:
  //
  //   - shape:      well-formed self-contained doc (DOCTYPE + <html> +
  //                 <head><style>...</style></head> + <body>)
  //   - escaping:   user-supplied names are HTML-escaped in BOTH the body
  //                 and the <title>; quotes inside attribute strings stay
  //                 double-encoded
  //   - title:      defaults to "Stage Layout"; an empty string suppresses
  //                 the on-page <h1> but still populates <title>
  //   - summary:    "N channels • M live (• K unclassified)?" matches the
  //                 text exporter's body
  //   - activeOnly: drops muted + floored entries, prunes empty sections,
  //                 recomputes counts
  //   - dB cells:   "MUTE" for muted entries, "-inf dB" for floored faders
  //   - empty:      no <section> nodes; an explicit "No channels" sentinel
  //   - determinism: same input always yields the same output
  // ---------------------------------------------------------------------------
  {
    const {
      buildStageLayout,
      formatStageLayoutHtml,
    } = await import('./stageLayout');

    function mkCh(idx: number, name: string, on = true, fader = 0.75) {
      return {
        index: idx,
        config: { name, color: 'OFF', icon: 1, source: idx },
        mix: { on, fader, pan: 0, mono: false, mlevel: 0, sends: [] },
        grp: { dca: '00000000', mute: '000000' },
      } as unknown as import('../types/scene').Channel;
    }

    const synthChannels = [
      mkCh(1, 'Kick'),
      mkCh(2, 'Snare Top'),
      mkCh(3, 'Bass DI', true, 0.5),     // -10 dB
      mkCh(4, 'Lead Vox'),
      mkCh(5, 'BGV 1', false, 0.75),     // muted
      mkCh(6, 'BGV <bobby> "tour"'),     // HTML escape stress: <, >, ", '
      mkCh(7, '', true, 0),              // floored + unnamed → unknown
    ];
    const layout = buildStageLayout(synthChannels);

    // (1) Default — well-formed envelope, default title, summary line.
    {
      const html = formatStageLayoutHtml(layout);
      if (!html.startsWith('<!DOCTYPE html>')) {
        throw new Error(`v1.47 HTML must start with DOCTYPE: ${html.slice(0, 40)}`);
      }
      if (!html.includes('<html lang="en">')) {
        throw new Error('v1.47 HTML missing root <html lang="en">');
      }
      if (!html.includes('<head>') || !html.includes('</head>')) {
        throw new Error('v1.47 HTML missing <head>');
      }
      if (!html.includes('<style>') || !html.includes('</style>')) {
        throw new Error('v1.47 HTML missing inline <style>');
      }
      if (!html.includes('<title>Stage Layout</title>')) {
        throw new Error('v1.47 HTML default <title> not applied');
      }
      if (!html.includes('<h1>Stage Layout</h1>')) {
        throw new Error('v1.47 HTML default <h1> not applied');
      }
      if (!html.includes('7 channels • 5 live • 1 unclassified')) {
        throw new Error(`v1.47 HTML summary line wrong: ${html}`);
      }
      // Trailing newline, mirroring text/CSV convention.
      if (!html.endsWith('\n')) {
        throw new Error('v1.47 HTML must end with newline');
      }
      // Tag balance — exactly one <html>, one <body>, paired closings.
      const opens = (html.match(/<html\b/g) ?? []).length;
      const closes = (html.match(/<\/html>/g) ?? []).length;
      if (opens !== 1 || closes !== 1) {
        throw new Error(`v1.47 HTML tag balance off: open=${opens}, close=${closes}`);
      }
    }

    // (2) Custom title flows into both <title> and <h1>; empty title
    //     suppresses the <h1> but keeps a non-empty <title> so the
    //     browser tab never reads "untitled".
    {
      const titled = formatStageLayoutHtml(layout, { title: 'Saturday — Main' });
      if (!titled.includes('<title>Saturday — Main</title>')) {
        throw new Error('v1.47 HTML custom <title> not applied');
      }
      if (!titled.includes('<h1>Saturday — Main</h1>')) {
        throw new Error('v1.47 HTML custom <h1> not applied');
      }
      const untitled = formatStageLayoutHtml(layout, { title: '' });
      if (untitled.includes('<h1>')) {
        throw new Error('v1.47 HTML empty title should suppress the <h1>');
      }
      // Browser-tab title falls back to the generic label even when the
      // on-page heading is suppressed.
      if (!untitled.includes('<title>Stage Layout</title>')) {
        throw new Error('v1.47 HTML empty-title fallback <title> missing');
      }
    }

    // (3) HTML escape — special chars in scribble names become entities,
    //     never raw markup that could break or escape the document.
    {
      const html = formatStageLayoutHtml(layout);
      // Raw "<bobby>" must NOT appear — it would close out of the cell.
      if (html.includes('<bobby>')) {
        throw new Error('v1.47 HTML failed to escape angle brackets in name');
      }
      if (!html.includes('&lt;bobby&gt;')) {
        throw new Error('v1.47 HTML missing escaped &lt;bobby&gt;');
      }
      // Raw double-quote inside an attribute would also be a problem; the
      // name lands in a <td>, but the encoded form should still be present.
      if (!html.includes('&quot;tour&quot;')) {
        throw new Error('v1.47 HTML missing escaped &quot;tour&quot;');
      }
    }

    // (4) Muted + floored entries surface the right level cell.
    {
      const html = formatStageLayoutHtml(layout);
      // The MUTE cell is rendered as <td class="lvl muted">MUTE</td>
      if (!/<td class="lvl muted">MUTE<\/td>/.test(html)) {
        throw new Error('v1.47 HTML missing MUTE cell for ch 5');
      }
      // The floored fader on ch 7 produces "-inf dB" inside a level cell.
      if (!html.includes('-inf dB')) {
        throw new Error('v1.47 HTML missing -inf dB sentinel');
      }
    }

    // (5) activeOnly drops muted + floored entries AND prunes empty
    //     sections, so the unknown bucket vanishes when its only member
    //     was the floored channel.
    {
      const html = formatStageLayoutHtml(layout, { activeOnly: true });
      if (html.includes('BGV 1')) {
        throw new Error('v1.47 HTML activeOnly should hide muted ch 5');
      }
      if (html.includes('MUTE')) {
        throw new Error('v1.47 HTML activeOnly should not surface MUTE rows');
      }
      if (html.includes('Other / Unassigned')) {
        throw new Error('v1.47 HTML activeOnly should prune empty unknown section');
      }
      // Summary line reflects filtered counts (5 channels, 5 live, 0 unclassified).
      if (!html.includes('5 channels • 5 live')) {
        throw new Error(`v1.47 HTML activeOnly summary wrong: ${html}`);
      }
      if (html.includes('unclassified')) {
        throw new Error('v1.47 HTML activeOnly summary should drop unclassified clause');
      }
    }

    // (6) Empty layout — no <section> elements; explicit "No channels" sentinel.
    {
      const empty = buildStageLayout([]);
      const html = formatStageLayoutHtml(empty);
      if (/<section\b/.test(html)) {
        throw new Error('v1.47 HTML empty layout should emit zero <section>s');
      }
      if (!html.includes('No channels to display')) {
        throw new Error('v1.47 HTML empty layout must render explicit sentinel');
      }
      if (!html.includes('0 channels • 0 live')) {
        throw new Error('v1.47 HTML empty layout must render zero-summary line');
      }
    }

    // (7) Determinism — same input produces the same string.
    {
      const a = formatStageLayoutHtml(layout, { title: 'Determinism' });
      const b = formatStageLayoutHtml(layout, { title: 'Determinism' });
      if (a !== b) throw new Error('v1.47 HTML export is not deterministic');
    }
  }
  console.log('stage layout HTML export (v1.47): OK');

  // ---------------------------------------------------------------------------
  // v1.48 — Per-section monotonic pacing streaks.
  //
  // Section-level analog of v1.46's global metric — every row of Show
  // Summary's "By section" table now also carries a
  // `pacingMonotonicStreaks` struct (longest strictly-increasing /
  // decreasing run of intra-section gaps) alongside the existing
  // pacingTrend (v1.42) / pacingHalves (v1.45) direction columns. Where
  // those aggregate metrics tell the section's *average* direction, the
  // streaks tell the longest *unbroken* push in either direction. The
  // metrics intentionally disagree on sections with non-linear pacing —
  // a section that climbed cleanly then dropped cleanly reads roughly
  // steady on aggregates but locally directional here.
  //
  // Tests pin: helper-direct-vs-section-derived equivalence, single-/
  // two-fire degenerate cases, cross-section gap-pool isolation, JSON
  // wiring (always present + correct streak values), CSV header tail
  // and column count (21 columns), CSV cell behavior on multiple
  // section shapes, and markdown bullet token rendering / suppression.
  // ---------------------------------------------------------------------------
  {
    const {
      sectionStats,
      pacingMonotonicStreaksFromGaps,
      buildShowSummaryJson,
      formatShowSummaryText,
      formatSectionStatsCsv,
    } = await import('./showStats');

    // (1) Single-fire section → all-zero / null shape (no gaps to walk).
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0, showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats(log);
      if (sections.length !== 1) {
        throw new Error(`v1.48 1-fire: expected 1 section, got ${sections.length}`);
      }
      const s = sections[0].pacingMonotonicStreaks;
      if (s.count !== 0) {
        throw new Error(`v1.48 1-fire: count=${s.count}, expected 0`);
      }
      if (s.longestIncreasingGaps !== 0 || s.longestDecreasingGaps !== 0) {
        throw new Error('v1.48 1-fire: both runs must be 0');
      }
      if (s.longestIncreasingStartIndex !== null || s.longestDecreasingStartIndex !== null) {
        throw new Error('v1.48 1-fire: both start indices must be null');
      }
    }

    // (2) Two-fire section → count=1, both runs 0 (no neighbor for
    //     pairwise comparison; same as the global v1.46 contract).
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'VOX' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats(log);
      const s = sections[0].pacingMonotonicStreaks;
      if (s.count !== 1) {
        throw new Error(`v1.48 2-fire: count=${s.count}, expected 1`);
      }
      if (s.longestIncreasingGaps !== 0 || s.longestDecreasingGaps !== 0) {
        throw new Error('v1.48 2-fire: no run of length>=2 possible');
      }
    }

    // (3) Multi-fire monotone-growing section → entire run is one
    //     increasing streak; helper-vs-gap-pool equivalence (the same
    //     numbers come out of pacingMonotonicStreaksFromGaps([100, 200,
    //     300, 400]) as out of sectionStats on a 5-fire section with
    //     those gaps).
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'VOX' },
          { id: 'b', firedAt: 100,  showElapsed: 0, kind: 'cue', label: 'B', cueCategory: 'VOX' },
          { id: 'c', firedAt: 300,  showElapsed: 0, kind: 'cue', label: 'C', cueCategory: 'VOX' },
          { id: 'd', firedAt: 600,  showElapsed: 0, kind: 'cue', label: 'D', cueCategory: 'VOX' },
          { id: 'e', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'E', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats(log);
      const s = sections[0].pacingMonotonicStreaks;
      const expected = pacingMonotonicStreaksFromGaps([100, 200, 300, 400]);
      if (s.longestIncreasingGaps !== expected.longestIncreasingGaps) {
        throw new Error(
          `v1.48 equiv: section incGaps=${s.longestIncreasingGaps}, expected ${expected.longestIncreasingGaps}`
        );
      }
      if (s.longestIncreasingStartIndex !== expected.longestIncreasingStartIndex) {
        throw new Error('v1.48 equiv: incStart must match helper');
      }
      if (s.longestDecreasingGaps !== expected.longestDecreasingGaps) {
        throw new Error('v1.48 equiv: decGaps must match helper');
      }
      if (s.count !== 4) {
        throw new Error(`v1.48 equiv: count=${s.count}, expected 4`);
      }
    }

    // (4) Cross-section traffic isolation — a BAND cue between two VOX
    //     cues must NOT pollute VOX's monotone walk. Mirrors the v1.16 /
    //     v1.28 / v1.29 / v1.33 / v1.37 / v1.40 / v1.42 / v1.45
    //     invariants for the other gap fields.
    {
      const log: any = {
        entries: [
          { id: 'v1', firedAt: 0,     showElapsed: 0, kind: 'cue', label: 'V1', cueCategory: 'VOX' },
          { id: 'b1', firedAt: 50,    showElapsed: 0, kind: 'cue', label: 'B1', cueCategory: 'BAND' },
          { id: 'v2', firedAt: 100,   showElapsed: 0, kind: 'cue', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 300,   showElapsed: 0, kind: 'cue', label: 'V3', cueCategory: 'VOX' },
          { id: 'v4', firedAt: 600,   showElapsed: 0, kind: 'cue', label: 'V4', cueCategory: 'VOX' },
          { id: 'v5', firedAt: 1000,  showElapsed: 0, kind: 'cue', label: 'V5', cueCategory: 'VOX' },
        ],
      };
      const sections = sectionStats(log);
      const vox = sections.find((s: any) => s.name === 'VOX');
      if (!vox) throw new Error('v1.48 isolation: VOX section missing');
      // VOX gap pool, intra-section: V1→V2 (100), V2→V3 (200), V3→V4
      // (300), V4→V5 (400). Strictly increasing — the BAND cue at 50ms
      // must NOT split the VOX gaps.
      if (vox.pacingMonotonicStreaks.count !== 4) {
        throw new Error(
          `v1.48 isolation: VOX count=${vox.pacingMonotonicStreaks.count}, expected 4`
        );
      }
      if (vox.pacingMonotonicStreaks.longestIncreasingGaps !== 4) {
        throw new Error(
          `v1.48 isolation: VOX incGaps=${vox.pacingMonotonicStreaks.longestIncreasingGaps}, expected 4`
        );
      }
    }

    // (5) JSON wiring — sections[].pacingMonotonicStreaks always present
    //     (additive in v1 schema) with shape mirroring the global v1.46
    //     row.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'VOX' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B', cueCategory: 'VOX' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'C', cueCategory: 'VOX' },
          { id: 'd', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'D', cueCategory: 'VOX' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E', cueCategory: 'BAND' },
          { id: 'f', firedAt: 12_000, showElapsed: 0, kind: 'cue', label: 'F', cueCategory: 'BAND' },
        ],
      };
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const json: any = buildShowSummaryJson(log, slotNames, { now: new Date(0) });
      if (!Array.isArray(json.sections) || json.sections.length !== 2) {
        throw new Error(`v1.48 JSON: sections shape wrong (length=${json.sections.length})`);
      }
      const vox = json.sections.find((s: any) => s.name === 'VOX');
      if (!vox || !vox.pacingMonotonicStreaks) {
        throw new Error('v1.48 JSON: VOX section missing pacingMonotonicStreaks');
      }
      if (vox.pacingMonotonicStreaks.longestIncreasingGaps !== 3) {
        throw new Error(
          `v1.48 JSON: VOX incGaps=${vox.pacingMonotonicStreaks.longestIncreasingGaps}, expected 3`
        );
      }
      if (vox.pacingMonotonicStreaks.longestDecreasingGaps !== 0) {
        throw new Error('v1.48 JSON: VOX decGaps must be 0 on monotone-growing fixture');
      }
      // BAND has only 1 gap (2 cues) → count=1, both runs 0.
      const band = json.sections.find((s: any) => s.name === 'BAND');
      if (!band || !band.pacingMonotonicStreaks) {
        throw new Error('v1.48 JSON: BAND section missing pacingMonotonicStreaks');
      }
      if (band.pacingMonotonicStreaks.count !== 1) {
        throw new Error(
          `v1.48 JSON: BAND count=${band.pacingMonotonicStreaks.count}, expected 1`
        );
      }
      if (band.pacingMonotonicStreaks.longestIncreasingGaps !== 0) {
        throw new Error('v1.48 JSON: BAND incGaps must be 0 (only 1 gap)');
      }
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.48 schema: got ${json.schema}, expected mixme-show-summary-v1`);
      }
    }

    // (6) CSV header tail + column count — append-only contract: the
    //     header has exactly 21 columns AS OF v1.48 ending in
    //     pacingStreaksLongestDecreasingGaps; v1.49 then appended 2 more
    //     (pacingThirdsDirection + pacingThirdsDeltaMs) → 23 total. We
    //     pin the v1.48 columns at the same 0-based positions they had
    //     when v1.48 shipped (col 20 / col 21) so older readers indexing
    //     by name through col 21 keep working — the contract is "the v1.48
    //     columns are at fixed positions 20 + 21", not "the header has
    //     exactly 21 columns forever". Older v1.45 readers still ignore
    //     the four new trailing cells cleanly.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'VOX' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B', cueCategory: 'VOX' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'C', cueCategory: 'VOX' },
          { id: 'd', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'D', cueCategory: 'VOX' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E', cueCategory: 'BAND' },
          { id: 'f', firedAt: 12_000, showElapsed: 0, kind: 'cue', label: 'F', cueCategory: 'BAND' },
        ],
      };
      const csv = formatSectionStatsCsv(log);
      const lines = csv.split('\n').filter((l) => l.length > 0);
      const headerCols = lines[0].split(',');
      // Column-count assertion is bumped on each subsequent additive
      // version (v1.49 → 23). The v1.48 invariant we still pin below is
      // "the v1.48 columns are at fixed positions 20 + 21" — that's the
      // append-only contract for downstream readers indexing by name.
      // Bumped to 25 in v1.50 (additive append of pacingInflectionPeakCount
      // + pacingInflectionValleyCount). Bumped to 27 in v1.52 (additive
      // append of pacingOscillationDirection + pacingOscillationRate).
      // Bumped to 29 in v1.54 (additive append of
      // pacingAutocorrelationDirection + pacingAutocorrelationR). The
      // v1.48 invariant we still pin below is "the v1.48 columns are at
      // fixed positions 20 + 21" — that's the append-only contract for
      // downstream readers indexing by name.
      if (headerCols.length !== 29) {
        throw new Error(`v1.48 CSV header: ${headerCols.length} cols, expected 29`);
      }
      if (headerCols[19] !== 'pacingStreaksLongestIncreasingGaps') {
        throw new Error(
          `v1.48 CSV header: col 20 is ${headerCols[19]}, expected pacingStreaksLongestIncreasingGaps`
        );
      }
      if (headerCols[20] !== 'pacingStreaksLongestDecreasingGaps') {
        throw new Error(
          `v1.48 CSV header: col 21 is ${headerCols[20]}, expected pacingStreaksLongestDecreasingGaps`
        );
      }
      // VOX row: incGaps=3, decGaps=0.
      const voxRow = lines.find((l) => l.includes(',VOX,'));
      if (!voxRow) throw new Error('v1.48 CSV: missing VOX row');
      const voxCells = voxRow.split(',');
      if (voxCells[19] !== '3') {
        throw new Error(`v1.48 CSV VOX: col 20 = ${voxCells[19]}, expected 3`);
      }
      if (voxCells[20] !== '0') {
        throw new Error(`v1.48 CSV VOX: col 21 = ${voxCells[20]}, expected 0`);
      }
      // BAND row: 1 gap → both 0 (no run of length 2 possible).
      const bandRow = lines.find((l) => l.includes(',BAND,'));
      if (!bandRow) throw new Error('v1.48 CSV: missing BAND row');
      const bandCells = bandRow.split(',');
      if (bandCells[19] !== '0' || bandCells[20] !== '0') {
        throw new Error(
          `v1.48 CSV BAND: streak cells = ${bandCells[19]}/${bandCells[20]}, expected 0/0`
        );
      }
      // Every row has exactly 29 columns (the v1.48 row alignment
      // contract — bumped to 23 by the v1.49 additive append, to 25 by the
      // v1.50 additive append, to 27 by the v1.52 additive append, and to
      // 29 by the v1.54 additive append) — RFC-4180 quoting hasn't
      // slipped a comma into a section name.
      for (let i = 1; i < lines.length; i++) {
        const cells = lines[i].split(',');
        if (cells.length !== 29) {
          throw new Error(`v1.48 CSV row ${i}: ${cells.length} cols, expected 29`);
        }
      }
    }

    // (7) Markdown bullet token — rendered when at least one polarity
    //     reaches length >= 2; suppressed silently otherwise (mirroring
    //     the v1.42 trend / v1.45 halves segment suppression).
    {
      // VOX has 4 monotone-growing gaps (incStreak=4); BAND has 1 gap
      // (no streak). Markdown should surface "streak 4↑/0↓" on the VOX
      // bullet and omit the streak token from the BAND bullet.
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'VOX' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B', cueCategory: 'VOX' },
          { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'C', cueCategory: 'VOX' },
          { id: 'd', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'D', cueCategory: 'VOX' },
          { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E', cueCategory: 'VOX' },
          { id: 'f', firedAt: 11_000, showElapsed: 0, kind: 'cue', label: 'F', cueCategory: 'BAND' },
          { id: 'g', firedAt: 12_500, showElapsed: 0, kind: 'cue', label: 'G', cueCategory: 'BAND' },
        ],
      };
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const md = formatShowSummaryText(log, slotNames);
      // The "By section" table emits one bullet per section. Find the
      // VOX bullet line.
      const lines = md.split('\n');
      const voxBullet = lines.find((l) => l.startsWith('• VOX ·'));
      if (!voxBullet) {
        throw new Error('v1.48 markdown: VOX bullet missing from By section');
      }
      if (!voxBullet.includes('streak 4↑/0↓')) {
        throw new Error(
          `v1.48 markdown: VOX bullet missing streak token, got: ${voxBullet}`
        );
      }
      const bandBullet = lines.find((l) => l.startsWith('• BAND ·'));
      if (!bandBullet) {
        throw new Error('v1.48 markdown: BAND bullet missing from By section');
      }
      if (bandBullet.includes('streak ')) {
        throw new Error(
          `v1.48 markdown: BAND bullet should suppress streak token (1 gap, no streak), got: ${bandBullet}`
        );
      }
    }

    // (8) Markdown silent suppression on all-flat sections — strict
    //     monotonicity required, so [1000, 1000, 1000] gaps produce
    //     incGaps=0/decGaps=0 and the markdown token is omitted.
    {
      const log: any = {
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'VOX' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B', cueCategory: 'VOX' },
          { id: 'c', firedAt: 2000, showElapsed: 0, kind: 'cue', label: 'C', cueCategory: 'VOX' },
          { id: 'd', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'D', cueCategory: 'VOX' },
          { id: 'e', firedAt: 4000, showElapsed: 0, kind: 'cue', label: 'E', cueCategory: 'BAND' },
          { id: 'f', firedAt: 5000, showElapsed: 0, kind: 'cue', label: 'F', cueCategory: 'BAND' },
          { id: 'g', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'G', cueCategory: 'BAND' },
        ],
      };
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const md = formatShowSummaryText(log, slotNames);
      // Both sections have identical 1000ms gaps — strict monotonicity
      // requires inequality, so neither produces a streak >= 2. The
      // bullet must omit the streak token.
      const lines = md.split('\n');
      const voxBullet = lines.find((l) => l.startsWith('• VOX ·'));
      if (voxBullet && voxBullet.includes('streak ')) {
        throw new Error(
          `v1.48 markdown silence: flat-gap VOX should suppress streak token, got: ${voxBullet}`
        );
      }
    }

    // (9) Empty-log JSON shape — schema is additive; no per-section
    //     rows, but the field-existence contract still holds (the field
    //     is on the SectionStat type and must be present on any row that
    //     does exist).
    {
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const empty: any = { entries: [] };
      const json: any = buildShowSummaryJson(empty, slotNames, { now: new Date(0) });
      if (!Array.isArray(json.sections) || json.sections.length !== 0) {
        throw new Error('v1.48 empty: sections must be an empty array');
      }
      // Schema unchanged across additive change.
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.48 empty: schema=${json.schema}, expected mixme-show-summary-v1`);
      }
    }
  }
  console.log('per-section monotonic streaks (v1.48): OK');

  // -------------------------------------------------------------------------
  // v1.50 — Pacing inflection points.
  //
  // Smoke-pin a handful of high-level invariants that aren't already
  // covered in the dedicated _v150check.ts verifier. We keep this
  // intentionally light here (the deep coverage lives in the standalone
  // v1.50 check), but the smoke harness exercises the wiring on a
  // realistic multi-section log so a regression in the rolling test
  // surface gets caught on the daily smoke run too.
  // -------------------------------------------------------------------------
  {
    const { pacingInflections, pacingInflectionsFromGaps, sectionStats,
      buildShowSummaryJson, formatSectionStatsCsv, formatShowSummaryText } =
      await import('./showStats');

    // (1) Pure helper math: alternating fixture matches the verifier.
    {
      const r = pacingInflectionsFromGaps([1000, 5000, 1000, 5000, 1000]);
      if (r.peakCount !== 2 || r.valleyCount !== 1 || r.inflectionCount !== 3) {
        throw new Error(
          `v1.50 helper: alt fixture got peaks=${r.peakCount} valleys=${r.valleyCount}, expected 2/1`
        );
      }
    }

    // (2) Strict-comparison rule: equality kills the inflection.
    {
      const r = pacingInflectionsFromGaps([1000, 5000, 5000, 1000]);
      if (r.peakCount !== 0 || r.valleyCount !== 0) {
        throw new Error('v1.50 strict: plateau fixture must have zero counts');
      }
    }

    // (3) Wrapper: out-of-order persisted entries get sorted.
    {
      const log: any = {
        cap: 100,
        entries: [
          { id: 'c', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'd', firedAt: 7000, showElapsed: 0, kind: 'cue', label: 'D' },
        ],
      };
      const r = pacingInflections(log);
      // Sorted gaps: [1000, 5000, 1000] → 1 peak at index 1.
      if (r.peakCount !== 1 || r.valleyCount !== 0) {
        throw new Error(
          `v1.50 wrapper: out-of-order sort failed (got peaks=${r.peakCount}, valleys=${r.valleyCount})`
        );
      }
    }

    // (4) Per-section: cross-section traffic exclusion.
    {
      const log: any = {
        cap: 100,
        entries: [
          { id: 'v1', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'V1', cueCategory: 'VOX' },
          { id: 'v2', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'V2', cueCategory: 'VOX' },
          { id: 'v3', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'V3', cueCategory: 'VOX' },
          { id: 'v4', firedAt: 7000, showElapsed: 0, kind: 'cue', label: 'V4', cueCategory: 'VOX' },
          // BAND cue between VOX cues — must NOT pollute VOX gap pool.
          { id: 'b1', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'B1', cueCategory: 'BAND' },
        ],
      };
      const sections = sectionStats(log);
      const vox = sections.find((s) => s.name === 'VOX')!;
      if (vox.pacingInflections.peakCount !== 1) {
        throw new Error(
          `v1.50 cross-section: VOX peakCount=${vox.pacingInflections.peakCount}, expected 1`
        );
      }
    }

    // (5) JSON document root + per-section field both present.
    {
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const log: any = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'VOX' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B', cueCategory: 'VOX' },
          { id: 'c', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'C', cueCategory: 'VOX' },
          { id: 'd', firedAt: 7000, showElapsed: 0, kind: 'cue', label: 'D', cueCategory: 'VOX' },
        ],
      };
      const json: any = buildShowSummaryJson(log, slotNames, { now: new Date(0) });
      if (!json.pacingInflections) {
        throw new Error('v1.50 JSON: document-root pacingInflections missing');
      }
      if (json.pacingInflections.peakCount !== 1) {
        throw new Error(
          `v1.50 JSON: root peakCount=${json.pacingInflections.peakCount}, expected 1`
        );
      }
      if (!json.sections[0].pacingInflections) {
        throw new Error('v1.50 JSON: per-section pacingInflections missing');
      }
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.50 JSON schema: got ${json.schema}, expected mixme-show-summary-v1`);
      }
    }

    // (6) CSV header carries the v1.50 columns. The append-only contract
    //     fixes the v1.50 columns at positions 24 + 25 (1-based: cols 24
    //     and 25), so we pin those exact positions rather than the tail —
    //     v1.52 appended two more columns after, and any future additive
    //     version will keep doing the same.
    {
      const log: any = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'VOX' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B', cueCategory: 'VOX' },
          { id: 'c', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'C', cueCategory: 'VOX' },
          { id: 'd', firedAt: 7000, showElapsed: 0, kind: 'cue', label: 'D', cueCategory: 'VOX' },
        ],
      };
      const csv = formatSectionStatsCsv(log);
      const header = csv.split('\n')[0];
      const cols = header.split(',');
      if (cols[23] !== 'pacingInflectionPeakCount') {
        throw new Error(
          `v1.50 CSV: col 24 = ${cols[23]}, expected pacingInflectionPeakCount (header=${header})`,
        );
      }
      if (cols[24] !== 'pacingInflectionValleyCount') {
        throw new Error(
          `v1.50 CSV: col 25 = ${cols[24]}, expected pacingInflectionValleyCount (header=${header})`,
        );
      }
    }

    // (7) Markdown headline emit — present when inflectionCount >= 1,
    //     suppressed on monotone fixtures.
    {
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const altLog: any = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 7000, showElapsed: 0, kind: 'cue', label: 'D' },
        ],
      };
      const md = formatShowSummaryText(altLog, slotNames);
      if (!md.includes('## Pacing inflections')) {
        throw new Error('v1.50 markdown: alt fixture must surface "## Pacing inflections"');
      }

      const monoLog: any = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,     showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000,  showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 3000,  showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 6000,  showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 10000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const monoMd = formatShowSummaryText(monoLog, slotNames);
      if (monoMd.includes('## Pacing inflections')) {
        throw new Error('v1.50 markdown: monotone fixture must suppress the section');
      }
    }
  }
  console.log('pacing inflection points (v1.50): OK');

  // -------------------------------------------------------------------------
  // v1.51 — Pacing oscillation index (normalized inflection rate).
  //
  // Smoke-pin the helper math, the JSON document-root field, and the
  // markdown emit. Pure-helper invariants come first (monotone / mixed /
  // oscillatory bucket boundaries), then cross-surface wiring contracts.
  // -------------------------------------------------------------------------
  {
    const {
      pacingOscillationIndex,
      pacingOscillationIndexFromInflections,
      pacingInflectionsFromGaps,
      buildShowSummaryJson,
      formatShowSummaryText,
      fmtOscillationRate,
      PACING_OSCILLATION_MONOTONE_RATE,
      PACING_OSCILLATION_OSCILLATORY_RATE,
    } = await import('./showStats');

    // (1) Constants pin: the documented thresholds are the actual gates.
    if (PACING_OSCILLATION_MONOTONE_RATE !== 0.2) {
      throw new Error(
        `v1.51 const: PACING_OSCILLATION_MONOTONE_RATE=${PACING_OSCILLATION_MONOTONE_RATE}, expected 0.2`
      );
    }
    if (PACING_OSCILLATION_OSCILLATORY_RATE !== 0.7) {
      throw new Error(
        `v1.51 const: PACING_OSCILLATION_OSCILLATORY_RATE=${PACING_OSCILLATION_OSCILLATORY_RATE}, expected 0.7`
      );
    }

    // (2) Empty / too-short gap pools collapse to insufficient.
    {
      const r0 = pacingOscillationIndexFromInflections(
        pacingInflectionsFromGaps([])
      );
      if (r0.direction !== 'insufficient' || r0.rate !== null || r0.maxPossibleInflections !== 0) {
        throw new Error(
          `v1.51 empty: direction=${r0.direction} rate=${r0.rate} max=${r0.maxPossibleInflections}, expected insufficient/null/0`
        );
      }
      const r1 = pacingOscillationIndexFromInflections(
        pacingInflectionsFromGaps([100])
      );
      if (r1.direction !== 'insufficient' || r1.rate !== null) {
        throw new Error(`v1.51 1-gap: not insufficient (got ${r1.direction})`);
      }
      const r2 = pacingOscillationIndexFromInflections(
        pacingInflectionsFromGaps([100, 200])
      );
      if (r2.direction !== 'insufficient' || r2.rate !== null) {
        throw new Error(`v1.51 2-gap: not insufficient (got ${r2.direction})`);
      }
    }

    // (3) Max-possible-inflections math: max(0, count - 2). Every
    //     interior position can simultaneously be a strict extremum when
    //     the gap series fully alternates.
    //   3 gaps → 1 max; 4 gaps → 2; 5 gaps → 3; 6 gaps → 4; 7 gaps → 5
    const maxCases: Array<[number, number]> = [
      [3, 1], [4, 2], [5, 3], [6, 4], [7, 5], [10, 8], [11, 9], [13, 11],
    ];
    for (const [count, expected] of maxCases) {
      const gaps = new Array(count).fill(100);
      const r = pacingOscillationIndexFromInflections(
        pacingInflectionsFromGaps(gaps)
      );
      if (r.maxPossibleInflections !== expected) {
        throw new Error(
          `v1.51 max math: count=${count} got max=${r.maxPossibleInflections}, expected ${expected}`
        );
      }
    }

    // (4) Monotone fixture (no inflections at all) → rate=0, monotone.
    {
      const r = pacingOscillationIndexFromInflections(
        pacingInflectionsFromGaps([100, 200, 300, 400, 500])
      );
      if (r.rate !== 0 || r.direction !== 'monotone') {
        throw new Error(
          `v1.51 monotone: rate=${r.rate} dir=${r.direction}, expected 0/monotone`
        );
      }
      if (r.meanGapsBetweenInflections !== null) {
        throw new Error(
          `v1.51 monotone: mean=${r.meanGapsBetweenInflections}, expected null`
        );
      }
    }

    // (5) Maximally-oscillatory fixture (alternating) → rate=1, oscillatory.
    //     [1,9,1,9,1] (n=5): gap[1]=9 (peak), gap[2]=1 (valley), gap[3]=9 (peak)
    //     = 3 inflections; max = n-2 = 3; rate = 1.0 → oscillatory.
    {
      const r = pacingOscillationIndexFromInflections(
        pacingInflectionsFromGaps([1, 9, 1, 9, 1])
      );
      if (r.inflectionCount !== 3) {
        throw new Error(
          `v1.51 oscillation fixture: inflectionCount=${r.inflectionCount}, expected 3`
        );
      }
      if (r.maxPossibleInflections !== 3) {
        throw new Error(
          `v1.51 oscillatory max: got ${r.maxPossibleInflections}, expected 3 (n-2 for n=5)`
        );
      }
      if (r.rate === null || Math.abs(r.rate - 1.0) > 1e-9) {
        throw new Error(
          `v1.51 oscillatory: rate=${r.rate}, expected 1.0`
        );
      }
      if (r.direction !== 'oscillatory') {
        throw new Error(
          `v1.51 oscillatory: direction=${r.direction}, expected oscillatory`
        );
      }
    }

    // (6) Mixed fixture: 5 gaps, 2 inflections → rate ≈ 0.667 → mixed.
    //     [100, 500, 100, 200, 300]:
    //     gap[1]=500: 100<500>100 → peak.
    //     gap[2]=100: 500>100<200 → valley.
    //     gap[3]=200: 100<200<300 → neither.
    //     total = 2 inflections, max = 3, rate ≈ 0.667 → mixed.
    {
      const r = pacingOscillationIndexFromInflections(
        pacingInflectionsFromGaps([100, 500, 100, 200, 300])
      );
      if (r.inflectionCount !== 2) {
        throw new Error(
          `v1.51 mixed inflections: got ${r.inflectionCount}, expected 2`
        );
      }
      if (r.direction !== 'mixed') {
        throw new Error(
          `v1.51 mixed: direction=${r.direction} (rate=${r.rate}), expected mixed`
        );
      }
    }

    // (7) Mean-gaps-between-inflections math: count / inflectionCount.
    {
      // 6 gaps with 2 inflections → mean = 3.0
      // [100, 500, 100, 100, 500, 100] gaps:
      // gap[1]=500: 100<500>100 → peak
      // gap[2]=100: 500>100=100 → equality kills it (not valley)
      // gap[3]=100: 100=100<500 → equality kills it
      // gap[4]=500: 100<500>100 → peak
      // total = 2 inflections, count = 6, mean = 3.0
      const r = pacingOscillationIndexFromInflections(
        pacingInflectionsFromGaps([100, 500, 100, 100, 500, 100])
      );
      if (r.inflectionCount !== 2) {
        throw new Error(
          `v1.51 mean fixture: inflectionCount=${r.inflectionCount}, expected 2`
        );
      }
      if (r.meanGapsBetweenInflections === null || Math.abs(r.meanGapsBetweenInflections - 3.0) > 1e-9) {
        throw new Error(
          `v1.51 mean: got ${r.meanGapsBetweenInflections}, expected 3.0`
        );
      }
    }

    // (8) Threshold overrides clamp on junk and inverted gates.
    //     Synthetic struct: count=5 → max=3, inflectionCount=1 → rate=0.333.
    //     Default gates (mono 0.20 / osc 0.70): 0.333 → 'mixed'.
    {
      const synth: any = {
        count: 5,
        peakCount: 1,
        valleyCount: 0,
        inflectionCount: 1,
        peakIndices: [1],
        valleyIndices: [],
      };
      const rDef = pacingOscillationIndexFromInflections(synth);
      if (rDef.direction !== 'mixed') {
        throw new Error(
          `v1.51 override base: direction=${rDef.direction} (rate=${rDef.rate}), expected mixed`
        );
      }
      // With monotone=0.4 (override), rate=0.333 < 0.4 → monotone.
      const rOverride = pacingOscillationIndexFromInflections(synth, 0.4);
      if (rOverride.direction !== 'monotone') {
        throw new Error(
          `v1.51 override: direction=${rOverride.direction}, expected monotone with monotoneRate=0.4`
        );
      }
      // Junk override falls back to default: NaN → default 0.2 → mixed.
      const rJunk = pacingOscillationIndexFromInflections(synth, NaN);
      if (rJunk.direction !== 'mixed') {
        throw new Error(`v1.51 NaN-override: didn't fall back (got ${rJunk.direction})`);
      }
      // Inverted gates fall back: oscillatory=0.1 < monotone=0.5 → both default.
      const rInv = pacingOscillationIndexFromInflections(synth, 0.5, 0.1);
      if (rInv.direction !== 'mixed') {
        throw new Error(`v1.51 inverted gates: didn't fall back (got ${rInv.direction})`);
      }
      // Out-of-range falls back: monotone=2.0 → default.
      const rOoR = pacingOscillationIndexFromInflections(synth, 2.0);
      if (rOoR.direction !== 'mixed') {
        throw new Error(`v1.51 out-of-range: didn't fall back (got ${rOoR.direction})`);
      }
    }

    // (9) Log-wrapper produces the same numeric result the helper does
    //     when fed the equivalent gap pool.
    //     Gaps from [0, 1000, 6000, 7000, 8000]: [1000, 5000, 1000, 1000].
    //     gap[1]=5000: 1000<5000>1000 → peak
    //     gap[2]=1000: 5000>1000=1000 → equality kills (not valley)
    //     total = 1 inflection, count=4, max=n-2=2, rate=0.5 → mixed.
    {
      const log: any = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 7000, showElapsed: 0, kind: 'cue', label: 'D' },
          { id: 'e', firedAt: 8000, showElapsed: 0, kind: 'cue', label: 'E' },
        ],
      };
      const fromLog = pacingOscillationIndex(log);
      if (fromLog.inflectionCount !== 1) {
        throw new Error(`v1.51 log-wrap: inflectionCount=${fromLog.inflectionCount}, expected 1`);
      }
      if (fromLog.maxPossibleInflections !== 2) {
        throw new Error(`v1.51 log-wrap: max=${fromLog.maxPossibleInflections}, expected 2 (n=4 → n-2)`);
      }
      if (fromLog.rate === null || Math.abs(fromLog.rate - 0.5) > 1e-9) {
        throw new Error(`v1.51 log-wrap: rate=${fromLog.rate}, expected 0.5`);
      }
      if (fromLog.direction !== 'mixed') {
        throw new Error(`v1.51 log-wrap: direction=${fromLog.direction}, expected mixed`);
      }
    }

    // (10) JSON document-root field is present and well-shaped.
    {
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const log: any = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 7000, showElapsed: 0, kind: 'cue', label: 'D' },
        ],
      };
      const json: any = buildShowSummaryJson(log, slotNames, { now: new Date(0) });
      if (!json.pacingOscillation) {
        throw new Error('v1.51 JSON: pacingOscillation missing at document root');
      }
      const o = json.pacingOscillation;
      if (typeof o.count !== 'number' || typeof o.inflectionCount !== 'number'
          || typeof o.maxPossibleInflections !== 'number'
          || typeof o.direction !== 'string') {
        throw new Error('v1.51 JSON shape: missing typed fields');
      }
      // count=3 gaps (4 cues), max=count-2=1, observed=1 (gap[1]=5000 between
      // gap[0]=1000 and gap[2]=1000 = peak). rate=1.0 → oscillatory.
      if (o.inflectionCount !== 1 || o.maxPossibleInflections !== 1) {
        throw new Error(
          `v1.51 JSON shape: infl=${o.inflectionCount} max=${o.maxPossibleInflections}, expected 1/1`
        );
      }
      if (o.direction !== 'oscillatory') {
        throw new Error(`v1.51 JSON: direction=${o.direction}, expected oscillatory (rate=1)`);
      }
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.51 JSON schema: ${json.schema}, expected mixme-show-summary-v1 (additive)`);
      }
    }

    // (11) Empty-log JSON: pacingOscillation present with insufficient.
    {
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const json: any = buildShowSummaryJson(
        { cap: 100, entries: [] } as any,
        slotNames,
        { now: new Date(0) }
      );
      if (!json.pacingOscillation) {
        throw new Error('v1.51 JSON empty: pacingOscillation missing');
      }
      if (json.pacingOscillation.direction !== 'insufficient') {
        throw new Error(
          `v1.51 JSON empty: direction=${json.pacingOscillation.direction}, expected insufficient`
        );
      }
      if (json.pacingOscillation.rate !== null) {
        throw new Error(`v1.51 JSON empty: rate=${json.pacingOscillation.rate}, expected null`);
      }
    }

    // (12) Markdown headline emit — present on inflection-bearing fixture.
    {
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const altLog: any = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 7000, showElapsed: 0, kind: 'cue', label: 'D' },
        ],
      };
      const md = formatShowSummaryText(altLog, slotNames);
      if (!md.includes('## Pacing oscillation')) {
        throw new Error('v1.51 markdown: alt fixture must surface "## Pacing oscillation"');
      }
    }

    // (13) Markdown suppression: insufficient logs hide the section.
    {
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const shortLog: any = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
        ],
      };
      const md = formatShowSummaryText(shortLog, slotNames);
      if (md.includes('## Pacing oscillation')) {
        throw new Error('v1.51 markdown: short log must suppress "## Pacing oscillation"');
      }
    }

    // (14) Markdown opt-out: suppressPacingOscillation hides the section
    //      even on inflection-bearing fixtures.
    {
      const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
      const altLog: any = {
        cap: 100,
        entries: [
          { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
          { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
          { id: 'c', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'C' },
          { id: 'd', firedAt: 7000, showElapsed: 0, kind: 'cue', label: 'D' },
        ],
      };
      const md = formatShowSummaryText(altLog, slotNames, {
        suppressPacingOscillation: true,
      });
      if (md.includes('## Pacing oscillation')) {
        throw new Error('v1.51 markdown: opt-out failed to suppress section');
      }
    }

    // (15) Formatter: 2-decimal rendering, em-dash for null/junk.
    {
      if (fmtOscillationRate(null) !== '—') {
        throw new Error(`v1.51 fmt null: got ${fmtOscillationRate(null)}, expected em-dash`);
      }
      if (fmtOscillationRate(undefined) !== '—') {
        throw new Error(`v1.51 fmt undef: got em-dash expected`);
      }
      if (fmtOscillationRate(0.333333) !== '0.33') {
        throw new Error(`v1.51 fmt 0.333: got ${fmtOscillationRate(0.333333)}, expected 0.33`);
      }
      if (fmtOscillationRate(0) !== '0.00') {
        throw new Error(`v1.51 fmt 0: got ${fmtOscillationRate(0)}, expected 0.00`);
      }
      if (fmtOscillationRate(NaN) !== '—') {
        throw new Error(`v1.51 fmt NaN: got ${fmtOscillationRate(NaN)}, expected em-dash`);
      }
    }
  }
  console.log('pacing oscillation index (v1.51): OK');

  // -------------------------------------------------------------------------
  // v1.53 — Lag-1 autocorrelation of inter-cue gaps.
  //
  // Pearson serial correlation answers the magnitude-prediction question
  // that v1.51's oscillation index can't see: oscillation counts strict
  // direction changes; autocorrelation measures whether one gap forecasts
  // the next. They're orthogonal axes — a clustered show (long-after-long,
  // short-after-short) lands at r > +0.30 even when direction changes are
  // rare, and an alternating show (long-short-long-short) lands at r < -0.30.
  // -------------------------------------------------------------------------
  {
    const {
      pacingAutocorrelation,
      pacingAutocorrelationFromGaps,
      fmtAutocorrelation,
      buildShowSummaryJson,
      formatShowSummaryText,
      PACING_AUTOCORRELATION_ALTERNATING_R,
      PACING_AUTOCORRELATION_CLUSTERING_R,
    } = await import('./showStats.js');

    const slots = new Array(100).fill(null);
    const buildLog = (firedAts: number[]) => ({
      entries: firedAts.map((firedAt, i) => ({
        id: `c-${i}`,
        kind: 'cue' as const,
        label: String.fromCharCode(65 + i),
        firedAt,
        showElapsed: 0,
      })),
      cap: 500,
    });

    // (1) Threshold constants pinned at -0.30 / +0.30.
    if (PACING_AUTOCORRELATION_ALTERNATING_R !== -0.3) {
      throw new Error(`v1.53 const ALT: got ${PACING_AUTOCORRELATION_ALTERNATING_R}, expected -0.3`);
    }
    if (PACING_AUTOCORRELATION_CLUSTERING_R !== 0.3) {
      throw new Error(`v1.53 const CLUS: got ${PACING_AUTOCORRELATION_CLUSTERING_R}, expected 0.3`);
    }

    // (2) Empty / single-gap / flat-pacing collapse to insufficient.
    {
      const empty = pacingAutocorrelationFromGaps([]);
      if (empty.direction !== 'insufficient' || empty.r !== null || empty.count !== 0) {
        throw new Error(`v1.53 empty: got ${JSON.stringify(empty)}`);
      }
      const one = pacingAutocorrelationFromGaps([100]);
      if (one.direction !== 'insufficient' || one.r !== null || one.pairCount !== 0) {
        throw new Error(`v1.53 1-gap: got ${JSON.stringify(one)}`);
      }
      const flat = pacingAutocorrelationFromGaps([5, 5, 5, 5]);
      if (flat.direction !== 'insufficient' || flat.r !== null) {
        throw new Error(`v1.53 flat: got ${JSON.stringify(flat)} (zero variance must collapse)`);
      }
      // Two-gap: `pairCount = 1`, well-defined when the two values differ.
      // [1, 2] → mean 1.5, deviations -0.5/+0.5, denom 0.5, numer -0.25, r=-0.5.
      const two = pacingAutocorrelationFromGaps([1, 2]);
      if (two.count !== 2 || two.pairCount !== 1) {
        throw new Error(`v1.53 2-gap shape: got ${JSON.stringify(two)}`);
      }
      if (Math.abs((two.r ?? 0) - -0.5) > 1e-12) {
        throw new Error(`v1.53 2-gap r: got ${two.r}, expected -0.5`);
      }
    }

    // (3) Strictly alternating series → r near -1.
    // [1, 9, 1, 9, 1] with mean=4.2; the lag-1 numerator sums products of
    // consecutive deviations from the mean, all of which are large-and-
    // opposite-signed → strongly negative correlation.
    {
      const r = pacingAutocorrelationFromGaps([1, 9, 1, 9, 1]);
      if (r.direction !== 'alternating') {
        throw new Error(`v1.53 alternating dir: got ${r.direction} for [1,9,1,9,1]`);
      }
      if ((r.r ?? 0) > -0.5) {
        throw new Error(`v1.53 alternating r: got ${r.r}, expected strongly negative`);
      }
    }

    // (4) Strictly clustering series → r > +0.30.
    {
      const r = pacingAutocorrelationFromGaps([1, 1, 1, 9, 9, 9]);
      if (r.direction !== 'clustering') {
        throw new Error(`v1.53 clustering dir: got ${r.direction} for [1,1,1,9,9,9]`);
      }
      if ((r.r ?? 0) <= 0.3) {
        throw new Error(`v1.53 clustering r: got ${r.r}, expected > 0.3`);
      }
    }

    // (5) Hand-computed reference math — verifies the sign and magnitude.
    // Series: [2, 4, 6, 8, 10]. mean = 6. Deviations: -4, -2, 0, 2, 4.
    // denom = 16+4+0+4+16 = 40.
    // numer = (-4)(-2) + (-2)(0) + (0)(2) + (2)(4) = 8 + 0 + 0 + 8 = 16.
    // r = 16/40 = 0.40 → clustering (above the +0.30 gate).
    {
      const r = pacingAutocorrelationFromGaps([2, 4, 6, 8, 10]);
      if (Math.abs((r.r ?? 0) - 0.4) > 1e-12) {
        throw new Error(`v1.53 ramp math: got r=${r.r}, expected 0.40`);
      }
      if (r.direction !== 'clustering') {
        throw new Error(`v1.53 ramp dir: got ${r.direction}, expected clustering`);
      }
      if (r.pairCount !== 4 || r.count !== 5) {
        throw new Error(`v1.53 ramp shape: got count=${r.count} pairCount=${r.pairCount}`);
      }
    }

    // (6) Threshold overrides clamp on junk and on inverted gates.
    {
      // Pass an alternating-series fixture but inverted gates → both should
      // fall back to defaults so the bucketing still classifies as 'alternating'.
      const r = pacingAutocorrelationFromGaps([1, 9, 1, 9, 1], 0.5, -0.5);
      if (r.direction !== 'alternating') {
        throw new Error(`v1.53 inverted gates fallback: got ${r.direction}`);
      }
      // NaN gate → fallback. Same fixture, NaN alt rate.
      const r2 = pacingAutocorrelationFromGaps([1, 9, 1, 9, 1], NaN, NaN);
      if (r2.direction !== 'alternating') {
        throw new Error(`v1.53 NaN gates fallback: got ${r2.direction}`);
      }
      // Out-of-range gate → fallback. -2 (below -1) for alt, +2 (above 1) for clus.
      const r3 = pacingAutocorrelationFromGaps([1, 9, 1, 9, 1], -2, 2);
      if (r3.direction !== 'alternating') {
        throw new Error(`v1.53 oob gates fallback: got ${r3.direction}`);
      }
    }

    // (7) Log wrapper sorts out-of-order persistence and drops junk firedAt.
    {
      const log = {
        entries: [
          { id: 'c4', kind: 'cue' as const, label: 'E', firedAt: 16000, showElapsed: 0 },
          { id: 'cJ', kind: 'cue' as const, label: 'J', firedAt: NaN, showElapsed: 0 },
          { id: 'c0', kind: 'cue' as const, label: 'A', firedAt: 0, showElapsed: 0 },
          { id: 'c2', kind: 'cue' as const, label: 'C', firedAt: 8000, showElapsed: 0 },
          { id: 'c1', kind: 'cue' as const, label: 'B', firedAt: 1000, showElapsed: 0 },
          { id: 'c3', kind: 'cue' as const, label: 'D', firedAt: 9000, showElapsed: 0 },
        ],
        cap: 500,
      };
      // After sort + junk filter, the firedAts are 0, 1000, 8000, 9000, 16000.
      // Gaps are 1000, 7000, 1000, 7000 — strictly alternating.
      const r = pacingAutocorrelation(log);
      if (r.direction !== 'alternating') {
        throw new Error(`v1.53 wrapper sort: got ${r.direction}, expected alternating`);
      }
      if (r.count !== 4 || r.pairCount !== 3) {
        throw new Error(`v1.53 wrapper shape: got count=${r.count} pairCount=${r.pairCount}, expected 4/3`);
      }
    }

    // (8) JSON wiring — document-root pacingAutocorrelation field present
    //     with the right shape, schema constant unchanged.
    {
      const log = buildLog([0, 1000, 5000, 6000, 10000, 11000]);
      const json = buildShowSummaryJson(log, slots, {});
      if (!json.pacingAutocorrelation) {
        throw new Error(`v1.53 JSON: document-root pacingAutocorrelation missing`);
      }
      const a = json.pacingAutocorrelation;
      if (typeof a.count !== 'number' || typeof a.pairCount !== 'number') {
        throw new Error(`v1.53 JSON: count/pairCount shape wrong`);
      }
      if (a.direction !== 'alternating' && a.direction !== 'clustering' && a.direction !== 'independent' && a.direction !== 'insufficient') {
        throw new Error(`v1.53 JSON: bad direction ${a.direction}`);
      }
      if (json.schema !== 'mixme-show-summary-v1') {
        throw new Error(`v1.53 JSON schema: got ${json.schema}, expected mixme-show-summary-v1`);
      }
    }

    // (9) JSON empty-log carries the field as `insufficient` with r=null.
    {
      const json = buildShowSummaryJson({ entries: [], cap: 500 }, slots, {});
      const a = json.pacingAutocorrelation;
      if (a.direction !== 'insufficient' || a.r !== null) {
        throw new Error(`v1.53 JSON empty: got ${JSON.stringify(a)}`);
      }
    }

    // (10) Markdown emit on a non-insufficient log.
    {
      const log = buildLog([0, 1000, 9000, 10000, 18000, 19000]);
      const md = formatShowSummaryText(log, slots, {});
      if (!md.includes('## Pacing autocorrelation')) {
        throw new Error(`v1.53 markdown: section header missing`);
      }
      // Direction badge appears in the headline.
      if (!/Alternating|Clustering|Independent/.test(md)) {
        throw new Error(`v1.53 markdown: direction badge missing`);
      }
    }

    // (11) Markdown suppression on insufficient logs.
    {
      const flat = buildLog([0, 1000, 2000, 3000, 4000, 5000]);
      // Constant 1000ms gaps → flat → insufficient → silently suppressed.
      const md = formatShowSummaryText(flat, slots, {});
      if (md.includes('## Pacing autocorrelation')) {
        throw new Error(`v1.53 markdown: section must hide on insufficient`);
      }
    }

    // (12) Markdown opt-out via suppressPacingAutocorrelation.
    {
      const log = buildLog([0, 1000, 9000, 10000, 18000, 19000]);
      const md = formatShowSummaryText(log, slots, { suppressPacingAutocorrelation: true });
      if (md.includes('## Pacing autocorrelation')) {
        throw new Error(`v1.53 markdown: opt-out failed`);
      }
    }

    // (13) Formatter: signed 2-decimal rendering, em-dash for null/junk,
    //      explicit "+" sign on non-negatives.
    {
      if (fmtAutocorrelation(null) !== '—') {
        throw new Error(`v1.53 fmt null: got ${fmtAutocorrelation(null)}`);
      }
      if (fmtAutocorrelation(undefined) !== '—') {
        throw new Error(`v1.53 fmt undef: got ${fmtAutocorrelation(undefined)}`);
      }
      if (fmtAutocorrelation(NaN) !== '—') {
        throw new Error(`v1.53 fmt NaN: got ${fmtAutocorrelation(NaN)}`);
      }
      if (fmtAutocorrelation(0) !== '+0.00') {
        throw new Error(`v1.53 fmt 0: got ${fmtAutocorrelation(0)}, expected +0.00`);
      }
      if (fmtAutocorrelation(-0) !== '+0.00') {
        throw new Error(`v1.53 fmt -0: got ${fmtAutocorrelation(-0)}, expected +0.00`);
      }
      if (fmtAutocorrelation(0.42) !== '+0.42') {
        throw new Error(`v1.53 fmt 0.42: got ${fmtAutocorrelation(0.42)}, expected +0.42`);
      }
      if (fmtAutocorrelation(-0.78) !== '-0.78') {
        throw new Error(`v1.53 fmt -0.78: got ${fmtAutocorrelation(-0.78)}, expected -0.78`);
      }
      if (fmtAutocorrelation(0.001) !== '+0.00') {
        throw new Error(`v1.53 fmt 0.001: got ${fmtAutocorrelation(0.001)}, expected +0.00 (rounds to 0)`);
      }
    }
  }
  console.log('pacing autocorrelation (v1.53): OK');

})().then(() => {
  console.log('\nAll smoke checks passed.');
}).catch((err) => {
  console.error('Cue follow smoke check FAILED:', err);
  process.exit(1);
});
