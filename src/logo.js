// Recognises TV4's logo in the top right corner of the picture: a see-through white disc with a
// "4" cut out. It is there during live programmes but not during ads and trailers, and nothing in
// the stream says when trailers end. No DOM here, so that it can be tested in Node.
var logo = (function () {
  'use strict';

  // The part of the picture to look at, as shares of its width and height, and the size in pixels
  // it should be scaled to. The shape below uses the same pixels.
  var SIZE = 48;
  var AREA = { x: 930.5 / 1024, y: 30.5 / 576, w: 48 / 1024, h: 48 / 576 };
  var CENTRE = { x: 24, y: 24, r: 17.5 };
  var FOUR = [[29.5, 9.5], [29.5, 29.5], [32.25, 29.5], [32.25, 34.25], [29.5, 34.25], [29.5, 37.4], [24.9, 37.4], [24.9, 34.25], [12.6, 34.25]];
  var HOLE = [[24.9, 23.25], [24.9, 29.5], [20.75, 29.5]];

  // Scores in 30 minutes of a live show, one picture a second: 0.24 or more with the logo, except
  // on a plain white picture, and 0.27 or less without it.
  var VISIBLE = 0.5;

  function inside(shape, x, y) {
    var result = false;
    for (var i = 0, j = shape.length - 1; i < shape.length; j = i++) {
      var a = shape[i], b = shape[j];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) result = !result;
    }
    return result;
  }

  // How much of a pixel the white part covers, 0 to 1.
  function white(px, py) {
    var n = 0;
    for (var i = 0; i < 16; i++) {
      var x = px + (i % 4 + 0.5) / 4, y = py + (Math.floor(i / 4) + 0.5) / 4;
      var dx = x - CENTRE.x, dy = y - CENTRE.y;
      if (dx * dx + dy * dy < CENTRE.r * CENTRE.r && (!inside(FOUR, x, y) || inside(HOLE, x, y))) n++;
    }
    return n / 16;
  }

  // Pairs of nearby pixels on either side of the logo's edges: [white side, other side]. The disc's
  // own edge and the edges of the "4" are kept apart, because other channels have round logos too.
  function edges() {
    var map = [], out = { disc: [], four: [] }, i;
    for (i = 0; i < SIZE * SIZE; i++) map.push(white(i % SIZE, Math.floor(i / SIZE)));
    function add(a, b, x, y) {
      var difference = map[a] - map[b];
      if (Math.abs(difference) <= 0.8) return;
      var dx = x + 0.5 - CENTRE.x, dy = y + 0.5 - CENTRE.y;
      var part = Math.sqrt(dx * dx + dy * dy) > CENTRE.r - 1.5 ? out.disc : out.four;
      part.push(difference > 0 ? [a, b] : [b, a]);
    }
    for (var y = 1; y < SIZE - 1; y++) {
      for (var x = 1; x < SIZE - 1; x++) {
        i = y * SIZE + x;
        add(i + 1, i - 1, x, y);
        add(i + SIZE, i - SIZE, x, y);
      }
    }
    return out;
  }

  var pairs = null;

  // pixels: SIZE x SIZE pixels, four numbers each, as a canvas gives them. 1 = every edge of the
  // logo is there, around 0 = no logo.
  function score(pixels) {
    pairs = pairs || edges();
    function light(i) { return 0.299 * pixels[4 * i] + 0.587 * pixels[4 * i + 1] + 0.114 * pixels[4 * i + 2]; }
    function part(list) {
      var sum = 0;
      for (var i = 0; i < list.length; i++) {
        sum += Math.max(-1, Math.min(1, (light(list[i][0]) - light(list[i][1])) / 12));
      }
      return sum / list.length;
    }
    return Math.min(part(pairs.disc), part(pairs.four));
  }

  return { SIZE: SIZE, AREA: AREA, VISIBLE: VISIBLE, white: white, score: score };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = logo;
