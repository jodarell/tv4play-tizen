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
  // position in it has changed.
  function hasLanded(jump, timeline, videoTime, seeking) {
    return !seeking && videoTime >= jump.to - 0.5 &&
      (timeline.adPlayhead !== jump.adPlayhead || timeline.playhead !== jump.playhead);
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
    mergeBreaks: mergeBreaks,
    breakAt: breakAt,
    currentAd: currentAd,
    decide: decide,
    hasLanded: hasLanded,
    formatTime: formatTime
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = core;
