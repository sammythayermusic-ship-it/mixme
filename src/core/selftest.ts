// Round-trip self-test.
//
// We exercise the parser/writer pair under three scenarios:
//   1. Default scene round-trip — write → parse, deep-equal
//   2. Demo scene round-trip   — same but on the realistic preloaded scene
//   3. Writer idempotency      — write → parse → write, byte-equal both writes
//
// Run via `npm run test:scn`. Exits non-zero on any failure so it can be
// wired into CI.

import { createDefaultScene } from './defaultScene';
import { createDemoScene } from './demoScene';
import { parseScene } from './parser';
import { writeScene } from './writer';
import type { Scene } from '../types/scene';

interface Diff {
  path: string;
  before: unknown;
  after: unknown;
}

function diff(a: unknown, b: unknown, path: string, out: Diff[], depth = 0) {
  if (depth > 20) return;
  if (a === b) return;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    if (typeof a === 'number' && typeof b === 'number') {
      // Allow tiny float tolerance — the writer rounds to 4 decimals.
      if (Math.abs(a - b) < 1e-2) return;
    }
    out.push({ path, before: a, after: b });
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const max = Math.max(a.length, b.length);
    for (let i = 0; i < max; i++) diff(a[i], b[i], `${path}[${i}]`, out, depth + 1);
    return;
  }
  const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
  for (const k of keys) {
    // Exclude UI-side metadata that intentionally doesn't round-trip:
    //   • slot         — assigned by the library when the user picks a slot
    //   • modifiedAt   — set on import
    //   • passthrough  — preserved unknown nodes; their absence on a fresh
    //                    parse is expected
    if (k === 'modifiedAt' || k === 'passthrough' || k === 'slot') continue;
    diff((a as any)[k], (b as any)[k], path ? `${path}.${k}` : k, out, depth + 1);
  }
}

interface CaseResult {
  name: string;
  pass: boolean;
  diffs: Diff[];
  metrics: {
    linesWritten: number;
    linesParsed: number;
    passthrough: number;
    warnings: string[];
    secondWriteEqual?: boolean;
  };
}

function runCase(name: string, scene: Scene): CaseResult {
  const text1 = writeScene(scene);
  const linesWritten = text1.split('\n').filter(Boolean).length;
  const parsed = parseScene(text1);
  const out: Diff[] = [];
  diff(scene, parsed.scene, '', out);

  // Idempotency: write the parsed scene back out and compare strings.
  const text2 = writeScene(parsed.scene);
  const secondWriteEqual = text1 === text2;

  return {
    name,
    pass: out.length === 0 && secondWriteEqual,
    diffs: out,
    metrics: {
      linesWritten,
      linesParsed: parsed.totalLines,
      passthrough: parsed.passthroughCount,
      warnings: parsed.warnings,
      secondWriteEqual,
    },
  };
}

function printCase(c: CaseResult) {
  const status = c.pass ? 'PASS' : 'FAIL';
  console.log(`\n[${status}] ${c.name}`);
  console.log(`  lines: ${c.metrics.linesWritten} written / ${c.metrics.linesParsed} parsed / ${c.metrics.passthrough} passthrough`);
  console.log(`  idempotent writer: ${c.metrics.secondWriteEqual ? 'yes' : 'NO — second write differs'}`);
  if (c.metrics.warnings.length) {
    console.log(`  warnings:`);
    for (const w of c.metrics.warnings) console.log(`    - ${w}`);
  }
  if (c.diffs.length) {
    console.log(`  ${c.diffs.length} field diff(s):`);
    for (const d of c.diffs.slice(0, 30)) {
      console.log(`    ${d.path}: ${JSON.stringify(d.before)} → ${JSON.stringify(d.after)}`);
    }
    if (c.diffs.length > 30) console.log(`    ... and ${c.diffs.length - 30} more`);
  }
}

// Targeted fidelity regressions for the v1.0 audit fixes. The full-scene
// round-trip above can't catch these because the default/demo scenes never
// contain a backslash or an out-of-range index — the exact gaps that let the
// bugs ship silently.
function runRegressionChecks(): Array<{ name: string; pass: boolean; notes: string[] }> {
  const results: Array<{ name: string; pass: boolean; notes: string[] }> = [];

  // Backslash escaping is symmetric (fmtString ⇄ tokenize): a name ending in
  // "\" used to emit `"…\"` and corrupt the rest of the line on re-parse.
  {
    const notes: string[] = [];
    const s = createDemoScene(1);
    s.channels[0].config.name = 'ends\\';
    s.channels[1].config.name = 'a\\"b';
    const reparsed = parseScene(writeScene(s)).scene;
    const ok1 = reparsed.channels[0].config.name === 'ends\\';
    const ok2 = reparsed.channels[1].config.name === 'a\\"b';
    if (!ok1) notes.push(`ch1 name: got ${JSON.stringify(reparsed.channels[0].config.name)}`);
    if (!ok2) notes.push(`ch2 name: got ${JSON.stringify(reparsed.channels[1].config.name)}`);
    results.push({ name: 'backslash names round-trip', pass: ok1 && ok2, notes });
  }

  // Out-of-range lines (a 6-band main-mono EQ, a high headamp index) are
  // preserved verbatim into passthrough rather than silently dropped.
  {
    const notes: string[] = [];
    const injected = writeScene(createDemoScene(1)).replace(
      '/main/m/eq/4',
      '/main/m/eq/5 PEQ 5000 +2.0 2.0\n/main/m/eq/6 PEQ 8000 -1.0 1.5\n/main/m/eq/4'
    ) + '\n/headamp/200 +12.5 ON';
    const reemit = writeScene(parseScene(injected).scene);
    const checks: Array<[string, boolean]> = [
      ['eq/5 preserved', reemit.includes('/main/m/eq/5 PEQ 5000 +2.0 2.0')],
      ['eq/6 preserved', reemit.includes('/main/m/eq/6 PEQ 8000 -1.0 1.5')],
      ['headamp/200 preserved', reemit.includes('/headamp/200 +12.5 ON')],
    ];
    let pass = true;
    for (const [label, c] of checks) if (!c) { pass = false; notes.push(`missing: ${label}`); }
    results.push({ name: 'out-of-range lines preserved into passthrough', pass, notes });
  }

  return results;
}

function main() {
  console.log(`MixMe self-test`);
  console.log(`===============`);

  const cases: CaseResult[] = [
    runCase('default scene', createDefaultScene(0, 'init', 'roundtrip test')),
    runCase('demo scene', createDemoScene(1)),
  ];

  cases.forEach(printCase);

  const regressions = runRegressionChecks();
  for (const r of regressions) {
    console.log(`\n[${r.pass ? 'PASS' : 'FAIL'}] ${r.name}`);
    for (const n of r.notes) console.log(`    - ${n}`);
  }

  const failed = cases.filter((c) => !c.pass).length + regressions.filter((r) => !r.pass).length;
  const total = cases.length + regressions.length;
  console.log(`\n----`);
  if (failed === 0) {
    console.log(`Result: ALL PASS (${total} case${total === 1 ? '' : 's'})`);
    process.exit(0);
  }
  console.log(`Result: ${failed}/${total} FAILED`);
  process.exit(1);
}

main();
