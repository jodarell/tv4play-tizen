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

  // Live: where in the video a break in the app's list starts and ends, or null. Its id says when it
  // starts: a position in the video, or seconds since 1970. Its start and end can't be compared with
  // timeline.playhead: that follows the newest video, some 20 s ahead of the picture, in steps of 4 s.
  function placeLive(marker, timeline, videoTime) {
    var start = Number(marker.id), length = marker.end - marker.start;
    if (!isNumber(start) || !(length > 0) || !marker.id) return null;
    if (start > 1e9) {
      if (!isNumber(timeline.epochTime)) return null;
      start = videoTime + start - timeline.epochTime;
    }
    return { start: start, end: start + length };
  }

  // Live: the listed break that a position is in, or that starts within `ahead` seconds. The list
  // can be about 4 s late compared with the video, so the app's own marker comes first.
  // finished: where the latest ads ended. Breaks from before that are over.
  function listedBreak(timeline, videoTime, finished, ahead) {
    var list = timeline.isLive && timeline.adBreakMarkers || [];
    for (var i = list.length - 1; i >= 0; i--) {
      var b = placeLive(list[i], timeline, videoTime);
      if (b && videoTime >= b.start - (ahead || 0) && videoTime < b.end &&
          !(isNumber(finished) && b.start < finished)) return b;
    }
    return null;
  }

  // timeline: the app's own player state. videoTime: position in the video element.
  // finished: see listedBreak.
  // Returns null outside ads, otherwise { id, remaining, seenByApp }.
  // remaining is null when nothing says how long the ads last.
  function currentAd(timeline, videoTime, breaks, finished) {
    var live = !!timeline.isLive;
    var marker = timeline.adBreakMarker;
    var ad = timeline.videoAd;
    var clock = live ? timeline.epochTime : videoTime;
    var known = breakAt(breaks, clock);
    if (!marker && !ad && !known) {
      // Tuning in during a break: the app doesn't always announce it, but it is in the list.
      var listed = listedBreak(timeline, videoTime, finished);
      return listed && { id: 'l' + Math.round(listed.start), remaining: listed.end - videoTime, seenByApp: false };
    }

    var remaining = null;
    // On demand, markers leave the ads out, so there they say nothing about how long a break lasts.
    var place = live && marker ? placeLive(marker, timeline, videoTime) : null;
    if (known) remaining = known.end - clock;
    else if (place && videoTime >= place.start - 2 && videoTime < place.end) remaining = place.end - videoTime;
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
    listedBreak: listedBreak,
    currentAd: currentAd,
    decide: decide,
    hasLanded: hasLanded,
    checkProgress: checkProgress,
    formatTime: formatTime
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = core;
