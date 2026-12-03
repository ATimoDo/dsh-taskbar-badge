import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const MAX_ENTRIES = 200;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** `~/.dsh/taskbar-badge/unread.json`, overridable for tests. */
export function defaultUnreadFile() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'taskbar-badge', 'unread.json');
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
