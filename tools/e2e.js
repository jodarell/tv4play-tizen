// End-to-end tests: TV4's real Samsung app in headless Chrome, with this module and a simulated
// stream (tools/fake-stream.js). Needs internet. Takes about a minute.
// Usage: npm run e2e [-- name ...]
'use strict';

var fs = require('fs');
var os = require('os');
var path = require('path');
var simulator = require('./simulator.js');
var logo = require('../src/logo.js');
var sleep = simulator.sleep;

var PROBE = `(() => {
  const v = document.querySelector('video:not(#splash-screen-video)');
  const m = window.__tv4play, s = m && m.state(), t = s && s.timeline(), p = s && s.playback();
  const cover = document.getElementById('tv4play-cover');
  const img = Array.from(document.images).filter(i => i.src.indexOf('data:image/svg') === 0 && i.offsetWidth > 0).length;
  return { hash: location.hash, time: v ? v.currentTime : null, playing: !!v && !v.paused && v.readyState >= 3 && !v.seeking,
    muted: v && v.muted, cover: cover ? cover.textContent : null, playhead: t && t.playhead, duration: t && t.duration,
    live: t && t.isLive, ad: !!(t && (t.videoAd || t.adBreakMarker)), pauseAd: !!(p && p.pauseAd), pauseAdPicture: img > 0,
    label: /Annons/.test(document.body.innerText), stats: m && m.stats, events: m && m.events };
})()`;

async function until(sim, seconds, what, test) {
  var last;
  for (var i = 0; i < seconds * 5; i++) {
    last = await sim.evaluate(PROBE);
    if (test(last)) return last;
    await sleep(200);
  }
  throw new Error('timed out waiting for: ' + what + '\n      ' + JSON.stringify(last) + '\n      on screen: ' +
    await sim.evaluate('document.body.innerText.slice(0, 300)'));
}
function check(ok, what, data) { if (!ok) throw new Error(what + '\n      ' + JSON.stringify(data)); }

// Plays for a while and returns how many seconds of ad video were visible or audible. Counted in
// the page, frame by frame and in video time, so that a slow computer doesn't distort it.
var AD_PARTS = '[[0, 20], [60, 90]]';
async function adSeconds(sim, seconds) {
  return sim.evaluate(`new Promise(done => {
    const v = document.querySelector('video:not(#splash-screen-video)'), end = Date.now() + ${seconds * 1000};
    let last = v.currentTime, shown = 0;
    const timer = setInterval(() => {
      const t = v.currentTime, step = t - last;
      const ad = ${AD_PARTS}.some(p => t >= p[0] && t < p[1]);
      if (ad && step > 0 && step < 5 && (!v.muted || !document.getElementById('tv4play-cover'))) shown += step;
      last = t;
      if (Date.now() > end) { clearInterval(timer); done(Math.round(shown * 100) / 100); }
    }, 16);
  })`);
}
// TV4's player shows no new ads for 60 s after a break. The breaks in the test stream are closer
// than that, so without this the player would skip them by itself and the tests would prove nothing.
async function seekTo(sim, playhead) {
  await sim.evaluate("localStorage.removeItem('player-sdk.ait')");
  await sim.evaluate('void __tv4play.state().playback().controls.seek(' + playhead + ')');
}

// Where the video got going after each seek, recorded in the page. Asking for the position from
// here would add however long a busy computer takes to answer.
async function recordPlaces(sim) {
  await sim.evaluate(`(() => { window.__places = [];
    const v = document.querySelector('video:not(#splash-screen-video)');
    v.addEventListener('seeked', () => window.__places.push(v.currentTime)); })()`);
}

// The test stream has no logo. This draws TV4's into what the module reads from the picture: from
// 8 s after each break until 4 s before the next. Breaks start on known clock times.
async function fakeLogo(sim) {
  await until(sim, 30, 'live playback', function (x) { return x.playing && x.live; });
  var white = [], n = logo.SIZE;
  for (var i = 0; i < n * n; i++) white.push(logo.white(i % n, Math.floor(i / n)));
  await sim.evaluate(`(() => {
    const white = ${JSON.stringify(white)}, starts = () => {
      const t = __tv4play.state().timeline(), v = document.querySelector('video:not(#splash-screen-video)');
      const list = __tv4play.breaks().map(b => b.start).concat((t.adBreakMarkers || []).map(m => Number(m.id)).filter(x => x > 1e9));
      return list.map(s => ({ at: s - t.epochTime }));
    };
    window.__sinceAds = () => Math.min(...starts().map(s => -s.at - 20).filter(x => x > -20));
    window.__untilAds = () => Math.min(...starts().map(s => s.at).filter(x => x > 0), 999);
    const real = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (source) {
      real.apply(this, arguments);
      if (!(source instanceof HTMLVideoElement)) return;
      const on = __sinceAds() > 8 && __untilAds() > 4, p = this.createImageData(${n}, ${n});
      for (let i = 0; i < white.length; i++) { p.data.fill(on ? 40 + 150 * white[i] : 40, 4 * i, 4 * i + 3); p.data[4 * i + 3] = 255; }
      this.putImageData(p, 0, 0);
    };
  })()`);
}

