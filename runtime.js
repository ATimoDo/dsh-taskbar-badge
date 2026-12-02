import { CompletionState, validPresence } from './completion-state.js';
import { NativeBadge } from './native-badge.js';

export const name = 'taskbar-badge';
export const inject = ['agents', 'connection', 'tools'];

export function apply(ctx) {
  if (process.platform !== 'win32') return;
  const state = new CompletionState();
  const isRoot = agent => agent.session.header.origin !== 'subagent';
  for (const agent of ctx.agents.list()) {
    if (isRoot(agent)) state.observe(agent.id, agent.status === 'running');
  }

  ctx.effect(() => {
    let native;
    let stopped = false;
    let dirty = false;
    let syncing = false;
    let lastError = '';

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
          await native.request(state.count);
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

    const disposers = [
      ctx.on('agent/created', ({ agent }) => {
        if (isRoot(agent)) state.observe(agent.id, agent.status === 'running');
      }),
      ctx.on('agent/status', ({ agent, status }) => {
        if (!isRoot(agent)) return;
        state.observe(agent.id, status === 'running');
        void synchronize();
      }),
      ctx.on('api-session/removed', id => {
        state.forget(id);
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
          if (changed || acknowledged) void synchronize();
          return Response.json({ type: 'server-response', rpcId: message.rpcId,
            result: { ok: true, value: { count: state.count } } });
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
        execute() {
          return {
            unreadCount: state.count,
            activeViews: state.clients.size,
            protocolVersion: 2,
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
              error: native?.error ?? null,
            },
          };
        },
      }),
    ];
    startNative();
    void synchronize();
    return async () => {
      stopped = true;
      try {
        for (const dispose of disposers.reverse()) await dispose();
      } finally {
        await native.dispose();
      }
    };
  });
}
