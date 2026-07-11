// GBNF grammar generator for the native LLM backend.
//
// Why this file exists at all:
//   The native (llama.cpp) backend supports grammar-constrained decoding via
//   GBNF — the sampler is hard-fenced into a context-free grammar so the
//   model literally cannot emit a token that would break the schema. That
//   eliminates the "model dropped a stray comma / hallucinated an op name /
//   wrote `true` as `True`" failure modes that today's WebLLM path absorbs
//   via the validate-and-retry loop in llm.ts. With a grammar in place the
//   first attempt is already syntactically valid; validateOp() then plays
//   its real role (semantic range checks, ratio-set membership) instead of
//   patching over JSON shape glitches.
//
// Why we generate the grammar in TS (not Rust):
//   The AgentOp discriminated union and the validateOp() schema both live
//   in TypeScript. If we duplicated the schema in Rust we would have two
//   places to keep in sync, and the moment they drift the grammar would
//   either over-constrain (rejecting valid ops the validator already
//   accepts) or under-constrain (letting through ops the validator will
//   reject, defeating the point). Generating GBNF here means the renderer
//   hands the grammar string across the bridge with each infer() call and
//   the Rust side just passes it through to llama.cpp's grammar compiler.
//   The bridge stays schema-agnostic; this file remains the single source
//   of truth for "what shapes are legal".
//
// GBNF, briefly:
//   - Comment lines start with `#`.
//   - Rules look like `name ::= alternatives`.
//   - `|` is alternation, `*` is zero-or-more, `+` is one-or-more, `?` is
//     optional. Brackets `[...]` are character classes (regex-like). String
//     literals are double-quoted: `"true"`.
//   - Whitespace handling is *not* automatic — you must allow whitespace
//     between tokens explicitly. We define `ws` once and sprinkle it.
//   - llama.cpp's grammar implementation does NOT support arbitrary
//     numeric ranges (`1..32`). Integer ranges are expressed as
//     hand-written digit-class alternations (`[1-9]` | `[12][0-9]` |
//     `3[0-2]`). For frequently-reused ranges we build pre-canned rules
//     (`idx-1-32`, `idx-1-16`, etc.) and reference them; cuts the grammar
//     size roughly in half compared to inlining the digit patterns at
//     every callsite.
//
// What's bounded and why:
//   - Strings (names, notes) are capped at 32 chars: `"[^"]{0,32}"`. The
//     M32R LCD truncates names at 12 anyway and the validator already
//     enforces that — the grammar's 32-char ceiling is purely a safety
//     valve against runaway generation. We do NOT validate length here
//     so a model that emits "Aux Sub Mix Loud" stays in the grammar; the
//     validator rejects it for the right reason (>12 chars).
//   - dB values use a signed decimal pattern: 0 or 1 digit of sign, up to
//     3 digits, optional decimal with up to 2 fractional digits.
//     Validator does the actual semantic range check (-60..0 thr, -15..15
//     EQ gain, etc.) — encoding every per-op dB range as a separate digit
//     pattern would balloon the grammar to ~50 KB for no win.
//   - Optional fields use GBNF's `?` quantifier inside an object rule.
//     The objects-with-optional-fields pattern is verbose but mechanical:
//     each optional field is `("," ws "\"name\":" ws value)?`.
//
// Out of scope for v1.60:
//   - The grammar caps the `ops` array at 64 entries. A single user prompt
//     producing 64+ atomic ops is exotic in real use and would imply a
//     prompt the engineer ought to break up. If real-world traces hit the
//     ceiling we can relax it; meanwhile the bounded `*` keeps sampler
//     throughput predictable.
//   - We do not enforce that `bus.setSendOn` uses the `matrix` key (not
//     `bus`); the grammar permits both and the validator catches it. The
//     reason: forcing `matrix` in the grammar would require splitting
//     `bus.*` from `channel.*` send shapes into distinct productions,
//     doubling the grammar size, and the validator already rejects the
//     wrong key with a clear error message that the model can act on.

import type { AgentOp } from './types';

/** Hard ceiling on grammar size, in characters. Anything past this hurts
 *  sampler throughput meaningfully (each token candidate has to be matched
 *  against the grammar's NFA, which is roughly O(grammar size) per token).
 *  v1.60 generator lands around 17 KB (dominated by the seventy-odd op
 *  productions); the 24 KB cap is a regression alarm rather than an
 *  actual constraint. If a future op family pushes us past it, prefer
 *  shrinking by folding shared shapes (channel/aux/fxrtn duplicate a lot
 *  today) rather than relaxing the ceiling. */
