// Standalone test runner for the agent rules engine + apply layer.
// Run with: npx tsx src/core/agent/_test.ts
//
// We exercise the user-facing example commands from the AskUserQuestion
// dialog ("color drums red", "rename ch 1-4 to Kick Snare HH OH", "put all
// vocals on mute group 3") through the full plan → apply pipeline against
// the demo scene, and assert the resulting mutations actually landed.

import { createDemoScene } from '../demoScene';
import { planFromRules } from './rules';
import { applyAgentSteps } from './apply';
import {
  extractVariables,
  hasVariables,
  substituteVariables,
} from './skills';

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

// ---------------------------------------------------------------------------

const scene = createDemoScene(1);

run('rules: rename ch 1-4 to Kick Snare HH OH', () => {
  const plan = planFromRules('rename ch 1-4 to Kick Snare HH OH', scene);
  ok('plan exists', !!plan);
  ok('4 steps', plan?.steps.length === 4);
  if (plan) {
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    ok('ch1 = Kick',  next.channels[0].config.name === 'Kick');
    ok('ch2 = Snare', next.channels[1].config.name === 'Snare');
    ok('ch3 = HH',    next.channels[2].config.name === 'HH');
    ok('ch4 = OH',    next.channels[3].config.name === 'OH');
  }
});

run('rules: color ch 1-8 red', () => {
  const plan = planFromRules('color ch 1-8 red', scene);
  ok('plan exists', !!plan);
  ok('8 steps', plan?.steps.length === 8);
  if (plan) {
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    let allRed = true;
    for (let i = 0; i < 8; i++) {
      if (next.channels[i].config.color !== 'RD') allRed = false;
    }
    ok('all 8 colored RD', allRed);
  }
});

run('rules: mute all FX returns', () => {
  const plan = planFromRules('mute all fx returns', scene);
  ok('plan exists', !!plan);
  ok('8 steps', plan?.steps.length === 8);
  if (plan) {
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    let allMuted = true;
    for (let i = 0; i < 8; i++) {
      // mix.on === false means "muted" in the M32R model.
      if (next.fxReturns[i].mix.on !== false) allMuted = false;
    }
    ok('all FX returns muted', allMuted);
  }
});

run('rules: patch local 1-8 to ch 1-8', () => {
  const plan = planFromRules('patch local 1-8 to ch 1-8', scene);
  ok('plan exists', !!plan);
  ok('8 steps', plan?.steps.length === 8);
  if (plan) {
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    let correct = true;
    for (let i = 0; i < 8; i++) {
      if (next.channels[i].config.source !== i + 1) correct = false;
    }
    ok('source[i] === i+1', correct);
  }
});

run('rules: put all drums on dca 1', () => {
  // We need at least one channel named like a drum for this to match. The
  // demo scene names ch1=Kick, ch2=Snare, etc — confirm the role-word
  // matcher picks them up.
  const plan = planFromRules('put all drums on dca 1', scene);
  ok('plan exists', !!plan, plan ? '' : 'role matcher failed');
  if (plan) {
    ok('every step is channel.setDca with dca=1', plan.steps.every(
      (s) => s.op.op === 'channel.setDca' && (s.op as any).dca === 1
    ));
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    // Each affected channel should have bit 0 of grp.dca set.
    for (const step of plan.steps) {
      if (step.op.op === 'channel.setDca') {
        const idx = (step.op as any).idx;
        const ch = next.channels[idx - 1];
        const bit0 = ch.grp.dca[0] === '1';
        ok(`ch${idx} (${ch.config.name}) DCA1 set`, bit0);
      }
    }
  }
});

run('rules: garbage input falls through', () => {
  const plan = planFromRules('what is the meaning of life', scene);
  ok('returns null', plan === null);
});

run('apply: bad index produces error, not throw', () => {
  const result = applyAgentSteps(scene, [
    { op: { op: 'channel.setName', idx: 99, value: 'oops' }, summary: '' },
    { op: { op: 'channel.setName', idx: 1,  value: 'fine' }, summary: '' },
  ]);
  ok('1 applied, 1 errored', result.result.applied === 1 && result.result.errors.length === 1);
  ok('valid step landed', result.scene.channels[0].config.name === 'fine');
});

// ---------------------------------------------------------------------------
// v1.0 audit regressions — each of these guards a bug that shipped silently
// because the curve/parse path it exercises wasn't previously covered.
// ---------------------------------------------------------------------------

run('rules: absolute dB uses the canonical fader curve (-10 dB → 0.5)', () => {
  // Previously rules.ts carried its own linear curve that mapped -10 dB to
  // 0.667, disagreeing with the writer/send-matrix breakpoint curve. Every
  // absolute-dB command then landed at the wrong level.
  const plan = planFromRules('set ch 1 fader to -10 dB', scene);
  const op = plan?.steps[0]?.op as { value?: number } | undefined;
  ok('plan exists', !!plan);
  ok('stores fader 0.5', !!op && Math.abs((op.value ?? -1) - 0.5) < 1e-6,
    op ? `got ${op.value}` : 'no op');
});

