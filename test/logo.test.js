'use strict';
const test = require('node:test');
const assert = require('node:assert');
const logo = require('../src/logo.js');

// The corner of a picture. background(x, y) gives its brightness, and strength is how much the
// logo's white covers it (0 = no logo, about 0.7 on TV4).
function corner(background, strength, shape) {
  const out = [];
  for (let y = 0; y < logo.SIZE; y++) {
    for (let x = 0; x < logo.SIZE; x++) {
      const a = strength * (shape || logo.white)(x, y), b = background(x, y);
      const v = Math.round(a * 235 + (1 - a) * b);
      out.push(v, v, v, 255);
    }
  }
  return out;
}
let seed = 1;
const noise = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const backgrounds = {
  black: () => 16,
  grey: () => 120,
  light: () => 190,
  gradient: (x, y) => 40 + 2 * x + y,
  stripes: (x) => (Math.floor(x / 6) % 2 ? 60 : 180),
  noisy: () => 60 + 60 * noise(),
  'bright spot': (x, y) => (Math.hypot(x - 30, y - 10) < 8 ? 250 : 40)
};

Object.keys(backgrounds).forEach((name) => {
  test('logo on a ' + name + ' background is seen, and is not seen without it', () => {
    assert.ok(logo.score(corner(backgrounds[name], 0.7)) > logo.VISIBLE);
    assert.ok(logo.score(corner(backgrounds[name], 0)) < logo.VISIBLE / 2);
  });
});

test('other round or square logos are not taken for it', () => {
  const disc = (x, y) => (Math.hypot(x + 0.5 - 24, y + 0.5 - 24) < 17.5 ? 1 : 0);
  const box = (x, y) => (Math.abs(x - 24) < 15 && Math.abs(y - 24) < 15 ? 1 : 0);
  const ring = (x, y) => (Math.abs(Math.hypot(x + 0.5 - 24, y + 0.5 - 24) - 15) < 3 ? 1 : 0);
  [disc, box, ring].forEach((shape) => assert.ok(logo.score(corner(() => 60, 0.7, shape)) < logo.VISIBLE, shape.toString()));
});
