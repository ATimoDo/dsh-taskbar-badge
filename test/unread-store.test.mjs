import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadUnread, saveUnread } from '../unread-store.js';

const withTemp = fn => {
  const dir = mkdtempSync(join(tmpdir(), 'taskbar-badge-'));
  try { return fn(join(dir, 'unread.json')); } finally { rmSync(dir, { recursive: true, force: true }); }
};

test('a missing file reads as empty', () => withTemp(file => {
  assert.deepEqual(loadUnread(file), []);
}));

test('saved conversations load back unchanged', () => withTemp(file => {
  const entries = [{ sessionId: 'session-a', turn: 3, at: 1000 }];
  assert.equal(saveUnread(file, entries), true);
  assert.deepEqual(loadUnread(file, 2000), entries);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 1);
}));

test('corrupt or foreign files degrade to empty', () => withTemp(file => {
  writeFileSync(file, '{not json', 'utf8');
  assert.deepEqual(loadUnread(file), []);
  writeFileSync(file, JSON.stringify({ version: 2, unread: [{ sessionId: 'a', turn: 1, at: 1 }] }), 'utf8');
  assert.deepEqual(loadUnread(file), []);
}));

test('stale entries and invalid ids are dropped', () => withTemp(file => {
  const now = 40 * 24 * 60 * 60 * 1000;
  writeFileSync(file, JSON.stringify({ version: 1, unread: [
    { sessionId: 'fresh', turn: 1, at: now - 1000 },
    { sessionId: 'stale', turn: 1, at: 1 },
    { sessionId: '', turn: 1, at: now - 1000 },
    { sessionId: 'bad-turn', turn: 'x', at: now - 1000 },
  ] }), 'utf8');
  assert.deepEqual(loadUnread(file, now), [
    { sessionId: 'fresh', turn: 1, at: now - 1000 },
    { sessionId: 'bad-turn', turn: -1, at: now - 1000 },
  ]);
}));

test('at most 200 conversations are restored', () => withTemp(file => {
  const now = 1000;
  const unread = Array.from({ length: 260 }, (_, i) => ({ sessionId: 's' + i, turn: 1, at: now }));
  writeFileSync(file, JSON.stringify({ version: 1, unread }), 'utf8');
  assert.equal(loadUnread(file, now).length, 200);
}));