run('rules: "pan aux 2 right" keeps the aux index', () => {
  // The pan magnitude lookbehind only guarded "ch"; "aux 2 right" had its
  // "2" eaten as a magnitude, leaving "aux" → all aux ins panned.
  const plan = planFromRules('pan aux 2 right', scene);
  ok('plan exists', !!plan);
  ok('exactly one step (only aux 2)', plan?.steps.length === 1,
    `got ${plan?.steps.length}`);
  const op = plan?.steps[0]?.op as { op?: string; idx?: number; value?: number } | undefined;
  ok('targets aux idx 2', op?.idx === 2, `got idx ${op?.idx}`);
  ok('panned right (value > 0)', typeof op?.value === 'number' && op.value > 0,
    `got ${op?.value}`);
});

run('rules: "pan ch 5 to +30" (explicit plus) resolves', () => {
  const plan = planFromRules('pan ch 5 to +30', scene);
  ok('plan exists (not null)', !!plan);
  const op = plan?.steps[0]?.op as { idx?: number; value?: number } | undefined;
  ok('ch 5 panned R30', op?.idx === 5 && Math.round(op?.value ?? 0) === 30,
    `idx ${op?.idx} value ${op?.value}`);
});

run('rules: reversed range "color ch 8-1 red" normalizes to 1-8', () => {
  const plan = planFromRules('color ch 8-1 red', scene);
  ok('8 steps', plan?.steps.length === 8, `got ${plan?.steps.length}`);
});

run('rules: "set ch 1 fader to off" is a fader op, not a color op', () => {
  const plan = planFromRules('set ch 1 fader to off', scene);
  const op = plan?.steps[0]?.op as { op?: string; value?: number } | undefined;
  ok('op is a fader op', !!op && /fader/i.test(op.op ?? ''), `got ${op?.op}`);
  ok('value is 0 (-inf)', op?.value === 0, `got ${op?.value}`);
});

// ---------------------------------------------------------------------------
// v2 expansions — compound prompts, magnitude phrases, new verbs.
// ---------------------------------------------------------------------------

run('rules v2: compound prompt — color drums red AND put them on dca 1', () => {
  const plan = planFromRules('color drums red and put them on dca 1', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const colorOps = plan.steps.filter((s) => s.op.op === 'channel.setColor');
    const dcaOps = plan.steps.filter((s) => s.op.op === 'channel.setDca');
    ok('color ops present', colorOps.length > 0);
    ok('dca ops present', dcaOps.length > 0);
    // Same set of channels gets both operations.
    const colorIds = new Set(colorOps.map((s) => (s.op as any).idx));
    const dcaIds = new Set(dcaOps.map((s) => (s.op as any).idx));
    ok('same channels in both clauses', colorIds.size === dcaIds.size &&
      [...colorIds].every((i) => dcaIds.has(i)));
  }
});

run('rules v2: number-word range — "ch one through eight"', () => {
  const plan = planFromRules('color ch one through eight blue', scene);
  ok('plan exists', !!plan);
  ok('8 ops', plan?.steps.length === 8);
});

run('rules v2: magnitude phrase — "kick a little louder"', () => {
  // First make sure the demo scene has a "Kick" channel.
  const kickIdx = scene.channels.findIndex((c) => /kick/i.test(c.config.name)) + 1;
  if (kickIdx === 0) {
    ok('demo has a kick channel', false, 'cannot test relative fader without one');
    return;
  }
  const before = scene.channels[kickIdx - 1].mix.fader;
  const plan = planFromRules('kick a little louder', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    const after = next.channels[kickIdx - 1].mix.fader;
    ok('fader moved up', after > before, `before=${before} after=${after}`);
  }
});

run('rules v2: magnitude phrase — "vocals way down"', () => {
  const voxIdx = scene.channels.findIndex((c) => /vox|vocal|lead/i.test(c.config.name)) + 1;
  if (voxIdx === 0) {
    ok('demo has a vocal channel', false);
    return;
  }
  const before = scene.channels[voxIdx - 1].mix.fader;
  const plan = planFromRules('vocals way down', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    const after = next.channels[voxIdx - 1].mix.fader;
    ok('fader moved down significantly', after < before - 0.05, `before=${before} after=${after}`);
  }
});

run('rules v2: phantom on the kick', () => {
  const kickIdx = scene.channels.findIndex((c) => /kick/i.test(c.config.name)) + 1;
  if (kickIdx === 0) {
    ok('demo has a kick channel', false);
    return;
  }
  const plan = planFromRules('phantom on the kick', scene);
  ok('plan exists', !!plan);
  ok('emits channel.setPhantom', plan?.steps[0]?.op.op === 'channel.setPhantom');
  ok('value=true', (plan?.steps[0]?.op as any)?.value === true);
});

run('rules v2: compress the kick at 4:1', () => {
  const kickIdx = scene.channels.findIndex((c) => /kick/i.test(c.config.name)) + 1;
  if (kickIdx === 0) {
    ok('demo has a kick channel', false);
    return;
  }
  const plan = planFromRules('compress the kick at 4:1', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const dynOnOps = plan.steps.filter((s) => s.op.op === 'channel.setDynOn');
    const dynOps = plan.steps.filter((s) => s.op.op === 'channel.setDyn');
    ok('emits setDynOn', dynOnOps.length > 0);
    ok('emits setDyn with ratio 4.0', dynOps.some((s) => (s.op as any).ratio === '4.0'));
  }
});