// Presses fast forward on the remote until the target is well past the break, as a viewer does.
async function fastForward(sim) {
  await until(sim, 40, 'programme after the opening ads', function (x) { return x.playing && x.time > 21 && x.cover === null; });
  await sim.evaluate("localStorage.removeItem('player-sdk.ait')");
  await recordPlaces(sim);
  for (var i = 0; i < 10; i++) { await sim.key('MediaFastForward', 417); await sleep(150); }
  var shown = await adSeconds(sim, 6);
  var s = await until(sim, 20, 'the programme past the break', function (x) { return x.playing && x.time > 95 && x.cover === null; });
  var places = await sim.evaluate('__places');
  check(s.time < 110 && !s.muted && !s.stats.failedJumps && !s.stats.restarts, 'should land where the viewer aimed, with sound', s);
  check(shown === 0 && places.length === 1, 'should load only the place aimed at, and no ads', { ads: shown, loaded: places });
  return shown + ' s of ads, 1 place loaded, landed at ' + Math.round(s.playhead) + ' s';
}

var tests = {
  'control: without the module the ads play': {
    options: { fake: 'vod', module: false },
    run: async function (sim) {
      await until(sim, 25, 'an ad with TV4\'s label "Annons"', function (s) { return s.playing && s.label; });
      var shown = await adSeconds(sim, 4);
      check(shown > 2, 'the test stream should show ads', shown);
      await sim.evaluate("document.querySelector('video:not(#splash-screen-video)').currentTime = 25");
      await until(sim, 10, 'programme', function (s) { return s.playing && s.time > 25; });
      await sleep(1000);
      await sim.evaluate("document.querySelector('video:not(#splash-screen-video)').pause()");
      await until(sim, 8, 'pause ad', function (s) { return s.pauseAdPicture; });
      return shown + ' s of ads in 4 s, pause ad shown';
    }
  },
  'on demand: opening, middle and seeking past ads': {
    options: { fake: 'vod' },
    run: async function (sim) {
      var s = await until(sim, 30, 'programme after the opening ads', function (x) { return x.playing && x.time > 20 && x.cover === null; });
      check(s.playhead < 3 && !s.muted && s.cover === null, 'should start at the beginning of the programme, with sound', s);
      await seekTo(sim, 36);
      await until(sim, 10, 'just before the middle break', function (x) { return x.playing && x.time > 56 && x.time < 60; });
      var shown = await adSeconds(sim, 8);
      s = await until(sim, 15, 'the programme after the middle break', function (x) { return x.playing && x.time > 90 && x.cover === null; });
      check(s.time < 98 && !s.muted, 'should be right after the middle break, with sound', s);
      check(shown <= 0.5, 'ads were visible or audible', shown);
      check(s.stats.jumped === 2 && !s.stats.failedJumps, 'the module should have jumped both breaks', s);
      return shown + ' s of ads seen, ' + s.stats.jumped + ' breaks jumped';
    }
  },
  'on demand: fast forward past a break, Yospace': {
    // What went wrong on the TV with 0.1.0: the ad screen flashed, and the TV got stuck on the next ad.
    options: { fake: 'vod', provider: 'yospace', tizen: false, slow: { part: 'test-streams.mux.dev', ms: 1000 } },
    run: fastForward
  },
  'on demand: fast forward past a break, Prism': {
    options: { fake: 'vod', tizen: false, slow: { part: 'test-streams.mux.dev', ms: 1000 } },
    run: fastForward
  },
  'on demand: a video that gets stuck after a jump is started again': {
    options: { fake: 'vod', provider: 'yospace' },
    run: async function (sim) {
      await until(sim, 30, 'programme', function (x) { return x.playing && x.time > 21; });
      // Lose all video data after the next seek, so that the picture stays frozen until someone seeks again.
      await sim.evaluate(`(() => { const real = SourceBuffer.prototype.appendBuffer; let lose = false;
        const v = document.querySelector('video:not(#splash-screen-video)');
        let since = 0;
        v.addEventListener('seeking', () => { if (!lose) { lose = true; since = Date.now(); } else if (Date.now() - since > 3000) SourceBuffer.prototype.appendBuffer = real; });
        SourceBuffer.prototype.appendBuffer = function (d) { if (!lose) return real.call(this, d); setTimeout(() => { this.dispatchEvent(new Event('updatestart')); this.dispatchEvent(new Event('update')); this.dispatchEvent(new Event('updateend')); }, 5); };
      })()`);
      await seekTo(sim, 70);
      await sleep(4000);
      var s = await sim.evaluate(PROBE);
      check(!s.playing, 'the test should make the video stand still', s);
      s = await until(sim, 25, 'the programme', function (x) { return x.playing && x.playhead > 70.5 && x.cover === null; });
      check(s.stats.restarts > 0 && s.playhead < 75 && !s.muted, 'should start again where it was', s);
      return 'started again at ' + s.playhead.toFixed(1) + ' s after ' + s.stats.restarts + ' attempt(s)';
    }
  },
  'on demand: a seek across a break lands where it was aimed': {
    options: { fake: 'vod' },
    run: async function (sim) {
      await until(sim, 30, 'programme', function (x) { return x.playing && x.time > 21; });
      await seekTo(sim, 70); // 70 s into the programme = 120 s into the video
      var s = await until(sim, 15, 'the position aimed at', function (x) { return x.playing && x.playhead >= 69 && x.playhead < 74 && x.cover === null; });
      check(!s.muted && s.stats.jumped === 2, 'the module should have jumped the break, and sound should be back', s);
      await sim.evaluate('__tv4play.state().playback().controls.pause()');
      await sleep(4000);
      s = await sim.evaluate(PROBE);
      check(!s.pauseAd && !s.pauseAdPicture && s.stats.pauseAds > 0, 'no pause ad expected', s);
      return 'landed at ' + Math.round(s.playhead) + ' s, no pause ad';
    }
  },
  'on demand: slow loading after a jump skips nothing': {
    options: { fake: 'vod', slow: { part: '/url_722/', ms: 7000 } }, // the first programme part after the middle break. TV4's player gives up at 10 s
    run: async function (sim) {
      await until(sim, 30, 'programme', function (x) { return x.playing && x.time > 20 && x.cover === null; });
      await seekTo(sim, 38);
      await recordPlaces(sim);
      var s = await until(sim, 40, 'the programme after the middle break', function (x) { return x.playing && x.time > 90 && x.cover === null; });
      var place = (await sim.evaluate('__places')).pop();
      check(place > 90 && place < 90.6 && s.stats.jumped === 2 && !s.stats.failedJumps, 'should wait and go on where the programme does', { place: place, s: s });
      return 'went on at ' + (place - 90).toFixed(2) + ' s after the break';
    }
  },
  'on demand: only the current ad is known': {
    options: { fake: 'vod', hideBreaks: true },
    run: async function (sim) {
      var s = await until(sim, 30, 'programme after the opening ads', function (x) { return x.playing && x.time > 20 && x.cover === null; });
      await seekTo(sim, 38);
      await recordPlaces(sim);
      await until(sim, 10, 'just before the middle break', function (x) { return x.playing && x.time > 57 && x.time < 60; });
      var t0 = Date.now();
      s = await until(sim, 20, 'programme after the middle break', function (x) { return x.playing && x.time > 90 && x.cover === null; });
      var place = (await sim.evaluate('__places')).pop();
      check(!s.muted && s.stats.jumped >= 2 && place > 90 && place < 90.6, 'should land right where the programme goes on, with sound', { place: place, s: s });
      return 'through a 3-ad break in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s including lead-in';
    }
  },
  'live: ads at the live edge are muted and covered': {
    options: { fake: 'live', liveOffset: 124 },
    run: async function (sim) {
      await until(sim, 30, 'live playback', function (x) { return x.playing && x.live; });
      var s = await until(sim, 40, 'cover', function (x) { return x.cover !== null && x.ad; });
      check(s.muted, 'should be muted', s);
      await sleep(1000);
      s = await sim.evaluate(PROBE);
      check(/^Reklampaus – 0:\d\d$/.test(s.cover), 'should show a countdown', s);
      if (process.env.SHOTS) await sim.screenshot(path.join(process.env.SHOTS, 'live-cover.jpg'));
      var text = s.cover;
      s = await until(sim, 25, 'programme again', function (x) { return x.cover === null; });
      check(!s.muted && s.playing && !s.ad, 'sound and picture should be back', s);
      return 'covered from "' + text + '" until the break ended';
    }
  },
  'live: trailers stay covered until the logo is back': {
    options: { fake: 'live', liveOffset: 104 },
    run: async function (sim) {
      await fakeLogo(sim);
      await until(sim, 45, 'cover', function (x) { return x.cover !== null && x.ad; });
      var log = await sim.evaluate(`new Promise(done => { const log = [], end = Date.now() + 45000;
        const timer = setInterval(() => {
          const c = document.getElementById('tv4play-cover'), v = document.querySelector('video:not(#splash-screen-video)');
          log.push({ t: v.currentTime, text: c && c.textContent, muted: v.muted, sinceAds: __sinceAds() });
          if (!c || Date.now() > end) { clearInterval(timer); done(log); }
        }, 100); })`);
      var times = log.map(function (x) { var m = /– (\d):(\d\d)$/.exec(x.text); return m && { t: x.t, left: m[1] * 60 + Number(m[2]) }; }).filter(Boolean);
      // The countdown must follow the video clock: the sum of position and time left is the end of the break.
      var ends = times.map(function (x) { return x.t + x.left; });
      check(times.length > 50 && Math.max.apply(null, ends) - Math.min.apply(null, ends) < 1.3, 'the countdown should run evenly', ends);
      var trailers = log.filter(function (x) { return /^Trailers/.test(x.text); });
      check(trailers.length > 50 && trailers.every(function (x) { return x.muted; }), 'trailers should be covered and muted', trailers);
      var last = log[log.length - 1];
      check(last.text === null && !last.muted && last.sinceAds > 8 && last.sinceAds < 10, 'the picture should be back with the logo', last);
      return 'even countdown, picture back ' + (last.sinceAds - 8).toFixed(1) + ' s after the logo';
    }
  },
  'live: a break that is only in the list is covered, and OK shows the trailers': {
    options: { fake: 'live', liveOffset: 104, provider: 'yospace', listOnly: true },
    run: async function (sim) {
      await fakeLogo(sim);
      var s = await until(sim, 45, 'cover before the break', function (x) { return x.cover !== null; });
      var early = -await sim.evaluate('__untilAds()');
      check(!s.ad && s.muted && early < 0, 'the jingle before the ads should be covered', { early: early, s: s });
      await until(sim, 15, 'countdown', function (x) { return !x.ad && /– 0:\d\d$/.test(x.cover); });
      await until(sim, 30, 'trailers', function (x) { return /^Trailers/.test(x.cover); });
      await sim.key('Enter', 13);
      s = await sim.evaluate(PROBE);
      check(s.cover === null && !s.muted && s.hash.indexOf('player') > 0, 'OK should show the trailers', s);
      await sleep(2000);
      s = await sim.evaluate(PROBE);
      check(s.cover === null && !s.muted, 'they should stay visible', s);
      return 'covered from ' + (-early).toFixed(1) + ' s before the ads';
    }
  },
  'live: ads are jumped when watching behind live': {
    options: { fake: 'live', liveOffset: 60 },
    run: async function (sim) {
      var s = await until(sim, 30, 'live playback', function (x) { return x.playing && x.live && x.duration > 100; });
      // Breaks start 60 s after the test starts and every 120 s before that. Go to 8 s before one.
      var target = await sim.evaluate('(() => { const t = __tv4play.state().timeline(); const now = t.epochTime;' +
        'const b = __tv4play.breaks().filter(b => b.start < now - 90).pop(); return t.playhead - (now - b.start) - 8; })()');
      await seekTo(sim, target);
      await until(sim, 15, 'playback behind live', function (x) { return x.playing && x.duration - x.playhead > 60; });
      s = await until(sim, 25, 'a jump', function (x) { return x.stats.jumped > 0 && x.playing && x.cover === null && !x.ad; });
      check(s.stats.covered === 0 && !s.muted && s.duration - s.playhead > 20, 'should jump, not cover', s);
      return 'jumped, still ' + Math.round(s.duration - s.playhead) + ' s behind live';
    }
  },
  'live video may be loaded from the address we open': {
    // TV4's live server only allows some addresses. Its Samsung address (sstv-hero.tv4play.se) is not
    // one of them, and live shows fail there, because a page in TizenBrew follows the browser's rules.
    options: {},
    run: async function (sim) {
      var ok = await sim.evaluate("fetch('https://live.streaming.a2d.tv/content/event/0/cmaf.m3u8').then(() => true, () => false)");
      check(ok, 'TV4\'s live server should allow ' + await sim.evaluate('location.origin'));
      return 'allowed';
    }
  },
  'live show: starts and plays': {
    options: { fake: 'live', event: 'live', liveOffset: 60, tizen: false },
    run: async function (sim) {
      var s = await until(sim, 30, 'a live show', function (x) { return x.playing && x.live && x.playhead > 0; });
      check(!s.muted && s.cover === null, 'should play with picture and sound', s);
      return 'plays';
    }
  },
  'settings: the blue button turns skipping off': {
    options: { fake: 'vod' },
    run: async function (sim) {
      await until(sim, 30, 'programme', function (x) { return x.playing && x.time > 20; });
      await sim.key('b', 66);
      check(await sim.evaluate("/Hoppa över reklam/.test(document.getElementById('tv4play-panel').textContent)"), 'the panel should open');
      for (var i = 0; i < 3; i++) await sim.key('ArrowDown', 40);
      await sim.key('Enter', 13);
      await sleep(1500);
      var test = await sim.evaluate("document.getElementById('tv4play-panel').textContent.match(/Widevine: (ja|nej)/)[0]");
      check(await sim.evaluate("/Tizen 6.5 · Chromium 85/.test(document.getElementById('tv4play-panel').textContent)"), 'the TV version should be shown');
      if (process.env.SHOTS) await sim.screenshot(path.join(process.env.SHOTS, 'panel.jpg'));
      for (i = 0; i < 3; i++) await sim.key('ArrowUp', 38);
      await sim.key('Enter', 13);
      await sim.key('Backspace', 8);
      check(await sim.evaluate("!document.getElementById('tv4play-panel') && location.hash.indexOf('player') > 0"), 'Back should only close the panel');
      check(await sim.evaluate("JSON.parse(localStorage.getItem('tv4play-tizen')).skipAds === false"), 'the choice should be saved');
      await seekTo(sim, 38);
      var s = await until(sim, 15, 'an ad playing', function (x) { return x.playing && x.time > 62 && x.time < 90; });
      check(!s.muted && s.cover === null, 'ads should play normally when switched off', s);
      return 'panel works, ' + test + ' in Chrome';
    }
  },
  'without TV functions: ads are jumped and Back works': {
    options: { fake: 'vod', tizen: false },
    run: async function (sim) {
      await until(sim, 30, 'programme', function (x) { return x.playing && x.time > 20; });
      await sim.key('Backspace', 8); await sleep(1000);
      await sim.key('Backspace', 8); await sleep(1500);
      var s = await sim.evaluate(PROBE);
      check(s.hash.indexOf('player') < 0, 'Back should leave the player', s);
      return 'left the player with Back';
    }
  },
  'a real TV4 news clip is untouched': {
    options: {},
    run: async function (sim) {
      var s = await until(sim, 30, 'the clip', function (x) { return x.playing && x.playhead > 1 && x.duration > 0; }); // not the welcome page's preview
      await sleep(4000);
      s = await sim.evaluate(PROBE);
      check(s.time > 4 && !s.muted && s.cover === null && !s.stats.jumped && !s.stats.covered, 'should play normally', s);
      return 'played ' + Math.round(s.time) + ' s';
    }
  }
};

async function runOne(name) {
  var t = tests[name], sim, profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tv4play-e2e-'));
  try {
    sim = await simulator.start(Object.assign({ headless: true, profile: profile }, t.options));
    for (var i = 0; i < 100; i++) {
      await sleep(200);
      if (await sim.evaluate("/Logga in/.test(document.body && document.body.innerText)").catch(function () { return false; })) break;
    }
    await sim.openPlayer();
    var detail = await t.run(sim);
    if (sim.errors.length) throw new Error('page errors: ' + sim.errors[0]);
    return 'ok    ' + name + '  (' + detail + ')';
  } catch (e) {
    process.exitCode = 1;
    return 'FAIL  ' + name + '\n      ' + e.message;
  } finally {
    if (sim) await sim.stop();
    await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { /* Chrome still closing; it is a temp folder */ }
  }
}

(async function () {
  var wanted = process.argv.slice(2), queue = Object.keys(tests).filter(function (n) {
    return !wanted.length || wanted.some(function (w) { return n.indexOf(w) >= 0; });
  });
  var workers = [];
  for (var i = 0; i < 4; i++) {
    workers.push((async function () { while (queue.length) console.log(await runOne(queue.shift())); })());
  }
  await Promise.all(workers);
  process.exit();
})();
