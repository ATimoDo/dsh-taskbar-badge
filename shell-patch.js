import { createHash } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

// Electron's fs is ASAR-aware: reading app.asar itself through it fails with
// ENOENT. original-fs reaches the real file; plain Node uses node:fs.
const require = createRequire(import.meta.url);
let fs = nodeFs;
try {
  if (process.versions.electron) fs = require('original-fs');
} catch { }
const fsConstants = fs.constants ?? nodeFs.constants;

const CHANNEL = 'dsh-desktop:badge-set';
const MAIN = ['lib', 'main.js'];
const PRELOAD = ['lib', 'preload-app.cjs'];
const PATCH_VERSION = 2;
const RESTORE_GUARD = 'dsh-taskbar-badge:auto-restore';

// Injected into lib/main.js. Runs during module evaluation, before any window
// loads, and puts the original app.asar back when the plugin no longer exists in
// any profile. Uninstall therefore reverts itself on the next start; a plain
// quit or a disable/uninstall-then-reinstall leaves the patch alone.
const RESTORE_BOOTSTRAP = [
  '/* ' + RESTORE_GUARD + ' */',
  'const __dshBadgeRequire = __dshBadgeCreateRequire(import.meta.url);',
  '(() => {',
  '  try {',
  '    let fs;',
  '    try { fs = __dshBadgeRequire("original-fs"); } catch { fs = __dshBadgeRequire("node:fs"); }',
  '    const path = __dshBadgeRequire("node:path");',
  '    const os = __dshBadgeRequire("node:os");',
  '    const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");',
  '    const dir = path.join(home, "taskbar-badge", "shell-patch");',
  '    let prefs = {};',
  '    try { prefs = JSON.parse(fs.readFileSync(path.join(dir, "prefs.json"), "utf8")); } catch { }',
  '    if (prefs.autoRestore === false) return;',
  '    const stateFile = path.join(dir, "state.json");',
  '    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));',
  '    const profiles = path.join(home, "profiles");',
  '    const installed = fs.readdirSync(profiles).some((profile) =>',
  '      fs.existsSync(path.join(profiles, profile, "node_modules", "dsh-taskbar-badge", "package.json")));',
  '    if (installed) return;',
  '    const headerFile = path.join(dir, "header.bin");',
  '    const header = fs.readFileSync(headerFile);',
  '    if (header.length !== state.dataBase) return;',
  '    const handle = fs.openSync(state.appAsar, "r+");',
  '    try {',
  '      fs.writeSync(handle, header, 0, header.length, 0);',
  '      fs.fsyncSync(handle);',
  '      fs.ftruncateSync(handle, state.originalSize);',
  '      fs.fsyncSync(handle);',
  '    } finally { fs.closeSync(handle); }',
  '    fs.rmSync(stateFile, { force: true });',
  '    fs.rmSync(headerFile, { force: true });',
  '    fs.rmSync(path.join(dir, "backup.json"), { force: true });',
  '    fs.rmSync(path.join(dir, "journal.json"), { force: true });',
  '    console.log("dsh-taskbar-badge: restored app.asar after uninstall");',
  '  } catch { }',
  '})();',
  '',
].join('\n');

function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}

function backupDir() {
  return join(dshHome(), 'taskbar-badge', 'shell-patch');
}

function stateFile() {
  return join(backupDir(), 'state.json');
}

function headerFile() {
  return join(backupDir(), 'header.bin');
}

function journalFile() {
  return join(backupDir(), 'journal.json');
}

// Recovery record, independent of state.json: a lost or edited state file must
// not make a manual restore impossible.
function backupFile() {
  return join(backupDir(), 'backup.json');
}