run('rules v2: gate the kick at -45', () => {
  const kickIdx = scene.channels.findIndex((c) => /kick/i.test(c.config.name)) + 1;
  if (kickIdx === 0) {
    ok('demo has a kick channel', false);
    return;
  }
  const plan = planFromRules('gate the kick at -45 dB', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const onOps = plan.steps.filter((s) => s.op.op === 'channel.setGateOn');
    const gateOps = plan.steps.filter((s) => s.op.op === 'channel.setGate');
    ok('emits setGateOn', onOps.length > 0);
    ok('emits setGate with thr=-45', gateOps.some((s) => (s.op as any).thr === -45));
  }
});

// v2 fix: unit-less thresholds. Previously "at -45" / "-20 thr" (no "dB")
// silently dropped the threshold because the regex required a trailing unit.
// The db-optional fallbacks now capture them while still keeping ratios
// ("4:1") and times ("200 ms") out of the threshold slot.
run('rules v2 fix: gate the kick at -45 (no unit)', () => {
  const plan = planFromRules('gate the kick at -45', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const gateOps = plan.steps.filter((s) => s.op.op === 'channel.setGate');
    ok('captures thr=-45 without a unit', gateOps.some((s) => (s.op as any).thr === -45));
  }
});

run('rules v2 fix: compress the kick with -20 thr (no unit)', () => {
  const plan = planFromRules('compress the kick with -20 thr', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const dynOps = plan.steps.filter((s) => s.op.op === 'channel.setDyn');
    ok('captures thr=-20 without a unit', dynOps.some((s) => (s.op as any).thr === -20));
  }
});

run('rules v2 fix: compress the kick at -18 (no unit)', () => {
  const plan = planFromRules('compress the kick at -18', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const dynOps = plan.steps.filter((s) => s.op.op === 'channel.setDyn');
    ok('captures thr=-18 without a unit', dynOps.some((s) => (s.op as any).thr === -18));
  }
});

run('rules v2 fix: ratio "4:1" is not misread as a threshold', () => {
  const plan = planFromRules('compress the kick at 4:1', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const dynOps = plan.steps.filter((s) => s.op.op === 'channel.setDyn');
    ok('ratio 4.0 set', dynOps.some((s) => (s.op as any).ratio === '4.0'));
    ok('no bogus threshold from the ratio digits', dynOps.every((s) => (s.op as any).thr === undefined));
  }
});

run('rules v2: boost the lows on bass', () => {
  const bassIdx = scene.channels.findIndex((c) => /bass/i.test(c.config.name)) + 1;
  if (bassIdx === 0) {
    ok('demo has a bass channel', false);
    return;
  }
  const plan = planFromRules('boost the lows on bass', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const eqOps = plan.steps.filter((s) => s.op.op === 'channel.setEqBand');
    ok('emits setEqBand', eqOps.length > 0);
    const op0 = eqOps[0]?.op as any;
    ok('positive gain on band 1', op0?.band === 1 && op0?.g > 0);
  }
});

run('rules v2: cut the highs on the kick', () => {
  const kickIdx = scene.channels.findIndex((c) => /kick/i.test(c.config.name)) + 1;
  if (kickIdx === 0) {
    ok('demo has a kick channel', false);
    return;
  }
  const plan = planFromRules('cut the highs on the kick', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const eqOps = plan.steps.filter((s) => s.op.op === 'channel.setEqBand');
    const op0 = eqOps[0]?.op as any;
    ok('negative gain on band 4', op0?.band === 4 && op0?.g < 0);
  }
});

run('rules v2: send vocals to bus 3 at -6 dB', () => {
  const plan = planFromRules('send vocals to bus 3 at -6 dB', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const sendOnOps = plan.steps.filter((s) => s.op.op === 'channel.setSendOn');
    const sendLvlOps = plan.steps.filter((s) => s.op.op === 'channel.setSendLevel');
    ok('emits setSendOn', sendOnOps.length > 0);
    ok('all to bus 3', sendOnOps.every((s) => (s.op as any).bus === 3));
    ok('emits setSendLevel', sendLvlOps.length > 0);
  }
});

run('rules v2: fire cue 1', () => {
  const plan = planFromRules('fire cue 1', scene);
  ok('plan exists', !!plan);
  ok('emits cue.fire', plan?.steps[0]?.op.op === 'cue.fire');
});

run('rules v2: article tolerance — "the kick" matches kick channel', () => {
  const kickIdx = scene.channels.findIndex((c) => /kick/i.test(c.config.name)) + 1;
  if (kickIdx === 0) {
    ok('demo has a kick channel', false);
    return;
  }
  const plan = planFromRules('color the kick green', scene);
  ok('plan exists', !!plan);
  ok('targets kick only', plan?.steps.length === 1 && (plan.steps[0].op as any).idx === kickIdx);
});

