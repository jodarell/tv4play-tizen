// Built from src/ by scripts/build.js. Edit src/, not this file.
(function () {
// Pure decision logic: no DOM, no network. Runs in the browser and in Node tests.
var core = (function () {
  'use strict';

  // Live: stay at least this far from the newest video, otherwise the player stalls after a jump.
  var LIVE_MARGIN = 12;
  // Land just past the end of a break, so that the app sees the break as finished.
  var PAST_END = 0.15;

  function isNumber(n) { return typeof n === 'number' && isFinite(n); }

  // Ad breaks in a Prism session answer. Times are seconds in the video (on demand)
  // or seconds since 1970 (live).
  function breaksFromSession(json) {
    var list = json && (json.trackingData || json.adBreaks);
    if (!Array.isArray(list)) return [];
    return list.filter(function (b) {
      return b && isNumber(b.breakStart) && isNumber(b.breakEnd) && b.breakEnd > b.breakStart;
    }).map(function (b) { return { start: b.breakStart, end: b.breakEnd }; });
  }

  // "00:01:30.500" -> 90.5
  function clockToSeconds(text) {
    if (text === 'start') return 0;
    var m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(text || '');
    return m ? m[1] * 3600 + m[2] * 60 + Number(m[3]) : null;
  }

  // Ad breaks in a Yospace session answer (XML). Only on demand: live sessions, which have
  // clock times in the stream element, count from another starting point. Returns null when
  // the text is not such an answer.
  function breaksFromYospace(xml) {
    var stream = /<yospace:Stream\b[^>]*>/.exec(xml || '');
    if (!stream || /\bpdtstart=/i.test(stream[0])) return null;
    return (xml.match(/<vmap:AdBreak\b[\s\S]*?<\/vmap:AdBreak>/g) || []).map(function (part) {
      if (/^<vmap:AdBreak\b[^>]*breakType="(nonlinear|display)"/i.test(part)) return null;
      var start = clockToSeconds((/\btimeOffset="([^"]*)"/.exec(part) || [])[1]);
      var length = clockToSeconds((/<yospace:AdBreak\b[^>]*\bduration="([^"]*)"/.exec(part) || [])[1]);
      return start !== null && length ? { start: start, end: start + length } : null;
    }).filter(Boolean);
  }

  function mergeBreaks(known, added) {
    var out = known.slice();
    added.forEach(function (b) {
      if (!out.some(function (k) { return k.start === b.start; })) out.push(b);
    });
    return out;
  }

  function breakAt(breaks, time) {
    if (!isNumber(time)) return null;
    for (var i = 0; i < breaks.length; i++) {
      if (time >= breaks[i].start && time < breaks[i].end) return breaks[i];
    }
    return null;
  }

  // timeline: the app's own player state. videoTime: position in the video element.
  // Returns null outside ads, otherwise { id, remaining, seenByApp }.
  // remaining is null when nothing says how long the ads last.
  function currentAd(timeline, videoTime, breaks) {
    var live = !!timeline.isLive;
    var marker = timeline.adBreakMarker;
    var ad = timeline.videoAd;
    var clock = live ? timeline.epochTime : videoTime;
    var known = breakAt(breaks, clock);
    if (!marker && !ad && !known) return null;

    var remaining = null;
    if (known) remaining = known.end - clock;
    // Live markers count along the same line as playhead. On demand they leave the ads out,
    // so there they say nothing about how long a break lasts.
    else if (live && marker && isNumber(marker.end) && isNumber(timeline.playhead) &&
             marker.end > timeline.playhead) remaining = marker.end - timeline.playhead;
    // Only the current ad is known, not the whole break: go one ad at a time.
    else if (ad && isNumber(ad.duration) && isNumber(timeline.adPlayhead)) {
      remaining = Math.max(0, ad.duration - timeline.adPlayhead);
    }
    return {
      id: known ? 'k' + known.start : marker ? 'm' + (marker.id || marker.start) : 'ad',
      remaining: remaining,
      seenByApp: !!(marker || ad)
    };
  }

  // What to do about an ad: jump past it, or mute and cover the picture until it ends.
  function decide(ad, timeline, videoTime, options) {
    if (!ad) return { type: 'none' };
    var live = !!timeline.isLive;
    if (isNumber(ad.remaining) && !options.jumpFailed) {
      var room = isNumber(timeline.duration) && isNumber(timeline.playhead)
        ? timeline.duration - timeline.playhead : 0;
      if (!live || room > ad.remaining + LIVE_MARGIN) {
        return { type: 'jump', to: videoTime + ad.remaining + PAST_END };
      }
    }
    if (live && !options.coverLive) return { type: 'none' };
    return { type: 'cover', remaining: ad.remaining };
  }

  // After a jump the app's state describes the old position until its next update. Acting on it
  // would jump a second time and skip part of the programme. The state is fresh once either
  // position in it has changed. The video may still be loading then.
  function hasLanded(jump, timeline, videoTime) {
    return videoTime >= jump.to - 0.5 &&
      (timeline.adPlayhead !== jump.adPlayhead || timeline.playhead !== jump.playhead);
  }

  // Watches whether the video gets going after a jump. `watch` is changed by each call.
  // Returns 'wait', 'moving' (all well, stop watching) or 'kick' (stuck, seek again).
  // ranges: the loaded parts, [[start, end], ...]. While video is still coming in for a place that
  // hasn't loaded yet, the connection is slow and nothing is stuck.
  var STUCK_MS = 6000;   // TV4's own player gives up at 10 s
  function checkProgress(watch, now, videoTime, waitingForViewer, ranges) {
    var step = videoTime - watch.time;
    watch.time = videoTime;
    var here = ranges.some(function (r) { return videoTime >= r[0] && videoTime < r[1] - 0.5; });
    var loaded = JSON.stringify(ranges);
    if (!here && watch.loaded && loaded !== watch.loaded) watch.since = now;
    watch.loaded = loaded;
    if (waitingForViewer || step < 0 || step > 2) { watch.since = now; watch.moved = 0; return 'wait'; }
    if (step > 0) {
      watch.since = now;
      watch.moved += step;
      return watch.moved > 1.5 ? 'moving' : 'wait';
    }
    if (now - watch.since < STUCK_MS) return 'wait';
    watch.since = now;
    return 'kick';
  }

  function formatTime(seconds) {
    var s = Math.max(0, Math.ceil(seconds));
    var rest = s % 60;
    return Math.floor(s / 60) + ':' + (rest < 10 ? '0' : '') + rest;
  }

  return {
    LIVE_MARGIN: LIVE_MARGIN,
    PAST_END: PAST_END,
    breaksFromSession: breaksFromSession,
    breaksFromYospace: breaksFromYospace,
    mergeBreaks: mergeBreaks,
    breakAt: breakAt,
    currentAd: currentAd,
    decide: decide,
    hasLanded: hasLanded,
    checkProgress: checkProgress,
    formatTime: formatTime
  };
})();

// Finds the TV4 app's own player state. The app keeps it in shared state objects ("atoms")
// that its React components hold on to. We only read. If TV4 rebuilds the app so that this
// no longer matches, nothing is found and TV4 Play works as normal, with ads.
var appState = (function () {
  'use strict';

  var MAX_NODES = 30000;

  function isStore(o) { return o && typeof o === 'object' && typeof o.get === 'function' && typeof o.sub === 'function'; }
  function isAtom(o) { return o && typeof o === 'object' && typeof o.read === 'function'; }

  function collect(rootFiber) {
    var stack = [rootFiber], nodes = 0, atoms = [], store = null;
    while (stack.length && nodes++ < MAX_NODES) {
      var fiber = stack.pop(), hook = fiber.memoizedState, hooks = 0;
      while (hook && typeof hook === 'object' && 'next' in hook && hooks++ < 300) {
        var value = hook.memoizedState;
        if (Array.isArray(value)) {
          for (var i = 0; i < value.length && i < 6; i++) {
            if (isStore(value[i])) store = store || value[i];
            else if (isAtom(value[i]) && atoms.indexOf(value[i]) < 0) atoms.push(value[i]);
          }
        }
        hook = hook.next;
      }
      if (fiber.sibling) stack.push(fiber.sibling);
      if (fiber.child) stack.push(fiber.child);
    }
    return { store: store, atoms: atoms };
  }

  // Components mostly use atoms that pick one field out of the full state. Asking such an
  // atom to read itself reveals the atom underneath.
  function withSources(store, atoms) {
    var all = [];
    function visit(atom, depth) {
      if (all.indexOf(atom) >= 0 || depth > 8) return;
      all.push(atom);
      try {
        atom.read(function (source) { visit(source, depth + 1); return store.get(source); }, {});
      } catch (e) { /* needs something we can't give it */ }
    }
    atoms.forEach(function (a) { visit(a, 0); });
    return all;
  }

  function find(doc) {
    var root = doc.getElementById('root');
    if (!root) return null;
    var key = Object.keys(root).filter(function (k) { return k.indexOf('__reactContainer') === 0; })[0];
    if (!key) return null;
    var fiber = root[key];
    if (fiber.stateNode && fiber.stateNode.current) fiber = fiber.stateNode.current;
    var found = collect(fiber);
    if (!found.store) return null;

    var timeline = null, playback = null;
    withSources(found.store, found.atoms).forEach(function (atom) {
      var v;
      try { v = found.store.get(atom); } catch (e) { return; }
      if (!v || typeof v !== 'object') return;
      if ('adBreakMarkers' in v && 'videoAd' in v && 'playhead' in v) timeline = atom;
      else if ('loadingState' in v && 'pauseAd' in v && 'controls' in v) playback = atom;
    });
    if (!timeline) return null;
    return {
      timeline: function () { return found.store.get(timeline); },
      playback: function () { return playback ? found.store.get(playback) : null; }
    };
  }

  return { find: find };
})();

// Browser part: watches the player, acts on the decisions in core.js, and draws the cover
// and the settings panel. Classic ES5 in one function, because TizenBrew evaluates the file
// in every page and frame, sometimes more than once.
(function () {
  'use strict';
  if (window.top !== window || window.__tv4play) return;
  if (!/(^|\.)(tv4play\.se|smart-tv\.a2d\.tv)$/.test(location.hostname)) return;

  var VERSION = '0.1.1';
  var TICK = 150;
  var STORAGE_KEY = 'tv4play-tizen';
  var KEY = { left: 37, up: 38, right: 39, down: 40, ok: 13, back: 10009, backspace: 8, escape: 27, blue: 406 };

  var settings = { skipAds: true, coverLive: true };
  try {
    var saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
    Object.keys(settings).forEach(function (k) { if (typeof saved[k] === 'boolean') settings[k] = saved[k]; });
  } catch (e) { /* first start, or storage is blocked */ }
  function saveSettings() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (e) { /* keep for this session */ }
  }

  var stats = { jumped: 0, covered: 0, pauseAds: 0, failedJumps: 0, restarts: 0, last: '' };

  // The latest events, shown in the panel, to make a photo of it useful when something goes wrong.
  var events = [];
  function note(text) {
    events.push(new Date().toTimeString().slice(0, 8) + ' ' + text);
    if (events.length > 6) events.shift();
  }

  // ---- Network: learn where breaks end, and stop pause ads ----------------------------

  var breaks = [];
  var pauseAdUrls = [];
  var programme = null;

  function isPauseAdRequest(url) {
    return /^https:\/\/[^/]+\.v\.fwmrm\.net\/ad\/g\//.test(url) || pauseAdUrls.indexOf(url) >= 0;
  }

  // A new programme: what we know about the previous one no longer applies.
  function noticeProgramme(url) {
    var m = /playback3\.a2d\.tv\/play\/([^/?]+)/.exec(url);
    if (!m || m[1] === programme) return;
    programme = m[1]; breaks = []; pauseAdUrls = [];
  }

  function learnFrom(url, response) {
    var type = response.headers.get('content-type') || '';
    if (/xml/.test(type) || /yospace/.test(url)) {
      response.clone().text().then(function (text) {
        var found = core.breaksFromYospace(text);
        if (found) breaks = found;
      })['catch'](function () { /* aborted */ });
      return;
    }
    if (type.indexOf('json') < 0 || /graphql/.test(url)) return;
    response.clone().json().then(function (json) {
      if (!json || typeof json !== 'object') return;
      if (json.pause_ad && json.pause_ad.url) pauseAdUrls.push(json.pause_ad.url);
      // A session answer has the full list, later answers during live playback add to it.
      breaks = core.mergeBreaks(json.trackingData ? [] : breaks, core.breaksFromSession(json));
    })['catch'](function () { /* not JSON after all */ });
  }

  var realFetch = window.fetch;
  if (realFetch) {
    window.fetch = function (input) {
      var url = typeof input === 'string' ? input : String((input && input.url) || input);
      if (settings.skipAds && isPauseAdRequest(url)) {
        stats.pauseAds++;
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      noticeProgramme(url);
      var result = realFetch.apply(this, arguments);
      result.then(function (response) { learnFrom(url, response); })['catch'](function () { /* the app handles it */ });
      return result;
    };
  }

  // ---- Cover --------------------------------------------------------------------------

  var cover = null, coverText = null, mutedByUs = false;

  function showCover(video, text) {
    if (!cover) {
      cover = document.createElement('div');
      cover.id = 'tv4play-cover';
      cover.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;background:#0d0d0f;z-index:2147483000;' +
        'display:flex;align-items:center;justify-content:center;color:#c9c9cf;font:400 40px sans-serif;pointer-events:none';
      coverText = document.createElement('div');
      cover.appendChild(coverText);
    }
    if (!cover.parentNode) document.body.appendChild(cover);
    if (coverText.textContent !== text) coverText.textContent = text;
    if (!video.muted) { video.muted = true; mutedByUs = true; }
  }

  function hideCover(video) {
    if (cover && cover.parentNode) cover.parentNode.removeChild(cover);
    if (mutedByUs && video) video.muted = false;
    mutedByUs = false;
  }

  // ---- Watching the player ------------------------------------------------------------

  var video = null, state = null, lookAgainAt = 0;
  var jump = null;       // a jump that has not landed yet
  var attempts = {};     // jumps per break, to give up on a break that will not budge
  var firstSeen = {};    // when our own break list first said "ad"
  var coveredBreak = null;
  var MAX_ATTEMPTS = 12; // a long break can need one jump per ad
  var watch = null;      // after a jump, until the video is running again
  var MAX_KICKS = 3;

  function reset(newVideo) {
    hideCover(video);
    video = newVideo;
    state = null; lookAgainAt = 0; jump = null; attempts = {}; firstSeen = {}; coveredBreak = null; watch = null;
  }

  function playerVideo() {
    var list = document.querySelectorAll('video');
    for (var i = 0; i < list.length; i++) if (list[i].id !== 'splash-screen-video') return list[i];
    return null;
  }

  // The app learns its position from the video's timeupdate event, which the browser holds back
  // while it loads. Sending it at once lets the app notice that a break began or ended, and make
  // the seek it postponed until after the break, before any video has loaded. Without this the TV
  // has to load two or more places in a row, and it has got stuck on that.
  function tellApp() { video.dispatchEvent(new Event('timeupdate')); }

  // The TV sometimes stays on a frozen picture after a jump. Seeking again gets it going.
  function keepGoing(now) {
    var playback = state && state.playback(), ranges = [];
    for (var i = 0; i < video.buffered.length; i++) ranges.push([video.buffered.start(i), video.buffered.end(i)]);
    var result = core.checkProgress(watch, now, video.currentTime, !!(playback && playback.paused), ranges);
    if (result === 'moving' || video.ended) { watch = null; return; }
    if (result !== 'kick') return;
    if (watch.kicks >= MAX_KICKS) { note('gav upp vid ' + core.formatTime(video.currentTime)); watch = null; return; }
    watch.kicks++; stats.restarts++;
    note('stod still vid ' + core.formatTime(video.currentTime) + ' (läge ' + video.readyState + (video.seeking ? ', söker' : '') + '), startar om');
    watch.time = video.currentTime + 0.25;
    video.currentTime = watch.time;
    if (video.paused) { var p = video.play(); if (p && p['catch']) p['catch'](function () {}); }
  }

  function tick() {
    var v = playerVideo();
    if (v !== video) reset(v);
    if (!video) return;

    var now = Date.now();
    var timeline = state && state.timeline();
    if (!timeline || timeline.stopped) {
      state = null;
      if (now < lookAgainAt) return;
      lookAgainAt = now + 500;
      state = appState.find(document);
      timeline = state && state.timeline();
      if (!timeline || timeline.stopped) return;
    }

    if (watch) keepGoing(now);
    if (!settings.skipAds) { hideCover(video); return; }

    // Without knowing the whole break we go one ad at a time. No need to load each one.
    for (var i = 0; i < MAX_ATTEMPTS && handleAds(now); i++) { /* on to the next ad */ }
  }

  // Returns true when it jumped and the app has already taken in the new position.
  function handleAds(now) {
    var timeline = state.timeline();
    var time = video.currentTime;
    var ad = core.currentAd(timeline, time, breaks);
    if (!ad) {
      hideCover(video);
      jump = null; coveredBreak = null;
      return;
    }

    if (jump) {
      var age = now - jump.at;
      if (core.hasLanded(jump, timeline, time)) {
        jump = null;
      } else if (video.seeking || time >= jump.to - 0.5) {
        // In the right place but still loading. On a slow connection, show TV4's own spinner.
        if (age < 5000) showCover(video, ''); else hideCover(video);
        return;
      } else if (age < 2000) {
        showCover(video, '');
        return;
      } else {
        stats.failedJumps++;
        jump = null;
      }
    }

    // The app must notice that the break started and ended. Otherwise it still counts the
    // break as unwatched, and a seek that it postponed until after the break gets lost.
    if (!ad.seenByApp && !timeline.isLive) {
      tellApp();
      timeline = state.timeline();
      ad = core.currentAd(timeline, video.currentTime, breaks);
      if (!ad) return false;
    }
    if (!ad.seenByApp) {
      // The app only notices once there is a picture, so loading time doesn't count.
      if (video.readyState >= 2) firstSeen[ad.id] = firstSeen[ad.id] || now;
      if (!firstSeen[ad.id] || now - firstSeen[ad.id] < 1000) { showCover(video, ''); return; }
    }

    var action = core.decide(ad, timeline, time, {
      coverLive: settings.coverLive,
      jumpFailed: (attempts[ad.id] || 0) >= MAX_ATTEMPTS
    });
    if (action.type === 'jump') {
      if (!attempts[ad.id]) { stats.jumped++; stats.last = 'jumped'; }
      attempts[ad.id] = (attempts[ad.id] || 0) + 1;
      note((timeline.isLive ? 'live ' : '') + 'hopp ' + core.formatTime(time) + ' → ' + core.formatTime(action.to) + (ad.id.charAt(0) === 'k' ? '' : ' (en annons)'));
      jump = { to: action.to, at: now, adPlayhead: timeline.adPlayhead, playhead: timeline.playhead };
      showCover(video, '');
      video.currentTime = action.to;
      watch = { time: action.to, since: now, moved: 0, kicks: watch ? watch.kicks : 0 };
      if (!timeline.isLive) { tellApp(); return core.hasLanded(jump, state.timeline(), video.currentTime); }
    } else if (action.type === 'cover') {
      jump = null;
      if (coveredBreak !== ad.id) { coveredBreak = ad.id; stats.covered++; stats.last = 'covered'; }
      showCover(video, action.remaining === null ? 'Reklampaus' : 'Reklampaus – ' + core.formatTime(action.remaining));
    } else {
      hideCover(video);
    }
  }

  setInterval(function () {
    try { tick(); } catch (e) { stats.last = 'error: ' + (e && e.message); }
  }, TICK);

  // ---- Settings panel (blue button) ---------------------------------------------------

  var panel = null, selected = 0, testResult = '';

  function rows() {
    return [
      { label: 'Hoppa över reklam', value: settings.skipAds ? 'På' : 'Av', act: function () { settings.skipAds = !settings.skipAds; saveSettings(); } },
      { label: 'Tysta och täck reklam i direktsändning', value: settings.coverLive ? 'På' : 'Av', act: function () { settings.coverLive = !settings.coverLive; saveSettings(); } },
      { label: 'Testa TV:ns kopieringsskydd', value: testResult || 'Tryck OK', act: testProtection },
      { label: 'Stäng', value: '', act: closePanel }
    ];
  }

  // Which of TV4's two ad systems (or none) serves this programme.
  function adSystem() {
    var item = state && state.playback() && state.playback().item;
    return (item && item.originator) || '–';
  }

  function statusLines() {
    var ua = navigator.userAgent.match(/Tizen [\d.]+/);
    var chrome = navigator.userAgent.match(/Chrom(?:e|ium)\/(\d+)/) ||
      navigator.userAgent.match(/ (\d+)\.\d+\.\d+\.\d+\/[\d.]+ TV/); // Samsung: "85.0.4183.93/6.5 TV Safari"
    return [
      'Version ' + VERSION + ' · ' + (ua ? ua[0] : 'inte en TV') + ' · Chromium ' + (chrome ? chrome[1] : '?'),
      'TV-funktioner: tizen ' + ('tizen' in window ? 'ja' : 'nej') + ', webapis ' + ('webapis' in window ? 'ja' : 'nej') +
        ' · Spelaren hittad: ' + (state ? 'ja' : video ? 'nej' : 'ingen video öppen'),
      'Överhoppade avbrott: ' + stats.jumped + ' · Täckta: ' + stats.covered + ' · Stoppade pausannonser: ' + stats.pauseAds +
        ' · Misslyckade hopp: ' + stats.failedJumps + ' · Omstarter: ' + stats.restarts + (stats.last.indexOf('error') === 0 ? ' · ' + stats.last : ''),
      'Reklamsystem: ' + adSystem() + ' · Kända avbrott: ' + breaks.length + (video ? ' · Video: ' + core.formatTime(video.currentTime) + ', läge ' + video.readyState + (video.seeking ? ', söker' : '') + (video.paused ? ', pausad' : '') : '')
    ].concat(events.length ? ['Senast: ' + events.join(' · ')] : []);
  }

  // Asks the TV which copy protection systems this page may use. Nothing is played or sent.
  function testProtection() {
    if (!navigator.requestMediaKeySystemAccess) { testResult = 'Saknas helt'; draw(); return; }
    testResult = 'Testar …';
    var systems = [['Widevine', 'com.widevine.alpha'], ['PlayReady', 'com.microsoft.playready.recommendation'], ['PlayReady (äldre)', 'com.microsoft.playready']];
    var config = [{
      initDataTypes: ['cenc'],
      videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.640028"' }],
      audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }]
    }];
    Promise.all(systems.map(function (s) {
      return navigator.requestMediaKeySystemAccess(s[1], config).then(function (access) {
        return access.createMediaKeys();
      }).then(function () { return s[0] + ': ja'; }, function () { return s[0] + ': nej'; });
    })).then(function (list) { testResult = list.join(', '); if (panel) draw(); });
  }

  function draw() {
    panel.innerHTML = '';
    function line(text, css) {
      var d = document.createElement('div');
      d.style.cssText = css;
      d.textContent = text;
      panel.appendChild(d);
      return d;
    }
    line('Reklam i TV4 Play', 'font-size:38px;font-weight:700;margin-bottom:24px');
    rows().forEach(function (r, i) {
      var on = i === selected;
      var d = line(r.label, 'position:relative;padding:18px 24px;border-radius:12px;margin-bottom:6px;font-size:28px;' +
        (on ? 'background:#fff;color:#111' : 'color:#eee'));
      var v = document.createElement('span');
      v.style.cssText = 'float:right;opacity:.75;margin-left:40px';
      v.textContent = r.value;
      d.appendChild(v);
    });
    statusLines().forEach(function (t) { line(t, 'font-size:20px;color:#9a9aa3;margin-top:12px'); });
  }

  function openPanel() {
    panel = document.createElement('div');
    panel.id = 'tv4play-panel';
    panel.style.cssText = 'position:fixed;left:50%;top:50%;width:1200px;margin-left:-640px;-webkit-transform:translateY(-50%);' +
      'transform:translateY(-50%);padding:40px;background:#1c1c20;color:#eee;border-radius:20px;z-index:2147483001;font-family:sans-serif';
    selected = 0;
    document.body.appendChild(panel);
    draw();
  }

  function closePanel() {
    if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
    panel = null;
  }

  function onKey(e) {
    var code = e.keyCode;
    if (code === KEY.blue) {
      if (e.type === 'keydown') { if (panel) closePanel(); else openPanel(); }
    } else if (panel) {
      if (e.type === 'keydown') {
        var count = rows().length;
        if (code === KEY.up) selected = (selected + count - 1) % count;
        else if (code === KEY.down) selected = (selected + 1) % count;
        else if (code === KEY.ok) rows()[selected].act();
        else if (code === KEY.back || code === KEY.backspace || code === KEY.escape) closePanel();
        if (panel) draw();
      }
    } else if (code === KEY.back && !('tizen' in window)) {
      // Without the TV functions the app runs in its browser mode, where Back is Backspace.
      var copy = new KeyboardEvent(e.type, { bubbles: true, cancelable: true });
      Object.defineProperty(copy, 'keyCode', { value: KEY.backspace });
      Object.defineProperty(copy, 'which', { value: KEY.backspace });
      (e.target || document).dispatchEvent(copy);
    } else {
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKey, true);

  window.__tv4play = { version: VERSION, stats: stats, settings: settings, breaks: function () { return breaks; }, events: events, state: function () { return state; } };
})();
})();
