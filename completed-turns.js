/**
 * Completion detection for the taskbar badge.
 *
 * The badge counts *finished reply rounds*, not sessions: a session that ends
 * three turns while the window is in the background adds three. The signal is
 * `session/event`, never `agent/status`, because a status change also fires for
 * aborted, blocked, errored and max-token turns — none of which mean "the
 * assistant answered you".
 *
 * A round counts when its `turn/end` reason is `completed` AND the turn's last
 * assistant message is a reply a person can read:
 *   - non-empty text, image or file block, and
 *   - no tool call, because "let me check the file" followed by a tool call is
 *     progress, not an answer.
 *
 * `session/event` is a public post-commit feed, so two guards keep a replay or a
 * duplicate append from double counting: the candidate turn is consumed on
 * `turn/end`, and a repeated `turn/end` finds no candidate.
 */

/** Blocks that represent something a person can read. */
const REPLY_BLOCKS = new Set(['text', 'image', 'file']);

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

/**
 * Build the `session/event` listener.
 *
 * `notify` receives `{ sessionId, turn, at }` once per completed reply round,
 * in log order. It is never called for subagent sessions, interrupted replies,
 * tool-only messages, blank text, or non-`completed` turn ends.
 */
export function observeCompletedTurns(notify) {
  const pending = new WeakMap();
  return (session, event) => {
    if (session?.header?.origin === 'subagent') return;
    const data = event?.data;
    if (!data || typeof data !== 'object') return;

    if (event.type === 'assistant/message') {
      const turn = data.turn;
      if (!Number.isSafeInteger(turn)) return;
      const message = data.message;
      if (data.interrupted === true || !hasReply(message) || hasToolCall(message)) {
        pending.delete(session);
        return;
      }
      pending.set(session, turn);
      return;
    }

    if (event.type === 'turn/end') {
      const turn = data.turn;
      const candidate = pending.get(session);
      pending.delete(session);
      if (data.reason?.kind !== 'completed') return;
      if (!Number.isSafeInteger(turn) || candidate !== turn) return;
      notify({ sessionId: session.id, turn, at: typeof event.time === 'number' ? event.time : Date.now() });
    }
  };
}
