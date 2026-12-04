import z from '@deepseek-ai/schemastery';
import { CompletionState, validPresence } from './completion-state.js';
import { observeCompletedTurns } from './completed-turns.js';
import { NativeBadge } from './native-badge.js';
import { defaultUnreadFile, loadUnread, saveUnread } from './unread-store.js';

export const name = 'taskbar-badge';
export const inject = ['connection', 'tools'];

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export const DEFAULT_BADGE_STYLE = Object.freeze({
  offsetX: 0,
  offsetY: 0,
  size: 16,
  background: '#26252D',
  foreground: '#FFFFFF',
});

export const Config = z.object({
  offsetX: z.number().min(-8).max(8).default(0).volatile(),
  offsetY: z.number().min(-8).max(8).default(0).volatile(),
  size: z.natural().min(6).max(16).default(16).volatile(),
  background: z.string().pattern(HEX_COLOR).default('#26252D').volatile(),
  foreground: z.string().pattern(HEX_COLOR).default('#FFFFFF').volatile(),
});

const clampInt = (value, min, max, fallback) => {
  const number = Math.round(Number(value));
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

const color = (value, fallback) =>
  typeof value === 'string' && HEX_COLOR.test(value) ? value.toUpperCase() : fallback;

function normalizeStyle(input) {
  const size = clampInt(input?.size, 6, 16, DEFAULT_BADGE_STYLE.size);
  const room = Math.max(0, Math.floor(8 - size / 2));
  return {
    offsetX: clampInt(input?.offsetX, -room, room, 0),
    offsetY: clampInt(input?.offsetY, -room, room, 0),
    size,
    background: color(input?.background, DEFAULT_BADGE_STYLE.background),
    foreground: color(input?.foreground, DEFAULT_BADGE_STYLE.foreground),
  };
}

export function apply(ctx, config = {}) {
  const live = (field, fallback) => {
    try {
      if (field !== null && typeof field === 'object' && typeof field.get === 'function') return field.get();
      return field ?? fallback;
    } catch {
      return fallback;
    }
  };
  const badgeStyle = () => normalizeStyle({
    offsetX: live(config.offsetX, 0),
    offsetY: live(config.offsetY, 0),
    size: live(config.size, DEFAULT_BADGE_STYLE.size),
    background: live(config.background, DEFAULT_BADGE_STYLE.background),
    foreground: live(config.foreground, DEFAULT_BADGE_STYLE.foreground),
  });
  if (process.platform !== 'win32') return;
  const state = new CompletionState();
  const unreadFile = defaultUnreadFile();
  // Restoring the unread set is what lets the badge survive an app restart.
  state.restore(loadUnread(unreadFile));

  ctx.effect(() => {
    let native;
    let stopped = false;
    let dirty = false;
    let syncing = false;
    let lastError = '';
    let saveTimer;
    const scheduleSave = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = undefined;
        saveUnread(unreadFile, state.toJSON());
      }, 300);
    };

    const synchronize = async () => {
      dirty = true;
      if (syncing || stopped) return;
      syncing = true;
      try {
        do {
          dirty = false;
          if (native.child.exitCode !== null || native.child.signalCode !== null) {
            await native.dispose();
            if (stopped) break;
            startNative();
          }
          await native.request();
          if (stopped) break;
          // A desktop view that can paint a native overlay icon owns the badge;
          // the tracked layered window must stay hidden to avoid a duplicate.
          await native.request(state.shellBadgeActive ? 0 : state.count);
          lastError = '';
        } while (dirty && !stopped);
      } catch (error) {
        if (!stopped && String(error) !== lastError) {
          lastError = String(error);
          ctx.logger.warn('Taskbar badge: ' + lastError);
        }
      } finally {
        syncing = false;
      }
    };

    const startNative = () => {
      native = new NativeBadge();
      native.closed.then(() => { if (!stopped) void synchronize(); });
    };

    // One unread unit per CONVERSATION, not per reply round. The session/event
    // feed still decides whether a round really finished: `agent/status` also
    // fires for aborted, blocked and errored turns.
    const observe = observeCompletedTurns(({ sessionId, turn, at }) => {
      if (state.isWatching(sessionId)) return;
      if (!state.complete(sessionId, turn, at)) return;
      scheduleSave();
      void synchronize();
    });
    const observeAll = (session, event) => {
      state.eventsSeen += 1;
      observe(session, event);
    };

    const disposers = [
      ctx.on('session/event', observeAll),
      ctx.on('api-session/removed', id => {
        if (state.forget(id)) scheduleSave();
        void synchronize();
      }),
      // Exact /api routes inherit Connection's Host/Origin fence and owner authentication.
      // Unlike rpc.handle(), this supported registry needs no second webServer context.
      ctx.connection.fetch.register({
        path: '/api/taskbar-badge/presence',
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
          const text = await request.text();
          if (text.length > 16_384) return new Response('Request too large', { status: 413 });
          let message;
          try { message = JSON.parse(text); } catch { return new Response('Invalid JSON', { status: 400 }); }
          if (message?.type !== 'client-request' || message.method !== 'taskbar-badge/presence'
            || typeof message.rpcId !== 'string' || message.rpcId.length > 128
            || !validPresence(message.payload)) return new Response('Invalid presence', { status: 400 });
          const changed = state.presence(message.payload);
          const acknowledged = message.payload.activated && state.acknowledge(message.payload);
          if (acknowledged) scheduleSave();
          if (changed || acknowledged) void synchronize();
          return Response.json({ type: 'server-response', rpcId: message.rpcId,
            result: { ok: true, value: { count: state.count, paint: state.ownsBadge(message.payload.clientId), style: badgeStyle() } } });
        },
      }),
      ctx.tools.register({
        name: 'taskbar_badge_status',
        description: 'Read the Windows taskbar completion badge status: unread count, active views and native window availability.',
        parameters: {},
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        async execute() {
          // A status-only probe (no count) refreshes keeper diagnostics without
          // touching what is on screen.
          if (native && !native.disposed) {
            try { await native.request(); } catch { }
          }
          state.prune();
          return {
            unreadCount: state.count,
            unreadSessions: state.unread.size,
            observedEvents: state.eventsSeen,
            lastCompletion: state.lastCompletion,
            activeViews: state.clients.size,
            watchedSessions: [...new Set([...state.clients.values()].flatMap(client => client.sessionIds))],
            clients: [...state.clients.values()].map(client => ({
              desktop: client.desktop === true,
              shellBadge: client.shellBadge === true,
              version: client.clientVersion ?? 0,
              ownsBadge: state.ownsBadge(client.clientId),
              focused: client.focused === true,
              sessions: client.sessionIds.length,
            })),
            protocolVersion: 2,
            style: badgeStyle(),
            activationCount: state.activationCount,
            lastActivation: state.lastActivation,
            native: {
              running: !!native && !native.disposed && native.child.exitCode === null && native.child.signalCode === null,
              windows: native?.last.windows ?? 0,
              verifiedWindows: native?.last.verifiedWindows ?? 0,
              mode: 'taskbar-overlay',
              ownerPid: native?.last.ownerPid ?? 0,
              appliedCount: native?.last.count ?? 0,
              foreground: native?.last.foreground ?? false,
              iconFound: native?.last.iconFound ?? false,
              taskbarVisible: native?.last.taskbarVisible ?? false,
              anchorX: native?.last.anchorX ?? 0,
              anchorY: native?.last.anchorY ?? 0,
              badgeSize: native?.last.badgeSize ?? 0,
              matchScore: native?.last.anchorScore ?? 0,
              locateCount: native?.last.locateCount ?? 0,
              keeperTicks: native?.last.keeperTicks ?? 0,
              keeperError: native?.last.keeperError ?? '',
              dragging: native?.last.dragging ?? false,
              formVisible: native?.last.formVisible ?? null,
              cloaked: native?.last.cloaked ?? null,
              formHandle: native?.last.formHandle ?? 0,
              error: native?.error ?? null,
            },
          };
        },
      }),
      ctx.tools.register({
        name: 'taskbar_badge_mark_all_read',
        description: 'Clear the Windows taskbar badge by marking every unread conversation read.',
        parameters: {},
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        execute() {
          const cleared = state.clearAll();
          if (cleared > 0) {
            scheduleSave();
            void synchronize();
          }
          return { ok: true, cleared, unreadCount: state.count };
        },
      }),
    ];
    startNative();
    void synchronize();
    // A hover preview leaves the foreground window alone, so a real
    // foreground transition means the app was opened (taskbar click, alt-tab,
    // restore). Treat that as viewing the conversation on screen.
    let lastForeground = null;
    const foregroundTimer = setInterval(async () => {
      if (stopped || !native || native.disposed) return;
      try {
        const snapshot = await native.request();
        const foreground = snapshot?.foreground === true;
        const wasForeground = lastForeground;
        lastForeground = foreground;
        if (foreground && wasForeground === false && state.acknowledgeWatched()) {
          scheduleSave();
          void synchronize();
        }
      } catch {
        // Native restarts are handled by synchronize().
      }
    }, 700);
    return async () => {
      stopped = true;
      clearInterval(foregroundTimer);
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = undefined;
      }
      saveUnread(unreadFile, state.toJSON());
      try {
        for (const dispose of disposers.reverse()) await dispose();
      } finally {
        await native.dispose();
      }
    };
  });
}