run('rules v2: trim ch 1 +6', () => {
  const plan = planFromRules('trim ch 1 to +6 dB', scene);
  ok('plan exists', !!plan);
  ok('emits setPreampTrim', plan?.steps[0]?.op.op === 'channel.setPreampTrim');
  ok('value=6', (plan?.steps[0]?.op as any)?.value === 6);
});

// ---------------------------------------------------------------------------
// v3 — pan + polarity (added with the latest rules-engine round).
// ---------------------------------------------------------------------------

run('rules v3: pan kick hard left', () => {
  const kickIdx = scene.channels.findIndex((c) => /kick/i.test(c.config.name)) + 1;
  if (kickIdx === 0) {
    ok('demo has a kick channel', false);
    return;
  }
  const plan = planFromRules('pan kick hard left', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('exactly one op', plan.steps.length === 1);
    ok('emits channel.setPan', plan.steps[0].op.op === 'channel.setPan');
    ok('targets kick', (plan.steps[0].op as any).idx === kickIdx);
    ok('value = -100 (hard left)', (plan.steps[0].op as any).value === -100);
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    ok('scene pan landed at -100', next.channels[kickIdx - 1].mix.pan === -100);
  }
});

run('rules v3: center the bass', () => {
  const bassIdx = scene.channels.findIndex((c) => /bass/i.test(c.config.name)) + 1;
  if (bassIdx === 0) {
    ok('demo has a bass channel', false);
    return;
  }
  const plan = planFromRules('center the bass', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits channel.setPan', plan.steps[0].op.op === 'channel.setPan');
    ok('value = 0 (center)', (plan.steps[0].op as any).value === 0);
  }
});

run('rules v3: pan ch 5 to 50 right', () => {
  const plan = planFromRules('pan ch 5 to 50 right', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits channel.setPan', plan.steps[0].op.op === 'channel.setPan');
    ok('targets ch 5', (plan.steps[0].op as any).idx === 5);
    ok('value = +50 (right)', (plan.steps[0].op as any).value === 50);
  }
});

run('rules v3: pan vocals slightly left', () => {
  const voxIdx = scene.channels.findIndex((c) => /vox|vocal|lead/i.test(c.config.name)) + 1;
  if (voxIdx === 0) {
    ok('demo has a vocal channel', false);
    return;
  }
  const plan = planFromRules('pan vocals slightly left', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits channel.setPan', plan.steps[0].op.op === 'channel.setPan');
    ok('value = -25 (slightly left)', (plan.steps[0].op as any).value === -25);
  }
});

run('rules v3: pan shorthand "L25"', () => {
  const plan = planFromRules('pan ch 3 L25', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits channel.setPan', plan.steps[0].op.op === 'channel.setPan');
    ok('targets ch 3', (plan.steps[0].op as any).idx === 3);
    ok('value = -25', (plan.steps[0].op as any).value === -25);
  }
});

run('rules v3: pan halfway right', () => {
  const plan = planFromRules('pan ch 7 halfway right', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('value = +50', (plan.steps[0].op as any).value === 50);
  }
});

run('rules v3: pan bare "left" → 75', () => {
  // No magnitude qualifier: pick a sensible default (75) — clearly off-
  // center but not pinned, matching the "panned left" idiom.
  const plan = planFromRules('pan ch 8 left', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('value = -75', (plan.steps[0].op as any).value === -75);
  }
});

run('rules v3: pan all drums hard left + right symmetry', () => {
  const plan = planFromRules('pan drums hard left', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('all ops are channel.setPan', plan.steps.every((s) => s.op.op === 'channel.setPan'));
    ok('every value is -100', plan.steps.every((s) => (s.op as any).value === -100));
  }
});

run('rules v3: pan applies clamping to >100', () => {
  const plan = planFromRules('pan ch 1 250 right', scene);
  ok('plan exists', !!plan);
  if (plan) {
    // The matcher caps numeric magnitudes at 100 before emitting the op.
    ok('value clamped to 100', (plan.steps[0].op as any).value === 100);
  }
});

run('rules v3: flip phase on the kick', () => {
  const kickIdx = scene.channels.findIndex((c) => /kick/i.test(c.config.name)) + 1;
  if (kickIdx === 0) {
    ok('demo has a kick channel', false);
    return;
  }
  const plan = planFromRules('flip phase on the kick', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits channel.setPolarity', plan.steps[0].op.op === 'channel.setPolarity');
    ok('targets kick', (plan.steps[0].op as any).idx === kickIdx);
    ok('value = true (inverted)', (plan.steps[0].op as any).value === true);
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    ok('preamp.invert = true', next.channels[kickIdx - 1].preamp.invert === true);
  }
});

run('rules v3: invert polarity on snare', () => {
  // Demo scene uses "Snr Top" / "Snr Bot"; the role-pattern dictionary maps
  // both onto the "snare" word.
  const snareCount = scene.channels.filter((c) => /snr|snare/i.test(c.config.name)).length;
  if (snareCount === 0) {
    ok('demo has snare channels', false);
    return;
  }
  const plan = planFromRules('invert polarity on snare', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('every op is channel.setPolarity',
      plan.steps.every((s) => s.op.op === 'channel.setPolarity'));
    ok('every value = true', plan.steps.every((s) => (s.op as any).value === true));
    ok('matches every snare channel in demo', plan.steps.length === snareCount);
  }
});

