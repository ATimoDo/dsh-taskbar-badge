import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
const calls = [];
const events = new Map();
const storeSubscriptions = new Set();
const generationSubscriptions = new Set();
const cleanups = [];
let current = 'session-39';
let focused = true;
let visible = 'visible';
let plugin;
let registeredTodo;
let todoDisposed = 0;
let slotListener = null;
const OriginalTodo = () => null;
const todoEntry = {
  component: OriginalTodo,
  options: { id: 'todo', order: 0 },
  locale: 'conversation',
};
const slots = {
  entries: () => [todoEntry],
  subscribe: (name, listener) => {
    assert.equal(name, 'conversation.input.dock');
    slotListener = listener;
    return () => { slotListener = null; };
  },
  register: (options, component) => {
    assert.equal(options.name, 'conversation.input.dock');
    assert.equal(options.id, 'todo');
    registeredTodo = { options, component };
    return () => { todoDisposed++; registeredTodo = null; };
  },
};
const React = {
  createElement: (type, props) => ({ type, props }),
};
const requireReact = name => {
  assert.equal(name, 'react');
  return React;
};
const listener = {
  addEventListener: (key, callback) => events.set(key, callback),
  removeEventListener: key => events.delete(key),
};
runInNewContext(source, {
  window: { ...listener, __ModuleLoader__: { load: value => { plugin = value.factory(requireReact); } } },
  navigator: { platform: 'Win32' },
  document: { ...listener, get visibilityState() { return visible; }, hasFocus: () => focused },
  location: { protocol: 'dsh-app:' },
  crypto: { randomUUID: () => 'test-client' }, AbortController, queueMicrotask, setTimeout, clearTimeout,
  setInterval: () => 1, clearInterval() {},
});
assert.ok(plugin, 'plugin factory loaded');
const storeObservable = {
  getSnapshot: () => ({ key: current }),
  subscribe: fn => { storeSubscriptions.add(fn); return () => storeSubscriptions.delete(fn); },
};
const generationObservable = {
  subscribe: fn => { generationSubscriptions.add(fn); return () => generationSubscriptions.delete(fn); },
};
plugin.apply({
  slots,
  uiSession: { adapter: { current: storeObservable } },
  connection: {
    isLoopback: true,
    generation: generationObservable,
    rpc: { call: async (...args) => { calls.push(args); return { ok: true }; } },
  },
  effect: setup => { cleanups.push(setup()); },
});
const flush = () => new Promise(resolve => queueMicrotask(resolve));
await flush();

assert.ok(registeredTodo, 'todo slot wrapper registered');
assert.equal(registeredTodo.options.locale, 'conversation');
assert.equal(registeredTodo.component({ useProjection: () => [
  { content: 'one', status: 'completed' },
  { content: 'two', status: 'completed' },
] }), null, 'all-completed todo dock is hidden');
const pendingElement = registeredTodo.component({
  useProjection: () => [
    { content: 'one', status: 'completed' },
    { content: 'two', status: 'in_progress' },
  ],
  t: () => '',
});
assert.equal(pendingElement.type, OriginalTodo, 'unfinished todo dock still renders the original');
assert.deepEqual(Array.from(calls.at(-1)[2].sessionIds), ['session-39']);
assert.equal(calls.at(-1)[2].activated, true, 'initial page load is an acknowledgement');
assert.equal(calls.at(-1)[2].protocol, 2, 'presence declares the activation protocol');
const sameViewCalls = calls.length;
for (const fn of storeSubscriptions) fn();
await flush();
assert.equal(calls.length, sameViewCalls, 'same view store notifications do not publish');
current = 'other';
for (const fn of storeSubscriptions) fn();
await flush();
assert.deepEqual(Array.from(calls.at(-1)[2].sessionIds), ['other']);
focused = false;
events.get('blur')();
await flush();
assert.deepEqual(Array.from(calls.at(-1)[2].sessionIds), []);
focused = true;
visible = 'hidden';
events.get('visibilitychange')();
await flush();
assert.deepEqual(Array.from(calls.at(-1)[2].sessionIds), []);
focused = true;
visible = 'visible';
const beforeVisible = calls.length;
events.get('visibilitychange')();
await new Promise(resolve => setTimeout(resolve, 350));
assert.equal(calls.length, beforeVisible + 1, 'becoming visible publishes an update');
assert.equal(calls.at(-1)[2].activated, true, 'restoring the page is an acknowledgement');
const beforeFocus = calls.length;
events.get('focus')();
await flush();
assert.equal(calls.length, beforeFocus + 1, 'focus publishes a presence update');
assert.equal(calls.at(-1)[2].activated, false, 'focus alone is not an acknowledgement');
const beforePointer = calls.length;
events.get('pointerdown')();
await flush();
assert.equal(calls.length, beforePointer + 1, 'explicit pointer press publishes one activation');
assert.equal(calls.at(-1)[2].activated, true, 'pointer press is marked as an activation');
assert.deepEqual(Array.from(calls.at(-1)[2].sessionIds), ['other']);
for (const cleanup of cleanups.reverse()) cleanup();
assert.equal(storeSubscriptions.size, 0);
assert.equal(generationSubscriptions.size, 0);
assert.equal(events.size, 0);
assert.equal(todoDisposed, 1);
assert.equal(slotListener, null);
assert.equal(calls.at(-1)[2].focused, false);
assert.equal(calls.at(-1)[2].activated, false);
console.log('Todo shadow, selected view, change, blur, hidden, focus, pointer activation and cleanup: passed');