function prefsFile() {
  return join(backupDir(), 'prefs.json');
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Writes a small file through a temporary name and fsyncs it, so a crash can
// never leave a half-written backup or journal behind.
function writeDurable(file, data) {
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, data, 0, data.length, 0);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export function appAsarPath() {
  const candidates = [];
  if (typeof process.resourcesPath === 'string') candidates.push(join(process.resourcesPath, 'app.asar'));
  candidates.push(join(dirname(process.execPath), 'resources', 'app.asar'));
  return candidates.find(candidate => fs.existsSync(candidate)) ?? candidates[0];
}

// Header + directory only: the data area of a packaged app.asar is hundreds of
// megabytes and never needs to be in memory to repoint two entries.
function readAsarHeader(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const headerSize = head.readUInt32LE(4);
    const jsonLength = head.readUInt32LE(12);
    const dataBase = 8 + headerSize;
    const raw = Buffer.alloc(dataBase);
    fs.readSync(fd, raw, 0, dataBase, 0);
    const header = JSON.parse(raw.subarray(16, 16 + jsonLength).toString('utf8'));
    const entry = parts => {
      let node = header;
      for (const part of parts) {
        node = node?.files?.[part];
        if (!node) return null;
      }
      return node;
    };
    const read = parts => {
      const item = entry(parts);
      if (!item || item.unpacked) return null;
      const buffer = Buffer.alloc(Number(item.size));
      const readFd = fs.openSync(file, 'r');
      try {
        fs.readSync(readFd, buffer, 0, buffer.length, dataBase + Number(item.offset));
      } finally {
        fs.closeSync(readFd);
      }
      return buffer;
    };
    return {
      header,
      headerSize,
      jsonLength,
      dataBase,
      originalSize: fs.fstatSync(fd).size,
      raw,
      entry,
      read,
    };
  } finally {
    fs.closeSync(fd);
  }
}

// Size plus hash of the header region only. Enough to tell the original file,
// a completed patch and a half-written header apart without reading the data.
function headerRegion(file, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const length2 = Math.min(length, size);
    const buffer = Buffer.alloc(length2);
    fs.readSync(fd, buffer, 0, length2, 0);
    return { size, hash: sha256(buffer) };
  } finally {
    fs.closeSync(fd);
  }
}

