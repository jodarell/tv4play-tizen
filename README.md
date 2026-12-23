# TV4 Play for Samsung TVs, without the ads

A [TizenBrew](https://github.com/reisxd/TizenBrew) site modification module. It opens TV4 Play's own
Samsung app and adds one script that handles the ads. Menus, sign-in, subscriptions, picture quality
and copy protection stay TV4's own. Not affiliated with TV4.

**Status: 0.1.0, tested on a PC with simulated streams. Not yet tested with real TV4 ads, with an
account, or on a TV.** Whether TizenBrew may play copy-protected video on a given TV is unknown until
it has been tried there.

| Where | What happens to ads |
|---|---|
| On demand | The player jumps past the whole break |
| Live, watching behind (paused, rewound or started over) | The player jumps past the break |
| Live, at the live edge | Sound off, picture covered, with a countdown. Nothing else can be shown: the programme does not exist yet |
| Pause ads | Not fetched |

The blue button opens the settings: ad skipping on/off, covering live ads on/off, a test of the TV's
copy protection, and counters.

## What it does not do

It gives no access that the account doesn't have. Plus programmes need Plus. It does not change TV4's
`permissions` answer, the player's ad timer or anything else that says what a viewer is entitled to,
and it does not touch copy protection.

TV4's [terms](https://www.tv4play.se/anvandarvillkor) forbid circumventing the technology that protects
the service, and allow suspending accounts. They do not name ad skipping. Use at your own risk.

## How it works

TV4 joins ads and programme into one stream on its servers (through "Prism" or Yospace), so blocking
ad domains does nothing. But TV4's player knows where every break is, because it must count views and
block seeking.

- `src/state.js` finds the player's own state (current ad, breaks, position) in the page. Read only.
- `src/core.js` decides: jump, cover or nothing. Pure functions.
- `src/main.js` carries it out, and draws the cover and the settings.
- `npm run build` joins them into `dist/tv4play.js`, the file TizenBrew injects.

If TV4 rebuilds its app so that the state can't be found, TV4 Play keeps working, with ads.

Limits: Prism streams are simulated from the format TV4's player reads. The same goes for on-demand
Yospace streams. Live Yospace streams are handled through the player state, but have not been tried. Ads that are part of the broadcast
itself are only noticed if TV4 marks them.

## Development

Needs Node 20 or later and Chrome or Edge. The only package is a JavaScript parser for the checks.

```
npm ci
npm run build
npm run check        # build is current, ES5, manifest complete
npm test             # decision logic and state lookup
npm run e2e          # TV4's real app in headless Chrome with a simulated stream, about 2 minutes
npm run sim          # the same in a window; sign in with the QR code to try it for real
npm run sim -- --fake=vod      # or --fake=live, --web, --no-module
```

`npm run e2e` includes a control run without the module, which must show ads. The simulator injects the
script the way TizenBrew 2.0.5 does. It runs in a current Chrome, not the TV's Chromium.

After signing in, `.sim-profile/` holds the session. It is ignored by Git. Delete the folder to remove it.

## Install, update, roll back

In TizenBrew: green button, *Add GitHub Module*, `jodarell/tv4play-tizen@v0.1.1`. To roll back, remove
the module and add an older version. Other modules are not affected. TizenBrew loads modules from
jsDelivr, so the repository must be public.

MIT licence.