run('rules v3: phase normal on ch 4', () => {
  const plan = planFromRules('phase normal on ch 4', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits channel.setPolarity', plan.steps[0].op.op === 'channel.setPolarity');
    ok('targets ch 4', (plan.steps[0].op as any).idx === 4);
    ok('value = false (normal)', (plan.steps[0].op as any).value === false);
  }
});

run('rules v3: Ø shorthand', () => {
  const plan = planFromRules('Ø ch 6', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits channel.setPolarity', plan.steps[0].op.op === 'channel.setPolarity');
    ok('value = true', (plan.steps[0].op as any).value === true);
  }
});

run('rules v3: compound — pan kick left and flip phase', () => {
  const kickIdx = scene.channels.findIndex((c) => /kick/i.test(c.config.name)) + 1;
  if (kickIdx === 0) {
    ok('demo has a kick channel', false);
    return;
  }
  // "pan kick hard left and flip the phase" — pronoun resolution bridges the
  // two clauses in our existing pipeline.
  const plan = planFromRules('pan kick hard left and flip the phase on it', scene);
  ok('plan exists', !!plan);
  if (plan) {
    const panOps = plan.steps.filter((s) => s.op.op === 'channel.setPan');
    const polOps = plan.steps.filter((s) => s.op.op === 'channel.setPolarity');
    ok('pan op present', panOps.length === 1);
    ok('polarity op present', polOps.length === 1);
    ok('both target kick',
      (panOps[0].op as any).idx === kickIdx && (polOps[0].op as any).idx === kickIdx);
  }
});

run('rules v3: pan does not shadow fader matcher for "ch 1 to -10 dB"', () => {
  // Regression: panMatcher comes before faderMatcher in the registry. Make
  // sure plain dB targets still hit the fader path, not the pan path.
  const plan = planFromRules('set ch 1 to -10 dB', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits channel.setFader', plan.steps[0].op.op === 'channel.setFader');
  }
});

// ---------------------------------------------------------------------------
// v4 — main / matrix / automix / mute-group toggle / DCA name / unassign.
// Added with the bus-and-master rules-engine round.
// ---------------------------------------------------------------------------

run('rules v4: main fader to -3 dB', () => {
  const plan = planFromRules('main to -3 dB', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('exactly one op', plan.steps.length === 1);
    ok('emits main.setStFader', plan.steps[0].op.op === 'main.setStFader');
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    // -3 dB is below unity (0.75); verify it landed in [0, 0.75).
    ok('main fader moved below unity', next.main.st.mix.fader < 0.75 && next.main.st.mix.fader > 0);
  }
});

run('rules v4: lower the main (magnitude phrase)', () => {
  const before = scene.main.st.mix.fader;
  const plan = planFromRules('lower the main', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits main.setStFader', plan.steps[0].op.op === 'main.setStFader');
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    ok('main fader dropped relative to before', next.main.st.mix.fader < before);
  }
});

run('rules v4: mute the main', () => {
  const plan = planFromRules('mute the main', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits main.setStMute', plan.steps[0].op.op === 'main.setStMute');
    ok('value=true', (plan.steps[0].op as any).value === true);
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    // mix.on === false means "muted" in the M32R model.
    ok('main.st.mix.on === false', next.main.st.mix.on === false);
  }
});

run('rules v4: unmute the main', () => {
  const plan = planFromRules('unmute the main', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits main.setStMute', plan.steps[0].op.op === 'main.setStMute');
    ok('value=false', (plan.steps[0].op as any).value === false);
  }
});

run('rules v4: mute mono', () => {
  const plan = planFromRules('mute mono', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits main.setMMute (mono)', plan.steps[0].op.op === 'main.setMMute');
    ok('value=true', (plan.steps[0].op as any).value === true);
  }
});

run('rules v4: mono to unity', () => {
  const plan = planFromRules('mono fader to unity', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits main.setMFader', plan.steps[0].op.op === 'main.setMFader');
    // Unity = 0 dB → 0.75 fader value.
    ok('value at 0.75', Math.abs((plan.steps[0].op as any).value - 0.75) < 1e-9);
  }
});

run('rules v4: matrix 1 to -6 dB', () => {
  const plan = planFromRules('matrix 1 to -6 dB', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits matrix.setFader', plan.steps[0].op.op === 'matrix.setFader');
    ok('targets matrix 1', (plan.steps[0].op as any).idx === 1);
    const { scene: next } = applyAgentSteps(scene, plan.steps);
    ok('matrix 1 fader landed', typeof next.matrices[0].mix.fader === 'number');
  }
});

run('rules v4: mute matrix 2', () => {
  const plan = planFromRules('mute matrix 2', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits matrix.setMute', plan.steps[0].op.op === 'matrix.setMute');
    ok('targets matrix 2', (plan.steps[0].op as any).idx === 2);
    ok('value=true', (plan.steps[0].op as any).value === true);
  }
});

run('rules v4: name matrix 1 IEM 1', () => {
  const plan = planFromRules('name matrix 1 IEM 1', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits matrix.setName', plan.steps[0].op.op === 'matrix.setName');
    ok('targets matrix 1', (plan.steps[0].op as any).idx === 1);
    ok('value contains IEM', String((plan.steps[0].op as any).value).includes('IEM'));
  }
});

