// Finds the TV4 app's own player state. The app keeps it in shared state objects ("atoms")
// that its React components hold on to. We only read. If TV4 rebuilds the app so that this
// no longer matches, nothing is found and TV4 Play works as normal, with ads.
var appState = (function () {
  'use strict';

  var MAX_NODES = 30000;

  function isStore(o) { return o && typeof o === 'object' && typeof o.get === 'function' && typeof o.sub === 'function'; }
  function isAtom(o) { return o && typeof o === 'object' && typeof o.read === 'function'; }

  function collect(rootFiber) {
    var stack = [rootFiber], nodes = 0, atoms = [], store = null;
    while (stack.length && nodes++ < MAX_NODES) {
      var fiber = stack.pop(), hook = fiber.memoizedState, hooks = 0;
      while (hook && typeof hook === 'object' && 'next' in hook && hooks++ < 300) {
        var value = hook.memoizedState;
        if (Array.isArray(value)) {
          for (var i = 0; i < value.length && i < 6; i++) {
            if (isStore(value[i])) store = store || value[i];
            else if (isAtom(value[i]) && atoms.indexOf(value[i]) < 0) atoms.push(value[i]);
          }
        }
        hook = hook.next;
      }
      if (fiber.sibling) stack.push(fiber.sibling);
      if (fiber.child) stack.push(fiber.child);
    }
    return { store: store, atoms: atoms };
  }

  // Components mostly use atoms that pick one field out of the full state. Asking such an
  // atom to read itself reveals the atom underneath.
  function withSources(store, atoms) {
    var all = [];
    function visit(atom, depth) {
      if (all.indexOf(atom) >= 0 || depth > 8) return;
      all.push(atom);
      try {
        atom.read(function (source) { visit(source, depth + 1); return store.get(source); }, {});
      } catch (e) { /* needs something we can't give it */ }
    }
    atoms.forEach(function (a) { visit(a, 0); });
    return all;
  }

  function find(doc) {
    var root = doc.getElementById('root');
    if (!root) return null;
    var key = Object.keys(root).filter(function (k) { return k.indexOf('__reactContainer') === 0; })[0];
    if (!key) return null;
    var fiber = root[key];
    if (fiber.stateNode && fiber.stateNode.current) fiber = fiber.stateNode.current;
    var found = collect(fiber);
    if (!found.store) return null;

    var timeline = null, playback = null;
    withSources(found.store, found.atoms).forEach(function (atom) {
      var v;
      try { v = found.store.get(atom); } catch (e) { return; }
      if (!v || typeof v !== 'object') return;
      if ('adBreakMarkers' in v && 'videoAd' in v && 'playhead' in v) timeline = atom;
      else if ('loadingState' in v && 'pauseAd' in v && 'controls' in v) playback = atom;
    });
    if (!timeline) return null;
    return {
      timeline: function () { return found.store.get(timeline); },
      playback: function () { return playback ? found.store.get(playback) : null; }
    };
  }

  return { find: find };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = appState;