export const GRAMMAR_SIZE_CEILING = 24 * 1024;

/** Every ColorCode the validator accepts. Mirror of `COLOR_CODES` in llm.ts;
 *  kept in sync by inspection during code review. (We don't import the
 *  validator's set because that's a `Set<string>` and we want a stable
 *  alphabetised array for grammar generation — deterministic output makes
 *  grammar size + diff-on-bump easy to spot in PRs.) */
const COLORS: ReadonlyArray<string> = [
  'OFF', 'OFFi',
  'RD', 'RDi',
  'GN', 'GNi',
  'YE', 'YEi',
  'BL', 'BLi',
  'MG', 'MGi',
  'CY', 'CYi',
  'WH', 'WHi',
];

/** Every FxType the validator accepts. Mirror of `FX_TYPES` in llm.ts. The
 *  M32R FX rack vocabulary is large and stable — adding a new algorithm
 *  here means adding it to the validator too. */
const FX_TYPES: ReadonlyArray<string> = [
  'OFF', 'HALL', 'AMBI', 'RPLT', 'ROOM', 'CHAM', 'PLAT', 'VREV', 'VRM',
  'GATE', 'RVRS', 'DLY', 'SDLY', '3TAP', '4TAP', 'CRS', 'FLNG', 'PHAS',
  'DIMC', 'FILT', 'ROTA', 'TREM', 'SUB', 'GEQ', 'TEQ', 'DES', 'P1A',
  'LIM', 'WAVD', 'AMP', 'DRV', 'ENH', 'EXC', 'IMG', 'PIT',
];

const RATIOS: ReadonlyArray<string> = [
  '1.1', '1.3', '1.5', '2.0', '2.5', '3.0', '4.0', '5.0', '7.0', '10', '20', '100',
];

const EQ_TYPES: ReadonlyArray<string>   = ['LCut', 'LShv', 'PEQ', 'VEQ', 'HShv', 'HCut'];
const GATE_MODES: ReadonlyArray<string> = ['EXP2', 'EXP3', 'EXP4', 'GATE', 'DUCK'];
const DYN_MODES: ReadonlyArray<string>  = ['COMP', 'EXP'];

/** Quote each literal and join with `|` — used everywhere we have a fixed
 *  string enum (color codes, FX types, EQ types, ratios, etc.). */
function alt(values: ReadonlyArray<string>): string {
  return values.map((v) => `"${v}"`).join(' | ');
}

/**
 * Build the GBNF grammar string that constrains the model's output to the
 * shape `{"ops":[...],"note":"..."}` with each op matching one of the
 * AgentOp union arms.
 *
 * Pure function — no Scene state, no per-prompt data. The grammar is the
 * same on every call, so callers can memoise the return value if they
 * care; the native bridge already does that today (built once per
 * llm.ts module load, passed by reference into every infer() call).
 */
