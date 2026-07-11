// Standalone test runner for the GBNF grammar generator.
// Run with: npx tsx src/core/agent/grammar_test.ts
//
// We deliberately do NOT spin up llama.cpp's grammar parser here — that's a
// native dependency we don't want in the test loop. Instead we exercise the
// invariants the renderer cares about:
//
//   1. The generator returns a non-empty string with a `root ::=` rule.
//   2. Every AgentOp discriminator appears as a JSON literal in the
//      grammar — so adding a new op to types.ts but forgetting to add its
//      production here is caught loudly.
//   3. Key primitive rules (bool, color, ratio, idx-1-32, etc.) are
//      defined.
//   4. The grammar contains representative substrings from every op
//      family, so a refactor that drops a chunk surfaces in a diff.
//   5. The grammar size stays under GRAMMAR_SIZE_CEILING (16 KB). Large
//      grammars hurt sampler throughput; the ceiling is a regression
//      alarm rather than a hard performance target.
//   6. The grammar string contains no stray TypeScript template fragments
//      (`${`) or unterminated GBNF escapes — basic sanity check that the
//      generator built a syntactically plausible grammar.

import {
  buildAgentOpGbnf,
  ALL_AGENT_OP_DISCRIMINATORS,
  GRAMMAR_SIZE_CEILING,
} from './grammar';

let failed = 0;
let passed = 0;

