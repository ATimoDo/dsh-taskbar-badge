import z from '@deepseek-ai/schemastery';
import { CompletionState, validPresence } from './completion-state.js';
import { observeCompletedTurns } from './completed-turns.js';
import { NativeBadge } from './native-badge.js';
import { defaultUnreadFile, loadUnread, saveUnread, sessionExists } from './unread-store.js';
import { applyNativeOverlay, forceRestoreNativeOverlay, nativeOverlayStatus, removeNativeOverlay, setAutoRestore } from './shell-patch.js';

export const name = 'taskbar-badge';
export const inject = ['connection', 'tools'];

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const POSITIONS = ['bottom-right', 'bottom-left', 'top-right', 'top-left', 'custom'];

export const DEFAULT_BADGE_STYLE = Object.freeze({
  size: 16,
  background: '#26252D',
  foreground: '#FFFFFF',
  position: 'bottom-right',
  positionX: 100,
  positionY: 100,
  testBadge: false,
  testCount: 1,
});

export const Config = z.object({
  size: z.natural().min(6).max(16).default(16).volatile(),
  background: z.string().pattern(HEX_COLOR).default('#26252D').volatile(),
  foreground: z.string().pattern(HEX_COLOR).default('#FFFFFF').volatile(),
  position: z.string().pattern(/^(bottom-right|bottom-left|top-right|top-left|custom)$/).default('bottom-right').volatile(),
  positionX: z.natural().min(0).max(100).default(100).volatile(),
  positionY: z.natural().min(0).max(100).default(100).volatile(),
  testBadge: z.boolean().default(false).volatile(),
  testCount: z.natural().min(1).max(99).default(1).volatile(),
});

