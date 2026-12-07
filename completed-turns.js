/**
 * Completion detection for the taskbar badge.
 *
 * The badge counts *unread conversations*, not reply rounds: a session that
 * finishes three turns while nobody is looking still shows "1".
 *
 * A conversation gains its mark when a `turn/end` with reason `completed`
 * follows an assistant message that is a reply a person can read:
 *   - non-empty text, image or file block, and
 *   - no tool call, because "let me check the file" followed by a tool call is
 *     progress, not an answer.
 *
 * `session/event` is a public post-commit feed, so two guards keep a replay or a
 * duplicate append from counting twice: the candidate turn is consumed on
 * `turn/end`, and a repeated `turn/end` finds no candidate.
 */

/** Blocks that represent something a person can read. */
const REPLY_BLOCKS = new Set(['text', 'image', 'file']);
const MAX_PENDING = 256;

function hasReply(message) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  for (const block of blocks) {
    if (!REPLY_BLOCKS.has(block?.type)) continue;
    if (block.type !== 'text') return true;
    if (typeof block.text === 'string' && block.text.trim() !== '') return true;
  }
  return false;
}

function hasToolCall(message) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  return blocks.some(block => block?.type === 'tool-call');
}

/** A subagent or delegated child session never counts towards the badge. */
function isChildSession(session) {
  const header = session?.header;
  if (!header) return false;
  if (header.origin === 'subagent') return true;
  if (header.parentSession || header.parentSessionId || header.parentId) return true;
  return typeof header.delegationDepth === 'number' && header.delegationDepth > 0;
}

/**
 * Build the `session/event` listener.
 *
 * `notify` receives `{ sessionId, turn, at }` once per completed reply round,
 * in log order. It is never called for child sessions, interrupted replies,
 * tool-only messages, blank text, or non-`completed` turn ends.
 */
export function observeCompletedTurns(notify) {
  // Keyed by session id, not by the session object: the feed may hand over a
  // fresh wrapper per event, and an identity-keyed map would silently forget
  // the candidate turn between `assistant/message` and `turn/end`.
  const pending = new Map();
  const remember = (key, value) => {
    if (pending.size >= MAX_PENDING && !pending.has(key)) {
      // Oldest candidate first; a stuck entry must not grow without bound.
      let oldestKey;
      let oldestAt = Infinity;
      for (const [candidate, entry] of pending) {
        if (entry.at < oldestAt) {
          oldestAt = entry.at;
          oldestKey = candidate;
        }
      }
      if (oldestKey !== undefined) pending.delete(oldestKey);
    }
    pending.set(key, value);
  };
  return (session, event) => {
    if (isChildSession(session)) return;
    const data = event?.data;
    if (!data || typeof data !== 'object') return;
    const key = typeof session?.id === 'string' ? session.id : null;
    if (key === null) return;

    if (event.type === 'assistant/message') {
      const turn = data.turn;
      if (!Number.isSafeInteger(turn)) return;
      const message = data.message;
      if (data.interrupted === true || !hasReply(message) || hasToolCall(message)) {
        pending.delete(key);
        return;
      }
      remember(key, { turn, at: typeof event.time === 'number' ? event.time : Date.now() });
      return;
    }

    if (event.type === 'turn/end') {
      const turn = data.turn;
      const candidate = pending.get(key);
      pending.delete(key);
      if (data.reason?.kind !== 'completed') return;
      if (!Number.isSafeInteger(turn) || candidate === undefined || candidate.turn !== turn) return;
      notify({ sessionId: key, turn, at: typeof event.time === 'number' ? event.time : Date.now() });
    }
  };
}
