// Release checks: the built file is current, parses as ES5 and the module manifest is complete.
'use strict';
var fs = require('fs');
var path = require('path');
var acorn = require('acorn');
var build = require('./build.js');
var root = path.join(__dirname, '..');
var problems = [];

var dist = fs.readFileSync(path.join(root, 'dist', 'tv4play.js'), 'utf8').replace(/\r\n/g, '\n');
if (dist !== build()) problems.push('dist/tv4play.js is out of date: run npm run build');
try { acorn.parse(dist, { ecmaVersion: 5, sourceType: 'script' }); } catch (e) { problems.push('not ES5: ' + e.message); }

var pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (pkg.packageType !== 'mods') problems.push('packageType must be mods');
if (!/^https:\/\//.test(pkg.websiteURL || '')) problems.push('websiteURL missing');
if (!pkg.appName || !fs.existsSync(path.join(root, pkg.main || '?'))) problems.push('appName or main missing');

if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('OK: build is current, ES5, manifest complete');