const clampInt = (value, min, max, fallback) => {
  const number = Math.round(Number(value));
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

const color = (value, fallback) =>
  typeof value === 'string' && HEX_COLOR.test(value) ? value.toUpperCase() : fallback;

function normalizeStyle(input) {
  return {
    size: clampInt(input?.size, 6, 16, DEFAULT_BADGE_STYLE.size),
    background: color(input?.background, DEFAULT_BADGE_STYLE.background),
    foreground: color(input?.foreground, DEFAULT_BADGE_STYLE.foreground),
    position: POSITIONS.includes(input?.position) ? input.position : DEFAULT_BADGE_STYLE.position,
    positionX: clampInt(input?.positionX, 0, 100, DEFAULT_BADGE_STYLE.positionX),
    positionY: clampInt(input?.positionY, 0, 100, DEFAULT_BADGE_STYLE.positionY),
    testBadge: input?.testBadge === true,
    testCount: clampInt(input?.testCount, 1, 99, DEFAULT_BADGE_STYLE.testCount),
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
    size: live(config.size, DEFAULT_BADGE_STYLE.size),
    background: live(config.background, DEFAULT_BADGE_STYLE.background),
    foreground: live(config.foreground, DEFAULT_BADGE_STYLE.foreground),
    position: live(config.position, DEFAULT_BADGE_STYLE.position),
    positionX: live(config.positionX, DEFAULT_BADGE_STYLE.positionX),
    positionY: live(config.positionY, DEFAULT_BADGE_STYLE.positionY),
    testBadge: live(config.testBadge, DEFAULT_BADGE_STYLE.testBadge),
    testCount: live(config.testCount, DEFAULT_BADGE_STYLE.testCount),
  });
  const displayCount = () => {
    const style = badgeStyle();
    return style.testBadge ? style.testCount : state.count;
  };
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
    let lastStyleKey = '';
    let patchBusy = false;
    let lastPatchAt = 0;
    let nativeFailures = 0;
    let nativeParkedUntil = 0;
    let nativeError = '';
    let parkTimer;
    const NATIVE_PARK_BASE_MS = 1000;
    const NATIVE_PARK_MAX_MS = 60_000;
    const NATIVE_FAILURE_LIMIT = 7;
    // Parks the helper after a failure and schedules exactly one retry when the
    // backoff elapses. Without the timer a parked helper would stay parked until
    // an unrelated presence event happened to arrive.
    const parkNative = message => {
      nativeFailures = Math.min(nativeFailures + 1, NATIVE_FAILURE_LIMIT);
      const delay = Math.min(NATIVE_PARK_MAX_MS, NATIVE_PARK_BASE_MS * 2 ** (nativeFailures - 1));
      nativeParkedUntil = Date.now() + delay;
      nativeError = message;
      if (parkTimer) clearTimeout(parkTimer);
      parkTimer = setTimeout(() => {
        parkTimer = undefined;
        if (stopped) return;
        nativeParkedUntil = 0;
        void synchronize();
      }, delay + 50);
      return delay;
    };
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
      // A failed helper is parked for a growing delay; every caller (presence,
      // timers, tools) still flips `dirty`, so the retry runs on schedule.
      if (Date.now() < nativeParkedUntil) return;
      syncing = true;
      try {
        do {
          dirty = false;
          if (native.child.exitCode !== null || native.child.signalCode !== null) {
            await native.dispose();
            if (stopped) break;
            if (!startNative()) break;
          }
          await native.request();
          if (stopped) break;
          // A desktop view that can paint a native overlay icon owns the badge when
          // the badge sits in its default bottom-right corner; other positions
          // use the tracked layered window, which can be placed anywhere.
          const style = badgeStyle();
          await native.request(
            !state.shellBadgeActive() || style.position !== 'bottom-right' ? displayCount() : 0,
            style,
          );
          lastError = '';
          nativeFailures = 0;
        } while (dirty && !stopped);
      } catch (error) {
        const message = String(error?.message ?? error);
        // The helper answered nothing, or its UI thread wedged past the point
        // where a retry can succeed. Recycle the process; the backoff keeps a
        // permanently broken PowerShell from spawning forever.
        if (!stopped && (native.successes === 0 || native.timeouts > 0 || message === 'badge-ui-timeout')) {
          parkNative(message);
          try { await native.dispose(); } catch { }
        }
        if (!stopped && message !== lastError) {
          lastError = message;
          ctx.logger.warn('Taskbar badge: ' + lastError);
        }
      } finally {
        syncing = false;
      }
    };

    // Returns false when the helper is parked, so the caller stops touching it.
    const startNative = () => {
      if (Date.now() < nativeParkedUntil) return false;
      const instance = new NativeBadge();
      native = instance;
      instance.closed.then(() => {
        if (stopped) return;
        // A newer helper already replaced this one; its own handler decides.
        if (native !== instance) {
          void synchronize();
          return;
        }
        // Died before answering: back off instead of hot-looping. Once it has
        // answered at least once, an exit is treated as transient and retried.
        if (instance.successes === 0) parkNative(instance.error || 'native-helper-exited');
        else {
          nativeFailures = 0;
          nativeParkedUntil = 0;
        }
        void synchronize();
      });
      return true;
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
        // Leaving the live registry is usually just an unload, so only drop the
        // mark once the session log is really gone. Checking immediately can
        // race the write that archives or reloads it, hence the short delay.
        const timer = setTimeout(() => {
          if (stopped) return;
          if (sessionExists(id)) return;
          if (state.forget(id)) {
            scheduleSave();
            void synchronize();
          }
        }, 5_000);
        if (typeof timer.unref === 'function') timer.unref();
      }),
      // Exact /api routes inherit Connection's Host/Origin fence and owner authentication.
      // Unlike rpc.handle(), this supported registry needs no second webServer context.
      ctx.connection.fetch.register({
        path: '/api/taskbar-badge/presence',
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
          // Reject on the declared size before buffering the body.
          const declared = Number(request.headers.get('content-length') ?? 0);
          if (declared > 16_384) return new Response('Request too large', { status: 413 });
          const text = await request.text();
          if (text.length > 16_384) return new Response('Request too large', { status: 413 });
          let message;
          try { message = JSON.parse(text); } catch { return new Response('Invalid JSON', { status: 400 }); }
          if (message?.type !== 'client-request' || message.method !== 'taskbar-badge/presence'
            || typeof message.rpcId !== 'string' || message.rpcId.length > 128
            || !validPresence(message.payload)) return new Response('Invalid presence', { status: 400 });
          const changed = state.presence(message.payload);
          const acknowledged = message.payload.activated && state.acknowledge(message.payload);
          const styleKey = JSON.stringify(badgeStyle());
          const styleChanged = styleKey !== lastStyleKey;
          lastStyleKey = styleKey;
          if (acknowledged) scheduleSave();
          if (changed || acknowledged || styleChanged) void synchronize();
          const style = badgeStyle();
          return Response.json({ type: 'server-response', rpcId: message.rpcId,
            result: { ok: true, value: { count: displayCount(), paint: state.ownsBadge(message.payload.clientId) && style.position === 'bottom-right', style } } });
        },
      }),
      ctx.connection.fetch.register({
        path: '/api/taskbar-badge/native-overlay',
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
          const declared = Number(request.headers.get('content-length') ?? 0);
          if (declared > 16_384) return new Response('Request too large', { status: 413 });
          const text = await request.text();
          if (text.length > 16_384) return new Response('Request too large', { status: 413 });
          let message;
          try { message = JSON.parse(text); } catch { return new Response('Invalid JSON', { status: 400 }); }
          const action = message?.payload?.action;
          if (message?.type !== 'client-request' || message.method !== 'taskbar-badge/native-overlay'
            || typeof message.rpcId !== 'string' || message.rpcId.length > 128
            || !['status', 'apply', 'rollback', 'restore', 'auto-restore', 'reapply'].includes(action)) return new Response('Invalid action', { status: 400 });
          if (action !== 'status' && action !== 'reapply' && action !== 'auto-restore'
            && message.payload.confirm !== true) return new Response('Confirmation required', { status: 400 });
          const mutating = action === 'apply' || action === 'rollback' || action === 'restore';
          if (mutating && patchBusy) return new Response('Patch operation already running', { status: 409 });
          // A double-clicked button must not start two writes 50 ms apart.
          if (mutating && Date.now() - lastPatchAt < 1500) return new Response('Patch operation just ran', { status: 429 });
          if (mutating) {
            patchBusy = true;
            lastPatchAt = Date.now();
          }
          let value;
          try {
            if (action === 'reapply') {
              void synchronize();
              value = { ok: true };
            } else if (action === 'auto-restore') {
              value = { ...setAutoRestore(message.payload.enabled !== false), ...nativeOverlayStatus() };
            } else {
              value = action === 'status' ? nativeOverlayStatus()
                : action === 'apply' ? applyNativeOverlay()
                  : action === 'restore' ? forceRestoreNativeOverlay()
                    : removeNativeOverlay();
            }
          } catch (error) {
            let status = {};
            try { status = nativeOverlayStatus(); } catch { }
            value = { ...status, error: String(error?.message ?? error) };
          } finally {
            if (mutating) patchBusy = false;
          }
          return Response.json({ type: 'server-response', rpcId: message.rpcId,
            result: { ok: true, value } });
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
            displayCount: displayCount(),
            shellPatch: nativeOverlayStatus(),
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
              uiTimeouts: native?.last.uiTimeouts ?? 0,
              failures: nativeFailures,
              parkedMs: Math.max(0, nativeParkedUntil - Date.now()),
              lastError: nativeError || '',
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
      if (parkTimer) {
        clearTimeout(parkTimer);
        parkTimer = undefined;
      }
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