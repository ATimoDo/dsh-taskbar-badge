const CLIENT_TTL_MS = 30_000;

/** Host-owned unread state: each completed root session contributes at most one. */
export class CompletionState {
  running = new Map();
  unread = new Set();
  clients = new Map();
  activationCount = 0;
  lastActivation = null;

  observe(id, running) {
    const previous = this.running.get(id);
    this.running.set(id, running);
    if (running) this.unread.delete(id);
    else if (previous === true) this.unread.add(id);
  }

  forget(id) {
    this.running.delete(id);
    this.unread.delete(id);
  }

  presence(payload, now = Date.now()) {
    const previous = this.clients.get(payload.clientId);
    if (previous && payload.revision <= previous.revision) return false;
    this.clients.set(payload.clientId, { ...payload, seenAt: now });
    if (payload.activated) {
      this.activationCount += 1;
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

  acknowledge(payload, now = Date.now()) {
    const client = this.clients.get(payload.clientId);
    if (!client || client.protocol !== 2 || payload.protocol !== 2
      || client.revision !== payload.revision || !payload.focused || !payload.activated) return false;
    if (now - client.seenAt > CLIENT_TTL_MS) {
      this.clients.delete(payload.clientId);
      return false;
    }
    let changed = false;
    for (const sessionId of client.sessionIds) {
      if (this.unread.delete(sessionId)) changed = true;
    }
    return changed;
  }

  

  get count() {
    return this.unread.size;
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
    && Array.isArray(value.sessionIds) && value.sessionIds.length <= 32
    && value.sessionIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256);
}
