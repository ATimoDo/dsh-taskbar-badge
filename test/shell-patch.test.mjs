import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  applyNativeOverlay,
  forceRestoreNativeOverlay,
  nativeOverlayStatus,
  removeNativeOverlay,
} from '../shell-patch.js';

const MAIN_SOURCE = [
  'import { BrowserWindow, ipcMain, nativeImage } from "electron";',
  'const DESKTOP_IPC = {',
  '\tdeviceInfo: "dsh-desktop:device-info",',
  '};',
  'const assertProductSender = (event) => event;',
  '\tipcMain.handle(DESKTOP_IPC.deviceInfo, (event) => {',
  '\t\tassertProductSender(event);',
  '\t\treturn {};',
  '\t});',
  '',
].join('\n');

const PRELOAD_SOURCE = [
  'const DESKTOP_IPC = {',
  '\tdeviceInfo: "dsh-desktop:device-info",',
  '};',
  'function createProductApi() {',
  '\treturn {',
  '\t\tdeviceInfo: () => electron.ipcRenderer.invoke(DESKTOP_IPC.deviceInfo),',
  '\t};',
  '}',
  '',
].join('\n');

function buildAsar(file) {
  const entries = [
    { path: ['lib', 'main.js'], data: Buffer.from(MAIN_SOURCE, 'utf8') },
    { path: ['lib', 'preload-app.cjs'], data: Buffer.from(PRELOAD_SOURCE, 'utf8') },
    { path: ['package.json'], data: Buffer.from(JSON.stringify({ name: 'fake-shell', version: '0.0.1' }), 'utf8') },
  ];
  const header = { files: {} };
  let offset = 0;
  for (const entry of entries) {
    let node = header;
    for (const part of entry.path.slice(0, -1)) {
      node.files[part] ??= { files: {} };
      node = node.files[part];
    }
    node.files[entry.path.at(-1)] = {
      size: entry.data.length,
      offset: String(offset),
      // A packaged shell carries integrity records; the patch must keep them
      // valid without changing the header size.
      integrity: {
        algorithm: 'SHA256',
        hash: createHash('sha256').update(entry.data).digest('hex'),
        blockSize: 4 * 1024 * 1024,
        blocks: [createHash('sha256').update(entry.data).digest('hex')],
      },
    };
    offset += entry.data.length;
  }
  const json = Buffer.from(JSON.stringify(header), 'utf8');
  const padding = 16;
  const headerSize = 8 + json.length + padding;
  const dataBase = 8 + headerSize;
  const buffer = Buffer.alloc(dataBase + offset);
  buffer.writeUInt32LE(4, 0);
  buffer.writeUInt32LE(headerSize, 4);
  buffer.writeUInt32LE(json.length + 4, 8);
  buffer.writeUInt32LE(json.length, 12);
  json.copy(buffer, 16);
  let cursor = dataBase;
  for (const entry of entries) {
    entry.data.copy(buffer, cursor);
    cursor += entry.data.length;
  }
  writeFileSync(file, buffer);
  return buffer.length;
}

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-badge-patch-'));
  const asar = join(root, 'app.asar');
  buildAsar(asar);
  const home = join(root, 'home');
  mkdirSync(join(home, 'profiles', 'desktop', 'node_modules'), { recursive: true });
  return { root, asar, home, stateDir: join(home, 'taskbar-badge', 'shell-patch') };
}

test('applies, is idempotent, and rolls back byte-for-byte', () => {
  const { root, asar, home } = workspace();
  const original = readFileSync(asar);
  process.env.DSH_HOME = home;
  try {
    const before = nativeOverlayStatus(asar);
    assert.equal(before.available, true);
    assert.equal(before.patched, false);
    assert.equal(before.appVersion, '0.0.1');

    const applied = applyNativeOverlay(asar);
    assert.equal(applied.patched, true);
    assert.equal(applied.changed, true);
    assert.equal(applied.recoverable, true);
    assert.equal(applied.autoRestore, true);
    assert.ok(readFileSync(asar).includes('dsh-desktop:badge-set'));
    assert.ok(readFileSync(asar).includes(Buffer.from('dsh-taskbar-badge:auto-restore')));

    assert.equal(applyNativeOverlay(asar).changed, false);

    const removed = removeNativeOverlay(asar);
    assert.equal(removed.patched, false);
    assert.deepEqual(readFileSync(asar), original);
  } finally {
    delete process.env.DSH_HOME;
    rmSync(root, { recursive: true, force: true });
  }
});

