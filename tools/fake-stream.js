// A stand-in for TV4's playback service, for testing without an account. It answers with a
// stream in which known parts are marked as ads, in the Prism format that TV4's player reads.
// The pictures come from a public demo stream (Mux, test-streams.mux.dev).
'use strict';

var HOST = 'https://sim.tv4play.invalid';
var MEDIA = 'https://test-streams.mux.dev/x36xhzz/url_4/';
var SEG = 10; // seconds per segment

function segment(i) { return MEDIA + 'url_' + (718 + i) + '/193039199_mp4_h264_aac_7.ts'; }

function adBreak(start, count, adLength) {
  var ads = [];
  for (var i = 0; i < count; i++) {
    ads.push({
      adStart: start + i * adLength, adEnd: start + (i + 1) * adLength, title: 'Ad ' + (i + 1),
      universalAdId: 'sim-' + start + '-' + i, campaignId: 'sim', adType: 'ad',
      impressions: [], trackingEvents: [], clickThrough: null
    });
  }
  return { breakStart: start, breakEnd: start + count * adLength, trackingEvents: [], ads: ads };
}

// On demand: 20 s of ads, 40 s programme, 30 s of ads, 60 s programme.
var VOD = [['ad', 40], ['ad', 41], [0], [1], [2], [3], ['ad', 42], ['ad', 43], ['ad', 44], [4], [5], [6], [7], [8], [9]];
var VOD_BREAKS = [adBreak(0, 2, SEG), adBreak(60, 3, SEG)];

function vodPlaylist() {
  var out = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-TARGETDURATION:11'];
  VOD.forEach(function (s, i) {
    var ad = s[0] === 'ad', before = i && VOD[i - 1][0] === 'ad';
    if (i && (ad || before)) out.push('#EXT-X-DISCONTINUITY');
    out.push('#EXTINF:10.000,', segment(ad ? s[1] : s[0]) + (ad ? '?ad' : ''));
  });
  return out.concat('#EXT-X-ENDLIST').join('\n') + '\n';
}

// Live: every 120 s starts with 20 s of ads. `offset` moves the pattern, so that a test can
// start right before a break. The viewer can go back 5 minutes.
function makeLive(offset) {
  var CYCLE = 12, ADS = 2, WINDOW = 30;
  var base = Math.floor(Date.now() / 1000 / SEG) * SEG - offset;
  function isAd(n) { return ((n % CYCLE) + CYCLE) % CYCLE < ADS; }
  function newest() { return Math.floor((Date.now() / 1000 - base) / SEG) - 1; }
  return {
    playlist: function () {
      var last = newest(), first = last - WINDOW + 1, seq = first + 100000;
      var out = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:11', '#EXT-X-MEDIA-SEQUENCE:' + seq,
        '#EXT-X-DISCONTINUITY-SEQUENCE:' + seq];
      for (var n = first; n <= last; n++) {
        out.push('#EXT-X-DISCONTINUITY', '#EXT-X-PROGRAM-DATE-TIME:' + new Date((base + n * SEG) * 1000).toISOString(),
          '#EXTINF:10.000,', segment(((n % 30) + 30) % 30) + (isAd(n) ? '?ad' : ''));
      }
      return out.join('\n') + '\n';
    },
    breaks: function () {
      var out = [], last = newest() + 1;
      for (var n = last - WINDOW - CYCLE; n <= last; n++) {
        if (((n % CYCLE) + CYCLE) % CYCLE === 0) out.push(adBreak(base + n * SEG, ADS, SEG));
      }
      return out;
    },
    // The same breaks in the list that TV4's timeline is drawn from.
    info: function () {
      function iso(n) { return new Date((base + n * SEG) * 1000).toISOString(); }
      var last = newest() + 1, first = last - WINDOW;
      return {
        startTime: iso(first), liveEdge: iso(last), durationMs: WINDOW * SEG * 1000, ended: false,
        adBreaks: this.breaks().map(function (b) {
          return { adStart: new Date(b.breakStart * 1000).toISOString(), adEnd: new Date(b.breakEnd * 1000).toISOString() };
        })
      };
    }
  };
}

// What a signed-out viewer with ads may do: seek (1), pause ads are shown (4), and the app may
// switch between live streams (8). Only used in these simulated answers. The module never
// reads or changes this field in TV4's real answers.
var SIGNED_OUT = 16777215;
var PERMISSIONS = ((SIGNED_OUT + 1 + 4 + 8) * SIGNED_OUT).toString(16);

