import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const MAX_ENTRIES = 200;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}

/**
 * Profile name this Host was started for. Several profiles share one DSH_HOME,
 * so each needs its own cache; the launcher passes the profile directory as an
 * argument. A single-profile install falls back to `default`.
 */
export function profileKey(argv = process.argv) {
  for (const argument of argv) {
    if (typeof argument !== 'string') continue;
    const match = /[\\/]profiles[\\/]([^\\/]+)[\\/]?$/.exec(argument);
    if (match) return match[1].replace(/[^A-Za-z0-9._-]/g, '_');
  }
  return 'default';
}

/**
 * `~/.dsh/taskbar-badge/profiles/<profile>/unread.json`.
 *
 * The previous single-file location is migrated on first use: two profiles
 * writing the same file would otherwise overwrite each other's unread set.
 */
export function defaultUnreadFile(home = dshHome(), profile = profileKey()) {
  const base = join(home, 'taskbar-badge');
  const target = join(base, 'profiles', profile, 'unread.json');
  const legacy = join(base, 'unread.json');
  try {
    if (existsSync(legacy) && !existsSync(target)) {
      mkdirSync(dirname(target), { recursive: true });
      try { renameSync(legacy, target); } catch { copyFileSync(legacy, target); }
    }
  } catch {
    // Migration is best effort; the badge still works with an empty cache.
  }
  return target;
}

/**
 * Whether the session still has a log on disk. `api-session/removed` only means
 * the Session left the live registry (an unload), so this distinguishes a real
 * delete from a conversation that merely stopped being loaded.
 */
export function sessionExists(sessionId, home = dshHome()) {
  if (typeof sessionId !== 'string' || sessionId === '') return false;
  const root = join(home, 'sessions');
  let workspaces;
  try {
    workspaces = readdirSync(root, { withFileTypes: true });
  } catch {
    // No session store visible: assume it still exists rather than clearing a
    // mark the user has not seen.
    return true;
  }
  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue;
    try {
      if (statSync(join(root, workspace.name, sessionId)).isDirectory()) return true;
    } catch {
      // Not in this workspace.
    }
  }
  return false;
}

/**
 * Read the persisted unread conversations. Malformed or stale files must never
 * prevent the badge from starting, so every failure degrades to an empty list.
 */
export function loadUnread(file, now = Date.now()) {
  let parsed;
  try {
    // Tolerate a UTF-8 BOM: editors and PowerShell's Set-Content add one, and
    // JSON.parse rejects it even though the payload is valid.
    parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return [];
  }
  if (parsed?.version !== 1 || !Array.isArray(parsed.unread)) return [];
  const entries = [];
  for (const item of parsed.unread) {
    if (entries.length >= MAX_ENTRIES) break;
    if (typeof item?.sessionId !== 'string' || item.sessionId.length === 0 || item.sessionId.length > 256) continue;
    if (!Number.isSafeInteger(item.at) || now - item.at > MAX_AGE_MS) continue;
    entries.push({ sessionId: item.sessionId, turn: Number.isSafeInteger(item.turn) ? item.turn : -1, at: item.at });
  }
  return entries;
}

/** Atomic best-effort write; a read-only profile simply keeps the badge in memory. */
export function saveUnread(file, entries) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: Date.now(), unread: entries }, null, 2) + '\n', 'utf8');
    renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}
