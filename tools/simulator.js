// Opens TV4's real Samsung app in a separate Chrome window and injects dist/tv4play.js the way
// TizenBrew does (Runtime.evaluate in every new page context). See README for the options.
//
//   npm run sim                      TV4 Play as on the TV; sign in with the QR code to test for real
//   npm run sim -- --fake=vod        a simulated programme with marked ads, no account needed
//   npm run sim -- --fake=live       a simulated live channel
//   npm run sim -- --web             without the TV functions (tizen object missing)
//   npm run sim -- --no-module       TV4 Play without this module, for comparison
//
// Keys: arrows, Enter, Backspace = Back, B = blue button.
'use strict';

var fs = require('fs');
var path = require('path');
var spawn = require('child_process').spawn;
var fakeStream = require('./fake-stream.js');

var ROOT = path.join(__dirname, '..');
var CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].filter(function (p) { return p && fs.existsSync(p); })[0];
var TV_UA = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36';
var CLIP = 'f1b391a4550142b2ddc6'; // a public news clip, whose page the simulated streams borrow

// Runs in the page before anything else: the parts of Samsung's API that TV4's app uses and
// that a page in TizenBrew may use, and the remote's Back and blue buttons.
function pageSetup(tizen) {
  if (tizen) {
    var names = { MediaPlayPause: 10252, MediaPlay: 415, MediaPause: 19, MediaStop: 413, MediaRewind: 412, MediaFastForward: 417, ColorF3Blue: 406 };
    window.tizen = {
      tvinputdevice: {
        getSupportedKeys: function () { return Object.keys(names).map(function (n) { return { name: n, code: names[n] }; }); },
        registerKeyBatch: function () {}, registerKey: function () {}
      },
      systeminfo: { getTotalMemory: function () { return 2147483648; }, getCapability: function (k) { return /version$/.test(k) ? '6.5' : ''; } },
      application: { getCurrentApplication: function () { return { exit: function () { window.__simExited = true; } }; } }
    };
  }
  function remap(e) {
    var code = e.key === 'Backspace' ? 10009 : (e.key === 'b' || e.key === 'B') ? 406 : 0;
    if (!code || e.__sim) return;
    e.stopImmediatePropagation(); e.preventDefault();
    var copy = new KeyboardEvent(e.type, { bubbles: true, cancelable: true });
    copy.__sim = true;
    Object.defineProperty(copy, 'keyCode', { value: code });
    Object.defineProperty(copy, 'which', { value: code });
    (e.target || document).dispatchEvent(copy);
  }
  window.addEventListener('keydown', remap, true);
  window.addEventListener('keyup', remap, true);
}