function ok(label: string, cond: boolean, detail?: string) {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${label}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function run(label: string, fn: () => void) {
  console.log(`\n${label}`);
  fn();
}

const grammar = buildAgentOpGbnf();

// ---------------------------------------------------------------------------

run('grammar: top-level shape', () => {
  ok('non-empty string', typeof grammar === 'string' && grammar.length > 0);
  ok('contains root rule', grammar.includes('root ::='));
  ok('contains ops-array rule', grammar.includes('ops-array ::='));
  ok('contains op union rule', /^op\s*::=/m.test(grammar));
  ok('contains note key in root', grammar.includes('\\"note\\"'));
  ok('contains ops key in root', grammar.includes('\\"ops\\"'));
});

run('grammar: primitive rules defined', () => {
  ok('bool rule',     /^bool\s*::=/m.test(grammar));
  ok('str rule',      /^str\s*::=/m.test(grammar));
  ok('unit rule',     /^unit\s*::=/m.test(grammar));
  ok('pan rule',      /^pan\s*::=/m.test(grammar));
  ok('db rule',       /^db\s*::=/m.test(grammar));
  ok('freq rule',     /^freq\s*::=/m.test(grammar));
  ok('ms rule',       /^ms\s*::=/m.test(grammar));
  ok('qval rule',     /^qval\s*::=/m.test(grammar));
  ok('color rule',    /^color\s*::=/m.test(grammar));
  ok('fxtype rule',   /^fxtype\s*::=/m.test(grammar));
  ok('ratio rule',    /^ratio\s*::=/m.test(grammar));
  ok('eqtype rule',   /^eqtype\s*::=/m.test(grammar));
  ok('gatemode rule', /^gatemode\s*::=/m.test(grammar));
  ok('dynmode rule',  /^dynmode\s*::=/m.test(grammar));
  ok('ws rule',       /^ws\s*::=/m.test(grammar));
});

run('grammar: integer-range rules defined', () => {
  ok('idx-1-4',   /^idx-1-4\s*::=/m.test(grammar));
  ok('idx-1-6',   /^idx-1-6\s*::=/m.test(grammar));
  ok('idx-1-8',   /^idx-1-8\s*::=/m.test(grammar));
  ok('idx-1-16',  /^idx-1-16\s*::=/m.test(grammar));
  ok('idx-1-32',  /^idx-1-32\s*::=/m.test(grammar));
  ok('idx-1-74',  /^idx-1-74\s*::=/m.test(grammar));
  ok('idx-0-63',  /^idx-0-63\s*::=/m.test(grammar));
  ok('idx-0-99',  /^idx-0-99\s*::=/m.test(grammar));
  ok('idx-0-255', /^idx-0-255\s*::=/m.test(grammar));
  ok('idx-0-999', /^idx-0-999\s*::=/m.test(grammar));
});

run('grammar: every AgentOp discriminator appears', () => {
  // Adding a new op to types.ts without updating grammar.ts will fail this.
  for (const disc of ALL_AGENT_OP_DISCRIMINATORS) {
    const literal = `\\"${disc}\\"`;
    ok(`contains ${disc}`, grammar.includes(literal));
  }
});

run('grammar: color enum contains every ColorCode', () => {
  const colors = [
    'OFF', 'OFFi', 'RD', 'RDi', 'GN', 'GNi', 'YE', 'YEi',
    'BL', 'BLi', 'MG', 'MGi', 'CY', 'CYi', 'WH', 'WHi',
  ];
  for (const c of colors) {
    ok(`color ${c}`, grammar.includes(`"${c}"`));
  }
});

run('grammar: ratio enum contains every snap value', () => {
  const ratios = ['1.1', '1.3', '1.5', '2.0', '2.5', '3.0', '4.0', '5.0', '7.0', '10', '20', '100'];
  for (const r of ratios) {
    ok(`ratio ${r}`, grammar.includes(`"${r}"`));
  }
});

run('grammar: eqtype enum complete', () => {
  for (const e of ['LCut', 'LShv', 'PEQ', 'VEQ', 'HShv', 'HCut']) {
    ok(`eqtype ${e}`, grammar.includes(`"${e}"`));
  }
});

run('grammar: gatemode enum complete', () => {
  for (const g of ['EXP2', 'EXP3', 'EXP4', 'GATE', 'DUCK']) {
    ok(`gatemode ${g}`, grammar.includes(`"${g}"`));
  }
});

run('grammar: bus.setSendOn uses matrix key, not bus key (production)', () => {
  // The bus-to-matrix routing distinction is one of the more failure-prone
  // bits of the schema. Verify the production for op-bus-set-send-on uses
  // the matrix idx range (1..6) and not the channel bus range (1..16).
  const m = grammar.match(/op-bus-set-send-on\s*::=[^\n]+/);
  ok('production found', !!m);
  if (m) {
    ok('references matrix key', m[0].includes('\\"matrix\\"'));
    ok('uses idx-1-6 range', m[0].includes('idx-1-6'));
  }
});

run('grammar: optional fields use `?` quantifier', () => {
  // channel.setEqBand has every field except idx + band optional. The
  // production for it should contain at least one `(...)?`-wrapped group.
  const m = grammar.match(/op-channel-set-eq-band\s*::=[^\n]+/);
  ok('production found', !!m);
  if (m) {
    ok('contains optional wrapper', m[0].includes(')?'));
  }
});

run('grammar: size invariants', () => {
  ok(`under ceiling (${GRAMMAR_SIZE_CEILING} bytes)`, grammar.length <= GRAMMAR_SIZE_CEILING,
    `actual size: ${grammar.length} bytes`);
  ok('at least 2 KB', grammar.length >= 2 * 1024,
    `actual size: ${grammar.length} bytes — suspiciously small`);
  // Log the size so reviewers can see it move over time.
  console.log(`  → grammar size: ${grammar.length} bytes`);
});

run('grammar: no stray template fragments or escape errors', () => {
  ok('no `${` template fragments', !grammar.includes('${'));
  ok('no `undefined` literal', !grammar.includes('undefined'));
  ok('no `null` literal',      !grammar.includes('null'));
  // Backslashes in a GBNF source should only appear as part of escape
  // sequences we wrote intentionally: `\"`, `\\`, `\t`, `\n`, `\x` for
  // hex char-classes. A bare `\` followed by a letter we didn't pick is
  // a generator bug. (Spot-check; full validation is llama.cpp's job.)
  // Look for any `\?` (single backslash + char) that isn't in our allow-list.
  const allowedEscapes = new Set(['"', '\\', 't', 'n', 'x', 'r', '0']);
  let badEscape = '';
  for (let i = 0; i < grammar.length - 1; i++) {
    if (grammar[i] === '\\') {
      const next = grammar[i + 1];
      if (!allowedEscapes.has(next) && !/[0-9a-fA-F]/.test(next)) {
        badEscape = `\\${next} at ${i}`;
        break;
      }
      // Skip the escape we just validated.
      i += 1;
    }
  }
  ok('no unexpected escape sequences', badEscape === '', badEscape);
});

run('grammar: representative op productions present', () => {
  // Spot-check at least one production per major family. If a family
  // gets dropped during a refactor, this surfaces it without enumerating
  // the full op list a second time.
  ok('channel family',  grammar.includes('op-channel-set-name'));
  ok('aux family',      grammar.includes('op-aux-set-name'));
  ok('fxrtn family',    grammar.includes('op-fxrtn-set-name'));
  ok('bus family',      grammar.includes('op-bus-set-name'));
  ok('dca family',      grammar.includes('op-dca-set-name'));
  ok('output family',   grammar.includes('op-output-set-main'));
  ok('fx rack family',  grammar.includes('op-fx-set-slot-type'));
  ok('mutegroup',       grammar.includes('op-mutegroup-set'));
  ok('automix',         grammar.includes('op-automix-set-enable'));
  ok('main',            grammar.includes('op-main-set-st-fader'));
  ok('matrix',          grammar.includes('op-matrix-set-fader'));
  ok('library',         grammar.includes('op-library-save-to-slot'));
  ok('cue list',        grammar.includes('op-cue-fire'));
});

run('grammar: deterministic — buildAgentOpGbnf() is pure', () => {
  // Two calls should produce identical strings. Callers (the native bridge
  // wrapper) memoise based on this invariant.
  const second = buildAgentOpGbnf();
  ok('two calls equal', second === grammar);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
