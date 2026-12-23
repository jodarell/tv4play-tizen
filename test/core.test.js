'use strict';
const test = require('node:test');
const assert = require('node:assert');
const core = require('../src/core.js');

const vod = (o) => Object.assign({ isLive: null, epochTime: null, playhead: 0, duration: 2600, videoAd: null, adPlayhead: null, adBreakMarker: null }, o);
const live = (o) => Object.assign({ isLive: true, epochTime: 1000000, playhead: 3000, duration: 3001, videoAd: null, adPlayhead: null, adBreakMarker: null }, o);
const on = { coverLive: true };
const run = (t, time, breaks, options) => core.decide(core.currentAd(t, time, breaks || []), t, time, options || on);

test('reads break lists from a session and from live updates, ignoring broken entries', () => {
  assert.deepEqual(core.breaksFromSession({ trackingData: [{ breakStart: 0, breakEnd: 20, ads: [] }] }), [{ start: 0, end: 20 }]);
  assert.deepEqual(core.breaksFromSession({ adBreaks: [{ breakStart: 5, breakEnd: 5 }, null, { breakStart: '1', breakEnd: 2 }] }), []);
  assert.deepEqual(core.breaksFromSession({ data: 1 }), []);
  assert.deepEqual(core.breaksFromSession(null), []);
});

test('live updates repeat known breaks: they are added once', () => {
  const a = { start: 1, end: 2 }, b = { start: 5, end: 9 };
  assert.deepEqual(core.mergeBreaks([a], [{ start: 1, end: 2 }, b]), [a, b]);
});

test('programme: nothing happens', () => {
  assert.equal(run(vod(), 300, [{ start: 0, end: 20 }]).type, 'none');
  assert.equal(run(live(), 3000).type, 'none');
});

test('on demand: jumps to just past the end of the whole break', () => {
  const t = vod({ videoAd: { duration: 15 }, adPlayhead: 1, adBreakMarker: { id: '600', start: 580, end: 580 } });
  const a = run(t, 601, [{ start: 600, end: 690 }]);
  assert.equal(a.type, 'jump');
  assert.ok(a.to > 690 && a.to < 690.5);
});

test('on demand without a break list: jumps past the current ad', () => {
  const a = run(vod({ videoAd: { duration: 15 }, adPlayhead: 5 }), 605);
  assert.equal(a.type, 'jump');
  assert.ok(a.to > 615 && a.to < 615.5);
});

test('on demand: an ad of unknown length is covered, never guessed past', () => {
  assert.deepEqual(run(vod({ adBreakMarker: { id: '1', start: 580, end: 580 } }), 601), { type: 'cover', remaining: null });
});

test('live edge: covered, with the time left', () => {
  assert.deepEqual(run(live({ videoAd: { duration: 10 }, adPlayhead: 0 }), 3000, [{ start: 999990, end: 1000030 }]), { type: 'cover', remaining: 30 });
});

test('live, far enough behind: jumped. Not if the jump would end too close to live', () => {
  const breaks = [{ start: 999990, end: 1000030 }];
  const ad = { videoAd: { duration: 10 }, adPlayhead: 0 };
  assert.equal(run(live(Object.assign({ duration: 3030 + core.LIVE_MARGIN + 1 }, ad)), 500, breaks).to, 530 + core.PAST_END);
  assert.equal(run(live(Object.assign({ duration: 3030 + core.LIVE_MARGIN - 1 }, ad)), 500, breaks).type, 'cover');
});

test('live with only a marker: its end counts along the same line as playhead', () => {
  const t = live({ playhead: 274, duration: 275, adBreakMarker: { id: '280', start: 270, end: 290 } });
  assert.deepEqual(run(t, 284), { type: 'cover', remaining: 16 });
});

test('covering live ads can be switched off, and jumps that never land end in a cover', () => {
  const t = live({ adBreakMarker: { id: '1', start: 2990, end: 3010 } });
  assert.equal(run(t, 3000, [], { coverLive: false }).type, 'none');
  assert.equal(run(vod({ videoAd: { duration: 15 }, adPlayhead: 5 }), 605, [], { coverLive: true, jumpFailed: true }).type, 'cover');
});

test('formats the countdown', () => {
  assert.equal(core.formatTime(65.2), '1:06');
  assert.equal(core.formatTime(8), '0:08');
  assert.equal(core.formatTime(-3), '0:00');
});

test('after a jump, a state that still describes the old ad is not acted on', () => {
  const before = vod({ videoAd: { duration: 15 }, adPlayhead: 1, playhead: 40 });
  const jump = { to: 90.15, adPlayhead: before.adPlayhead, playhead: before.playhead };
  assert.equal(core.hasLanded(jump, before, 90.2, false), false);
  assert.equal(core.hasLanded(jump, vod({ adPlayhead: null, playhead: 40.1 }), 90.2, false), true);
  assert.equal(core.hasLanded(jump, vod({ videoAd: { duration: 10 }, adPlayhead: 0.15, playhead: 40 }), 90.2, false), true);
  assert.equal(core.hasLanded(jump, vod({ adPlayhead: null, playhead: 40.1 }), 90.2, true), false);
  assert.equal(core.hasLanded(jump, vod({ adPlayhead: 2, playhead: 40 }), 62, false), false);
});
