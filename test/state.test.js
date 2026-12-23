'use strict';
const test = require('node:test');
const assert = require('node:assert');
const appState = require('../src/state.js');

// A miniature of how TV4's page holds its state: a component uses an atom that picks one field
// out of the full state.
function page(state) {
  const base = { init: state, read: (get) => get(base) };
  const picked = { read: (get) => get(base).playhead };
  const store = { sub() {}, get: (a) => (a === base ? state : a.read(store.get)) };
  const component = { memoizedState: { memoizedState: [0, store, picked], next: null }, child: null, sibling: null };
  const top = { memoizedState: { element: 1 }, child: { memoizedState: null, child: component, sibling: null }, sibling: null };
  top.stateNode = { current: top };
  return { getElementById: () => ({ __reactContainer$abc: top }) };
}

test('finds the player state behind a component that only uses one field of it', () => {
  const state = { playhead: 12, adBreakMarkers: [], videoAd: null };
  assert.equal(appState.find(page(state)).timeline(), state);
});

test('finds nothing on other pages, without failing', () => {
  assert.equal(appState.find(page({ something: 1, playhead: 2 })), null);
  assert.equal(appState.find({ getElementById: () => null }), null);
  assert.equal(appState.find({ getElementById: () => ({}) }), null);
});
