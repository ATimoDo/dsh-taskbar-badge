window.__ModuleLoader__.load({
  id: 'dsh-taskbar-badge',
  factory(require) {
    const React = require('react');
    return {
      inject: ['slots', 'uiSession', 'connection'],
      apply(ctx) {
        // The TodoGate is optional. A slot API mismatch must never prevent the
        // presence/badge client from being applied.
        try {
          ctx.effect(() => {
          const slotName = 'conversation.input.dock';
          let registration = null;
          const install = () => {
            if (registration) return;
            const entry = ctx.slots.entries(slotName).find(item => item?.options?.id === 'todo');
            if (!entry?.component) return;
            const Original = entry.component;
            const TodoGate = props => {
              const todos = props?.useProjection?.('todos');
              if (!todos?.length || todos.every(item => item?.status === 'completed')) return null;
              return React.createElement(Original, props);
            };
            const options = { ...entry.options, name: slotName };
            if (entry.locale !== undefined) options.locale = entry.locale;
            for (const key of ['select', 'inject', 'children', 'store']) {
              if (entry[key] !== undefined) options[key] = entry[key];
            }
            registration = ctx.slots.register(options, TodoGate);
          };
          install();
          const unsubscribe = ctx.slots.subscribe(slotName, install);
          return () => {
            unsubscribe();
            if (registration) {
              registration();
              registration = null;
            }
          };
          });
        } catch (error) {
          console.warn('taskbar-badge: TodoGate unavailable', error);
        }

        if (!/win/i.test(navigator.userAgentData?.platform ?? navigator.platform)) return;

        ctx.effect(() => {
          const clientId = crypto.randomUUID();
          const desktop = location.protocol === 'dsh-app:';
          const controller = new AbortController();
          const sessionStore = ctx.uiSession.adapter.current;
          let selected = sessionStore.getSnapshot().key;
          let revision = 0;
          let disposed = false;
          let queued = false;
          // Opening/loading this page is itself an acknowledgement. It must
          // not be inferred from window focus, which a taskbar hover preview
          // can briefly trigger.
          let activationRequested = true;

          const publish = async () => {
            if (disposed) return;
            const activated = activationRequested;
            activationRequested = false;
            const focused = document.visibilityState === 'visible' && document.hasFocus();
            const sessionIds = focused && typeof selected === 'string' ? [selected] : [];
            try {
              await ctx.connection.rpc.call('/api', 'taskbar-badge/presence',
                { protocol: 2, clientId, revision: ++revision, desktop, focused, activated: activated && focused, sessionIds }, controller.signal);
            } catch {
              // Connection recovery and the heartbeat publish a fresh presence.
            }
          };
          const schedule = () => {
            if (queued || disposed) return;
            queued = true;
            queueMicrotask(() => { queued = false; void publish(); });
          };
          const activate = () => {
            activationRequested = true;
            schedule();
          };
          const unsubscribe = sessionStore.subscribe(() => {
            const next = sessionStore.getSnapshot().key;
            if (next === selected) return;
            selected = next;
            schedule();
          });
          const unsubscribeConnection = ctx.connection.generation.subscribe(schedule);
          // A taskbar hover preview can briefly focus the window. Treat only
          // deliberate input as an acknowledgement: a pointer press inside the
          // page, or the page becoming visible again (restore from the taskbar).
          const onVisibility = () => {
            if (document.visibilityState !== 'visible') {
              schedule();
              return;
            }
            // The visibility change can arrive just before the window regains
            // focus; let the focus settle before publishing the activation.
            setTimeout(() => {
              if (!disposed && document.visibilityState === 'visible') activate();
            }, 300);
          };
          window.addEventListener('focus', schedule);
          window.addEventListener('blur', schedule);
          document.addEventListener('pointerdown', activate, true);
          document.addEventListener('visibilitychange', onVisibility);
          const heartbeat = setInterval(schedule, 15000);
          schedule();

          return () => {
            disposed = true;
            clearInterval(heartbeat);
            unsubscribe();
            unsubscribeConnection();
            window.removeEventListener('focus', schedule);
            window.removeEventListener('blur', schedule);
            document.removeEventListener('pointerdown', activate, true);
            document.removeEventListener('visibilitychange', onVisibility);
            // Mark this view inactive; revision rejects earlier in-flight messages.
            void ctx.connection.rpc.call('/api', 'taskbar-badge/presence',
              { protocol: 2, clientId, revision: ++revision, desktop, focused: false, activated: false, sessionIds: [] }).catch(() => {});
            controller.abort();
          };
        });
      },
    };
  },
});