run('rules v4: rename matrix 3 to Drum Sub', () => {
  const plan = planFromRules('rename matrix 3 to Drum Sub', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits matrix.setName', plan.steps[0].op.op === 'matrix.setName');
    ok('targets matrix 3', (plan.steps[0].op as any).idx === 3);
    ok('name = "Drum Sub"', (plan.steps[0].op as any).value === 'Drum Sub');
  }
});

run('rules v4: enable automix', () => {
  const plan = planFromRules('enable automix', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits automix.setEnable', plan.steps[0].op.op === 'automix.setEnable');
    ok('value=true', (plan.steps[0].op as any).value === true);
  }
});

run('rules v4: disable automix', () => {
  const plan = planFromRules('disable automix', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits automix.setEnable', plan.steps[0].op.op === 'automix.setEnable');
    ok('value=false', (plan.steps[0].op as any).value === false);
  }
});

run('rules v4: automix off', () => {
  const plan = planFromRules('automix off', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits automix.setEnable', plan.steps[0].op.op === 'automix.setEnable');
    ok('value=false', (plan.steps[0].op as any).value === false);
  }
});

run('rules v4: engage mute group 3', () => {
  const plan = planFromRules('engage mute group 3', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits mutegroup.set', plan.steps[0].op.op === 'mutegroup.set');
    ok('group=3', (plan.steps[0].op as any).group === 3);
    ok('value=true (engaged)', (plan.steps[0].op as any).value === true);
  }
});

run('rules v4: release mute group 1', () => {
  const plan = planFromRules('release mute group 1', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits mutegroup.set', plan.steps[0].op.op === 'mutegroup.set');
    ok('group=1', (plan.steps[0].op as any).group === 1);
    ok('value=false (released)', (plan.steps[0].op as any).value === false);
  }
});

run('rules v4: mute group 4 on', () => {
  const plan = planFromRules('mute group 4 on', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits mutegroup.set', plan.steps[0].op.op === 'mutegroup.set');
    ok('group=4', (plan.steps[0].op as any).group === 4);
    ok('value=true', (plan.steps[0].op as any).value === true);
  }
});

run('rules v4: MG 2 off', () => {
  const plan = planFromRules('MG 2 off', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits mutegroup.set', plan.steps[0].op.op === 'mutegroup.set');
    ok('group=2', (plan.steps[0].op as any).group === 2);
    ok('value=false', (plan.steps[0].op as any).value === false);
  }
});

run('rules v4: kill mute group 5', () => {
  const plan = planFromRules('kill mute group 5', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits mutegroup.set', plan.steps[0].op.op === 'mutegroup.set');
    ok('value=true (kill = engage = mute)', (plan.steps[0].op as any).value === true);
  }
});

run('rules v4: name DCA 1 Drums', () => {
  const plan = planFromRules('name dca 1 Drums', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits dca.setName', plan.steps[0].op.op === 'dca.setName');
    ok('idx=1', (plan.steps[0].op as any).idx === 1);
    ok('value=Drums', (plan.steps[0].op as any).value === 'Drums');
  }
});

run('rules v4: rename DCA 4 to Vocals', () => {
  const plan = planFromRules('rename dca 4 to Vocals', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits dca.setName', plan.steps[0].op.op === 'dca.setName');
    ok('idx=4', (plan.steps[0].op as any).idx === 4);
    ok('value=Vocals', (plan.steps[0].op as any).value === 'Vocals');
  }
});

run('rules v4: remove drums from DCA 1', () => {
  // Setup: assign drums to DCA 1 first so we can verify removal.
  const setupPlan = planFromRules('put drums on dca 1', scene);
  ok('setup plan exists', !!setupPlan);
  if (!setupPlan) return;
  const { scene: withDrums } = applyAgentSteps(scene, setupPlan.steps);
  // Confirm at least one drum channel has DCA1 set.
  const drumIdx = withDrums.channels.findIndex((c) => c.grp.dca[0] === '1') + 1;
  ok('demo has at least one drum on DCA1', drumIdx > 0);

  // Now remove.
  const plan = planFromRules('remove drums from dca 1', withDrums);
  ok('plan exists', !!plan);
  if (plan) {
    ok('every step is channel.setDca with value:false',
      plan.steps.every((s) => s.op.op === 'channel.setDca' && (s.op as any).value === false));
    const { scene: next } = applyAgentSteps(withDrums, plan.steps);
    if (drumIdx > 0) {
      ok('drum channel DCA1 cleared', next.channels[drumIdx - 1].grp.dca[0] !== '1');
    }
  }
});

run('rules v4: unassign vocals from mute group 3', () => {
  // Setup: assign vocals to MG3 first.
  const setupPlan = planFromRules('put vocals on mute group 3', scene);
  if (!setupPlan) {
    ok('setup plan exists', false, 'demo lacks recognizable vocal channels');
    return;
  }
  const { scene: withVox } = applyAgentSteps(scene, setupPlan.steps);

  const plan = planFromRules('unassign vocals from mute group 3', withVox);
  ok('plan exists', !!plan);
  if (plan) {
    ok('every step is channel.setMuteGroup with value:false',
      plan.steps.every((s) => s.op.op === 'channel.setMuteGroup' && (s.op as any).value === false));
  }
});

