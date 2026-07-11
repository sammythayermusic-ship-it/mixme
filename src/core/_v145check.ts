// Standalone v1.45 verifier — runs only the new pacing-thirds suite without
// going through the giant smoke harness (which has a pre-existing v1.42
// CSV column-count mismatch unrelated to this change).
import {
  pacingThirds,
  pacingThirdsFromGaps,
  fmtPacingThirdsDelta,
  pacingHalves,
  PACING_THIRDS_MIN_GAPS,
  PACING_THIRDS_EVEN_TOLERANCE_MS,
} from './showStats';

function eq(a: unknown, b: unknown, msg: string) {
  if (a !== b) throw new Error(`${msg}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
}

// Constants
eq(PACING_THIRDS_MIN_GAPS, 6, 'min gaps');
eq(PACING_THIRDS_EVEN_TOLERANCE_MS, 500, 'tol');

// Empty
{
  const r = pacingThirds({ entries: [], cap: 100 } as any);
  eq(r.direction, 'insufficient', 'empty.direction');
  eq(r.count, 0, 'empty.count');
}

// Decelerating: 7 cues
{
  const log: any = { cap: 100, entries: [
    { id:'a', firedAt:0,     showElapsed:0, kind:'cue', label:'A' },
    { id:'b', firedAt:1000,  showElapsed:0, kind:'cue', label:'B' },
    { id:'c', firedAt:4000,  showElapsed:0, kind:'cue', label:'C' },
    { id:'d', firedAt:10000, showElapsed:0, kind:'cue', label:'D' },
    { id:'e', firedAt:20000, showElapsed:0, kind:'cue', label:'E' },
    { id:'f', firedAt:35000, showElapsed:0, kind:'cue', label:'F' },
    { id:'g', firedAt:56000, showElapsed:0, kind:'cue', label:'G' },
  ]};
  const r = pacingThirds(log);
  eq(r.direction, 'decelerating', 'dec.direction');
  eq(r.firstThird.medianGapMs, 1000, 'dec.first');
  eq(r.middleThird.medianGapMs, 6000, 'dec.middle');
  eq(r.lastThird.medianGapMs, 15000, 'dec.last');
  eq(r.deltaMs, 14000, 'dec.delta');
}

// Accelerating
{
  const log: any = { cap: 100, entries: [
    { id:'a', firedAt:0,     showElapsed:0, kind:'cue', label:'A' },
    { id:'b', firedAt:21000, showElapsed:0, kind:'cue', label:'B' },
    { id:'c', firedAt:36000, showElapsed:0, kind:'cue', label:'C' },
    { id:'d', firedAt:46000, showElapsed:0, kind:'cue', label:'D' },
    { id:'e', firedAt:52000, showElapsed:0, kind:'cue', label:'E' },
    { id:'f', firedAt:55000, showElapsed:0, kind:'cue', label:'F' },
    { id:'g', firedAt:56000, showElapsed:0, kind:'cue', label:'G' },
  ]};
  const r = pacingThirds(log);
  eq(r.direction, 'accelerating', 'acc.direction');
  eq(r.deltaMs, -14000, 'acc.delta');
}

// Saggy-middle: same shape gives 'even' on halves
{
  const log: any = { cap: 100, entries: [
    { id:'a', firedAt:0,     showElapsed:0, kind:'cue', label:'A' },
    { id:'b', firedAt:1000,  showElapsed:0, kind:'cue', label:'B' },
    { id:'c', firedAt:2000,  showElapsed:0, kind:'cue', label:'C' },
    { id:'d', firedAt:32000, showElapsed:0, kind:'cue', label:'D' },
    { id:'e', firedAt:62000, showElapsed:0, kind:'cue', label:'E' },
    { id:'f', firedAt:63000, showElapsed:0, kind:'cue', label:'F' },
    { id:'g', firedAt:64000, showElapsed:0, kind:'cue', label:'G' },
  ]};
  const r = pacingThirds(log);
  eq(r.direction, 'saggy-middle', 'saggy.direction');
  eq(r.firstThird.medianGapMs, 1000, 'saggy.first');
  eq(r.middleThird.medianGapMs, 30000, 'saggy.middle');
  eq(r.lastThird.medianGapMs, 1000, 'saggy.last');
  const h = pacingHalves(log);
  eq(h.direction, 'even', 'halves on saggy = even');
}

// Peak-middle
{
  const log: any = { cap: 100, entries: [
    { id:'a', firedAt:0,      showElapsed:0, kind:'cue', label:'A' },
    { id:'b', firedAt:30000,  showElapsed:0, kind:'cue', label:'B' },
    { id:'c', firedAt:60000,  showElapsed:0, kind:'cue', label:'C' },
    { id:'d', firedAt:61000,  showElapsed:0, kind:'cue', label:'D' },
    { id:'e', firedAt:62000,  showElapsed:0, kind:'cue', label:'E' },
    { id:'f', firedAt:92000,  showElapsed:0, kind:'cue', label:'F' },
    { id:'g', firedAt:122000, showElapsed:0, kind:'cue', label:'G' },
  ]};
  const r = pacingThirds(log);
  eq(r.direction, 'peak-middle', 'peak.direction');
}

// Mixed: one transition flat, one clears
{
  const log: any = { cap: 100, entries: [
    { id:'a', firedAt:0,     showElapsed:0, kind:'cue', label:'A' },
    { id:'b', firedAt:1000,  showElapsed:0, kind:'cue', label:'B' },
    { id:'c', firedAt:2000,  showElapsed:0, kind:'cue', label:'C' },
    { id:'d', firedAt:3000,  showElapsed:0, kind:'cue', label:'D' },
    { id:'e', firedAt:4000,  showElapsed:0, kind:'cue', label:'E' },
    { id:'f', firedAt:34000, showElapsed:0, kind:'cue', label:'F' },
    { id:'g', firedAt:64000, showElapsed:0, kind:'cue', label:'G' },
  ]};
  const r = pacingThirds(log);
  eq(r.direction, 'mixed', 'mixed.direction');
}

// Even via span
{
  const log: any = { cap: 100, entries: [
    { id:'a', firedAt:0,    showElapsed:0, kind:'cue', label:'A' },
    { id:'b', firedAt:1000, showElapsed:0, kind:'cue', label:'B' },
    { id:'c', firedAt:2000, showElapsed:0, kind:'cue', label:'C' },
    { id:'d', firedAt:3100, showElapsed:0, kind:'cue', label:'D' },
    { id:'e', firedAt:4200, showElapsed:0, kind:'cue', label:'E' },
    { id:'f', firedAt:5400, showElapsed:0, kind:'cue', label:'F' },
    { id:'g', firedAt:6700, showElapsed:0, kind:'cue', label:'G' },
  ]};
  const r = pacingThirds(log);
  eq(r.direction, 'even', 'even.direction');
}

// Tight tolerance flips
{
  const log: any = { cap: 100, entries: [
    { id:'a', firedAt:0,    showElapsed:0, kind:'cue', label:'A' },
    { id:'b', firedAt:1000, showElapsed:0, kind:'cue', label:'B' },
    { id:'c', firedAt:2000, showElapsed:0, kind:'cue', label:'C' },
    { id:'d', firedAt:3100, showElapsed:0, kind:'cue', label:'D' },
    { id:'e', firedAt:4200, showElapsed:0, kind:'cue', label:'E' },
    { id:'f', firedAt:5400, showElapsed:0, kind:'cue', label:'F' },
    { id:'g', firedAt:6700, showElapsed:0, kind:'cue', label:'G' },
  ]};
  const r = pacingThirds(log, 50);
  eq(r.direction, 'decelerating', 'tight-tol.direction');
}

// fmt cases
eq(fmtPacingThirdsDelta(null), '—', 'fmt null');
eq(fmtPacingThirdsDelta(undefined), '—', 'fmt undef');
eq(fmtPacingThirdsDelta(Number.NaN), '—', 'fmt NaN');
eq(fmtPacingThirdsDelta(0), '0 ms', 'fmt 0');
eq(fmtPacingThirdsDelta(180), '+180 ms', 'fmt 180');
eq(fmtPacingThirdsDelta(-180), '−180 ms', 'fmt -180');
eq(fmtPacingThirdsDelta(1500), '+1.50 s', 'fmt 1500');
eq(fmtPacingThirdsDelta(-2000), '−2.00 s', 'fmt -2000');

// pacingThirdsFromGaps matches log path
{
  const log: any = { cap: 100, entries: [
    { id:'a', firedAt:0,     showElapsed:0, kind:'cue', label:'A' },
    { id:'b', firedAt:1000,  showElapsed:0, kind:'cue', label:'B' },
    { id:'c', firedAt:4000,  showElapsed:0, kind:'cue', label:'C' },
    { id:'d', firedAt:10000, showElapsed:0, kind:'cue', label:'D' },
    { id:'e', firedAt:20000, showElapsed:0, kind:'cue', label:'E' },
    { id:'f', firedAt:35000, showElapsed:0, kind:'cue', label:'F' },
    { id:'g', firedAt:56000, showElapsed:0, kind:'cue', label:'G' },
  ]};
  const fromLog = pacingThirds(log);
  const fromGaps = pacingThirdsFromGaps([1000, 3000, 6000, 10000, 15000, 21000]);
  eq(fromLog.direction, fromGaps.direction, 'from-gaps direction parity');
  eq(fromLog.deltaMs, fromGaps.deltaMs, 'from-gaps delta parity');
}

// Below threshold
{
  const log: any = { cap: 100, entries: [
    { id:'a', firedAt:0,    showElapsed:0, kind:'cue', label:'A' },
    { id:'b', firedAt:1000, showElapsed:0, kind:'cue', label:'B' },
    { id:'c', firedAt:2000, showElapsed:0, kind:'cue', label:'C' },
    { id:'d', firedAt:3000, showElapsed:0, kind:'cue', label:'D' },
    { id:'e', firedAt:4000, showElapsed:0, kind:'cue', label:'E' },
    { id:'f', firedAt:5000, showElapsed:0, kind:'cue', label:'F' },
  ]};
  const r = pacingThirds(log);
  eq(r.direction, 'insufficient', '5-gap insufficient');
  eq(r.count, 5, '5-gap count');
  eq(r.firstThird.count, 2, 'thirds.first.count');
  eq(r.middleThird.count, 2, 'thirds.middle.count');
  eq(r.lastThird.count, 1, 'thirds.last.count');
}

// Junk firedAt filter
{
  const log: any = { cap: 100, entries: [
    { id:'a', firedAt:0,           showElapsed:0, kind:'cue', label:'A' },
    { id:'x', firedAt:Number.NaN,  showElapsed:0, kind:'cue', label:'JUNK' },
    { id:'b', firedAt:1000,        showElapsed:0, kind:'cue', label:'B' },
    { id:'y', firedAt:-500,        showElapsed:0, kind:'cue', label:'NEG' },
    { id:'c', firedAt:4000,        showElapsed:0, kind:'cue', label:'C' },
    { id:'d', firedAt:10000,       showElapsed:0, kind:'cue', label:'D' },
    { id:'e', firedAt:20000,       showElapsed:0, kind:'cue', label:'E' },
    { id:'f', firedAt:35000,       showElapsed:0, kind:'cue', label:'F' },
    { id:'g', firedAt:56000,       showElapsed:0, kind:'cue', label:'G' },
  ]};
  const r = pacingThirds(log);
  eq(r.count, 6, 'junk-filter count');
  eq(r.direction, 'decelerating', 'junk-filter direction');
}

console.log('v1.45 standalone checks: OK');
