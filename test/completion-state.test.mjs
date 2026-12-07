import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CompletionState, validPresence } from '../completion-state.js';
import { observeCompletedTurns } from '../completed-turns.js';

const presence = (clientId, sessionIds, extra = {}) => ({
  protocol: 2, clientId, revision: 1, focused: true, desktop: true, activated: false, sessionIds, ...extra,
});

const session = { id: 'session-a', header: {} };
const reply = turn => ({ type: 'assistant/message', time: 1,
  data: { turn, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] }, stream: [] } });
const end = turn => ({ type: 'turn/end', time: 2, data: { turn, reason: { kind: 'completed' } } });

test('the badge counts unread conversations, not finished rounds', () => {
  const state = new CompletionState();
  assert.equal(state.complete('one', 1), true);
  assert.equal(state.complete('one', 2), false);
  assert.equal(state.complete('two', 7), true);
  assert.equal(state.count, 2);
  assert.equal(state.unread.size, 2);
});

test('the same round is never counted twice', () => {
  const state = new CompletionState();
  assert.equal(state.complete('one', 1), true);
  assert.equal(state.complete('one', 1), false);
  assert.equal(state.count, 1);
});

test('focus alone never clears; opening a conversation clears only that conversation', () => {
  const state = new CompletionState();
  state.complete('one', 1);
  state.complete('two', 1);
  const focused = presence('view', ['one'], { revision: 2 });
  state.presence(focused, 100);
  assert.equal(state.acknowledge(focused, 100), false);
  assert.equal(state.count, 2);

  const clicked = presence('view', ['one'], { revision: 3, activated: true });
  assert.equal(state.presence(clicked, 100), true);
  assert.equal(state.acknowledge(clicked, 100), true);
  assert.equal(state.count, 1);
  assert.equal(state.unread.has('two'), true);
});

test('mark all read clears every conversation', () => {
  const state = new CompletionState();
  state.complete('one', 1);
  state.complete('two', 3);
  assert.equal(state.clearAll(), 2);
  assert.equal(state.count, 0);
});

test('a shell-badge view survives the background heartbeat throttle', () => {
  const state = new CompletionState();
  state.presence(presence('desktop', [], { shellBadge: true }), 0);
  // Chromium throttles a hidden page's 15 s heartbeat to about one a minute,
  // which used to make the Host fall back to the layered badge on top of an
  // overlay the desktop had already painted.
  assert.equal(state.shellBadgeActive(0), true);
  state.presence(presence('browser', [], { desktop: false, shellBadge: false }), 0);
  assert.equal(state.presence(presence('desktop', [], { revision: 2, shellBadge: true }), 70_000), false);
  assert.equal(state.clients.has('desktop'), true);
  assert.equal(state.shellBadgeActive(70_000), true);
  assert.equal(state.ownsBadge('desktop', 70_000), true);
  // It is still pruned once the longer window passes.
  state.prune(300_000);
  assert.equal(state.clients.has('desktop'), false);
  assert.equal(state.shellBadgeActive(300_000), false);
});

test('a browser tab cannot become the badge owner', () => {
  const state = new CompletionState();
  state.presence(presence('browser', [], { desktop: false, shellBadge: false, activated: true }), 0);
  assert.equal(state.ownsBadge('browser'), false);
  state.presence(presence('desktop', [], { shellBadge: true }), 0);
  state.presence(presence('desktop', [], { revision: 2, shellBadge: true, activated: true }), 1);
  assert.equal(state.ownsBadge('desktop', 1), true);
  assert.equal(state.ownsBadge('browser', 1), false);
});

test('unfocused or expired activation cannot clear unread', () => {
  const state = new CompletionState();
  state.complete('one', 1);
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
  state.complete('one', 1);
  assert.equal(state.acknowledge(presence('view', ['one'], { revision: 1, activated: true }), 1), false);
  assert.equal(state.count, 1);
});

