// Smoke test for the pre-flight sanity checker.
// Run with: npx tsx src/core/_sanityTest.ts
//
// Exercises the analyzer against three scenarios:
//   1. Default scene — should be effectively clean (no obviously-broken state)
//   2. Demo scene    — realistic preloaded show, expect a small number of
//      info-level observations but no errors
//   3. Synthesized broken scene — purpose-built to trip every check; we
//      assert each issue category fires at least once

import { createDefaultScene } from './defaultScene';
import { createDemoScene } from './demoScene';
import { runSanityCheck } from './sanityCheck';
import type { Cue, CueList, Scene, SceneLibrary } from '../types/scene';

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

function emptyLibrary(): SceneLibrary {
  return {
    slots: Array.from({ length: 100 }, () => null),
    currentSlot: 0,
  };
}

function emptyCueList(): CueList {
  return { cues: [], pointer: -1, lastFired: -1 };
}

// ---------------------------------------------------------------------------

run('sanity: default scene is clean (no errors)', () => {
  const scene = createDefaultScene();
  const lib = emptyLibrary();
  lib.slots[0] = scene;
  const cues = emptyCueList();
  const report = runSanityCheck(scene, lib, cues);
  ok('counts.error == 0', report.counts.error === 0, `got ${report.counts.error}`);
  ok('total < 5', report.counts.total < 5, `got ${report.counts.total}`);
});

run('sanity: demo scene runs without errors', () => {
  const scene = createDemoScene(1);
  const lib = emptyLibrary();
  lib.slots[1] = scene;
  const cues = emptyCueList();
  const report = runSanityCheck(scene, lib, cues);
  ok('counts.error == 0', report.counts.error === 0,
     `got ${report.counts.error}: ${report.issues.filter((i) => i.severity === 'error').map((i) => i.message).join(' | ')}`);
  ok('report has issues sorted by severity', (() => {
    const sevOrder = { error: 0, warning: 1, info: 2 };
    for (let i = 1; i < report.issues.length; i++) {
      if (sevOrder[report.issues[i - 1].severity] > sevOrder[report.issues[i].severity]) return false;
    }
    return true;
  })());
});

run('sanity: synthesized broken scene fires expected categories', () => {
  // Start from the default scene, then deliberately introduce flaws.
  const scene = createDefaultScene();

  // 1. Patch conflict — two channels share Local 04.
  scene.channels[0].config.source = 4;
  scene.channels[0].config.name = 'Kick';
  scene.channels[1].config.source = 4;
  scene.channels[1].config.name = 'Snare';

  // 2. Named but unpatched — channel 5 has a name but source 0.
  scene.channels[4].config.name = 'Vox 1';
  scene.channels[4].config.source = 0;

  // 3. Send ON but at -inf — channel 3 → bus 1.
  scene.channels[2].config.source = 7;
  scene.channels[2].config.name = 'BV1';
  scene.channels[2].mix.sends[1] = {
    on: true,
    level: 0,
    pan: 0,
    tap: 'POST',
    panFollow: false,
  };

  // 4. Phantom-muted — Mute Group 1 active, channel 6 is on it but unmuted.
  scene.config.mute[0] = true;
  scene.channels[5].config.source = 9;
  scene.channels[5].config.name = 'Lead Vox';
  scene.channels[5].grp.mute = '100000';

  // 5. DCA at -inf with members — DCA 1 has a channel and is at fader 0.
  scene.dcas[0].fader = 0;
  scene.dcas[0].on = true;
  scene.channels[6].config.source = 11;
  scene.channels[6].config.name = 'Bass';
  scene.channels[6].grp.dca = '10000000';

  // 6. Suspicious phantom — channel 8 named "DI Keys" with +48V on.
  scene.channels[7].config.source = 13;
  scene.channels[7].config.name = 'DI Keys';
  scene.headamps[12] = { gain: 30, phantom: true };

  // 7. Cue points to empty slot (slot 99 has nothing).
  const lib = emptyLibrary();
  lib.slots[0] = scene;
  const brokenCue: Cue = {
    id: 'c1',
    number: '1.0',
    name: 'Top of Show',
    sceneSlot: 99,
    skip: false,
    notes: '',
  };
  // 8. Duplicate cue numbers.
  const dup1: Cue = { ...brokenCue, id: 'c2', name: 'Reprise' };
  const cues: CueList = { cues: [brokenCue, dup1], pointer: 0, lastFired: -1 };

  const report = runSanityCheck(scene, lib, cues);
  const codes = new Set(report.issues.map((i) => i.code));

  ok('fires patch.duplicate', codes.has('patch.duplicate'));
  ok('fires patch.named-unpatched', codes.has('patch.named-unpatched'));
  ok('fires sends.on-but-inf', codes.has('sends.on-but-inf'));
  ok('fires mutes.phantom-muted', codes.has('mutes.phantom-muted'));
  ok('fires routing.dca-inf', codes.has('routing.dca-inf'));
  ok('fires preamp.phantom-on-line', codes.has('preamp.phantom-on-line'));
  ok('fires cues.empty-target', codes.has('cues.empty-target'));
  ok('fires cues.duplicate-number', codes.has('cues.duplicate-number'));
  ok('errors > 0', report.counts.error > 0, `got ${report.counts.error}`);
  ok('warnings > 0', report.counts.warning > 0, `got ${report.counts.warning}`);

  // Targets should be set on jumpable issues.
  const namedUnpatched = report.issues.find(
    (i) => i.code === 'patch.named-unpatched'
  );
  ok(
    'patch.named-unpatched has channel target',
    namedUnpatched?.target?.kind === 'channel' && namedUnpatched?.target?.index === 5
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
