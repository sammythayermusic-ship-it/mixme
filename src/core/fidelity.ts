// Round-trip fidelity check — usable from the UI.
//
// Same shape of test as selftest.ts (write → parse → write), but exposes a
// programmatic result rather than logging + exiting. The Header surfaces
// this as a "Verify Fidelity" action so an engineer can sanity-check the
// current scene before exporting it for the console.

import { parseScene } from './parser';
import { writeScene } from './writer';
import type { Scene } from '../types/scene';

export interface FidelityDiff {
  path: string;
  before: unknown;
  after: unknown;
}

export interface FidelityReport {
  pass: boolean;
  linesWritten: number;
  linesParsed: number;
  passthrough: number;
  warnings: string[];
  /** Field-by-field diff between the original and the round-tripped scene. */
  diffs: FidelityDiff[];
  /** True when writing the parsed-back scene matches the original output. */
  idempotent: boolean;
}

const IGNORED_KEYS = new Set([
  'modifiedAt',  // bump on import
  'passthrough', // unknown-node holdovers
  'slot',        // UI-side library coordinate
]);

function diff(a: unknown, b: unknown, path: string, out: FidelityDiff[], depth = 0) {
  if (depth > 20) return;
  if (a === b) return;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-2) return;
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
    if (IGNORED_KEYS.has(k)) continue;
    diff((a as any)[k], (b as any)[k], path ? `${path}.${k}` : k, out, depth + 1);
  }
}

/**
 * Run the round-trip on a scene: write it out, parse the text back, deep-diff,
 * then write again to confirm idempotency. Returns a structured report.
 */
export function checkFidelity(scene: Scene): FidelityReport {
  const text1 = writeScene(scene);
  const linesWritten = text1.split('\n').filter(Boolean).length;
  const parsed = parseScene(text1);
  const out: FidelityDiff[] = [];
  diff(scene, parsed.scene, '', out);
  const text2 = writeScene(parsed.scene);
  const idempotent = text1 === text2;
  return {
    pass: out.length === 0 && idempotent && parsed.warnings.length === 0,
    linesWritten,
    linesParsed: parsed.totalLines,
    passthrough: parsed.passthroughCount,
    warnings: parsed.warnings,
    diffs: out,
    idempotent,
  };
}

/**
 * Run the round-trip starting from raw .scn text. Useful when the user
 * uploads a real console-produced file and wants to verify our parser/writer
 * preserve everything in it.
 */
export function checkFidelityFromText(text: string): FidelityReport {
  const parsed = parseScene(text);
  const text2 = writeScene(parsed.scene);
  const reparsed = parseScene(text2);
  const out: FidelityDiff[] = [];
  diff(parsed.scene, reparsed.scene, '', out);
  return {
    pass: out.length === 0 && parsed.warnings.length === 0 && reparsed.warnings.length === 0,
    linesWritten: text2.split('\n').filter(Boolean).length,
    linesParsed: reparsed.totalLines,
    passthrough: parsed.passthroughCount,
    warnings: [...parsed.warnings, ...reparsed.warnings],
    diffs: out,
    idempotent: text === text2,
  };
}