test('a focused view is already watching its own session', () => {
  const state = new CompletionState();
  state.presence(presence('view', ['one']), 0);
  assert.equal(state.isWatching('one', 0), true);
  assert.equal(state.isWatching('two', 0), false);
  assert.equal(state.isWatching('one', 31_000), false);

  const blurred = presence('view', ['one'], { revision: 2, focused: false });
  state.presence(blurred, 31_000);
  assert.equal(state.isWatching('one', 31_000), false);
});

test('forgetting a session drops its unread entry', () => {
  const state = new CompletionState();
  state.complete('one', 1);
  state.complete('two', 1);
  assert.equal(state.forget('one'), true);
  assert.equal(state.count, 1);
  assert.equal(state.unread.has('one'), false);
});

test('unread state round-trips through restore and toJSON', () => {
  const state = new CompletionState();
  state.complete('one', 4, 1000);
  state.complete('two', 1, 2000);
  const saved = state.toJSON();
  const restored = new CompletionState();
  restored.restore(saved);
  assert.equal(restored.count, 2);
  assert.equal(restored.unread.get('one').turn, 4);
  // A newer round for the same conversation replaces the stored turn.
  restored.restore([{ sessionId: 'one', turn: 9, at: 3000 }]);
  assert.equal(restored.unread.get('one').turn, 9);
  assert.equal(restored.count, 2);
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

test('the runtime pipeline counts conversations and skips the watched one', () => {
  const state = new CompletionState();
  const observe = observeCompletedTurns(({ sessionId, turn, at }) => {
    if (state.isWatching(sessionId)) return;
    state.complete(sessionId, turn, at);
  });
  observe(session, reply(1)); observe(session, end(1));
  observe(session, reply(2)); observe(session, end(2));
  assert.equal(state.count, 1);

  // The conversation is on screen: the next answer is already seen.
  state.presence(presence('viewer', ['session-a']), Date.now());
  observe(session, reply(3)); observe(session, end(3));
  assert.equal(state.count, 1);

  // Looking away brings the conversation back for the next round.
  state.presence(presence('viewer', ['session-a'], { revision: 2, focused: false }), Date.now());
  observe(session, reply(4)); observe(session, end(4));
  assert.equal(state.count, 1);
  assert.equal(state.lastCompletion.turn, 4);
});

test('presence reports only real view changes', () => {
  const state = new CompletionState();
  assert.equal(state.presence(presence('view', ['one']), 0), true);
  assert.equal(state.presence(presence('view', ['one'], { revision: 2 }), 1), false);
  assert.equal(state.presence(presence('view', ['one'], { revision: 3, activated: true }), 2), true);
  assert.equal(state.presence(presence('view', ['two'], { revision: 4 }), 3), true);
  assert.equal(state.presence(presence('view', ['two'], { revision: 5, focused: false }), 4), true);
});

test('foreground acknowledgement clears only the conversations the visible view shows', () => {
  const state = new CompletionState();
  state.complete('one', 1);
  state.complete('two', 1);
  state.complete('three', 1);
  const focused = presence('view', ['one'], { revision: 2 });
  state.presence(focused, 100);
  state.presence(presence('other', ['two'], { revision: 1, focused: false }), 100);
  assert.equal(state.acknowledgeWatched(200), true);
  assert.equal(state.count, 2);
  assert.equal(state.unread.has('one'), false);
  assert.equal(state.unread.has('two'), true);
  assert.equal(state.unread.has('three'), true);
  assert.equal(state.acknowledgeWatched(200), false);
});

test('a retiring view releases the overlay immediately', () => {
  const state = new CompletionState();
  state.presence(presence('desktop', [], { shellBadge: true }), 0);
  state.presence(presence('desktop', [], { revision: 2, shellBadge: true, activated: true }), 1);
  assert.equal(state.ownsBadge('desktop', 1), true);
  state.presence(presence('desktop', [], { revision: 3, shellBadge: false, retired: true, focused: false }), 2);
  // No waiting for the TTL: a reload or unload must not hold the badge.
  assert.equal(state.clients.has('desktop'), false);
  assert.equal(state.ownsBadge('other', 2), false);
  state.presence(presence('next', [], { shellBadge: true }), 3);
  assert.equal(state.ownsBadge('next', 3), true);
});