function restoreHeader(file, header, originalSize) {
  const fd = fs.openSync(file, 'r+');
  try {
    fs.writeSync(fd, header, 0, header.length, 0);
    fs.fsyncSync(fd);
    fs.ftruncateSync(fd, originalSize);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Repairs an interrupted apply/rollback. Called from every inspection, so a
 * crash between "append the new entries" and "write the new header" is healed
 * the next time the plugin loads instead of leaving DSH unable to start.
 */
function recoverIfInterrupted(file) {
  const journal = readJson(journalFile());
  if (!journal) return '';
  if (journal.version !== PATCH_VERSION || journal.appAsar !== file) {
    // A journal for another installation (or an older format) cannot be
    // applied safely here; keep it so the user can inspect it by hand.
    return 'journal-foreign';
  }
  let current;
  try {
    current = headerRegion(file, journal.dataBase);
  } catch {
    return 'journal-unreadable';
  }
  const patched = current.size === journal.patchedSize && current.hash === journal.patchedHeaderHash;
  const original = current.size === journal.originalSize && current.hash === journal.originalHeaderHash;
  if (patched) {
    writeDurable(stateFile(), Buffer.from(JSON.stringify({ ...journal, phase: 'applied' }, null, 2)));
    fs.rmSync(journalFile(), { force: true });
    return 'completed';
  }
  if (original) {
    // The mutation never reached the header: nothing changed on disk.
    fs.rmSync(journalFile(), { force: true });
    fs.rmSync(headerFile(), { force: true });
    fs.rmSync(backupFile(), { force: true });
    return 'rolled-back';
  }
  const header = readHeaderBackup(journal);
  if (!header) return 'recovery-needed';
  try {
    restoreHeader(file, header, journal.originalSize);
    if (sha256(header) !== journal.originalHeaderHash) return 'recovery-needed';
  } catch {
    return 'recovery-failed';
  }
  fs.rmSync(journalFile(), { force: true });
  fs.rmSync(headerFile(), { force: true });
  fs.rmSync(backupFile(), { force: true });
  return 'restored';
}

function readHeaderBackup(journal) {
  try {
    const header = fs.readFileSync(headerFile());
    if (header.length !== journal.dataBase) return null;
    if (sha256(header) !== journal.originalHeaderHash) return null;
    return header;
  } catch {
    return null;
  }
}

function patchMain(source) {
  if (!source.includes('nativeImage') || !source.includes('assertProductSender')) {
    throw new Error('unsupported-main-scope');
  }
  let next = source;
  if (!next.includes(CHANNEL)) {
    const anchor = '\tdeviceInfo: "dsh-desktop:device-info",';
    if (!next.includes(anchor)) throw new Error('unsupported-main-constants');
    next = next.replace(anchor, `\tbadgeSet: "${CHANNEL}",\n${anchor}`);
  }
  if (!next.includes('DESKTOP_IPC.badgeSet')) {
    const anchor = '\tipcMain.handle(DESKTOP_IPC.deviceInfo, (event) => {';
    if (!next.includes(anchor)) throw new Error('unsupported-main-handler');
    const handler = [
      `\tipcMain.handle(DESKTOP_IPC.badgeSet, (event, dataUrl, description) => {`,
      '\t\tconst window = assertProductSender(event);',
      '\t\tconst image = typeof dataUrl === "string" && dataUrl.length > 0 ? nativeImage.createFromDataURL(dataUrl) : null;',
      '\t\twindow.setOverlayIcon(image !== null && !image.isEmpty() ? image : null, typeof description === "string" ? description : "");',
      '\t});',
      '',
    ].join('\n');
    next = next.replace(anchor, handler + anchor);
  }
  // The package can be uninstalled while the patch is already on disk, and at
  // that point nothing from the plugin runs any more. This bootstrap is part of
  // the patch itself: at startup it checks whether the plugin is still present
  // in any profile and, when it is gone and auto-restore is on, puts the
  // original app.asar back before the window loads.
  if (!next.includes(RESTORE_GUARD)) {
    const anchor = '\tipcMain.handle(DESKTOP_IPC.badgeSet, (event, dataUrl, description) => {';
    if (!next.includes(anchor)) throw new Error('unsupported-main-handler');
    // Reuse an existing createRequire binding when the shell already imports
    // one; otherwise add an aliased import so the bootstrap stays self-contained.
    const nodeModuleImport = source.match(/import\s*\{([^}]*)\}\s*from\s*["']node:module["']/);
    let factory = '';
    if (nodeModuleImport) {
      const binding = nodeModuleImport[1].split(',')
        .map(part => part.trim())
        .find(part => /^createRequire(\s+as\s+[\w$]+)?$/.test(part));
      if (binding) factory = binding.includes(' as ')
        ? binding.split(/\s+as\s+/)[1].trim()
        : 'createRequire';
    }
    if (!factory) {
      factory = '__dshBadgeCreateRequire';
      const importAnchor = 'import { BrowserWindow,';
      if (!next.includes(importAnchor)) throw new Error('unsupported-main-imports');
      next = next.replace(importAnchor,
        `import { createRequire as ${factory} } from "node:module";\n` + importAnchor);
    }
    next = next.replace(anchor,
      RESTORE_BOOTSTRAP.split('__dshBadgeCreateRequire').join(factory) + anchor);
  }
  return next;
}

function patchPreload(source) {
  let next = source;
  if (!next.includes(CHANNEL)) {
    const anchor = '\tdeviceInfo: "dsh-desktop:device-info",';
    if (!next.includes(anchor)) throw new Error('unsupported-preload-constants');
    next = next.replace(anchor, `\tbadgeSet: "${CHANNEL}",\n${anchor}`);
  }
  if (!next.includes('badge: {')) {
    const anchor = '\t\tdeviceInfo: () => electron.ipcRenderer.invoke(DESKTOP_IPC.deviceInfo),';
    if (!next.includes(anchor)) throw new Error('unsupported-preload-api');
    const badge = [
      '\t\tbadge: {',
      '\t\t\tset: (dataUrl, description) => electron.ipcRenderer.invoke(DESKTOP_IPC.badgeSet, dataUrl, description)',
      '\t\t},',
    ].join('\n');
    next = next.replace(anchor, badge + '\n' + anchor);
  }
  return next;
}

// Recomputes the asar integrity records for an entry we rewrote. Deleting them
// would work only while Electron's integrity fuse is off; recomputing keeps the
// patch valid if a future DSH build turns that fuse on. An entry that had no
// record keeps none, so the JSON never grows just for this.
function resealIntegrity(entry, data) {
  if (!entry.integrity) return;
  const blockSize = entry.integrity.blockSize ?? 4 * 1024 * 1024;
  const blocks = [];
  for (let offset = 0; offset < data.length; offset += blockSize) {
    blocks.push(sha256(data.subarray(offset, Math.min(data.length, offset + blockSize))));
  }
  entry.integrity = { algorithm: 'SHA256', hash: sha256(data), blockSize, blocks };
}

function appVersion(asar) {
  try {
    const raw = asar.read(['package.json']);
    return raw ? JSON.parse(raw.toString('utf8')).version ?? '' : '';
  } catch {
    return '';
  }
}

function readPrefs() {
  const prefs = readJson(prefsFile());
  return prefs && typeof prefs === 'object' ? prefs : {};
}

export function setAutoRestore(enabled) {
  const prefs = { ...readPrefs(), autoRestore: enabled !== false };
  fs.mkdirSync(backupDir(), { recursive: true });
  writeDurable(prefsFile(), Buffer.from(JSON.stringify(prefs, null, 2)));
  return { autoRestore: prefs.autoRestore };
}

/**
 * Restores from the recovery record even when the automatic rollback refuses
 * because the current header does not match what the patch wrote (a crash
 * mid-write, a half-copied file). It still refuses when the file is no longer
 * the build the backup came from: a DSH update changes the size and/or version,
 * and writing an old directory over it would corrupt the installation.
 */
export function forceRestoreNativeOverlay(file = appAsarPath()) {
  const recovery = readJson(backupFile());
  if (!recovery || recovery.appAsar !== file) throw new Error('no-patch-backup');
  const header = readHeaderBackup(recovery);
  if (!header) throw new Error('no-patch-backup');
  const current = headerRegion(file, recovery.dataBase);
  // The appended data is what the patch added; the size must still be exactly
  // that. Anything else means the file was replaced (DSH update) or truncated.
  if (current.size !== recovery.patchedSize) throw new Error('app-asar-updated');
  // The header may be corrupt, but if it still parses the version must match.
  let version = '';
  try { version = appVersion(readAsarHeader(file)); } catch { version = ''; }
  if (recovery.appVersion && version && version !== recovery.appVersion) {
    throw new Error('app-asar-updated');
  }
  // A header that parses and still carries the patch is the normal case; a
  // corrupt one cannot be trusted, but the exact size above already proves the
  // file is the one this backup belongs to.
  restoreHeader(file, header, recovery.originalSize);
  fs.rmSync(headerFile(), { force: true });
  fs.rmSync(stateFile(), { force: true });
  fs.rmSync(backupFile(), { force: true });
  fs.rmSync(journalFile(), { force: true });
  return { ...inspect(file), changed: true, forced: true };
}

/**
 * Whether the backup can be used for this exact archive. A backup belongs to one
 * DSH build: after an update the size and/or version differ, and writing the old
 * directory over the new file would corrupt the installation. This must work
 * even when the header no longer parses, because that is exactly when the manual
 * restore is needed.
 */
function describeBackup(file, record, version) {
  const result = { recoverable: false, backupStale: false, backupStaleReason: '' };
  if (!record || record.appAsar !== file || record.originalSize === undefined
    || typeof record.patchedSize !== 'number' || !fs.existsSync(headerFile())) {
    return result;
  }
  let sizeOk = false;
  try {
    sizeOk = headerRegion(file, record.dataBase).size === record.patchedSize;
  } catch {
    sizeOk = false;
  }
  const versionMismatch = Boolean(record.appVersion && version && record.appVersion !== version);
  result.recoverable = sizeOk && !versionMismatch;
  if (!result.recoverable) {
    result.backupStale = true;
    result.backupStaleReason = versionMismatch ? 'dsh-updated' : 'app-asar-changed';
  }
  return result;
}

function inspect(file = appAsarPath()) {
  const result = { available: false, patched: false, restartRequired: false, appAsar: file };
  if (!file || !fs.existsSync(file)) {
    return { ...result, reason: 'app-asar-missing' };
  }
  const recovery = recoverIfInterrupted(file);
  if (recovery) result.recovery = recovery;
  // Restore availability is derived from the recovery record alone, so it works
  // even when the archive header is corrupt and cannot be parsed.
  const record = readJson(backupFile());
  result.autoRestore = readPrefs().autoRestore !== false;
  let asar;
  try {
    asar = readAsarHeader(file);
  } catch (error) {
    const described = describeBackup(file, record, '');
    return { ...result, ...described, reason: 'app-asar-unreadable', error: String(error?.message ?? error) };
  }
  const version = appVersion(asar);
  result.appVersion = version;
  Object.assign(result, describeBackup(file, record, version));
  const main = asar.read(MAIN);
  const preload = asar.read(PRELOAD);
  result.available = main !== null && preload !== null;
  if (!result.available) return { ...result, reason: 'desktop-shell-missing' };
  result.patched = main.includes(CHANNEL) && preload.includes(CHANNEL);
  result.restartRequired = result.patched;
  try {
    fs.accessSync(file, fsConstants.W_OK);
    result.writable = true;
  } catch {
    result.writable = false;
  }
  const state = readJson(stateFile());
  if (state && (state.appAsar !== file || state.originalSize === undefined)) result.backup = null;
  else result.backup = state;
  // A DSH update replaces app.asar: the recorded version no longer matches, so
  // the patch left behind is from the previous build and must be re-applied.
  if (state?.appVersion && version && state.appVersion !== version) {
    result.stale = true;
    result.staleReason = 'dsh-updated';
  }
  return result;
}

export function nativeOverlayStatus(file = appAsarPath()) {
  return inspect(file);
}

export function applyNativeOverlay(file = appAsarPath()) {
  const before = inspect(file);
  if (!before.available) throw new Error(before.reason);
  if (before.patched) return { ...before, changed: false };
  if (!before.writable) throw new Error('app-asar-read-only');

  const asar = readAsarHeader(file);
  const main = asar.read(MAIN);
  const preload = asar.read(PRELOAD);
  if (!main || !preload) throw new Error('desktop-shell-missing');
  const sourceMain = main.toString('utf8');
  const sourcePreload = preload.toString('utf8');
  const nextMain = patchMain(sourceMain);
  const nextPreload = patchPreload(sourcePreload);
  if (nextMain === sourceMain && nextPreload === sourcePreload) {
    throw new Error('patch-not-needed');
  }

  const mainData = Buffer.from(nextMain, 'utf8');
  const preloadData = Buffer.from(nextPreload, 'utf8');
  const mainOffset = asar.originalSize - asar.dataBase;
  const preloadOffset = mainOffset + mainData.length;
  const mainEntry = asar.entry(MAIN);
  const preloadEntry = asar.entry(PRELOAD);
  mainEntry.offset = String(mainOffset);
  mainEntry.size = mainData.length;
  preloadEntry.offset = String(preloadOffset);
  preloadEntry.size = preloadData.length;
  resealIntegrity(mainEntry, mainData);
  resealIntegrity(preloadEntry, preloadData);

  const json = Buffer.from(JSON.stringify(asar.header), 'utf8');
  // The directory sits in a fixed-size header region: dataBase = 8 + headerSize
  // and the JSON starts at 16, so anything that fits before dataBase is legal.
  // Growing entry offsets by a few characters is common, so use that headroom
  // instead of requiring the byte count to stay identical.
  const capacity = asar.dataBase - 16;
  if (json.length > capacity) throw new Error('asar-header-does-not-fit');
  const headerBytes = Buffer.from(asar.raw);
  headerBytes.fill(0x20, 16, asar.dataBase);
  json.copy(headerBytes, 16);
  headerBytes.writeUInt32LE(json.length, 12);

  const state = {
    version: PATCH_VERSION,
    phase: 'applied',
    appAsar: file,
    appVersion: appVersion(asar),
    originalSize: asar.originalSize,
    dataBase: asar.dataBase,
    jsonLength: asar.jsonLength,
    originalHeaderHash: sha256(asar.raw),
    patchedHeaderHash: sha256(headerBytes),
    patchedSize: asar.originalSize + mainData.length + preloadData.length,
    appliedAt: Date.now(),
  };

  fs.mkdirSync(backupDir(), { recursive: true });
  // 1. Backup first. Nothing is written to app.asar until this is durable.
  writeDurable(headerFile(), asar.raw);
  // The recovery record survives a lost or hand-edited state.json, which is what
  // the manual "restore now" button uses.
  writeDurable(backupFile(), Buffer.from(JSON.stringify({
    version: PATCH_VERSION,
    appAsar: file,
    appVersion: state.appVersion,
    originalSize: state.originalSize,
    patchedSize: state.patchedSize,
    dataBase: state.dataBase,
    originalHeaderHash: state.originalHeaderHash,
    patchedHeaderHash: state.patchedHeaderHash,
    createdAt: state.appliedAt,
  }, null, 2)));
  // 2. Journal the intent, so the next load can finish or undo a crash.
  writeDurable(journalFile(), Buffer.from(JSON.stringify({ ...state, phase: 'applying' }, null, 2)));

  const fd = fs.openSync(file, 'r+');
  try {
    if (fs.fstatSync(fd).size !== asar.originalSize) throw new Error('app-asar-changed');
    fs.writeSync(fd, mainData, 0, mainData.length, asar.originalSize);
    fs.writeSync(fd, preloadData, 0, preloadData.length, asar.originalSize + mainData.length);
    fs.writeSync(fd, headerBytes, 0, headerBytes.length, 0);
    fs.fsyncSync(fd);
  } catch (error) {
    try {
      restoreHeader(file, asar.raw, asar.originalSize);
      fs.rmSync(journalFile(), { force: true });
      fs.rmSync(headerFile(), { force: true });
    } catch {
      // The journal and header backup stay on disk; the next load restores.
    }
    throw error;
  } finally {
    fs.closeSync(fd);
  }
  writeDurable(stateFile(), Buffer.from(JSON.stringify(state, null, 2)));
  fs.rmSync(journalFile(), { force: true });
  return { ...inspect(file), changed: true };
}

export function removeNativeOverlay(file = appAsarPath()) {
  const before = inspect(file);
  if (!before.patched) return { ...before, changed: false };
  const state = readJson(stateFile());
  if (!state || state.appAsar !== file) throw new Error('no-patch-backup');
  const header = readHeaderBackup(state);
  if (!header) throw new Error('no-patch-backup');
  const current = headerRegion(file, state.dataBase);
  if (current.size !== state.patchedSize) throw new Error('app-asar-changed');
  if (current.hash !== state.patchedHeaderHash) throw new Error('app-asar-changed');
  restoreHeader(file, header, state.originalSize);
  fs.rmSync(headerFile(), { force: true });
  fs.rmSync(stateFile(), { force: true });
  fs.rmSync(backupFile(), { force: true });
  fs.rmSync(journalFile(), { force: true });
  return { ...inspect(file), changed: true };
}