run('rules v4: take bass off DCA 2', () => {
  const plan = planFromRules('take bass off DCA 2', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('emits channel.setDca with value:false',
      plan.steps.every((s) => s.op.op === 'channel.setDca' && (s.op as any).value === false));
    ok('all dca=2', plan.steps.every((s) => (s.op as any).dca === 2));
  }
});

run('rules v4: regression — "set ch 1 to -10 dB" still hits fader path', () => {
  // The new main / matrix / automix / unassign matchers must NOT shadow
  // the existing fader path for non-main / non-matrix channel commands.
  const plan = planFromRules('set ch 1 to -10 dB', scene);
  ok('plan exists', !!plan);
  ok('emits channel.setFader (not main/matrix)',
    plan?.steps[0].op.op === 'channel.setFader');
});

run('rules v4: regression — "put drums on dca 1" still assigns', () => {
  // The unassign matcher uses a strict verb dictionary (remove / unassign
  // / take / drop / pull / get rid of). "put on" must still flow to
  // dcaMatcher with value:true.
  const plan = planFromRules('put drums on dca 1', scene);
  ok('plan exists', !!plan);
  if (plan) {
    ok('every step is channel.setDca with value:true',
      plan.steps.every((s) => s.op.op === 'channel.setDca' && (s.op as any).value === true));
  }
});

// ---------------------------------------------------------------------------
// Skill variable substitution — pure helpers, no Scene dependency.
// ---------------------------------------------------------------------------

run('skills: extractVariables — single var', () => {
  const vars = extractVariables('color $range red');
  ok('one variable', vars.length === 1);
  ok('name = range', vars[0] === 'range');
});

run('skills: extractVariables — multiple distinct vars in order', () => {
  const vars = extractVariables('color $range $color and send to bus $bus');
  ok('three variables', vars.length === 3);
  ok('order: range, color, bus',
    vars[0] === 'range' && vars[1] === 'color' && vars[2] === 'bus');
});

run('skills: extractVariables — duplicates collapse to first-seen order', () => {
  const vars = extractVariables('$color, then more $color, then $shade');
  ok('two distinct names', vars.length === 2);
  ok('color before shade', vars[0] === 'color' && vars[1] === 'shade');
});

run('skills: extractVariables — escaped \\$ is skipped', () => {
  const vars = extractVariables('the price was \\$50 but $range is real');
  ok('one variable', vars.length === 1);
  ok('name = range', vars[0] === 'range');
});

run('skills: extractVariables — no false positives on $5 / $$', () => {
  const vars = extractVariables('cost $5 and $$ leftover');
  ok('no variables matched', vars.length === 0);
});

run('skills: hasVariables — true / false / escaped', () => {
  ok('plain has var', hasVariables('color $x red'));
  ok('no var → false', !hasVariables('color drums red'));
  ok('only escape → false', !hasVariables('the price is \\$50'));
});

run('skills: substituteVariables — basic + repeated', () => {
  const out = substituteVariables('color $range red and pan $range left', {
    range: '1-8',
  });
  ok('every $range replaced', out === 'color 1-8 red and pan 1-8 left');
});

run('skills: substituteVariables — missing value is left literal', () => {
  const out = substituteVariables('color $range $color', { range: '1-8' });
  ok('range replaced', out.startsWith('color 1-8 '));
  ok('color preserved', out.endsWith(' $color'));
});

run('skills: substituteVariables — empty value substitutes empty', () => {
  // Empty-string is a deliberate caller signal ("elide this clause"), not a
  // missing-value condition. We verify the helper distinguishes the two.
  const out = substituteVariables('a $x b', { x: '' });
  ok('empty string substituted', out === 'a  b');
});

run('skills: substituteVariables — escape unescapes round-trip', () => {
  // `\$range` should pass through as a literal `$range` regardless of what's
  // in `values`, so a saved prompt that documents its variable syntax in
  // free text isn't mangled at substitute time.
  const out = substituteVariables('use \\$range to target channels', { range: '1-8' });
  ok('escape produced literal $range', out === 'use $range to target channels');
});

run('skills: substituteVariables — adjacent vars survive replacement', () => {
  // Defends against accidental over-eager regex consumption — `$a$b` should
  // resolve to two independent substitutions, not be misread as `$a` with
  // `$b` in the trailing junk.
  const out = substituteVariables('$a$b done', { a: 'X', b: 'Y' });
  ok('both substituted with no overlap', out === 'XY done');
});

run('skills: extract+substitute round-trip on a realistic prompt', () => {
  const prompt =
    'color ch $range $color and put them on dca $dca and send to bus $bus at -6 dB';
  const vars = extractVariables(prompt);
  ok('found 4 variables', vars.length === 4);
  const filled = substituteVariables(prompt, {
    range: '1-8', color: 'red', dca: '1', bus: '3',
  });
  ok(
    'fully substituted',
    filled ===
      'color ch 1-8 red and put them on dca 1 and send to bus 3 at -6 dB'
  );
});