test('manual restore works after the state record is lost', () => {
  const { root, asar, home, stateDir } = workspace();
  const original = readFileSync(asar);
  process.env.DSH_HOME = home;
  try {
    applyNativeOverlay(asar);
    rmSync(join(stateDir, 'state.json'), { force: true });
    const status = nativeOverlayStatus(asar);
    assert.equal(status.recoverable, true);
    assert.equal(status.backup, null);

    const restored = forceRestoreNativeOverlay(asar);
    assert.equal(restored.forced, true);
    assert.equal(restored.patched, false);
    assert.deepEqual(readFileSync(asar), original);
  } finally {
    delete process.env.DSH_HOME;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a different build refuses both rollback and manual restore', () => {
  const { root, asar, home } = workspace();
  process.env.DSH_HOME = home;
  try {
    applyNativeOverlay(asar);
    // A DSH update replaces the archive: the old directory header must never be
    // written over it, even through the "force" path.
    writeFileSync(asar, Buffer.concat([readFileSync(asar), Buffer.from('trailing')]));
    assert.throws(() => removeNativeOverlay(asar), /app-asar-changed/);
    assert.throws(() => forceRestoreNativeOverlay(asar), /app-asar-updated/);
    const status = nativeOverlayStatus(asar);
    assert.equal(status.recoverable, false);
    assert.equal(status.backupStale, true);
  } finally {
    delete process.env.DSH_HOME;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a corrupted header at the patched size can still be restored', () => {
  const { root, asar, home } = workspace();
  const original = readFileSync(asar);
  process.env.DSH_HOME = home;
  try {
    applyNativeOverlay(asar);
    // Same size, broken directory: exactly what an interrupted header write
    // leaves behind. Automatic rollback refuses (hash mismatch), the manual
    // restore must still recover it.
    const broken = readFileSync(asar);
    broken.write('garbage-header', 0, 'utf8');
    writeFileSync(asar, broken);
    // The archive no longer parses, so the automatic path cannot even tell it is
    // patched; the recovery record still advertises a manual restore.
    assert.equal(removeNativeOverlay(asar).changed, false);
    const status = nativeOverlayStatus(asar);
    assert.equal(status.available, false);
    assert.equal(status.recoverable, true);
    const restored = forceRestoreNativeOverlay(asar);
    assert.equal(restored.patched, false);
    assert.deepEqual(readFileSync(asar), original);
  } finally {
    delete process.env.DSH_HOME;
    rmSync(root, { recursive: true, force: true });
  }
});

test('recovers a half-written header from the journal', () => {
  const { root, asar, home, stateDir } = workspace();
  const original = readFileSync(asar);
  process.env.DSH_HOME = home;
  try {
    applyNativeOverlay(asar);
    const state = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8'));
    const patched = readFileSync(asar);
    // Rewind to "data appended, header half written".
    writeFileSync(asar, original);
    writeFileSync(join(stateDir, 'journal.json'), JSON.stringify({ ...state, phase: 'applying' }));
    writeFileSync(join(stateDir, 'header.bin'), original.subarray(0, state.dataBase));
    const handle = readFileSync(asar);
    handle.write('garbage-header', 0, 'utf8');
    writeFileSync(asar, handle);
    const status = nativeOverlayStatus(asar);
    assert.equal(status.recovery, 'restored');
    assert.deepEqual(readFileSync(asar), original);
    assert.ok(patched.length > original.length);
  } finally {
    delete process.env.DSH_HOME;
    rmSync(root, { recursive: true, force: true });
  }
});

test('promotes a completed journal instead of redoing the patch', () => {
  const { root, asar, home, stateDir } = workspace();
  process.env.DSH_HOME = home;
  try {
    applyNativeOverlay(asar);
    const state = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8'));
    const header = readFileSync(join(stateDir, 'header.bin'));
    rmSync(join(stateDir, 'state.json'), { force: true });
    writeFileSync(join(stateDir, 'journal.json'), JSON.stringify({ ...state, phase: 'applying' }));
    writeFileSync(join(stateDir, 'header.bin'), header);
    const status = nativeOverlayStatus(asar);
    assert.equal(status.recovery, 'completed');
    assert.equal(status.patched, true);
    assert.ok(statSync(join(stateDir, 'state.json')).size > 0);
    assert.equal(removeNativeOverlay(asar).patched, false);
  } finally {
    delete process.env.DSH_HOME;
    rmSync(root, { recursive: true, force: true });
  }
});
