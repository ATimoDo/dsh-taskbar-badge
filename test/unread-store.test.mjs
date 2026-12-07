import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultUnreadFile, loadUnread, profileKey, saveUnread, sessionExists } from '../unread-store.js';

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

test('each profile gets its own cache file', () => {
  const home = mkdtempSync(join(tmpdir(), 'taskbar-badge-profiles-'));
  try {
    const desktop = defaultUnreadFile(home, 'desktop');
    const work = defaultUnreadFile(home, 'work');
    assert.notEqual(desktop, work);
    saveUnread(desktop, [{ sessionId: 'a', at: Date.now(), turn: 1 }]);
    saveUnread(work, [{ sessionId: 'b', at: Date.now(), turn: 1 }]);
    assert.deepEqual(loadUnread(desktop).map(entry => entry.sessionId), ['a']);
    assert.deepEqual(loadUnread(work).map(entry => entry.sessionId), ['b']);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('the single-file cache is migrated into the profile directory', () => {
  const home = mkdtempSync(join(tmpdir(), 'taskbar-badge-migrate-'));
  try {
    const legacy = join(home, 'taskbar-badge', 'unread.json');
    mkdirSync(join(home, 'taskbar-badge'), { recursive: true });
    writeFileSync(legacy, JSON.stringify({ version: 1, unread: [{ sessionId: 'old', at: Date.now(), turn: 3 }] }));
    const target = defaultUnreadFile(home, 'desktop');
    assert.equal(existsSync(target), true);
    assert.deepEqual(loadUnread(target).map(entry => entry.sessionId), ['old']);
    assert.equal(existsSync(legacy), false);
    // A second profile never steals the migrated file.
    const other = defaultUnreadFile(home, 'work');
    assert.deepEqual(loadUnread(other), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('profileKey reads the launcher argument and falls back', () => {
  assert.equal(profileKey(['node', 'C:\\Users\\me\\.dsh\\profiles\\work']), 'work');
  assert.equal(profileKey(['node', '/home/me/.dsh/profiles/desk top/']), 'desk_top');
  assert.equal(profileKey(['node', 'index.js']), 'default');
});

test('sessionExists tells a real delete from an unload', () => {
  const home = mkdtempSync(join(tmpdir(), 'taskbar-badge-sessions-'));
  try {
    const dir = join(home, 'sessions', '--workspace--', 'session-1');
    mkdirSync(dir, { recursive: true });
    assert.equal(sessionExists('session-1', home), true);
    assert.equal(sessionExists('session-2', home), false);
    // No session store at all: assume the conversation still exists.
    assert.equal(sessionExists('session-1', join(home, 'missing')), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