// ---------------------------------------------------------------------------
// LLM op validator — pure function, exercises the strict schema gate that
// catches hallucinated op names + out-of-range values from small models
// before they reach the apply layer. Added with v1.15 quality pass.
// ---------------------------------------------------------------------------

import { validateOpForTest as validateOp } from './llm';

run('llm validator: accepts valid channel.setName', () => {
  const r = validateOp({ op: 'channel.setName', idx: 5, value: 'Lead Vox' });
  ok('returns ok', 'ok' in r);
});

run('llm validator: rejects unknown op name', () => {
  const r = validateOp({ op: 'channel.fader.set', idx: 1, value: 0.5 });
  ok('returns error', 'error' in r);
  if ('error' in r) {
    ok('error mentions unknown op', r.error.includes('unknown op'));
  }
});

run('llm validator: rejects out-of-range channel idx', () => {
  const r = validateOp({ op: 'channel.setMute', idx: 99, value: true });
  ok('returns error', 'error' in r);
  if ('error' in r) ok('error mentions idx', r.error.includes('idx'));
});

run('llm validator: rejects channel.setFader with value > 1', () => {
  const r = validateOp({ op: 'channel.setFader', idx: 1, value: 5 });
  ok('returns error', 'error' in r);
  if ('error' in r) ok('error mentions 0..1', r.error.includes('0..1'));
});

run('llm validator: rejects bad color code', () => {
  const r = validateOp({ op: 'channel.setColor', idx: 1, value: 'PURPLE' });
  ok('returns error', 'error' in r);
});

run('llm validator: accepts color code with i suffix', () => {
  const r = validateOp({ op: 'channel.setColor', idx: 1, value: 'WHi' });
  ok('returns ok', 'ok' in r);
});

run('llm validator: rejects bus.setSendOn that uses bus instead of matrix', () => {
  // The system prompt is explicit that buses send to matrices; if the model
  // emits `bus` here we want to reject so the retry loop catches it.
  const r = validateOp({ op: 'bus.setSendOn', idx: 1, bus: 5, value: true });
  ok('returns error (matrix missing)', 'error' in r);
});

run('llm validator: accepts bus.setSendOn with matrix field', () => {
  const r = validateOp({ op: 'bus.setSendOn', idx: 1, matrix: 3, value: true });
  ok('returns ok', 'ok' in r);
});

run('llm validator: accepts channel.setEqBand with optional fields', () => {
  const r = validateOp({ op: 'channel.setEqBand', idx: 1, band: 2, type: 'PEQ', f: 800, g: 3, q: 1.4 });
  ok('returns ok', 'ok' in r);
});

run('llm validator: rejects channel.setEqBand with invalid type', () => {
  const r = validateOp({ op: 'channel.setEqBand', idx: 1, band: 2, type: 'BLAHCUT' });
  ok('returns error', 'error' in r);
});

run('llm validator: accepts channel.setDyn with valid ratio string', () => {
  const r = validateOp({ op: 'channel.setDyn', idx: 1, mode: 'COMP', thr: -18, ratio: '4.0', attack: 10 });
  ok('returns ok', 'ok' in r);
});

run('llm validator: rejects channel.setDyn with non-snapped ratio', () => {
  // 4.5 isn't in the M32R ratio set. Catching this in the validator keeps
  // hallucinated half-step values out of the apply layer.
  const r = validateOp({ op: 'channel.setDyn', idx: 1, ratio: '4.5' });
  ok('returns error', 'error' in r);
});

run('llm validator: accepts library.recallSlot at slot 0 (init)', () => {
  const r = validateOp({ op: 'library.recallSlot', slot: 0 });
  ok('returns ok', 'ok' in r);
});

run('llm validator: rejects library.recallSlot with negative slot', () => {
  const r = validateOp({ op: 'library.recallSlot', slot: -1 });
  ok('returns error', 'error' in r);
});

run('llm validator: rejects non-object', () => {
  const r1 = validateOp(null);
  const r2 = validateOp('hello');
  ok('null rejected', 'error' in r1);
  ok('string rejected', 'error' in r2);
});

run('llm validator: rejects op with missing discriminator', () => {
  const r = validateOp({ idx: 1, value: 'x' });
  ok('returns error', 'error' in r);
});

run('llm validator: accepts main.setStFader (no idx required)', () => {
  const r = validateOp({ op: 'main.setStFader', value: 0.75 });
  ok('returns ok', 'ok' in r);
});

run('llm validator: accepts cue.add with all fields omitted', () => {
  // cue.add fields are all optional in types.ts, so a bare op is valid.
  const r = validateOp({ op: 'cue.add' });
  ok('returns ok', 'ok' in r);
});

run('llm validator: accepts fx.setSlotType with valid algorithm', () => {
  const r = validateOp({ op: 'fx.setSlotType', idx: 1, value: 'HALL' });
  ok('returns ok', 'ok' in r);
});

run('llm validator: rejects fx.setSlotType with bogus algorithm', () => {
  const r = validateOp({ op: 'fx.setSlotType', idx: 1, value: 'PLATE_REVERB' });
  ok('returns error', 'error' in r);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
