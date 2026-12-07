import assert from 'node:assert/strict';
import test from 'node:test';

import { observeCompletedTurns } from '../completed-turns.js';

const root = id => ({ id, header: { origin: undefined } });
const child = (id, header) => ({ id, header: { origin: undefined, ...header } });
const text = value => ({ type: 'text', text: value });
const message = (turn, content, extra = {}) => ({
  type: 'assistant/message', time: 1,
  data: { turn, step: 1, message: { role: 'assistant', content }, stream: [], ...extra },
});
const end = (turn, kind = 'completed') => ({ type: 'turn/end', time: 2, data: { turn, reason: { kind } } });

/** Feed a sequence to a fresh observer and return the notifications. */
function play(session, events) {
  const seen = [];
  const observe = observeCompletedTurns(event => seen.push(event));
  for (const event of events) observe(session, event);
  return seen;
}

test('a readable reply that finishes its turn counts once', () => {
  const seen = play(root('a'), [message(1, [text('done')]), end(1)]);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].sessionId, 'a');
  assert.equal(seen[0].turn, 1);
});

test('image and file results are readable replies', () => {
  assert.equal(play(root('a'), [message(1, [{ type: 'image', attachment: {} }]), end(1)]).length, 1);
  assert.equal(play(root('a'), [message(1, [{ type: 'file', attachment: {} }]), end(1)]).length, 1);
  assert.equal(play(root('a'), [message(1, [text('  ')]), end(1)]).length, 0);
});

test('reasoning only, blank text and tool calls are not replies', () => {
  assert.equal(play(root('a'), [message(1, [{ type: 'reasoning', text: 'thinking' }]), end(1)]).length, 0);
  assert.equal(play(root('a'), [message(1, [text('')]), end(1)]).length, 0);
  assert.equal(play(root('a'), [message(1, [
    { type: 'text', text: 'Let me look.' },
    { type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' },
  ]), end(1)]).length, 0);
});

test('a progress message followed by the final reply still counts', () => {
  const seen = play(root('a'), [
    message(1, [text('Checking.'), { type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' }]),
    message(1, [text('Here is the answer.')]),
    end(1),
  ]);
  assert.equal(seen.length, 1);
});

test('a reply followed by another tool-call message does not count', () => {
  assert.equal(play(root('a'), [
    message(1, [text('Here is the answer.')]),
    message(1, [{ type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' }]),
    end(1),
  ]).length, 0);
});

test('interrupted or non-completed turns do not count', () => {
  assert.equal(play(root('a'), [message(1, [text('partial')], { interrupted: true }), end(1)]).length, 0);
  for (const kind of ['aborted', 'blocked', 'error', 'max-tokens', 'interrupted', 'forked'])
    assert.equal(play(root('a'), [message(1, [text('done')]), end(1, kind)]).length, 0);
});

test('a mismatched turn number or a missing reply does not count', () => {
  assert.equal(play(root('a'), [message(1, [text('done')]), end(2)]).length, 0);
  assert.equal(play(root('a'), [end(1)]).length, 0);
  assert.equal(play(root('a'), [message(1, [text('done')]), end('1')]).length, 0);
});

test('a duplicated turn end counts once', () => {
  assert.equal(play(root('a'), [message(1, [text('done')]), end(1), end(1)]).length, 1);
});

test('two sessions count independently and interleave safely', () => {
  const seen = [];
  const observe = observeCompletedTurns(event => seen.push(event));
  const a = root('a');
  const b = root('b');
  observe(a, message(1, [text('a done')]));
  observe(b, message(4, [text('b done')]));
  observe(a, end(1));
  observe(b, end(4));
  assert.deepEqual(seen.map(event => [event.sessionId, event.turn]), [['a', 1], ['b', 4]]);
});

test('each finished round in one session counts', () => {
  const seen = play(root('a'), [
    message(1, [text('one')]), end(1),
    message(2, [text('two')]), end(2),
  ]);
  assert.equal(seen.length, 2);
});

test('subagent sessions are ignored', () => {
  assert.equal(play({ id: 'child', header: { origin: 'subagent' } },
    [message(1, [text('done')]), end(1)]).length, 0);
});

test('delegated child sessions are ignored too', () => {
  for (const header of [
    { parentSession: 'parent' },
    { parentSessionId: 'parent' },
    { parentId: 'parent' },
    { delegationDepth: 1 },
  ]) {
    assert.equal(play(child('child', header), [message(1, [text('done')]), end(1)]).length, 0,
      `expected ${JSON.stringify(header)} to be treated as a child session`);
  }
});

test('the candidate is keyed by session id, not by object identity', () => {
  // The feed may hand over a fresh wrapper per event; an identity-keyed map
  // silently forgot the candidate turn between message and turn/end.
  const seen = [];
  const observe = observeCompletedTurns(event => seen.push(event));
  observe({ id: 'a', header: { origin: 'user' } }, message(4, [text('ok')]));
  observe({ id: 'a', header: { origin: 'user' } }, end(4));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].sessionId, 'a');
});

test('the candidate queue stays bounded', () => {
  const seen = [];
  const observe = observeCompletedTurns(event => seen.push(event));
  for (let index = 0; index < 400; index += 1) {
    observe(root(`bulk-${index}`), message(1, [text('x')]));
  }
  observe(root('bulk-399'), end(1));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].sessionId, 'bulk-399');
});