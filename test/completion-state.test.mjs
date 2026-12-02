import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CompletionState, validPresence } from '../completion-state.js';

const presence = (clientId, sessionIds, extra = {}) => ({
  protocol: 2, clientId, revision: 1, focused: true, desktop: true, activated: false, sessionIds, ...extra,
});

test('idle baseline and repeated idle never invent completions', () => {
  const state = new CompletionState();
  state.observe('one', false);
  assert.equal(state.count, 0);
  state.observe('one', true);
  state.observe('one', false);
  state.observe('one', false);
  assert.equal(state.count, 1);
  state.observe('two', true);
  state.observe('two', false);
  assert.equal(state.count, 2);
});

test('focus alone never clears unread; an activation clears only selected sessions', () => {
  const state = new CompletionState();
  for (const id of ['one', 'two']) {
    state.observe(id, true);
    state.observe(id, false);
  }
  const focused = presence('view-one', ['one'], { revision: 2 });
  state.presence(focused, 100);
  assert.equal(state.acknowledge(focused, 100), false);
  assert.equal(state.count, 2);

  const clicked = presence('view-one', ['one'], { revision: 3, activated: true });
  assert.equal(state.presence(clicked, 100), true);
  assert.equal(state.acknowledge(clicked, 100), true);
  assert.deepEqual([...state.unread], ['two']);
});

test('unfocused or expired activation cannot clear unread', () => {
  const state = new CompletionState();
  state.observe('one', true);
  state.observe('one', false);
  const blurred = presence('blurred', ['one'], { focused: false, activated: true });
  state.presence(blurred, 0);
  assert.equal(state.acknowledge(blurred, 0), false);
  assert.equal(state.count, 1);

  const expired = presence('expired', ['one'], { activated: true });
  state.presence(expired, 0);
  assert.equal(state.acknowledge(expired, 31_000), false);
  assert.equal(state.count, 1);
  assert.equal(state.clients.has('expired'), false);
});

test('stale requests cannot activate an older view', () => {
  const state = new CompletionState();
  state.presence(presence('view', ['one'], { revision: 2, focused: false }), 0);
  assert.equal(state.presence(presence('view', ['one'], { revision: 1, activated: true }), 1), false);
  state.observe('one', true);
  state.observe('one', false);
  assert.equal(state.acknowledge(presence('view', ['one'], { revision: 1, activated: true }), 1), false);
  assert.equal(state.count, 1);
});

test('another window can activate its own session without undoing a blur', () => {
  const state = new CompletionState();
  state.presence(presence('blurred', ['one'], { focused: false }), 0);
  state.observe('one', true);
  state.observe('one', false);
  assert.equal(state.count, 1);
  const other = presence('other-view', ['one'], { activated: true });
  assert.equal(state.presence(other, 1), true);
  assert.equal(state.acknowledge(other, 1), true);
  assert.equal(state.count, 0);
});

test('focused loopback browser activation also acknowledges a viewed session', () => {
  const state = new CompletionState();
  state.observe('one', true);
  state.observe('one', false);
  const browser = presence('browser', ['one'], { desktop: false, activated: true });
  state.presence(browser, 0);
  assert.equal(state.acknowledge(browser, 0), true);
  assert.equal(state.count, 0);
});

test('new run and deletion remove obsolete unread state', () => {
  const state = new CompletionState();
  state.observe('one', true);
  state.observe('one', false);
  state.observe('one', true);
  assert.equal(state.count, 0);
  state.observe('one', false);
  state.forget('one');
  assert.equal(state.count, 0);
  assert.equal(state.running.has('one'), false);
});

test('invalid or oversized presence is rejected', () => {
  assert.equal(validPresence(presence('valid-id', ['one'])), true);
  const { activated, ...missingActivation } = presence('view', []);
  const { protocol, ...missingProtocol } = presence('view', []);
  for (const value of [null, {}, presence('!', []), presence('view', [1]),
    presence('view', [], { revision: -1 }), presence('view', Array(33).fill('one')),
    presence('view', [], { activated: 'yes' }), presence('view', [], { protocol: 1 }),
    missingProtocol, missingActivation])
    assert.equal(validPresence(value), false);
});

test('presence reports only real view changes', () => {
  const state = new CompletionState();
  assert.equal(state.presence(presence('view', ['one']), 0), true);
  assert.equal(state.presence(presence('view', ['one'], { revision: 2 }), 1), false);
  assert.equal(state.presence(presence('view', ['one'], { revision: 3, activated: true }), 2), true);
  assert.equal(state.presence(presence('view', ['two'], { revision: 4 }), 3), true);
  assert.equal(state.presence(presence('view', ['two'], { revision: 5, focused: false }), 4), true);
});