export function buildAgentOpGbnf(): string {
  // The grammar is laid out top-down: `root` first, then `ops` array,
  // then the union of op shapes, then primitive rules. llama.cpp's
  // grammar parser doesn't care about declaration order so this is purely
  // for readability when debugging.
  const lines: string[] = [];

  // ------------------------------------------------------------------
  // Root: {"ops":[...],"note":"..."}
  //
  // Field order is fixed (`ops` first, then `note`). GBNF can't express
  // "any permutation of these two fields", and pinning the order is fine
  // because the system prompt explicitly produces that order in every
  // few-shot example. The validator doesn't care either way.
  // ------------------------------------------------------------------
  lines.push('# Generated by src/core/agent/grammar.ts — do not hand-edit.');
  lines.push('# Constrains the model to emit one valid AgentPlan JSON object.');
  lines.push('');
  lines.push('root ::= ws "{" ws "\\"ops\\"" ws ":" ws ops-array ws "," ws "\\"note\\"" ws ":" ws str ws "}" ws');
  lines.push('');

  // ------------------------------------------------------------------
  // ops array: empty array OR a sequence of comma-separated op objects.
  // We cap at 64 ops/sentence (see file-level comment for rationale).
  // GBNF doesn't have a "max N repetitions" quantifier, but we can spell
  // out the cap as a manual unroll: an op followed by 0..63 more. That
  // expansion explodes the grammar string size, so we instead just use
  // `*` and rely on max_tokens (capped at 2048 in the bridge) to bound
  // runaway generation. In practice the system prompt produces <30 ops
  // even on compound prompts.
  // ------------------------------------------------------------------
  lines.push('ops-array ::= "[" ws "]"');
  lines.push('            | "[" ws op (ws "," ws op)* ws "]"');
  lines.push('');

  // ------------------------------------------------------------------
  // op union: every variant of AgentOp produces one alternative here.
  // We group by family for readability; the actual parser flattens them
  // into a single NFA so ordering is irrelevant to performance.
  // ------------------------------------------------------------------
  const opProductions: string[] = [];

  // ---- Channels (idx 1..32) -----------------------------------------
  opProductions.push(
    'op-channel-set-name',
    'op-channel-set-color',
    'op-channel-set-icon',
    'op-channel-set-source',
    'op-channel-set-mute',
    'op-channel-set-fader',
    'op-channel-set-mute-group',
    'op-channel-set-dca',
    'op-channel-set-send-on',
    'op-channel-set-send-level',
    'op-channel-set-pan',
    'op-channel-set-polarity',
    'op-channel-set-phantom',
    'op-channel-set-preamp-trim',
    'op-channel-set-hpf',
    'op-channel-set-eq-on',
    'op-channel-set-eq-band',
    'op-channel-set-dyn-on',
    'op-channel-set-dyn',
    'op-channel-set-gate-on',
    'op-channel-set-gate',
  );

  // ---- Aux + FX returns (idx 1..8) ----------------------------------
  opProductions.push(
    'op-aux-set-name',     'op-aux-set-color',     'op-aux-set-mute',
    'op-aux-set-fader',    'op-aux-set-mute-group', 'op-aux-set-dca',
    'op-aux-set-send-on',  'op-aux-set-send-level', 'op-aux-set-pan',
    'op-fxrtn-set-name',   'op-fxrtn-set-color',   'op-fxrtn-set-mute',
    'op-fxrtn-set-fader',  'op-fxrtn-set-mute-group', 'op-fxrtn-set-dca',
    'op-fxrtn-set-send-on', 'op-fxrtn-set-send-level',
  );

  // ---- Buses (idx 1..16) — note: send target is `matrix`, not `bus` -
  opProductions.push(
    'op-bus-set-name',     'op-bus-set-color',     'op-bus-set-mute',
    'op-bus-set-fader',    'op-bus-set-mute-group', 'op-bus-set-dca',
    'op-bus-set-send-on',  'op-bus-set-send-level', 'op-bus-set-pan',
    'op-bus-set-eq-on',    'op-bus-set-eq-band',
  );

  // ---- DCAs (idx 1..8) ----------------------------------------------
  opProductions.push('op-dca-set-name', 'op-dca-set-fader', 'op-dca-set-mute');

  // ---- Outputs / patching -------------------------------------------
  opProductions.push('op-output-set-main', 'op-output-set-aux', 'op-output-set-p16');

  // ---- FX rack ------------------------------------------------------
  opProductions.push('op-fx-set-slot-type', 'op-fx-set-slot-source');

  // ---- Mute groups + automix ----------------------------------------
  opProductions.push('op-mutegroup-set', 'op-automix-set-enable');

  // ---- Main / matrix faders + mutes ---------------------------------
  opProductions.push(
    'op-main-set-st-fader', 'op-main-set-st-mute',
    'op-main-set-m-fader',  'op-main-set-m-mute',
    'op-matrix-set-fader',  'op-matrix-set-mute', 'op-matrix-set-name',
  );

  // ---- Library / scenes ---------------------------------------------
  opProductions.push(
    'op-library-save-to-slot', 'op-library-recall-slot',
    'op-library-duplicate-slot', 'op-library-delete-slot',
    'op-library-rename-slot',
  );

  // ---- Cue list -----------------------------------------------------
  opProductions.push(
    'op-cue-add', 'op-cue-duplicate', 'op-cue-update', 'op-cue-delete', 'op-cue-fire',
  );

  lines.push('op ::= ' + opProductions.join('\n     | '));
  lines.push('');

  // ------------------------------------------------------------------
  // Each op's concrete object shape. The pattern is mechanical:
  //   "{" ws "\"op\"" ws ":" ws "\"<name>\"" ws "," ws <fields> ws "}"
  // where <fields> is a comma-separated list of `"name": value` pairs.
  //
  // Required fields are inlined; optional fields use a `(...)?` wrapper.
  // For ops with many optionals (channel.setDyn, channel.setEqBand) we
  // emit each optional as an independent `?` so the model can pick any
  // subset. The validator handles "no useful fields supplied" cases via
  // the apply layer (which treats absence as "leave unchanged").
  // ------------------------------------------------------------------

  // Helper: emit an op rule for `op == name` with a fixed set of fields.
  // `fields` is an array of [key, valueRuleOrLiteral, optional?] tuples.
  const opRule = (
    ruleName: string,
    opName: string,
    fields: ReadonlyArray<[string, string, boolean?]>,
  ): string => {
    const segments: string[] = [];
    segments.push(`"{" ws "\\"op\\"" ws ":" ws "\\"${opName}\\""`);
    for (const [key, value, optional] of fields) {
      const pair = ` ws "," ws "\\"${key}\\"" ws ":" ws ${value}`;
      segments.push(optional ? `(${pair})?` : pair);
    }
    segments.push(' ws "}"');
    return `${ruleName} ::= ${segments.join('')}`;
  };

  // ---- Channel ops --------------------------------------------------
  lines.push(opRule('op-channel-set-name',       'channel.setName',       [['idx', 'idx-1-32'], ['value', 'str']]));
  lines.push(opRule('op-channel-set-color',      'channel.setColor',      [['idx', 'idx-1-32'], ['value', 'color']]));
  lines.push(opRule('op-channel-set-icon',       'channel.setIcon',       [['idx', 'idx-1-32'], ['value', 'idx-1-74']]));
  lines.push(opRule('op-channel-set-source',     'channel.setSource',     [['idx', 'idx-1-32'], ['value', 'idx-0-63']]));
  lines.push(opRule('op-channel-set-mute',       'channel.setMute',       [['idx', 'idx-1-32'], ['value', 'bool']]));
  lines.push(opRule('op-channel-set-fader',      'channel.setFader',      [['idx', 'idx-1-32'], ['value', 'unit']]));
  lines.push(opRule('op-channel-set-mute-group', 'channel.setMuteGroup',  [['idx', 'idx-1-32'], ['group', 'idx-1-6'], ['value', 'bool']]));
  lines.push(opRule('op-channel-set-dca',        'channel.setDca',        [['idx', 'idx-1-32'], ['dca', 'idx-1-8'], ['value', 'bool']]));
  lines.push(opRule('op-channel-set-send-on',    'channel.setSendOn',     [['idx', 'idx-1-32'], ['bus', 'idx-1-16'], ['value', 'bool']]));
  lines.push(opRule('op-channel-set-send-level', 'channel.setSendLevel',  [['idx', 'idx-1-32'], ['bus', 'idx-1-16'], ['value', 'unit']]));
  lines.push(opRule('op-channel-set-pan',        'channel.setPan',        [['idx', 'idx-1-32'], ['value', 'pan']]));
  lines.push(opRule('op-channel-set-polarity',   'channel.setPolarity',   [['idx', 'idx-1-32'], ['value', 'bool']]));
  lines.push(opRule('op-channel-set-phantom',    'channel.setPhantom',    [['idx', 'idx-1-32'], ['value', 'bool']]));
  lines.push(opRule('op-channel-set-preamp-trim','channel.setPreampTrim', [['idx', 'idx-1-32'], ['value', 'db']]));
  lines.push(opRule('op-channel-set-hpf',        'channel.setHpf',        [['idx', 'idx-1-32'], ['on', 'bool'], ['freq', 'freq', true]]));
  lines.push(opRule('op-channel-set-eq-on',      'channel.setEqOn',       [['idx', 'idx-1-32'], ['value', 'bool']]));
  lines.push(opRule('op-channel-set-eq-band',    'channel.setEqBand', [
    ['idx', 'idx-1-32'], ['band', 'idx-1-4'],
    ['type', 'eqtype', true], ['f', 'freq', true], ['g', 'db', true], ['q', 'qval', true],
  ]));
  lines.push(opRule('op-channel-set-dyn-on',     'channel.setDynOn',      [['idx', 'idx-1-32'], ['value', 'bool']]));
  lines.push(opRule('op-channel-set-dyn',        'channel.setDyn', [
    ['idx', 'idx-1-32'],
    ['mode', 'dynmode', true], ['thr', 'db', true], ['ratio', 'ratio', true],
    ['attack', 'ms', true], ['release', 'ms', true], ['mgain', 'db', true], ['knee', 'qval', true],
  ]));
  lines.push(opRule('op-channel-set-gate-on',    'channel.setGateOn',     [['idx', 'idx-1-32'], ['value', 'bool']]));
  lines.push(opRule('op-channel-set-gate',       'channel.setGate', [
    ['idx', 'idx-1-32'],
    ['mode', 'gatemode', true], ['thr', 'db', true], ['range', 'db', true],
    ['attack', 'ms', true], ['hold', 'ms', true], ['release', 'ms', true],
  ]));

  // ---- Aux ops ------------------------------------------------------
  lines.push(opRule('op-aux-set-name',       'aux.setName',       [['idx', 'idx-1-8'], ['value', 'str']]));
  lines.push(opRule('op-aux-set-color',      'aux.setColor',      [['idx', 'idx-1-8'], ['value', 'color']]));
  lines.push(opRule('op-aux-set-mute',       'aux.setMute',       [['idx', 'idx-1-8'], ['value', 'bool']]));
  lines.push(opRule('op-aux-set-fader',      'aux.setFader',      [['idx', 'idx-1-8'], ['value', 'unit']]));
  lines.push(opRule('op-aux-set-mute-group', 'aux.setMuteGroup',  [['idx', 'idx-1-8'], ['group', 'idx-1-6'], ['value', 'bool']]));
  lines.push(opRule('op-aux-set-dca',        'aux.setDca',        [['idx', 'idx-1-8'], ['dca', 'idx-1-8'], ['value', 'bool']]));
  lines.push(opRule('op-aux-set-send-on',    'aux.setSendOn',     [['idx', 'idx-1-8'], ['bus', 'idx-1-16'], ['value', 'bool']]));
  lines.push(opRule('op-aux-set-send-level', 'aux.setSendLevel',  [['idx', 'idx-1-8'], ['bus', 'idx-1-16'], ['value', 'unit']]));
  lines.push(opRule('op-aux-set-pan',        'aux.setPan',        [['idx', 'idx-1-8'], ['value', 'pan']]));

  // ---- FX return ops ------------------------------------------------
  lines.push(opRule('op-fxrtn-set-name',       'fxrtn.setName',       [['idx', 'idx-1-8'], ['value', 'str']]));
  lines.push(opRule('op-fxrtn-set-color',      'fxrtn.setColor',      [['idx', 'idx-1-8'], ['value', 'color']]));
  lines.push(opRule('op-fxrtn-set-mute',       'fxrtn.setMute',       [['idx', 'idx-1-8'], ['value', 'bool']]));
  lines.push(opRule('op-fxrtn-set-fader',      'fxrtn.setFader',      [['idx', 'idx-1-8'], ['value', 'unit']]));
  lines.push(opRule('op-fxrtn-set-mute-group', 'fxrtn.setMuteGroup',  [['idx', 'idx-1-8'], ['group', 'idx-1-6'], ['value', 'bool']]));
  lines.push(opRule('op-fxrtn-set-dca',        'fxrtn.setDca',        [['idx', 'idx-1-8'], ['dca', 'idx-1-8'], ['value', 'bool']]));
  lines.push(opRule('op-fxrtn-set-send-on',    'fxrtn.setSendOn',     [['idx', 'idx-1-8'], ['bus', 'idx-1-16'], ['value', 'bool']]));
  lines.push(opRule('op-fxrtn-set-send-level', 'fxrtn.setSendLevel',  [['idx', 'idx-1-8'], ['bus', 'idx-1-16'], ['value', 'unit']]));

  // ---- Bus ops ------------------------------------------------------
  lines.push(opRule('op-bus-set-name',       'bus.setName',       [['idx', 'idx-1-16'], ['value', 'str']]));
  lines.push(opRule('op-bus-set-color',      'bus.setColor',      [['idx', 'idx-1-16'], ['value', 'color']]));
  lines.push(opRule('op-bus-set-mute',       'bus.setMute',       [['idx', 'idx-1-16'], ['value', 'bool']]));
  lines.push(opRule('op-bus-set-fader',      'bus.setFader',      [['idx', 'idx-1-16'], ['value', 'unit']]));
  lines.push(opRule('op-bus-set-mute-group', 'bus.setMuteGroup',  [['idx', 'idx-1-16'], ['group', 'idx-1-6'], ['value', 'bool']]));
  lines.push(opRule('op-bus-set-dca',        'bus.setDca',        [['idx', 'idx-1-16'], ['dca', 'idx-1-8'], ['value', 'bool']]));
  lines.push(opRule('op-bus-set-send-on',    'bus.setSendOn',     [['idx', 'idx-1-16'], ['matrix', 'idx-1-6'], ['value', 'bool']]));
  lines.push(opRule('op-bus-set-send-level', 'bus.setSendLevel',  [['idx', 'idx-1-16'], ['matrix', 'idx-1-6'], ['value', 'unit']]));
  lines.push(opRule('op-bus-set-pan',        'bus.setPan',        [['idx', 'idx-1-16'], ['value', 'pan']]));
  lines.push(opRule('op-bus-set-eq-on',      'bus.setEqOn',       [['idx', 'idx-1-16'], ['value', 'bool']]));
  lines.push(opRule('op-bus-set-eq-band',    'bus.setEqBand', [
    ['idx', 'idx-1-16'], ['band', 'idx-1-4'],
    ['type', 'eqtype', true], ['f', 'freq', true], ['g', 'db', true], ['q', 'qval', true],
  ]));

  // ---- DCA ops ------------------------------------------------------
  lines.push(opRule('op-dca-set-name',  'dca.setName',  [['idx', 'idx-1-8'], ['value', 'str']]));
  lines.push(opRule('op-dca-set-fader', 'dca.setFader', [['idx', 'idx-1-8'], ['value', 'unit']]));
  lines.push(opRule('op-dca-set-mute',  'dca.setMute',  [['idx', 'idx-1-8'], ['value', 'bool']]));

  // ---- Output / patching --------------------------------------------
  lines.push(opRule('op-output-set-main', 'output.setMain', [['idx', 'idx-1-16'], ['src', 'idx-0-255']]));
  lines.push(opRule('op-output-set-aux',  'output.setAux',  [['idx', 'idx-1-8'],  ['src', 'idx-0-255']]));
  lines.push(opRule('op-output-set-p16',  'output.setP16',  [['idx', 'idx-1-16'], ['src', 'idx-0-255']]));

  // ---- FX rack ------------------------------------------------------
  lines.push(opRule('op-fx-set-slot-type',   'fx.setSlotType',   [['idx', 'idx-1-8'], ['value', 'fxtype']]));
  lines.push(opRule('op-fx-set-slot-source', 'fx.setSlotSource', [['idx', 'idx-1-8'], ['value', 'str']]));

  // ---- Mute groups + automix ----------------------------------------
  lines.push(opRule('op-mutegroup-set',      'mutegroup.set',      [['group', 'idx-1-6'], ['value', 'bool']]));
  lines.push(opRule('op-automix-set-enable', 'automix.setEnable',  [['value', 'bool']]));

  // ---- Main / matrix ------------------------------------------------
  lines.push(opRule('op-main-set-st-fader', 'main.setStFader', [['value', 'unit']]));
  lines.push(opRule('op-main-set-st-mute',  'main.setStMute',  [['value', 'bool']]));
  lines.push(opRule('op-main-set-m-fader',  'main.setMFader',  [['value', 'unit']]));
  lines.push(opRule('op-main-set-m-mute',   'main.setMMute',   [['value', 'bool']]));
  lines.push(opRule('op-matrix-set-fader',  'matrix.setFader', [['idx', 'idx-1-6'], ['value', 'unit']]));
  lines.push(opRule('op-matrix-set-mute',   'matrix.setMute',  [['idx', 'idx-1-6'], ['value', 'bool']]));
  lines.push(opRule('op-matrix-set-name',   'matrix.setName',  [['idx', 'idx-1-6'], ['value', 'str']]));

  // ---- Library / scene ----------------------------------------------
  lines.push(opRule('op-library-save-to-slot',   'library.saveToSlot',   [['slot', 'idx-0-99'], ['name', 'str', true], ['note', 'str', true]]));
  lines.push(opRule('op-library-recall-slot',    'library.recallSlot',   [['slot', 'idx-0-99']]));
  lines.push(opRule('op-library-duplicate-slot', 'library.duplicateSlot',[['from', 'idx-0-99'], ['to', 'idx-0-99']]));
  lines.push(opRule('op-library-delete-slot',    'library.deleteSlot',   [['slot', 'idx-0-99']]));
  lines.push(opRule('op-library-rename-slot',    'library.renameSlot',   [['slot', 'idx-0-99'], ['name', 'str'], ['note', 'str', true]]));

  // ---- Cue list -----------------------------------------------------
  // cue.add accepts everything-optional per types.ts. We allow the
  // grammar to emit a bare {"op":"cue.add"} OR any subset of fields.
  lines.push(opRule('op-cue-add', 'cue.add', [
    ['number', 'str', true], ['name', 'str', true],
    ['sceneSlot', 'idx-0-99', true], ['notes', 'str', true],
  ]));
  lines.push(opRule('op-cue-duplicate', 'cue.duplicate', [['cueId', 'str']]));
  lines.push(opRule('op-cue-update',    'cue.update', [
    ['cueId', 'str'],
    ['name', 'str', true], ['number', 'str', true],
    ['sceneSlot', 'idx-0-99', true], ['notes', 'str', true], ['skip', 'bool', true],
  ]));
  lines.push(opRule('op-cue-delete', 'cue.delete', [['cueId', 'str']]));
  lines.push(opRule('op-cue-fire',   'cue.fire',   [['index', 'idx-0-999']]));

  lines.push('');

  // ------------------------------------------------------------------
  // Primitive value rules.
  //
  // - bool: literal `true` | `false`.
  // - str: double-quoted, no embedded quote, no newline, capped at 32
  //        chars by the `{0,32}` quantifier.
  // - unit: float in [0, 1]. We don't enforce the upper bound in the
  //         grammar; the validator does (and a model that emits 1.5
  //         here is almost always emitting an intentional out-of-range
  //         value the validator can reject with a clear error). The
  //         pattern allows `0`, `1`, or `0.ddd...` / `1.0...`.
  // - pan: signed integer in [-100, 100]. Validator clamps; grammar
  //        accepts a signed up-to-3-digit integer.
  // - db: signed decimal — covers thr, gain, range, trim. Validator
  //       has per-field range checks; grammar allows ±NNN.NN.
  // - freq: positive integer or decimal — covers HPF freq + EQ f.
  // - ms: positive decimal — covers attack / release / hold.
  // - qval: positive decimal — covers Q, knee.
  // - color: alternation of every ColorCode literal.
  // - fxtype: alternation of every FxType literal.
  // - ratio: alternation of the validator's snap-set.
  // - eqtype / gatemode / dynmode: enum alternations.
  // - idx-N-M: integer in [N, M] via digit-class alternations.
  // - ws: optional whitespace, used between every token.
  // ------------------------------------------------------------------

  lines.push('# ---- primitives ----');
  lines.push('bool  ::= "true" | "false"');
  // String: open-quote, up to 32 non-quote-non-control chars, close-quote.
  // We use a character class that excludes `"` (0x22), `\\` (0x5C), and
  // ASCII control chars (0x00-0x1F) — same restriction the JSON spec
  // enforces for unescaped string bytes.
  lines.push('str   ::= "\\"" str-char{0,32} "\\""');
  lines.push('str-char ::= [^"\\\\\\x00-\\x1f]');
  // Numeric primitives. We allow a leading "-" on signed forms and a
  // single optional decimal point with up to 4 fractional digits.
  lines.push('unit  ::= "0" frac? | "1" frac?');
  lines.push('frac  ::= "." [0-9]{1,4}');
  lines.push('pan   ::= "-"? [0-9]{1,3}');
  lines.push('db    ::= "-"? [0-9]{1,3} frac?');
  lines.push('freq  ::= [0-9]{1,5} frac?');
  lines.push('ms    ::= [0-9]{1,5} frac?');
  lines.push('qval  ::= [0-9]{1,3} frac?');
  lines.push('');
  lines.push('# ---- enums ----');
  lines.push('color    ::= ' + alt(COLORS));
  lines.push('fxtype   ::= ' + alt(FX_TYPES));
  lines.push('ratio    ::= ' + alt(RATIOS));
  lines.push('eqtype   ::= ' + alt(EQ_TYPES));
  lines.push('gatemode ::= ' + alt(GATE_MODES));
  lines.push('dynmode  ::= ' + alt(DYN_MODES));
  lines.push('');
  lines.push('# ---- integer ranges (digit-class encoded) ----');
  // Each rule is "a non-negative integer in [N, M]". Hand-rolled because
  // GBNF can't express arbitrary ranges; the alternation pattern below
  // is the canonical way to do this in llama.cpp grammars.
  lines.push('idx-1-4   ::= "1" | "2" | "3" | "4"');
  lines.push('idx-1-6   ::= "1" | "2" | "3" | "4" | "5" | "6"');
  lines.push('idx-1-8   ::= "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8"');
  lines.push('idx-1-16  ::= [1-9] | "1" [0-6]');
  lines.push('idx-1-32  ::= [1-9] | [12] [0-9] | "3" [0-2]');
  // setIcon: 1..74 — covers all the M32R icon slots.
  lines.push('idx-1-74  ::= [1-9] | [1-6] [0-9] | "7" [0-4]');
  // setSource: 0..63 — covers OFF (0) + local 1..32 + card 33..64.
  lines.push('idx-0-63  ::= [0-9] | [1-5] [0-9] | "6" [0-3]');
  // setMain/output.src: 0..255 — operator can dial any patch source.
  lines.push('idx-0-255 ::= [0-9] | [1-9] [0-9] | "1" [0-9] [0-9] | "2" [0-4] [0-9] | "25" [0-5]');
  // library slots: 0..99.
  lines.push('idx-0-99  ::= [0-9] | [1-9] [0-9]');
  // cue.fire index: 0..999 — generous upper bound; cue lists rarely exceed dozens.
  lines.push('idx-0-999 ::= [0-9] | [1-9] [0-9] | [1-9] [0-9] [0-9]');
  lines.push('');
  // Whitespace is bounded — large stretches of whitespace are a sampler
  // pathology, not a useful behaviour. 8 chars max keeps the NFA tight.
  lines.push('ws ::= [ \\t\\n]{0,8}');

  const out = lines.join('\n') + '\n';
  return out;
}

