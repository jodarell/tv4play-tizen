// Browser part: watches the player, acts on the decisions in core.js, and draws the cover
// and the settings panel. Classic ES5 in one function, because TizenBrew evaluates the file
// in every page and frame, sometimes more than once.
(function () {
  'use strict';
  if (window.top !== window || window.__tv4play) return;
  if (!/(^|\.)(tv4play\.se|smart-tv\.a2d\.tv)$/.test(location.hostname)) return;

  var VERSION = '@VERSION@';
  var TICK = 150;
  var STORAGE_KEY = 'tv4play-tizen';
  var KEY = { left: 37, up: 38, right: 39, down: 40, ok: 13, back: 10009, backspace: 8, escape: 27, blue: 406 };

  var settings = { skipAds: true, coverLive: true, hideTrailers: true };
  try {
    var saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
    Object.keys(settings).forEach(function (k) { if (typeof saved[k] === 'boolean') settings[k] = saved[k]; });
  } catch (e) { /* first start, or storage is blocked */ }
  function saveSettings() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (e) { /* keep for this session */ }
  }

  var stats = { jumped: 0, covered: 0, pauseAds: 0, failedJumps: 0, restarts: 0, trailers: 0, last: '' };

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

  // ---- Trailers in live programmes ----------------------------------------------------

  // TV4 shows its own trailers after the ads, often for a minute or two. Nothing in the stream says
  // when the programme is back, but the logo in the corner is only there during programmes. This is
  // only relied on once the logo has been seen in the programme before the break.
  var LOGO_SEEN = 5;        // times, before relying on it
  var MAX_TRAILERS = 150;   // seconds. The longest seen was 127 s.
  var LEAD_IN = 10;         // look for the jingle this many seconds before a listed break
  var TRAILER_TEXT = 'Trailers – tryck OK för att visa';
  var picture = null;
  var look, adsEndedAt, leadIn, trailersFrom;

  function resetTrailers() {
    look = { at: 0, seen: 0, hits: 0, misses: 0, slow: 0, score: null, ms: 0, light: 0 };
    adsEndedAt = null; leadIn = false; trailersFrom = null;
  }
  resetTrailers();

  // Looks at the corner of the picture, at most every `interval` ms.
  function lookForLogo(now, interval) {
    if (now - look.at < interval || look.slow >= 5 || video.readyState < 2 || video.seeking) return;
    look.at = now;
    var began = performance.now(), pixels;
    try {
      if (!picture) {
        var canvas = document.createElement('canvas');
        canvas.width = canvas.height = logo.SIZE;
        picture = canvas.getContext('2d', { willReadFrequently: true });
      }
      var a = logo.AREA, w = video.videoWidth, h = video.videoHeight;
      picture.drawImage(video, a.x * w, a.y * h, a.w * w, a.h * h, 0, 0, logo.SIZE, logo.SIZE);
      pixels = picture.getImageData(0, 0, logo.SIZE, logo.SIZE).data;
    } catch (e) { look.slow = 5; return; } // protected video can't be read
    look.score = logo.score(pixels);
    look.light = pixels[0] + pixels[1] + pixels[2];
    look.ms = performance.now() - began;
    // Reading must never disturb playback. Give up on a TV where it is slow.
    look.slow = look.ms > 100 ? look.slow + 1 : 0;
    if (look.score >= logo.VISIBLE) { look.seen++; look.hits++; look.misses = 0; }
    else { look.hits = 0; look.misses++; }
  }

  function showTrailersAgain() {
    if (trailersFrom !== null) note('trailers dolda i ' + Math.round(video.currentTime - trailersFrom) + ' s');
    adsEndedAt = null; trailersFrom = null;
  }

  // Called outside ads. Returns true while the picture should stay covered.
  function hideTrailers(now, timeline) {
    if (!timeline.isLive || !settings.coverLive || !settings.hideTrailers) { resetTrailers(); return false; }
    var time = video.currentTime;
    var soon = core.listedBreak(timeline, time, finished, LEAD_IN);
    lookForLogo(now, soon || adsEndedAt !== null ? 400 : 2000);
    var reliable = look.seen >= LOGO_SEEN && look.slow < 5;

    if (adsEndedAt !== null) {
      var passed = time - adsEndedAt;
      if (!reliable || look.hits >= 2 || passed < -2 || passed > MAX_TRAILERS) { showTrailersAgain(); return false; }
      if (trailersFrom === null) { trailersFrom = time; stats.trailers++; }
      showCover(video, TRAILER_TEXT);
      return true;
    }
    leadIn = !!soon && reliable && (leadIn ? !look.hits : look.misses >= 2);
    if (leadIn) showCover(video, 'Reklampaus');
    return leadIn;
  }

  // ---- Watching the player ------------------------------------------------------------

  var video = null, state = null, lookAgainAt = 0;
  var jump = null;       // a jump that has not landed yet
  var attempts = {};     // jumps per break, to give up on a break that will not budge
  var firstSeen = {};    // when our own break list first said "ad"
  var coveredBreak = null;
  var finished = null;   // live: where the latest ads ended
  var MAX_ATTEMPTS = 12; // a long break can need one jump per ad
  var watch = null;      // after a jump, until the video is running again
  var MAX_KICKS = 3;

  function reset(newVideo) {
    hideCover(video);
    video = newVideo;
    state = null; lookAgainAt = 0; jump = null; attempts = {}; firstSeen = {}; coveredBreak = null; watch = null;
    finished = null; resetTrailers();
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
    if (finished !== null && time < finished - 2) finished = null; // the viewer went back
    var ad = core.currentAd(timeline, time, breaks, finished);
    if (!ad) {
      jump = null; coveredBreak = null;
      if (!hideTrailers(now, timeline)) hideCover(video);
      return;
    }
    if (timeline.isLive) {
      if (ad.seenByApp) finished = time;
      adsEndedAt = time; leadIn = false; look.hits = 0; trailersFrom = null;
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
      if (timeline.isLive) finished = adsEndedAt = action.to;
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
      { label: 'Dölj trailers efter reklam i direktsändning', value: settings.hideTrailers ? 'På' : 'Av', act: function () { settings.hideTrailers = !settings.hideTrailers; saveSettings(); } },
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
    ].concat(look.score === null && !look.slow ? [] : ['TV4-loggan: ' + (look.slow >= 5 ? 'kan inte läsas' : (look.score >= logo.VISIBLE ? 'syns' : 'syns inte') +
      ' (' + look.score.toFixed(2) + ', ljus ' + look.light + ', ' + Math.round(look.ms) + ' ms)') + ' · Sedd: ' + look.seen + ' · Dolda trailers: ' + stats.trailers
    ]).concat(events.length ? ['Senast: ' + events.join(' · ')] : []);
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
    } else if (code === KEY.ok && trailersFrom !== null) {
      if (e.type === 'keydown') { showTrailersAgain(); hideCover(video); }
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
