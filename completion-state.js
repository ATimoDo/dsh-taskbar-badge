const CLIENT_TTL_MS = 30_000;
// A desktop view keeps painting the native overlay while the page is hidden, but
// Chromium throttles its 15 s heartbeat to about one per minute in the background.
// Letting the shell-badge check expire on the normal TTL made the Host fall back
// to the layered window on top of an overlay that was still painted, so it gets
// its own, more forgiving window.
const SHELL_BADGE_TTL_MS = 150_000;

/**
 * Host-owned unread state.
 *
 * Unread units are CONVERSATIONS, not reply rounds: a session that finishes
 * three answers while nobody is looking still shows "1", the same way Codex and
 * every other unread badge works. Viewing a conversation clears only that
 * conversation; the explicit "mark all read" tool clears everything.
 */
export class CompletionState {
  /** sessionId -> { turn, at } */
  unread = new Map();
  clients = new Map();
  activationCount = 0;
  lastActivation = null;
  badgeOwner = null;
  eventsSeen = 0;
  lastCompletion = null;

  /**
   * Record one finished reply round for a session.
   * Returns true only when the visible count changed (the session was not
   * already unread); a further round in an unread session keeps the count.
   */
  complete(sessionId, turn, at = Date.now()) {
    const previous = this.unread.get(sessionId);
    if (previous && turn <= previous.turn) return false;
    this.unread.set(sessionId, { turn, at });
    this.lastCompletion = { sessionId, turn, at };
    return previous === undefined;
  }

  forget(sessionId) {
    return this.unread.delete(sessionId);
  }

  /** Drop every unread conversation. Returns how many were removed. */
  clearAll() {
    const removed = this.unread.size;
    this.unread.clear();
    return removed;
  }

  /** Restore persisted entries; newer turn wins, duplicates are ignored. */
  restore(entries) {
    for (const entry of entries) {
      const turn = Number.isSafeInteger(entry.turn) ? entry.turn : -1;
      const previous = this.unread.get(entry.sessionId);
      if (previous && previous.turn >= turn) continue;
      this.unread.set(entry.sessionId, { turn, at: entry.at });
    }
  }

  /** Stable snapshot for the on-disk cache. */
  toJSON() {
    return [...this.unread].map(([sessionId, value]) => ({
      sessionId,
      turn: value.turn,
      at: value.at,
    }));
  }

  /**
   * True when a live, focused view is already showing this session. A reply that
   * completes while its own conversation is on screen is not unread; the badge
   * would otherwise flash for an answer the person just watched arrive.
   */
  isWatching(sessionId, now = Date.now()) {
    for (const client of this.clients.values()) {
      if (!client.focused) continue;
      if (now - client.seenAt > CLIENT_TTL_MS) continue;
      if (client.sessionIds.includes(sessionId)) return true;
    }
    return false;
  }

  presence(payload, now = Date.now()) {
    this.prune(now);
    const previous = this.clients.get(payload.clientId);
    // A view that is unloading releases the overlay immediately instead of
    // leaving the badge locked to a dead renderer until the TTL expires.
    if (payload.retired === true) {
      this.clients.delete(payload.clientId);
      if (this.badgeOwner === payload.clientId) this.badgeOwner = null;
      return false;
    }
    if (previous && payload.revision <= previous.revision) return false;
    this.clients.set(payload.clientId, { ...payload, seenAt: now });
    if (payload.activated) {
      this.activationCount += 1;
      // Only a view that can actually paint the native overlay may own it.
      // A browser tab or another non-desktop view must not blank the desktop
      // badge merely because it received a click.
      if (payload.shellBadge === true) this.badgeOwner = payload.clientId;
      this.lastActivation = { at: now, focused: payload.focused, desktop: payload.desktop,
        sessionIds: [...payload.sessionIds] };
    }
    if (!previous) return true;
    if (payload.activated) return true;
    return previous.focused !== payload.focused
      || previous.desktop !== payload.desktop
      || previous.sessionIds.length !== payload.sessionIds.length
      || previous.sessionIds.some(id => !payload.sessionIds.includes(id));
  }

  /**
   * Opening or clicking inside the page clears only the conversations that view
   * is showing. It must not be inferred from window focus, which a taskbar
   * hover preview can briefly trigger.
   */
  acknowledge(payload, now = Date.now()) {
    const client = this.clients.get(payload.clientId);
    if (!client || client.protocol !== 2 || payload.protocol !== 2
      || client.revision !== payload.revision || !payload.focused || !payload.activated) return false;
    if (now - client.seenAt > CLIENT_TTL_MS) {
      this.clients.delete(payload.clientId);
      return false;
    }
    let changed = false;
    for (const sessionId of payload.sessionIds) {
      if (this.unread.delete(sessionId)) changed = true;
    }
    return changed;
  }

  /** Drop views that stopped heartbeating; keeps `activeViews` honest. */
  prune(now = Date.now()) {
    for (const [clientId, client] of this.clients) {
      // A desktop view that can paint the overlay is kept through the longer
      // background-throttling window; everything else expires on the normal TTL.
      const ttl = client.shellBadge === true ? SHELL_BADGE_TTL_MS : CLIENT_TTL_MS;
      if (now - client.seenAt > ttl) this.clients.delete(clientId);
    }
    if (this.badgeOwner !== null && !this.clients.has(this.badgeOwner)) this.badgeOwner = null;
  }

  get count() {
    return this.unread.size;
  }

  /** True when a live view can paint the badge natively on its own taskbar button. */
  shellBadgeActive(now = Date.now()) {
    for (const client of this.clients.values()) {
      if (client.shellBadge === true && now - client.seenAt <= SHELL_BADGE_TTL_MS) return true;
    }
    return false;
  }

  /**
   * Only the most recently activated page may paint the overlay. A reload leaves
   * older renderer instances alive for a while, and without this rule they would
   * keep overwriting the icon with stale images.
   */
  ownsBadge(clientId, now = Date.now()) {
    const client = this.clients.get(clientId);
    if (!client || client.shellBadge !== true || now - client.seenAt > SHELL_BADGE_TTL_MS) return false;
    if (this.badgeOwner !== null) {
      const owner = this.clients.get(this.badgeOwner);
      if (!owner || now - owner.seenAt > SHELL_BADGE_TTL_MS) this.badgeOwner = null;
    }
    return this.badgeOwner === null || this.badgeOwner === clientId;
  }

  /**
   * The app's window came to the foreground (for example the user clicked its
   * taskbar button). Clear the conversations the visible view is showing, the
   * same set a page click would clear. A taskbar hover preview never takes the
   * foreground, so this cannot fire while the pointer merely rests on the icon.
   */
  acknowledgeWatched(now = Date.now()) {
    let changed = false;
    for (const client of this.clients.values()) {
      if (!client.focused || now - client.seenAt > CLIENT_TTL_MS) continue;
      for (const sessionId of client.sessionIds) {
        if (this.unread.delete(sessionId)) changed = true;
      }
    }
    return changed;
  }
}

/** Reject malformed or unbounded requests before touching native state. */
export function validPresence(value) {
  return value !== null && typeof value === 'object'
    && value.protocol === 2
    && typeof value.clientId === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value.clientId)
    && Number.isSafeInteger(value.revision) && value.revision >= 0
    && typeof value.focused === 'boolean' && typeof value.desktop === 'boolean'
    && typeof value.activated === 'boolean'
    && (value.shellBadge === undefined || typeof value.shellBadge === 'boolean')
    && (value.retired === undefined || typeof value.retired === 'boolean')
    && Array.isArray(value.sessionIds) && value.sessionIds.length <= 32
    && value.sessionIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256);
}