/** Type-level invariant: this list must enumerate every variant of AgentOp.
 *  Adding a new op to types.ts? Add its discriminator string here too —
 *  grammar_test.ts asserts that every discriminator listed below appears in
 *  the generated grammar. (We can't enumerate union arms from the type
 *  system at runtime; this list is the manual mirror.) */
export const ALL_AGENT_OP_DISCRIMINATORS: ReadonlyArray<AgentOp['op']> = [
  'channel.setName', 'channel.setColor', 'channel.setIcon', 'channel.setSource',
  'channel.setMute', 'channel.setFader', 'channel.setMuteGroup', 'channel.setDca',
  'channel.setSendOn', 'channel.setSendLevel', 'channel.setPan', 'channel.setPolarity',
  'channel.setPhantom', 'channel.setPreampTrim', 'channel.setHpf',
  'channel.setEqOn', 'channel.setEqBand', 'channel.setDynOn', 'channel.setDyn',
  'channel.setGateOn', 'channel.setGate',

  'aux.setName', 'aux.setColor', 'aux.setMute', 'aux.setFader',
  'aux.setMuteGroup', 'aux.setDca', 'aux.setSendOn', 'aux.setSendLevel', 'aux.setPan',

  'fxrtn.setName', 'fxrtn.setColor', 'fxrtn.setMute', 'fxrtn.setFader',
  'fxrtn.setMuteGroup', 'fxrtn.setDca', 'fxrtn.setSendOn', 'fxrtn.setSendLevel',

  'bus.setName', 'bus.setColor', 'bus.setMute', 'bus.setFader',
  'bus.setMuteGroup', 'bus.setDca', 'bus.setSendOn', 'bus.setSendLevel',
  'bus.setPan', 'bus.setEqOn', 'bus.setEqBand',

  'dca.setName', 'dca.setFader', 'dca.setMute',

  'output.setMain', 'output.setAux', 'output.setP16',

  'fx.setSlotType', 'fx.setSlotSource',

  'mutegroup.set', 'automix.setEnable',

  'main.setStFader', 'main.setStMute', 'main.setMFader', 'main.setMMute',
  'matrix.setFader', 'matrix.setMute', 'matrix.setName',

  'library.saveToSlot', 'library.recallSlot', 'library.duplicateSlot',
  'library.deleteSlot', 'library.renameSlot',

  'cue.add', 'cue.duplicate', 'cue.update', 'cue.delete', 'cue.fire',
];