// The same breaks as VOD_BREAKS in the format of TV4's other ad system, Yospace.
function clock(seconds) { return new Date(seconds * 1000).toISOString().slice(11, 23); }
function yospaceSession() {
  return '<?xml version="1.0" encoding="UTF-8"?><vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" xmlns:yospace="http://www.yospace.com/extension" version="1.0">' +
    VOD_BREAKS.map(function (b, n) {
      return '<vmap:AdBreak breakType="linear" breakId="b' + n + '" timeOffset="' + clock(b.breakStart) + '"><vmap:AdSource><vmap:VASTAdData><VAST version="4.2">' +
        b.ads.map(function (a, i) {
          return '<Ad id="sim' + n + i + '_YO_sim' + n + i + '" sequence="' + (i + 1) + '"><InLine><AdSystem>sim</AdSystem><AdTitle>' + a.title + '</AdTitle><Creatives><Creative id="c' + n + i + '" sequence="1"><Linear>' +
            '<Duration>' + clock(a.adEnd - a.adStart) + '</Duration></Linear></Creative></Creatives></InLine></Ad>';
        }).join('') + '</VAST></vmap:VASTAdData></vmap:AdSource><vmap:Extensions><vmap:Extension type="yospace"><yospace:AdBreak duration="' + clock(b.breakEnd - b.breakStart) + '" position="' + (b.breakStart ? 'midroll' : 'preroll') + '"/></vmap:Extension></vmap:Extensions></vmap:AdBreak>';
    }).join('') +
    '<vmap:Extensions><vmap:Extension type="yospace"><yospace:Stream id="sim" duration="' + clock(VOD.length * SEG) + '" urlDomain="' + HOST.slice(8) + '" urlSuffix="/vod/stitched.m3u8?yo.p.si=sim"/></vmap:Extension></vmap:Extensions></vmap:VMAP>';
}

function playback(id, kind, provider, event, listOnly) {
  var live = kind === 'live';
  function item(provider, file) {
    return { stream: 'source', provider: provider, protocol: 'hls', orientation: 'landscape', url: HOST + '/' + kind + '/' + file };
  }
  return {
    stream_info_url: listOnly ? HOST + '/live/info' : undefined,
    id: id, type: event ? 'event' : live ? 'channel' : 'vod', stream_mode: event || (live ? 'live' : 'vod'), is_live: live,
    pause_ad: { provider: 'freewheel', type: 'vmap', url: HOST + '/pause-ad' },
    permissions: PERMISSIONS,
    items: [item('origin', 'origin.m3u8'), item(provider || 'prism', provider === 'yospace' ? 'yospace' : 'session')],
    tracking: {}, cdn_balancing: null, drm: [], trickplay: { standalone: null, spritesheet: [] },
    markers: [], subtitles: [],
    disclosures: { ads_without_bumpers: true, product_placement: false, ad_free_exception: false }
  };
}

// A pause ad: one picture (a green square) shown when the viewer pauses.
var PICTURE = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><rect width="1920" height="1080" fill="green"/></svg>');
var PAUSE_AD = '<vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0"><vmap:AdBreak breakType="display" breakId="pause" timeOffset="start">' +
  '<vmap:AdSource><vmap:VASTAdData><VAST version="3.0"><Ad id="1"><InLine><AdSystem>sim</AdSystem><AdTitle>Pause ad</AdTitle><Impression><![CDATA[' + HOST + '/impression]]></Impression>' +
  '<Creatives><Creative AdID="1"><Linear><Duration>00:00:10</Duration><MediaFiles><MediaFile type="image/png" width="1920" height="1080"><![CDATA[' + PICTURE + ']]></MediaFile></MediaFiles></Linear></Creative></Creatives>' +
  '</InLine></Ad></VAST></vmap:VASTAdData></vmap:AdSource></vmap:AdBreak></vmap:VMAP>';

// Returns a function url -> { type, body } | null.
// hideBreaks: label the ad break list so that the module doesn't recognise it. TV4's player still does.
// provider: 'prism' (default) or 'yospace', the two ad systems that TV4 uses.
// listOnly: live breaks are only in TV4's list of breaks, as when tuning in during a break. Needs
// provider 'yospace', because TV4's app doesn't load the list with the other system.
// event: 'live' or 'dvr' makes the live stream a single live show instead of a TV channel.
function create(kind, liveOffset, hideBreaks, provider, event, listOnly) {
  var live = makeLive(liveOffset || 0);
  return function (url) {
    var m = /^https:\/\/api\.tv4\.playback3\.a2d\.tv\/play\/([^/?]+)/.exec(url);
    if (m) return { type: 'application/json', body: JSON.stringify(playback(m[1], kind, provider, event, listOnly)) };
    if (url.indexOf(HOST) !== 0) return null;
    var path = url.slice(HOST.length).split('?')[0];
    if (path === '/pause-ad') return { type: 'text/xml', body: PAUSE_AD };
    if (path === '/vod/session') return { type: hideBreaks ? 'text/plain' : 'application/json', body: JSON.stringify({ manifestUrl: HOST + '/vod/stitched.m3u8', trackingData: VOD_BREAKS }) };
    if (path === '/vod/yospace') return { type: 'text/xml', body: yospaceSession() };
    if (path === '/live/info') return { type: 'application/json', body: JSON.stringify(live.info()) };
    if (path === '/live/session') {
      return { type: 'application/json', body: JSON.stringify({ manifestUrl: HOST + '/live/stitched.m3u8', trackingData: live.breaks(), pollingUrl: '/live/poll', pollingInterval: 5 }) };
    }
    if (path === '/live/poll') {
      var after = Number((/startAfter=([\d.]+)/.exec(url) || [])[1] || 0);
      return { type: 'application/json', body: JSON.stringify({ adBreaks: live.breaks().filter(function (b) { return b.breakStart >= after; }) }) };
    }
    if (/^\/vod\/.*m3u8$/.test(path)) return { type: 'application/vnd.apple.mpegurl', body: vodPlaylist() };
    if (/^\/live\/.*m3u8$/.test(path)) return { type: 'application/vnd.apple.mpegurl', body: live.playlist() };
    return { type: 'text/plain', body: '' };
  };
}

module.exports = { create: create, VOD_BREAKS: VOD_BREAKS };
