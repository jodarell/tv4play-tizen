// Joins src/ into the single file that TizenBrew injects.
'use strict';
var fs = require('fs');
var path = require('path');
var root = path.join(__dirname, '..');

function build() {
  var version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  var parts = ['core.js', 'logo.js', 'state.js', 'main.js'].map(function (f) {
    return fs.readFileSync(path.join(root, 'src', f), 'utf8').replace(/\r\n/g, '\n')
      .replace(/^if \(typeof module .*\n/m, '');
  });
  // One outer function: nothing leaks into TV4's page.
  return '// Built from src/ by scripts/build.js. Edit src/, not this file.\n' +
    '(function () {\n' + parts.join('\n').replace('@VERSION@', version) + '})();\n';
}

module.exports = build;
if (require.main === module) {
  fs.writeFileSync(path.join(root, 'dist', 'tv4play.js'), build());
  console.log('Wrote dist/tv4play.js');
}