function connect(url) {
  return new Promise(function (resolve, reject) {
    var ws = new WebSocket(url), next = 1, waiting = {}, handlers = {};
    ws.onerror = function () { reject(new Error('cannot reach Chrome')); };
    ws.onclose = function () { if (handlers.close) handlers.close(); };
    ws.onmessage = function (m) {
      var msg = JSON.parse(m.data);
      if (msg.id) {
        var w = waiting[msg.id]; delete waiting[msg.id];
        if (msg.error) w.reject(new Error(msg.error.message)); else w.resolve(msg.result);
      } else if (handlers[msg.method]) handlers[msg.method](msg.params);
    };
    ws.onopen = function () {
      resolve({
        send: function (method, params) {
          return new Promise(function (res, rej) {
            waiting[next] = { resolve: res, reject: rej };
            ws.send(JSON.stringify({ id: next++, method: method, params: params || {} }));
          });
        },
        on: function (name, f) { handlers[name] = f; },
        close: function () { ws.close(); }
      });
    };
  });
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function start(o) {
  if (!CHROME) throw new Error('Chrome not found. Set CHROME_PATH.');
  var profile = o.profile || path.join(ROOT, '.sim-profile');
  fs.mkdirSync(profile, { recursive: true });
  var portFile = path.join(profile, 'DevToolsActivePort');
  fs.rmSync(portFile, { force: true });
  var args = ['--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--window-size=1296,820'];
  if (o.headless) args.push('--headless=new', '--mute-audio');
  var chrome = spawn(CHROME, args.concat('about:blank'), { stdio: 'ignore' });
  for (var i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
  var port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
  var page = (await (await fetch('http://127.0.0.1:' + port + '/json')).json()).filter(function (t) { return t.type === 'page'; })[0];
  var cdp = await connect(page.webSocketDebuggerUrl);
  var requests = [], errors = [];
  var source = o.module === false ? null : fs.readFileSync(path.join(ROOT, 'dist', 'tv4play.js'), 'utf8');

  cdp.on('Runtime.executionContextCreated', function (p) {
    if (source) cdp.send('Runtime.evaluate', { expression: source, contextId: p.context.id }).catch(function () {});
  });
  cdp.on('Network.requestWillBeSent', function (p) { requests.push(p.request.url); });
  cdp.on('Runtime.exceptionThrown', function (p) { errors.push((p.exceptionDetails.exception || {}).description || p.exceptionDetails.text); });
  if (o.fake) {
    var answer = fakeStream.create(o.fake, o.liveOffset, o.hideBreaks, o.provider, o.event, o.listOnly);
    cdp.on('Fetch.requestPaused', function (p) {
      if (o.slow && p.request.url.indexOf(o.slow.part) >= 0) {
        setTimeout(function () { cdp.send('Fetch.continueRequest', { requestId: p.requestId }).catch(function () {}); }, o.slow.ms);
        return;
      }
      var a = answer(p.request.url);
      if (!a) return cdp.send('Fetch.continueRequest', { requestId: p.requestId }).catch(function () {});
      cdp.send('Fetch.fulfillRequest', {
        requestId: p.requestId, responseCode: a.type ? 200 : 404, body: Buffer.from(a.body).toString('base64'),
        responseHeaders: [{ name: 'content-type', value: a.type }, { name: 'access-control-allow-origin', value: '*' }, { name: 'access-control-allow-headers', value: '*' }]
      }).catch(function () {});
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.tv4.playback3.a2d.tv/play/*' }, { urlPattern: 'https://sim.tv4play.invalid/*' }]
      .concat(o.slow ? [{ urlPattern: '*' + o.slow.part + '*' }] : []) });
  }
  await cdp.send('Page.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setUserAgentOverride', { userAgent: TV_UA });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false, scale: o.headless ? 1 : 0.66 });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + pageSetup + ')(' + (o.tizen !== false) + ')' });
  await cdp.send('Runtime.enable');
  await cdp.send('Page.navigate', { url: JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).websiteURL });

  return {
    cdp: cdp, requests: requests, errors: errors,
    evaluate: async function (expression) {
      var r = await cdp.send('Runtime.evaluate', { expression: expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text);
      return r.result.value;
    },
    key: async function (key, code) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: key, windowsVirtualKeyCode: code });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: key, windowsVirtualKeyCode: code });
    },
    screenshot: async function (file) {
      var r = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 });
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    },
    openPlayer: function (id) { return cdp.send('Runtime.evaluate', { expression: 'location.hash = "#/player/' + (id || CLIP) + '"' }); },
    closed: new Promise(function (r) { chrome.on('exit', r); }),
    stop: async function () { await cdp.send('Browser.close').catch(function () {}); cdp.close(); }
  };
}

module.exports = { start: start, sleep: sleep, CLIP: CLIP };

if (require.main === module) {
  var argv = process.argv.slice(2);
  var fake = (argv.join(' ').match(/--fake=(vod|live)/) || [])[1];
  start({ fake: fake, tizen: argv.indexOf('--web') < 0, module: argv.indexOf('--no-module') < 0, liveOffset: 100 }).then(async function (sim) {
    console.log('TV4 Play is open in a separate Chrome window. Close the window to stop.');
    if (fake) { await sleep(5000); await sim.openPlayer(); }
    await sim.closed;
    process.exit(0);
  }).catch(function (e) { console.error(e.message); process.exit(1); });
}
