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

test('live with only a marker: its id says where in the video it starts, whatever the playhead says', () => {
  const marker = { id: '1853.372', start: 14766, end: 15126 }; // from a real break
  // The real playhead went from 17 to 28 s ahead and back during that break.
  [14789.8, 14811.9, 14834.7, 14834.3].forEach((playhead, i) => {
    const t = live({ playhead, duration: playhead + 1, adBreakMarker: marker, videoAd: { duration: 20 }, adPlayhead: 1 });
    const a = run(t, 1864.4 + i);
    assert.equal(a.type, 'cover');
    assert.ok(Math.abs(a.remaining - (348.972 - i)) < 0.001);
  });
});

test('live: a marker that starts somewhere else is not trusted, the current ad is', () => {
  const t = live({ adBreakMarker: { id: '50', start: 270, end: 290 }, videoAd: { duration: 20 }, adPlayhead: 5 });
  assert.deepEqual(run(t, 284), { type: 'cover', remaining: 15 });
});

test('live: a listed break that the app has not announced is found, but not after it has ended', () => {
  const t = live({ adBreakMarkers: [{ id: '999000', start: 0, end: 60 }, { id: '999990', start: 1000, end: 1060 }] });
  t.epochTime = 1e9 + 1000000;
  t.adBreakMarkers.forEach((m) => { m.id = String(1e9 + Number(m.id)); });
  const ad = core.currentAd(t, 500, [], null);
  assert.deepEqual([ad.remaining, ad.seenByApp], [50, false]);
  assert.equal(core.currentAd(t, 500, [], 495), null);
  t.epochTime -= 15;
  assert.equal(core.currentAd(t, 485, [], null), null);
  assert.equal(core.listedBreak(t, 485, null, 10).start, 490);
  assert.equal(core.listedBreak(t, 485, null, 2), null);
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
  assert.equal(core.hasLanded(jump, before, 90.2), false);
  assert.equal(core.hasLanded(jump, vod({ adPlayhead: null, playhead: 40.1 }), 90.2), true);
  assert.equal(core.hasLanded(jump, vod({ videoAd: { duration: 10 }, adPlayhead: 0.15, playhead: 40 }), 90.2), true);
  assert.equal(core.hasLanded(jump, vod({ adPlayhead: 2, playhead: 40 }), 62), false);
});

test('break list from a Yospace session', function () {
  var url = 'https://sim.tv4play.invalid/vod/yospace';
  var xml = require('../tools/fake-stream.js').create('vod', 0, false, 'yospace')(url).body;
  assert.deepEqual(core.breaksFromYospace(xml), [{ start: 0, end: 20 }, { start: 60, end: 90 }]);
  assert.equal(core.breaksFromYospace('<vmap:VMAP><vmap:AdBreak breakType="display"/></vmap:VMAP>'), null, 'a pause ad is no session');
  assert.equal(core.breaksFromYospace(xml.replace('<yospace:Stream ', '<yospace:Stream pdtstart="2026-12-23T12:00:00Z" ')), null, 'live is counted differently');
  assert.deepEqual(core.breaksFromYospace(xml.replace('timeOffset="00:01:00.000"', 'timeOffset="end"')), [{ start: 0, end: 20 }], 'unknown times are left out');
  assert.equal(core.breaksFromYospace(''), null);
});

test('a video that stands still after a jump is started again', function () {
  var watch = { time: 90, since: 0, moved: 0 };
  assert.equal(core.checkProgress(watch, 5900, 90, false, []), 'wait');
  assert.equal(core.checkProgress(watch, 6000, 90, false, []), 'kick');
  assert.equal(core.checkProgress(watch, 7000, 90, false, []), 'wait', 'gives the new attempt time');
  assert.equal(core.checkProgress(watch, 7200, 90.2, false, []), 'wait');
  assert.equal(core.checkProgress(watch, 9000, 91.6, false, []), 'moving');
});

test('a paused video or a new seek is not a stuck video', function () {
  var watch = { time: 90, since: 0, moved: 0 };
  assert.equal(core.checkProgress(watch, 60000, 90, true, []), 'wait');
  assert.equal(core.checkProgress(watch, 65000, 90, false, []), 'wait', 'time paused does not count');
  assert.equal(core.checkProgress(watch, 65900, 101, false, []), 'wait');
  assert.equal(core.checkProgress(watch, 71000, 101, false, []), 'wait', 'the seek started a new wait');
});

test('slow loading is not a stuck video', function () {
  var watch = { time: 90, since: 0, moved: 0 };
  assert.equal(core.checkProgress(watch, 100, 90, false, [[0, 10]]), 'wait');
  assert.equal(core.checkProgress(watch, 5000, 90, false, [[0, 20]]), 'wait');
  assert.equal(core.checkProgress(watch, 9000, 90, false, [[0, 20]]), 'wait', 'video came in 4 s ago');
  assert.equal(core.checkProgress(watch, 11000, 90, false, [[0, 20]]), 'kick', 'nothing for 6 s');
  assert.equal(core.checkProgress(watch, 12000, 90, false, [[90, 100]]), 'wait');
  assert.equal(core.checkProgress(watch, 16000, 90, false, [[90, 110]]), 'wait');
  assert.equal(core.checkProgress(watch, 18000, 90, false, [[90, 120]]), 'kick', 'loaded here, but still not playing');
});
